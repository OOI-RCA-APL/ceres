//! HTTP client for a running engine's CLI server.
//!
//! The engine writes a per-project server info file holding the ephemeral port and the token
//! the CLI authenticates with. Requests target `http://127.0.0.1:<port>/api/`, the address
//! the server binds, so neither the resolver nor a proxy can route them anywhere else.

use std::time::Duration;

use serde::de::DeserializeOwned;

use crate::error::{Result, fail, failure};
use crate::project::{Project, ServerInfo};

/// Client for the CLI server of the engine running this project.
pub struct Client {
    info: ServerInfo,
}

impl Client {
    /// Create a client from the project's server info file.
    ///
    /// Fails when the file is missing or unreadable, which means no engine is running.
    pub fn connect(project: &Project) -> Result<Self> {
        match project.server_info() {
            Some(info) => Ok(Self { info }),
            None => Err(failure!(
                "Server does not appear to be running. '{}' doesn't exist or isn't readable.",
                project.server_info_path().display()
            )),
        }
    }

    /// Create a client only when the server info file exists and the server responds.
    pub fn connect_alive(project: &Project) -> Option<Self> {
        let client = Self::connect(project).ok()?;
        if client.alive() { Some(client) } else { None }
    }

    /// The setup code the running engine admits first-administrator setup with, if any.
    pub fn setup_code(&self) -> Option<&str> {
        self.info.setup_code.as_deref()
    }

    /// Check whether the server is reachable and responding.
    pub fn alive(&self) -> bool {
        let agent = agent(Some(Duration::from_secs(2)));
        match agent
            .get(self.url("alive", &[]))
            .header("Authorization", &self.info.token)
            .call()
        {
            Ok(response) => response.status().as_u16() < 502,
            Err(_) => false,
        }
    }

    /// Open a websocket against a streaming route, with the filter as query parameters.
    ///
    /// The engine compiles the query itself, so the pairs cross as typed rather than as
    /// a re-serialized filter, and the route is the same path its listing is served on.
    pub fn stream(
        &self,
        path: &str,
        pairs: &[(String, String)],
    ) -> Result<tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>>
    {
        let query: Vec<(&str, &str)> = pairs
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        let url = self.url(path, &query).replacen("http://", "ws://", 1);

        let request = tungstenite::http::Request::builder()
            .uri(&url)
            .header("Authorization", &self.info.token)
            // The handshake headers a client has to send for itself once the request is
            // built by hand rather than from a bare URL.
            .header("Host", format!("127.0.0.1:{}", self.info.port))
            .header("Connection", "Upgrade")
            .header("Upgrade", "websocket")
            .header("Sec-WebSocket-Version", "13")
            .header(
                "Sec-WebSocket-Key",
                tungstenite::handshake::client::generate_key(),
            )
            .body(())
            .map_err(|error| failure!("Failed to build the stream request. {error}"))?;

        match tungstenite::connect(request) {
            Ok((socket, _)) => Ok(socket),
            Err(error) => Err(failure!("Failed to open the stream. {error}")),
        }
    }

    /// Send a GET request and return the response body.
    pub fn get(&self, path: &str, query: &[(&str, &str)]) -> Result<String> {
        let request = agent(None)
            .get(self.url(path, query))
            .header("Authorization", &self.info.token);

        Self::body(request.call())
    }

    /// Send a POST request with an optional JSON body and return the response body.
    pub fn post(
        &self,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&serde_json::Value>,
    ) -> Result<String> {
        let request = agent(None)
            .post(self.url(path, query))
            .header("Authorization", &self.info.token);

        match body {
            Some(body) => Self::body(request.send_json(body)),
            None => Self::body(request.send_empty()),
        }
    }

    /// Build a full request URL from a path and query parameters.
    fn url(&self, path: &str, query: &[(&str, &str)]) -> String {
        let mut url = format!("http://127.0.0.1:{}/api/{path}", self.info.port);

        for (index, (name, value)) in query.iter().enumerate() {
            let separator = if index == 0 { '?' } else { '&' };
            url.push(separator);
            url.push_str(name);
            url.push('=');
            url.push_str(&encode(value));
        }

        url
    }

    /// Extract the response body, converting error statuses into CLI failures.
    fn body(
        response: std::result::Result<ureq::http::Response<ureq::Body>, ureq::Error>,
    ) -> Result<String> {
        let mut response =
            response.map_err(|error| failure!("Failed to connect to the CLI server. {error}"))?;

        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .read_to_string()
            .map_err(|error| failure!("Failed to read response. {error}"))?;

        if status >= 400 {
            if body.is_empty() {
                fail!("Request failed with status {status}.");
            }

            fail!("{}", error_message(&body));
        }

        Ok(body)
    }
}

/// The sentences an engine's error envelope carries, or the body as it came when it carries
/// none, so a refusal reads as text rather than JSON.
fn error_message(body: &str) -> String {
    let Ok(envelope) = serde_json::from_str::<serde_json::Value>(body) else {
        return body.to_string();
    };

    let problems: Vec<String> = envelope["problems"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|problem| {
            let message = problem["message"].as_str()?;
            let location: Vec<String> = problem["location"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|part| {
                    part.as_str()
                        .map_or_else(|| part.to_string(), str::to_string)
                })
                .collect();
            Some(if location.is_empty() {
                message.to_string()
            } else {
                format!("{}: {message}", location.join("."))
            })
        })
        .collect();
    if !problems.is_empty() {
        return problems.join(" ");
    }

    match envelope["message"].as_str() {
        Some(message) => message.to_string(),
        None => body.to_string(),
    }
}

/// Build an HTTP agent, optionally with a global timeout.
fn agent(timeout: Option<Duration>) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(timeout)
        .http_status_as_error(false)
        // Every request targets the loopback interface, and the default config takes a
        // proxy from `http_proxy`, which would route them to a host that cannot reach
        // the engine.
        .proxy(None)
        .build()
        .into()
}

/// Parse a response body the engine answered with.
pub(crate) fn parse<T: DeserializeOwned>(body: &str) -> Result<T> {
    serde_json::from_str(body).map_err(|error| failure!("Received an invalid response. {error}"))
}

/// Percent-encode a query parameter value or a path segment.
pub(crate) fn encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }

    encoded
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_values_are_percent_encoded() {
        assert_eq!(encode("@sensor:all|~"), "%40sensor%3Aall%7C~");
        assert_eq!(encode("plain-value_1.0~"), "plain-value_1.0~");
    }

    #[test]
    fn an_error_envelope_reads_as_its_sentences() {
        let refused = r#"{"__error__":true,"type":"validation-failed-error","problems":[
            {"type":"value_error","location":["after"],"message":"Abc."},
            {"type":"value_error","location":[],"message":"Abcd."}]}"#;
        assert_eq!(error_message(refused), "after: Abc. Abcd.");
        assert_eq!(error_message("abc"), "abc");
    }

    // The engine is faked with one loopback listener because what matters is where the
    // request lands, not what the engine answers.
    #[test]
    fn a_proxied_environment_cannot_reroute_the_loopback_client() {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buffer = [0u8; 1024];
                let _ = stream.read(&mut buffer);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
            }
        });

        let client = Client {
            info: ServerInfo {
                port,
                token: "token".into(),
                setup_code: None,
            },
        };

        // A proxied request goes to the dead proxy address and fails, so aliveness
        // proves the proxy was ignored. SAFETY: no other test reads or writes the
        // variables.
        unsafe { std::env::set_var("http_proxy", "http://127.0.0.1:1") };
        unsafe { std::env::set_var("HTTP_PROXY", "http://127.0.0.1:1") };
        unsafe { std::env::set_var("ALL_PROXY", "http://127.0.0.1:1") };
        let alive = client.alive();
        unsafe { std::env::remove_var("http_proxy") };
        unsafe { std::env::remove_var("HTTP_PROXY") };
        unsafe { std::env::remove_var("ALL_PROXY") };

        assert!(alive, "the client went to the proxy rather than the engine");
    }
}
