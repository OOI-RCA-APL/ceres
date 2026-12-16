//! The mail server the engine sends password reset and invitation mail through.

use ceres_macros::kebab_aliases;
use lettre::message::Mailbox;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::error::{Problem, Problems};
use crate::values::Secret;

/// How the connection to the mail server is secured.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum EmailSecurity {
    /// TLS from the first byte, usually on port 465.
    Tls,
    /// A plain connection upgraded with `STARTTLS` before signing in, usually on port 587.
    #[default]
    Starttls,
    /// No encryption, for a relay on the same host or network, usually on port 25.
    None,
}

impl EmailSecurity {
    /// The port mail servers conventionally serve this security on.
    pub fn default_port(self) -> u16 {
        match self {
            Self::Tls => 465,
            Self::Starttls => 587,
            Self::None => 25,
        }
    }
}

/// The mail server the engine sends password reset and invitation mail through.
#[kebab_aliases]
#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields, rename_all = "kebab-case")]
#[schemars(title = "EmailConfig")]
pub struct RawEmailConfig {
    /// Host name of the mail server.
    pub host: Option<String>,

    /// Port of the mail server, 465 for `tls`, 587 for `starttls` and 25 for `none` when
    /// omitted.
    pub port: Option<u16>,

    /// How the connection is secured: `tls`, `starttls` or `none`, `starttls` when omitted.
    pub security: Option<EmailSecurity>,

    /// User to sign in to the mail server as. Omit it with `password` for a relay that takes
    /// mail without signing in.
    pub username: Option<String>,

    /// Password to sign in to the mail server with.
    pub password: Option<Secret>,

    /// Sender of every mail, as `address@example.com` or `Name <address@example.com>`.
    pub sender: Option<String>,
}

/// Validated mail server settings.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EmailConfig {
    pub host: String,
    pub port: u16,
    pub security: EmailSecurity,
    pub username: Option<String>,
    pub password: Option<Secret>,
    pub sender: String,
}

impl EmailConfig {
    /// The sender as a parsed mailbox, which validation guarantees.
    pub fn mailbox(&self) -> Mailbox {
        self.sender.parse().expect("validation parsed the sender")
    }
}

impl TryFrom<RawEmailConfig> for EmailConfig {
    type Error = Problems;

    fn try_from(raw: RawEmailConfig) -> Result<Self, Problems> {
        let mut problems = Problems::default();
        let host = problems.require(
            raw.host,
            "host",
            |host| host.trim().is_empty(),
            "must not be empty.",
        );
        let sender = problems.require(
            raw.sender,
            "sender",
            |sender| sender.trim().is_empty(),
            "must not be empty.",
        );
        if !sender.is_empty()
            && let Err(error) = sender.parse::<Mailbox>()
        {
            problems.push(Problem::new(
                "sender",
                format!("is not a mail address: {error}."),
            ));
        }

        match (&raw.username, &raw.password) {
            (Some(_), None) => {
                problems.push(Problem::new("password", "is required with `username`."));
            }
            (None, Some(_)) => {
                problems.push(Problem::new("username", "is required with `password`."));
            }
            _ => {}
        }

        let security = raw.security.unwrap_or_default();
        problems.into_result(Self {
            host,
            port: raw.port.unwrap_or(security.default_port()),
            security,
            username: raw.username,
            password: raw.password,
            sender,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(yaml: &str) -> Result<EmailConfig, Problems> {
        EmailConfig::try_from(
            yaml_serde::from_str::<RawEmailConfig>(yaml).expect("the YAML parses"),
        )
    }

    fn locations(problems: Problems) -> Vec<String> {
        problems
            .0
            .into_iter()
            .map(|problem| problem.location)
            .collect()
    }

    #[test]
    fn the_port_follows_the_security() {
        let config = parse("host: mail\nsender: ceres@example.com\nsecurity: tls\n").unwrap();
        assert_eq!(config.port, 465);
        let config = parse("host: mail\nsender: ceres@example.com\n").unwrap();
        assert_eq!(
            (config.security, config.port),
            (EmailSecurity::Starttls, 587)
        );
        let config =
            parse("host: mail\nsender: ceres@example.com\nsecurity: none\nport: 2525\n").unwrap();
        assert_eq!(config.port, 2525);
    }

    #[test]
    fn the_sender_takes_a_display_name() {
        let config = parse("host: mail\nsender: Ceres <ceres@example.com>\n").unwrap();
        assert_eq!(config.mailbox().email.to_string(), "ceres@example.com");
        assert_eq!(config.mailbox().name.as_deref(), Some("Ceres"));
    }

    #[test]
    fn host_and_sender_are_required() {
        assert_eq!(
            locations(parse("port: 25\n").unwrap_err()),
            ["host", "sender"]
        );
        assert_eq!(
            locations(parse("host: mail\nsender: not an address\n").unwrap_err()),
            ["sender"]
        );
    }

    #[test]
    fn username_and_password_come_together() {
        let base = "host: mail\nsender: ceres@example.com\n";
        assert_eq!(
            locations(parse(&format!("{base}username: ceres\n")).unwrap_err()),
            ["password"]
        );
        assert_eq!(
            locations(parse(&format!("{base}password: secret\n")).unwrap_err()),
            ["username"]
        );
        let config = parse(&format!("{base}username: ceres\npassword: secret\n")).unwrap();
        assert_eq!(config.password.unwrap().expose(), "secret");
    }
}
