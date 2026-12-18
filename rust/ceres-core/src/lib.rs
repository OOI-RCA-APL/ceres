//! The `ceres_core` Python extension module.
//!
//! Exposes the native configuration types to Python. Validation and semantics live in the
//! `ceres-config` crate, this module only carries them across the boundary. The classes
//! integrate with Pydantic on the Python side through thin subclasses in `ceres.config`.
//!
//! Each class is declared once through the `python_config!` macro, which generates the whole
//! binding surface. The type stubs in `ceres/__internal__/core.pyi` are generated from these
//! by the `stub_gen` binary. Regenerate them after changing the module's surface.

pub mod backlog;
pub mod binary;
pub mod connection;
pub mod database;
pub mod entities;
pub mod filters;
pub mod interop;
pub mod logging;
pub mod mail;
pub mod media;
pub mod metrics;
pub mod migrations;
pub mod server;
pub mod store;
pub mod writer;

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

use ceres_config::{
    ByteSize, EmailSecurity, EngineMount, MaybeSequence, MountAccess, Name,
    ServerCertificateConfig, TimeDelta, TlsVersion,
};
use ceres_macros::python_config;
use pyo3::prelude::*;

/// Rust allocations go through mimalloc. The engine process runs for months and the
/// native half's server, store, and row decoding churn allocations constantly so the
/// allocator's fragmentation resistance over long uptimes is what this buys. Python's
/// own allocations are untouched, CPython manages those itself.
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

python_config! {
    /// Process-level options applied when running the engine as a system service.
    ServiceConfig(ceres_config::ServiceConfig, ceres_config::RawServiceConfig) {
        /// Service name registered with the operating system.
        name: Option<Name>,
        /// User the service runs as.
        user: Option<Name>,
        /// Optional path to redirect standard output to.
        stdout: Option<PathBuf>,
        /// Optional path to redirect standard error to.
        stderr: Option<PathBuf>,
    }

    /// Branding and layout options for the engine's web console.
    ConsoleConfig(ceres_config::ConsoleConfig, ceres_config::RawConsoleConfig) {
        /// Title shown in the console's browser tab and header.
        title: Option<String>,
        /// Short text shown as a chip at the right of the console's header, marking what this
        /// deployment is, such as `staging` or the branch a development server runs.
        label: Option<String>,
        /// Path to a favicon image served by the console.
        favicon: Option<PathBuf>,
        /// Address people reach the console at, such as `https://ceres.example.com`. Links in
        /// mail point here, and `email` requires it.
        url: Option<String>,
    }

    /// The mail server the engine sends password reset and invitation mail through.
    EmailConfig(ceres_config::EmailConfig, ceres_config::RawEmailConfig) {
        /// Host name of the mail server.
        host: String,
        /// Port of the mail server, 465 for `tls`, 587 for `starttls` and 25 for `none` when
        /// omitted.
        port: u16,
        /// How the connection is secured: `"tls"`, `"starttls"` or `"none"`.
        #[python(any = "str")]
        security: EmailSecurity,
        /// User to sign in to the mail server as.
        username: Option<String>,
        /// Password to sign in to the mail server with.
        password: Option<ceres_config::Secret>,
        /// Sender of every mail, as `address@example.com` or `Name <address@example.com>`.
        sender: String,
    }

    /// How late a scheduled job, pruner, or exporter run may still start.
    SchedulingConfig(ceres_config::SchedulingConfig, ceres_config::RawSchedulingConfig) {
        /// How late a scheduled run may start, unset for however late. A later run is skipped,
        /// and runs missed together start once.
        grace: Option<TimeDelta>,
    }

    /// How often the engine measures the resources it uses and how long it keeps their metrics.
    EngineMetricsConfig(ceres_config::EngineMetricsConfig, ceres_config::RawEngineMetricsConfig) {
        /// How often to measure. The engine page shows the last hour of metrics at this interval.
        every: TimeDelta,
        /// How often to store the average and maximum of the metrics measured since the last
        /// stored row.
        stored_every: TimeDelta,
        /// How long stored rows stay before the engine deletes them.
        keep: TimeDelta,
    }

    /// Settings for the engine itself rather than its components.
    EngineConfig(ceres_config::EngineConfig, ceres_config::RawEngineConfig) {
        /// How often the engine measures the resources it uses and how long it keeps their
        /// metrics.
        #[python(nested = EngineMetricsConfig)]
        metrics: ceres_config::EngineMetricsConfig,
    }

    /// The HTTPS listener of the engine's HTTP server.
    ServerHTTPSConfig(ceres_config::ServerHttpsConfig, ceres_config::RawServerHttpsConfig) {
        /// Port the HTTPS listener binds.
        port: u16,
        /// The certificate the listener presents, `"auto"` for one Ceres issues and renews
        /// itself, or a mapping of `path`, `key`, `key-password`, and `auto`.
        #[python(any = "str | dict[str, typing.Any]")]
        certificate: ServerCertificateConfig,
        /// Lowest TLS version offered, `"1.2"` or `"1.3"`.
        #[python(any = "str")]
        min_version: TlsVersion,
    }

    /// The plain HTTP listener of the engine's HTTP server.
    ServerHTTPConfig(ceres_config::ServerHttpConfig, ceres_config::RawServerHttpConfig) {
        /// Port the plain HTTP listener binds.
        port: u16,
        /// Whether the listener redirects every request to the HTTPS listener rather than
        /// serving it.
        redirect: bool,
    }

    /// Authentication settings for the engine's HTTP server.
    ServerAuthenticationConfig(
        ceres_config::ServerAuthenticationConfig,
        ceres_config::RawServerAuthenticationConfig
    ) {
        /// Secret used to sign and verify authentication tokens.
        secret: String,
        /// Lifetime of an issued authentication token.
        duration: TimeDelta,
        /// Whether an administrator may take on another user's identity without their password.
        allow_impersonate: bool,
    }

    /// Cross-origin resource sharing settings for the engine's HTTP server.
    ServerCORSConfig(ceres_config::ServerCorsConfig, ceres_config::RawServerCorsConfig) {
        /// Whether cross-origin resource sharing is enabled.
        enabled: bool,
        /// Origins allowed to make cross-origin requests.
        #[python(any = "str | list[str]")]
        allow_origins: MaybeSequence<String>,
        /// Pattern matching additional allowed origins.
        allow_origin_regex: Option<String>,
        /// Methods allowed for cross-origin requests.
        #[python(any = "str | list[str]")]
        allow_methods: MaybeSequence<String>,
        /// Headers allowed in cross-origin requests.
        #[python(any = "str | list[str]")]
        allow_headers: MaybeSequence<String>,
        /// Whether credentialed cross-origin requests are allowed.
        allow_credentials: bool,
        /// Headers exposed to cross-origin callers.
        #[python(any = "str | list[str]")]
        expose_headers: MaybeSequence<String>,
        /// How long preflight responses may be cached, in seconds.
        max_age: u64,
    }

    /// Response compression settings for the engine's HTTP server.
    ServerCompressionConfig(
        ceres_config::ServerCompressionConfig,
        ceres_config::RawServerCompressionConfig
    ) {
        /// Whether response compression is enabled.
        enabled: bool,
        /// Minimum response size in bytes before compression is applied.
        min_size: ByteSize,
        /// Whether zstd compression is offered.
        zstd: bool,
        /// Zstd compression level.
        zstd_level: i64,
        /// Whether brotli compression is offered.
        brotli: bool,
        /// Brotli compression quality.
        brotli_quality: i64,
        /// Whether gzip compression is offered.
        gzip: bool,
        /// Gzip compression level.
        gzip_level: i64,
    }

    /// Live video over WebRTC, which a browser plays with less delay than the MP4 stream it
    /// falls back to.
    ServerWebRTCConfig(ceres_config::ServerWebrtcConfig, ceres_config::RawServerWebrtcConfig) {
        /// UDP port every WebRTC session's media passes through at the server's `bind`
        /// address.
        port: u16,
        /// Addresses browsers are told to reach the media port at, besides those of every
        /// interface.
        #[python(any = "list[str]")]
        hosts: Vec<IpAddr>,
        /// Most WebRTC sessions served at once.
        max_sessions: u64,
        /// How long a session waits for its browser to connect before giving up its slot.
        no_ice_timeout: TimeDelta,
    }

    /// What the console's file browser serves.
    ServerFilesConfig(ceres_config::ServerFilesConfig, ceres_config::RawServerFilesConfig) {
        /// Directories the file browser serves besides component mounts, keyed by name. Each
        /// is set as a path or a mapping of `path`, `access`, `layout`, and `zone`, and reads
        /// back as the mapping, each key `None` when the setting omits it.
        #[python(any = "dict[str, typing.Any]")]
        mounts: BTreeMap<String, EngineMount>,
        /// Glob patterns naming entries that are never listed or served, in any mount.
        exclude: Vec<String>,
        /// Largest file one upload may write, in bytes, unlimited when `None`.
        max_upload: Option<ByteSize>,
        /// Most any caller may do with any mount, `"none"`, `"view"`, or `"edit"`.
        #[python(any = "str")]
        access: MountAccess,
        /// Whether the console may show where an entry lives on the server.
        reveal_paths: bool,
    }

    /// Configuration for the engine's HTTP server.
    ServerConfig(ceres_config::ServerConfig, ceres_config::RawServerConfig) {
        /// Address every listener binds, the WebRTC media port included.
        bind: String,
        /// HTTPS listener. The server is off when neither `https` nor `http` is set.
        #[python(nested = ServerHTTPSConfig)]
        https: Option<ceres_config::ServerHttpsConfig>,
        /// Plain HTTP listener. The server is off when neither `https` nor `http` is set.
        #[python(nested = ServerHTTPConfig)]
        http: Option<ceres_config::ServerHttpConfig>,
        /// Authentication settings, omit to disable authentication.
        #[python(nested = ServerAuthenticationConfig)]
        authentication: Option<ceres_config::ServerAuthenticationConfig>,
        /// Cross-origin resource sharing settings.
        #[python(nested = ServerCORSConfig)]
        cors: Option<ceres_config::ServerCorsConfig>,
        /// Response compression settings.
        #[python(nested = ServerCompressionConfig)]
        compression: Option<ceres_config::ServerCompressionConfig>,
        /// WebRTC media port, bound beside the web listeners. Live video plays over HTTP
        /// when `webrtc` is not set.
        #[python(nested = ServerWebRTCConfig)]
        webrtc: Option<ceres_config::ServerWebrtcConfig>,
        /// What the console's file browser serves.
        #[python(nested = ServerFilesConfig)]
        files: ceres_config::ServerFilesConfig,
    }
}

// The module lands inside the `ceres` package as `ceres.__internal__.core` so its
// initializer has to be named for the last component. The crate keeps the name
// `ceres_core`, which `ceres-stubs` links against.
#[pymodule(name = "core", gil_used = false)]
fn ceres_core(module: &Bound<'_, PyModule>) -> PyResult<()> {
    logging::install_logger();
    module.add_class::<ServiceConfig>()?;
    module.add_class::<ConsoleConfig>()?;
    module.add_class::<EmailConfig>()?;
    module.add_class::<SchedulingConfig>()?;
    module.add_class::<EngineMetricsConfig>()?;
    module.add_class::<EngineConfig>()?;
    module.add_class::<ServerHTTPSConfig>()?;
    module.add_class::<ServerHTTPConfig>()?;
    module.add_class::<ServerAuthenticationConfig>()?;
    module.add_class::<ServerCORSConfig>()?;
    module.add_class::<ServerCompressionConfig>()?;
    module.add_class::<ServerWebRTCConfig>()?;
    module.add_class::<ServerFilesConfig>()?;
    module.add_class::<ServerConfig>()?;
    module.add_class::<logging::LoggingConfig>()?;
    module.add_class::<database::DatabaseConfigHooks>()?;
    module.add_class::<database::DatabaseBacklogConfig>()?;
    module.add_class::<database::BCryptHashingConfig>()?;
    module.add_class::<database::Argon2HashingConfig>()?;
    module.add_class::<database::SQLiteDatabaseConfig>()?;
    module.add_class::<database::TursoDatabaseConfig>()?;
    module.add_class::<database::PostgresDatabaseConfig>()?;
    module.add_class::<binary::PackingProgram>()?;
    module.add_class::<connection::Connection>()?;
    module.add_class::<entities::RecordBatch>()?;
    module.add_class::<entities::RecordTable>()?;
    module.add_class::<entities::EntityTable>()?;
    module.add_class::<filters::NativeFilter>()?;
    module.add_class::<writer::RecordWriter>()?;
    module.add_class::<backlog::RecordBacklog>()?;
    module.add_class::<mail::Mailer>()?;
    module.add_class::<backlog::RecordBacklogPush>()?;
    module.add_class::<backlog::RecordBacklogStatus>()?;
    module.add_class::<metrics::EngineMetricsSampler>()?;
    module.add_class::<metrics::ComponentMetricsCounter>()?;
    module.add_class::<store::Store>()?;
    module.add_class::<store::UserVariableWrite>()?;
    module.add_class::<store::StoredUserVariable>()?;
    module.add_class::<store::RowChunks>()?;
    module.add_class::<media::RtspNotice>()?;
    module.add_class::<media::RtspStream>()?;
    module.add_class::<migrations::Migration>()?;
    module.add_class::<server::NativeServer>()?;
    module.add_function(pyo3::wrap_pyfunction!(server::openapi_schema, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(filters::insert_compiled, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(
        filters::canonical_condition,
        module
    )?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::stored_columns, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::record_filter_keys, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::entity_filter_keys, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::normalize_email, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::hash_argon2, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::verify_argon2, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::verify_password, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::hash_bcrypt, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::verify_bcrypt, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(writer::special_use_domains, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(migrations::migrations, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(migrations::migration_ddl, module)?)?;
    module.add_function(pyo3::wrap_pyfunction!(
        migrations::destructive_migration_warning,
        module
    )?)?;
    Ok(())
}

/// Gather the stub inventory, reading the packaging from the distribution this ships in.
///
/// `define_stub_info_gatherer!` looks for a `pyproject.toml` beside `Cargo.toml`, which is
/// where a standalone extension package keeps its own. This module ships inside the `ceres`
/// distribution instead so the packaging that names it lives at the repository root and
/// there is no manifest beside the crate to find.
pub fn stub_info() -> pyo3_stub_gen::Result<pyo3_stub_gen::StubInfo> {
    let manifest: &Path = env!("CARGO_MANIFEST_DIR").as_ref();
    pyo3_stub_gen::StubInfo::from_pyproject_toml(manifest.join("../../pyproject.toml"))
}
