//! Engine-level configuration loading.

use std::path::Path;

use serde::Deserialize;

use crate::database::{DatabaseConfig, RawDatabaseConfig};
use crate::email::{EmailConfig, RawEmailConfig};
use crate::error::{Problem, Problems};
use crate::logging::{LoggingConfig, RawLoggingConfig};
use crate::server::{RawServerConfig, ServerConfig};
use crate::types::{
    ConsoleConfig, EngineConfig, RawConsoleConfig, RawEngineConfig, RawSchedulingConfig,
    RawServiceConfig, SchedulingConfig, ServiceConfig,
};

/// The engine-level sections of a project configuration.
///
/// Unknown top-level keys, including the component tree, pass through without complaint. The
/// component schema is defined by user code and validated where components are loaded.
#[derive(Debug, Clone, Default)]
pub struct ConfigMeta {
    pub service: ServiceConfig,
    pub console: ConsoleConfig,
    pub server: ServerConfig,
    pub logging: LoggingConfig,
    pub database: DatabaseConfig,
    pub scheduling: SchedulingConfig,
    pub engine: EngineConfig,
    /// Absent when the engine sends no mail.
    pub email: Option<EmailConfig>,
}

/// The raw deserialized form of [`ConfigMeta`].
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawConfigMeta {
    service: Option<yaml_serde::Value>,
    console: Option<yaml_serde::Value>,
    server: Option<yaml_serde::Value>,
    logging: Option<yaml_serde::Value>,
    database: Option<yaml_serde::Value>,
    scheduling: Option<yaml_serde::Value>,
    engine: Option<yaml_serde::Value>,
    email: Option<yaml_serde::Value>,
}

impl ConfigMeta {
    /// Read, parse, and validate the configuration file at `path`.
    ///
    /// YAML is a superset of JSON, so a single parser covers every supported extension. An
    /// empty file parses as an empty configuration.
    pub fn load(path: &Path) -> Result<Self, Problems> {
        let content = std::fs::read_to_string(path).map_err(|_| {
            Problems(vec![Problem::new(
                "",
                format!("Failed to read file at '{}'.", path.display()),
            )])
        })?;

        Self::parse(&content)
    }

    /// Parse and validate configuration text.
    pub fn parse(content: &str) -> Result<Self, Problems> {
        if content.trim().is_empty() {
            return Ok(Self::default());
        }

        let raw: RawConfigMeta = yaml_serde::from_str(content)
            .map_err(|error| Problems(vec![Problem::new("", error.to_string())]))?;

        let mut problems = Problems::default();
        let service = validate_section::<RawServiceConfig, ServiceConfig>(
            raw.service,
            "service",
            &mut problems,
        );
        let console = validate_section::<RawConsoleConfig, ConsoleConfig>(
            raw.console,
            "console",
            &mut problems,
        );
        let server =
            validate_section::<RawServerConfig, ServerConfig>(raw.server, "server", &mut problems);
        let logging = validate_section::<RawLoggingConfig, LoggingConfig>(
            raw.logging,
            "logging",
            &mut problems,
        );
        let database = validate_section::<RawDatabaseConfig, DatabaseConfig>(
            raw.database,
            "database",
            &mut problems,
        );
        let scheduling = validate_section::<RawSchedulingConfig, SchedulingConfig>(
            raw.scheduling,
            "scheduling",
            &mut problems,
        );
        let engine =
            validate_section::<RawEngineConfig, EngineConfig>(raw.engine, "engine", &mut problems);
        let email = validate_optional_section::<RawEmailConfig, EmailConfig>(
            raw.email,
            "email",
            &mut problems,
        );
        if email.is_some() && console.url.is_none() {
            problems.push(Problem::new(
                "console.url",
                "is required with `email` because links in mail point at it.",
            ));
        }

        problems.into_result(Self {
            service,
            console,
            server,
            logging,
            database,
            scheduling,
            engine,
            email,
        })
    }
}

/// Deserialize and validate one configuration section, collecting its problems.
///
/// Returns the section's default when the section is absent or invalid, with any problems
/// recorded under the section's name.
fn validate_section<Raw, Validated>(
    value: Option<yaml_serde::Value>,
    section: &str,
    problems: &mut Problems,
) -> Validated
where
    Raw: for<'a> Deserialize<'a>,
    Validated: TryFrom<Raw, Error = Problems> + Default,
{
    validate_optional_section::<Raw, Validated>(value, section, problems).unwrap_or_default()
}

/// Deserialize and validate one configuration section that has no default.
///
/// Returns `None` when the section is absent or invalid, with any problems recorded under the
/// section's name.
fn validate_optional_section<Raw, Validated>(
    value: Option<yaml_serde::Value>,
    section: &str,
    problems: &mut Problems,
) -> Option<Validated>
where
    Raw: for<'a> Deserialize<'a>,
    Validated: TryFrom<Raw, Error = Problems>,
{
    let value = value?;
    let raw: Raw = match yaml_serde::from_value(value) {
        Ok(raw) => raw,
        Err(error) => {
            problems.push(Problem::new(section, error.to_string()));
            return None;
        }
    };

    match Validated::try_from(raw) {
        Ok(validated) => Some(validated),
        Err(section_problems) => {
            problems.absorb(section_problems, section);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_configurations_parse_and_validate() {
        let meta = ConfigMeta::parse(
            "service:\n  name: probe\nconsole:\n  title: Probe\nserver:\n  http:\n    port: 8080\n\
             components:\n  sensor:\n    type: Sensor\n",
        )
        .unwrap();

        assert_eq!(meta.service.name.unwrap().as_str(), "probe");
        assert_eq!(meta.console.title.as_deref(), Some("Probe"));
        assert_eq!(meta.server.console_listener(), Some(("http", 8080)));
    }

    #[test]
    fn email_needs_the_console_address() {
        let email = "email:\n  host: mail\n  sender: ceres@example.com\n";
        let problems = ConfigMeta::parse(email).unwrap_err();
        assert_eq!(problems.0[0].location, "console.url");

        let meta = ConfigMeta::parse(&format!(
            "{email}console:\n  url: https://ceres.example.com/\n"
        ))
        .unwrap();
        assert_eq!(
            meta.console.url.as_deref(),
            Some("https://ceres.example.com")
        );
        assert_eq!(meta.email.unwrap().host, "mail");
        assert!(ConfigMeta::parse("console:\n  url: /relative\n").is_err());
    }

    #[test]
    fn empty_configurations_parse_as_defaults() {
        let meta = ConfigMeta::parse("").unwrap();
        assert!(meta.service.name.is_none());
        assert_eq!(meta.server.bind, "0.0.0.0");
    }

    #[test]
    fn section_problems_carry_full_locations() {
        let problems = ConfigMeta::parse("service:\n  name: 9lives\n").unwrap_err();
        assert_eq!(problems.0.len(), 1);
        assert_eq!(problems.0[0].location, "service.name");
    }

    #[test]
    fn unknown_section_keys_are_located() {
        let problems = ConfigMeta::parse("console:\n  fav: icon.png\n").unwrap_err();
        assert_eq!(problems.0[0].location, "console");
        assert!(problems.0[0].message.contains("fav"));
    }
}
