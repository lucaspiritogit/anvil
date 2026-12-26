use crate::app::{Action, App, Focus, Loaded, Modal};
use crate::cards::Cards;
use crate::editor::Edit;
use crate::net::Wait;
use crate::picker::{Choice, Picker};
use crate::protocol::{Agent, Factory, FactoryLibrary, FactoryModel, Models};
use crate::text::{clean, first_line, plural};
use crate::theme::{Theme, fg};
use crate::view::span;
use crate::wrap::{Spans, wrap};
use ratatui::style::Stylize;
use serde_json::{Value, json};

const PROFILES: [(&str, &str); 4] = [("custom", "Worker defaults"), ("economy", "Economy"), ("balanced", "Balanced"), ("quality", "Maximum quality")];
const TIERS: [(&str, &str); 3] = [("economy", "Economy"), ("standard", "Standard"), ("strong", "Strong")];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Row {
    Save,
    Reopen,
    Forget,
    Description,
    Profile,
    Tier(&'static str),
    Escalate,
    Stage(String),
    File(String),
    AddFile,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Stage(String),
    Worker(String),
    Tier(&'static str),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Choose {
    Profile(&'static str),
    Pick(Target),
    Agent(Target, String),
    Model(Target, Option<(String, String)>),
    PickTier(String),
    Tier(String, Option<&'static str>),
    Edit(String),
    Delete,
    Discard,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Question {
    New,
    Duplicate,
    Describe,
    Generate,
    File,
}

pub struct Ask {
    pub title: &'static str,
    pub placeholder: &'static str,
    pub note: &'static str,
    pub text: String,
    pub question: Question,
}

#[derive(Default)]
pub struct Factories {
    pub shown: bool,
    pub library: Loaded<FactoryLibrary>,
    pub list: Cards<String>,
    pub open: Option<Factory>,
    pub cards: Cards<Row>,
    pub draft: bool,
    pub busy: Option<&'static str>,
    pub generating: bool,
    waiting: Option<Factory>,
    retry: Option<(Edit, String)>,
}

impl Factory {
    pub fn title(&self) -> String {
        self.name.as_ref().map_or(clean(&self.id).into_owned(), |name| name.to_string())
    }

    fn tier(&self, stage: &str) -> &str {
        let chosen = self.stages().and_then(|stages| stages.get(stage)?.get("x-anvil-tier")?.as_str());
        chosen.unwrap_or(match stage.to_lowercase().as_str() {
            "start" | "triage" | "research" => "economy",
            "plan" | "verify" | "review" => "strong",
            _ => "standard",
        })
    }

    fn model(&self, stage: &str) -> Option<(FactoryModel, &'static str)> {
        let node = self.stages()?.get(stage)?;
        let read = |value: Option<&Value>| value.and_then(|value| serde_json::from_value::<FactoryModel>(value.clone()).ok());
        if let Some(model) = read(node.get("x-anvil-model")) {
            return Some((model, "this step"));
        }
        let strategy = self.strategy();
        let tier = match strategy.and_then(|strategy| strategy["profile"].as_str()) {
            Some("economy") => Some("economy"),
            Some("quality") => Some("strong"),
            Some("balanced") => Some(self.tier(stage)),
            _ => None,
        };
        if let Some(model) = tier.and_then(|tier| read(strategy?.get(tier))) {
            return Some((model, "strategy"));
        }
        let worker = node["worker"].as_str().unwrap_or("");
        self.worker_models.get(worker).map(|model| (model.clone(), "worker")).or(self.default_model.clone().map(|model| (model, "default")))
    }
}

fn model_name(model: &FactoryModel, agents: &[Agent]) -> String {
    let agent = agents.iter().find(|agent| agent.id == model.agent_id).map_or(clean(&model.agent_id).into_owned(), |agent| agent.label.to_string());
    if model.model.is_empty() { agent } else { format!("{agent} · {}", clean(&model.model)) }
}

fn title(id: &str) -> String {
    let text = clean(id).replace(['-', '_'], " ");
    let mut chars = text.chars();
    chars.next().map_or(String::new(), |first| first.to_uppercase().chain(chars).collect())
}

fn stage_name(id: &str, stage: Option<&Value>) -> String {
    stage.and_then(|stage| stage["displayName"].as_str()).map_or(title(id), |name| clean(name).into_owned())
}

fn routes(to: &Value) -> Vec<(String, String)> {
    let text = |value: &Value| value.as_str().map_or(String::new(), |text| clean(text).into_owned());
    match to {
        Value::Array(routes) => routes
            .iter()
            .map(|route| {
                let label = route["x-anvil-label"].as_str().map(|label| clean(label).into_owned());
                (text(&route["stage"]), label.unwrap_or(text(&route["when"])))
            })
            .collect(),
        to => vec![(text(to), String::new())],
    }
}

impl Factories {
    pub fn rebuild(&mut self, theme: &Theme, agents: &[Agent], width: usize, modern: bool) {
        self.list_rows(theme, width);
        let Some(factory) = &self.open else { return };
        let mut cards = std::mem::take(&mut self.cards);
        cards.clear();
        cards.width = width;
        cards.gap();
        if self.draft {
            cards.say(vec![span("Not saved yet. ", fg(theme.warn.text)), span("Check the steps and models, then save it.", fg(theme.dim))]);
            cards.add(Some(Row::Save), vec![span("Save this factory", fg(theme.fg).bold())], Vec::new());
            cards.gap();
        }
        if let Some((edit, error)) = &self.retry {
            for line in error.lines() {
                cards.say(vec![span(format!("✗ {}", clean(line)), fg(theme.danger.text))]);
            }
            cards.say(vec![span(format!("Your changes to {} are not saved.", clean(&edit.path)), fg(theme.soft))]);
            cards.add(Some(Row::Reopen), vec![span("Open my text in the editor again", fg(theme.fg))], Vec::new());
            cards.add(Some(Row::Forget), vec![span("Discard my text", fg(theme.fg))], Vec::new());
            cards.gap();
        }
        for error in &factory.errors {
            cards.say(vec![span(format!("✗ {error}"), fg(theme.danger.text))]);
        }
        let description = factory.description.as_ref().map(|text| text.trim()).filter(|text| !text.is_empty());
        let text = vec![span(description.unwrap_or("Say when to use this factory…").to_string(), fg(if description.is_some() { theme.soft } else { theme.faint }))];
        let usable = factory.errors.is_empty() && modern;
        cards.add(usable.then_some(Row::Description), text, Vec::new());
        if let Some(stages) = factory.stages() {
            cards.gap();
            cards.say(vec![span("Models", fg(theme.accent).bold())]);
            let strategy = factory.strategy();
            let profile = strategy.and_then(|strategy| strategy["profile"].as_str()).unwrap_or("custom");
            let label = PROFILES.iter().find(|(id, _)| *id == profile).map_or(profile, |(_, label)| label);
            cards.add(usable.then_some(Row::Profile), vec![span(format!("{:<11}", "Strategy"), fg(theme.dim)), span(clean(label).into_owned(), fg(theme.fg))], Vec::new());
            for (tier, label) in TIERS.into_iter().filter(|(tier, _)| match profile {
                "custom" => false,
                "economy" => *tier == "economy",
                "quality" => *tier == "strong",
                _ => true,
            }) {
                let model = strategy.and_then(|strategy| serde_json::from_value::<FactoryModel>(strategy.get(tier)?.clone()).ok());
                let name = model.map_or(span("uses the worker's model", fg(theme.faint)), |model| span(model_name(&model, agents), fg(theme.fg)));
                cards.add(usable.then_some(Row::Tier(tier)), vec![span(format!("{label:<11}"), fg(theme.dim)), name], Vec::new());
            }
            if profile != "custom" && strategy.is_some_and(|strategy| strategy.get("strong").is_some()) {
                let on = strategy.is_some_and(|strategy| strategy["escalate"] == json!(true));
                cards.add(
                    usable.then_some(Row::Escalate),
                    vec![span(if on { "[x] " } else { "[ ] " }, fg(theme.fg)), span("Recheck once with the strong model when a check fails", fg(theme.soft))],
                    Vec::new(),
                );
            }
            cards.gap();
            cards.say(vec![span("Steps", fg(theme.accent).bold())]);
            let target = |id: &str| if id == "end" { "End".into() } else { stage_name(id, stages.get(id)) };
            let start = factory.blueprint.as_ref().map_or(Vec::new(), |blueprint| routes(&blueprint["start"]["to"]));
            let arrow = |(to, when): &(String, String)| {
                let mut spans = vec![span("→ ", fg(theme.faint)), span(target(to), fg(theme.soft))];
                if !when.is_empty() {
                    spans.push(span(format!("  {}", first_line(when)), fg(theme.faint)));
                }
                spans
            };
            let line = |spans: Spans| [vec![span("│   ", fg(theme.rail))], spans].concat();
            let first = [vec![span("╭ ", fg(theme.rail)), span("Start  ", fg(theme.dim))], start.first().map_or(Spans::new(), &arrow)].concat();
            cards.flow(None, first, start.iter().skip(1).map(|route| line(arrow(route))).chain([vec![span("│", fg(theme.rail))]]).collect());
            for (id, stage) in stages {
                let worker = title(stage["worker"].as_str().unwrap_or(""));
                let model = factory.model(id).map_or("Model chosen at the start".into(), |(model, from)| format!("{}  ({from})", model_name(&model, agents)));
                let first = vec![
                    span("├ ", fg(theme.rail)),
                    span(stage_name(id, Some(stage)), fg(theme.fg).bold()),
                    span(format!("  {worker}"), fg(theme.soft)),
                    span(format!("  {model}"), fg(theme.faint)),
                ];
                let mut rest = Vec::new();
                for gate in stage["gates"].as_object().into_iter().flat_map(|gates| gates.values()) {
                    let kind = if gate["x-anvil-kind"].as_str() == Some("question") { "asks you" } else { "waits for your approval" };
                    rest.push(vec![
                        span("? ", fg(theme.warn.mark)),
                        span(kind, fg(theme.warn.text)),
                        span(format!("  {}", first_line(&clean(gate["prompt"].as_str().unwrap_or("")))), fg(theme.faint)),
                    ]);
                }
                rest.extend(routes(&stage["to"]).iter().map(&arrow));
                let mut lines: Vec<Spans> = rest.into_iter().flat_map(|spans| wrap(spans, width.saturating_sub(8), &["  ".into()])).map(&line).collect();
                lines.push(vec![span("│", fg(theme.rail))]);
                cards.flow(Some(Row::Stage(id.clone())), first, lines);
            }
            cards.say(vec![span("╰ ", fg(theme.rail)), span("End", fg(theme.dim))]);
        }
        cards.gap();
        cards.say(vec![span("Files", fg(theme.accent).bold()), span("  Enter opens your editor", fg(theme.faint))]);
        let mut paths: Vec<&String> = factory.files.keys().collect();
        paths.sort_by_key(|path| (path.contains('/'), *path));
        for path in paths {
            cards.add(Some(Row::File(path.clone())), vec![span(clean(path).into_owned(), fg(theme.soft))], Vec::new());
        }
        cards.add(Some(Row::AddFile), vec![span("Add a file…", fg(theme.dim))], Vec::new());
        cards.gap();
        cards.settle();
        self.cards = cards;
    }

    fn list_rows(&mut self, theme: &Theme, width: usize) {
        self.list.clear();
        self.list.width = width;
        self.list.gap();
        if self.generating {
            self.list.say(vec![span("An agent is writing the new factory…", fg(theme.run.text))]);
            self.list.gap();
        }
        if let Some(factory) = &self.waiting {
            self.list.add(Some(String::new()), vec![span("Review the new factory  ", fg(theme.fg).bold()), span(factory.title(), fg(theme.accent))], vec![Spans::new()]);
        }
        match &self.library {
            Loaded::Ready(library) if library.items.is_empty() => {
                self.list.say(vec![span("No factories yet. Press n to make one, or g to have an agent write it.", fg(theme.dim))])
            }
            Loaded::Ready(library) => {
                for item in &library.items {
                    let active = library.active.as_ref() == Some(&item.id);
                    let mut first = vec![
                        span(if active { "● " } else { "○ " }, fg(if active { theme.accent } else { theme.faint })),
                        span(item.name.to_string(), fg(theme.fg).bold()),
                        span(format!("   {}", plural(item.stages, "step", "steps")), fg(theme.faint)),
                    ];
                    if active {
                        first.push(span(" · active", fg(theme.accent)));
                    }
                    let about = match (&item.error, &item.description) {
                        (Some(error), _) => Some(span(format!("✗ {}", first_line(error)), fg(theme.danger.text))),
                        (_, Some(text)) => Some(span(first_line(text.trim()).to_string(), fg(theme.dim))),
                        _ => None,
                    };
                    self.list.add(Some(item.id.clone()), first, about.map(|about| vec![about]).into_iter().chain([Spans::new()]).collect());
                }
            }
            Loaded::Failed(error) => self.list.say(vec![span(format!("Could not load the factories: {error}"), fg(theme.danger.text))]),
            _ => self.list.say(vec![span("Loading the factories…", fg(theme.dim))]),
        }
        self.list.settle();
    }
}

impl App {
    pub fn modern(&self) -> bool {
        self.workflows.is_some()
    }

    pub fn show_factories(&mut self) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        self.close_task();
        self.factories.shown = true;
        self.focus = Focus::Output;
        self.load_factories();
    }

    pub fn leave_factories(&mut self) {
        if self.factories.open.is_none() {
            self.factories.shown = false;
            self.focus = Focus::Composer;
        } else if self.factories.draft {
            let choices = vec![Choice::new("Keep it open", "", Action::Factories), Choice::new("Discard it", "", Action::Factory(Choose::Discard))];
            self.modal = Some(Modal::Pick(Picker::new("This factory is not saved", choices)));
        } else {
            self.close_factory();
        }
    }

    fn close_factory(&mut self) {
        self.factories.open = None;
        self.factories.draft = false;
        self.factories.retry = None;
        self.factories.cards = Cards::default();
    }

    pub fn load_factories(&mut self) {
        let workspace = self.world.workspace.id.clone();
        self.client.call::<FactoryLibrary, _>("factories:list", Some(json!(workspace)), Wait::Read, move |app, result| {
            if app.world.workspace.id != workspace {
                return;
            }
            app.dirty = true;
            app.factories.library = match result {
                Ok(library) => Loaded::Ready(library),
                Err(error) => Loaded::Failed(error),
            };
        });
    }

    pub fn factory_changed(&mut self, id: &str) {
        self.load_workflows();
        if !self.factories.shown {
            return;
        }
        self.load_factories();
        if self.factories.busy.is_none() && !self.factories.draft && self.factories.open.as_ref().is_some_and(|factory| factory.id == id) {
            self.open_factory(id.to_string());
        }
    }

    pub fn open_factory(&mut self, id: String) {
        let again = self.factories.open.as_ref().is_some_and(|factory| factory.id == id);
        self.client.call::<Factory, _>("factories:get", Some(json!({ "id": id })), Wait::Read, move |app, result| {
            app.dirty = true;
            if app.factories.draft || again && app.factories.open.as_ref().is_none_or(|factory| factory.id != id) {
                return;
            }
            match result {
                Ok(factory) => app.set_factory(factory, false),
                Err(_) if again => {
                    app.close_factory();
                    app.say("This factory is gone.");
                }
                Err(error) => app.fail(error),
            }
        });
    }

    fn set_factory(&mut self, factory: Factory, draft: bool) {
        if self.factories.open.as_ref().is_none_or(|open| open.id != factory.id) {
            self.factories.cards = Cards::default();
            self.factories.retry = None;
        }
        self.factories.open = Some(factory);
        self.factories.draft = draft;
        self.dirty = true;
    }

    fn factory_call(
        &mut self,
        busy: &'static str,
        work: impl FnOnce(&crate::net::Client) -> Result<Factory, String> + Send + 'static,
        done: impl FnOnce(&mut App, Result<Factory, String>) + Send + 'static,
    ) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        if self.factories.busy.is_some() {
            return self.say("Wait until the current change is saved.");
        }
        self.factories.busy = Some(busy);
        self.client.run(work, move |app, result| {
            app.factories.busy = None;
            app.dirty = true;
            done(app, result);
            if app.factories.shown {
                app.load_factories();
            }
        });
    }

    fn opened(&mut self, result: Result<Factory, String>, draft: bool, done: &'static str) {
        match result {
            Ok(factory) => {
                self.set_factory(factory, draft);
                if !done.is_empty() {
                    self.say(done);
                }
            }
            Err(error) => self.fail(error),
        }
    }

    fn amend(&mut self, change: Value) {
        let Some(factory) = self.factories.open.clone() else { return };
        let draft = self.factories.draft;
        self.factory_call(
            "Saving…",
            move |client| {
                let next: Factory = client.request("factories:edit", Some(json!({ "files": factory.files, "changes": [change] })), Wait::Write)?;
                if draft {
                    return Ok(next);
                }
                let edits: serde_json::Map<String, Value> =
                    next.files.into_iter().filter(|(path, text)| factory.files.get(path) != Some(text)).map(|(path, text)| (path, text.into())).collect();
                client.request("factories:save", Some(json!({ "id": factory.id, "revision": factory.revision, "edits": edits })), Wait::Write)
            },
            move |app, result| app.opened(result, draft, if draft { "" } else { "Saved." }),
        );
    }

    pub fn edit_file(&mut self, path: String) {
        let Some(factory) = &self.factories.open else { return };
        if self.factories.busy.is_some() {
            return self.say("Wait until the current change is saved.");
        }
        let text = factory.files.get(&path).cloned().unwrap_or_default();
        self.edit = Some(Edit { path, revision: factory.revision.clone(), text });
    }

    pub fn edited(&mut self, edit: Edit, result: Result<String, String>) {
        self.dirty = true;
        let text = match result {
            Ok(text) => text,
            Err(error) => return self.fail(error),
        };
        let Some(factory) = self.factories.open.clone() else { return };
        if factory.files.get(&edit.path).map_or(text.is_empty(), |saved| *saved == text) {
            self.factories.retry = None;
            return self.say("Nothing changed.");
        }
        let draft = self.factories.draft;
        let edit = Edit { text, ..edit };
        self.factories.retry = Some((edit.clone(), "Not sent to Anvil yet.".into()));
        self.factory_call(
            "Saving…",
            move |client| {
                if draft {
                    let mut files = factory.files;
                    files.insert(edit.path, edit.text);
                    let checked: Factory = client.request("factories:inspect", Some(json!({ "files": files })), Wait::Read)?;
                    return Ok(Factory { files, ..checked });
                }
                client.request("factories:save", Some(json!({ "id": factory.id, "revision": edit.revision, "edits": { edit.path: edit.text } })), Wait::Write)
            },
            move |app, result| match result {
                Ok(factory) => {
                    app.factories.retry = None;
                    app.set_factory(factory, draft);
                    app.say(if draft { "Checked. Save the factory to keep it." } else { "Saved." });
                }
                Err(error) => {
                    if let Some((_, reason)) = &mut app.factories.retry {
                        *reason = error;
                    }
                    app.factories.cards.cursor = Some(Row::Reopen);
                    app.fail("Not saved. Your text is still here.");
                }
            },
        );
    }

    pub fn factory_enter(&mut self) {
        if self.factories.open.is_none() {
            match self.factories.list.cursor.clone() {
                Some(id) if id.is_empty() => {
                    if let Some(factory) = self.factories.waiting.take() {
                        self.set_factory(factory, true);
                    }
                }
                Some(id) => self.open_factory(id),
                None => {}
            }
            return;
        }
        let Some(row) = self.factories.cards.cursor.clone() else { return };
        match row {
            Row::Save => {
                let Some(files) = self.factories.open.as_ref().map(|factory| factory.files.clone()) else { return };
                self.factory_call(
                    "Saving…",
                    move |client| client.request("factories:install", Some(json!({ "files": files })), Wait::Write),
                    |app, result| app.opened(result, false, "Saved."),
                );
            }
            Row::Reopen => {
                if let (Some((edit, _)), Some(factory)) = (&self.factories.retry, &self.factories.open) {
                    self.edit = Some(Edit { revision: factory.revision.clone(), ..edit.clone() });
                }
            }
            Row::Forget => self.factories.retry = None,
            Row::Description => self.ask(Question::Describe),
            Row::Profile => {
                let choices = PROFILES.iter().map(|(id, label)| Choice::new(label, "", Action::Factory(Choose::Profile(id))));
                self.modal = Some(Modal::Pick(Picker::new("Model strategy", choices.collect())));
            }
            Row::Tier(tier) => self.pick_agent(Target::Tier(tier)),
            Row::Escalate => {
                if let Some(mut strategy) = self.factories.open.as_ref().and_then(Factory::strategy).cloned() {
                    strategy["escalate"] = json!(strategy["escalate"] != json!(true));
                    self.amend(json!({ "kind": "strategy", "strategy": strategy }));
                }
            }
            Row::Stage(id) => self.stage_menu(id),
            Row::File(path) => self.edit_file(path),
            Row::AddFile => self.ask(Question::File),
        }
    }

    fn stage_menu(&mut self, id: String) {
        let Some(factory) = &self.factories.open else { return };
        let Some(stage) = factory.stages().and_then(|stages| stages.get(&id)) else { return };
        let worker = stage["worker"].as_str().unwrap_or("").to_string();
        let mut choices = Vec::new();
        let mut add = |label: &str, choose| choices.push(Choice::new(label, "", Action::Factory(choose)));
        if self.modern() {
            add("Change the model of this step", Choose::Pick(Target::Stage(id.clone())));
            if factory.strategy().is_some_and(|strategy| strategy["profile"] == "balanced") {
                add("Change the model tier of this step", Choose::PickTier(id.clone()));
            }
            add(&format!("Change the model of {}", title(&worker)), Choose::Pick(Target::Worker(worker.clone())));
        }
        let prompt = stage["prompt"]["file"].as_str().filter(|path| factory.files.contains_key(*path)).unwrap_or("factory.yaml");
        add("Edit the prompt", Choose::Edit(prompt.into()));
        let instructions = format!("workers/{worker}/worker.md");
        if factory.files.contains_key(&instructions) {
            add(&format!("Edit the instructions of {}", title(&worker)), Choose::Edit(instructions));
        }
        add("Edit the steps", Choose::Edit("factory.yaml".into()));
        self.modal = Some(Modal::Pick(Picker::new("Step", choices)));
    }

    fn pick_agent(&mut self, target: Target) {
        let agents = self.agents.iter().filter(|agent| agent.execution_protocol.as_deref() != Some("antigravity-cli"));
        let mut choices: Vec<Choice> = agents.map(|agent| Choice::new(&agent.label, "", Action::Factory(Choose::Agent(target.clone(), agent.id.clone())))).collect();
        choices.push(Choice::new("Use the inherited model", "", Action::Factory(Choose::Model(target, None))));
        self.modal = Some(Modal::Pick(Picker::new("Provider", choices)));
    }

    fn pick_model(&mut self, target: Target, agent: String) {
        self.say("Loading the models…");
        let input = json!({ "agentId": agent, "workspaceId": self.world.workspace.id });
        self.client.call::<Models, _>("agents:models", Some(input), Wait::Read, move |app, result| {
            app.dirty = true;
            app.toast = None;
            if !app.factories.shown || app.factories.open.is_none() || app.modal.is_some() {
                return;
            }
            match result {
                Ok(models) if models.models.is_empty() => app.fail(models.error.map_or("This provider has no models.".into(), |error| error.to_string())),
                Ok(models) => {
                    let choices = models.models.iter().map(|id| {
                        let name = models.display_by_model.get(id).map_or(clean(id).into_owned(), |display| display.name.to_string());
                        Choice::new(&name, "", Action::Factory(Choose::Model(target.clone(), Some((agent.clone(), id.clone())))))
                    });
                    app.modal = Some(Modal::Pick(Picker::new("Model", choices.collect())));
                }
                Err(error) => app.fail(error),
            }
        });
    }

    pub fn factory_choose(&mut self, choose: Choose) {
        match choose {
            Choose::Profile(profile) => {
                let mut strategy = self.factories.open.as_ref().and_then(Factory::strategy).cloned().unwrap_or(json!({}));
                strategy["profile"] = json!(profile);
                self.amend(json!({ "kind": "strategy", "strategy": strategy }));
            }
            Choose::Pick(target) => self.pick_agent(target),
            Choose::Agent(target, agent) => self.pick_model(target, agent),
            Choose::Model(target, model) => {
                let model = model.map(|(agent, model)| json!({ "agentId": agent, "model": model }));
                let mut change = match target {
                    Target::Stage(stage) => json!({ "kind": "stage-model", "stage": stage }),
                    Target::Worker(worker) => json!({ "kind": "worker-model", "worker": worker }),
                    Target::Tier(tier) => {
                        let mut strategy = self.factories.open.as_ref().and_then(Factory::strategy).cloned().unwrap_or(json!({ "profile": "balanced" }));
                        if let Some(strategy) = strategy.as_object_mut() {
                            match model {
                                Some(model) => {
                                    strategy.insert(tier.into(), model);
                                }
                                None => {
                                    strategy.remove(tier);
                                    if tier == "strong" {
                                        strategy.remove("escalate");
                                    }
                                }
                            }
                        }
                        return self.amend(json!({ "kind": "strategy", "strategy": strategy }));
                    }
                };
                if let Some(model) = model {
                    change["model"] = model;
                }
                self.amend(change);
            }
            Choose::PickTier(stage) => {
                let mut choices: Vec<Choice> = TIERS.iter().map(|(id, label)| Choice::new(label, "", Action::Factory(Choose::Tier(stage.clone(), Some(id))))).collect();
                choices.push(Choice::new("Let Anvil choose", "", Action::Factory(Choose::Tier(stage, None))));
                self.modal = Some(Modal::Pick(Picker::new("Model tier", choices)));
            }
            Choose::Tier(stage, tier) => {
                let mut change = json!({ "kind": "stage-tier", "stage": stage });
                if let Some(tier) = tier {
                    change["tier"] = json!(tier);
                }
                self.amend(change);
            }
            Choose::Edit(path) => self.edit_file(path),
            Choose::Discard => self.close_factory(),
            Choose::Delete => self.version(|app, id, revision| {
                app.client.call::<Value, _>("factories:delete", Some(json!({ "id": id, "revision": revision })), Wait::Write, move |app, result| {
                    app.dirty = true;
                    match result {
                        Ok(_) => {
                            if app.factories.open.as_ref().is_some_and(|factory| factory.id == id) {
                                app.close_factory();
                            }
                            app.load_factories();
                            app.say("Deleted.");
                        }
                        Err(error) => app.fail(error),
                    }
                });
            }),
        }
    }

    fn version(&mut self, then: impl FnOnce(&mut App, String, String) + Send + 'static) {
        if let Some(factory) = &self.factories.open {
            let (id, revision) = (factory.id.clone(), factory.revision.clone());
            return then(self, id, revision);
        }
        let Some(id) = self.factories.list.cursor.clone().filter(|id| !id.is_empty()) else { return };
        self.client.call::<Factory, _>("factories:get", Some(json!({ "id": id })), Wait::Read, move |app, result| match result {
            Ok(factory) => then(app, factory.id, factory.revision),
            Err(error) => app.fail(error),
        });
    }

    pub fn activate_factory(&mut self) {
        let workspace = self.world.workspace.id.clone();
        self.version(move |app, id, revision| {
            app.client.call::<Value, _>("factories:select", Some(json!({ "workspaceId": workspace, "id": id, "revision": revision })), Wait::Write, |app, result| match result {
                Ok(_) => {
                    app.say("Active in this workspace.");
                    app.load_factories();
                }
                Err(error) => app.fail(error),
            });
        });
    }

    fn factory_name(&self) -> String {
        if let Some(factory) = &self.factories.open {
            return factory.title();
        }
        match &self.factories.library {
            Loaded::Ready(library) => library.items.iter().find(|item| Some(&item.id) == self.factories.list.cursor.as_ref()).map_or(String::new(), |item| item.name.to_string()),
            _ => String::new(),
        }
    }

    pub fn delete_factory(&mut self) {
        let name = self.factory_name();
        if name.is_empty() {
            return;
        }
        let choices = vec![Choice::new("Keep it", "", Action::Factories), Choice::new(&format!("Delete {name} and its files"), "", Action::Factory(Choose::Delete))];
        self.modal = Some(Modal::Pick(Picker::new("Delete this factory?", choices)));
    }

    pub fn ask(&mut self, question: Question) {
        let name = self.factory_name();
        let (title, placeholder, note, text) = match question {
            Question::New => ("New factory", "Name", "It starts with one step that you can change.", String::new()),
            Question::Duplicate if name.is_empty() => return,
            Question::Duplicate => ("Duplicate this factory", "Name", "", format!("{name} copy")),
            Question::Describe => {
                let text = self
                    .factories
                    .open
                    .as_ref()
                    .and_then(|factory| factory.description.as_ref())
                    .map_or(String::new(), |text| text.split_whitespace().collect::<Vec<_>>().join(" "));
                ("When to use this factory", "Sessions read this to choose a factory", "", text)
            }
            Question::Generate if self.factories.generating => return self.say("An agent is already writing a factory."),
            Question::Generate => (
                "Generate a factory",
                "Describe the work, its steps and who should check it",
                "Uses the provider and model of the start pane. You can review it before saving.",
                String::new(),
            ),
            Question::File => ("Add a file", "workers/reviewer/worker.md", "Use a .md, .yaml or .yml name.", String::new()),
        };
        self.modal = Some(Modal::Ask(Ask { title, placeholder, note, text, question }));
    }

    pub fn ask_enter(&mut self) {
        let Some(Modal::Ask(ask)) = &self.modal else { return };
        let (question, text) = (ask.question, ask.text.trim().to_string());
        if text.is_empty() && question != Question::Describe {
            return;
        }
        self.modal = None;
        match question {
            Question::New => self.factory_call(
                "Creating…",
                move |client| client.request("factories:create", Some(json!({ "name": text })), Wait::Write),
                |app, result| app.opened(result, false, "Created."),
            ),
            Question::Duplicate => self.version(move |app, id, revision| {
                let input = json!({ "name": text, "source": { "id": id, "revision": revision } });
                app.factory_call(
                    "Duplicating…",
                    move |client| client.request("factories:create", Some(input), Wait::Write),
                    |app, result| app.opened(result, false, "Duplicated."),
                );
            }),
            Question::Describe => self.amend(json!({ "kind": "description", "description": text })),
            Question::File => {
                if self.factories.open.as_ref().is_some_and(|factory| factory.files.contains_key(&text)) {
                    return self.fail("This file already exists.");
                }
                self.edit_file(text);
            }
            Question::Generate => self.generate(text),
        }
    }

    fn generate(&mut self, prompt: String) {
        let Some(form) = &self.form else { return self.fail("This Anvil server offers no agents.") };
        let mut input = json!({ "workspaceId": self.world.workspace.id, "prompt": prompt, "agentId": form.agent });
        if !form.model.is_empty() {
            input["model"] = json!(form.model);
        }
        if let Some(effort) = &form.effort {
            input["reasoningEffort"] = json!(effort);
        }
        self.factories.generating = true;
        self.client.call::<Factory, _>("factories:generate", Some(input), Wait::Ship, |app, result| {
            app.factories.generating = false;
            app.dirty = true;
            match result {
                Ok(factory) => {
                    app.factories.waiting = Some(factory);
                    app.factories.list.cursor = Some(String::new());
                    app.say(if app.factories.shown { "The factory is ready to review." } else { "The new factory is ready. Open Factories with Ctrl+P." });
                }
                Err(error) => app.fail(format!("Could not write the factory: {error}")),
            }
        });
    }
}
