//! `ceres reload`, which applies configuration changes to a running engine and lists them.

use std::fmt::{self, Display, Formatter};

use serde::{Deserialize, Serialize};

use crate::cli::ReloadArgs;
use crate::client::{Client, parse};
use crate::error::{Result, fail, failure};
use crate::output::{Output, Table};
use crate::project::Project;

/// What `ceres reload` asks the engine for.
#[derive(Debug, Serialize)]
struct ReloadRequest {
    dry_run: bool,
}

/// What a reload changes, before it runs or as it ran, as `ceres.engine.ReloadPlan` answers.
#[derive(Debug, Deserialize)]
struct ReloadPlan {
    applied: bool,
    changes: Vec<ReloadChange>,
    errors: Vec<ReloadError>,
}

/// One change a reload makes.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum ReloadChange {
    Settings {
        changed: Vec<String>,
    },
    Database {
        changed: Vec<String>,
        failure: Option<ReloadException>,
    },
    Server {
        changed: Vec<String>,
        failure: Option<ReloadException>,
    },
    Component(ReloadComponentChange),
}

/// What a reload does to one component.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ReloadComponentAction {
    Create,
    Recreate,
    Remove,
}

#[derive(Debug, Deserialize)]
struct ReloadComponentChange {
    action: ReloadComponentAction,
    address: String,
    changed: Vec<String>,
    referenced: Option<String>,
    running: bool,
    errors: Vec<ReloadError>,
}

/// An exception the engine captured, as `ceres.error.ExceptionInfo`.
#[derive(Debug, Deserialize)]
struct ReloadException {
    #[serde(rename = "type")]
    kind: String,
    message: String,
}

/// A component error a reload reports, as the `ceres.error.ComponentError` union.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum ReloadError {
    ComponentValidationError {
        address: String,
        problems: Vec<ReloadProblem>,
    },
    ComponentInitExceptionError {
        address: String,
        exception: ReloadException,
    },
    ComponentReferenceInvalidError {
        address: String,
        expected: String,
        actual: String,
    },
    ComponentJobInvalidError {
        message: String,
    },
    ComponentUnexpectedError {
        exception: ReloadException,
    },
    ComponentCombinedError {
        errors: Vec<ReloadError>,
    },
    #[serde(other)]
    Unknown,
}

/// One validation problem, as `ceres.error.ValidationProblem`.
#[derive(Debug, Deserialize)]
struct ReloadProblem {
    location: Vec<ReloadProblemKey>,
    message: String,
}

/// One step of a problem's location, a field name or a list index.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ReloadProblemKey {
    Name(String),
    Index(u64),
}

/// Reload the running engine's configuration, or with `--dry-run` list what a reload would
/// change, and exit non-zero when any part of an applied reload fails.
pub fn reload(project: &Project, output: &Output, args: &ReloadArgs) -> Result<()> {
    let client = Client::connect(project)?;
    let request = serde_json::to_value(ReloadRequest {
        dry_run: args.dry_run,
    })
    .map_err(|error| failure!("Cannot encode the reload request. {error}"))?;
    let body = client.post("reload", &[], Some(&request))?;
    let plan: ReloadPlan = parse(&body)?;

    output.put(&body);
    plan.describe(output);
    if plan.failed() {
        fail!("Part of the reload failed. The changes that succeeded stay applied.");
    }

    Ok(())
}

impl ReloadPlan {
    /// Whether any part of an applied reload failed.
    fn failed(&self) -> bool {
        !self.errors.is_empty()
            || self.changes.iter().any(|change| match change {
                ReloadChange::Settings { .. } => false,
                ReloadChange::Database { failure, .. } | ReloadChange::Server { failure, .. } => {
                    failure.is_some()
                }
                ReloadChange::Component(component) => !component.errors.is_empty(),
            })
    }

    /// Write the changes as a table and every failure below it, on stderr.
    fn describe(&self, output: &Output) {
        if self.changes.is_empty() {
            output.write(if self.applied {
                "The configuration matches the running engine, so nothing changed."
            } else {
                "The configuration matches the running engine, so a reload would change nothing."
            });
            return;
        }

        output.write(if self.applied {
            "The reload made these changes."
        } else {
            "A reload would make these changes."
        });
        output.write(self.table().render(false));
        for failure in self.failures() {
            output.warn(failure);
        }
    }

    fn table(&self) -> Table {
        let mut table = Table::new(None);
        table.column("Change").column("Target").column("Details");
        for change in &self.changes {
            table.row(change.cells());
        }

        table
    }

    /// One sentence for each failure, in the order the reload met them.
    fn failures(&self) -> Vec<String> {
        let mut failures = Vec::new();
        for change in &self.changes {
            match change {
                ReloadChange::Settings { .. } => {}
                ReloadChange::Database { failure, .. } => {
                    if let Some(failure) = failure {
                        failures.push(format!("Reconnecting the database failed. {failure}"));
                    }
                }
                ReloadChange::Server { failure, .. } => {
                    if let Some(failure) = failure {
                        failures.push(format!("Restarting the server failed. {failure}"));
                    }
                }
                ReloadChange::Component(component) => {
                    for error in &component.errors {
                        failures.push(format!(
                            "{} {} failed. {error}",
                            component.action, component.address
                        ));
                    }
                }
            }
        }

        failures.extend(self.errors.iter().map(ToString::to_string));
        failures
    }
}

impl ReloadChange {
    fn cells(&self) -> [String; 3] {
        match self {
            Self::Settings { changed } => {
                ["Assign settings".into(), String::new(), changed.join(", ")]
            }
            Self::Database { changed, .. } => [
                "Reconnect database".into(),
                String::new(),
                format!(
                    "{}. Every component stops and running ones start again.",
                    changed.join(", ")
                ),
            ],
            Self::Server { changed, .. } => [
                "Restart server".into(),
                String::new(),
                format!("{}. Open connections drop.", changed.join(", ")),
            ],
            Self::Component(component) => [
                component.action.to_string(),
                component.address.clone(),
                component.details(),
            ],
        }
    }
}

impl ReloadComponentChange {
    fn details(&self) -> String {
        let reason = match (&self.referenced, self.changed.is_empty()) {
            (Some(referenced), _) => format!("References {referenced}."),
            (None, false) => format!("{}.", self.changed.join(", ")),
            (None, true) => String::new(),
        };
        let effect = match (self.action, self.running) {
            (ReloadComponentAction::Recreate, true) => "Stops and starts again.",
            (ReloadComponentAction::Remove, true) => "Stops.",
            _ => "",
        };

        [reason.as_str(), effect]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

impl Display for ReloadComponentAction {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Create => "Create",
            Self::Recreate => "Recreate",
            Self::Remove => "Remove",
        })
    }
}

impl Display for ReloadException {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.kind, self.message)
    }
}

impl Display for ReloadProblemKey {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::Name(name) => formatter.write_str(name),
            Self::Index(index) => write!(formatter, "{index}"),
        }
    }
}

impl Display for ReloadError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::ComponentValidationError { address, problems } => {
                write!(formatter, "{address} has an invalid configuration.")?;
                for problem in problems {
                    let location = problem
                        .location
                        .iter()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                        .join(".");
                    write!(formatter, " {location}: {}", problem.message)?;
                }

                Ok(())
            }
            Self::ComponentInitExceptionError { address, exception } => {
                write!(formatter, "{address} raised while starting. {exception}")
            }
            Self::ComponentReferenceInvalidError {
                address,
                expected,
                actual,
            } => write!(
                formatter,
                "{address} references a {actual} where it expects a {expected}."
            ),
            Self::ComponentJobInvalidError { message } => formatter.write_str(message),
            Self::ComponentUnexpectedError { exception } => exception.fmt(formatter),
            Self::ComponentCombinedError { errors } => {
                let joined = errors
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
                    .join(" ");
                formatter.write_str(&joined)
            }
            Self::Unknown => formatter.write_str("The engine reported an error."),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn plan(value: serde_json::Value) -> ReloadPlan {
        serde_json::from_value(value).expect("a reload plan")
    }

    #[test]
    fn a_plan_lists_each_change_as_a_row() {
        let plan = plan(json!({
            "fingerprint": "abc",
            "applied": false,
            "changes": [
                {"type": "settings", "changed": ["console.title"]},
                {"type": "component", "action": "create", "address": "@b", "changed": [],
                 "referenced": null, "running": false, "errors": []},
                {"type": "component", "action": "recreate", "address": "@a",
                 "changed": ["rate"], "referenced": null, "running": true, "errors": []},
                {"type": "component", "action": "recreate", "address": "@c", "changed": [],
                 "referenced": "@a", "running": false, "errors": []},
                {"type": "server", "changed": ["http.port"], "failure": null},
            ],
            "errors": [],
        }));

        let rows: Vec<[String; 3]> = plan.changes.iter().map(ReloadChange::cells).collect();

        assert_eq!(
            rows,
            [
                ["Assign settings", "", "console.title"],
                ["Create", "@b", ""],
                ["Recreate", "@a", "rate. Stops and starts again."],
                ["Recreate", "@c", "References @a."],
                ["Restart server", "", "http.port. Open connections drop."],
            ]
            .map(|row| row.map(String::from))
        );
        assert!(!plan.failed());
    }

    #[test]
    fn a_failed_component_fails_the_reload_with_its_reason() {
        let plan = plan(json!({
            "fingerprint": null,
            "applied": true,
            "changes": [
                {"type": "component", "action": "create", "address": "@b", "changed": [],
                 "referenced": null, "running": false, "errors": [
                    {"type": "component-init-exception-error", "address": "@b",
                     "exception": {"type": "ValueError", "message": "bad", "traceback": []}},
                 ]},
            ],
            "errors": [
                {"type": "component-validation-error", "address": "@c", "problems": [
                    {"type": "missing", "location": ["items", 0, "name"], "message": "Required"},
                ]},
            ],
        }));

        assert!(plan.failed());
        assert_eq!(
            plan.failures(),
            [
                "Create @b failed. @b raised while starting. ValueError: bad",
                "@c has an invalid configuration. items.0.name: Required",
            ]
        );
    }
}
