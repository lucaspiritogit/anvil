use crate::app::{Action, App, Focus, Loaded, Modal, Tab, now};
use crate::cards::Cards;
use crate::history::Entry;
use crate::net::Wait;
use crate::picker::{Choice, Picker};
use crate::protocol::{Agent, CrewIssue, CrewSnapshot, CrewWorker, Task};
use crate::text::{clean, duration, first_line, plural, tokens};
use crate::theme::{Theme, fg};
use crate::view::span;
use crate::wrap::Spans;
use ratatui::style::{Color, Stylize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const PATTERNS: [(&str, &str); 6] = [
    ("single", "Single"),
    ("builder-verifier", "Builder + verifier"),
    ("lanes", "Split into lanes"),
    ("best-of-n", "Best of N"),
    ("council", "Council of models"),
    ("super-team", "Super team"),
];
const LOG: usize = 6;
const STEPS: usize = 6;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Row {
    Start(String),
    Pattern,
    Option(String, usize),
    Write(String),
    Agent(String),
    Finding(String),
    Send,
    Keep(String),
    Log,
}

pub struct Crew {
    pub state: Loaded<CrewSnapshot>,
    pub cards: Cards<Row>,
    pub answering: Option<String>,
    picked: HashMap<String, bool>,
    open: HashSet<String>,
    busy: bool,
}

impl Default for Crew {
    fn default() -> Self {
        Self { state: Loaded::Not, cards: Cards::default(), answering: None, picked: HashMap::new(), open: HashSet::new(), busy: false }
    }
}

fn pattern_label(pattern: &str) -> String {
    PATTERNS.iter().find(|(id, _)| *id == pattern).map_or(clean(pattern).into_owned(), |(_, label)| label.to_string())
}

fn headline(stage: &str) -> &str {
    match stage {
        "Preparing" => "Setting up the worktree",
        "Setup" => "Installing dependencies",
        "Starting" => "Starting the crew",
        "Triage" => "Sizing up the task",
        "Proposals" => "The council is writing proposals",
        "Vote" => "The council is voting",
        "Synthesis" => "Writing the plan for the builder",
        "Plan" => "Splitting the task into lanes",
        "Build" => "Building the change",
        "Fix" => "The builder is fixing what the verifier found",
        "Follow-up" => "Working on your follow-up",
        "Integrate" => "Merging the lanes",
        "Verify" => "Verifying the change",
        "Score" => "Scoring the candidates",
        "Review" => "Reviewers are reading the change",
        "Review fix" => "The builder is fixing the issues",
        "Routing" => "The orchestrator is reading your message",
        "Errand" => "Doing what your message asked",
        "Handoff" => "The orchestrator is reading your request",
        other => other,
    }
}

impl CrewSnapshot {
    fn latest(&self, kind: &str) -> Option<&Value> {
        self.results.iter().rfind(|result| result.kind == kind).map(|result| &result.payload)
    }

    fn running(&self) -> bool {
        self.crew.status == "running"
    }

    fn confirming(&self) -> bool {
        &*self.crew.stage == "Confirm"
    }

    fn open_issues(&self) -> impl Iterator<Item = &CrewIssue> {
        self.issues.iter().flatten().filter(|issue| issue.state == "open")
    }

    fn blocking(&self) -> usize {
        self.open_issues().filter(|issue| issue.severity != "low").count()
    }

    fn suggested(&self) -> String {
        self.latest("triage").and_then(|triage| triage["pattern"].as_str()).unwrap_or(&self.crew.pattern).to_string()
    }

    fn steps(&self) -> Vec<(&'static str, u8)> {
        let pattern = self.crew.pattern.as_str();
        let has = |role: &str| self.workers.iter().any(|worker| worker.role == role);
        let mut steps = Vec::new();
        if self.crew.workflow["auto"].as_bool() == Some(true) || self.latest("triage").is_some() {
            steps.push("Triage");
        }
        match pattern {
            "lanes" => steps.push("Plan"),
            "council" | "super-team" => steps.push("Council"),
            _ => {}
        }
        steps.push("Build");
        if matches!(pattern, "builder-verifier" | "super-team" | "best-of-n") || has("verifier") {
            steps.push(if pattern == "best-of-n" { "Score" } else { "Verify" });
        }
        if self.crew.workflow["roles"]["reviewer"].as_array().is_some_and(|seats| !seats.is_empty()) || has("reviewer") {
            steps.push("Review");
        }
        steps.push("Done");
        let complete = self.crew.status == "complete";
        let current = match &*self.crew.stage {
            _ if complete && self.blocking() == 0 => "Done",
            _ if complete => steps[steps.len() - 2],
            "Triage" | "Confirm" => "Triage",
            "Proposals" | "Vote" | "Synthesis" | "Plan" => steps.iter().find(|step| matches!(**step, "Plan" | "Council")).unwrap_or(&steps[0]),
            "Build" | "Fix" | "Follow-up" | "Integrate" => "Build",
            "Verify" | "Score" => steps.iter().find(|step| matches!(**step, "Verify" | "Score")).unwrap_or(&steps[0]),
            "Review" | "Review fix" => "Review",
            "Done" => "Done",
            _ => steps[0],
        };
        let place = steps.iter().position(|step| *step == current).unwrap_or(0);
        let state = match self.crew.status.as_str() {
            "complete" if self.blocking() == 0 => 0,
            "running" if !self.confirming() => 1,
            "running" | "waiting" | "complete" => 2,
            _ => 3,
        };
        steps
            .into_iter()
            .enumerate()
            .map(|(index, step)| {
                (
                    step,
                    if index < place {
                        0
                    } else if index == place {
                        state
                    } else {
                        4
                    },
                )
            })
            .collect()
    }
}

pub struct Facts<'a> {
    pub task: &'a Task,
    pub agents: &'a [Agent],
    pub events: &'a [Entry],
    pub theme: &'a Theme,
    pub spin: &'static str,
}

impl Crew {
    fn chosen(&self, issue: &CrewIssue) -> bool {
        self.picked.get(&issue.key).copied().unwrap_or(issue.severity != "low")
    }

    pub fn build(&mut self, facts: &Facts, width: usize) -> bool {
        let Facts { task, agents, events, theme, spin } = facts;
        let Loaded::Ready(crew) = &self.state else { return false };
        let mut cards = std::mem::take(&mut self.cards);
        cards.clear();
        cards.width = width;
        let questions: Vec<_> = crew.items.iter().filter(|item| item.kind == "question").collect();
        let blocking = crew.blocking();
        let suggested = crew.suggested();
        let settled = task.settled_at.is_some();
        let (label, tone, head) = match crew.crew.status.as_str() {
            _ if crew.confirming() => ("Needs you", theme.warn.text, format!("Start with {}?", pattern_label(&suggested).to_lowercase())),
            "running" if !questions.is_empty() => ("Needs you", theme.warn.text, headline(&crew.crew.stage).to_string()),
            "running" => ("Running", theme.run.text, headline(&crew.crew.stage).to_string()),
            "complete" | "waiting" if blocking > 0 => ("Needs you", theme.warn.text, format!("{} this change", plural(blocking, "finding blocks", "findings block"))),
            "complete" | "waiting" if !questions.is_empty() => {
                ("Needs you", theme.warn.text, format!("{} your answer", plural(questions.len(), "question needs", "questions need")))
            }
            "complete" | "waiting" => ("Ready", theme.ok.text, "Nothing blocks this change".into()),
            "cancelled" => ("Stopped", theme.danger.text, "You stopped this crew".into()),
            _ => ("Stopped", theme.danger.text, "The crew stopped before finishing".into()),
        };
        cards.gap();
        cards.say(vec![span(head, fg(theme.fg).bold()), span(format!("   {label}"), fg(tone))]);
        let total: f64 = crew.workers.iter().map(|worker| worker.total_tokens).sum();
        let cost: Option<f64> = crew.workers.iter().filter_map(|worker| worker.cost_usd).reduce(|sum, cost| sum + cost);
        let mut about = vec![pattern_label(&crew.crew.pattern), plural(crew.workers.len(), "agent", "agents")];
        if total > 0.0 {
            about.push(format!("{} tokens", tokens(total)));
        }
        about.extend(cost.map(|cost| format!("${cost:.2}")));
        cards.say(vec![span(about.join(" · "), fg(theme.dim))]);
        if matches!(crew.crew.status.as_str(), "failed" | "blocked")
            && let Some(error) = crew.workers.iter().rev().find_map(|worker| worker.error.as_deref())
        {
            cards.say(vec![span(format!("✗ {error}"), fg(theme.danger.text))]);
        }
        cards.gap();
        let mut steps = Spans::new();
        for (step, state) in crew.steps() {
            if !steps.is_empty() {
                steps.push(span(" ─ ", fg(theme.line_strong)));
            }
            let (glyph, tone) = match state {
                0 => ("✓", theme.ok.mark),
                1 => (*spin, theme.run.mark),
                2 => ("?", theme.warn.mark),
                3 => ("✗", theme.danger.mark),
                _ => ("○", theme.faint),
            };
            steps.push(span(format!("{glyph} "), fg(tone)));
            steps.push(span(step, fg(if state == 4 { theme.faint } else { theme.fg })));
        }
        cards.say(steps);
        if crew.confirming() {
            cards.gap();
            cards.say(vec![span("Why this one", fg(theme.accent).bold())]);
            let triage = crew.latest("triage");
            for reason in triage.and_then(|triage| triage["reasons"].as_array()).into_iter().flatten().filter_map(Value::as_str) {
                cards.say(vec![span(format!("· {}", clean(reason)), fg(theme.soft))]);
            }
            cards.add(Some(Row::Start(suggested.clone())), vec![span(format!("Start with {}", pattern_label(&suggested).to_lowercase()), fg(theme.fg))], Vec::new());
            cards.add(Some(Row::Pattern), vec![span("Choose another pattern…", fg(theme.fg))], Vec::new());
        }
        let worker = |id: Option<&String>| crew.workers.iter().find(|worker| Some(&worker.id) == id);
        for item in questions.iter().filter(|_| !crew.confirming()) {
            cards.gap();
            let from = worker(item.worker_id.as_ref()).map_or(String::new(), |worker| format!("   {} asks", worker.label));
            cards.say(vec![span("? ", fg(theme.warn.mark).bold()), span(item.title.to_string(), fg(theme.fg).bold()), span(from, fg(theme.faint))]);
            for line in item.body.iter().flat_map(|body| body.lines()) {
                cards.say(vec![span(line.to_string(), fg(theme.soft))]);
            }
            for (index, option) in item.options.iter().enumerate() {
                cards.add(Some(Row::Option(item.id.clone(), index)), vec![span(format!("{} ", index + 1), fg(theme.faint)), span(option.to_string(), fg(theme.fg))], Vec::new());
            }
            cards.add(Some(Row::Write(item.id.clone())), vec![span("Write an answer…", fg(theme.dim))], Vec::new());
        }
        cards.gap();
        cards.say(vec![span("Agents", fg(theme.accent).bold())]);
        if crew.workers.is_empty() {
            cards.say(vec![span("No agent has started yet.", fg(theme.dim))]);
        }
        let mut spinning = crew.running() && !crew.confirming();
        for worker in &crew.workers {
            spinning |= worker.status == "running";
            let (first, rest) = self.agent(worker, events, facts, agents);
            cards.add(Some(Row::Agent(worker.id.clone())), first, rest);
        }
        self.findings(&mut cards, crew, theme, settled);
        candidates(&mut cards, crew, theme);
        log(&mut cards, crew, theme, self.open.contains("log"));
        if !crew.running() && !settled {
            cards.gap();
            cards.add(Some(Row::Pattern), vec![span("Run it again with another pattern…", fg(theme.dim))], Vec::new());
        }
        cards.gap();
        cards.settle();
        self.cards = cards;
        spinning
    }

    fn agent(&self, worker: &CrewWorker, events: &[Entry], facts: &Facts, agents: &[Agent]) -> (Spans, Vec<Spans>) {
        let theme = facts.theme;
        let (glyph, tone, word) = match worker.status.as_str() {
            "running" => (facts.spin, theme.run.mark, "working"),
            "succeeded" => ("✓", theme.ok.mark, "done"),
            "failed" => ("✗", theme.danger.mark, "failed"),
            "blocked" => ("!", theme.warn.mark, "blocked"),
            "cancelled" => ("○", theme.faint, "stopped"),
            _ => ("◌", theme.dim, "queued"),
        };
        let provider = agents.iter().find(|agent| agent.id == worker.agent_id).map_or(clean(&worker.agent_id).into_owned(), |agent| agent.label.to_string());
        let mut about = vec![provider];
        about.extend(worker.model.as_ref().filter(|model| !model.is_empty()).map(|model| model.to_string()));
        about.push(word.into());
        if let Some(start) = worker.started_at {
            about.push(duration((worker.ended_at.unwrap_or_else(now) - start).max(0)));
        }
        if worker.total_tokens > 0.0 {
            about.push(tokens(worker.total_tokens));
        }
        about.extend(worker.cost_usd.map(|cost| format!("${cost:.2}")));
        let first = vec![span(format!("{glyph} "), fg(tone)), span(worker.label.to_string(), fg(theme.fg)), span(format!("   {}", about.join(" · ")), fg(theme.faint))];
        let open = self.open.contains(&worker.id);
        let mut rest = Vec::new();
        let mut steps = events.iter().filter(|entry| entry.event.worker_id.as_ref() == Some(&worker.id) && entry.kind.is_step());
        let name = |entry: &Entry| crate::transcript::step_name(entry, false, &facts.task.cwd);
        if open {
            rest.extend(worker.assignment.summary.as_ref().map(|summary| vec![span(summary.to_string(), fg(theme.soft))]));
            let mut shown: Vec<_> = steps.rev().take(STEPS).map(|entry| vec![span(name(entry), fg(theme.dim))]).collect();
            shown.reverse();
            rest.extend(shown);
        } else if worker.status == "running" {
            rest.extend(steps.next_back().map(|entry| vec![span(name(entry), fg(theme.dim))]));
        }
        if let Some(error) = &worker.error {
            rest.push(vec![span(if open { error.to_string() } else { first_line(error).to_string() }, fg(theme.danger.text))]);
        }
        if open && rest.is_empty() {
            rest.push(vec![span("Nothing to show for this agent yet.", fg(theme.dim))]);
        }
        (first, rest)
    }

    fn findings(&self, cards: &mut Cards<Row>, crew: &CrewSnapshot, theme: &Theme, settled: bool) {
        let Some(issues) = &crew.issues else {
            if crew.results.iter().any(|result| matches!(result.kind.as_str(), "finding" | "verdict")) {
                cards.gap();
                cards.say(vec![span("This Anvil server is too old to list the findings here. Open Anvil in the browser to see them.", fg(theme.dim))]);
            }
            return;
        };
        if issues.is_empty() {
            return;
        }
        cards.gap();
        let open = crew.open_issues().count();
        cards.say(vec![span("Findings", fg(theme.accent).bold()), span(format!("  {open} open of {}", issues.len()), fg(theme.faint))]);
        for issue in issues {
            let active = issue.state == "open";
            let mark = match issue.state.as_str() {
                "open" if self.chosen(issue) => "[x] ",
                "open" => "[ ] ",
                "sent" => "sent ",
                _ => "dismissed ",
            };
            let tone = match issue.severity.as_str() {
                _ if !active => theme.faint,
                "high" => theme.danger.text,
                "medium" => theme.warn.text,
                _ => theme.dim,
            };
            let mut place = issue.file.as_ref().map_or(String::new(), |file| file.to_string());
            if let Some(line) = issue.line.filter(|_| !place.is_empty()) {
                place += &format!(":{line}");
            }
            let sources: Vec<&str> = issue.sources.iter().map(|source| &**source).collect();
            let about = [place, sources.join(", ")].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ");
            cards.add(
                Some(Row::Finding(issue.key.clone())),
                vec![
                    span(mark, fg(if active { theme.fg } else { theme.faint })),
                    span(format!("{} ", clean(&issue.severity)), fg(tone)),
                    span(issue.body.to_string(), fg(if active { theme.soft } else { theme.faint })),
                ],
                if about.is_empty() { Vec::new() } else { vec![vec![span(about, fg(theme.faint))]] },
            );
        }
        let chosen = crew.open_issues().filter(|issue| self.chosen(issue)).count();
        if open > 0 && !crew.running() && !settled {
            let label = if chosen > 0 { format!("Send {} to the builder", plural(chosen, "finding", "findings")) } else { "Select the findings to fix".into() };
            cards.add(Some(Row::Send), vec![span(label, fg(if chosen > 0 { theme.fg } else { theme.dim })), span("   b", fg(theme.faint))], Vec::new());
        }
    }
}

fn candidates(cards: &mut Cards<Row>, crew: &CrewSnapshot, theme: &Theme) {
    let mut scores: Vec<(&CrewWorker, &Value)> = Vec::new();
    for result in crew.results.iter().filter(|result| result.kind == "score") {
        let Some(worker) = crew.workers.iter().find(|worker| Some(&worker.id) == result.worker_id.as_ref()) else { continue };
        scores.retain(|(other, _)| other.id != worker.id);
        scores.push((worker, &result.payload));
    }
    if !scores.is_empty() {
        cards.gap();
        cards.say(vec![span("Candidates", fg(theme.accent).bold())]);
    }
    for (worker, score) in scores {
        let yes = |key: &str| score[key].as_bool();
        let changed = yes("changed") == Some(true);
        let (word, tone) = match () {
            _ if yes("winner") == Some(true) => ("kept", theme.ok.text),
            _ if yes("checkPassed") == Some(false) || yes("evalPassed") == Some(false) => ("failed", theme.danger.text),
            _ if changed => ("passed", theme.soft),
            _ => ("no change", theme.dim),
        };
        let size = if changed {
            format!("   +{} −{} · {}", score["additions"], score["deletions"], plural(score["filesChanged"].as_u64().unwrap_or(0) as usize, "file", "files"))
        } else {
            String::new()
        };
        let keep = changed && yes("winner") != Some(true) && !crew.running();
        let mut first = vec![span(worker.label.to_string(), fg(theme.fg)), span(format!("   {word}"), fg(tone)), span(size, fg(theme.faint))];
        if keep {
            first.push(span("   Enter keep this one", fg(theme.faint)));
        }
        cards.add(keep.then(|| Row::Keep(worker.id.clone())), first, Vec::new());
    }
    let tally = crew.results.iter().rfind(|result| result.kind == "score" && result.worker_id.is_none()).and_then(|result| result.payload["tally"].as_array());
    if let Some(tally) = tally.filter(|tally| !tally.is_empty()) {
        cards.gap();
        cards.say(vec![span("Council vote", fg(theme.accent).bold())]);
        for (index, entry) in tally.iter().enumerate() {
            let label = entry["label"].as_str().unwrap_or("");
            let title =
                crew.results.iter().find(|result| result.kind == "proposal" && result.payload["label"].as_str() == Some(label)).and_then(|result| result.payload["title"].as_str());
            let mark = if index == 0 { "✓ " } else { "  " };
            cards.say(vec![
                span(mark, fg(theme.ok.mark)),
                span(clean(&format!("{label}  {}", title.unwrap_or(""))).into_owned(), fg(theme.soft)),
                span(format!("   {} points", entry["points"]), fg(theme.faint)),
            ]);
        }
    }
}

fn log(cards: &mut Cards<Row>, crew: &CrewSnapshot, theme: &Theme, all: bool) {
    let mut entries: Vec<(i64, &str, Color, String)> = Vec::new();
    for message in &crew.messages {
        entries.push((message.created_at, "›", theme.accent, message.text.to_string()));
        if let Some(reply) = message.route.as_ref().and_then(|route| route.reply.as_ref()) {
            entries.push((message.created_at + 1, "‹", theme.accent, reply.to_string()));
        }
    }
    for item in crew.items.iter().filter(|item| item.kind != "question") {
        let who = crew.workers.iter().find(|worker| Some(&worker.id) == item.worker_id.as_ref()).map_or(String::new(), |worker| format!("{}: ", worker.label));
        match item.kind.as_str() {
            "answer" => entries.push((item.created_at, "›", theme.accent, format!("{} — {}", item.title, item.reply.as_deref().unwrap_or("")))),
            "done" => entries.push((item.created_at, "✓", theme.ok.mark, format!("{who}{}", item.title))),
            _ => entries.push((item.created_at, "·", theme.dim, format!("{who}{}", item.title))),
        }
    }
    if entries.is_empty() {
        return;
    }
    entries.sort_by_key(|(at, ..)| *at);
    cards.gap();
    cards.say(vec![span("Log", fg(theme.accent).bold())]);
    let hidden = if all { 0 } else { entries.len().saturating_sub(LOG) };
    if entries.len() > LOG {
        let label = if all { "Show the latest only".into() } else { plural(hidden, "earlier entry", "earlier entries") };
        cards.add(Some(Row::Log), vec![span(label, fg(theme.dim))], Vec::new());
    }
    for (_, mark, tone, text) in &entries[hidden..] {
        let text = if all { text.clone() } else { first_line(text).to_string() };
        for (index, line) in text.lines().enumerate() {
            cards.say(vec![span(if index == 0 { format!("{mark} ") } else { "  ".into() }, fg(*tone)), span(line.to_string(), fg(theme.soft))]);
        }
    }
}

impl App {
    pub fn load_crew(&mut self) {
        let Some(task) = self.open_task().filter(|task| task.crew_pattern.is_some()) else { return };
        let id = task.id.clone();
        self.client.call::<CrewSnapshot, _>("crews:get", Some(json!(id)), Wait::Read, move |app, result| match result {
            Ok(snapshot) => app.crew_changed(snapshot),
            Err(error) => {
                app.dirty = true;
                if let Some(open) = app.open.as_mut().filter(|open| open.id == id && !matches!(open.crew.state, Loaded::Ready(_))) {
                    open.crew.state = Loaded::Failed(error);
                }
            }
        });
    }

    pub fn crew_changed(&mut self, snapshot: CrewSnapshot) {
        let Some(open) = self.open.as_mut().filter(|open| open.id == snapshot.crew.task_id) else { return };
        if matches!(&open.crew.state, Loaded::Ready(current) if current.crew.updated_at > snapshot.crew.updated_at) {
            return;
        }
        if open.crew.answering.as_ref().is_some_and(|id| !snapshot.items.iter().any(|item| item.id == *id && item.kind == "question")) {
            open.crew.answering = None;
        }
        open.crew.state = Loaded::Ready(snapshot);
        self.dirty = true;
    }

    fn crew_call(&mut self, channel: &'static str, input: Value, done: &'static str) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        let Some(open) = self.open.as_mut().filter(|open| !open.crew.busy) else { return };
        open.crew.busy = true;
        let id = open.id.clone();
        self.client.call::<Value, _>(channel, Some(input), Wait::Write, move |app, result| {
            if let Some(open) = app.open.as_mut().filter(|open| open.id == id) {
                open.crew.busy = false;
                if result.is_ok() && channel == "crews:fix" {
                    open.crew.picked.clear();
                }
            }
            match result {
                Ok(_) if done.is_empty() => {}
                Ok(_) => app.say(done),
                Err(error) => app.fail(error),
            }
        });
    }

    pub fn crew_enter(&mut self) {
        let Some(open) = &mut self.open else { return };
        let Some(row) = open.crew.cards.cursor.clone() else { return };
        let id = open.id.clone();
        let mut toggle = |key: String| {
            if !open.crew.open.remove(&key) {
                open.crew.open.insert(key);
            }
        };
        match row {
            Row::Agent(worker) => toggle(worker),
            Row::Log => toggle("log".into()),
            Row::Finding(key) => {
                if let Loaded::Ready(crew) = &open.crew.state
                    && let Some(issue) = crew.open_issues().find(|issue| issue.key == key)
                {
                    let chosen = open.crew.chosen(issue);
                    open.crew.picked.insert(key, !chosen);
                }
            }
            Row::Write(item) => {
                open.crew.answering = Some(item);
                self.focus = Focus::Composer;
            }
            Row::Option(item, option) => self.crew_call("crews:answer", json!({ "taskId": id, "answers": [{ "itemId": item, "option": option }] }), "Answered."),
            Row::Keep(worker) => self.crew_call("crews:pick", json!({ "taskId": id, "workerId": worker }), "This candidate is now the change."),
            Row::Start(pattern) => self.crew_call("crews:choose", json!({ "taskId": id, "pattern": pattern }), "Starting the crew."),
            Row::Pattern => self.pick_pattern(),
            Row::Send => self.send_findings(),
        }
    }

    pub fn pick_pattern(&mut self) {
        let Some(Loaded::Ready(crew)) = self.open.as_ref().map(|open| &open.crew.state) else { return };
        if crew.running() && !crew.confirming() {
            return self.fail("Stop the crew before choosing another pattern.");
        }
        let current = crew.crew.pattern.clone();
        let choices = PATTERNS.iter().map(|(id, label)| Choice::new(label, if *id == current { "current" } else { "" }, Action::Pattern(id.to_string())));
        self.modal = Some(Modal::Pick(Picker::new("Crew pattern", choices.collect())));
    }

    pub fn choose_pattern(&mut self, pattern: String) {
        let Some(id) = self.open.as_ref().map(|open| open.id.clone()) else { return };
        self.crew_call("crews:choose", json!({ "taskId": id, "pattern": pattern }), "Starting the crew.");
    }

    pub fn send_findings(&mut self) {
        let Some(open) = &self.open else { return };
        let Loaded::Ready(crew) = &open.crew.state else { return };
        if crew.running() {
            return self.fail("Wait for the crew to stop before sending findings to the builder.");
        }
        let keys: Vec<&String> = crew.open_issues().filter(|issue| open.crew.chosen(issue)).map(|issue| &issue.key).collect();
        if keys.is_empty() {
            return self.say("Select a finding with Enter first.");
        }
        let input = json!({ "taskId": open.id, "keys": keys });
        self.crew_call("crews:fix", input, "Sent to the builder.");
    }

    pub fn dismiss_finding(&mut self) {
        let Some(open) = &self.open else { return };
        let (Loaded::Ready(crew), Some(Row::Finding(key))) = (&open.crew.state, &open.crew.cards.cursor) else {
            return self.say("Choose a finding first.");
        };
        let state = match crew.issues.iter().flatten().find(|issue| issue.key == *key).map(|issue| issue.state.as_str()) {
            Some("open") => "dismissed",
            Some("dismissed") => "open",
            _ => return self.say("The builder already has this finding."),
        };
        let input = json!({ "taskId": open.id, "keys": [key], "state": state });
        self.crew_call("crews:resolve", input, "");
    }

    pub fn send_answer(&mut self, message: &str) -> bool {
        let Some(open) = &mut self.open else { return false };
        let Some(item) = open.crew.answering.take() else { return false };
        open.draft.set_text("");
        let (id, text) = (open.id.clone(), message.to_string());
        self.client.call::<Value, _>(
            "crews:answer",
            Some(json!({ "taskId": id, "answers": [{ "itemId": item, "reply": message }] })),
            Wait::Write,
            move |app, result| match result {
                Ok(_) => app.say("Answered."),
                Err(error) => {
                    if let Some(open) = app.open.as_mut().filter(|open| open.id == id && open.draft.is_empty()) {
                        open.draft.insert_str(&text);
                        open.crew.answering = Some(item);
                    }
                    app.fail(error);
                }
            },
        );
        true
    }

    pub fn has_crew(&self) -> bool {
        self.open_task().is_some_and(|task| task.crew_pattern.is_some())
    }

    pub fn next_tab(&self) -> Tab {
        match self.open.as_ref().map(|open| open.tab) {
            Some(Tab::Output) if self.has_crew() => Tab::Crew,
            Some(Tab::Output | Tab::Crew) => Tab::Changes,
            Some(Tab::Changes) => Tab::Context,
            _ => Tab::Output,
        }
    }
}
