use crate::accounts::{self, Accounts};
use crate::crew::Crew;
use crate::diff::Changes;
use crate::editor::Edit;
use crate::factories::{Ask, Choose, Factories};
use crate::folder::Folder;
use crate::form::{AGENT, EFFORT, Form, MODEL, PROJECT, PROMPT, WORKFLOW};
use crate::history::{Change, Direction, History, LIMIT, PAGE};
use crate::local::Local;
use crate::net::{Client, Link, Wait};
use crate::picker::{Choice, Picker};
use crate::protocol::{Agent, Branches, Command, Commands, Diff, EventsPage, Project, ServerEvent, Settings, Snapshot, SyncStatus, Task, TaskEvent, Workflows};
use crate::status::{self, Gate, Group};
use crate::text::clean;
use crate::theme::{DARK, LIGHT, Theme};
use crate::transcript::Transcript;
use crate::view::{Pane, Pos, VLine};
use ratatui::layout::Rect;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use xai_grok_markdown::{ColorLevel, Syntect};
use xai_ratatui_textarea::{TextArea, TextAreaState};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Focus {
    List,
    Output,
    Composer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tab {
    Output,
    Crew,
    Changes,
    Context,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Palette,
    Help,
    NewTask,
    AddProject,
    Workspaces,
    Factories,
    Factory(Choose),
    Pattern(String),
    Field(usize),
    Accounts,
    Web,
    Restart,
    Filter,
    Open(String),
    Tab(Tab),
    Stop,
    Compact,
    Archive,
    Unarchive,
    Ship,
    Sidebar,
    ExpandAll,
    CollapseAll,
    Failure(bool),
    Start,
    Latest,
    CopyReply,
    SteerQueued,
    RemoveQueued,
    Theme,
    Workspace(String),
    Set(usize, String),
    Quit,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Click {
    Run(Action),
    Step(usize),
    Focus(Focus),
    Choice(usize),
    Gate(usize),
    Field(usize),
    Command(usize),
    Ship(usize),
    Turn(usize),
    Submit,
}

pub enum Modal {
    Help(u16),
    Pick(Picker),
    Ship(Ship),
    Folder(Folder),
    Accounts(Accounts),
    Ask(Ask),
}

pub struct Ship {
    pub task: String,
    pub revision: String,
    pub files: usize,
    pub target: Option<String>,
    pub sync: Option<SyncStatus>,
    pub loading: bool,
    pub push: bool,
    pub focus: usize,
    pub error: Option<String>,
}

pub enum Connection {
    Connecting,
    Online,
    Offline { reason: String, until: Instant },
}

#[derive(Default)]
pub enum Loaded<T> {
    #[default]
    Not,
    Loading,
    Ready(T),
    Failed(String),
}

pub struct Open {
    pub id: String,
    pub tab: Tab,
    pub transcript: Transcript,
    pub pane: Pane,
    pub cursor: Option<usize>,
    pub draft: TextArea,
    pub draft_state: TextAreaState,
    pub recall: Option<usize>,
    pub commands: Vec<Command>,
    asked_commands: bool,
    pub command: usize,
    pub commands_closed: bool,
    pub gate_choice: usize,
    pub revising: bool,
    pub sending: bool,
    pub compacting: bool,
    pub changes: Loaded<Changes>,
    pub revision: String,
    pub changes_pane: Pane,
    pub context: Vec<VLine>,
    pub context_width: u16,
    pub context_at: Option<Instant>,
    pub context_pane: Pane,
    pub crew: Crew,
    request: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ListRow {
    Gap,
    Section(&'static str, usize),
    Header(Group, usize),
    Task(String),
}

pub struct App {
    pub client: Client,
    pub local: Option<Local>,
    pub started: bool,
    pub starting: bool,
    pub here: Option<(String, bool)>,
    pub theme: Theme,
    pub level: ColorLevel,
    pub syntect: Option<Arc<Syntect>>,
    pub connection: Connection,
    pub world: Snapshot,
    pub loaded: bool,
    pub tasks: HashMap<String, Task>,
    pub agents: Vec<Agent>,
    pub rows: Vec<ListRow>,
    pub list_cursor: Option<String>,
    pub list_scroll: usize,
    pub list_height: usize,
    pub filter: String,
    pub filtering: bool,
    pub archived: bool,
    pub sidebar: bool,
    pub wide: bool,
    pub open: Option<Open>,
    pub focus: Focus,
    pub form: Option<Form>,
    pub workflows: Option<Workflows>,
    pub factories: Factories,
    pub edit: Option<Edit>,
    pub modal: Option<Modal>,
    pub shipping: HashSet<String>,
    pub toast: Option<(String, bool, Instant)>,
    pub stop_armed: Option<Instant>,
    pub clicks: Vec<(Rect, Click)>,
    pub copied: Option<String>,
    pub drafts: HashMap<String, String>,
    pub sent: Vec<String>,
    pub drag: bool,
    pub spinning: bool,
    pub dirty: bool,
    pub quit: bool,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as i64)
}

pub fn text_area(theme: &Theme) -> TextArea {
    let mut area = TextArea::new();
    style_area(&mut area, theme);
    area
}

fn style_area(area: &mut TextArea, theme: &Theme) {
    area.selection_style = ratatui::style::Style::new().bg(theme.selected).fg(theme.fg);
    area.scrollbar_track_style = ratatui::style::Style::new().bg(theme.raised);
    area.scrollbar_thumb_style = ratatui::style::Style::new().fg(theme.line_strong).bg(theme.raised);
}

impl Open {
    fn rebuild(&mut self) {
        let key = |item: usize, transcript: &Transcript| (item, transcript.key(item), item + 1 == transcript.items.len());
        let place = |(item, id, last): (usize, Option<String>, bool), transcript: &Transcript| match id {
            Some(id) => transcript.find(&id),
            None if last && item > 0 => transcript.items.len().checked_sub(1),
            None => Some(0),
        };
        let top = self.pane.top.map(|top| (top.line, key(top.item, &self.transcript)));
        let cursor = self.cursor.map(|cursor| key(cursor, &self.transcript));
        let selection = self.pane.selection.map(|(from, to)| (key(from.pos.item, &self.transcript), from, key(to.pos.item, &self.transcript), to));
        self.transcript.rebuild();
        self.pane.top = top.and_then(|(line, key)| place(key, &self.transcript).map(|item| Pos { item, line }));
        self.cursor = cursor.and_then(|key| place(key, &self.transcript));
        self.pane.selection = selection.and_then(|(from_key, mut from, to_key, mut to)| {
            from.pos.item = place(from_key, &self.transcript)?;
            to.pos.item = place(to_key, &self.transcript)?;
            Some((from, to))
        });
    }

    pub fn slash(&self) -> Option<(std::ops::Range<usize>, String)> {
        let cursor = self.draft.cursor();
        let before = self.draft.text().get(..cursor)?;
        let start = before.rfind(char::is_whitespace).map_or(0, |index| index + before[index..].chars().next().map_or(1, char::len_utf8));
        let token = before[start..].strip_prefix('/')?;
        Some((start..cursor, token.to_lowercase()))
    }

    pub fn matching_commands(&self) -> Vec<&Command> {
        let Some((_, query)) = self.slash().filter(|_| !self.commands_closed) else { return Vec::new() };
        let mut found: Vec<&Command> = self.commands.iter().filter(|command| command.name.to_lowercase().contains(&query)).collect();
        found.sort_by_key(|command| !command.name.to_lowercase().trim_start_matches('/').starts_with(&query));
        found
    }
}

impl App {
    pub fn new(client: Client, theme: Theme, level: ColorLevel) -> Self {
        Self {
            client,
            local: None,
            started: false,
            starting: false,
            here: None,
            theme,
            level,
            syntect: None,
            connection: Connection::Connecting,
            world: Snapshot::default(),
            loaded: false,
            tasks: HashMap::new(),
            agents: Vec::new(),
            rows: Vec::new(),
            list_cursor: None,
            list_scroll: 0,
            list_height: 0,
            filter: String::new(),
            filtering: false,
            archived: false,
            sidebar: true,
            wide: true,
            open: None,
            focus: Focus::Composer,
            form: None,
            workflows: None,
            factories: Factories::default(),
            edit: None,
            modal: None,
            shipping: HashSet::new(),
            toast: None,
            stop_armed: None,
            clicks: Vec::new(),
            copied: None,
            drafts: HashMap::new(),
            sent: Vec::new(),
            drag: false,
            spinning: false,
            dirty: true,
            quit: false,
        }
    }

    pub fn say(&mut self, text: impl Into<String>) {
        self.toast = Some((clean(&text.into()).into_owned(), false, Instant::now()));
        self.dirty = true;
    }

    pub fn fail(&mut self, text: impl Into<String>) {
        self.toast = Some((clean(&text.into()).into_owned(), true, Instant::now()));
        self.dirty = true;
    }

    pub fn online(&self) -> bool {
        matches!(self.connection, Connection::Online)
    }

    pub fn can_restart(&self) -> bool {
        self.local.is_some() && matches!(self.connection, Connection::Offline { .. })
    }

    fn restart(&mut self) {
        let Some(local) = self.local.clone().filter(|_| self.can_restart() && !self.starting) else { return };
        self.starting = true;
        self.client.run(
            move |_| local.restart(),
            |app, result| {
                app.starting = false;
                app.dirty = true;
                match result {
                    Ok(started) => {
                        app.started |= started;
                        app.client.reconnect();
                    }
                    Err(reason) => app.connection = Connection::Offline { reason, until: Instant::now() },
                }
            },
        );
    }

    pub fn project(&self, id: Option<&str>) -> Option<&Project> {
        self.world.projects.iter().find(|project| Some(&*project.id) == id)
    }

    pub fn agent(&self, id: &str) -> Option<&Agent> {
        self.agents.iter().find(|agent| agent.id == id)
    }

    pub fn open_task(&self) -> Option<&Task> {
        self.tasks.get(&self.open.as_ref()?.id)
    }

    pub fn set_syntect(&mut self, syntect: Arc<Syntect>) {
        self.syntect = Some(syntect);
        self.restyle();
    }

    fn restyle(&mut self) {
        let (theme, syntect) = (self.theme, self.syntect.clone());
        if let Some(open) = &mut self.open {
            open.transcript.restyle(theme, syntect.clone());
            open.context_width = 0;
            style_area(&mut open.draft, &theme);
            if let Loaded::Ready(changes) = &mut open.changes {
                changes.restyle(theme, syntect);
            }
        }
        if let Some(form) = &mut self.form {
            style_area(&mut form.prompt, &theme);
        }
        self.dirty = true;
    }

    pub fn linked(&mut self, link: Link) {
        self.dirty = true;
        match link {
            Link::Offline { reason, retry } => self.connection = Connection::Offline { reason, until: Instant::now() + retry },
            Link::Online { snapshot, agents } => {
                self.connection = Connection::Online;
                self.agents = agents;
                self.starting = false;
                self.select_workspace(*snapshot);
                if self.world.projects.is_empty() && self.modal.is_none() && self.here().is_some_and(|(_, repository)| *repository) {
                    self.add_project();
                }
                if let Some(open) = &mut self.open {
                    open.asked_commands = false;
                    self.load(Direction::Latest);
                    self.load_crew();
                    self.check_changes();
                }
            }
        }
    }

    fn select_workspace(&mut self, mut snapshot: Snapshot) {
        let moved = self.loaded && self.world.workspace.id != snapshot.workspace.id;
        let tasks = std::mem::take(&mut snapshot.tasks);
        self.tasks = tasks.into_iter().map(|task| (task.id.clone(), task)).collect();
        self.world = snapshot;
        self.loaded = true;
        if self.open.as_ref().is_some_and(|open| !self.tasks.contains_key(&open.id)) {
            self.close_task();
        }
        if moved {
            self.workflows = None;
            self.move_form();
            self.say(format!("Workspace: {}", self.world.workspace.name));
        }
        self.load_workflows();
        if self.factories.shown {
            self.load_factories();
        }
        self.ready_form();
        self.list_changed();
        self.task_changed();
    }

    pub fn server(&mut self, event: ServerEvent) {
        match event {
            ServerEvent::Event(event) => {
                self.event(*event);
                return;
            }
            ServerEvent::Task(task) => {
                if task.workspace_id != self.world.workspace.id {
                    return;
                }
                let id = task.id.clone();
                self.tasks.insert(id.clone(), *task);
                self.list_changed();
                if self.open.as_ref().is_some_and(|open| open.id == id) {
                    self.task_changed();
                }
            }
            ServerEvent::TaskDeleted(id) => {
                self.tasks.remove(&id);
                self.list_changed();
                if self.open.as_ref().is_some_and(|open| open.id == id) {
                    self.close_task();
                    self.say("This task was deleted.");
                }
            }
            ServerEvent::Rewound(id) => {
                if let Some(open) = self.open.as_mut().filter(|open| open.id == id) {
                    open.transcript.history = History::default();
                    open.rebuild();
                    self.load(Direction::Latest);
                }
            }
            ServerEvent::Selected(snapshot) => self.select_workspace(*snapshot),
            ServerEvent::Projects(projects) => {
                self.world.projects = projects;
                self.ready_form();
                self.list_changed();
            }
            ServerEvent::Preferences(change) if change.workspace_id == self.world.workspace.id => self.world.preferences = change.preferences,
            ServerEvent::Settings(change) if change.workspace_id == self.world.workspace.id => {
                self.world.settings = change.settings;
                self.load_workflows();
            }
            ServerEvent::Factory(change) => self.factory_changed(&change.id),
            ServerEvent::Crew(snapshot) => self.crew_changed(*snapshot),
            ServerEvent::Account(account) => return self.account(account),
            ServerEvent::Terminal(output) => return self.terminal_output(output),
            ServerEvent::ModelsChanged => {
                if self.form.is_some() {
                    self.load_models();
                }
            }
            _ => return,
        }
        self.dirty = true;
    }

    fn event(&mut self, event: TaskEvent) {
        let Some(open) = self.open.as_mut().filter(|open| open.id == event.task_id) else { return };
        let change = open.transcript.history.apply_event(event);
        if change == Change::None {
            return;
        }
        let tail = self.tasks.get(&open.id).is_some_and(|task| open.transcript.set_task(task));
        if change == Change::Structure || tail {
            open.rebuild();
        }
        self.dirty = true;
    }

    fn task_changed(&mut self) {
        let Some(open) = &mut self.open else { return };
        let Some(task) = self.tasks.get(&open.id) else { return };
        if open.transcript.set_task(task) {
            open.rebuild();
        }
        if status::gate(task).is_none() {
            open.revising = false;
            open.gate_choice = 0;
        }
        open.context_width = 0;
        self.mark_seen();
        self.check_changes();
    }

    fn mark_seen(&mut self) {
        let Some(task) = self.open_task() else { return };
        let seen = task.triage.as_ref().and_then(|triage| triage.seen_at);
        if !matches!(&*task.status, "failed" | "succeeded") || seen == Some(task.activity_at()) || task.settled_at.is_some() || !self.online() {
            return;
        }
        let (id, activity) = (task.id.clone(), task.activity_at());
        let input = json!({ "taskId": id, "read": true, "activityAt": activity });
        self.client.call::<Value, _>("tasks:triage", Some(input), Wait::Write, |_, _| {});
    }

    fn session_of(&self, task: &Task) -> Option<&Task> {
        let parent = self.tasks.get(task.parent_task_id.as_ref()?)?;
        (parent.is_session() && parent.settled_at.is_none() && task.settled_at.is_none() && !task.is_session()).then_some(parent)
    }

    pub fn nested(&self, task: &Task) -> bool {
        self.session_of(task).is_some()
    }

    pub fn children(&self, session: &str) -> usize {
        self.tasks.values().filter(|task| self.session_of(task).is_some_and(|parent| parent.id == session)).count()
    }

    pub fn list_changed(&mut self) {
        let words: Vec<String> = self.filter.to_lowercase().split_whitespace().map(str::to_string).collect();
        let matches = |task: &Task| {
            let project = self.project(task.project_id.as_deref()).map_or("", |project| &*project.name);
            let text = format!("{} {project} {} {}", task.title, task.agent_label, status::label(task)).to_lowercase();
            words.iter().all(|word| text.contains(word))
        };
        let recent = |tasks: &mut Vec<&Task>| tasks.sort_by(|first, second| second.activity_at().cmp(&first.activity_at()).then_with(|| first.id.cmp(&second.id)));
        let current = self.open_task().map(|task| self.session_of(task).unwrap_or(task).id.clone());
        let mut groups: Vec<(Group, Vec<&Task>)> = Group::ALL.map(|group| (group, Vec::new())).into();
        let mut sessions: Vec<&Task> = Vec::new();
        let mut children: HashMap<&str, Vec<&Task>> = HashMap::new();
        for task in self.tasks.values() {
            if let Some(session) = self.session_of(task) {
                children.entry(&session.id).or_default().push(task);
            } else if task.is_session() && task.settled_at.is_none() {
                sessions.push(task);
            } else if matches(task) {
                groups[status::group(task) as usize].1.push(task);
            }
        }
        for (session, tasks) in &mut children {
            let whole = current.as_deref() == Some(*session);
            tasks.retain(|task| if words.is_empty() { whole || status::group(task) != Group::Done } else { matches(task) });
            recent(tasks);
        }
        sessions.retain(|session| matches(session) || !words.is_empty() && children.get(&*session.id).is_some_and(|tasks| !tasks.is_empty()));
        recent(&mut sessions);
        sessions.sort_by_key(|session| {
            let tasks = children.get(&*session.id).into_iter().flatten();
            tasks.map(|task| status::group(task)).chain([status::group(session)]).min()
        });
        let mut rows = Vec::new();
        if !sessions.is_empty() {
            rows.push(ListRow::Section("Sessions", sessions.len()));
            for session in &sessions {
                rows.push(ListRow::Task(session.id.clone()));
                rows.extend(children.get(&*session.id).into_iter().flatten().map(|task| ListRow::Task(task.id.clone())));
            }
        }
        let count: usize = groups.iter().filter(|(group, _)| *group != Group::Archived).map(|(_, tasks)| tasks.len()).sum();
        if count > 0 {
            if !rows.is_empty() {
                rows.push(ListRow::Gap);
            }
            rows.push(ListRow::Section("Tasks", count));
        }
        for (group, tasks) in &mut groups {
            recent(tasks);
            if tasks.is_empty() {
                continue;
            }
            if matches!(rows.last(), Some(ListRow::Task(_))) || *group == Group::Archived && !rows.is_empty() {
                rows.push(ListRow::Gap);
            }
            rows.push(ListRow::Header(*group, tasks.len()));
            if *group != Group::Archived || self.archived || !words.is_empty() {
                rows.extend(tasks.iter().map(|task| ListRow::Task(task.id.clone())));
            }
        }
        let valid = |id: &String| rows.contains(&ListRow::Task(id.clone()));
        if !self.list_cursor.as_ref().is_some_and(valid) {
            self.list_cursor = rows.iter().find_map(|row| if let ListRow::Task(id) = row { Some(id.clone()) } else { None });
        }
        self.rows = rows;
        self.dirty = true;
    }

    pub fn move_list(&mut self, delta: isize) {
        let tasks: Vec<&String> = self.rows.iter().filter_map(|row| if let ListRow::Task(id) = row { Some(id) } else { None }).collect();
        let current = tasks.iter().position(|id| Some(*id) == self.list_cursor.as_ref()).unwrap_or(0);
        let next = current.saturating_add_signed(delta).min(tasks.len().saturating_sub(1));
        self.list_cursor = tasks.get(next).map(|id| (*id).clone());
        self.show_list_cursor();
    }

    pub fn show_list_cursor(&mut self) {
        let Some(index) = self.rows.iter().position(|row| matches!(row, ListRow::Task(id) if Some(id) == self.list_cursor.as_ref())) else { return };
        let height = self.list_height.max(1);
        self.list_scroll = self.list_scroll.min(index.saturating_sub(1)).max((index + 1).saturating_sub(height));
    }

    pub fn close_task(&mut self) {
        if let Some(open) = self.open.take() {
            self.drafts.insert(open.id, open.draft.text().to_string());
            self.list_changed();
        }
        self.focus = Focus::List;
        if matches!(self.modal, Some(Modal::Ship(_))) {
            self.modal = None;
        }
    }

    pub fn show(&mut self, id: &str) {
        self.dirty = true;
        self.factories.shown = false;
        self.list_cursor = Some(id.to_string());
        self.show_list_cursor();
        self.focus = Focus::Composer;
        if self.open.as_ref().is_some_and(|open| open.id == id) {
            return;
        }
        let Some(task) = self.tasks.get(id).cloned() else { return };
        self.close_task();
        self.focus = Focus::Composer;
        let mut draft = text_area(&self.theme);
        if let Some(text) = self.drafts.remove(id) {
            draft.insert_str(&text);
        }
        let mut open = Open {
            id: id.to_string(),
            tab: Tab::Output,
            transcript: Transcript::new(&task, self.theme, self.syntect.clone()),
            pane: Pane::default(),
            cursor: None,
            draft,
            draft_state: TextAreaState::default(),
            recall: None,
            commands: Vec::new(),
            asked_commands: false,
            command: 0,
            commands_closed: false,
            gate_choice: 0,
            revising: false,
            sending: false,
            compacting: false,
            changes: Loaded::Not,
            revision: String::new(),
            changes_pane: Pane::at_start(),
            context: Vec::new(),
            context_width: 0,
            context_at: None,
            context_pane: Pane::at_start(),
            crew: Crew::default(),
            request: 0,
        };
        open.rebuild();
        self.open = Some(open);
        self.list_changed();
        self.list_cursor = Some(id.to_string());
        self.show_list_cursor();
        self.load(Direction::Latest);
        self.load_crew();
        self.mark_seen();
    }

    pub fn load(&mut self, direction: Direction) {
        let Some(open) = &mut self.open else { return };
        let cursor = open.transcript.history.begin(direction);
        open.request += 1;
        let (id, request) = (open.id.clone(), open.request);
        let mut input = json!({ "taskId": id, "limit": PAGE });
        if let Some(sequence) = cursor {
            let side = if direction == Direction::Older { "before" } else { "after" };
            input[side] = json!({ "taskId": id, "sequence": sequence });
        }
        self.client.call::<EventsPage, _>("tasks:events-page", Some(input), Wait::Read, move |app, result| {
            let Some(open) = app.open.as_mut().filter(|open| open.id == id && open.request == request) else { return };
            match result {
                Ok(page) => {
                    open.transcript.history.apply_page(page);
                    if let Some(task) = app.tasks.get(&id) {
                        open.transcript.set_task(task);
                    }
                    open.rebuild();
                    open.context_width = 0;
                    let history = &open.transcript.history;
                    if direction != Direction::Newer && history.has_older && history.events.len() < LIMIT {
                        app.load(Direction::Older);
                    }
                }
                Err(error) => {
                    open.transcript.history.request = None;
                    app.fail(format!("Could not load the output: {error}"));
                }
            }
            app.dirty = true;
        });
    }

    pub fn load_at_edges(&mut self) {
        let Some(open) = &self.open else { return };
        let history = &open.transcript.history;
        if history.request.is_some() || !history.loaded || !self.online() {
            return;
        }
        let first = open.pane.rows.first().map_or(0, |pos| pos.item);
        let last = open.pane.rows.last().map_or(0, |pos| pos.item);
        if history.has_older && first < 20 {
            self.load(Direction::Older);
        } else if history.has_newer && last + 20 > open.transcript.items.len() {
            self.load(Direction::Newer);
        }
    }

    pub fn latest(&mut self) {
        let Some(open) = &mut self.open else { return };
        open.pane.top = None;
        open.cursor = None;
        if open.transcript.history.has_newer {
            self.load(Direction::Latest);
        }
    }

    pub fn check_changes(&mut self) {
        let Some(task) = self.open_task().cloned() else { return };
        let Some(open) = &mut self.open else { return };
        let revision = status::diff_revision(&task);
        if open.revision != revision {
            open.revision = revision;
            open.changes = Loaded::Not;
        }
        if open.tab == Tab::Changes && matches!(open.changes, Loaded::Not) && status::has_diff(&task) && self.online() {
            self.load_changes(false);
        }
    }

    fn load_changes(&mut self, then_ship: bool) {
        let Some(open) = &mut self.open else { return };
        open.changes = Loaded::Loading;
        let (id, revision) = (open.id.clone(), open.revision.clone());
        self.client.call::<Diff, _>("tasks:diff", Some(json!(id.clone())), Wait::Read, move |app, result| {
            let (theme, syntect) = (app.theme, app.syntect.clone());
            let Some(open) = app.open.as_mut().filter(|open| open.id == id && open.revision == revision) else { return };
            open.changes_pane = Pane::at_start();
            open.changes = match result {
                Ok(diff) => Loaded::Ready(Changes::new(&diff, theme, syntect)),
                Err(error) => Loaded::Failed(error),
            };
            app.dirty = true;
            if then_ship {
                app.ship();
            }
        });
    }

    pub fn ship(&mut self) {
        let Some(task) = self.open_task().cloned() else { return };
        if !status::can_ship(&task) {
            return self.fail("Only a finished task with changes to review can ship.");
        }
        if task.compacting() || self.shipping.contains(&task.id) {
            return self.fail("Wait until the current work on this task ends.");
        }
        let Some(open) = &mut self.open else { return };
        open.tab = Tab::Changes;
        let files = match &open.changes {
            Loaded::Ready(changes) => changes.files.len(),
            Loaded::Loading => return,
            Loaded::Not => return self.load_changes(true),
            Loaded::Failed(_) => return self.fail("The changes could not be loaded, so they cannot ship yet."),
        };
        let revision = open.revision.clone();
        let project = self.project(task.project_id.as_deref()).cloned();
        let ship = Ship {
            task: task.id.clone(),
            revision,
            files,
            target: None,
            sync: None,
            loading: true,
            push: project.as_ref().is_some_and(|project| project.ship_pushes),
            focus: 0,
            error: None,
        };
        self.modal = Some(Modal::Ship(ship));
        let id = task.id.clone();
        self.client.run(
            move |client| {
                let Some(project) = project else { return Err("The project of this task is gone.".into()) };
                if !task.is_local()
                    && let Some(branch) = &project.ship_branch
                {
                    return Ok((Some(branch.to_string()), None));
                }
                let branches: Branches = client.request("projects:branches", Some(json!(project.id)), Wait::Read)?;
                if !task.is_local() {
                    return Ok((branches.default_branch.map(|branch| branch.to_string()), None));
                }
                let sync: SyncStatus = client.request("tasks:sync-status", Some(json!(task.id)), Wait::Read)?;
                Ok((branches.current_branch.map(|branch| branch.to_string()), Some(sync)))
            },
            move |app, result| {
                app.dirty = true;
                let Some(Modal::Ship(ship)) = app.modal.as_mut().filter(|modal| matches!(modal, Modal::Ship(ship) if ship.task == id)) else { return };
                ship.loading = false;
                match result {
                    Ok((target, sync)) => {
                        ship.push &= sync.as_ref().is_none_or(|sync| sync.behind == 0);
                        ship.target = target;
                        ship.sync = sync;
                    }
                    Err(error) => ship.error = Some(error),
                }
            },
        );
    }

    pub fn confirm_ship(&mut self) {
        let Some(Modal::Ship(ship)) = &self.modal else { return };
        if ship.loading || ship.target.is_none() || !self.online() {
            return;
        }
        let current = self.open.as_ref().is_some_and(|open| open.id == ship.task && open.revision == ship.revision);
        if !current || !self.tasks.get(&ship.task).is_some_and(status::can_ship) {
            self.modal = None;
            return self.fail("The task changed while this was open. Review the changes again.");
        }
        let (id, push) = (ship.task.clone(), ship.push);
        self.modal = None;
        self.shipping.insert(id.clone());
        self.say("Shipping…");
        self.client.call::<Value, _>("tasks:ship", Some(json!({ "taskId": id, "push": push })), Wait::Ship, move |app, result| {
            app.shipping.remove(&id);
            let shipped = app.tasks.get(&id).is_some_and(|task| task.delivery_status == "approved");
            match result {
                Ok(_) => app.say("Ship finished."),
                Err(_) if shipped => app.say("Shipped."),
                Err(error) => app.fail(format!("Could not ship: {error}")),
            }
        });
    }

    pub fn change(&mut self, channel: &'static str, input: Value, done: &'static str) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        self.client.call::<Value, _>(channel, Some(input), Wait::Write, move |app, result| match result {
            Ok(_) if done.is_empty() => {}
            Ok(_) => app.say(done),
            Err(error) => app.fail(error),
        });
    }

    pub fn target(&self) -> Option<&Task> {
        let task = self.open_task()?;
        let parent = task.parent_task_id.as_ref().and_then(|parent| self.tasks.get(parent));
        Some(parent.filter(|parent| parent.is_session()).unwrap_or(task))
    }

    pub fn steers(&self, task: &Task) -> bool {
        !task.is_session() && self.agent(&task.agent_id).is_some_and(|agent| agent.supports_steering)
    }

    pub fn blocked(&self) -> Option<&'static str> {
        let task = self.target()?;
        if task.settled_at.is_some() {
            return Some(if task.is_session() { "This session is archived. Unarchive it to continue." } else { "This task is archived. Unarchive it to continue." });
        }
        if !task.running() && matches!(&*task.delivery_status, "preparing" | "finalizing" | "did_not_commit") && status::gate(task).is_none() {
            return Some(if task.delivery_status == "preparing" { "Anvil is preparing this task." } else { "Anvil is saving this task's changes." });
        }
        None
    }

    pub fn send(&mut self, queue: bool) {
        let Some(open) = &self.open else { return };
        let message = open.draft.text().trim().to_string();
        if message.is_empty() || open.sending {
            return;
        }
        if !self.online() {
            return self.fail("Not connected to Anvil. Your message is still here.");
        }
        if self.send_answer(&message) {
            return;
        }
        let Some(open) = &self.open else { return };
        let Some(task) = self.open_task() else { return };
        if let Some(gate) = status::gate(task) {
            let decision = gate.approval.then_some("revise");
            return self.answer_gate(&gate, &message, decision);
        }
        if let Some(reason) = self.blocked() {
            return self.fail(reason);
        }
        let Some(target) = self.target() else { return };
        let mut input = json!({ "taskId": target.id, "message": message });
        if target.running() {
            input["mode"] = json!(if queue || !self.steers(target) { "queue" } else { "steer" });
        }
        if target.id != open.id {
            input["sourceTaskId"] = json!(open.id);
        }
        self.submit(input, message);
    }

    pub fn answer_gate(&mut self, gate: &Gate, message: &str, decision: Option<&str>) {
        let Some(task) = self.open_task() else { return };
        if status::gate(task).as_ref() != Some(gate) {
            return self.fail("This question is out of date.");
        }
        let mut input = json!({ "taskId": task.id, "message": message, "gateOpenedAt": gate.opened_at });
        if let Some(decision) = decision {
            input["gateDecision"] = json!(decision);
        }
        self.submit(input, message.to_string());
    }

    fn submit(&mut self, input: Value, message: String) {
        let Some(open) = &mut self.open else { return };
        open.sending = true;
        open.draft.set_text("");
        open.recall = None;
        open.pane.top = None;
        open.cursor = None;
        let id = open.id.clone();
        self.client.call::<Value, _>("tasks:steer", Some(input), Wait::Write, move |app, result| {
            app.dirty = true;
            if let Some(open) = app.open.as_mut().filter(|open| open.id == id) {
                open.sending = false;
            }
            match result {
                Ok(_) => app.sent.push(message),
                Err(error) => {
                    match app.open.as_mut().filter(|open| open.id == id) {
                        Some(open) if open.draft.is_empty() => open.draft.insert_str(&message),
                        Some(_) => app.sent.push(message),
                        None => {
                            app.drafts.insert(id, message);
                        }
                    }
                    app.fail(error);
                }
            }
        });
    }

    pub fn gate_option(&mut self, option: usize) {
        let Some(gate) = self.open_task().and_then(status::gate) else { return };
        let Some(open) = &mut self.open else { return };
        match option {
            0 => self.answer_gate(&gate, "Approve", Some("approve")),
            1 => {
                open.revising = true;
                self.focus = Focus::Composer;
            }
            _ => self.answer_gate(&gate, "Stop", Some("stop")),
        }
    }

    pub fn recall(&mut self, back: bool) -> bool {
        let Some(open) = &mut self.open else { return false };
        if open.recall.is_none() && !(back && open.draft.is_empty()) {
            return false;
        }
        let mut turns: Vec<&str> = (0..open.transcript.items.len()).filter(|item| open.transcript.is_turn(*item)).map(|item| open.transcript.turn_text(item)).collect();
        turns.extend(self.sent.iter().map(String::as_str).filter(|sent| !turns.contains(sent)).collect::<Vec<_>>());
        let next = match (open.recall, back) {
            (None, _) => Some(0),
            (Some(index), true) => Some((index + 1).min(turns.len().saturating_sub(1))),
            (Some(0), false) => None,
            (Some(index), false) => Some(index - 1),
        };
        let text = next.and_then(|index| turns.iter().rev().nth(index)).map_or(String::new(), |text| text.trim().to_string());
        open.draft.set_text(&text);
        open.draft.set_cursor(text.len());
        open.recall = next;
        true
    }

    pub fn draft_changed(&mut self) {
        let Some(open) = &mut self.open else { return };
        open.command = 0;
        open.commands_closed = false;
        if open.slash().is_none() || open.asked_commands {
            return;
        }
        open.asked_commands = true;
        let id = open.id.clone();
        let Some(task) = self.tasks.get(&id) else { return };
        let mut input = json!({ "agentId": task.agent_id, "workspaceId": task.workspace_id, "taskId": id });
        if let Some(project) = &task.project_id {
            input["projectId"] = json!(project);
        }
        self.client.call::<Commands, _>("agents:commands", Some(input), Wait::Read, move |app, result| {
            app.dirty = true;
            if let (Some(open), Ok(list)) = (app.open.as_mut().filter(|open| open.id == id), result) {
                open.commands = list.commands;
            }
        });
    }

    pub fn use_command(&mut self, index: usize) {
        let Some(open) = &mut self.open else { return };
        let Some(text) = open.matching_commands().get(index).map(|command| format!("{} ", command.insert_text.trim_end())) else { return };
        if let Some((range, _)) = open.slash() {
            let end = range.start + text.len();
            open.draft.replace_range(range, &text);
            open.draft.set_cursor(end);
            open.commands_closed = true;
        }
    }

    pub fn can_compact(&self, task: &Task) -> bool {
        task.session_id.is_some() && self.agent(&task.agent_id).is_some_and(|agent| agent.supports_compaction)
    }

    pub fn compact(&mut self) {
        let Some(task) = self.open_task().cloned() else { return };
        if !self.can_compact(&task) {
            return self.fail("This agent cannot compact its session.");
        }
        if task.running() || task.compacting() || task.delivery_status == "finalizing" {
            return self.fail("You can compact when this turn ends.");
        }
        let Some(open) = &mut self.open else { return };
        if std::mem::replace(&mut open.compacting, true) {
            return;
        }
        open.context_width = 0;
        self.client.call::<Value, _>("tasks:compact", Some(json!(task.id)), Wait::Ship, move |app, result| {
            if let Some(open) = app.open.as_mut().filter(|open| open.id == task.id) {
                open.compacting = false;
                open.context_width = 0;
            }
            match result {
                Ok(_) => app.say("Context compacted."),
                Err(error) => app.fail(error),
            }
        });
    }

    pub fn step(&mut self, forward: bool, wanted: impl Fn(&Transcript, usize) -> bool) {
        let Some(open) = &mut self.open else { return };
        let count = open.transcript.items.len();
        let first = open.pane.rows.first().map_or(0, |pos| pos.item);
        let last = open.pane.rows.last().map_or(0, |pos| pos.item);
        let found = match open.cursor {
            Some(cursor) if forward => (cursor + 1..count).find(|item| wanted(&open.transcript, *item)),
            Some(cursor) => (0..cursor).rev().find(|item| wanted(&open.transcript, *item)),
            None if forward => (first..count).find(|item| wanted(&open.transcript, *item)),
            None => (0..=last.min(count.saturating_sub(1))).rev().find(|item| wanted(&open.transcript, *item)),
        };
        if let Some(item) = found {
            open.cursor = Some(item);
            open.pane.reveal(&mut open.transcript, item);
        } else if forward {
            open.pane.top = None;
        }
    }

    pub fn toggle(&mut self, item: usize) {
        let Some(open) = &mut self.open else { return };
        if open.transcript.toggle(item) {
            open.rebuild();
        }
    }

    pub fn jump_to_event(&mut self, event: usize) {
        let Some(open) = &mut self.open else { return };
        open.tab = Tab::Output;
        if let Some(item) = open.transcript.item_of(event) {
            open.cursor = Some(item);
            open.pane.jump(&mut open.transcript, item);
        }
    }

    fn show_workspaces(&mut self) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        let current = |id: &str| id == self.world.workspace.id;
        let choices = self.world.workspaces.iter().map(|workspace| {
            let hint = if current(&workspace.id) { "current" } else { "" };
            Choice::new(&clean(&workspace.name), hint, Action::Workspace(workspace.id.clone()))
        });
        let mut picker = Picker::new("Workspace", choices.collect());
        picker.cursor = self.world.workspaces.iter().position(|workspace| current(&workspace.id)).unwrap_or(0);
        self.modal = Some(Modal::Pick(picker));
    }

    pub fn palette(&self) -> Picker {
        let mut choices = vec![Choice::new("New task or session", "Ctrl+N", Action::NewTask), Choice::new("Filter tasks", "/", Action::Filter)];
        if self.can_restart() {
            choices.insert(0, Choice::new("Start the Anvil server", "Ctrl+R", Action::Restart));
        }
        if let Some(task) = self.open_task() {
            let mut add = |label: &str, hint: &str, action| choices.push(Choice::new(label, hint, action));
            if task.running() {
                add("Stop the agent", "Ctrl+X", Action::Stop);
            }
            add("Show output", "1", Action::Tab(Tab::Output));
            if task.crew_pattern.is_some() {
                add("Show the crew", "4", Action::Tab(Tab::Crew));
            }
            add("Show changes", "2", Action::Tab(Tab::Changes));
            add("Show context", "3", Action::Tab(Tab::Context));
            add("Next failed step", "f", Action::Failure(true));
            add("Previous failed step", "F", Action::Failure(false));
            add("Jump to the latest output", "G", Action::Latest);
            add("Jump to the start", "g", Action::Start);
            add("Expand every step", "E", Action::ExpandAll);
            add("Collapse steps", "C", Action::CollapseAll);
            add("Copy the last reply", "Y", Action::CopyReply);
            if status::can_ship(task) {
                add("Ship these changes", "S", Action::Ship);
            }
            if self.can_compact(task) {
                add("Compact the context", "", Action::Compact);
            }
            if task.prompt_queue.as_ref().is_some_and(|queue| !queue.is_empty()) {
                if task.running() && self.steers(task) {
                    add("Send the first queued message now", "", Action::SteerQueued);
                }
                add("Remove the last queued message", "", Action::RemoveQueued);
            }
            if task.settled_at.is_some() {
                add(if task.is_session() { "Unarchive this session" } else { "Unarchive this task" }, "", Action::Unarchive);
            } else if !task.running() && task.status != "pending" {
                add(if task.is_session() { "Archive this session" } else { "Archive this task" }, "", Action::Archive);
            }
        }
        if self.home() {
            for (label, field) in
                [("Choose the provider", AGENT), ("Choose the model", MODEL), ("Choose the effort", EFFORT), ("Choose the workflow", WORKFLOW), ("Choose the project", PROJECT)]
            {
                choices.push(Choice::new(label, "", Action::Field(field)));
            }
        }
        choices.push(Choice::new("Factories", "F3", Action::Factories));
        choices.push(Choice::new("Switch workspace", "F2", Action::Workspaces));
        choices.push(Choice::new("Add a project", "p", Action::AddProject));
        choices.push(Choice::new("Providers and sign-in", "s", Action::Accounts));
        choices.push(Choice::new("Open Anvil in the browser", "", Action::Web));
        choices.push(Choice::new("Show or hide the task list", "Ctrl+B", Action::Sidebar));
        choices.push(Choice::new(if self.theme.dark { "Use light colours" } else { "Use dark colours" }, "", Action::Theme));
        choices.push(Choice::new("Help", "F1", Action::Help));
        choices.push(Choice::new("Quit", "Ctrl+C", Action::Quit));
        for row in &self.rows {
            if let ListRow::Task(id) = row
                && let Some(task) = self.tasks.get(id)
            {
                let hint = if task.is_session() { format!("Session · {}", status::label(task)) } else { status::label(task).into() };
                choices.push(Choice::new(&format!("Open {}", task.title), &hint, Action::Open(id.clone())));
            }
        }
        Picker::new("Commands", choices)
    }

    pub fn run(&mut self, action: Action) {
        self.dirty = true;
        let task = self.open_task().map(|task| task.id.clone());
        match (action, task) {
            (Action::Palette, _) => self.modal = Some(Modal::Pick(self.palette())),
            (Action::Help, _) => self.modal = Some(Modal::Help(0)),
            (Action::NewTask, _) => self.new_task(),
            (Action::AddProject, _) => self.add_project(),
            (Action::Factories, _) if self.factories.shown => {}
            (Action::Factories, _) => self.show_factories(),
            (Action::Factory(choose), _) => self.factory_choose(choose),
            (Action::Pattern(pattern), Some(_)) => self.choose_pattern(pattern),
            (Action::Workspaces, _) => self.show_workspaces(),
            (Action::Field(field), _) => self.pick_field(field),
            (Action::Accounts, _) => self.show_accounts(),
            (Action::Web, _) => {
                let address = self.client.address.clone();
                if accounts::browse(&address) {
                    self.say(format!("Opened {address} in the browser."))
                } else {
                    self.fail(format!("Could not open a browser. The address is {address}"))
                }
            }
            (Action::Restart, _) => self.restart(),
            (Action::Filter, _) => {
                self.focus = Focus::List;
                self.sidebar = true;
                self.filtering = true;
            }
            (Action::Open(id), _) => self.show(&id),
            (Action::Tab(Tab::Crew), Some(_)) if !self.has_crew() => {}
            (Action::Tab(tab), Some(_)) => {
                if let Some(open) = &mut self.open {
                    open.tab = tab;
                }
                self.check_changes();
            }
            (Action::Stop, Some(id)) => {
                if !self.open_task().is_some_and(Task::running) {
                    return;
                }
                if self.stop_armed.is_some_and(|armed| armed.elapsed() < Duration::from_secs(3)) {
                    self.stop_armed = None;
                    self.change("tasks:cancel", json!(id), "Stopping the agent.");
                } else {
                    self.stop_armed = Some(Instant::now());
                    self.say("Press Ctrl+X again to stop the agent.");
                }
            }
            (Action::Compact, Some(_)) => self.compact(),
            (Action::Archive, Some(id)) => self.change("tasks:settle", json!(id), "Archived."),
            (Action::Unarchive, Some(id)) => self.change("tasks:unarchive", json!(id), "Unarchived."),
            (Action::Ship, Some(_)) => self.ship(),
            (Action::Sidebar, _) => {
                self.sidebar = !self.sidebar;
                if !self.sidebar && self.focus == Focus::List && self.open.is_some() {
                    self.focus = Focus::Output;
                }
            }
            (Action::ExpandAll, Some(_)) => {
                if let Some(open) = &mut self.open {
                    open.transcript.open_all();
                    open.rebuild();
                }
            }
            (Action::CollapseAll, Some(_)) => {
                if let Some(open) = &mut self.open {
                    open.transcript.close_all();
                    open.rebuild();
                }
            }
            (Action::Failure(forward), Some(_)) => {
                let before = self.open.as_ref().and_then(|open| open.cursor);
                self.step(forward, Transcript::failed);
                if self.open.as_ref().and_then(|open| open.cursor) == before {
                    self.say("No more failed steps.");
                }
            }
            (Action::Start, Some(_)) => {
                if let Some(open) = &mut self.open {
                    open.pane.top = Some(Pos::default());
                    open.cursor = None;
                }
            }
            (Action::Latest, Some(_)) => self.latest(),
            (Action::CopyReply, Some(_)) => {
                let reply = self.open.as_ref().and_then(|open| {
                    let events = &open.transcript.history.events;
                    events.iter().rfind(|entry| entry.kind == crate::steps::Kind::Message).map(|entry| entry.event.text.to_string())
                });
                match reply {
                    Some(reply) => self.copy(reply),
                    None => self.say("There is no reply to copy yet."),
                }
            }
            (action @ (Action::SteerQueued | Action::RemoveQueued), Some(id)) => {
                let queue = self.open_task().and_then(|task| task.prompt_queue.clone()).unwrap_or_default();
                let steer = action == Action::SteerQueued;
                if let Some(prompt) = if steer { queue.first() } else { queue.last() } {
                    let channel = if steer { "tasks:queue:steer" } else { "tasks:queue:remove" };
                    self.change(channel, json!({ "taskId": id, "id": prompt.id }), "");
                }
            }
            (Action::Theme, _) => {
                self.theme = if self.theme.dark { LIGHT } else { DARK };
                self.syntect = self.syntect.is_some().then(|| Arc::new(self.theme.syntect()));
                self.restyle();
            }
            (Action::Workspace(id), _) if id == self.world.workspace.id => {}
            (Action::Workspace(id), _) => self.client.call::<Snapshot, _>("workspaces:select", Some(json!(id)), Wait::Write, |app, result| match result {
                Ok(snapshot) => app.select_workspace(snapshot),
                Err(error) => app.fail(error),
            }),
            (Action::Set(field, value), _) => {
                self.set_field(field, value);
                self.focus = Focus::Composer;
                if let Some(form) = &mut self.form {
                    form.focus = PROMPT;
                }
            }
            (Action::Quit, _) => self.quit = true,
            (_, None) => {}
        }
    }

    pub fn copy(&mut self, text: String) {
        let count = text.chars().count();
        self.copied = Some(text);
        self.say(format!("Sent {} to the clipboard.", crate::text::plural(count, "character", "characters")));
    }

    pub fn settings(&self) -> &Settings {
        &self.world.settings
    }
}
