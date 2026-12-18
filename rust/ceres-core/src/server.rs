//! The native HTTP server bridge.
//!
//! Binds `ceres-server` into Python. A [`NativeServer`] binds eagerly at construction
//! so the control server's ephemeral port is known before anything serves, and serves
//! on the shared tokio runtime as an awaitable. The engine crosses the boundary the
//! other way through the host object, whose async methods answer the server's
//! [`Host`] calls
//! with one JSON envelope per result, `{"ok": ...}` carrying a user record or null,
//! `{"error": {"status", "envelope"}}` passing a typed error through verbatim,
//! `{"response": ...}` describing a body the server produces itself, and `{"live": ...}`
//! naming the live source a WebRTC session plays.

use std::net::ToSocketAddrs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};
use std::time::Duration;

use ceres_config::{Level, ServerWebrtcConfig};
use ceres_database::{RecordFilter, RecordStore, RecordTable};
use ceres_entities::{RecordAggregateRequest, RecordCountBucket};
use ceres_server::axum::Router;
use ceres_server::{
    Answer, AppConfig, AuthSettings, Authority, BoundServer, CertificateStatus, ConsolePaths,
    GateUser, Host, HostError, LiveSource, Notice, PasswordFingerprint, Report, Served, SetupCode,
    Stopper, StreamClose, UserRecord, WebrtcServer, apply_compression, apply_cors, build_router,
    redirect_router,
};
use pyo3::exceptions::{PyRuntimeError, PyValueError};
use pyo3::prelude::*;
use pyo3_stub_gen::derive::{gen_stub_pyclass, gen_stub_pymethods};
use serde_json::Value;
use serde_json::value::RawValue;
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::interop::to_value_error;
use crate::logging::{LevelInput, LogSink, hold_log_sink, release_log_sink};

/// What `NativeServer.certificate_status` answers: the expiry, startup's plan, and the
/// authority's warning.
type CertificateStatusTuple = (Option<i64>, Option<String>, Option<String>);

/// The Python engine as the server's host.
///
/// Host coroutines await on the event loop captured when serving starts, carried here
/// because the server's own tasks run on tokio threads with no ambient loop.
struct PyHost {
    host: Py<PyAny>,
    locals: Arc<OnceLock<pyo3_async_runtimes::TaskLocals>>,
    /// The native record store, when the engine's database supports one.
    ///
    /// Record requests inside the native filter subset serve through it without
    /// touching Python at all, including their authentication gate, and everything
    /// else falls back to the host's coroutines.
    store: Option<Arc<RecordStore>>,
}

impl PyHost {
    /// Await one host method, answering with whatever it returned.
    ///
    /// Host coroutines run on the event loop captured when serving started because the
    /// server's own tasks run on tokio threads with no ambient loop of their own. Dropping
    /// the returned future, as the server does when a client disconnects, cancels the
    /// coroutine's task.
    async fn await_call<A>(&self, method: &str, arguments: A) -> Result<Py<PyAny>, String>
    where
        A: for<'py> pyo3::call::PyCallArgs<'py> + Send,
    {
        let (sender, receiver) = oneshot::channel();
        let call = Python::attach(|py| {
            let locals = self.locals.get().ok_or_else(|| {
                PyRuntimeError::new_err("the host cannot answer before the server serves")
            })?;
            let coroutine = self.host.bind(py).call_method1(method, arguments)?;
            // A context entered on one thread cannot be entered on another at once, so each
            // call runs the scheduling in a copy, which its task then copies in turn.
            let context = locals.context(py).call_method0("copy")?;
            let future = context.call_method1(
                "run",
                (
                    py.import("asyncio")?.getattr("run_coroutine_threadsafe")?,
                    coroutine,
                    locals.event_loop(py),
                ),
            )?;
            future.call_method1(
                "add_done_callback",
                (HostCallCompleter {
                    sender: Some(sender),
                },),
            )?;
            PyResult::Ok(HostCall {
                future: Some(future.unbind()),
            })
        })
        .map_err(|error| error.to_string())?;

        let result = receiver.await;
        call.finish();
        match result {
            Ok(outcome) => outcome.map_err(|error| error.to_string()),
            Err(_) => Err("the host dropped the call without answering".into()),
        }
    }

    /// Await one host method, answering with the JSON envelope it returned.
    async fn call<A>(&self, method: &str, arguments: A) -> Result<String, String>
    where
        A: for<'py> pyo3::call::PyCallArgs<'py> + Send,
    {
        let result = self.await_call(method, arguments).await?;
        Python::attach(|py| result.extract::<String>(py)).map_err(|error| error.to_string())
    }
}

/// One host coroutine scheduled on the engine's event loop, cancelled when dropped unanswered.
struct HostCall {
    future: Option<Py<PyAny>>,
}

impl HostCall {
    /// Forget the call once it answered, so dropping it cancels nothing.
    fn finish(mut self) {
        // PyO3 defers the reference drop until a thread next holds the interpreter.
        self.future = None;
    }
}

impl Drop for HostCall {
    fn drop(&mut self) {
        let Some(future) = self.future.take() else {
            return;
        };

        // The interpreter may be finalizing as the server shuts down, when nothing is
        // left to cancel.
        let _ = Python::try_attach(|py| {
            if let Err(error) = future.bind(py).call_method0("cancel") {
                log::warn!("a host call could not be cancelled: {error}");
            }
        });
    }
}

/// The done callback that hands a host call's outcome back to the awaiting server task.
#[pyclass]
struct HostCallCompleter {
    sender: Option<oneshot::Sender<PyResult<Py<PyAny>>>>,
}

#[pymethods]
impl HostCallCompleter {
    fn __call__(&mut self, future: &Bound<PyAny>) {
        let outcome = future.call_method0("result").map(Bound::unbind);
        if let Some(sender) = self.sender.take() {
            // The receiver is gone when the server stopped waiting, which cancelled the call.
            let _ = sender.send(outcome);
        }
    }
}

/// Call one host method returning a user record envelope.
macro_rules! host_call {
    ($self:ident, $method:literal, ($($argument:expr),*)) => {{
        let envelope = $self
            .call($method, ($($argument,)*))
            .await
            .map_err(HostError::Internal)?;
        Envelope::parse(&envelope)
            .map_err(HostError::Internal)?
            .into_user_record()
    }};
}

#[async_trait::async_trait]
impl Host for PyHost {
    async fn user(&self, id: Uuid) -> Result<Option<UserRecord>, HostError> {
        host_call!(self, "user", (id))
    }

    async fn verify_login(
        &self,
        username: String,
        password: String,
    ) -> Result<Option<UserRecord>, HostError> {
        host_call!(self, "verify_login", (username, password))
    }

    async fn has_users(&self) -> Result<bool, HostError> {
        let envelope = self
            .call("has_users", ())
            .await
            .map_err(HostError::Internal)?;
        Envelope::parse(&envelope)
            .map_err(HostError::Internal)?
            .into_flag()
    }

    async fn create_first_user(
        &self,
        username: String,
        email: String,
        password: String,
        admin: bool,
    ) -> Result<Option<UserRecord>, HostError> {
        host_call!(
            self,
            "create_first_user",
            (username, email, password, admin)
        )
    }

    async fn invited_user(&self, token: String) -> Result<Option<UserRecord>, HostError> {
        host_call!(self, "invited_user", (token))
    }

    async fn accept_invite(
        &self,
        token: String,
        password: String,
    ) -> Result<Option<UserRecord>, HostError> {
        host_call!(self, "accept_invite", (token, password))
    }

    async fn password_resets(&self) -> Result<bool, HostError> {
        let envelope = self
            .call("password_resets", ())
            .await
            .map_err(HostError::Internal)?;
        Envelope::parse(&envelope)
            .map_err(HostError::Internal)?
            .into_flag()
    }

    async fn request_password_reset(&self, login: String) -> Result<(), HostError> {
        self.call("request_password_reset", (login,))
            .await
            .map(|_| ())
            .map_err(HostError::Internal)
    }

    async fn reset_user(&self, token: String) -> Result<Option<UserRecord>, HostError> {
        host_call!(self, "reset_user", (token))
    }

    async fn accept_reset(
        &self,
        token: String,
        password: String,
    ) -> Result<Option<UserRecord>, HostError> {
        host_call!(self, "accept_reset", (token, password))
    }

    async fn change_password(
        &self,
        user: Uuid,
        old_password: String,
        new_password: String,
    ) -> Result<Option<UserRecord>, HostError> {
        host_call!(self, "change_password", (user, old_password, new_password))
    }

    async fn operate(&self, operation: &str, arguments: Value) -> Result<Answer, HostError> {
        let envelope = self
            .call("operate", (operation.to_string(), arguments.to_string()))
            .await
            .map_err(HostError::Internal)?;
        Envelope::parse(&envelope)
            .map_err(HostError::Internal)?
            .into_answer()
    }

    async fn next_chunk(&self, handle: u64) -> Result<Option<Vec<u8>>, HostError> {
        let chunk = self
            .await_call("next_chunk", (handle,))
            .await
            .map_err(HostError::Internal)?;
        Python::attach(|py| chunk.extract::<Option<Vec<u8>>>(py)).map_err(|error| {
            HostError::Internal(format!("the host answered with no chunk. {error}"))
        })
    }

    async fn stream_open(&self, operation: &str, arguments: Value) -> Result<u64, StreamClose> {
        let envelope = self
            .call(
                "stream_open",
                (operation.to_string(), arguments.to_string()),
            )
            .await
            .map_err(StreamClose::internal)?;
        match Envelope::parse(&envelope)
            .map_err(StreamClose::internal)?
            .into_stream_message()?
        {
            StreamMessage::Text(handle) => handle
                .parse()
                .map_err(|_| StreamClose::internal("the host returned no stream handle")),
            StreamMessage::End => Err(StreamClose::internal("the host opened no stream")),
        }
    }

    async fn stream_next(&self, handle: u64) -> Result<Option<String>, StreamClose> {
        let envelope = self
            .call("stream_next", (handle,))
            .await
            .map_err(StreamClose::internal)?;
        match Envelope::parse(&envelope)
            .map_err(StreamClose::internal)?
            .into_stream_message()?
        {
            StreamMessage::Text(message) => Ok(Some(message)),
            StreamMessage::End => Ok(None),
        }
    }

    async fn stream_close(&self, handle: u64) {
        let _ = self.call("stream_close", (handle,)).await;
    }

    async fn native_gate_user(&self, id: Uuid) -> Option<Option<GateUser>> {
        let store = self.store.as_ref()?;
        match store.gate_user(id).await {
            Ok(found) => Some(found.map(|gate| GateUser {
                id: gate.id,
                admin: gate.admin,
                disabled: gate.disabled,
                password: PasswordFingerprint::of(&gate.password),
            })),
            // A store failure falls back to the full lookup rather than erroring.
            Err(_) => None,
        }
    }

    async fn native_records(&self, table: &str, pairs: &[(String, String)]) -> Option<String> {
        let store = self.store.as_ref()?;
        let table = RecordTable::parse(table).ok()?;
        let filter = RecordFilter::parse(table, pairs)
            .ok()?
            .with_limit_cap(table.listing_cap())
            .ok()?;
        let records = store.fetch_filter(&filter).await.ok()?;
        String::from_utf8(records.to_json_array().ok()?).ok()
    }

    async fn native_record_count(&self, table: &str, pairs: &[(String, String)]) -> Option<String> {
        let store = self.store.as_ref()?;
        let table = RecordTable::parse(table).ok()?;
        let filter = RecordFilter::parse(table, pairs).ok()?;
        let count = store.count_filter(&filter).await.ok()?;
        Some(count.to_string())
    }

    async fn native_record_counts(
        &self,
        table: &str,
        pairs: &[(String, String)],
        bucket: RecordCountBucket,
    ) -> Option<String> {
        let store = self.store.as_ref()?;
        let table = RecordTable::parse(table).ok()?;
        let filter = RecordFilter::parse(table, pairs).ok()?;
        let counts = store.count_by(&filter, pairs, bucket).await.ok()?;
        serde_json::to_string(&counts).ok()
    }

    async fn native_record_aggregate(
        &self,
        table: &str,
        pairs: &[(String, String)],
        request: &RecordAggregateRequest,
    ) -> Option<String> {
        let store = self.store.as_ref()?;
        let table = RecordTable::parse(table).ok()?;
        RecordFilter::parse(table, pairs).ok()?;
        let aggregate = store
            .aggregate(table, pairs, request.clone(), chrono::Utc::now())
            .await
            .ok()?;
        serde_json::to_string(&aggregate).ok()
    }

    async fn native_record(&self, table: &str, id: Uuid) -> Option<String> {
        let store = self.store.as_ref()?;
        let table = RecordTable::parse(table).ok()?;
        let pairs = [
            ("id".to_string(), id.to_string()),
            ("limit".to_string(), "1".to_string()),
        ];
        let filter = RecordFilter::parse(table, &pairs).ok()?;
        let records = store.fetch_filter(&filter).await.ok()?;
        String::from_utf8(records.to_json_first().ok()?).ok()
    }
}

/// A host result envelope, its payloads borrowed verbatim from the serialized text.
///
/// One shape covers every host method. Operations answer with `ok`, `error`, `response`,
/// or `live`, and streams answer with `ok`, `message`, `end`, or `close`. Payload
/// slices stay raw so a record dump the engine already serialized crosses into the
/// response body without ever parsing into a value tree here.
#[derive(serde::Deserialize)]
struct Envelope<'a> {
    #[serde(borrow)]
    ok: Option<&'a RawValue>,
    error: Option<TypedError<'a>>,
    response: Option<Described>,
    live: Option<Live>,
    close: Option<Close>,
    end: Option<bool>,
    message: Option<String>,
}

/// The `error` member, a typed refusal's status and verbatim envelope.
#[derive(serde::Deserialize)]
struct TypedError<'a> {
    status: Option<u16>,
    #[serde(borrow)]
    envelope: Option<&'a RawValue>,
}

/// The `response` member, a body the server produces itself.
#[derive(serde::Deserialize)]
struct Described {
    status: Option<u16>,
    #[serde(default)]
    headers: Vec<(String, String)>,
    file: Option<std::path::PathBuf>,
    handle: u64,
}

/// The `live` member, the source a procedure's output reads, for a browser to play directly.
#[derive(serde::Deserialize)]
struct Live {
    url: String,
    transport: String,
    copy: bool,
    reconnect: bool,
    /// Seconds, `None` to wait on a silent source forever.
    stall_timeout: Option<f64>,
    handle: u64,
}

impl Live {
    fn into_answer(self) -> Result<Answer, HostError> {
        let stall_timeout = self
            .stall_timeout
            .map(Duration::try_from_secs_f64)
            .transpose()
            .map_err(|error| HostError::Internal(format!("unusable stall timeout. {error}")))?;
        let source = LiveSource {
            url: self.url,
            transport: self.transport,
            copy: self.copy,
            reconnect: self.reconnect,
            stall_timeout,
        };
        Ok(Answer::Live {
            source,
            handle: self.handle,
        })
    }
}

/// The `close` member, why a stream refused to open or stopped early.
#[derive(serde::Deserialize)]
struct Close {
    code: Option<u16>,
    reason: Option<String>,
}

/// The `ok` member of a user lookup.
#[derive(serde::Deserialize)]
struct RecordFields {
    id: Uuid,
    #[serde(default)]
    admin: bool,
    #[serde(default)]
    disabled: bool,
    /// The stored password hash, fingerprinted here so it never reaches a response.
    password: String,
    #[serde(default)]
    payload: Value,
}

/// What a stream envelope carried.
enum StreamMessage {
    Text(String),
    End,
}

impl<'a> Envelope<'a> {
    fn parse(envelope: &'a str) -> Result<Self, String> {
        serde_json::from_str(envelope)
            .map_err(|error| format!("unparseable host envelope. {error}"))
    }

    /// The typed error the envelope reports, when it reports one.
    fn typed_error(&self) -> Option<HostError> {
        let error = self.error.as_ref()?;
        Some(HostError::Typed {
            status: error.status.unwrap_or(500),
            envelope: error
                .envelope
                .map(|envelope| envelope.get().to_string())
                .unwrap_or_else(|| "null".to_string()),
        })
    }

    /// The answer an operation envelope carries.
    fn into_answer(self) -> Result<Answer, HostError> {
        if let Some(error) = self.typed_error() {
            return Err(error);
        }

        // A described response arrives in its own envelope member rather than inside
        // the payload so data an operation returns can never be mistaken for one.
        if let Some(described) = self.response {
            return Ok(Answer::Served(Served {
                status: described.status.unwrap_or(200),
                headers: described.headers,
                file: described.file,
                handle: described.handle,
            }));
        }
        if let Some(live) = self.live {
            return live.into_answer();
        }

        Ok(Answer::Payload(
            self.ok
                .map(|payload| payload.get().to_string())
                .unwrap_or_else(|| "null".to_string()),
        ))
    }

    /// The boolean a question's envelope carries.
    fn into_flag(self) -> Result<bool, HostError> {
        if let Some(error) = self.typed_error() {
            return Err(error);
        }

        let answer = self.ok.map_or("null", |answer| answer.get());
        serde_json::from_str(answer)
            .map_err(|error| HostError::Internal(format!("malformed host answer. {error}")))
    }

    /// The user record a lookup envelope carries, `None` when it names nobody.
    fn into_user_record(self) -> Result<Option<UserRecord>, HostError> {
        if let Some(error) = self.typed_error() {
            return Err(error);
        }

        let Some(record) = self.ok.filter(|record| record.get() != "null") else {
            return Ok(None);
        };
        let fields: RecordFields = serde_json::from_str(record.get())
            .map_err(|error| HostError::Internal(format!("malformed user record. {error}")))?;

        Ok(Some(UserRecord {
            id: fields.id,
            admin: fields.admin,
            disabled: fields.disabled,
            password: PasswordFingerprint::of(&fields.password),
            payload: fields.payload,
        }))
    }

    /// The message a stream envelope carries, its end, or the close it reported.
    fn into_stream_message(self) -> Result<StreamMessage, StreamClose> {
        if let Some(close) = self.close {
            return Err(StreamClose {
                code: close.code.unwrap_or(1011),
                reason: close.reason.unwrap_or_default(),
            });
        }

        if self.end.is_some() {
            return Ok(StreamMessage::End);
        }

        if let Some(message) = self.message {
            return Ok(StreamMessage::Text(message));
        }

        match self.ok {
            Some(payload) => Ok(StreamMessage::Text(payload.get().to_string())),
            None => Ok(StreamMessage::End),
        }
    }
}

/// Serve the OpenAPI document describing the API, as JSON text.
#[pyo3_stub_gen::derive::gen_stub_pyfunction]
#[pyfunction]
pub fn openapi_schema(version: &str) -> PyResult<String> {
    ceres_server::openapi_document(version)
        .to_json()
        .map_err(to_value_error)
}

/// A natively-served HTTP application.
///
/// Binds at construction so the real port is known immediately, and serves as an
/// awaitable until stopped. The web form carries the console on either listener and
/// terminates TLS on the HTTPS one, the CLI form binds loopback on an ephemeral port and
/// requires its token instead, and the redirect form answers plain HTTP with a temporary
/// redirect to the HTTPS listener.
#[gen_stub_pyclass]
#[pyclass(module = "ceres.__internal__.core", frozen)]
pub struct NativeServer {
    state: Mutex<Option<(BoundServer, Router)>>,
    stopper: Stopper,
    port: u16,
    locals: Arc<OnceLock<pyo3_async_runtimes::TaskLocals>>,
    /// Whether the server still holds the sink carrying the native crates' records to the
    /// engine's log.
    holds_log: AtomicBool,
}

/// Send a listener's certificate notices to `sink`, dropping them without one.
fn reporting(sink: Option<Arc<LogSink>>) -> Report {
    Arc::new(move |notice| {
        let Some(sink) = &sink else {
            return;
        };
        match notice {
            Notice::Info(message) => sink.write("info", message),
            Notice::Warning(message) => sink.write("warning", message),
        }
    })
}

/// The WebRTC server the web listeners share, since HTTPS and HTTP serve one media port.
///
/// It closes with the last listener holding it, so a restarted engine binds afresh.
static WEBRTC: Mutex<Weak<WebrtcServer>> = Mutex::new(Weak::new());

/// Returns the shared WebRTC server, binding it at `bind` when no listener holds one, or `None`
/// when `config` is not set.
///
/// A port that cannot be bound fails the listener, as an HTTP port does. A name resolving to
/// several addresses binds the first that works, as `TcpListener::bind` does.
fn shared_webrtc(
    bind: &str,
    config: Option<&ServerWebrtcConfig>,
) -> PyResult<Option<Arc<WebrtcServer>>> {
    let Some(config) = config else {
        return Ok(None);
    };
    let mut shared = WEBRTC.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(server) = shared.upgrade() {
        return Ok(Some(server));
    }
    let port = config.port;
    let refused = |error: std::io::Error| {
        to_value_error(format!("cannot bind UDP {bind}:{port} for WebRTC. {error}"))
    };
    // The server's event loop runs on the runtime the listeners serve on.
    let _runtime = pyo3_async_runtimes::tokio::get_runtime().enter();
    let mut failure = std::io::Error::from(std::io::ErrorKind::AddrNotAvailable);
    for address in (bind, port).to_socket_addrs().map_err(refused)? {
        match WebrtcServer::bind(address.ip(), config) {
            Ok(server) => {
                let server = Arc::new(server);
                *shared = Arc::downgrade(&server);
                return Ok(Some(server));
            }
            Err(error) => failure = error,
        }
    }
    Err(refused(failure))
}

impl NativeServer {
    /// Lets go of the engine log's sink, once however often it is called.
    fn release_log(&self) {
        if self.holds_log.swap(false, Ordering::AcqRel) {
            release_log_sink();
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn build(
        host: Py<PyAny>,
        records: Option<&crate::store::Store>,
        config: &ceres_config::ServerConfig,
        bind: &str,
        port: u16,
        console: Option<ConsolePaths>,
        cli_token: Option<String>,
        setup_code: Option<SetupCode>,
        authority: Option<Authority>,
        webrtc: Option<Arc<WebrtcServer>>,
        tls: Option<&ceres_config::ServerHttpsConfig>,
        locals: Arc<OnceLock<pyo3_async_runtimes::TaskLocals>>,
        sink: Option<Arc<LogSink>>,
    ) -> PyResult<Self> {
        let auth = config
            .authentication
            .as_ref()
            .map(|authentication| -> PyResult<AuthSettings> {
                let duration = chrono::TimeDelta::from_std(authentication.duration.duration())
                    .map_err(to_value_error)?;
                Ok(AuthSettings::new(
                    &authentication.secret,
                    duration,
                    authentication.allow_impersonate,
                ))
            })
            .transpose()?;

        let router = build_router(AppConfig {
            authority,
            webrtc,
            console,
            cli_token,
            setup_code,
            version: env!("CARGO_PKG_VERSION").to_string(),
            auth,
            host: Arc::new(PyHost {
                host,
                locals: locals.clone(),
                store: records.map(|reader| reader.store.clone()),
            }),
        });

        // The layer added last sits outermost so compression applies first to put
        // the cross-origin headers outside it, which the wire contract fixes.
        let router = apply_compression(router, config.compression.as_ref());
        let router = apply_cors(router, config.cors.as_ref());

        let holds_log = sink.is_some();
        let mut server = BoundServer::bind(bind, port).map_err(to_value_error)?;
        if let Some(https) = tls {
            server = server
                .with_tls(https, reporting(sink))
                .map_err(to_value_error)?;
        }

        let stopper = server.stopper();
        let port = server.port();
        Ok(Self {
            state: Mutex::new(Some((server, router))),
            stopper,
            port,
            locals,
            holds_log: AtomicBool::new(holds_log),
        })
    }
}

#[gen_stub_pymethods]
#[pymethods]
impl NativeServer {
    /// Bind the web application, serving the console and API on the HTTPS listener when
    /// `tls` is true and on the plain HTTP listener otherwise.
    ///
    /// The HTTPS listener issues a managed certificate first when it is due and renews it
    /// while serving, telling `log` what it issued and when renewal fails. Either listener
    /// offers the managed certificate's authority at `/ca.crt`, and both share one WebRTC
    /// media port when `webrtc` is set.
    ///
    /// While the listener serves, the native crates' log records at `log_level` and above go
    /// to `log` too, until `stop`.
    ///
    /// `setup_code` admits first-account setup from another machine while no user
    /// exists, written `XXXX-XXXX` in Crockford's base32. Raises `ValueError` when it is
    /// malformed.
    #[staticmethod]
    #[pyo3(signature = (host, config, console_directory, favicon_ico, favicon_png, favicon_svg, *, tls, records=None, log=None, log_level=None, setup_code=None))]
    #[allow(clippy::too_many_arguments)]
    fn web(
        #[gen_stub(override_type(type_repr = "typing.Any"))] host: Py<PyAny>,
        config: &crate::ServerConfig,
        console_directory: std::path::PathBuf,
        favicon_ico: std::path::PathBuf,
        favicon_png: std::path::PathBuf,
        favicon_svg: std::path::PathBuf,
        tls: bool,
        records: Option<&crate::store::Store>,
        #[gen_stub(override_type(type_repr = "typing.Any"))] log: Option<Py<PyAny>>,
        log_level: Option<LevelInput>,
        setup_code: Option<&str>,
    ) -> PyResult<Self> {
        let setup_code = setup_code
            .map(|code| {
                SetupCode::parse(code)
                    .ok_or_else(|| PyValueError::new_err(format!("malformed setup code {code:?}")))
            })
            .transpose()?;
        let config = &config.inner;
        let locals = Arc::new(OnceLock::new());
        // Held from before the WebRTC server binds, so the port it binds reaches the log.
        let sink = log.map(|log| {
            let sink = Arc::new(LogSink::new(log, locals.clone()));
            hold_log_sink(sink.clone(), log_level.map_or(Level::Info, |level| level.0));
            sink
        });
        let built = Self::web_holding(
            host,
            config,
            ConsolePaths {
                directory: console_directory,
                favicon_ico,
                favicon_png,
                favicon_svg,
            },
            tls,
            records,
            setup_code,
            locals,
            sink.clone(),
        );
        // A server that never binds never stops, so it lets go of the sink here.
        if built.is_err() && sink.is_some() {
            release_log_sink();
        }
        built
    }

    /// Bind the plain HTTP listener that redirects every request to the HTTPS listener
    /// bound on `https_port`, except `/ca.crt`, which it serves in place.
    #[staticmethod]
    fn redirect(config: &crate::ServerConfig, https_port: u16) -> PyResult<Self> {
        let config = &config.inner;
        let http = config
            .http
            .as_ref()
            .ok_or_else(|| PyValueError::new_err("the HTTP listener is not configured"))?;
        let server = BoundServer::bind(&config.bind, http.port).map_err(to_value_error)?;
        let stopper = server.stopper();
        let port = server.port();
        Ok(Self {
            state: Mutex::new(Some((
                server,
                redirect_router(https_port, config.https.as_ref().and_then(Authority::of)),
            ))),
            stopper,
            port,
            locals: Arc::new(OnceLock::new()),
            holds_log: AtomicBool::new(false),
        })
    }
}

impl NativeServer {
    /// Binds the web application for `web`, once the engine log's sink is held.
    #[allow(clippy::too_many_arguments)]
    fn web_holding(
        host: Py<PyAny>,
        config: &ceres_config::ServerConfig,
        console: ConsolePaths,
        tls: bool,
        records: Option<&crate::store::Store>,
        setup_code: Option<SetupCode>,
        locals: Arc<OnceLock<pyo3_async_runtimes::TaskLocals>>,
        sink: Option<Arc<LogSink>>,
    ) -> PyResult<Self> {
        let webrtc = shared_webrtc(&config.bind, config.webrtc.as_ref())?;
        let (port, tls) = if tls {
            let https = config
                .https
                .as_ref()
                .ok_or_else(|| PyValueError::new_err("the HTTPS listener is not configured"))?;
            (https.port, Some(https))
        } else {
            let http = config
                .http
                .as_ref()
                .ok_or_else(|| PyValueError::new_err("the HTTP listener is not configured"))?;
            (http.port, None)
        };
        Self::build(
            host,
            records,
            config,
            &config.bind,
            port,
            Some(console),
            None,
            setup_code,
            config.https.as_ref().and_then(Authority::of),
            webrtc,
            tls,
            locals,
            sink,
        )
    }
}

#[gen_stub_pymethods]
#[pymethods]
impl NativeServer {
    /// Read the HTTPS certificate the way the listener does, without writing anything, and
    /// answer when it expires, in seconds since the Unix epoch, what startup does to a
    /// managed one, and the warning a managed one's authority draws close to expiry.
    ///
    /// The expiry is `None` when startup issues the first managed certificate, the plan is
    /// `None` when startup keeps the current one, and the warning is `None` while the
    /// authority has more than 30 days left. Answers `None` when no HTTPS listener is
    /// configured. Raises `ValueError` naming the file when a certificate, key, or authority
    /// cannot be read or the authority cannot sign.
    #[staticmethod]
    fn certificate_status(
        config: &crate::ServerConfig,
    ) -> PyResult<Option<CertificateStatusTuple>> {
        config
            .inner
            .https
            .as_ref()
            .map(|https| {
                CertificateStatus::current(https)
                    .map(|status| (status.expires, status.plan, status.warning))
                    .map_err(to_value_error)
            })
            .transpose()
    }

    /// Bind the CLI control application on an ephemeral loopback port.
    #[staticmethod]
    #[pyo3(signature = (host, config, token, records=None))]
    fn cli(
        #[gen_stub(override_type(type_repr = "typing.Any"))] host: Py<PyAny>,
        config: &crate::ServerConfig,
        token: String,
        records: Option<&crate::store::Store>,
    ) -> PyResult<Self> {
        Self::build(
            host,
            records,
            &config.inner,
            "127.0.0.1",
            0,
            None,
            Some(token),
            None,
            None,
            None,
            None,
            Arc::new(OnceLock::new()),
            None,
        )
    }

    /// The port the server actually bound.
    #[getter]
    fn port(&self) -> u16 {
        self.port
    }

    /// Serve until stopped, as an awaitable.
    fn serve<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyAny>> {
        // The host's coroutines run on the loop this call arrives on.
        let _ = self
            .locals
            .set(pyo3_async_runtimes::tokio::get_current_locals(py)?);
        let (server, router) = self
            .state
            .lock()
            .expect("the server state mutex cannot poison")
            .take()
            .ok_or_else(|| PyRuntimeError::new_err("the server is already serving"))?;
        pyo3_async_runtimes::tokio::future_into_py(py, async move {
            server
                .serve(router)
                .await
                .map_err(|error| PyRuntimeError::new_err(error.to_string()))
        })
    }

    /// Stop the server, letting in-flight requests finish within the grace period.
    ///
    /// The native crates' records stop reaching the engine's log here, while its event loop
    /// still runs, once no other listener carries them.
    #[pyo3(signature = (grace = 5.0))]
    fn stop(&self, grace: f64) {
        self.release_log();
        self.stopper.stop(Duration::from_secs_f64(grace));
    }
}

impl Drop for NativeServer {
    fn drop(&mut self) {
        self.release_log();
    }
}
