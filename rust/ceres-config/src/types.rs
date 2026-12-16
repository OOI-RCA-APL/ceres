//! Validated configuration sections.
//!
//! Each section comes in two forms. The raw form derives `Deserialize` and `JsonSchema` and
//! carries no guarantees beyond shape. The validated form is only constructed through
//! validation, so holding one is proof the section is well formed. Validation collects every
//! problem it finds rather than stopping at the first.

use std::path::PathBuf;
use std::sync::LazyLock;

use ceres_macros::kebab_aliases;
use regex_lite::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::error::{Problem, Problems};
use crate::values::TimeDelta;

/// The pattern every name-like configuration value must match.
pub const NAME_PATTERN: &str = r"[a-zA-Z_\-][a-zA-Z0-9_\-]*";

static NAME_REGEX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!("^{NAME_PATTERN}$")).expect("the pattern compiles"));

/// A validated name, letters, digits, underscores, and dashes, not starting with a digit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct Name(String);

impl Name {
    /// Validate a name's textual form.
    pub fn parse(text: &str) -> Result<Self, Problem> {
        if !NAME_REGEX.is_match(text) {
            return Err(Problem::new(
                "",
                format!("{text:?} must match pattern '^{NAME_PATTERN}$'."),
            ));
        }

        Ok(Self(text.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for Name {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

/// Validate an optional name field, pushing any problem under the field's name.
fn validate_name(value: Option<String>, field: &str, problems: &mut Problems) -> Option<Name> {
    let text = value?;
    match Name::parse(&text) {
        Ok(name) => Some(name),
        Err(problem) => {
            problems.push(problem.under(field));
            None
        }
    }
}

/// Process-level options applied when running the engine as a system service.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(title = "ServiceConfig")]
pub struct RawServiceConfig {
    /// Service name registered with the operating system.
    pub name: Option<String>,

    /// User the service runs as.
    pub user: Option<String>,

    /// Optional path to redirect standard output to.
    pub stdout: Option<PathBuf>,

    /// Optional path to redirect standard error to.
    pub stderr: Option<PathBuf>,
}

/// Validated process-level options for running the engine as a system service.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ServiceConfig {
    pub name: Option<Name>,
    pub user: Option<Name>,
    pub stdout: Option<PathBuf>,
    pub stderr: Option<PathBuf>,
}

impl TryFrom<RawServiceConfig> for ServiceConfig {
    type Error = Problems;

    fn try_from(raw: RawServiceConfig) -> Result<Self, Problems> {
        let mut problems = Problems::default();
        let name = validate_name(raw.name, "name", &mut problems);
        let user = validate_name(raw.user, "user", &mut problems);

        problems.into_result(Self {
            name,
            user,
            stdout: raw.stdout,
            stderr: raw.stderr,
        })
    }
}

/// Branding and layout options for the engine's web console.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(title = "ConsoleConfig")]
pub struct RawConsoleConfig {
    /// Title shown in the console's browser tab and header.
    pub title: Option<String>,

    /// Short text shown as a chip at the right of the console's header, marking what this
    /// deployment is, such as `staging` or the branch a development server runs.
    pub label: Option<String>,

    /// Path to a favicon image served by the console.
    pub favicon: Option<PathBuf>,

    /// Address people reach the console at, such as `https://ceres.example.com`. Links in
    /// mail point here, and `email` requires it.
    pub url: Option<String>,
}

/// Validated branding and layout options for the engine's web console.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ConsoleConfig {
    pub title: Option<String>,
    pub label: Option<String>,
    pub favicon: Option<PathBuf>,
    /// An absolute `http` or `https` address without a trailing slash.
    pub url: Option<String>,
}

impl TryFrom<RawConsoleConfig> for ConsoleConfig {
    type Error = Problems;

    fn try_from(raw: RawConsoleConfig) -> Result<Self, Problems> {
        let mut problems = Problems::default();
        let url = raw.url.and_then(|text| match Url::parse(&text) {
            Ok(url) if matches!(url.scheme(), "http" | "https") && url.has_host() => {
                Some(url.as_str().trim_end_matches('/').to_owned())
            }
            _ => {
                problems.push(Problem::new(
                    "url",
                    "must be an absolute `http` or `https` address.",
                ));
                None
            }
        });

        problems.into_result(Self {
            title: raw.title,
            label: raw.label,
            favicon: raw.favicon,
            url,
        })
    }
}

/// How late a scheduled job, pruner, or exporter run may still start.
///
/// The engine and every component may set it, and a component inherits what it leaves unset
/// from its container.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(title = "SchedulingConfig")]
pub struct RawSchedulingConfig {
    /// How late a scheduled run may start, unset for however late. A later run is skipped, and
    /// runs missed together start once.
    pub grace: Option<TimeDelta>,
}

/// Validated scheduling options, `grace` unset where the configuration left it out.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SchedulingConfig {
    pub grace: Option<TimeDelta>,
}

impl TryFrom<RawSchedulingConfig> for SchedulingConfig {
    type Error = Problems;

    fn try_from(raw: RawSchedulingConfig) -> Result<Self, Problems> {
        Ok(Self { grace: raw.grace })
    }
}

/// How often the engine measures the resources it uses and how long it keeps their metrics.
#[kebab_aliases]
#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields, rename_all = "kebab-case")]
#[schemars(title = "EngineMetricsConfig")]
pub struct RawEngineMetricsConfig {
    /// How often to measure, `5s` when omitted. The engine page shows the last hour of metrics
    /// at this interval.
    pub every: Option<TimeDelta>,

    /// How often to store the average and maximum of the metrics measured since the last
    /// stored row, `1m` when omitted.
    pub stored_every: Option<TimeDelta>,

    /// How long stored rows stay before the engine deletes them, `24h` when omitted.
    pub keep: Option<TimeDelta>,
}

/// Validated metrics intervals, each at least as long as the one before it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EngineMetricsConfig {
    pub every: TimeDelta,
    pub stored_every: TimeDelta,
    pub keep: TimeDelta,
}

impl EngineMetricsConfig {
    const EVERY: TimeDelta = TimeDelta::from_secs(5);
    const STORED_EVERY: TimeDelta = TimeDelta::from_secs(60);
    const KEEP: TimeDelta = TimeDelta::from_secs(24 * 3600);
}

impl Default for EngineMetricsConfig {
    fn default() -> Self {
        Self {
            every: Self::EVERY,
            stored_every: Self::STORED_EVERY,
            keep: Self::KEEP,
        }
    }
}

impl TryFrom<RawEngineMetricsConfig> for EngineMetricsConfig {
    type Error = Problems;

    fn try_from(raw: RawEngineMetricsConfig) -> Result<Self, Problems> {
        let config = Self {
            every: raw.every.unwrap_or(Self::EVERY),
            stored_every: raw.stored_every.unwrap_or(Self::STORED_EVERY),
            keep: raw.keep.unwrap_or(Self::KEEP),
        };
        let mut problems = Problems::default();
        if config.every.duration().is_zero() {
            problems.push(Problem::new("every", "must be positive."));
        }

        if config.stored_every.duration() < config.every.duration() {
            problems.push(Problem::new("stored-every", "must be at least `every`."));
        }

        if config.keep.duration() < config.stored_every.duration() {
            problems.push(Problem::new("keep", "must be at least `stored-every`."));
        }

        problems.into_result(config)
    }
}

/// Settings for the engine itself rather than its components.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
#[schemars(title = "EngineConfig")]
pub struct RawEngineConfig {
    /// How often the engine measures the resources it uses and how long it keeps their metrics.
    pub metrics: Option<RawEngineMetricsConfig>,
}

/// Validated engine settings.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct EngineConfig {
    pub metrics: EngineMetricsConfig,
}

impl TryFrom<RawEngineConfig> for EngineConfig {
    type Error = Problems;

    fn try_from(raw: RawEngineConfig) -> Result<Self, Problems> {
        let mut problems = Problems::default();
        let metrics = match raw.metrics.unwrap_or_default().try_into() {
            Ok(metrics) => metrics,
            Err(metrics_problems) => {
                problems.absorb(metrics_problems, "metrics");
                EngineMetricsConfig::default()
            }
        };

        problems.into_result(Self { metrics })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_service_sections_validate() {
        let raw = RawServiceConfig {
            name: Some("my-service".to_string()),
            user: None,
            stdout: Some(PathBuf::from("logs/out.log")),
            stderr: None,
        };

        let config = ServiceConfig::try_from(raw).unwrap();
        assert_eq!(config.name.unwrap().as_str(), "my-service");
        assert_eq!(config.stdout.unwrap(), PathBuf::from("logs/out.log"));
    }

    #[test]
    fn bad_names_report_their_location() {
        let raw = RawServiceConfig {
            name: Some("9lives".to_string()),
            user: Some("bad user".to_string()),
            ..RawServiceConfig::default()
        };

        let problems = ServiceConfig::try_from(raw).unwrap_err();
        let locations: Vec<&str> = problems
            .0
            .iter()
            .map(|problem| problem.location.as_str())
            .collect();
        assert_eq!(locations, ["name", "user"]);
    }

    #[test]
    fn scheduling_sections_read_grace() {
        let raw: RawSchedulingConfig = yaml_serde::from_str("grace: 10m\n").unwrap();
        let config = SchedulingConfig::try_from(raw).unwrap();
        assert_eq!(config.grace, Some(TimeDelta::from_secs(600)));
        assert_eq!(SchedulingConfig::default().grace, None);
    }

    #[test]
    fn engine_metrics_default_and_keep_their_order() {
        let config = EngineConfig::try_from(RawEngineConfig::default()).unwrap();
        assert_eq!(config.metrics.every, TimeDelta::from_secs(5));

        let raw: RawEngineConfig =
            yaml_serde::from_str("metrics: {every: 1m, stored-every: 10s, keep: 5s}\n").unwrap();
        let problems = EngineConfig::try_from(raw).unwrap_err();
        let locations: Vec<&str> = problems
            .0
            .iter()
            .map(|problem| problem.location.as_str())
            .collect();
        assert_eq!(locations, ["metrics.stored-every", "metrics.keep"]);
    }

    #[test]
    fn unknown_service_fields_are_rejected() {
        let error = yaml_serde::from_str::<RawServiceConfig>("names: typo\n").unwrap_err();
        assert!(error.to_string().contains("names"));
    }
}
