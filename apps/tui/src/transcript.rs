use crate::diff::{Look, counts, draw_lines, parse_hunks};
use crate::history::{Entry, History};
use crate::markdown::Stream;
use crate::protocol::Task;
use crate::status::{self, Gate, Status};
use crate::steps::{self, Item, Kind, Row, describe, fold, fold_label, rows, user_text};
use crate::text::{count_lines, duration, first_line, plural};
use crate::theme::{Theme, fg};
use crate::view::{Hit, Layout, Source, VLine, span};
use crate::wrap::{Spans, truncate, width, wrap};
use ratatui::style::{Color, Modifier, Style, Stylize};
use ratatui::text::Span;
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use unicode_width::UnicodeWidthStr;
use xai_grok_markdown::Syntect;

const PREVIEW: usize = 4;
const EDIT_PREVIEW: usize = 12;
const LIVE_TAIL: usize = 3;
const PROMPT_LINES: usize = 6;
const MAX_LINES: usize = 5_000;
const VERB: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Detail {
    Closed,
    Preview,
    Full,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Tail {
    None,
    Working(&'static str),
    Gate(String),
    Failed(String),
    Done(String, u32, u32),
}

pub struct Transcript {
    pub history: History,
    pub items: Vec<Item>,
    prompt: String,
    cwd: String,
    pub running: bool,
    tail: Tail,
    open: HashSet<String>,
    detail: HashMap<String, Detail>,
    theme: Theme,
    syntect: Option<Arc<Syntect>>,
    generation: u32,
    prompt_layout: Layout,
    tail_layout: Layout,
    scratch: Vec<VLine>,
}

#[derive(Clone, Copy)]
struct Link {
    up: bool,
    down: bool,
    gap: usize,
}

struct Header<'a> {
    glyph: &'a str,
    tone: Color,
    verb: &'a str,
    subject: Span<'static>,
    detail: &'a str,
    meta: Spans,
    toggles: bool,
    spin: bool,
}

pub struct Strip {
    pub steps: Vec<(usize, Kind, bool)>,
    pub started: i64,
}

impl Transcript {
    pub fn new(task: &Task, theme: Theme, syntect: Option<Arc<Syntect>>) -> Self {
        let mut transcript = Self {
            history: History::default(),
            items: Vec::new(),
            prompt: task.prompt.to_string(),
            cwd: String::new(),
            running: false,
            tail: Tail::None,
            open: HashSet::new(),
            detail: HashMap::new(),
            theme,
            syntect,
            generation: 0,
            prompt_layout: Layout::default(),
            tail_layout: Layout::default(),
            scratch: Vec::new(),
        };
        transcript.set_task(task);
        transcript
    }

    pub fn restyle(&mut self, theme: Theme, syntect: Option<Arc<Syntect>>) {
        self.theme = theme;
        self.syntect = syntect;
        self.generation += 1;
    }

    pub fn set_task(&mut self, task: &Task) -> bool {
        let running = task.running();
        self.cwd = task.cwd.to_string();
        let last = self.history.events.last();
        let tail = if let Some(Gate { text, .. }) = status::gate(task) {
            let repeated = last.is_some_and(|entry| entry.kind == Kind::Message && text.trim().ends_with(entry.event.text.trim()));
            if repeated { Tail::None } else { Tail::Gate(text) }
        } else if running {
            match last {
                None => Tail::Working("Starting"),
                Some(entry) if entry.event.category == "tool_use" || entry.kind == Kind::Message => Tail::None,
                Some(_) => Tail::Working("Working"),
            }
        } else if let Some(error) = task.error.as_ref().or(task.delivery_error.as_ref()) {
            Tail::Failed(error.to_string())
        } else if task.ended_at.is_some() && matches!(status::status(task), Status::Done | Status::Review | Status::NeedsInput) {
            let time = task.working_time_ms.filter(|time| *time >= 1000);
            let mut text = status::label(task).to_string();
            if let Some(time) = time {
                text += &format!(" · worked {}", duration(time));
            }
            if task.files_changed > 0 {
                text += &format!(" · {}", plural(task.files_changed as usize, "file changed", "files changed"));
            }
            Tail::Done(text, task.additions, task.deletions)
        } else {
            Tail::None
        };
        let changed = self.running != running || self.tail != tail;
        self.running = running;
        self.tail = tail;
        changed
    }

    pub fn rebuild(&mut self) {
        let events = &self.history.events;
        let mut items = vec![Item::Prompt];
        items.extend(fold(rows(events), events, &self.open));
        items.retain(|item| match item {
            Item::Row(row) => !events[row.head].event.text.starts_with("Waiting for your reply: "),
            _ => true,
        });
        if self.tail != Tail::None && !self.history.has_newer {
            items.push(Item::Tail);
        }
        self.items = items;
    }

    pub fn key(&self, item: usize) -> Option<String> {
        self.items.get(item)?.head().map(|head| self.history.events[head].event.id.clone())
    }

    pub fn find(&self, id: &str) -> Option<usize> {
        let event = self.history.events.iter().position(|entry| entry.event.id == id)?;
        self.items.iter().position(|item| matches!(item, Item::Row(_)) && item.contains(event)).or_else(|| self.items.iter().position(|item| item.contains(event)))
    }

    pub fn item_of(&self, event: usize) -> Option<usize> {
        self.items.iter().rposition(|item| matches!(item, Item::Row(_)) && item.contains(event)).or_else(|| self.items.iter().position(|item| item.contains(event)))
    }

    pub fn selectable(&self, item: usize) -> bool {
        self.items.get(item).is_some_and(|item| !matches!(item, Item::Tail | Item::Prompt))
    }

    pub fn failed(&self, item: usize) -> bool {
        matches!(self.items.get(item), Some(Item::Row(row)) if row.failed(&self.history.events))
    }

    pub fn turn_before(&self, item: usize) -> Option<usize> {
        (0..=item.min(self.items.len().saturating_sub(1))).rev().find(|index| self.is_turn(*index))
    }

    pub fn is_turn(&self, item: usize) -> bool {
        match &self.items[item] {
            Item::Prompt => !self.history.has_older,
            Item::Row(row) => self.history.events[row.head].kind == Kind::User,
            _ => false,
        }
    }

    pub fn turn_text(&self, item: usize) -> &str {
        match &self.items[item] {
            Item::Row(row) => user_text(&self.history.events[row.head].event).map_or("", |(_, text)| text),
            _ => &self.prompt,
        }
    }

    pub fn strip(&self) -> Strip {
        let events = &self.history.events;
        let start = events.iter().rposition(|entry| entry.kind == Kind::User);
        let from = start.map_or(0, |start| start + 1);
        let mut steps: Vec<(usize, Kind, bool)> = self
            .items
            .iter()
            .flat_map(|item| match item {
                Item::Group(rows) if self.open.contains(&events[rows[0].head].event.id) => &[],
                Item::Fold(rows) if self.open.contains(&fold_key(rows, events)) => &[],
                item => item.rows(),
            })
            .filter(|row| row.head >= from && events[row.head].kind.is_step())
            .map(|row| (row.head, events[row.head].kind, row.failed(events)))
            .collect();
        steps.sort_unstable_by_key(|(head, ..)| *head);
        let started = start.or((!events.is_empty()).then_some(0)).map_or(0, |index| events[index].event.ts);
        Strip { steps, started }
    }

    pub fn detail(&self, row: &Row) -> Detail {
        let events = &self.history.events;
        let head = &events[row.head];
        self.detail.get(&head.event.id).copied().unwrap_or_else(|| {
            let edits = head.event.edits.as_ref().is_some_and(|edits| !edits.is_empty());
            if edits || row.failed(events) { Detail::Preview } else { Detail::Closed }
        })
    }

    pub fn toggle(&mut self, item: usize) -> bool {
        let events = &self.history.events;
        let key = match self.items.get(item) {
            Some(Item::Group(rows)) => events[rows[0].head].event.id.clone(),
            Some(Item::Fold(rows)) => fold_key(rows, events),
            Some(Item::Row(row)) => {
                let next = match self.detail(row) {
                    Detail::Closed => Detail::Full,
                    Detail::Preview if self.has_more(row) => Detail::Full,
                    Detail::Preview | Detail::Full => Detail::Closed,
                };
                let id = events[row.head].event.id.clone();
                self.detail.insert(id, next);
                return false;
            }
            Some(Item::Prompt) => {
                let next = if self.detail.contains_key("prompt") { None } else { Some(Detail::Full) };
                match next {
                    Some(detail) => self.detail.insert("prompt".into(), detail),
                    None => self.detail.remove("prompt"),
                };
                return false;
            }
            _ => return false,
        };
        if !self.open.remove(&key) {
            self.open.insert(key);
        }
        true
    }

    pub fn close_all(&mut self) -> bool {
        self.open.clear();
        self.detail.clear();
        true
    }

    pub fn open_all(&mut self) {
        for entry in &self.history.events {
            self.open.insert(entry.event.id.clone());
            self.open.insert(format!("fold:{}", entry.event.id));
            if entry.kind.in_chain() {
                self.detail.insert(entry.event.id.clone(), Detail::Full);
            }
        }
    }

    fn has_more(&self, row: &Row) -> bool {
        let events = &self.history.events;
        let head = &events[row.head].event;
        let edits = head.edits.iter().flatten().any(|edit| count_lines(&edit.hunks) > EDIT_PREVIEW);
        let output = &events[row.result.unwrap_or(row.head)].event.text;
        edits || count_lines(output) > PREVIEW || output.lines().any(|line| line.len() > 60)
    }

    pub fn raw_text(&self, item: usize) -> String {
        let events = &self.history.events;
        match &self.items[item] {
            Item::Prompt => self.prompt.clone(),
            Item::Tail => String::new(),
            item => item
                .rows()
                .iter()
                .map(|row| {
                    let head = &events[row.head];
                    let mut text = match head.kind {
                        Kind::User => user_text(&head.event).map_or("", |(_, text)| text).to_string(),
                        Kind::Shell => describe(head, &self.cwd).input.unwrap_or_else(|| head.event.text.to_string()),
                        _ => head.event.text.to_string(),
                    };
                    for edit in head.event.edits.iter().flatten() {
                        text += &format!("\n{}\n{}", edit.path, edit.hunks);
                    }
                    if let Some(result) = row.result {
                        text += "\n";
                        text += &events[result].event.text;
                    }
                    text
                })
                .collect::<Vec<_>>()
                .join("\n"),
        }
    }

    fn in_chain(&self, item: usize) -> bool {
        match self.items.get(item) {
            Some(Item::Row(row)) => self.history.events[row.head].kind.in_chain(),
            Some(Item::Group(_) | Item::Fold(_)) => true,
            Some(Item::Tail) => matches!(self.tail, Tail::Working(_) | Tail::Failed(_) | Tail::Done(..)) && item > 0 && self.in_chain(item - 1),
            _ => false,
        }
    }

    fn link(&self, item: usize) -> Link {
        let chained = self.in_chain(item);
        let up = chained && item > 0 && self.in_chain(item - 1);
        let gap = match item {
            0 => 0,
            _ if up => 0,
            _ if self.is_turn(item) => 2,
            _ => 1,
        };
        Link { up, down: chained && self.in_chain(item + 1), gap }
    }

    fn signature(&self, item: usize, width: u16, link: Link) -> u64 {
        let mut hasher = DefaultHasher::new();
        (width, self.generation, link.up, link.down, link.gap).hash(&mut hasher);
        match &self.items[item] {
            Item::Prompt => (self.history.has_older, self.history.loaded, self.detail.contains_key("prompt")).hash(&mut hasher),
            Item::Tail => self.tail.hash(&mut hasher),
            Item::Row(row) => {
                let events = &self.history.events;
                let versions = (events[row.head].version, row.result.map(|index| (events[index].version, &events[index].event.id)));
                (versions, row.allowed, self.detail(row), self.active(row)).hash(&mut hasher);
            }
            _ => {}
        }
        hasher.finish()
    }

    fn active(&self, row: &Row) -> bool {
        self.running && row.result.unwrap_or(row.head) + 1 == self.history.events.len()
    }

    fn header(&self, link: Link, limit: usize, header: Header, out: &mut Vec<VLine>) {
        let theme = &self.theme;
        out.extend((0..link.gap).map(|_| VLine::default()));
        let rail = match (link.up, link.down) {
            (false, true) => "╭ ",
            (true, true) => "├ ",
            (true, false) => "╰ ",
            (false, false) => "  ",
        };
        let mut spans = vec![span(rail, fg(theme.rail)), span(header.glyph, fg(header.tone).bold()), span(format!(" {:<VERB$} ", header.verb), fg(theme.dim))];
        let room = limit.saturating_sub(width(&spans) + width(&header.meta));
        let mut middle = vec![header.subject];
        if !header.detail.is_empty() {
            middle.push(span(format!("  {}", header.detail), fg(theme.faint)));
        }
        truncate(&mut middle, room);
        spans.extend(middle);
        spans.extend(header.meta);
        truncate(&mut spans, limit);
        out.push(VLine { gutter: 2, spin: header.spin, hit: if header.toggles { Hit::Toggle } else { Hit::None }, ..VLine::new(spans) });
    }

    fn row_lines(&self, row: &Row, limit: usize, link: Link) -> Vec<VLine> {
        let theme = &self.theme;
        let events = &self.history.events;
        let entry = &events[row.head];
        let mut out = Vec::new();
        match entry.kind {
            Kind::User => {
                let (note, text) = user_text(&entry.event).unwrap_or(("", &entry.event.text));
                out.extend((0..link.gap).map(|_| VLine::default()));
                self.bubble(text, note, self.detail.contains_key(&entry.event.id), limit, &mut out);
                return out;
            }
            Kind::Compaction => {
                out.extend((0..link.gap).map(|_| VLine::default()));
                let label = " Context compacted · earlier history was summarized ";
                let side = limit.saturating_sub(label.chars().count() + 4);
                out.push(VLine {
                    gutter: 2,
                    mark: true,
                    ..VLine::new(vec![span("  ──", fg(theme.line_strong)), span(label, fg(theme.dim)), span("─".repeat(side), fg(theme.line_strong))])
                });
                return out;
            }
            _ => {}
        }
        let failed = row.failed(events);
        let result = row.result.map(|index| &events[index].event);
        let active = self.active(row);
        let detail = self.detail(row);
        let described = describe(entry, &self.cwd);
        let edits = entry.event.edits.as_deref().unwrap_or(&[]);
        let tool = entry.event.category == "tool_use";
        let spin = active && tool && !failed && result.is_none_or(|result| result.text.is_empty());
        let mut meta = Spans::new();
        if !edits.is_empty() {
            meta.extend(counts(edits.iter().map(|edit| edit.additions as usize).sum(), edits.iter().map(|edit| edit.deletions as usize).sum(), theme));
        }
        let mut quiet = |text: String, color: Color| meta.push(span(format!("  {text}"), fg(color)));
        if tool && failed {
            quiet(if row.allowed == Some(false) { "denied" } else { "failed" }.into(), theme.danger.text);
        } else if row.allowed == Some(true) {
            quiet("allowed".into(), theme.faint);
        }
        if let Some(result) = result {
            let count = count_lines(&result.text);
            if count > 1 && edits.is_empty() {
                quiet(if entry.kind == Kind::Search { plural(count, "result", "results") } else { plural(count, "line", "lines") }, theme.faint);
            }
            if result.ts - entry.event.ts >= 1000 {
                quiet(duration(result.ts - entry.event.ts), theme.faint);
            }
        }
        let media = [Some(&entry.event), result].into_iter().flatten().filter_map(|event| event.media.as_ref()).map(Vec::len).sum::<usize>();
        if media > 0 {
            quiet(format!("▣ {}", plural(media, "image", "images")), theme.review.text);
        }
        let output = result.map(|result| &*result.text).filter(|text| !text.trim().is_empty());
        let toggles = !edits.is_empty() || output.is_some() || described.input.is_some();
        let tone = if failed {
            theme.danger.mark
        } else if spin {
            theme.run.mark
        } else {
            theme.dim
        };
        let style = match entry.kind {
            _ if entry.event.category == "error" => fg(theme.danger.text),
            Kind::Think => fg(theme.dim).add_modifier(Modifier::ITALIC),
            Kind::System | Kind::Note | Kind::Permission => fg(theme.dim),
            _ => fg(theme.soft),
        };
        let glyph = if failed && entry.kind != Kind::Shell { "✗" } else { entry.kind.glyph() };
        self.header(link, limit, Header { glyph, tone, verb: &described.verb, subject: span(described.subject, style), detail: &described.detail, meta, toggles, spin }, &mut out);
        let rail = span(if link.down { "│   " } else { "    " }, fg(theme.rail));
        if detail == Detail::Closed {
            if active
                && entry.kind == Kind::Shell
                && let Some(output) = output
            {
                let lines: Vec<&str> = output.trim_end().lines().collect();
                for line in &lines[lines.len().saturating_sub(LIVE_TAIL)..] {
                    self.panel_line(&rail, line, fg(theme.dim), limit, false, &mut out);
                }
            }
            return out;
        }
        let full = detail == Detail::Full;
        for edit in edits {
            if edits.len() > 1 {
                let mut spans = vec![rail.clone(), span(format!(" {}", crate::text::relative(&edit.path, &self.cwd)), fg(theme.dim))];
                spans.extend(counts(edit.additions as usize, edit.deletions as usize, theme));
                truncate(&mut spans, limit);
                out.push(VLine { gutter: 5, fill: Some((4, theme.raised)), ..VLine::new(spans) });
            }
            let lines = parse_hunks(&edit.hunks);
            let shown = if full { lines.len().min(MAX_LINES) } else { lines.len().min(EDIT_PREVIEW) };
            let look = Look { theme, syntect: self.syntect.as_deref(), width: limit, prefix: rail.clone(), numbers: false, wrapped: full };
            out.extend(draw_lines(&edit.path, &lines[..shown], &look));
            let hidden = lines.len() - shown;
            if hidden > 0 {
                self.more(&rail, format!("Show {}", plural(hidden, "more line", "more lines")), &mut out);
            } else if let Some(omitted) = edit.omitted.filter(|omitted| *omitted > 0) {
                self.more(&rail, format!("… {} in Changes", plural(omitted as usize, "more line", "more lines")), &mut out);
            }
        }
        if !edits.is_empty() && !failed && !full {
            return out;
        }
        if edits.is_empty()
            && let Some(input) = &described.input
            && (full || input.contains('\n'))
        {
            let limit_lines = if full { MAX_LINES } else { PREVIEW };
            let input = if entry.kind != Kind::Shell || first_line(input).width() + 16 > limit { input } else { input.split_once('\n').map_or("", |(_, rest)| rest) };
            self.panel(&rail, input, fg(if tool { theme.dim } else { style.fg.unwrap_or(theme.dim) }), limit, limit_lines, full, &mut out);
        }
        if let Some(output) = output {
            let color = if failed { theme.danger.text } else { theme.soft };
            self.panel(&rail, output, fg(color), limit, if full { MAX_LINES } else { PREVIEW }, full, &mut out);
        }
        out
    }

    fn panel_line(&self, rail: &Span<'static>, text: &str, style: Style, limit: usize, wrapped: bool, out: &mut Vec<VLine>) -> bool {
        let room = limit.saturating_sub(7).max(4);
        let mut spans = vec![span(text.to_string(), style)];
        let mut cut = false;
        let rows = if wrapped {
            wrap(spans, room, &[])
        } else {
            crate::wrap::expand_tabs(&mut spans);
            cut = truncate(&mut spans, room);
            vec![spans]
        };
        for (index, mut row) in rows.into_iter().enumerate() {
            row.insert(0, Span::raw("  "));
            row.insert(0, rail.clone());
            out.push(VLine { gutter: 6, fill: Some((4, self.theme.raised)), soft: index > 0, ..VLine::new(row) });
        }
        cut
    }

    #[allow(clippy::too_many_arguments)]
    fn panel(&self, rail: &Span<'static>, text: &str, style: Style, limit: usize, max: usize, wrapped: bool, out: &mut Vec<VLine>) {
        let text = text.trim_end();
        let mut cut = false;
        for line in text.lines().take(max) {
            cut |= self.panel_line(rail, line, style, limit, wrapped, out);
        }
        let hidden = text.lines().count().saturating_sub(max);
        if hidden > 0 && wrapped {
            self.more(rail, format!("… {} · press y to copy everything", plural(hidden, "more line", "more lines")), out);
        } else if hidden > 0 {
            self.more(rail, format!("Show {}", plural(hidden, "more line", "more lines")), out);
        } else if cut {
            self.more(rail, "Show full lines".into(), out);
        }
    }

    fn more(&self, rail: &Span<'static>, text: String, out: &mut Vec<VLine>) {
        let spans = vec![rail.clone(), span(format!("  {text}"), fg(self.theme.faint))];
        out.push(VLine { gutter: u16::MAX, fill: Some((4, self.theme.raised)), hit: Hit::Toggle, ..VLine::new(spans) });
    }

    fn bubble(&self, text: &str, note: &str, open: bool, limit: usize, out: &mut Vec<VLine>) {
        let theme = &self.theme;
        let bar = || span("┃ ", fg(theme.accent));
        let mut rows = Vec::new();
        for line in text.trim().lines() {
            let mut soft = false;
            for row in wrap(vec![span(line.to_string(), fg(theme.fg))], limit.saturating_sub(4), &[]) {
                rows.push((row, soft));
                soft = true;
            }
        }
        let hidden = if open || rows.len() <= PROMPT_LINES + 1 { 0 } else { rows.len() - PROMPT_LINES };
        rows.truncate(rows.len() - hidden);
        let fill = Some((1, theme.raised));
        if !note.is_empty() {
            out.push(VLine { fill, gutter: u16::MAX, ..VLine::new(vec![bar(), span(note.to_string(), fg(theme.faint))]) });
        }
        for (mut row, soft) in rows {
            row.insert(0, bar());
            out.push(VLine { fill, gutter: 2, soft, ..VLine::new(row) });
        }
        if hidden > 0 || open {
            let label = if open { "Show less".into() } else { format!("Show {}", plural(hidden, "more line", "more lines")) };
            out.push(VLine { fill, gutter: 3, hit: Hit::Toggle, ..VLine::new(vec![bar(), span(label, fg(theme.faint))]) });
        }
    }

    fn message(&mut self, head: usize, width: usize, gap: usize, signature: u64) {
        let entry = &mut self.history.events[head];
        let mut layout = entry.layout.take().unwrap_or_default();
        let key = (width, gap, self.generation);
        let mut stream = match layout.stream.take() {
            Some(stream) if stream.key == key => stream,
            _ => {
                layout.lines = vec![VLine::default(); gap];
                Box::new(Stream::new(&self.theme, width))
            }
        };
        stream.key = key;
        let text = message_text(&entry.event.text);
        stream.update(text, self.syntect.as_deref(), &self.theme, &mut layout.lines, gap);
        layout.signature = signature;
        layout.stream = (self.running && head + 1 == self.history.events.len()).then_some(stream);
        self.history.events[head].layout = Some(layout);
    }

    fn tail_lines(&self, limit: usize, link: Link) -> Vec<VLine> {
        let theme = &self.theme;
        let mut out = Vec::new();
        let plain = |glyph, tone: Color, verb, spin| Header { glyph, tone, verb, subject: Span::raw(""), detail: "", meta: Spans::new(), toggles: false, spin };
        match &self.tail {
            Tail::None => {}
            Tail::Working(label) => self.header(link, limit, plain("•", theme.run.mark, label, true), &mut out),
            Tail::Failed(error) => {
                let mut lines = error.lines();
                let subject = span(lines.next().unwrap_or("").to_string(), fg(theme.danger.text));
                out.extend((0..link.gap).map(|_| VLine::default()));
                let rail = span(if link.up { "╰ " } else { "  " }, fg(theme.rail));
                let mut text = vec![subject];
                text.extend(lines.map(|line| span(format!(" {line}"), fg(theme.danger.text))));
                for (index, mut row) in wrap(text, limit.saturating_sub(4), &[]).into_iter().enumerate() {
                    if index == 0 {
                        row.insert(0, span("✗ ", fg(theme.danger.mark).bold()));
                        row.insert(0, rail.clone());
                    } else {
                        row.insert(0, Span::raw("    "));
                    }
                    out.push(VLine { gutter: 4, soft: index > 0, ..VLine::new(row) });
                }
            }
            Tail::Done(text, additions, deletions) => {
                out.extend((0..link.gap).map(|_| VLine::default()));
                let rail = span(if link.up { "╰ " } else { "  " }, fg(theme.rail));
                let mut spans = vec![rail, span("✓ ", fg(theme.ok.mark).bold()), span(text.clone(), fg(theme.dim))];
                spans.extend(counts(*additions as usize, *deletions as usize, theme));
                truncate(&mut spans, limit);
                out.push(VLine { gutter: 4, ..VLine::new(spans) });
            }
            Tail::Gate(text) => {
                out.push(VLine::default());
                let base = out.len();
                Stream::new(theme, limit).update(text, self.syntect.as_deref(), theme, &mut out, base);
            }
        }
        out
    }
}

fn fold_key(rows: &[Row], events: &[Entry]) -> String {
    format!("fold:{}", events[rows[0].head].event.id)
}

fn message_text(text: &str) -> &str {
    let text = text.trim();
    let (body, last) = text.rsplit_once('\n').unwrap_or(("", text));
    let marker = last
        .strip_prefix("ANVIL_")
        .and_then(|rest| rest.split_once(' '))
        .is_some_and(|(word, number)| matches!(word, "GATE" | "ROUTE" | "REASK" | "ESCALATE" | "BLOCKED") && number.bytes().all(|byte| byte.is_ascii_digit()));
    if marker { body.trim_end() } else { text }
}

impl Source for Transcript {
    fn count(&self) -> usize {
        self.items.len()
    }

    fn follows(&self) -> bool {
        !self.history.has_newer
    }

    fn lines(&mut self, item: usize, width: u16) -> &[VLine] {
        let link = self.link(item);
        let signature = self.signature(item, width, link);
        let limit = width as usize;
        match &self.items[item] {
            Item::Prompt => {
                if self.prompt_layout.signature != signature || self.prompt_layout.lines.is_empty() {
                    let mut lines = Vec::new();
                    if self.history.has_older {
                        lines.push(VLine::new(vec![span("  Loading earlier events…", fg(self.theme.faint))]));
                    } else {
                        self.bubble(&self.prompt, "", self.detail.contains_key("prompt"), limit, &mut lines);
                    }
                    self.prompt_layout = Layout { signature, lines, stream: None };
                }
                &self.prompt_layout.lines
            }
            Item::Tail => {
                if self.tail_layout.signature != signature || self.tail_layout.lines.is_empty() {
                    self.tail_layout = Layout { signature, lines: self.tail_lines(limit, link), stream: None };
                }
                &self.tail_layout.lines
            }
            Item::Row(row) => {
                let head = row.head;
                if self.history.events[head].layout.as_ref().is_none_or(|layout| layout.signature != signature) {
                    if self.history.events[head].kind == Kind::Message {
                        self.message(head, limit, link.gap, signature);
                    } else {
                        let lines = self.row_lines(&row.clone(), limit, link);
                        self.history.events[head].layout = Some(Layout { signature, lines, stream: None });
                    }
                }
                self.history.events[head].layout.as_ref().map_or(&[], |layout| &layout.lines)
            }
            Item::Group(rows) | Item::Fold(rows) => {
                let events = &self.history.events;
                let theme = &self.theme;
                let folded = matches!(self.items[item], Item::Fold(_));
                let key = if folded { fold_key(rows, events) } else { events[rows[0].head].event.id.clone() };
                let arrow = if self.open.contains(&key) { "▾" } else { "▸" };
                let kind = events[rows[0].head].kind;
                let mut lines = Vec::new();
                let (subject, label) = match kind {
                    _ if folded => (plural(rows.len(), "earlier step", "earlier steps"), fold_label(rows, events)),
                    Kind::Read => (plural(rows.len(), "read", "reads"), group_label(rows, events, &self.cwd)),
                    Kind::Search => (plural(rows.len(), "search", "searches"), group_label(rows, events, &self.cwd)),
                    _ => (plural(rows.len(), "thought", "thoughts"), group_label(rows, events, &self.cwd)),
                };
                let header = Header {
                    glyph: if folded { "⋯" } else { kind.glyph() },
                    tone: theme.dim,
                    verb: if folded { "" } else { kind.label() },
                    subject: span(subject, fg(if folded { theme.dim } else { theme.soft })),
                    detail: &label,
                    meta: vec![span(format!("  {arrow}"), fg(theme.faint))],
                    toggles: true,
                    spin: false,
                };
                self.header(link, limit, header, &mut lines);
                self.scratch = lines;
                &self.scratch
            }
        }
    }
}

fn group_label(rows: &[Row], events: &[Entry], cwd: &str) -> String {
    let mut names: Vec<String> = Vec::new();
    for row in rows {
        let subject = describe(&events[row.head], cwd).subject;
        if !names.contains(&subject) {
            names.push(subject);
        }
    }
    names.join(if events[rows[0].head].kind == Kind::Think { " " } else { ", " })
}

pub fn step_name(entry: &Entry, failed: bool, cwd: &str) -> String {
    let described = steps::describe(entry, cwd);
    format!("{} · {}{}", described.verb, described.subject, if failed { " · failed" } else { "" })
}
