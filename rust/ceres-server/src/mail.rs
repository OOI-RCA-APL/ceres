//! Sending mail through the project's mail server.

use ceres_config::{EmailConfig, EmailSecurity};
use lettre::message::Mailbox;
use lettre::transport::smtp::Error as SmtpError;
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

/// A connection to the mail server that `email` configures, verifying its certificate
/// against the system's trust store because mail relays often carry an internal authority's
/// certificate.
pub struct Mailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    sender: Mailbox,
}

impl Mailer {
    /// Prepare a mailer for `config` without connecting yet.
    pub fn new(config: &EmailConfig) -> Result<Self, SmtpError> {
        let builder = match config.security {
            EmailSecurity::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(&config.host)?,
            EmailSecurity::Starttls => {
                AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&config.host)?
            }
            EmailSecurity::None => {
                AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&config.host)
            }
        };
        let builder = builder.port(config.port);
        let builder = match (&config.username, &config.password) {
            (Some(username), Some(password)) => builder.credentials(Credentials::new(
                username.clone(),
                password.expose().to_owned(),
            )),
            _ => builder,
        };

        Ok(Self {
            transport: builder.build(),
            sender: config.mailbox(),
        })
    }

    /// Connect to the mail server and sign in, sending nothing, to prove the settings work.
    pub async fn test(&self) -> Result<(), String> {
        match self.transport.test_connection().await {
            Ok(true) => Ok(()),
            Ok(false) => Err("The mail server refused the connection.".to_owned()),
            Err(error) => Err(error.to_string()),
        }
    }

    /// Send a plain text mail to `recipient`.
    pub async fn send(
        &self,
        recipient: Mailbox,
        subject: &str,
        body: String,
    ) -> Result<(), String> {
        let message = Message::builder()
            .from(self.sender.clone())
            .to(recipient)
            .subject(subject)
            .body(body)
            .map_err(|error| error.to_string())?;
        self.transport
            .send(message)
            .await
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}
