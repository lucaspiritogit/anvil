use crate::app::{App, Modal};
use crate::net::Wait;
use crate::protocol::{Account, Callback, Terminal, TerminalOutput};
use crate::text::{Text, clean};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::process::Stdio;

const MAX_TERMINAL: usize = 64 * 1024;

#[derive(Default)]
pub struct Accounts {
    pub states: HashMap<String, Account>,
    pub versions: Option<HashMap<String, Option<Text>>>,
    pub cursor: usize,
    pub open: Option<String>,
    pub option: usize,
    pub key: Option<String>,
    pub code: String,
    pub note: Option<(String, bool)>,
    pub sending: bool,
    pub terminal: Option<Feed>,
    started: Option<String>,
    opened: Option<String>,
}

pub struct Feed {
    pub id: String,
    text: String,
    sequence: Option<u64>,
    early: Vec<TerminalOutput>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Connect(&'static str),
    Key,
    SignOut,
    Refresh,
}

impl Feed {
    fn new(id: String) -> Self {
        Self { id, text: String::new(), sequence: None, early: Vec::new() }
    }

    fn attach(&mut self, terminal: Terminal) {
        self.text = terminal.data;
        self.sequence = Some(terminal.sequence);
        for output in std::mem::take(&mut self.early) {
            self.push(output);
        }
    }

    fn push(&mut self, output: TerminalOutput) {
        match self.sequence {
            None => self.early.push(output),
            Some(sequence) if output.sequence > sequence => {
                self.text.push_str(&output.data);
                self.sequence = Some(output.sequence);
                if self.text.len() > MAX_TERMINAL {
                    let cut = self.text.ceil_char_boundary(self.text.len() - MAX_TERMINAL / 2);
                    self.text.drain(..cut);
                }
            }
            _ => {}
        }
    }

    pub fn lines(&self) -> Vec<String> {
        clean(&self.text).lines().map(|line| line.trim_end().to_string()).filter(|line| !line.is_empty()).collect()
    }
}

pub fn link(text: &str) -> Option<&str> {
    let start = text.find("https://")?;
    let end = text[start..].find(|char: char| char.is_whitespace() || char.is_control() || matches!(char, '"' | '\'' | '<' | '>')).map_or(text.len(), |end| start + end);
    Some(text[start..end].trim_end_matches(['.', ',', ')']))
}

pub fn discreet(account: &str) -> String {
    let words: Vec<String> = account
        .split(' ')
        .map(|word| match word.split_once('@') {
            Some((name, host)) => format!("{}…@{host}", name.chars().next().unwrap_or('…')),
            None => word.to_string(),
        })
        .collect();
    words.join(" ")
}

pub fn missing(agent: &str) -> &'static str {
    match agent {
        "codex" if cfg!(windows) => "Install the Codex CLI: npm install -g @openai/codex",
        "claude" if cfg!(windows) => "Install Claude Code in PowerShell: irm https://claude.ai/install.ps1 | iex",
        "codex" => "Install the Codex CLI: brew install --cask codex, or npm install -g @openai/codex",
        "claude" => "Install Claude Code: curl -fsSL https://claude.ai/install.sh | bash",
        "antigravity" => "Install the Antigravity CLI: https://antigravity.google/docs/cli",
        _ => "Install its command-line tool on the computer that runs Anvil.",
    }
}

fn web(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|url| url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")))
}

pub fn browse(url: &str) -> bool {
    web(url)
        && match crate::system::browser(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
            Ok(mut child) => {
                std::thread::spawn(move || child.wait());
                true
            }
            Err(_) => false,
        }
}

impl Accounts {
    pub fn account(&self) -> Option<&Account> {
        self.states.get(self.open.as_ref()?)
    }

    pub fn is_missing(&self, agent: &str) -> bool {
        self.versions.as_ref().is_some_and(|versions| matches!(versions.get(agent), Some(None)))
    }

    pub fn steps(&self, agent: &str) -> Vec<(Step, &'static str)> {
        let connected = self.states.get(agent).is_some_and(|account| account.status == "connected");
        let mut steps = match agent {
            _ if self.is_missing(agent) => Vec::new(),
            "codex" => vec![
                (Step::Connect("chatgpt"), "Sign in with ChatGPT in the browser"),
                (Step::Connect("deviceAuth"), "Sign in with ChatGPT and a one-time code"),
                (Step::Key, "Use an OpenAI API key"),
            ],
            "claude" => vec![(Step::Connect("native"), "Sign in with Claude"), (Step::Connect("console"), "Sign in with Anthropic Console (API billing)")],
            "antigravity" => vec![(Step::Connect("native"), "Connect the Antigravity account of this computer")],
            "openrouter" => vec![(Step::Key, "Use an OpenRouter API key")],
            _ => Vec::new(),
        };
        if connected {
            steps.push((Step::SignOut, if agent == "antigravity" { "Disconnect from this workspace" } else { "Sign out" }));
        }
        steps.push((Step::Refresh, "Check again"));
        steps
    }

    pub fn pending(&self) -> Option<&Account> {
        self.account().filter(|account| account.status == "pending")
    }

    pub fn link(&self) -> Option<String> {
        let account = self.pending()?;
        account.auth_url.clone().or_else(|| self.terminal.as_ref()?.lines().iter().find_map(|line| link(line).map(str::to_string)))
    }

    pub fn wants_code(&self) -> bool {
        self.pending().is_some_and(|account| account.auth_url.is_some() || (account.agent_id != "codex" && account.auth_action.as_deref() == Some("sign-in")))
    }

    pub fn input(&mut self) -> Option<&mut String> {
        if self.wants_code() { Some(&mut self.code) } else { self.key.as_mut() }
    }

    pub fn leave(&mut self) -> bool {
        self.note = None;
        self.key.take().is_some() || {
            self.code.clear();
            self.terminal = None;
            self.open.take().is_some()
        }
    }
}

impl App {
    fn account_input(&self, agent: &str) -> Value {
        json!({ "workspaceId": self.world.workspace.id, "agentId": agent })
    }

    pub fn show_accounts(&mut self) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        self.modal = Some(Modal::Accounts(Accounts::default()));
        self.refresh_accounts();
    }

    pub fn refresh_accounts(&mut self) {
        for agent in self.agents.iter().map(|agent| agent.id.clone()).collect::<Vec<_>>() {
            let input = self.account_input(&agent);
            self.account_call("accounts:status", input, agent);
        }
        self.client.call::<HashMap<String, Option<Text>>, _>("agents:versions", None, Wait::Read, |app, result| {
            app.dirty = true;
            if let (Some(Modal::Accounts(accounts)), Ok(versions)) = (&mut app.modal, result) {
                accounts.versions = Some(versions);
            }
        });
    }

    fn account_call(&mut self, channel: &'static str, input: Value, agent: String) {
        self.client.call::<Account, _>(channel, Some(input), Wait::Write, move |app, result| {
            app.dirty = true;
            let Some(Modal::Accounts(accounts)) = &mut app.modal else { return };
            let about = accounts.open.as_ref().is_none_or(|open| *open == agent);
            if channel != "accounts:status" {
                accounts.sending = false;
            }
            match result {
                Ok(account) if account.status == "busy" => accounts.note = Some((account.message.map_or(String::new(), |message| message.to_string()), true)),
                Ok(account) => app.account(account),
                Err(error) if about => accounts.note = Some((error, true)),
                Err(_) => {}
            }
        });
    }

    pub fn account(&mut self, account: Account) {
        self.dirty = true;
        if account.workspace_id != self.world.workspace.id {
            return;
        }
        let connected = account.status == "connected";
        if let Some(Modal::Accounts(accounts)) = &mut self.modal {
            let agent = account.agent_id.clone();
            let before = accounts.states.insert(agent.clone(), account).map(|account| account.status);
            if before.as_deref() == Some("pending") && accounts.open.as_ref() == Some(&agent) && accounts.pending().is_none() {
                accounts.terminal = None;
                accounts.code.clear();
                accounts.option = 0;
                accounts.note = connected.then(|| ("Signed in. Press Ctrl+N to start a task.".into(), false));
            }
            self.follow_account();
        }
        if connected && self.form.as_ref().is_some_and(|form| matches!(form.models, crate::app::Loaded::Failed(_))) {
            self.load_models();
        }
    }

    fn follow_account(&mut self) {
        let Some(Modal::Accounts(accounts)) = &mut self.modal else { return };
        let Some(account) = accounts.pending() else { return };
        let (terminal, url) = (account.terminal_session_id.clone(), account.auth_url.clone());
        if let Some(id) = terminal.filter(|id| accounts.terminal.as_ref().is_none_or(|feed| feed.id != *id)) {
            accounts.terminal = Some(Feed::new(id.clone()));
            self.client.call::<Terminal, _>("terminals:attach", Some(json!(id)), Wait::Read, move |app, result| {
                app.dirty = true;
                if let (Some(Modal::Accounts(accounts)), Ok(terminal)) = (&mut app.modal, result)
                    && let Some(feed) = accounts.terminal.as_mut().filter(|feed| feed.id == id)
                {
                    feed.attach(terminal);
                }
            });
        }
        if accounts.started == accounts.open
            && let Some(url) = url
            && accounts.opened.as_ref() != Some(&url)
        {
            accounts.opened = Some(url);
            self.open_account_link();
        }
    }

    pub fn terminal_output(&mut self, output: TerminalOutput) {
        if let Some(Modal::Accounts(accounts)) = &mut self.modal
            && let Some(feed) = accounts.terminal.as_mut().filter(|feed| feed.id == output.session_id)
        {
            feed.push(output);
            self.dirty = true;
        }
    }

    pub fn open_account_link(&mut self) {
        let Some(Modal::Accounts(accounts)) = &mut self.modal else { return };
        let Some(link) = accounts.link() else { return };
        accounts.note = Some(if browse(&link) { ("Opened the browser.".into(), false) } else { ("Could not open a browser. Open the address yourself.".into(), true) });
    }

    pub fn copy_account_link(&mut self) {
        let Some(Modal::Accounts(accounts)) = &mut self.modal else { return };
        if let Some(link) = accounts.link() {
            accounts.note = Some(("Copied the address.".into(), false));
            self.copied = Some(link);
        }
    }

    pub fn cancel_account(&mut self) {
        let Some(Modal::Accounts(accounts)) = &self.modal else { return };
        let Some((agent, session)) = accounts.pending().map(|account| (account.agent_id.clone(), account.session_id.clone())) else { return };
        let mut input = self.account_input(&agent);
        input["sessionId"] = json!(session);
        self.account_call("accounts:cancel", input, agent);
    }

    pub fn accounts_enter(&mut self) {
        let agents: Vec<String> = self.agents.iter().map(|agent| agent.id.clone()).collect();
        let Some(Modal::Accounts(accounts)) = &mut self.modal else { return };
        let Some(agent) = accounts.open.clone() else {
            accounts.open = agents.get(accounts.cursor).cloned();
            accounts.option = 0;
            accounts.note = None;
            return self.follow_account();
        };
        if accounts.sending && !accounts.wants_code() {
            return;
        }
        if accounts.pending().is_some() {
            return self.send_code(agent);
        }
        let step = match &accounts.key {
            Some(key) if key.is_empty() => return,
            Some(_) => Step::Connect("apiKey"),
            None => {
                let steps = accounts.steps(&agent);
                steps[accounts.option.min(steps.len() - 1)].0
            }
        };
        accounts.note = None;
        let secret = accounts.key.take();
        let mut input = self.account_input(&agent);
        let Some(Modal::Accounts(accounts)) = &mut self.modal else { return };
        match step {
            Step::Key => accounts.key = Some(String::new()),
            Step::Refresh => {
                accounts.states.clear();
                accounts.versions = None;
                self.refresh_accounts();
            }
            Step::SignOut => {
                accounts.sending = true;
                self.account_call("accounts:disconnect", input, agent);
            }
            Step::Connect(method) => {
                accounts.sending = true;
                accounts.started = Some(agent.clone());
                input["method"] = json!(method);
                if let Some(secret) = secret {
                    input["apiKey"] = json!(secret);
                }
                self.account_call("accounts:connect", input, agent);
            }
        }
    }

    fn send_code(&mut self, agent: String) {
        let input = self.account_input(&agent);
        let Some(Modal::Accounts(accounts)) = &mut self.modal else { return };
        let code = accounts.code.trim().to_string();
        let Some(account) = accounts.pending().filter(|_| !code.is_empty()) else { return };
        if account.auth_url.is_some() {
            let mut input = input;
            input["sessionId"] = json!(account.session_id);
            input["callbackUrl"] = json!(code);
            self.client.call::<Callback, _>("accounts:codex-callback", Some(input), Wait::Write, |app, result| {
                let error = result.map_or_else(Some, |callback| callback.error.map(|error| error.to_string()));
                app.code_sent(error);
            });
        } else if let Some(terminal) = &account.terminal_session_id {
            let input = json!({ "sessionId": terminal, "data": format!("{code}\r") });
            self.client.call::<Value, _>("terminals:write", Some(input), Wait::Write, |app, result| app.code_sent(result.err()));
        }
    }

    fn code_sent(&mut self, error: Option<String>) {
        self.dirty = true;
        let Some(Modal::Accounts(accounts)) = &mut self.modal else { return };
        if accounts.pending().is_none() {
            return;
        }
        accounts.note = Some(match error {
            Some(error) => (error, true),
            None => {
                accounts.code.clear();
                ("Sent. Waiting for the sign-in to finish…".into(), false)
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_sign_in_link() {
        assert_eq!(link("Visit: https://claude.ai/oauth?code=true&state=a_b."), Some("https://claude.ai/oauth?code=true&state=a_b"));
        assert_eq!(link("open \"https://a.example/x\" now"), Some("https://a.example/x"));
        assert_eq!(link("http://a.example"), None);
    }

    #[test]
    fn shortens_email_addresses() {
        assert_eq!(discreet("ChatGPT: someone@example.com (plus)"), "ChatGPT: s…@example.com (plus)");
        assert_eq!(discreet("API key"), "API key");
    }

    #[test]
    fn joins_terminal_output_in_order() {
        let output = |sequence, data: &str| TerminalOutput { session_id: "t".into(), data: data.into(), sequence };
        let mut feed = Feed::new("t".into());
        feed.push(output(2, "two\r\n"));
        feed.push(output(3, "\u{1b}[31mthree\u{1b}[0m"));
        feed.attach(Terminal { data: "one\r\ntwo\r\n".into(), sequence: 2 });
        feed.push(output(3, "three"));
        assert_eq!(feed.lines(), ["one", "two", "three"]);
    }

    #[test]
    fn opens_only_web_addresses() {
        for url in ["file:///etc/passwd", "javascript:alert(1)", "-a Calculator", "http://example.com/", "http://127.0.0.1.evil.com/"] {
            assert!(!web(url), "{url}");
        }
        assert!(web("https://example.com/a?b=c"));
        assert!(web("http://127.0.0.1:4780"));
    }
}
