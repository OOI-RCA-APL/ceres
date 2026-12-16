//! The authentication routes.
//!
//! Request bodies validate before configuration and identity checks, except for the
//! password change, where the authenticated gate runs first. The order is part of the
//! wire contract.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, State};
use axum::http::{Extensions, HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::json;
use uuid::Uuid;

use crate::app::{AppState, Resolution};
use crate::auth::{AuthSettings, Gate, Identity};
use crate::body::Body;
use crate::cookie::{self, CookieType};
use crate::error::ApiError;
use crate::host::UserRecord;
use crate::setup::SETUP_CHECKS;

/// How long a failed credential check stalls, mitigating brute-force attempts.
const WRONG_PASSWORD_DELAY: Duration = Duration::from_millis(2500);

impl AuthSettings {
    /// Mint an identity for a user and answer with it, optionally assigning the cookie.
    fn identity_response(
        &self,
        user: UserRecord,
        impersonated_by: Option<Uuid>,
        kind: Option<CookieType>,
    ) -> Result<Response, ApiError> {
        let minted = self.mint(user.id, user.password, impersonated_by)?;
        let identity = Identity {
            token: minted.token,
            expires: minted.expires,
            user,
            impersonated_by,
        };

        let mut response = Json(identity.to_json()).into_response();
        if let Some(kind) = kind {
            response.headers_mut().insert(
                header::SET_COOKIE,
                kind.assign(&identity.token, identity.expires),
            );
        }

        Ok(response)
    }
}

/// Return the caller's identity, or refuse when the request carries none.
pub(crate) async fn me(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    match state.identity(&headers).await? {
        Some(identity) => Ok(Json(identity.to_json()).into_response()),
        None => Err(ApiError::not_authenticated()),
    }
}

/// Report the optional behavior the console adapts itself to before and after login.
///
/// `authority` carries the fingerprint of the authority `/ca.crt` serves, null unless Ceres
/// manages the HTTPS certificate. `setup` is null unless first-account setup is open,
/// its `code` saying whether this request must present the setup code and its `username`
/// suggesting the engine's account name to a visitor on this machine. `reset` says whether
/// users can ask for a password reset by mail.
pub(crate) async fn features(
    State(state): State<Arc<AppState>>,
    extensions: Extensions,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let impersonate = state
        .auth
        .as_ref()
        .is_some_and(|settings| settings.allow_impersonate);
    let authority = state
        .authority
        .as_ref()
        .and_then(|authority| authority.fingerprint())
        .map(|fingerprint| json!({"fingerprint": fingerprint}));
    let local = is_local(&extensions, &headers);
    let setup = state
        .setup_open()
        .await?
        .then(|| json!({"code": !local, "username": local.then(account_name).flatten()}));
    let reset = state.auth.is_some() && state.host.password_resets().await?;
    Ok(Json(json!({
        "impersonate": impersonate,
        "authority": authority,
        "setup": setup,
        "reset": reset,
    }))
    .into_response())
}

/// Create the first account while no user exists, answering with its identity.
///
/// The account administers the engine unless `admin` is false. A request from another
/// machine presents the setup code the engine printed, and a wrong one stalls like a wrong
/// password.
pub(crate) async fn setup(
    State(state): State<Arc<AppState>>,
    extensions: Extensions,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let username = body.required_string("username");
    let email = body.required_string("email");
    let password = body.required_string("password");
    let admin = body.optional_bool("admin").unwrap_or(true);
    let code = body.optional_string("code");
    let kind = body.cookie();
    body.finish()?;

    let Some(settings) = state.auth.as_ref() else {
        return Err(ApiError::authentication_disabled());
    };
    if !state.setup_open().await? {
        return Err(ApiError::setup_closed());
    }

    if !is_local(&extensions, &headers) {
        let _checking = SETUP_CHECKS.lock().await;
        let admitted = state
            .setup_code
            .as_ref()
            .zip(code.as_deref())
            .is_some_and(|(expected, given)| expected.matches(given));
        if !admitted {
            tokio::time::sleep(WRONG_PASSWORD_DELAY).await;
            return Err(ApiError::bad_credentials());
        }
    }

    let (Some(username), Some(email), Some(password)) = (username, email, password) else {
        unreachable!("finishing the body refused missing fields");
    };
    match state
        .host
        .create_first_user(username, email, password, admin)
        .await?
    {
        Some(user) => settings.identity_response(user, None, kind),
        None => Err(ApiError::setup_closed()),
    }
}

/// Name the user an invite token belongs to, so the console can show whom it signs in.
pub(crate) async fn check_invite(
    State(state): State<Arc<AppState>>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let token = body.required_string("token");
    body.finish()?;

    if state.auth.is_none() {
        return Err(ApiError::authentication_disabled());
    }

    let Some(token) = token else {
        unreachable!("finishing the body refused a missing token");
    };
    match state.host.invited_user(token).await? {
        Some(user) => Ok(Json(json!({
            "username": user.payload["username"],
            "email": user.payload["email"],
        }))
        .into_response()),
        None => Err(ApiError::invite_invalid()),
    }
}

/// Accept an invite by setting the invited user's password, answering with their identity.
pub(crate) async fn accept_invite(
    State(state): State<Arc<AppState>>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let token = body.required_string("token");
    let password = body.required_string("password");
    let kind = body.cookie();
    body.finish()?;

    let Some(settings) = state.auth.as_ref() else {
        return Err(ApiError::authentication_disabled());
    };

    let (Some(token), Some(password)) = (token, password) else {
        unreachable!("finishing the body refused missing fields");
    };
    match state.host.accept_invite(token, password).await? {
        Some(user) => settings.identity_response(user, None, kind),
        None => Err(ApiError::invite_invalid()),
    }
}

/// Mail a password reset to the user a username or email address names.
///
/// Answers 202 before the host looks anything up, so neither the answer nor its timing says
/// whether the account exists.
pub(crate) async fn request_reset(
    State(state): State<Arc<AppState>>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let login = body.required_string("login");
    body.finish()?;

    if state.auth.is_none() {
        return Err(ApiError::authentication_disabled());
    }

    let Some(login) = login else {
        unreachable!("finishing the body refused a missing login");
    };
    let host = Arc::clone(&state.host);
    tokio::spawn(async move {
        if let Err(error) = host.request_password_reset(login).await {
            log::warn!("Failed to handle a password reset request. {error:?}");
        }
    });
    Ok(StatusCode::ACCEPTED.into_response())
}

/// Name the user a password reset token belongs to, so the console can show whose password
/// it sets.
pub(crate) async fn check_reset(
    State(state): State<Arc<AppState>>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let token = body.required_string("token");
    body.finish()?;

    if state.auth.is_none() {
        return Err(ApiError::authentication_disabled());
    }

    let Some(token) = token else {
        unreachable!("finishing the body refused a missing token");
    };
    match state.host.reset_user(token).await? {
        Some(user) => Ok(Json(json!({"username": user.payload["username"]})).into_response()),
        None => Err(ApiError::reset_invalid()),
    }
}

/// Set a new password with a password reset token and sign in.
pub(crate) async fn accept_reset(
    State(state): State<Arc<AppState>>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let token = body.required_string("token");
    let password = body.required_string("password");
    let kind = body.cookie();
    body.finish()?;

    let Some(settings) = state.auth.as_ref() else {
        return Err(ApiError::authentication_disabled());
    };

    let (Some(token), Some(password)) = (token, password) else {
        unreachable!("finishing the body refused missing fields");
    };
    match state.host.accept_reset(token, password).await? {
        Some(user) => settings.identity_response(user, None, kind),
        None => Err(ApiError::reset_invalid()),
    }
}

/// The name of the operating system account running the engine, when it also makes a valid
/// username, which setup suggests to a visitor on this machine.
pub(crate) fn account_name() -> Option<String> {
    ["USER", "USERNAME"]
        .into_iter()
        .find_map(|variable| std::env::var(variable).ok())
        .filter(|name| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|character| character.is_ascii_alphanumeric() || "_.-".contains(character))
        })
}

/// Whether a request comes straight from this machine rather than through a proxy.
///
/// A reverse proxy on this machine connects from loopback too, so any forwarding header
/// marks the request as remote.
fn is_local(extensions: &Extensions, headers: &HeaderMap) -> bool {
    let loopback = extensions
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|ConnectInfo(address)| address.ip().to_canonical().is_loopback());
    loopback
        && !["forwarded", "x-forwarded-for", "x-real-ip"]
            .into_iter()
            .any(|name| headers.contains_key(name))
}

/// Authenticate a username and password, answering with a fresh identity.
///
/// A disabled account is refused as not permitted.
pub(crate) async fn login(
    State(state): State<Arc<AppState>>,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let username = body.required_string("username");
    let password = body.required_string("password");
    let kind = body.cookie();
    body.finish()?;

    let Some(settings) = state.auth.as_ref() else {
        return Err(ApiError::authentication_disabled());
    };

    let (Some(username), Some(password)) = (username, password) else {
        unreachable!("finishing the body refused missing fields");
    };
    match state.host.verify_login(username, password).await? {
        // Checked only once the password matches, so a refusal reveals nothing to a guess.
        Some(user) if user.disabled => Err(ApiError::not_permitted()),
        Some(user) => settings.identity_response(user, None, kind),
        None => {
            tokio::time::sleep(WRONG_PASSWORD_DELAY).await;
            Err(ApiError::bad_credentials())
        }
    }
}

/// Issue a fresh identity for the current user.
///
/// A refreshed identity is the user's own, an impersonation marker never carries over.
pub(crate) async fn refresh(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let kind = body.cookie();
    body.finish()?;

    let Some(settings) = state.auth.as_ref() else {
        return Err(ApiError::authentication_disabled());
    };

    match state.identity(&headers).await? {
        Some(identity) => settings.identity_response(identity.user, None, kind),
        None => Err(ApiError::not_authenticated()),
    }
}

/// Delete the authorization cookie and answer with the identity that logged out.
pub(crate) async fn logout(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    match state.identity(&headers).await? {
        Some(identity) => {
            let mut response = Json(identity.to_json()).into_response();
            response
                .headers_mut()
                .insert(header::SET_COOKIE, cookie::delete());
            Ok(response)
        }
        None => Err(ApiError::not_authenticated()),
    }
}

/// Take on another user's identity.
///
/// The route reports itself missing rather than forbidden when the feature is off so a
/// default deployment has no trace of it to find. Chaining is prevented structurally,
/// the issued identity is the target's own so a second hop fails its admin gate.
pub(crate) async fn impersonate(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let mut body = Body::parse(&bytes)?;
    let target = body.required_uuid("user_id");
    let kind = body.cookie();
    body.finish()?;

    let Some(settings) = state.auth.as_ref() else {
        return Err(ApiError::authentication_disabled());
    };
    if !settings.allow_impersonate {
        return Err(ApiError::not_found());
    }

    let Some(identity) = state.identity(&headers).await? else {
        return Err(ApiError::not_authenticated());
    };
    if !identity.user.admin {
        return Err(ApiError::not_permitted());
    }

    let Some(target) = target else {
        unreachable!("finishing the body refused a missing target");
    };
    match state.host.user(target).await? {
        Some(user) => settings.identity_response(user, Some(identity.user.id), kind),
        None => Err(ApiError::not_found()),
    }
}

/// Change the caller's own password and answer a fresh identity.
///
/// Every older token of the account stops working because its password fingerprint no longer
/// matches, so the session that changed the password stays signed in only through the token
/// this answers.
pub(crate) async fn change_password(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    // The authenticated gate runs before body validation, which the wire contract
    // fixes, and a caller without a concrete user gets the bare envelope.
    let actor = state
        .admit(&headers, Gate::Authenticated, Resolution::Full)
        .await?;
    let (Some(user), Some(settings)) = (actor.user, state.auth.as_ref()) else {
        return Err(ApiError::http(StatusCode::UNAUTHORIZED));
    };
    let impersonated_by = crate::auth::bearer_token(&headers)
        .and_then(|token| settings.parse(&token))
        .and_then(|parsed| parsed.impersonated_by);

    let mut body = Body::parse(&bytes)?;
    let old_password = body.required_string("old_password");
    let new_password = body.required_string("new_password");
    let kind = body.cookie();
    body.finish()?;

    let (Some(old_password), Some(new_password)) = (old_password, new_password) else {
        unreachable!("finishing the body refused missing fields");
    };
    match state
        .host
        .change_password(user.id, old_password, new_password)
        .await?
    {
        Some(updated) => settings.identity_response(updated, impersonated_by, kind),
        None => {
            tokio::time::sleep(WRONG_PASSWORD_DELAY).await;
            Err(ApiError::bad_credentials())
        }
    }
}
