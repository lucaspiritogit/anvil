use crate::app::App;
use crate::protocol::{Agent, Health, ServerEvent, Snapshot, decode};
use crate::text::clean;
use crate::{Msg, address};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::value::RawValue;
use serde_json::{Value, json};
use std::borrow::Cow;
use std::io::{BufRead, BufReader, Read};
use std::sync::mpsc::Sender;
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::Duration;
use ureq::AgentBuilder;

const MAX_BODY: u64 = 256 * 1024 * 1024;
const DROPPED: &str = "The connection dropped before Anvil answered. Check the task before trying again.";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Wait {
    Read,
    Write,
    Ship,
}

impl Wait {
    fn seconds(self) -> u64 {
        match self {
            Self::Read => 60,
            Self::Write => 120,
            Self::Ship => 30 * 60,
        }
    }
}

#[derive(Clone)]
pub struct Client {
    pub address: String,
    tx: Sender<Msg>,
    listener: Arc<OnceLock<thread::Thread>>,
}

pub enum Link {
    Online { snapshot: Box<Snapshot>, agents: Vec<Agent> },
    Offline { reason: String, retry: Duration },
}

fn agent(read_timeout: u64) -> ureq::Agent {
    AgentBuilder::new()
        .redirects(0)
        .max_idle_connections(0)
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(read_timeout))
        .timeout_write(Duration::from_secs(30))
        .user_agent("anvil-tui")
        .build()
}

fn read_body(response: ureq::Response) -> std::io::Result<Vec<u8>> {
    let mut body = Vec::new();
    response.into_reader().take(MAX_BODY).read_to_end(&mut body)?;
    Ok(body)
}

fn status_error(response: ureq::Response) -> String {
    #[derive(Deserialize)]
    struct Failure {
        error: String,
    }
    let status = response.status();
    match serde_json::from_slice::<Failure>(&read_body(response).unwrap_or_default()) {
        Ok(failure) => clean(&failure.error).into_owned(),
        Err(_) => format!("The server answered with status {status}."),
    }
}

impl Client {
    pub fn new(address: String, tx: Sender<Msg>) -> Self {
        Self { address, tx, listener: Arc::default() }
    }

    pub fn request<T: DeserializeOwned>(&self, channel: &str, input: Option<Value>, wait: Wait) -> Result<T, String> {
        let body = match input {
            Some(input) => json!({ "channel": channel, "input": input }),
            None => json!({ "channel": channel }),
        };
        let response = agent(wait.seconds()).post(&format!("{}/rpc", self.address)).set("Content-Type", "application/json").send_string(&body.to_string());
        let body = match response {
            Ok(response) if response.status() == 200 => {
                read_body(response).map_err(|error| if wait == Wait::Read { format!("The connection dropped: {error}") } else { DROPPED.into() })?
            }
            Ok(response) | Err(ureq::Error::Status(_, response)) => return Err(status_error(response)),
            Err(ureq::Error::Transport(error)) => {
                let connected = !matches!(error.kind(), ureq::ErrorKind::ConnectionFailed | ureq::ErrorKind::Dns);
                return Err(if wait != Wait::Read && connected { DROPPED.into() } else { "Anvil did not answer.".into() });
            }
        };
        let body: &[u8] = if body.is_empty() { b"null" } else { &body };
        serde_json::from_slice(body).map_err(|error| format!("Anvil sent an answer this version cannot read: {error}"))
    }

    pub fn call<T, F>(&self, channel: &'static str, input: Option<Value>, wait: Wait, then: F)
    where
        T: DeserializeOwned + Send + 'static,
        F: FnOnce(&mut App, Result<T, String>) + Send + 'static,
    {
        self.run(move |client| client.request(channel, input, wait), then);
    }

    pub fn run<T, W, F>(&self, work: W, then: F)
    where
        T: Send + 'static,
        W: FnOnce(&Client) -> Result<T, String> + Send + 'static,
        F: FnOnce(&mut App, Result<T, String>) + Send + 'static,
    {
        let client = self.clone();
        thread::spawn(move || {
            let result = work(&client);
            let _ = client.tx.send(Msg::Reply(Box::new(move |app| then(app, result))));
        });
    }

    pub fn listen(&self) {
        let client = self.clone();
        let listener = thread::spawn(move || {
            let mut attempt = 0;
            loop {
                let reason = client.stream(&mut attempt);
                let retry = Duration::from_secs((1 << attempt.min(4)).min(15));
                attempt += 1;
                if client.tx.send(Msg::Link(Link::Offline { reason, retry })).is_err() {
                    return;
                }
                thread::park_timeout(retry);
            }
        });
        let _ = self.listener.set(listener.thread().clone());
    }

    pub fn reconnect(&self) {
        if let Some(listener) = self.listener.get() {
            listener.unpark();
        }
    }

    fn stream(&self, attempt: &mut u32) -> String {
        let stream = match agent(45).get(&format!("{}/events", self.address)).call() {
            Ok(response) if response.status() == 200 => response,
            Ok(response) | Err(ureq::Error::Status(_, response)) => return status_error(response),
            Err(ureq::Error::Transport(_)) if address::is_local(&self.address) => {
                return format!("No Anvil server is running at {}.", self.address);
            }
            Err(ureq::Error::Transport(error)) => return clean(&format!("Could not reach {}: {}", self.address, error.kind())).into_owned(),
        };
        let health = match agent(Wait::Read.seconds()).get(&format!("{}/health", self.address)).call() {
            Ok(response) => read_body(response).ok().and_then(|body| serde_json::from_slice::<Health>(&body).ok()),
            Err(_) => None,
        };
        match health {
            Some(health) if &*health.service != "anvil" || !health.ok => return "This address is not an Anvil server.".into(),
            Some(health) if !health.ready => return "Anvil is still starting.".into(),
            Some(_) => {}
            None => return "This address did not answer like an Anvil server.".into(),
        }
        let agents = self.request("agents:list", None, Wait::Read);
        let link = match (self.request("workspaces:snapshot", None, Wait::Read), agents) {
            (Ok(snapshot), Ok(agents)) => Link::Online { snapshot, agents },
            (Err(error), _) | (_, Err(error)) => return error,
        };
        *attempt = 0;
        if self.tx.send(Msg::Link(link)).is_err() {
            return String::new();
        }
        let mut reader = BufReader::with_capacity(64 * 1024, stream.into_reader());
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => return "The connection to Anvil dropped.".into(),
                Ok(_) => {}
            }
            let Some(data) = line.strip_prefix(b"data: ") else { continue };
            match parse_event(data) {
                Ok(Some(event)) => {
                    if self.tx.send(Msg::Server(event)).is_err() {
                        return String::new();
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    let _ = self.tx.send(Msg::Notice(format!("Skipped an update this version cannot read: {error}")));
                }
            }
        }
    }
}

fn parse_event(data: &[u8]) -> serde_json::Result<Option<ServerEvent>> {
    #[derive(Deserialize)]
    struct Envelope<'a> {
        #[serde(borrow)]
        channel: Cow<'a, str>,
        #[serde(borrow)]
        payload: Option<&'a RawValue>,
    }
    let envelope: Envelope = serde_json::from_slice(data)?;
    decode(&envelope.channel, envelope.payload.map_or("null", RawValue::get))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_events_from_the_stream() {
        let event = parse_event(b"{\"channel\":\"task:deleted\",\"payload\":\"t1\"}\n").unwrap();
        assert!(matches!(event, Some(ServerEvent::TaskDeleted(id)) if id == "t1"));
        assert!(parse_event(b"{\"channel\":\"caffeine:changed\"}\n").unwrap().is_none());
        assert!(parse_event(b"{oops").is_err());
    }
}
