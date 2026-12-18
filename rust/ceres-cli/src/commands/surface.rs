//! The declared argument surface of the table commands.
//!
//! The entity and record groups take the same verbs over the same controls,
//! differing only in the fields their table holds so the whole tree is generated from
//! the entity definitions rather than written out. A filter argument comes from the
//! table's filter keys and a create's arguments from its columns, each key already
//! carrying whether it is a bare flag or takes a value, which keeps the parser
//! and the compiler from disagreeing about what a key is.
//!
//! Declaring the surface here lets the binary answer `--help` and report an
//! argument error itself. A key outside the native subset still parses, because
//! belonging to the surface and being servable in one native pass are different
//! questions, and the compiler is the one that answers the second.

use ceres_database::{
    Arity, EntityFilter, EntityTable, FilterKey, RecordFilter, RecordTable, Role,
    Table as DynamicTable, Window,
};
use ceres_entities::FieldFamily;
use clap::builder::{EnumValueParser, PossibleValuesParser};
use clap::{Arg, ArgAction, Command, CommandFactory as _};

use crate::cli::{ExportConflict, ExportRangeMode};

/// The verbs a table command takes.
///
/// `follow` reads a running engine rather than the database so only the
/// component-filled record tables declare it.
pub(crate) const VERBS: [&str; 8] = [
    "select", "count", "any", "create", "update", "delete", "load", "follow",
];

/// Which table a group of commands manages.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Table {
    Record(RecordTable),
    Entity(EntityTable),
}

impl Table {
    /// Every group the CLI declares, in the order they appear in help.
    pub(crate) fn all() -> [Self; 15] {
        [
            Self::Record(RecordTable::Alerts),
            Self::Record(RecordTable::Logs),
            Self::Record(RecordTable::Messages),
            Self::Record(RecordTable::Particles),
            Self::Entity(EntityTable::UserInvites),
            Self::Entity(EntityTable::UserPasswordResets),
            Self::Entity(EntityTable::UserVariables),
            Self::Entity(EntityTable::Users),
            Self::Entity(EntityTable::Variables),
            Self::Entity(EntityTable::Workspaces),
            Self::Entity(EntityTable::WorkspaceEdits),
            Self::Entity(EntityTable::Groups),
            Self::Entity(EntityTable::GroupMemberships),
            Self::Entity(EntityTable::UserPermissions),
            Self::Entity(EntityTable::GroupPermissions),
        ]
    }

    /// The command group's name, which is the table's own plural.
    ///
    /// A table whose name is two words hyphenates here, the way a flag's wire key does,
    /// so `user_permissions` is reached as `ceres user-permissions`.
    pub(crate) fn plural(self) -> &'static str {
        match self {
            Self::Record(RecordTable::Alerts) => "alerts",
            Self::Record(RecordTable::Logs) => "logs",
            Self::Record(RecordTable::Messages) => "messages",
            Self::Record(RecordTable::Particles) => "particles",
            Self::Entity(EntityTable::UserInvites) => "user-invites",
            Self::Entity(EntityTable::UserPasswordResets) => "user-password-resets",
            Self::Entity(EntityTable::UserVariables) => "user-variables",
            Self::Entity(EntityTable::Users) => "users",
            Self::Entity(EntityTable::Variables) => "variables",
            Self::Entity(EntityTable::Workspaces) => "workspaces",
            Self::Entity(EntityTable::WorkspaceEdits) => "workspace-edits",
            Self::Entity(EntityTable::Groups) => "groups",
            Self::Entity(EntityTable::GroupMemberships) => "group-memberships",
            Self::Entity(EntityTable::UserPermissions) => "user-permissions",
            Self::Entity(EntityTable::GroupPermissions) => "group-permissions",
        }
    }

    /// What one row is called, for the help text a verb carries.
    fn singular(self) -> &'static str {
        match self {
            Self::Record(RecordTable::Alerts) => "alert",
            Self::Record(RecordTable::Logs) => "log entry",
            Self::Record(RecordTable::Messages) => "message",
            Self::Record(RecordTable::Particles) => "particle",
            Self::Entity(EntityTable::UserInvites) => "user invite",
            Self::Entity(EntityTable::UserPasswordResets) => "user password reset",
            Self::Entity(EntityTable::UserVariables) => "user variable",
            Self::Entity(EntityTable::Users) => "user",
            Self::Entity(EntityTable::Variables) => "variable",
            Self::Entity(EntityTable::Workspaces) => "workspace",
            Self::Entity(EntityTable::WorkspaceEdits) => "workspace edit",
            Self::Entity(EntityTable::Groups) => "group",
            Self::Entity(EntityTable::GroupMemberships) => "group membership",
            Self::Entity(EntityTable::UserPermissions) => "user permission",
            Self::Entity(EntityTable::GroupPermissions) => "group permission",
        }
    }

    /// Whether the table streams new rows from a running engine, which the
    /// component-filled record tables do and the operator-edited tables do not.
    fn follows(self) -> bool {
        matches!(self, Self::Record(_))
    }

    /// A filter worth showing in this table's examples.
    ///
    /// Each names a field the table actually has because an example a reader cannot
    /// run against their own data teaches them nothing.
    fn example_filter(self) -> &'static str {
        match self {
            Self::Record(RecordTable::Alerts) => "--where 'address = @sensor.temp' --after 24h",
            Self::Record(RecordTable::Logs) => "--where 'level >= warning' --after 1h",
            Self::Record(RecordTable::Messages) => "--where 'address = @sensor.temp' --after 2h",
            Self::Record(RecordTable::Particles) => {
                "--where 'address = @sensor.temp' --where 'data.depth > 10' --after 2026-01-01"
            }
            Self::Entity(EntityTable::UserInvites) => "--where 'expires < 2026-01-01'",
            Self::Entity(EntityTable::UserPasswordResets) => "--where 'expires < 2026-01-01'",
            Self::Entity(EntityTable::UserVariables) => "--where 'name = theme'",
            Self::Entity(EntityTable::Users) => "--where 'username = ada'",
            Self::Entity(EntityTable::Variables) => {
                "--where 'address = @motor' --where 'name = speed'"
            }
            Self::Entity(EntityTable::Workspaces) => "--where 'name = Overview'",
            Self::Entity(EntityTable::WorkspaceEdits) => "--where 'user_id = UUID'",
            Self::Entity(EntityTable::Groups) => "--where 'name = operators'",
            Self::Entity(EntityTable::GroupMemberships) => "--where 'group_id = UUID'",
            Self::Entity(EntityTable::UserPermissions) => {
                "--where '{user_id: UUID, level: manage}'"
            }
            Self::Entity(EntityTable::GroupPermissions) => {
                "--where '{target_type: tag, target: outdoor}'"
            }
        }
    }

    /// The fields a create example fills, enough of them to succeed.
    fn example_create(self) -> &'static str {
        match self {
            Self::Record(RecordTable::Alerts) => "--address @sensor.temp --content 'too hot'",
            Self::Record(RecordTable::Logs) => "--address @sensor --level warning --content 'slow'",
            Self::Record(RecordTable::Messages) => {
                "--address @sensor.temp --direction receive --data hello"
            }
            Self::Record(RecordTable::Particles) => "--address @sensor.temp --value 21.5",
            Self::Entity(EntityTable::UserInvites) => {
                "--user-id UUID --token SHA256 --expires 2026-01-08 --created 2026-01-01"
            }
            Self::Entity(EntityTable::UserPasswordResets) => {
                "--user-id UUID --token SHA256 --expires 2026-01-01T01:00 --created 2026-01-01"
            }
            Self::Entity(EntityTable::UserVariables) => {
                "--user-id UUID --name theme --value '\"dark\"'"
            }
            Self::Entity(EntityTable::Users) => {
                "--username ada --email ada@example.com --password secret"
            }
            Self::Entity(EntityTable::Variables) => "--address @motor --name speed --value 5",
            Self::Entity(EntityTable::Workspaces) => "--name Overview --scope @motor",
            Self::Entity(EntityTable::WorkspaceEdits) => {
                "--user-id UUID --workspace-id UUID --data '{}'"
            }
            Self::Entity(EntityTable::Groups) => "--name operators",
            Self::Entity(EntityTable::GroupMemberships) => "--user-id UUID --group-id UUID",
            Self::Entity(EntityTable::UserPermissions) => {
                "--user-id UUID --target-type component --target @motor --level operate"
            }
            Self::Entity(EntityTable::GroupPermissions) => {
                "--group-id UUID --target-type all --target '' --level view"
            }
        }
    }

    /// An set value worth showing, naming a column the table's update model allows.
    fn example_set(self) -> &'static str {
        match self {
            Self::Record(RecordTable::Alerts) => "{\"content\": \"acknowledged\"}",
            Self::Record(RecordTable::Logs) => "{\"content\": \"redacted\"}",
            Self::Record(RecordTable::Messages) => "{\"data\": \"redacted\"}",
            Self::Record(RecordTable::Particles) => "{\"value\": 0}",
            Self::Entity(EntityTable::UserInvites) => "{\"expires\": \"2026-01-15\"}",
            Self::Entity(EntityTable::UserPasswordResets) => "{\"expires\": \"2026-01-15\"}",
            Self::Entity(EntityTable::UserVariables) => "{\"value\": \"solar\"}",
            Self::Entity(EntityTable::Users) => "{\"admin\": true}",
            Self::Entity(EntityTable::Variables) => "{\"value\": 9}",
            Self::Entity(EntityTable::Workspaces) => "{\"name\": \"Home\"}",
            Self::Entity(EntityTable::WorkspaceEdits) => "{\"data\": {}}",
            Self::Entity(EntityTable::Groups) => "{\"description\": \"on call\"}",
            // A membership is created or deleted rather than edited so the example shows
            // the one shape an update can take, which is no set value at all.
            Self::Entity(EntityTable::GroupMemberships) => "{}",
            Self::Entity(EntityTable::UserPermissions) => "{\"level\": \"manage\"}",
            Self::Entity(EntityTable::GroupPermissions) => "{\"level\": \"view\"}",
        }
    }

    /// The filter keys the command line offers a verb.
    ///
    /// Conditions go through `--where`, with `--after`, `--before` and `--root` beside it.
    /// The query keys that order, page and thin a result belong to a verb that reads a list.
    pub(crate) fn keys(self, reading: bool) -> Vec<FilterKey> {
        let keys = match self {
            Self::Record(table) => RecordFilter::keys(table),
            Self::Entity(table) => EntityFilter::keys(table),
        };
        keys.into_iter()
            .filter(|key| match key.role {
                Role::Condition | Role::Root | Role::Window(Window::Absolute) => true,
                Role::Query | Role::Window(Window::Subsample) => reading,
                _ => false,
            })
            .collect()
    }

    /// The columns a create may name, which is a different surface from the filter's.
    pub(crate) fn columns(self) -> Vec<FilterKey> {
        match self {
            Self::Record(table) => RecordFilter::columns(table),
            Self::Entity(table) => EntityFilter::columns(table),
        }
    }

    /// The table one group name manages, `None` for a name that is not a table group.
    pub(crate) fn from_group(name: &str) -> Option<Self> {
        Self::all().into_iter().find(|table| table.plural() == name)
    }

    /// Build the whole command group for this table.
    pub(crate) fn command(self) -> Command {
        let plural = self.plural();
        let mut command = Command::new(plural)
            .about(format!("Manage {plural}."))
            .subcommand_required(true)
            .arg_required_else_help(true);

        for verb in VERBS {
            if verb == "follow" && !self.follows() {
                continue;
            }

            command = command.subcommand(self.verb(verb));
        }

        if self == Self::Entity(EntityTable::Users) {
            command = command
                .subcommand(crate::commands::invite::command())
                .subcommand(crate::commands::reset::command());
        }

        command
    }

    /// Build one verb of this table's command group.
    fn verb(self, verb: &'static str) -> Command {
        let plural = self.plural();
        let singular = self.singular();
        let mut command = Command::new(verb);
        if let Some(examples) = self.examples(verb) {
            command = command.after_help(examples);
        }

        match verb {
            "select" => command
                .about(format!("Retrieve {plural}."))
                .arg(field_positional())
                .args(row_arguments())
                .args(self.filter_arguments(true)),
            "follow" => command
                .about(format!("Follow new {plural} as they arrive."))
                .arg(field_positional())
                .args(row_arguments())
                .args(self.filter_arguments(false)),
            "count" => {
                let command = command
                    .about(format!("Count {plural}."))
                    .arg(output())
                    .args(self.filter_arguments(false));
                match self {
                    Self::Record(_) => command.arg(
                        Arg::new("every")
                            .long("every")
                            .value_name("SPAN")
                            .value_parser(["hour", "day", "month"])
                            .help("Count per hour, day or month in UTC rather than in total."),
                    ),
                    Self::Entity(_) => command,
                }
            }
            "any" => command
                .about(format!(
                    "Check whether any {plural} match, reporting through the exit status."
                ))
                .arg(output())
                .args(self.filter_arguments(false)),
            "create" => command
                .about(format!("Create a {singular}."))
                .args(row_arguments())
                .args(self.create_arguments()),
            "update" => command
                .about(format!("Update {plural}, reporting how many changed."))
                .arg(
                    Arg::new("set")
                        .long("set")
                        .required(true)
                        .value_name("OBJECT")
                        .help("Values to set, as a JSON or YAML object."),
                )
                .args(write_arguments("updated"))
                .args(row_arguments())
                .args(self.filter_arguments(false)),
            "delete" => command
                .about(format!("Delete {plural}, reporting how many were removed."))
                .args(write_arguments("deleted"))
                .args(row_arguments())
                .args(self.filter_arguments(false)),
            "load" => command
                .about(format!("Load {plural} from a file, reporting how many."))
                .arg(
                    Arg::new("path")
                        .required(true)
                        .value_name("PATH")
                        .help(format!("The file to read {plural} from.")),
                )
                .arg(
                    Arg::new("format")
                        .long("format")
                        .value_name("FORMAT")
                        .value_parser(["json", "csv"])
                        .help("The file's shape. Inferred from its extension when unset."),
                )
                .arg(
                    Arg::new("on_conflict")
                        .long("on-conflict")
                        .value_name("MODE")
                        .value_parser(["error", "ignore", "update"])
                        .default_value("error")
                        .help("What to do about a row whose key already exists."),
                )
                .args(self.export_arguments()),
            _ => unreachable!("every declared verb is built above"),
        }
    }

    /// The `--export` flags a record load takes, which an entity load has no exporter for.
    fn export_arguments(self) -> Vec<Arg> {
        if !matches!(self, Self::Record(_)) {
            return Vec::new();
        }

        vec![
            Arg::new("export")
                .long("export")
                .action(ArgAction::SetTrue)
                .help(
                    "Run the exporters that take these records over the times loaded, now \
                     in the running engine or when it next starts.",
                ),
            Arg::new("on_export_conflict")
                .long("on-export-conflict")
                .value_name("MODE")
                .value_parser(EnumValueParser::<ExportConflict>::new())
                .requires("export")
                .help(
                    "What the export does with a file that already exists. Overwrite when unset.",
                ),
            Arg::new("export_range_mode")
                .long("export-range-mode")
                .value_name("MODE")
                .value_parser(EnumValueParser::<ExportRangeMode>::new())
                .requires("export")
                .help(
                    "How the times loaded meet the exporters' files that partly overlap them. \
                     Expand when unset.",
                ),
        ]
    }

    /// The filter arguments one of this table's verbs takes.
    fn filter_arguments(self, reading: bool) -> Vec<Arg> {
        let plural = self.plural();
        self.keys(reading)
            .into_iter()
            .flat_map(|key| argument(key, filter_help(key, plural), FILTERING))
            .collect()
    }

    /// The arguments a create takes, one per column it may fill.
    fn create_arguments(self) -> Vec<Arg> {
        let singular = self.singular();
        let dynamic = self.dynamic();
        self.columns()
            .into_iter()
            .flat_map(|key| {
                let field = long(key.key);
                let help = match key.arity {
                    Arity::Flag => format!("Mark the {singular} {field}."),
                    Arity::Value if key.key == "password" => {
                        format!("The {singular}'s password. Prompted for, hidden, when omitted.")
                    }
                    Arity::Value => format!("The {singular}'s {field}."),
                };
                let mut arguments = argument(key, help, VALUES);

                // A required column is required of clap too, so a missing one is the
                // parser's own error naming the flag. The password stays optional
                // because an absent one is prompted for rather than demanded on the
                // command line, where it would land in shell history.
                if dynamic.create_requires(key.key) && key.key != "password" {
                    arguments[0] = arguments[0].clone().required(true);
                }

                // A closed set parses in clap as well, so a value outside it is
                // refused with the set listed.
                if let Some(FieldFamily::Values(values)) = dynamic.family(key.key) {
                    arguments[0] = arguments[0]
                        .clone()
                        .value_parser(PossibleValuesParser::new(values));
                }

                arguments
            })
            .collect()
    }

    /// The dynamic form of this table, which knows each column's family and whether a
    /// create requires it.
    pub(crate) fn dynamic(self) -> DynamicTable {
        match self {
            Self::Record(table) => DynamicTable::Record(table),
            Self::Entity(table) => DynamicTable::Entity(table),
        }
    }

    /// Worked examples for one verb, shown under its help.
    ///
    /// Each one uses the table's own fields because an example naming a field the
    /// reader does not have is worse than none. These show the combinations worth
    /// knowing rather than the verb's generic shape, which its argument list covers.
    fn examples(self, verb: &str) -> Option<String> {
        let plural = self.plural();
        let filter = self.example_filter();
        let lines: Vec<String> = match verb {
            "select" => vec![
                format!("ceres {plural} select"),
                format!("ceres {plural} select {filter}"),
                format!("ceres {plural} select --limit 20 --order id:desc"),
                format!("ceres {plural} select --output rows.csv"),
            ],
            "follow" => vec![
                format!("ceres {plural} follow"),
                format!("ceres {plural} follow {filter}"),
            ],
            "count" => {
                let mut lines = vec![
                    format!("ceres {plural} count"),
                    format!("ceres {plural} count {filter}"),
                ];
                if let Self::Record(_) = self {
                    lines.push(format!("ceres {plural} count --every day"));
                }

                lines
            }
            "any" => vec![
                format!("ceres {plural} any {filter}"),
                format!("ceres {plural} any {filter} && echo found"),
            ],
            "create" => vec![format!("ceres {plural} create {}", self.example_create())],
            "update" => vec![
                format!(
                    "ceres {plural} update {filter} --set '{}'",
                    self.example_set()
                ),
                format!(
                    "ceres {plural} update {filter} --set '{}' --no-confirm",
                    self.example_set()
                ),
            ],
            "delete" => vec![
                format!("ceres {plural} delete {filter}"),
                format!("ceres {plural} delete {filter} --no-confirm"),
            ],
            "load" => vec![
                format!("ceres {plural} load rows.jsonl"),
                format!("ceres {plural} load rows.csv --on-conflict update"),
            ]
            .into_iter()
            .chain(
                matches!(self, Self::Record(_))
                    .then(|| format!("ceres {plural} load rows.jsonl --export")),
            )
            .collect(),
            _ => return None,
        };

        let mut rendered = String::from("Examples:\n");
        for line in lines {
            rendered.push_str("  ");
            rendered.push_str(&line);
            rendered.push('\n');
        }

        Some(rendered)
    }
}

/// The long form of a wire key, `max_age` arriving as `--max-age`.
pub(crate) fn long(key: &str) -> String {
    key.replace('_', "-")
}

/// Read the keys a parsed invocation carried, as the wire pairs the compiler takes.
///
/// Argument order is preserved because a filter reads as a sequence and a reader who
/// wrote their flags in an order expects to see it kept. A boolean arrives as the value
/// it was given, and `--no-key` as `false`.
pub(crate) fn pairs(keys: &[FilterKey], matches: &clap::ArgMatches) -> Vec<(String, String)> {
    let mut placed: Vec<(usize, String, String)> = Vec::new();
    for key in keys {
        match key.arity {
            Arity::Value => {
                let Some(values) = matches.get_many::<String>(key.key) else {
                    continue;
                };
                let indices = matches
                    .indices_of(key.key)
                    .expect("a present argument has indices");
                for (index, value) in indices.zip(values) {
                    placed.push((index, key.key.to_string(), value.clone()));
                }
            }
            Arity::Flag => {
                // The positive spelling carries a value, its bare form filled in by the
                // parser.
                if let Some(value) = matches.get_one::<String>(key.key) {
                    let index = matches.index_of(key.key).unwrap_or_default();
                    placed.push((index, key.key.to_string(), value.clone()));
                }

                let negated = format!("no-{}", long(key.key));
                if matches.get_flag(&negated) {
                    let index = matches.index_of(&negated).unwrap_or_default();
                    placed.push((index, key.key.to_string(), "false".to_string()));
                }
            }
        }
    }

    placed.sort_by_key(|(index, _, _)| *index);
    placed
        .into_iter()
        .map(|(_, key, value)| (key, value))
        .collect()
}

/// Declare one key as the arguments that carry it.
///
/// A value key is repeatable. A boolean takes an optional `true` or `false` and pairs
/// with a `--no-key`, each overriding the other, so the last one wins.
fn argument(key: FilterKey, help: String, heading: &'static str) -> Vec<Arg> {
    let name = long(key.key);
    match key.arity {
        Arity::Value => vec![
            Arg::new(key.key.to_string())
                .long(name)
                .action(ArgAction::Append)
                .value_name("VALUE")
                .help_heading(heading)
                .help(help),
        ],
        Arity::Flag => {
            let negated = format!("no-{name}");
            // The negated half is real surface but listing it doubles the boolean
            // entries for nothing so it hides and the visible half names it. A reader
            // who cannot see `--no-internal` will not guess it exists.
            let help = format!("{help} Pass `--{negated}` for the opposite.");
            vec![
                Arg::new(key.key.to_string())
                    .long(name)
                    .num_args(0..=1)
                    .default_missing_value("true")
                    .value_parser(["true", "false"])
                    .value_name("BOOL")
                    .overrides_with(negated.clone())
                    .help_heading(heading)
                    .help(help),
                Arg::new(negated.clone())
                    .long(negated)
                    .action(ArgAction::SetTrue)
                    .overrides_with(key.key.to_string())
                    .hide(true),
            ]
        }
    }
}

/// One filter key's help line.
///
/// Written from the key's role rather than its spelling so a key added to an entity
/// arrives with a description that is right by construction. `plural` names the rows
/// being narrowed.
fn filter_help(key: FilterKey, plural: &str) -> String {
    let field = key.field.map(long).unwrap_or_default();
    match key.role {
        Role::Equality => match key.arity {
            Arity::Flag => format!("Only {plural} whose {field} is set."),
            Arity::Value => {
                format!("Only {plural} with this {field}. Repeat to match any of several.")
            }
        },
        Role::Root => "Resolve relative address selectors against this address.".to_string(),
        Role::Window(Window::Absolute) => {
            let side = if key.key.starts_with("after") {
                "at or after"
            } else {
                "before"
            };
            format!(
                "Only {plural} recorded {side} this time, or this long ago as a duration \
                 such as `2h`."
            )
        }
        Role::Window(Window::Subsample) => {
            "Thin the result, keeping one row per interval.".to_string()
        }
        Role::Computed => format!(
            "Only {plural} that are {}.",
            long(key.key).replace('-', " ")
        ),
        Role::Condition => format!(
            "Only {plural} meeting this condition, `field operator value` such as \
             `data.depth > 10` or a YAML tree such as `{{or: [{{level: {{ge: warning}}}}]}}`. \
             Repeatable."
        ),
        Role::Query => match key.key {
            "order" => "Sort by this field, `field:desc` to reverse. Repeatable.".to_string(),
            "limit" => format!("Return at most this many {plural}."),
            _ => format!("Skip this many {plural} before returning any."),
        },
    }
}

/// The heading a filter argument is listed under.
///
/// A table brings twenty or more of these so listing them beside the handful of output
/// controls buries both. The headings make a long list readable.
const FILTERING: &str = "Filtering";
const OUTPUT: &str = "Output";
const WRITING: &str = "Writing";
const VALUES: &str = "Values";

/// The destination a verb writes to, which every verb declares.
fn output() -> Arg {
    Arg::new("output")
        .long("output")
        .short('o')
        .value_name("PATH")
        .help_heading(OUTPUT)
        .help("Write to this file rather than standard output.")
}

/// The output controls a verb rendering rows takes.
///
/// A verb rendering one value takes only a destination because a field selection, a
/// data format, and a header row mean nothing for a count or an existence check.
fn row_arguments() -> Vec<Arg> {
    vec![
        output(),
        Arg::new("format")
            .long("format")
            .short('f')
            .value_name("FORMAT")
            .value_parser(["json", "csv", "table"])
            .help_heading(OUTPUT)
            .help(
                "Render as JSON lines, CSV, or a table. JSON lines unless --output names \
                 a file the shape can be read from.",
            ),
        Arg::new("field")
            .long("field")
            .action(ArgAction::Append)
            .value_name("[ALIAS:]FIELD")
            .help_heading(OUTPUT)
            .help("Output only this field, optionally renamed. Repeatable."),
        Arg::new("header")
            .long("header")
            .action(ArgAction::SetTrue)
            .overrides_with("no-header")
            .help_heading(OUTPUT)
            .help("Write a CSV header row, which is the default. `--no-header` omits it."),
        Arg::new("no-header")
            .long("no-header")
            .action(ArgAction::SetTrue)
            .overrides_with("header")
            .hide(true),
    ]
}

/// The positional field selection a verb choosing its own columns takes.
fn field_positional() -> Arg {
    Arg::new("fields")
        .action(ArgAction::Append)
        .value_name("FIELDS")
        .help(
            "Output only these fields, each optionally renamed as `alias:field`. A field may be \
             a path into data, such as `depth:data.depth`.",
        )
}

/// The confirmation and collection controls a filtered write takes.
fn write_arguments(verb: &str) -> Vec<Arg> {
    vec![
        Arg::new("confirm")
            .long("confirm")
            .action(ArgAction::SetTrue)
            .overrides_with("no-confirm")
            .help_heading(WRITING)
            .help("Ask before writing, which is the default when standard input is a terminal."),
        Arg::new("no-confirm")
            .long("no-confirm")
            .short('y')
            .action(ArgAction::SetTrue)
            .overrides_with("confirm")
            .help_heading(WRITING)
            .help("Write without asking."),
        Arg::new("collect")
            .long("collect")
            .action(ArgAction::SetTrue)
            .help_heading(WRITING)
            .help(format!(
                "Output the {verb} rows rather than how many. Ordering is not preserved."
            )),
    ]
}

/// The complete command tree, as the user sees it.
///
/// Building injects clap's own help and version entries, so the tree is built here for
/// punctuation to reach them.
pub(crate) fn tree() -> Command {
    let mut command = declared();
    command.build();
    punctuate(command)
}

/// The declared surface alone: the derived commands plus every table command group,
/// without clap's built-in entries. The reference page renders from this.
pub(crate) fn declared() -> Command {
    let command = Table::all()
        .into_iter()
        .fold(crate::cli::Cli::command(), |command, table| {
            command.subcommand(table.command())
        });

    punctuate(command)
}

/// Restore the period clap strips when a doc comment becomes help text.
///
/// Every help string is written with its terminal punctuation, and the derive API has no
/// setting to keep it, so the built tree is repaired here. The root's own about is the
/// version banner, which recursion never reaches.
fn punctuate(command: Command) -> Command {
    command
        .mut_args(
            |argument| match argument.get_help().map(ToString::to_string) {
                Some(help) if !help.ends_with(['.', '!', '?']) => argument.help(format!("{help}.")),
                _ => argument,
            },
        )
        .mut_subcommands(|subcommand| {
            let subcommand = punctuate(subcommand);
            match subcommand.get_about().map(ToString::to_string) {
                Some(about) if !about.ends_with(['.', '!', '?']) => {
                    subcommand.about(format!("{about}."))
                }
                _ => subcommand,
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_tree_is_consistent() {
        // Clap checks argument names and conflicts only when a command is built, so a table
        // whose filter keys collide fails here rather than on every run of the binary.
        tree().debug_assert();
    }

    #[test]
    fn every_group_declares_its_verbs() {
        for table in Table::all() {
            let command = table.command();
            let declared: Vec<_> = command
                .get_subcommands()
                .map(|verb| verb.get_name())
                .collect();

            // Only the component-filled record tables can be followed, every other verb
            // belongs to every group, and the users group adds `invite` and `reset`.
            let users = table == Table::Entity(EntityTable::Users);
            let expected: Vec<_> = VERBS
                .iter()
                .filter(|verb| **verb != "follow" || table.follows())
                .copied()
                .chain(users.then_some(["invite", "reset"]).into_iter().flatten())
                .collect();
            assert_eq!(declared, expected, "{}", table.plural());
        }
    }

    /// The long flags one verb of a table declares.
    fn flags(table: Table, verb: &str) -> Vec<String> {
        table
            .command()
            .find_subcommand(verb)
            .unwrap()
            .get_arguments()
            .filter_map(|arg| arg.get_long().map(String::from))
            .collect()
    }

    #[test]
    fn a_filtered_verb_takes_conditions_and_the_window() {
        let particles = Table::Record(RecordTable::Particles);
        for verb in ["select", "follow", "count", "any", "update", "delete"] {
            let flags = flags(particles, verb);
            for flag in ["where", "after", "before", "root"] {
                assert!(
                    flags.iter().any(|long| long == flag),
                    "{verb} lacks --{flag}"
                );
            }

            // A field or an operator is written inside a condition.
            for flag in ["address", "type-prefix", "max-age", "after-hour"] {
                assert!(
                    !flags.iter().any(|long| long == flag),
                    "{verb} has --{flag}"
                );
            }
        }

        // Only a verb reading a list orders, pages and thins it.
        let select = flags(particles, "select");
        let count = flags(particles, "count");
        for flag in ["order", "limit", "offset", "subsample"] {
            assert!(
                select.iter().any(|long| long == flag),
                "select lacks --{flag}"
            );
            assert!(!count.iter().any(|long| long == flag), "count has --{flag}");
        }
    }

    #[test]
    fn a_boolean_column_declares_both_of_its_spellings() {
        // Dropping the negated half is the easy mistake, and it is silent.
        let flags = flags(Table::Entity(EntityTable::Workspaces), "create");
        for flag in ["show-when-logged-out", "no-show-when-logged-out"] {
            assert!(flags.iter().any(|long| long == flag), "--{flag} is missing");
        }
    }

    #[test]
    fn a_create_names_columns_rather_than_filter_keys() {
        // A user's password is a column no filter exposes so a create surface built
        // from the filter keys would leave no way to set one.
        let users = Table::Entity(EntityTable::Users);
        let create = users.command();
        let create = create.find_subcommand("create").unwrap();
        let longs: Vec<_> = create
            .get_arguments()
            .filter_map(|arg| arg.get_long())
            .collect();

        assert!(longs.contains(&"password"));
        assert!(longs.contains(&"username"));
        assert!(longs.contains(&"email"));
        // A filter's operations name no column so a create does not take them.
        assert!(!longs.contains(&"email-contains"));
    }

    #[test]
    fn repeated_conditions_keep_their_order() {
        let variables = Table::Entity(EntityTable::Variables);
        let matches = variables
            .command()
            .try_get_matches_from([
                "variables",
                "select",
                "--where",
                "name = speed",
                "--limit",
                "5",
                "--where",
                "address = @motor",
            ])
            .unwrap();
        let select = matches.subcommand_matches("select").unwrap();

        assert_eq!(
            pairs(&variables.keys(true), select),
            [
                ("where", "name = speed"),
                ("limit", "5"),
                ("where", "address = @motor"),
            ]
            .map(|(key, value)| (key.to_string(), value.to_string()))
        );

        // An update without set values is an argument error rather than a delegation.
        assert!(
            variables
                .command()
                .try_get_matches_from(["variables", "update", "--where", "name = speed"])
                .is_err()
        );
    }
}
