use crate::accounts::{self, Accounts};
use crate::app::{Action, App, Click, Connection, Focus, ListRow, Loaded, Modal, Ship, Tab, now};
use crate::context;
use crate::crew;
use crate::factories::Ask;
use crate::folder::Folder;
use crate::form::{AGENT, EFFORT, KIND, MODEL, PROJECT, PROMPT, WORKFLOW};
use crate::picker::Picker;
use crate::protocol::{Agent, Task};
use crate::status::{self, Group, Status};
use crate::steps::Kind;
use crate::text::{age, clean, duration, first_line, plural};
use crate::theme::{Theme, fg};
use crate::view::span;
use crate::wrap::{Spans, clip, truncate, width, wrap};
use ratatui::buffer::Buffer;
use ratatui::layout::{Position, Rect};
use ratatui::style::{Color, Modifier, Style, Stylize};
use ratatui::widgets::StatefulWidgetRef;
use std::time::{Duration, Instant};
use unicode_width::UnicodeWidthStr;
use xai_ratatui_textarea::{TextArea, TextAreaState};

const WIDE: u16 = 100;
const SIDEBAR: u16 = 34;
const CONTENT: u16 = 112;
const SPINNER: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

fn spinner() -> &'static str {
    SPINNER[(now() / 100) as usize % SPINNER.len()]
}

fn put(buffer: &mut Buffer, area: Rect, mut spans: Spans) -> u16 {
    if area.width == 0 || area.height == 0 {
        return 0;
    }
    truncate(&mut spans, area.width as usize);
    let mut x = area.x;
    for span in &spans {
        (x, _) = buffer.set_stringn(x, area.y, &span.content, area.right().saturating_sub(x) as usize, span.style);
    }
    x - area.x
}

fn put_right(buffer: &mut Buffer, area: Rect, spans: Spans) -> u16 {
    let used = (width(&spans) as u16).min(area.width);
    put(buffer, Rect { x: area.right() - used, width: used, ..area }, spans);
    used
}

fn row(area: Rect, offset: u16) -> Rect {
    Rect { y: area.y + offset.min(area.height), height: u16::from(offset < area.height), ..area }
}

fn inset(area: Rect, x: u16, y: u16) -> Rect {
    Rect { x: area.x + x.min(area.width), y: area.y + y.min(area.height), width: area.width.saturating_sub(x * 2), height: area.height.saturating_sub(y * 2) }
}

fn status_mark(task: &Task, theme: &Theme, spin: &'static str) -> (&'static str, Color) {
    match status::status(task) {
        Status::Running => (spin, theme.run.mark),
        Status::NeedsInput => ("?", theme.warn.mark),
        Status::Review => ("◆", theme.review.mark),
        Status::Done => ("✓", theme.ok.mark),
        Status::Failed => ("✗", theme.danger.mark),
        Status::Idle if task.status == "pending" => ("◌", theme.dim),
        Status::Idle => ("○", theme.faint),
    }
}

impl App {
    pub fn draw(&mut self, area: Rect, buffer: &mut Buffer) -> Option<Position> {
        self.clicks.clear();
        self.spinning = false;
        let theme = self.theme;
        if area.width < 30 || area.height < 8 {
            buffer.set_style(area, Style::new().bg(theme.canvas).fg(theme.dim));
            put(buffer, area, vec![span("Make the window larger", Style::new())]);
            theme.finish(buffer, self.level);
            return None;
        }
        buffer.set_style(area, Style::new().bg(theme.canvas).fg(theme.fg));
        self.wide = area.width >= WIDE;
        let list_only = !self.wide && self.online() && self.focus == Focus::List;
        let side = match (self.wide, self.sidebar) {
            _ if list_only => area.width,
            (true, shown) if shown || self.focus == Focus::List => SIDEBAR + u16::from(area.width >= 160) * 6,
            _ => 0,
        };
        if side > 0 {
            self.draw_list(Rect { width: side, ..area }, buffer);
        }
        let main = Rect { x: area.x + side, width: area.width - side, ..area };
        let mut cursor = None;
        if main.width > 0 {
            cursor = if self.factories.shown {
                self.draw_factories(main, buffer);
                None
            } else if self.open.is_some() {
                self.draw_task(main, buffer)
            } else if self.home() {
                self.draw_home(main, buffer)
            } else {
                self.draw_welcome(main, buffer)
            };
        }
        if self.modal.is_some() {
            shade(buffer, area, &theme);
            cursor = self.draw_modal(area, buffer);
        }
        theme.finish(buffer, self.level);
        cursor
    }

    fn draw_list(&mut self, area: Rect, buffer: &mut Buffer) {
        let theme = self.theme;
        buffer.set_style(area, Style::new().bg(theme.void));
        self.clicks.push((area, Click::Focus(Focus::List)));
        let inner = inset(area, 1, 1);
        let head = row(inner, 0);
        let waiting = self.tasks.values().filter(|task| status::group(task) == Group::NeedsYou).count();
        put(
            buffer,
            head,
            vec![span("▟▙ ", fg(theme.accent)), span("Anvil", fg(theme.fg).bold()), span(format!("  {}", self.world.workspace.name), fg(theme.soft)), span(" ▾", fg(theme.faint))],
        );
        self.clicks.push((head, Click::Run(Action::Workspaces)));
        if waiting > 0 {
            put_right(buffer, head, vec![span(format!("{waiting} need{} you ", if waiting == 1 { "s" } else { "" }), fg(theme.review.text))]);
        }
        let search = row(inner, 2);
        self.clicks.push((search, Click::Run(Action::Filter)));
        if self.filtering || !self.filter.is_empty() {
            buffer.set_style(search, Style::new().bg(theme.hover));
            let caret = if self.filtering { "▏" } else { "" };
            put(buffer, search, vec![span(" / ", fg(theme.accent)), span(format!("{}{caret}", self.filter), fg(theme.fg))]);
        } else {
            put(buffer, search, vec![span(" / Filter", fg(theme.faint))]);
            put_right(buffer, search, vec![span("Ctrl+N new ", fg(theme.faint))]);
        }
        let foot = 2;
        let list = Rect { y: inner.y + 4, height: inner.height.saturating_sub(4 + foot), ..inner };
        self.list_height = list.height as usize;
        self.list_scroll = self.list_scroll.min(self.rows.len().saturating_sub(self.list_height));
        let spin = spinner();
        let time = now();
        if self.rows.is_empty() {
            let text = match self.connection {
                Connection::Online if !self.filter.is_empty() => "Nothing matches.",
                Connection::Online => "No sessions or tasks yet.",
                _ => "",
            };
            put(buffer, row(list, 0), vec![span(format!(" {text}"), fg(theme.dim))]);
        }
        for (offset, list_row) in self.rows.iter().skip(self.list_scroll).take(list.height as usize).enumerate() {
            let line = row(list, offset as u16);
            match list_row {
                ListRow::Gap => {}
                ListRow::Section(title, count) => {
                    put(buffer, line, vec![span(format!(" {title}"), fg(theme.fg).bold()), span(format!("  {count}"), fg(theme.faint))]);
                }
                ListRow::Header(group, count) => {
                    let mut spans = vec![span(format!(" {}", group.label()), fg(theme.dim).bold()), span(format!("  {count}"), fg(theme.faint))];
                    if *group == Group::Archived && !self.archived && self.filter.is_empty() {
                        spans.push(span("  press a", fg(theme.faint)));
                    }
                    put(buffer, line, spans);
                }
                ListRow::Task(id) => {
                    let Some(task) = self.tasks.get(id) else { continue };
                    self.clicks.push((line, Click::Run(Action::Open(id.clone()))));
                    let current = self.open.as_ref().is_some_and(|open| open.id == *id);
                    let cursor = self.focus == Focus::List && self.list_cursor.as_ref() == Some(id);
                    if cursor || current {
                        buffer.set_style(line, Style::new().bg(if cursor { theme.selected } else { theme.overlay }));
                    }
                    if cursor {
                        put(buffer, line, vec![span("▎", fg(theme.accent))]);
                    }
                    let (glyph, tone) = status_mark(task, &theme, spin);
                    self.spinning |= glyph == spin;
                    let time = if task.running() { duration_short(task.working_ms(time)) } else { age(time - task.activity_at()) };
                    let used = put_right(buffer, line, vec![span(format!(" {time} "), fg(theme.faint))]);
                    let waits = status::group(task) == Group::NeedsYou;
                    let mut spans = vec![span(format!("{glyph} "), fg(tone).bold())];
                    if self.nested(task) {
                        spans.insert(0, span("  ↳ ", fg(theme.faint)));
                    }
                    spans.push(span(task.title.to_string(), fg(if waits || current || cursor { theme.fg } else { theme.soft })));
                    let room = line.width.saturating_sub(used + 1) as usize;
                    let children = if task.is_session() { self.children(id) } else { 0 };
                    let about = if children > 0 { format!("  {}", plural(children, "task", "tasks")) } else { String::new() };
                    if width(&spans) + about.width() <= room {
                        spans.push(span(about, fg(theme.faint)));
                    }
                    if let Some(project) = self.project(task.project_id.as_deref()).filter(|project| !self.nested(task) && width(&spans) + project.name.width() + 2 <= room) {
                        spans.push(span(format!("  {}", project.name), fg(theme.faint)));
                    }
                    put(buffer, Rect { x: line.x + 1, width: line.width.saturating_sub(used + 1), ..line }, spans);
                }
            }
        }
        let line = row(inner, inner.height.saturating_sub(1));
        let spans = match &self.connection {
            Connection::Connecting => vec![span(" ◌ Connecting", fg(theme.dim))],
            Connection::Online => vec![span(" ● ", fg(theme.ok.mark)), span(address(&self.client.address), fg(theme.faint))],
            Connection::Offline { .. } => vec![span(" ✗ ", fg(theme.danger.mark)), span("Not connected · retrying", fg(theme.danger.text))],
        };
        put(buffer, line, spans);
        if self.open.is_none() || !self.wide {
            self.draw_hints(line, buffer, true);
        }
    }

    fn draw_welcome(&mut self, area: Rect, buffer: &mut Buffer) -> Option<Position> {
        let theme = self.theme;
        let room = area.width.saturating_sub(4).min(64);
        let mut lines: Vec<Spans> = vec![vec![span("▟█▙", fg(theme.accent)), span("  Anvil", fg(theme.fg).bold())], Spans::new()];
        let mut clicks = Vec::new();
        let text = |text: &str, color: Color, lines: &mut Vec<Spans>| lines.extend(wrap(vec![span(text.to_string(), fg(color))], room as usize, &[]));
        match &self.connection {
            Connection::Connecting => text("Connecting…", theme.dim, &mut lines),
            Connection::Offline { reason, .. } => {
                text(reason, theme.danger.text, &mut lines);
                lines.push(Spans::new());
                if self.starting {
                    text("Starting the Anvil server…", theme.dim, &mut lines);
                } else if self.can_restart() {
                    clicks.push((lines.len(), Action::Restart));
                    lines.push(vec![span("Ctrl+R  ", fg(theme.fg)), span("start the Anvil server again", fg(theme.dim))]);
                } else if crate::address::is_local(&self.client.address) {
                    text("Start that server, or run anvil-tui without --server to use the one on this computer.", theme.dim, &mut lines);
                } else {
                    text("Check that the address is right and that this device is on the same Tailscale network.", theme.dim, &mut lines);
                }
                text("Trying again on its own.", theme.faint, &mut lines);
            }
            Connection::Online => text("This Anvil server offers no agents.", theme.dim, &mut lines),
        }
        let top = area.y + area.height.saturating_sub(lines.len() as u16) / 2;
        let left = area.x + (area.width - room) / 2;
        for (index, line) in lines.into_iter().enumerate() {
            let y = top + index as u16;
            if y < area.bottom() {
                put(buffer, Rect { x: left, y, width: room, height: 1 }, line);
            }
        }
        for (index, action) in clicks {
            let y = top + index as u16;
            if y < area.bottom() {
                self.clicks.push((Rect { x: left, y, width: room, height: 1 }, Click::Run(action)));
            }
        }
        if self.toast.is_some() {
            self.draw_hints(inset(row(area, area.height - 1), 2, 0), buffer, false);
        }
        None
    }

    fn draw_task(&mut self, area: Rect, buffer: &mut Buffer) -> Option<Position> {
        let margin = if area.width > 90 { 2 } else { 1 };
        let content = area.width.saturating_sub(margin * 2).min(CONTENT);
        let column = Rect { x: area.x + (area.width - content) / 2, width: content, ..area };
        let task = self.open_task()?.clone();
        let roomy = area.height >= 30;
        let top = u16::from(roomy);
        self.draw_header(&task, row(column, top), buffer);
        self.draw_strip(&task, row(column, top + 1), buffer);
        let sticky = row(column, top * 2 + 2);
        let foot = self.composer_height(&task, column.width, area.height);
        let body_top = top * 2 + 3;
        let body = Rect { y: area.y + body_top, height: area.height.saturating_sub(body_top + foot + 1), ..column };
        let spin = spinner();
        self.clicks.push((body, Click::Focus(Focus::Output)));
        self.draw_body(&task, body, buffer, spin);
        self.draw_sticky(sticky, buffer);
        let composer = Rect { y: body.bottom(), height: foot, ..column };
        let cursor = self.draw_composer(&task, composer, body, buffer);
        self.draw_hints(row(column, area.height - 1), buffer, false);
        cursor.filter(|_| self.focus == Focus::Composer)
    }

    fn draw_header(&mut self, task: &Task, area: Rect, buffer: &mut Buffer) {
        let theme = self.theme;
        let tab = self.open.as_ref().map_or(Tab::Output, |open| open.tab);
        let mut x = area.right();
        let tabs = [(Tab::Context, "Context"), (Tab::Changes, "Changes"), (Tab::Crew, "Crew"), (Tab::Output, "Output")];
        for (value, label) in tabs.into_iter().filter(|(value, _)| *value != Tab::Crew || task.crew_pattern.is_some()) {
            let label = format!(" {label} ");
            x = x.saturating_sub(label.len() as u16);
            let place = Rect { x, width: label.len() as u16, ..area };
            let style = if value == tab { fg(theme.fg).bg(theme.selected).bold() } else { fg(theme.dim) };
            put(buffer, place, vec![span(label, style)]);
            self.clicks.push((place, Click::Run(Action::Tab(value))));
        }
        let spin = spinner();
        let (glyph, tone) = status_mark(task, &theme, spin);
        self.spinning |= glyph == spin;
        let label = if self.shipping.contains(&task.id) { "Shipping" } else { status::label(task) };
        let state = vec![span(format!("  {glyph} "), fg(tone).bold()), span(label, fg(theme.dim))];
        let room = x.saturating_sub(area.x + 1) as usize;
        let title_room = room.saturating_sub(width(&state));
        let mut title = Spans::new();
        if task.is_session() {
            title.push(span("Session  ", fg(theme.accent)));
        }
        if let Some(project) = self.project(task.project_id.as_deref()).filter(|project| project.name.width() + task.title.width() + 3 <= title_room) {
            title.push(span(format!("{} / ", project.name), fg(theme.dim)));
        }
        title.push(span(task.title.to_string(), fg(theme.fg).bold()));
        truncate(&mut title, title_room);
        title.extend(state);
        put(buffer, Rect { width: room as u16, ..area }, title);
    }

    fn draw_strip(&mut self, task: &Task, area: Rect, buffer: &mut Buffer) {
        let theme = self.theme;
        let mut right = area;
        if let Some(percent) = context::percent(task) {
            let error = task.context_compaction_error.is_some();
            let mut spans = context::gauge(percent, 12, &self.world.settings, error, &theme);
            spans.push(span(if task.compacting() { " compacting".into() } else { format!(" {percent:.0}%") }, fg(theme.dim)));
            let used = put_right(buffer, area, spans);
            right = Rect { x: area.right() - used, width: used, ..area };
            self.clicks.push((right, Click::Run(Action::Tab(Tab::Context))));
        } else {
            right.x = area.right();
        }
        let Some(open) = &self.open else { return };
        let room = (right.x - area.x).saturating_sub(2);
        let mut x = area.x + put(buffer, Rect { width: room, ..area }, vec![span(task.agent_label.to_string(), fg(theme.soft)), span("  ", Style::new())]);
        let strip = open.transcript.strip();
        let end = area.x + room;
        let count = strip.steps.len();
        let ends = if task.running() { now() } else { task.ended_at.unwrap_or(strip.started) };
        let mut facts = plural(count, "step", "steps");
        if strip.started > 0 && ends > strip.started {
            facts += &format!(" · {}", duration(ends - strip.started));
        }
        if task.files_changed > 0 {
            facts += &format!(" · {}", plural(task.files_changed as usize, "file", "files"));
        }
        if count > 0 {
            let selected = open.cursor.and_then(|cursor| open.transcript.items.get(cursor)).and_then(|item| item.head());
            let cells = end.saturating_sub(x + facts.width() as u16 + 2).min(64) as usize;
            let cells = count.min(cells);
            for cell in 0..cells {
                let steps = &strip.steps[cell * count / cells..((cell + 1) * count / cells).max(cell * count / cells + 1)];
                let chosen = steps.iter().any(|(event, ..)| Some(*event) == selected);
                let (event, kind, failed) = *steps.iter().max_by_key(|(_, kind, failed)| (*failed, mark(*kind))).unwrap_or(&steps[0]);
                let failures = steps.iter().filter(|(.., failed)| *failed).count();
                let live = task.running() && cell + 1 == cells;
                let (glyph, color) = match mark(kind) {
                    _ if failed => (if self.level.has_color() { "█" } else { "×" }, theme.danger.mark),
                    4 => ("█", theme.soft),
                    3 => ("▆", theme.dim),
                    2 => ("▄", theme.faint),
                    1 => ("▃", theme.faint),
                    _ => ("▁", theme.faint),
                };
                let color = if live && !failed { theme.run.mark } else { color };
                let mut style = fg(color);
                let mut glyph = glyph;
                if failed && failures < steps.len() && self.level.has_color() {
                    glyph = ["▁", "▂", "▃", "▄", "▅", "▆", "▇"][(failures * 8 / steps.len()).min(6)];
                    style = style.bg(theme.faint);
                }
                if chosen {
                    style = style.bg(theme.selected).fg(theme.accent);
                }
                put(buffer, Rect { x, width: 1, ..area }, vec![span(glyph, style)]);
                self.clicks.push((Rect { x, width: 1, ..area }, Click::Step(event)));
                x += 1;
            }
            x += 2;
        }
        let mut facts = vec![span(facts, fg(theme.dim))];
        if let Some(entry) = open.cursor.and_then(|cursor| open.transcript.items.get(cursor)).and_then(|item| item.rows().first())
            && open.tab == Tab::Output
        {
            let failed = entry.failed(&open.transcript.history.events);
            let entry = &open.transcript.history.events[entry.head];
            if entry.kind.is_step() {
                facts.push(span(format!("  {}", crate::transcript::step_name(entry, failed, &task.cwd)), fg(theme.faint)));
            }
        }
        if x < end {
            put(buffer, Rect { x, width: end - x, ..area }, facts);
        }
    }

    fn draw_sticky(&mut self, area: Rect, buffer: &mut Buffer) {
        let theme = self.theme;
        let Some(open) = &self.open else { return };
        if open.tab == Tab::Changes {
            if let Loaded::Ready(changes) = &open.changes
                && let Some(first) = open.changes_pane.rows.first()
                && !changes.is_file(first.item)
                && let Some(file) = changes.file_at(first.item)
            {
                buffer.set_style(area, Style::new().bg(theme.overlay));
                put(buffer, area, vec![span("  ", Style::new()), span(changes.files[file].path.clone(), fg(theme.soft))]);
            }
            return;
        }
        let Some(first) = open.pane.rows.first().filter(|_| open.tab == Tab::Output) else { return };
        let Some(turn) = open.transcript.turn_before(first.item).filter(|turn| *turn < first.item || first.line > 0) else { return };
        let text = first_line(open.transcript.turn_text(turn).trim_start());
        buffer.set_style(Rect { x: area.x + 1, width: area.width.saturating_sub(1), ..area }, Style::new().bg(theme.raised));
        put(buffer, area, vec![span("┃ ", fg(theme.accent)), span(text.to_string(), fg(theme.dim))]);
        self.clicks.push((area, Click::Turn(turn)));
    }

    fn draw_body(&mut self, task: &Task, area: Rect, buffer: &mut Buffer, spin: &'static str) {
        let theme = self.theme;
        let settings = self.world.settings.clone();
        let can_compact = self.can_compact(task);
        let connected = self.online();
        let Some(open) = &mut self.open else { return };
        let message = |text: &str, color: Color, buffer: &mut Buffer| {
            put(buffer, row(area, 1), vec![span(format!("  {text}"), fg(color))]);
        };
        match open.tab {
            Tab::Output => {
                let cursor = open.cursor.filter(|_| self.focus == Focus::Output);
                open.pane.draw(&mut open.transcript, buffer, area, &theme, cursor, spin);
                if !open.transcript.history.loaded && connected {
                    let last = open.pane.rows.len() as u16;
                    put(buffer, row(area, last + 1), vec![span("  Loading the output…", fg(theme.faint))]);
                }
                if open.pane.top.is_some() {
                    let label = " ↓ Latest ";
                    let place = Rect { x: area.right().saturating_sub(label.width() as u16), y: area.bottom().saturating_sub(1), width: label.width() as u16, height: 1 };
                    put(buffer, place, vec![span(label, fg(theme.soft).bg(theme.hover))]);
                    self.clicks.push((place, Click::Run(Action::Latest)));
                }
            }
            Tab::Changes => match &mut open.changes {
                Loaded::Ready(changes) if changes.files.is_empty() => message("No changes.", theme.dim, buffer),
                Loaded::Ready(changes) => open.changes_pane.draw(changes, buffer, area, &theme, None, spin),
                Loaded::Loading => message("Loading the changes…", theme.dim, buffer),
                Loaded::Failed(error) => message(&format!("Could not load the changes: {error}"), theme.danger.text, buffer),
                Loaded::Not if task.running() => message("Changes show here when the task saves its work.", theme.dim, buffer),
                Loaded::Not => message("This task has no changes to show.", theme.dim, buffer),
            },
            Tab::Crew => {
                let facts = crew::Facts { task, agents: &self.agents, events: &open.transcript.history.events, theme: &theme, spin };
                match &open.crew.state {
                    Loaded::Ready(_) => {
                        self.spinning |= open.crew.build(&facts, area.width as usize);
                        open.crew.cards.draw(buffer, area, &theme, self.focus == Focus::Output, spin);
                    }
                    Loaded::Failed(error) => message(&format!("Could not load the crew: {error}"), theme.danger.text, buffer),
                    _ => message("Loading the crew…", theme.dim, buffer),
                }
            }
            Tab::Context => {
                let stale = open.context_at.is_none_or(|at| at.elapsed() > Duration::from_secs(1));
                if open.context_width != area.width && (stale || open.context.is_empty()) {
                    let facts = context::Facts {
                        task,
                        settings: &settings,
                        events: &open.transcript.history.events,
                        complete: !open.transcript.history.has_older,
                        can_compact,
                        busy: open.compacting,
                    };
                    open.context = context::lines(&facts, &theme, area.width as usize);
                    open.context_width = area.width;
                    open.context_at = Some(Instant::now());
                } else if open.context_width != area.width {
                    self.spinning = true;
                }
                open.context_pane.draw(&mut open.context, buffer, area, &theme, None, spin);
            }
        }
    }

    fn gate_panel(&self, task: &Task) -> bool {
        status::gate(task).is_some_and(|gate| gate.approval) && self.open.as_ref().is_some_and(|open| !open.revising)
    }

    fn composer_height(&self, task: &Task, width: u16, height: u16) -> u16 {
        let Some(open) = &self.open else { return 0 };
        let pad = 2 * u16::from(height >= 30);
        let queue = task.prompt_queue.as_ref().map_or(0, |queue| queue.len().min(3)) as u16;
        if self.gate_panel(task) {
            return 4 + pad / 2 + queue;
        }
        let lines = open.draft.desired_height(width.saturating_sub(4)).clamp(1, (height / 4).max(2));
        lines + 2 + pad + queue
    }

    fn draw_composer(&mut self, task: &Task, area: Rect, body: Rect, buffer: &mut Buffer) -> Option<Position> {
        let theme = self.theme;
        let focused = self.focus == Focus::Composer;
        let gate = status::gate(task);
        let panel = self.gate_panel(task);
        let mut area = Rect { y: area.y + 1, height: area.height.saturating_sub(1), ..area };
        for prompt in task.prompt_queue.iter().flatten().take(3) {
            put(buffer, row(area, 0), vec![span("  ↳ Queued  ", fg(theme.run.text)), span(first_line(&prompt.message).to_string(), fg(theme.dim))]);
            area = Rect { y: area.y + 1, height: area.height.saturating_sub(1), ..area };
        }
        let bar = match () {
            _ if gate.is_some() => theme.warn.mark,
            _ if focused => theme.accent,
            _ => theme.line_strong,
        };
        buffer.set_style(Rect { x: area.x + 1, width: area.width.saturating_sub(1), ..area }, Style::new().bg(theme.raised));
        for y in area.y..area.bottom() {
            put(buffer, Rect { y, height: 1, ..area }, vec![span("┃", fg(bar))]);
        }
        let pad = u16::from(area.height >= 4);
        let inner = Rect { x: area.x + 2, y: area.y + pad, width: area.width.saturating_sub(4), height: area.height - pad };
        let foot = row(inner, inner.height.saturating_sub(1));
        if panel {
            let name = task.factory_run.as_ref().and_then(|run| run.name.as_deref()).unwrap_or("");
            put(
                buffer,
                row(inner, 0),
                vec![span("? ", fg(theme.warn.mark).bold()), span("The agent waits for your approval", fg(theme.fg).bold()), span(format!("  {name}"), fg(theme.faint))],
            );
            let choice = self.open.as_ref().map_or(0, |open| open.gate_choice);
            let mut x = foot.x;
            for (index, label) in ["1 Approve", "2 Request changes", "3 Stop"].iter().enumerate() {
                let label = format!(" {label} ");
                let place = Rect { x, width: (label.len() as u16).min(foot.right().saturating_sub(x)), ..foot };
                let style = if focused && index == choice { fg(theme.fg).bg(theme.selected).bold() } else { fg(theme.soft).bg(theme.hover) };
                put(buffer, place, vec![span(label, style)]);
                self.clicks.push((place, Click::Gate(index)));
                x = (x + place.width + 1).min(foot.right());
            }
            return None;
        }
        let blocked = if gate.is_some() { None } else { self.blocked() };
        let running = self.target().is_some_and(Task::running);
        let steers = self.target().is_some_and(|task| self.steers(task));
        let session = self.target().is_some_and(|target| target.id != task.id);
        let placeholder = match (&gate, blocked) {
            (Some(gate), _) if gate.approval => "Say what should change…",
            (Some(_), _) => "Answer the question…",
            _ if self.open.as_ref().is_some_and(|open| open.crew.answering.is_some()) => "Your answer…",
            (_, Some(reason)) => reason,
            _ if session => "Message the main session about this task…",
            _ if task.is_session() && running => "Message this session while it works…",
            _ if task.is_session() => "Message this session…",
            _ if running => "Message this task while it runs…",
            _ => "Follow up…",
        };
        let send = match () {
            _ if gate.is_some() => "Enter send",
            _ if running && steers => "Enter steer · Alt+Enter queue",
            _ if running => "Enter queue",
            _ => "Enter send",
        };
        let mut about = vec![span(task.agent_label.to_string(), fg(theme.soft))];
        for part in [task.model.as_deref(), task.reasoning_effort.as_deref()].into_iter().flatten().filter(|part| !part.is_empty()) {
            about.push(span(format!(" · {}", crate::text::clean(part)), fg(theme.faint)));
        }
        let open = self.open.as_mut()?;
        let send = if open.sending { "Sending…" } else { send };
        let used = put_right(buffer, foot, vec![span(send, fg(theme.faint))]);
        put(buffer, Rect { width: foot.width.saturating_sub(used + 2), ..foot }, about);
        let text = Rect { height: inner.height.saturating_sub(1 + pad), ..inner };
        self.clicks.push((text, Click::Focus(Focus::Composer)));
        let cursor = draw_text(&open.draft, &mut open.draft_state, text, placeholder, buffer, &theme);
        self.draw_commands(Rect { y: body.y, height: area.y - body.y, ..area }, buffer);
        cursor
    }

    fn draw_commands(&mut self, above: Rect, buffer: &mut Buffer) {
        let theme = self.theme;
        let Some(open) = self.open.as_ref().filter(|_| self.focus == Focus::Composer) else { return };
        let commands = open.matching_commands();
        let height = commands.len().min(8).min(above.height as usize);
        if height == 0 {
            return;
        }
        let area = Rect { y: above.bottom() - height as u16, height: height as u16, ..above };
        ratatui::widgets::Widget::render(ratatui::widgets::Clear, area, buffer);
        buffer.set_style(area, Style::new().bg(theme.overlay).fg(theme.fg));
        let skip = (open.command + 1).saturating_sub(height);
        let label = commands.iter().map(|command| command.name.width()).max().unwrap_or(0).min(28);
        let mut clicks = Vec::new();
        for (index, command) in commands.iter().enumerate().skip(skip).take(height) {
            let line = row(area, (index - skip) as u16);
            if index == open.command {
                buffer.set_style(line, Style::new().bg(theme.selected));
            }
            let name = clip(&command.name, label);
            let gap = " ".repeat(label - name.width() + 2);
            put(buffer, line, vec![span(format!("  {name}{gap}"), fg(theme.fg)), span(first_line(&command.description).to_string(), fg(theme.dim))]);
            clicks.push((line, Click::Command(index)));
        }
        self.clicks.extend(clicks);
    }

    fn draw_hints(&mut self, area: Rect, buffer: &mut Buffer, list: bool) {
        let theme = self.theme;
        if list && self.wide {
            return;
        }
        let toast = self.toast.as_ref().map(|(text, failed, _)| {
            vec![span(if *failed { "✗ " } else { "  " }, fg(theme.danger.mark)), span(text.clone(), fg(if *failed { theme.danger.text } else { theme.soft }))]
        });
        let offline = matches!(self.connection, Connection::Offline { .. }) && !list;
        if let Some(spans) = toast {
            if list {
                buffer.set_style(area, Style::new().bg(theme.void));
                for x in area.x..area.right() {
                    buffer[(x, area.y)].set_symbol(" ");
                }
            }
            put(buffer, area, spans);
            return;
        }
        let hints: &[(&str, &str)] = match (self.focus, self.open.as_ref().map(|open| open.tab)) {
            _ if !list && self.factories.shown && self.focus != Focus::List => match (self.factories.open.is_some(), self.factories.draft) {
                (true, true) => &[("j/k", "move"), ("Enter", "change"), ("Esc", "leave")],
                (true, _) => &[("Enter", "change"), ("a", "activate"), ("c", "duplicate"), ("D", "delete"), ("Esc", "back")],
                _ => &[("Enter", "open"), ("n", "new"), ("g", "generate"), ("a", "activate"), ("c", "duplicate"), ("D", "delete")],
            },
            _ if list => &[("Enter", "open"), ("n", "new"), ("w", "workspace"), ("?", "help")],
            (Focus::Composer, None) => &[("Tab", "options"), ("Esc", "list"), ("F2", "workspace"), ("Ctrl+P", "commands"), ("F1", "help")],
            (Focus::Output, Some(Tab::Output)) => &[("j/k", "steps"), ("Enter", "expand"), ("f", "failures"), ("y", "copy"), ("Tab", "write"), ("Esc", "tasks")],
            (Focus::Output, Some(Tab::Crew)) => &[("j/k", "move"), ("Enter", "choose"), ("b", "send findings"), ("x", "dismiss"), ("Esc", "tasks")],
            (Focus::Output, Some(Tab::Changes)) => &[("j/k", "scroll"), ("f/F", "files"), ("S", "ship"), ("1", "output"), ("Esc", "tasks")],
            (Focus::Output, _) => &[("j/k", "scroll"), ("c", "compact"), ("1", "output"), ("Esc", "tasks")],
            (Focus::List, _) => &[("Enter", "open"), ("/", "filter"), ("w", "workspace"), ("a", "archived"), ("Esc", "back")],
            _ => &[("Tab", "steps"), ("Ctrl+O", "views"), ("Ctrl+P", "commands"), ("F1", "help")],
        };
        let mut spans = Spans::new();
        for (key, label) in hints {
            spans.push(span(format!("{}{key} ", if spans.is_empty() { "" } else { "   " }), fg(theme.dim)));
            spans.push(span(*label, fg(theme.faint)));
        }
        let used = if width(&spans) as u16 + 4 <= area.width { put_right(buffer, area, spans) } else { 0 };
        if offline {
            let text = match &self.connection {
                Connection::Offline { .. } if self.starting => "Starting the Anvil server…".into(),
                Connection::Offline { .. } if self.can_restart() => "✗ Not connected. Ctrl+R starts the server.".into(),
                Connection::Offline { until, .. } => format!("✗ Not connected. Trying again in {}s.", until.saturating_duration_since(Instant::now()).as_secs() + 1),
                _ => String::new(),
            };
            put(buffer, Rect { width: area.width.saturating_sub(used + 2), ..area }, vec![span(text, fg(theme.danger.text))]);
        }
    }

    fn draw_chips(&mut self, line: Rect, chips: Vec<(usize, String, Color)>, buffer: &mut Buffer) {
        let theme = self.theme;
        let focus = self.form.as_ref().map(|form| form.focus).filter(|_| self.focus == Focus::Composer);
        let mut x = line.x;
        for (field, value, tone) in chips {
            let style = if focus == Some(field) { fg(theme.fg).bg(theme.selected).bold() } else { fg(tone).bg(theme.hover) };
            let place = Rect { x, width: line.right().saturating_sub(x), ..line };
            let used = put(buffer, place, vec![span(format!(" {} ", clean(&value)), style)]);
            self.clicks.push((Rect { width: used, ..place }, Click::Field(field)));
            x = (x + used + 1).min(line.right());
        }
    }

    fn draw_home(&mut self, area: Rect, buffer: &mut Buffer) -> Option<Position> {
        let theme = self.theme;
        let form = self.form.as_ref()?;
        let room = area.width.saturating_sub(4).min(80);
        let roomy = area.height >= 16;
        let pad = u16::from(roomy);
        let lines = form.prompt.desired_height(room.saturating_sub(4)).clamp(1 + 2 * pad, (area.height / 3).max(3));
        let height = lines + 2 * pad + 1;
        let offer =
            self.here().filter(|(_, repository)| *repository && !matches!(form.models, Loaded::Failed(_))).map(|(path, _)| path.rsplit('/').next().unwrap_or(path).to_string());
        let total = height + 4 + 3 * pad + 2 * u16::from(offer.is_some());
        let left = area.x + (area.width - room) / 2;
        let top = area.y + area.height.saturating_sub(total + 1) * 2 / 5;
        let page = Rect { x: left, y: top, width: room, height: area.bottom().saturating_sub(top + 1) };
        if roomy {
            let head = row(page, 0);
            let used = put(
                buffer,
                head,
                vec![
                    span("▟█▙", fg(theme.accent)),
                    span("  Anvil", fg(theme.fg).bold()),
                    span(format!("  {}", self.world.workspace.name), fg(theme.soft)),
                    span(" ▾", fg(theme.faint)),
                ],
            );
            self.clicks.push((Rect { width: used, ..head }, Click::Run(Action::Workspaces)));
        }
        let place = Rect { y: page.y + 2 * pad, height, ..page }.intersection(page);
        let writing = self.focus == Focus::Composer;
        let bar = if writing && form.focus == PROMPT { theme.accent } else { theme.line_strong };
        buffer.set_style(Rect { x: place.x + 1, width: place.width - 1, ..place }, Style::new().bg(theme.raised));
        for y in place.y..place.bottom() {
            put(buffer, Rect { y, height: 1, ..place }, vec![span("┃", fg(bar))]);
        }
        let agent = self.agent(&form.agent).map_or(String::new(), |agent| agent.label.to_string());
        let (model, tone) = match &form.models {
            Loaded::Ready(_) if !form.model.is_empty() => (form.model_name(), theme.soft),
            Loaded::Ready(_) => ("Choose a model".into(), theme.dim),
            Loaded::Failed(_) => ("No models".into(), theme.danger.text),
            _ => ("Loading models…".into(), theme.dim),
        };
        let mut about = vec![(AGENT, agent, theme.soft), (MODEL, model, tone)];
        if !form.efforts().is_empty() {
            about.push((EFFORT, format!("{} effort", form.effort.as_deref().unwrap_or("default")), theme.soft));
        }
        let project = self.project(form.project.as_deref()).map(|project| project.name.to_string());
        let kind = if form.session { "Session" } else { "Task" };
        let failed = matches!(form.models, Loaded::Failed(_));
        let mut place_chips = vec![(KIND, kind.to_string(), theme.soft)];
        let workflow = self.workflow();
        if self.modern() {
            let label = match (form.session, form.workflow.as_deref()) {
                (true, None | Some("auto")) => "Auto".into(),
                (true, Some("chat")) => "Chat".into(),
                _ => workflow.map_or("Single agent".into(), |option| option.label.to_string()),
            };
            place_chips.push((WORKFLOW, label, theme.soft));
        }
        place_chips.push((PROJECT, project.unwrap_or("No project".into()), theme.soft));
        let placeholder = if form.session { "What should this session work towards?" } else { "What should the agent do?" };
        let note = match (&form.error, &form.models) {
            (Some(error), _) => vec![span(format!("✗ {}", first_line(error)), fg(theme.danger.text))],
            _ if form.sending => vec![span("Starting…", fg(theme.dim))],
            (_, Loaded::Failed(error)) => vec![span(format!("✗ {}", first_line(error)), fg(theme.danger.text))],
            _ if writing && form.focus != PROMPT => {
                let name = ["Provider", "Model", "Effort", "Task or session", "Workflow", "Project"][form.focus];
                vec![span(name, fg(theme.soft)), span("   ←/→ change · Enter list · Esc back to the message", fg(theme.faint))]
            }
            _ if workflow.is_some_and(|option| option.kind != "agent") && !(form.session && form.workflow.as_deref().is_none_or(|id| id == "auto")) => {
                let option = workflow.map(|option| (first_line(&option.description).to_string(), option.seat.as_ref()));
                let (about, seat) = option.unwrap_or_default();
                let builder = seat.and_then(|seat| Some(format!("Builds with {}. ", self.agent(&seat.agent_id)?.label)));
                vec![span(format!("{}{about}", builder.unwrap_or_default()), fg(theme.faint))]
            }
            _ if form.session && form.workflow.as_deref() == Some("chat") => vec![span("Answers in this chat without choosing a factory.", fg(theme.faint))],
            _ if form.session => vec![span("A session is an ongoing chat that can start its own tasks.", fg(theme.faint))],
            _ if form.project.is_none() => vec![span("Runs without a project folder.", fg(theme.faint))],
            _ => vec![span("Enter start · Ctrl+J new line", fg(theme.faint))],
        };
        let inner = Rect { x: place.x + 2, width: place.width.saturating_sub(4), ..place };
        self.draw_chips(row(inner, height - 1), about, buffer);
        let below = Rect { y: place.bottom(), height: page.bottom().saturating_sub(place.bottom()), ..page };
        self.draw_chips(row(below, pad), place_chips, buffer);
        put(buffer, row(below, 1 + 2 * pad), note);
        if failed {
            let line = row(below, 2 + 2 * pad);
            let used = put(buffer, line, vec![span("Sign in under Providers", fg(theme.fg)), span("   Enter on the model, or click here", fg(theme.faint))]);
            self.clicks.push((Rect { width: used, ..line }, Click::Run(Action::Accounts)));
        }
        if let Some(name) = offer {
            let line = row(below, 3 + 2 * pad);
            let used = put(buffer, line, vec![span("+ ", fg(theme.accent)), span(format!("add {name} as a project"), fg(theme.dim))]);
            self.clicks.push((Rect { width: used, ..line }, Click::Run(Action::AddProject)));
        }
        self.draw_hints(inset(row(area, area.height - 1), 2, 0), buffer, false);
        let text = Rect { y: inner.y + pad, height: lines, ..inner }.intersection(place);
        self.clicks.push((text, Click::Field(PROMPT)));
        let form = self.form.as_mut()?;
        draw_text(&form.prompt, &mut form.prompt_state, text, placeholder, buffer, &theme).filter(|_| writing && form.focus == PROMPT)
    }

    fn draw_factories(&mut self, area: Rect, buffer: &mut Buffer) {
        let theme = self.theme;
        let content = area.width.saturating_sub(2).min(CONTENT);
        let column = Rect { x: area.x + (area.width - content) / 2, width: content, ..area };
        let top = u16::from(area.height >= 30);
        let head = inset(row(column, top), 2, 0);
        let mut title = vec![span("Factories", fg(if self.factories.open.is_some() { theme.dim } else { theme.fg }).bold())];
        if let Some(factory) = &self.factories.open {
            title.push(span(format!(" / {}", factory.title()), fg(theme.fg).bold()));
            if matches!(&self.factories.library, Loaded::Ready(library) if !self.factories.draft && library.active.as_ref() == Some(&factory.id)) {
                title.push(span("  ● active", fg(theme.accent)));
            }
        }
        let spin = spinner();
        let busy = self.factories.busy.or(self.factories.generating.then_some("Writing a factory…"));
        let used = busy.map_or(0, |busy| put_right(buffer, head, vec![span(format!("{spin} "), fg(theme.run.mark)), span(busy, fg(theme.dim))]));
        self.spinning |= busy.is_some();
        put(buffer, Rect { width: head.width.saturating_sub(used + 1), ..head }, title);
        let body = Rect { y: area.y + top + 1, height: area.height.saturating_sub(top + 2), ..column };
        self.clicks.push((body, Click::Focus(Focus::Output)));
        let modern = self.modern();
        self.factories.rebuild(&theme, &self.agents, body.width as usize, modern);
        let focused = self.focus != Focus::List;
        match self.factories.open.is_some() {
            true => self.factories.cards.draw(buffer, body, &theme, focused, spin),
            false => self.factories.list.draw(buffer, body, &theme, focused, spin),
        }
        self.draw_hints(row(inset(column, 2, 0), area.height - 1), buffer, false);
    }

    fn draw_modal(&mut self, area: Rect, buffer: &mut Buffer) -> Option<Position> {
        let theme = self.theme;
        match self.modal.as_mut()? {
            Modal::Help(scroll) => {
                let wide = area.width >= 130;
                let lines = help(&theme, wide);
                let place = dialog(buffer, area, if wide { 126 } else { 78 }, lines.len() as u16 + 4, "Help", &theme);
                if place.height < lines.len() as u16 {
                    let title = Rect { y: place.y.saturating_sub(2), ..place };
                    put(buffer, Rect { x: title.x + 6, width: title.width.saturating_sub(12), height: 1, ..title }, vec![span("j/k to scroll", fg(theme.faint))]);
                }
                *scroll = (*scroll).min((lines.len() as u16).saturating_sub(place.height));
                for (index, line) in lines.into_iter().skip(*scroll as usize).take(place.height as usize).enumerate() {
                    put(buffer, row(place, index as u16), line);
                }
                None
            }
            Modal::Pick(picker) => {
                let (cursor, clicks) = draw_picker(picker, area, buffer, &theme);
                self.clicks.extend(clicks);
                Some(cursor)
            }
            Modal::Folder(folder) => {
                let (cursor, clicks) = draw_folder(folder, area, buffer, &theme);
                self.clicks.extend(clicks);
                Some(cursor)
            }
            Modal::Accounts(accounts) => {
                let (cursor, clicks) = draw_accounts(accounts, &self.agents, area, buffer, &theme);
                self.spinning |= accounts.sending || accounts.states.values().any(|account| account.status == "pending");
                self.clicks.extend(clicks);
                cursor
            }
            Modal::Ask(ask) => {
                self.clicks.push((area, Click::Submit));
                Some(draw_ask(ask, area, buffer, &theme))
            }
            Modal::Ship(ship) => {
                let task = self.tasks.get(&ship.task)?;
                let clicks = draw_ship(ship, task, area, buffer, &theme);
                self.clicks.extend(clicks);
                None
            }
        }
    }
}

fn address(address: &str) -> String {
    address.split_once("://").map_or(address, |(_, host)| host).to_string()
}

fn duration_short(ms: i64) -> String {
    let seconds = ms / 1000;
    match seconds {
        0..60 => format!("{seconds}s"),
        60..3600 => format!("{}m", seconds / 60),
        _ => format!("{}h", seconds / 3600),
    }
}

fn mark(kind: Kind) -> u8 {
    match kind {
        Kind::Edit | Kind::Error => 4,
        Kind::Shell => 3,
        Kind::Tool | Kind::Mcp => 2,
        Kind::Read | Kind::Search => 1,
        _ => 0,
    }
}

fn shade(buffer: &mut Buffer, area: Rect, theme: &Theme) {
    for y in area.y..area.bottom() {
        for x in area.x..area.right() {
            let cell = &mut buffer[(x, y)];
            cell.fg = theme.line_strong;
            cell.bg = theme.backdrop;
            cell.modifier = Modifier::empty();
        }
    }
}

fn dialog(buffer: &mut Buffer, area: Rect, width: u16, height: u16, title: &str, theme: &Theme) -> Rect {
    let width = width.min(area.width.saturating_sub(2));
    let height = height.min(area.height.saturating_sub(2)).max(3.min(area.height));
    let place = Rect { x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 3, width, height };
    ratatui::widgets::Widget::render(ratatui::widgets::Clear, place, buffer);
    buffer.set_style(place, Style::new().bg(theme.raised).fg(theme.fg));
    let head = inset(row(place, 1), 2, 0);
    put(buffer, head, vec![span(title.to_string(), fg(theme.fg).bold())]);
    put_right(buffer, head, vec![span("esc", fg(theme.faint))]);
    Rect { x: place.x + 2, y: place.y + 3, width: width.saturating_sub(4), height: height.saturating_sub(4) }
}

fn draw_text(text: &TextArea, state: &mut TextAreaState, area: Rect, placeholder: &str, buffer: &mut Buffer, theme: &Theme) -> Option<Position> {
    if area.width < 2 || area.height == 0 {
        return None;
    }
    if text.is_empty() {
        put(buffer, row(area, 0), vec![span(placeholder.to_string(), fg(theme.faint))]);
    } else {
        text.render_ref(area, buffer, state);
    }
    text.cursor_pos_with_state(area, *state).map(Position::from)
}

fn draw_picker(picker: &Picker, area: Rect, buffer: &mut Buffer, theme: &Theme) -> (Position, Vec<(Rect, Click)>) {
    let place = dialog(buffer, area, 68, 20, picker.title, theme);
    let query = row(place, 0);
    let used = put(buffer, query, vec![span("❯ ", fg(theme.accent)), span(picker.query.clone(), fg(theme.fg))]);
    if picker.query.is_empty() {
        put(buffer, Rect { x: query.x + used, width: query.width - used, ..query }, vec![span("Type to search", fg(theme.faint))]);
    }
    let list = Rect { y: place.y + 2, height: place.height.saturating_sub(2), ..place };
    let skip = (picker.cursor + 1).saturating_sub(list.height as usize);
    if picker.matches.is_empty() {
        put(buffer, row(list, 0), vec![span("  Nothing matches.", fg(theme.dim))]);
    }
    let mut clicks = Vec::new();
    for (index, choice) in picker.matches.iter().enumerate().skip(skip).take(list.height as usize) {
        let line = row(list, (index - skip) as u16);
        let choice = &picker.choices[*choice];
        let current = index == picker.cursor;
        if current {
            buffer.set_style(line, Style::new().bg(theme.selected));
        }
        let used = put_right(buffer, line, vec![span(format!(" {} ", choice.hint), fg(theme.faint))]);
        let mark = if current { "▎ " } else { "  " };
        put(
            buffer,
            Rect { width: line.width.saturating_sub(used), ..line },
            vec![span(mark, fg(theme.accent)), span(choice.label.clone(), fg(if current { theme.fg } else { theme.soft }))],
        );
        clicks.push((line, Click::Choice(index)));
    }
    (Position::new((query.x + used).min(query.right().saturating_sub(1)), query.y), clicks)
}

fn tail(text: &str, room: usize) -> String {
    let mut start = text.len();
    let mut used = 0;
    for (index, char) in text.char_indices().rev() {
        used += unicode_width::UnicodeWidthChar::width(char).unwrap_or(0);
        if used > room {
            break;
        }
        start = index;
    }
    text[start..].to_string()
}

fn draw_input(text: &str, placeholder: &'static str, line: Rect, buffer: &mut Buffer, theme: &Theme) -> Position {
    let mark = put(buffer, line, vec![span("❯ ", fg(theme.accent))]);
    let field = Rect { x: line.x + mark, width: line.width.saturating_sub(mark), ..line };
    let used = put(buffer, field, vec![span(tail(&clean(text), field.width.saturating_sub(1) as usize), fg(theme.fg))]);
    if text.is_empty() {
        put(buffer, field, vec![span(placeholder, fg(theme.faint))]);
    }
    Position::new(field.x + used, field.y)
}

fn draw_ask(ask: &Ask, area: Rect, buffer: &mut Buffer, theme: &Theme) -> Position {
    let place = dialog(buffer, area, 72, 9, ask.title, theme);
    put(buffer, row(place, 2), vec![span(ask.note, fg(theme.dim))]);
    put(buffer, row(place, place.height.saturating_sub(1)), vec![span("Enter confirm · Ctrl+U clear · Esc cancel", fg(theme.faint))]);
    draw_input(&ask.text, ask.placeholder, row(place, 0), buffer, theme)
}

fn draw_folder(folder: &Folder, area: Rect, buffer: &mut Buffer, theme: &Theme) -> (Position, Vec<(Rect, Click)>) {
    let place = dialog(buffer, area, 72, 19, if folder.offered() { "Add this folder as a project?" } else { "Add a project" }, theme);
    let mut clicks = vec![(area, Click::Submit)];
    let cursor = draw_input(&folder.path, "Folder of the project", row(place, 0), buffer, theme);
    let list = Rect { y: place.y + 2, height: place.height.saturating_sub(4), ..place };
    let matches = folder.matches();
    let skip = folder.cursor.map_or(0, |cursor| (cursor + 1).saturating_sub(list.height as usize));
    for (index, (name, repository)) in matches.iter().enumerate().skip(skip).take(list.height as usize) {
        let line = row(list, (index - skip) as u16);
        let current = folder.cursor == Some(index);
        if current {
            buffer.set_style(line, Style::new().bg(theme.selected));
        }
        let used = if *repository { put_right(buffer, line, vec![span(" git ", fg(theme.ok.text))]) } else { 0 };
        let mark = if current { "▎ " } else { "  " };
        put(
            buffer,
            Rect { width: line.width.saturating_sub(used), ..line },
            vec![span(mark, fg(theme.accent)), span(format!("{}/", clean(name)), fg(if current { theme.fg } else { theme.soft }))],
        );
        clicks.push((line, Click::Choice(index)));
    }
    if matches.is_empty() && folder.path.ends_with('/') {
        put(buffer, row(list, 0), vec![span("  No folders in here.", fg(theme.faint))]);
    }
    let foot = match &folder.error {
        Some(error) => span(format!("✗ {}", first_line(error)), fg(theme.danger.text)),
        None if folder.sending => span("Adding…", fg(theme.dim)),
        None if folder.cursor.is_some() => span("Enter or Tab open this folder · Esc close", fg(theme.faint)),
        None => span("Enter add this folder · Tab complete · ↑/↓ choose · Esc close", fg(theme.faint)),
    };
    put(buffer, row(place, place.height.saturating_sub(1)), vec![foot]);
    (cursor, clicks)
}

fn account_state(accounts: &Accounts, agent: &Agent, theme: &Theme) -> (&'static str, String, Color) {
    match accounts.states.get(&agent.id) {
        _ if accounts.is_missing(&agent.id) => ("✗", "Not installed".into(), theme.danger.text),
        None => ("◌", "Checking…".into(), theme.dim),
        Some(account) => match account.status.as_str() {
            "connected" => ("●", format!("Signed in · {}", account.accounts.iter().map(|account| accounts::discreet(account)).collect::<Vec<_>>().join(", ")), theme.ok.text),
            "pending" => (spinner(), "Signing in…".into(), theme.run.text),
            "signed-out" => ("○", "Signed out".into(), theme.dim),
            "cancelled" => ("○", "Cancelled".into(), theme.dim),
            _ => ("✗", account.message.as_ref().map_or("Could not read the account".into(), |message| first_line(message).to_string()), theme.danger.text),
        },
    }
}

fn draw_accounts(accounts: &mut Accounts, agents: &[Agent], area: Rect, buffer: &mut Buffer, theme: &Theme) -> (Option<Position>, Vec<(Rect, Click)>) {
    let open = accounts.open.as_ref().and_then(|open| agents.iter().find(|agent| agent.id == *open));
    let room = 76.min(area.width.saturating_sub(6)) as usize;
    let mut lines: Vec<Spans> = Vec::new();
    let mut choices = Vec::new();
    let mut input = None;
    let say = |lines: &mut Vec<Spans>, text: &str, color: Color| lines.extend(wrap(vec![span(clean(text).into_owned(), fg(color))], room, &[]));
    let mut choose = |lines: &mut Vec<Spans>, current: bool, spans: Spans| {
        choices.push((lines.len(), current));
        lines.push([vec![span(if current { "▎ " } else { "  " }, fg(theme.accent))], spans].concat());
    };
    let foot = match open {
        None => {
            for (index, agent) in agents.iter().enumerate() {
                let (glyph, state, tone) = account_state(accounts, agent, theme);
                choose(&mut lines, index == accounts.cursor, vec![span(format!("{glyph} "), fg(tone)), span(format!("{:<13} ", agent.label), fg(theme.fg)), span(state, fg(tone))]);
            }
            lines.push(Spans::new());
            say(&mut lines, "Agents run on the computer that runs Anvil and use these accounts.", theme.faint);
            "Enter choose · Esc close"
        }
        Some(agent) => {
            let (glyph, state, tone) = account_state(accounts, agent, theme);
            say(&mut lines, &format!("{glyph} {state}"), tone);
            if accounts.is_missing(&agent.id) {
                say(&mut lines, accounts::missing(&agent.id), theme.soft);
            }
            lines.push(Spans::new());
            if let Some(account) = accounts.pending() {
                let link = accounts.link();
                if let Some(feed) = &accounts.terminal {
                    let output = feed.lines();
                    let keep = (area.height as usize).saturating_sub(16).max(4);
                    let mut shown = Vec::new();
                    for line in &output {
                        say(&mut shown, line, theme.soft);
                    }
                    lines.extend(shown.split_off(shown.len().saturating_sub(keep)));
                    if output.is_empty() {
                        say(&mut lines, "Waiting for the sign-in to start…", theme.dim);
                    }
                } else if let Some(url) = &account.auth_url {
                    say(&mut lines, "Finish signing in with the browser. If none opened, go to this address:", theme.soft);
                    say(&mut lines, url, theme.dim);
                    lines.push(Spans::new());
                    say(&mut lines, "If the browser is on another computer, paste the last address it shows here.", theme.dim);
                } else {
                    say(&mut lines, "Working…", theme.dim);
                }
                if accounts.wants_code() {
                    lines.push(Spans::new());
                    input = Some((lines.len(), accounts.code.clone(), if account.auth_url.is_some() { "Address from the browser" } else { "Code from the browser" }));
                    lines.push(Spans::new());
                }
                match (link.is_some(), input.is_some()) {
                    (true, true) => "Enter send · Ctrl+O open the link · Ctrl+Y copy it · Ctrl+X cancel",
                    (true, false) => "Ctrl+O open the link · Ctrl+Y copy it · Ctrl+X cancel · Esc back",
                    _ => "Ctrl+X cancel · Esc back",
                }
            } else if let Some(key) = &accounts.key {
                say(&mut lines, "The key goes to the Anvil server, which keeps it with this workspace. It is not shown here.", theme.dim);
                lines.push(Spans::new());
                input = Some((lines.len(), "•".repeat(key.chars().count()), "Paste the API key"));
                lines.push(Spans::new());
                "Enter save · Ctrl+U clear · Esc back"
            } else {
                for (index, (_, label)) in accounts.steps(&agent.id).into_iter().enumerate() {
                    choose(&mut lines, index == accounts.option, vec![span(label, fg(theme.fg))]);
                }
                if accounts.sending { "Working…" } else { "Enter choose · Esc back" }
            }
        }
    };
    if let Some((note, failed)) = &accounts.note {
        lines.push(Spans::new());
        say(&mut lines, note, if *failed { theme.danger.text } else { theme.ok.text });
    }
    let title = open.map_or("Providers".to_string(), |agent| agent.label.to_string());
    let place = dialog(buffer, area, room as u16 + 4, lines.len() as u16 + 6, &title, theme);
    let body = Rect { height: place.height.saturating_sub(1), ..place };
    let mut clicks = vec![(area, Click::Submit)];
    for (index, line) in lines.into_iter().enumerate() {
        let target = row(body, index as u16);
        if let Some(choice) = choices.iter().position(|(line, _)| *line == index) {
            if choices[choice].1 {
                buffer.set_style(target, Style::new().bg(theme.selected));
            }
            clicks.push((target, Click::Choice(choice)));
        }
        put(buffer, target, line);
    }
    put(buffer, row(place, place.height.saturating_sub(1)), vec![span(foot, fg(theme.faint))]);
    let cursor = input.map(|(index, text, placeholder)| draw_input(&text, placeholder, row(body, index as u16), buffer, theme));
    (cursor, clicks)
}

fn draw_ship(ship: &Ship, task: &Task, area: Rect, buffer: &mut Buffer, theme: &Theme) -> Vec<(Rect, Click)> {
    let room = 64.min(area.width.saturating_sub(6)) as usize;
    let mut lines: Vec<Spans> = Vec::new();
    let mut say = |text: String, color: Color| lines.extend(wrap(vec![span(text, fg(color))], room, &[]));
    let files = plural(ship.files, "file", "files");
    let target = ship.target.as_deref().unwrap_or("the target branch");
    if ship.loading {
        say("Checking the target branch…".into(), theme.dim);
    } else if let Some(error) = &ship.error {
        say(error.clone(), theme.danger.text);
    } else if ship.target.is_none() {
        say("Anvil could not find the branch to ship to.".into(), theme.danger.text);
    } else if task.is_local() {
        say(format!("Commit the {files} this task modified to {target}."), theme.fg);
    } else {
        let branch = task.branch_name.as_deref().unwrap_or("the task branch");
        say(format!("Squash {files} from {branch} into one commit on {target}."), theme.fg);
    }
    say("The agent writes the commit message.".into(), theme.dim);
    if let (Some(target), Some(base)) = (&ship.target, task.base_branch.as_deref())
        && target != base
        && !task.is_local()
    {
        say(format!("! This task started from {base} and ships to {target}."), theme.warn.text);
    }
    match task.checks.as_ref().map(|checks| (&*checks.status, checks.command.as_deref().unwrap_or("The checks"))) {
        Some(("failed", command)) => say(format!("! {command} failed. Shipping now ships the changes anyway."), theme.danger.text),
        Some(("running", command)) => say(format!("! {command} is still running."), theme.warn.text),
        _ => {}
    }
    if let Some(sync) = &ship.sync {
        if sync.behind > 0 {
            say(format!("! {} is {} behind the remote, so it cannot be pushed. Pull first.", sync.branch, plural(sync.behind as usize, "commit", "commits")), theme.warn.text);
        }
        if !sync.overlapping_paths.is_empty() {
            say(format!("! The remote also changed {}.", plural(sync.overlapping_paths.len(), "of these files", "of these files")), theme.warn.text);
        }
        if sync.ahead > 0 && ship.push {
            say(format!("The push also sends {} already on {}.", plural(sync.ahead as usize, "commit", "commits"), sync.branch), theme.dim);
        }
    }
    let place = dialog(buffer, area, room as u16 + 4, lines.len() as u16 + 8, "Ship changes", theme);
    let count = lines.len() as u16;
    for (index, line) in lines.into_iter().enumerate() {
        put(buffer, row(place, index as u16), line);
    }
    let mut clicks = vec![(area, Click::Submit)];
    let push = row(place, count + 1);
    put(buffer, push, vec![span(if ship.push { "[x] " } else { "[ ] " }, fg(theme.fg)), span("Push to the remote afterwards", fg(theme.soft)), span("  p", fg(theme.faint))]);
    clicks.push((push, Click::Ship(2)));
    let buttons = row(place, count + 3);
    let ready = !ship.loading && ship.target.is_some();
    let mut x = buttons.x;
    for (index, label) in ["Cancel ", if ship.push { "Ship and push " } else { "Ship " }].into_iter().enumerate() {
        let label = format!("{}{label}", if index == ship.focus { "▸" } else { " " });
        let style = match () {
            _ if index == 1 && !ready => fg(theme.faint).bg(theme.hover),
            _ if index == ship.focus => fg(theme.fg).bg(theme.selected).bold(),
            _ => fg(theme.soft).bg(theme.hover),
        };
        let button = Rect { x, width: (label.width() as u16).min(buttons.right().saturating_sub(x)), ..buttons };
        put(buffer, button, vec![span(label, style)]);
        clicks.push((button, Click::Ship(index)));
        x += button.width + 1;
    }
    clicks
}

fn help(theme: &Theme, wide: bool) -> Vec<Spans> {
    let sections: [(&str, &[(&str, &str)]); 5] = [
        (
            "Anywhere",
            &[
                ("Ctrl+P", "commands, sessions and tasks"),
                ("Ctrl+N", "new task or session"),
                ("F2", "switch workspace"),
                ("F3", "factories"),
                ("Ctrl+O", "output, crew, changes, context"),
                ("Ctrl+B", "show or hide the list"),
                ("Ctrl+R", "start the server, when it stopped"),
                ("Ctrl+X twice", "stop the agent"),
                ("PgUp PgDn", "scroll"),
                ("Ctrl+C", "clear the text, or quit"),
            ],
        ),
        (
            "Writing",
            &[
                ("Enter", "send, or steer a running turn"),
                ("Alt+Enter", "queue for the next turn"),
                ("Shift+Enter Ctrl+J", "new line"),
                ("Up Down", "earlier messages, when empty"),
                ("/", "agent commands"),
                ("Tab Esc", "go to the steps"),
                ("Tab ← →", "new task: model, workflow, project"),
                ("/council /lanes …", "start a crew with this message"),
            ],
        ),
        (
            "Steps",
            &[
                ("j k", "next and previous step"),
                ("Enter", "show or hide the full output"),
                ("f F", "next and previous failure"),
                ("E C", "expand or collapse every step"),
                ("g G", "start, latest"),
                ("y Y", "copy the step, copy the last reply"),
                ("1 2 3 4", "output, changes, context, crew"),
                ("S", "ship the changes"),
            ],
        ),
        (
            "Sessions and tasks",
            &[
                ("j k Enter", "choose and open"),
                ("/", "filter"),
                ("w f", "switch workspace, factories"),
                ("p", "add a project"),
                ("s", "providers and sign-in"),
                ("a", "show archived tasks"),
                ("Esc", "back to the open task"),
            ],
        ),
        ("Mouse", &[("Click", "open what is under the pointer"), ("Drag", "select and copy text"), ("Shift or Option", "use the terminal's own selection")]),
    ];
    let mut lines = Vec::new();
    let mut half = 0;
    for (title, keys) in sections {
        if !lines.is_empty() {
            lines.push(Spans::new());
        }
        lines.push(vec![span(title, fg(theme.accent).bold())]);
        for (key, label) in keys {
            lines.push(vec![span(format!("{key:<20}"), fg(theme.fg)), span(*label, fg(theme.dim))]);
        }
        if title == "Writing" {
            half = lines.len() + 1;
        }
    }
    if wide {
        let right = lines.split_off(half);
        lines.resize(lines.len().max(right.len()), Spans::new());
        for (line, right) in lines.iter_mut().zip(right) {
            line.push(span(" ".repeat(64 - width(line)), Style::new()));
            line.extend(right);
        }
    }
    lines
}
