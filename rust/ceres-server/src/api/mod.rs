//! The API's route families.
//!
//! One module per family, mirroring how the routes group on the wire. Handlers parse
//! and gate natively, reach the engine through the host for anything it owns, and
//! answer in the exact wire shapes the API contract fixes.

pub(crate) mod auth;
pub(crate) mod config;
pub(crate) mod dispatch;
pub(crate) mod files;
pub(crate) mod records;
pub(crate) mod schema;
pub(crate) mod served;
pub(crate) mod streams;
pub(crate) mod whep;

/// Collect a raw query string into ordered pairs, percent-decoded.
pub(crate) fn query_pairs(query: Option<String>) -> Vec<(String, String)> {
    let Some(query) = query else {
        return Vec::new();
    };

    form_urlencoded::parse(query.as_bytes())
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect()
}

/// Describe every route the server serves, for the OpenAPI document.
pub(crate) fn documented_routes() -> Vec<schema::Documented> {
    use utoipa::openapi::HttpMethod;

    use crate::api::schema::Documented;

    /// Write the routes whose handlers are hand-written rather than declared.
    macro_rules! described {
        ($($method:ident $path:expr => $summary:expr, $tag:literal
            $(, params($($parameter:literal),+))? $(, open: $open:literal)?;)*) => {
            vec![$(Documented {
                method: HttpMethod::$method,
                path: $path,
                summary: $summary,
                parameters: &[$($($parameter),+)?],
                secured: !(false $(|| $open)?),
                tag: $tag,
            }),*]
        };
    }

    let mut routes = described! {
        Get "/api/alive" => "Report that the server is alive.", "engine", open: true;
        Get "/api" => "Redirect to the OpenAPI document.", "engine", open: true;
        Get "/api/openapi.json" => "Serve the OpenAPI document.", "engine", open: true;
        Post "/api/auth/login" => "Authenticate and receive an identity.", "auth", open: true;
        Post "/api/auth/setup" => "Create the first account while no user exists.", "auth", open: true;
        Post "/api/auth/invite/check" => "Name the user an invite token belongs to.", "auth", open: true;
        Post "/api/auth/invite" => "Accept an invite by setting a password.", "auth", open: true;
        Post "/api/auth/reset/request" => "Mail a password reset link to the user a username or email address names.", "auth", open: true;
        Post "/api/auth/reset/check" => "Name the user a password reset token belongs to.", "auth", open: true;
        Post "/api/auth/reset" => "Set a new password with a password reset token.", "auth", open: true;
        Post "/api/auth/refresh" => "Reissue the caller's identity.", "auth", open: true;
        Post "/api/auth/logout" => "Delete the authorization cookie.", "auth", open: true;
        Post "/api/auth/impersonate" => "Take on another user's identity.", "auth", open: true;
        Post "/api/auth/change-password" => "Change the caller's password.", "auth";
        Get "/api/auth/me" => "Return the caller's identity.", "auth", open: true;
        Get "/api/auth/features" => "Report optional behavior the console adapts to.", "auth", open: true;
        Get "/api/config" => "Serve the whole configuration.", "config";
        Get "/api/config/service" => "Serve the service configuration.", "config";
        Get "/api/config/server" => "Serve the server configuration.", "config";
        Get "/api/config/database" => "Serve the database configuration.", "config";
        Get "/api/config/console" => "Serve the console configuration.", "config", open: true;
        Get "/api/statuses" => "List component statuses, or stream them.", "statuses";
        Post whep::OPEN => "Play a procedure's live video over WebRTC, access checked by the operation.",
            "procedures", params("id", "second"), open: true;
        Delete whep::CLOSE => "End a WebRTC session.", "procedures",
            params("id", "second", "session"), open: true;
        Get "/api/files/{mount}" =>
            "List the top directory of an engine mount.", "files", params("mount");
        Get "/api/files/{mount}/{*path}" =>
            "List a directory, serve a file, or describe an entry under a mount. A component \
            mount's path starts with its name, after its address in `mount`.", "files",
            params("mount", "path");
        Put "/api/files/{mount}/{*path}" =>
            "Upload a file, or create a directory with `?directory`, under a mount.", "files",
            params("mount", "path");
        Patch "/api/files/{mount}/{*path}" =>
            "Rename or move an entry to another path under the same mount.", "files",
            params("mount", "path");
        Delete "/api/files/{mount}/{*path}" =>
            "Delete a file, or a directory with `?recursive` when it is not empty.", "files",
            params("mount", "path");
    };

    macro_rules! record_tables {
        ($($module:ident => $name:literal;)*) => {
            $(routes.extend(described! {
                Get concat!("/api/", $name) => concat!("List ", $name, ", or stream them."), $name;
                Get concat!("/api/", $name, "/count") => concat!("Count ", $name, "."), $name;
                Get concat!("/api/", $name, "/aggregate") =>
                    concat!("Total ", $name, " per calendar bucket and dimension."), $name;
                Get concat!("/api/", $name, "/{id}") => concat!("Fetch one of the ", $name, "."),
                    $name, params("id");
            });)*
        };
    }

    records::for_each_record_table!(record_tables);
    routes.extend(dispatch::documented());
    routes.extend(streams::documented());
    routes
}
