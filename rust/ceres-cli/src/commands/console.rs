//! Commands for interacting with a project's web console.

use std::net::IpAddr;
use std::process::Command;

use ceres_config::ConfigMeta;
use serde::Deserialize;
use serde::de::IgnoredAny;

use crate::client::Client;
use crate::error::{Result, fail, failure};
use crate::output::Output;
use crate::project::Project;

/// Write the project's web console URL to stdout, or its setup link while the running
/// engine waits for its first account.
pub fn url(project: &Project, output: &Output) -> Result<()> {
    output.put(console_link(project)?);
    Ok(())
}

/// Open the project's web console in a browser, on its setup link while the running
/// engine waits for its first account.
pub fn open(project: &Project) -> Result<()> {
    let url = console_link(project)?;

    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };

    Command::new(program)
        .arg(&url)
        .status()
        .map_err(|error| failure!("Failed to open {url}. {error}"))?;

    Ok(())
}

/// The console URL, or its setup link while a running engine has no user yet.
fn console_link(project: &Project) -> Result<String> {
    let url = console_url(&project.load_meta()?)?;
    Ok(match pending_setup_code(project) {
        Some(code) => format!("{url}/login?setup={code}"),
        None => url,
    })
}

/// What the engine reports about first-account setup, open while `setup` is set.
#[derive(Deserialize)]
struct Features {
    setup: Option<IgnoredAny>,
}

/// The setup code of a running engine that still waits for its first account.
fn pending_setup_code(project: &Project) -> Option<String> {
    let client = Client::connect_alive(project)?;
    let code = client.setup_code()?.to_string();
    let features: Features = serde_json::from_str(&client.get("auth/features", &[]).ok()?).ok()?;
    features.setup.is_some().then_some(code)
}

/// The web console's address: `console.url` when set, else one built from the server
/// configuration.
pub(crate) fn console_url(meta: &ConfigMeta) -> Result<String> {
    if let Some(url) = &meta.console.url {
        return Ok(url.clone());
    }

    let Some((scheme, port)) = meta.server.console_listener() else {
        fail!(
            "Server is not configured. Add a `server.https` or `server.http` listener to \
             `ceres.yaml`."
        );
    };

    // Validation guarantees the bind address parses, and a wildcard is reachable locally.
    let host = match meta.server.bind.parse::<IpAddr>() {
        Ok(address) if address.is_unspecified() => "localhost".to_string(),
        Ok(IpAddr::V6(address)) => format!("[{address}]"),
        _ => meta.server.bind.clone(),
    };

    Ok(format!("{scheme}://{host}:{port}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_resolve_host_and_scheme() {
        let meta = ConfigMeta::parse("server:\n  http:\n    port: 8080\n").unwrap();
        assert_eq!(console_url(&meta).unwrap(), "http://localhost:8080");

        let meta = ConfigMeta::parse(
            "server:\n  bind: 10.0.0.5\n  https:\n    port: 8443\n  http:\n    redirect: true\n",
        )
        .unwrap();
        assert_eq!(console_url(&meta).unwrap(), "https://10.0.0.5:8443");

        let meta = ConfigMeta::parse("server:\n  bind: '::1'\n  http: {}\n").unwrap();
        assert_eq!(console_url(&meta).unwrap(), "http://[::1]:80");
        let meta = ConfigMeta::parse("server:\n  bind: '::'\n  http: {}\n").unwrap();
        assert_eq!(console_url(&meta).unwrap(), "http://localhost:80");
    }

    #[test]
    fn the_configured_address_wins() {
        let meta = ConfigMeta::parse(
            "console:\n  url: https://ceres.example.com/\nserver:\n  http:\n    port: 8080\n",
        )
        .unwrap();
        assert_eq!(console_url(&meta).unwrap(), "https://ceres.example.com");
    }

    #[test]
    fn a_missing_port_explains_itself() {
        let meta = ConfigMeta::default();
        let error = console_url(&meta).unwrap_err();
        assert!(error.message.unwrap().contains("Server is not configured"));
    }
}
