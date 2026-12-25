use crate::history::Entry;
use crate::protocol::{COMPACTED, TaskEvent};
use crate::text::{first_line, relative, split_path};
use std::collections::{HashMap, HashSet};

const KEEP: usize = 12;
const PERMISSION_LOOKBACK: usize = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    User,
    Message,
    Compaction,
    Think,
    Read,
    Search,
    Edit,
    Shell,
    Mcp,
    Tool,
    System,
    Note,
    Result,
    Error,
    Permission,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::User => "You",
            Self::Message => "Message",
            Self::Compaction => "Compacted",
            Self::Think => "Thought",
            Self::Read => "Read",
            Self::Search => "Search",
            Self::Edit => "Edit",
            Self::Shell => "Shell",
            Self::Mcp => "MCP",
            Self::Tool => "Tool",
            Self::System | Self::Permission => "System",
            Self::Note => "Note",
            Self::Result => "Result",
            Self::Error => "Error",
        }
    }

    pub fn glyph(self) -> &'static str {
        match self {
            Self::Think => "∴",
            Self::Read => "→",
            Self::Search => "⌕",
            Self::Edit => "±",
            Self::Shell => "$",
            Self::Mcp => "◆",
            Self::Tool => "◇",
            Self::Error => "✗",
            Self::Note => "!",
            _ => "·",
        }
    }

    pub fn in_chain(self) -> bool {
        !matches!(self, Self::User | Self::Message | Self::Compaction)
    }

    pub fn is_step(self) -> bool {
        self.is_tool() || matches!(self, Self::Think | Self::Error)
    }

    fn is_tool(self) -> bool {
        matches!(self, Self::Read | Self::Search | Self::Edit | Self::Shell | Self::Mcp | Self::Tool)
    }
}

fn starts_word(name: &str, words: &[&str]) -> bool {
    words.iter().any(|word| name.strip_prefix(word).is_some_and(|rest| !rest.starts_with(|next: char| next.is_ascii_alphanumeric() || next == '_')))
}

fn anvil_tool(name: &str) -> bool {
    ["anvil_issue_tracker", "anvil_browser", "anvil_crew"].iter().any(|tool| name.strip_prefix(tool).is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '_', ' '])))
}

pub fn tool_name(name: &str) -> (Option<String>, String) {
    let words = |text: &str| text.trim_start_matches("anvil_").replace(['_', '-'], " ");
    let parts = name
        .strip_prefix("mcp__")
        .and_then(|rest| rest.split_once("__"))
        .or_else(|| name.split_once('/').filter(|(server, _)| !server.contains(' ')))
        .filter(|(server, tool)| !server.is_empty() && !tool.is_empty());
    let Some((server, tool)) = parts else {
        return (None, name.to_string());
    };
    let server = words(server);
    let mut letters = server.chars();
    let capital = letters.next().map(|first| first.to_uppercase().collect::<String>()).unwrap_or_default();
    (Some(capital + letters.as_str()), words(tool))
}

fn tool_kind(event: &TaskEvent) -> Kind {
    let first = first_line(&event.text);
    if anvil_tool(first) {
        return Kind::Mcp;
    }
    if event.edits.as_ref().is_some_and(|edits| !edits.is_empty()) {
        return Kind::Edit;
    }
    let name = first.strip_prefix("mcp__").and_then(|rest| rest.split_once("__")).map_or(first, |(_, tool)| tool).to_ascii_lowercase();
    if starts_word(&name, &["read", "view"]) {
        Kind::Read
    } else if ["edit", "multiedit", "multi_edit", "write", "notebookedit", "notebook_edit", "applypatch", "apply_patch", "str_replace", "create"]
        .iter()
        .any(|word| name.starts_with(word))
    {
        Kind::Edit
    } else if starts_word(&name, &["bash", "shell", "terminal", "exec", "execute", "run", "command", "powershell", "sh"]) {
        Kind::Shell
    } else if starts_word(&name, &["grep", "glob", "search", "find", "ls", "list", "websearch", "web search", "webfetch", "web fetch", "fetch", "codebase_search", "rg", "ripgrep"])
    {
        Kind::Search
    } else if tool_name(first).0.is_some() {
        Kind::Mcp
    } else {
        Kind::Tool
    }
}

pub fn is_result(event: &TaskEvent) -> bool {
    event.category == "tool_result" || event.id.starts_with("tool-result:")
}

pub fn user_text(event: &TaskEvent) -> Option<(&str, &str)> {
    if event.category != "system" || event.stream != "system" {
        return None;
    }
    let (head, body) = event.text.split_once('\n')?;
    let note = head.strip_prefix("You")?.strip_suffix(':')?;
    if note.is_empty() {
        return Some(("", body));
    }
    let note = note.strip_prefix(" (")?.strip_suffix(')')?;
    (!note.contains(')')).then_some((note, body))
}

fn permission(event: &TaskEvent) -> Option<(bool, &str)> {
    if event.category != "system" {
        return None;
    }
    let (word, title) = event.text.split_once(" tool permission: ")?;
    match word {
        "Allowed" => Some((true, title)),
        "Cancelled" => Some((false, title)),
        _ => None,
    }
}

pub fn kind(event: &TaskEvent) -> Kind {
    if event.category == "tool_use" {
        return tool_kind(event);
    }
    if is_result(event) {
        return if event.category == "error" { Kind::Error } else { Kind::Result };
    }
    if event.kind == "did_not_commit" {
        return if event.text.starts_with("$ git ") { Kind::Shell } else { Kind::Note };
    }
    match &*event.category {
        "message" => Kind::Message,
        "thinking" => Kind::Think,
        "error" => Kind::Error,
        _ if &*event.text == COMPACTED => Kind::Compaction,
        _ if user_text(event).is_some() => Kind::User,
        _ if permission(event).is_some() => Kind::Permission,
        _ => Kind::System,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Row {
    pub head: usize,
    pub result: Option<usize>,
    pub allowed: Option<bool>,
}

impl Row {
    pub fn failed(&self, events: &[Entry]) -> bool {
        self.allowed == Some(false) || events[self.result.unwrap_or(self.head)].event.category == "error"
    }

    fn media(&self, events: &[Entry]) -> bool {
        [Some(self.head), self.result].into_iter().flatten().any(|index| events[index].event.media.as_ref().is_some_and(|media| !media.is_empty()))
    }
}

pub fn rows(events: &[Entry]) -> Vec<Row> {
    let mut rows: Vec<Row> = Vec::with_capacity(events.len());
    let mut results: HashMap<&str, usize> = HashMap::new();
    let mut uses: HashSet<&str> = HashSet::new();
    for (index, entry) in events.iter().enumerate() {
        if let Some(id) = entry.event.id.strip_prefix("tool-result:") {
            results.insert(id, index);
        } else if let Some(id) = entry.event.id.strip_prefix("tool-use:") {
            uses.insert(id);
        }
    }
    let mut taken = vec![false; events.len()];
    for (index, entry) in events.iter().enumerate() {
        if taken[index] {
            continue;
        }
        if entry.kind == Kind::Permission
            && let Some((allowed, title)) = permission(&entry.event)
            && let Some(owner) = permission_owner(&rows, events, &entry.event, title)
        {
            rows[owner].allowed = Some(allowed);
            continue;
        }
        let result = if entry.event.category == "tool_use" {
            let own = entry.event.id.strip_prefix("tool-use:").and_then(|id| results.get(id).copied()).filter(|own| *own > index);
            own.or_else(|| {
                let next = events.get(index + 1).filter(|next| is_result(&next.event))?;
                let owned = next.event.id.strip_prefix("tool-result:").is_some_and(|id| uses.contains(id));
                (!owned).then_some(index + 1)
            })
        } else {
            None
        };
        if let Some(result) = result {
            taken[result] = true;
        }
        rows.push(Row { head: index, result, allowed: None });
    }
    rows
}

fn permission_owner(rows: &[Row], events: &[Entry], event: &TaskEvent, title: &str) -> Option<usize> {
    let mut nearest = None;
    for index in (rows.len().saturating_sub(PERMISSION_LOOKBACK)..rows.len()).rev() {
        let owner = &events[rows[index].head].event;
        if owner.category != "tool_use" || rows[index].allowed.is_some() || owner.worker_id != event.worker_id {
            continue;
        }
        if owner.text.contains(title) || owner.title.as_deref() == Some(title) {
            return Some(index);
        }
        nearest = nearest.or(Some(index));
    }
    nearest
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Item {
    Prompt,
    Row(Row),
    Group(Vec<Row>),
    Fold(Vec<Row>),
    Tail,
}

impl Item {
    pub fn rows(&self) -> &[Row] {
        match self {
            Self::Row(row) => std::slice::from_ref(row),
            Self::Group(rows) | Self::Fold(rows) => rows,
            Self::Prompt | Self::Tail => &[],
        }
    }

    pub fn head(&self) -> Option<usize> {
        self.rows().first().map(|row| row.head)
    }

    pub fn contains(&self, event: usize) -> bool {
        self.rows().iter().any(|row| row.head == event || row.result == Some(event))
    }
}

fn shares(row: &Row, first: &Row, events: &[Entry]) -> bool {
    let kind = events[row.head].kind;
    matches!(kind, Kind::Read | Kind::Search | Kind::Think)
        && kind == events[first.head].kind
        && events[row.head].event.worker_id == events[first.head].event.worker_id
        && [row, first].iter().all(|row| row.allowed.is_none() && !row.failed(events) && !row.media(events))
}

fn may_fold(node: &[Row], events: &[Entry]) -> bool {
    !matches!(events[node[0].head].kind, Kind::Shell | Kind::Edit | Kind::Error) && !node.iter().any(|row| row.failed(events) || row.media(events))
}

pub fn fold(rows: Vec<Row>, events: &[Entry], open: &HashSet<String>) -> Vec<Item> {
    let mut items = Vec::with_capacity(rows.len());
    let mut chain: Vec<Vec<Row>> = Vec::new();
    for row in rows {
        if !events[row.head].kind.in_chain() {
            fold_chain(&mut chain, events, open, &mut items);
            items.push(Item::Row(row));
            continue;
        }
        match chain.last_mut() {
            Some(node) if shares(&row, &node[0], events) => node.push(row),
            _ => chain.push(vec![row]),
        }
    }
    fold_chain(&mut chain, events, open, &mut items);
    items
}

fn fold_chain(chain: &mut Vec<Vec<Row>>, events: &[Entry], open: &HashSet<String>, items: &mut Vec<Item>) {
    let push_node = |items: &mut Vec<Item>, node: Vec<Row>| {
        let expanded = open.contains(&events[node[0].head].event.id);
        if node.len() == 1 {
            items.extend(node.into_iter().map(Item::Row));
        } else {
            items.push(Item::Group(node.clone()));
            if expanded {
                items.extend(node.into_iter().map(Item::Row));
            }
        }
    };
    let cutoff = chain.len().saturating_sub(KEEP);
    let mut earlier: Vec<Vec<Row>> = Vec::new();
    let flush = |items: &mut Vec<Item>, earlier: &mut Vec<Vec<Row>>| {
        let nodes = std::mem::take(earlier);
        if nodes.len() >= 2 {
            let key = format!("fold:{}", events[nodes[0][0].head].event.id);
            items.push(Item::Fold(nodes.concat()));
            if !open.contains(&key) {
                return;
            }
        }
        for node in nodes {
            push_node(items, node);
        }
    };
    for (position, node) in std::mem::take(chain).into_iter().enumerate() {
        if position < cutoff && may_fold(&node, events) {
            earlier.push(node);
            continue;
        }
        flush(items, &mut earlier);
        push_node(items, node);
    }
    flush(items, &mut earlier);
}

pub fn fold_label(rows: &[Row], events: &[Entry]) -> String {
    let nouns = [
        (Kind::Read, "read", "reads"),
        (Kind::Search, "search", "searches"),
        (Kind::Tool, "tool call", "tool calls"),
        (Kind::Note, "note", "notes"),
        (Kind::Result, "result", "results"),
        (Kind::Think, "thought", "thoughts"),
        (Kind::System, "system event", "system events"),
    ];
    let count = |wanted: Kind| {
        rows.iter()
            .filter(|row| match events[row.head].kind {
                Kind::Mcp => wanted == Kind::Tool,
                Kind::Permission => wanted == Kind::System,
                kind => kind == wanted,
            })
            .count()
    };
    nouns
        .iter()
        .map(|(kind, one, many)| (count(*kind), one, many))
        .filter(|(count, ..)| *count > 0)
        .map(|(count, one, many)| crate::text::plural(count, one, many))
        .collect::<Vec<_>>()
        .join(", ")
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Description {
    pub verb: String,
    pub subject: String,
    pub detail: String,
    pub input: Option<String>,
}

pub fn describe(entry: &Entry, cwd: &str) -> Description {
    let event = &entry.event;
    let (name, rest) = event.text.split_once('\n').unwrap_or((&event.text, ""));
    let name = name.trim();
    let intent = event.title.as_deref().map(first_line).unwrap_or("");
    let target = relative(first_line(rest), cwd);
    let verb = entry.kind.label().to_string();
    let input = (!rest.trim().is_empty()).then(|| rest.trim_end().to_string());
    let long = input.clone().filter(|input| input.contains('\n') || input.len() > 80);
    let or = |first: &str, second: &str| if first.is_empty() { second.to_string() } else { first.to_string() };
    match entry.kind {
        Kind::Edit | Kind::Read => {
            let paths: Vec<&str> = match event.edits.as_deref() {
                Some(edits) if !edits.is_empty() => edits.iter().map(|edit| relative(&edit.path, cwd)).collect(),
                _ => rest.lines().map(|line| relative(line.trim(), cwd)).filter(|line| !line.is_empty()).take(if entry.kind == Kind::Read { usize::MAX } else { 1 }).collect(),
            };
            let (subject, detail) = match paths.as_slice() {
                [] => (or(intent, name), String::new()),
                [path] => {
                    let (file, folder) = split_path(path);
                    (file.to_string(), if intent.is_empty() { folder.to_string() } else { format!("{folder}  {intent}").trim().to_string() })
                }
                paths => (format!("{} files", paths.len()), paths.iter().map(|path| split_path(path).0).collect::<Vec<_>>().join(", ")),
            };
            Description { verb, subject, detail, input: None }
        }
        Kind::Shell if event.category == "tool_use" => Description {
            verb,
            subject: or(first_line(rest), &or(intent, name)),
            detail: if rest.trim().is_empty() { String::new() } else { intent.to_string() },
            input: input.map(|input| format!("$ {input}")),
        },
        Kind::Shell => Description { verb: "Git".into(), subject: name.trim_start_matches("$ ").to_string(), detail: String::new(), input: input.map(|input| input.to_string()) },
        Kind::Search => Description { verb, subject: or(target, &or(intent, name)), detail: if target.is_empty() { String::new() } else { intent.to_string() }, input: long },
        Kind::Mcp | Kind::Tool => {
            let (server, tool) = tool_name(name);
            Description { verb: server.unwrap_or(verb), subject: tool, detail: format!("{target}  {intent}").trim().to_string(), input: long }
        }
        _ => {
            let subject = first_line(event.text.trim_start()).to_string();
            let more = event.text.trim().contains('\n') || event.text.len() > 60;
            Description { verb, subject, detail: String::new(), input: more.then(|| event.text.trim().to_string()) }
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::text::Text;

    pub fn event(id: &str, category: &str, text: &str) -> TaskEvent {
        TaskEvent {
            id: id.into(),
            task_id: "t".into(),
            sequence: None,
            worker_id: None,
            ts: 0,
            stream: if category == "system" { "system" } else { "stdout" }.into(),
            kind: "output".into(),
            category: category.into(),
            text: Text::new(text),
            title: None,
            edits: None,
            media: None,
        }
    }

    pub fn entries(events: Vec<TaskEvent>) -> Vec<Entry> {
        events.into_iter().map(Entry::new).collect()
    }

    #[test]
    fn classifies_tools() {
        for (text, expected) in [
            ("Read\nsrc/a.ts", Kind::Read),
            ("ReadMcp\nx", Kind::Tool),
            ("Bash\nls", Kind::Shell),
            ("exec_command\nls", Kind::Tool),
            ("Grep\nfoo", Kind::Search),
            ("WebFetch\nhttps://a", Kind::Search),
            ("MultiEdit\na", Kind::Edit),
            ("anvil_browser/take_snapshot\nhttp://x", Kind::Mcp),
            ("anvil_browserless\nx", Kind::Tool),
            ("mcp__github__list_issues\nx", Kind::Mcp),
            ("mcp__files__read\nx", Kind::Read),
            ("TodoWrite\nx", Kind::Tool),
        ] {
            assert_eq!(kind(&event("e", "tool_use", text)), expected, "{text}");
        }
    }

    #[test]
    fn names_the_server_of_a_tool() {
        assert_eq!(tool_name("anvil_browser/take_snapshot"), (Some("Browser".into()), "take snapshot".into()));
        assert_eq!(tool_name("mcp__github__create_pr"), (Some("Github".into()), "create pr".into()));
        assert_eq!(tool_name("TodoWrite"), (None, "TodoWrite".into()));
    }

    #[test]
    fn pairs_results_and_permissions_with_their_tool() {
        let events = entries(vec![
            event("u1", "tool_use", "Bash\nnpm test"),
            event("p1", "system", "Cancelled tool permission: npm test"),
            event("u2", "tool_use", "Bash\nls"),
            event("r2", "tool_result", "a"),
            event("m", "message", "done"),
        ]);
        let rows = rows(&events);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].allowed, Some(false));
        assert!(rows[0].failed(&events));
        assert_eq!(rows[1].result, Some(3));
    }

    #[test]
    fn pairs_parallel_calls_by_id() {
        let events = entries(vec![
            event("tool-use:a", "tool_use", "Bash\nsleep 1"),
            event("tool-use:b", "tool_use", "Bash\nls"),
            event("tool-result:b", "tool_result", "file"),
            event("tool-result:a", "error", "failed"),
        ]);
        let rows = rows(&events);
        assert_eq!(rows.iter().map(|row| (row.head, row.result)).collect::<Vec<_>>(), [(0, Some(3)), (1, Some(2))]);
        assert!(rows[0].failed(&events) && !rows[1].failed(&events));
    }

    #[test]
    fn recognises_a_user_turn() {
        assert_eq!(user_text(&event("a", "system", "You:\nhello\nthere")), Some(("", "hello\nthere")));
        assert_eq!(user_text(&event("a", "system", "You (queued):\nhello")), Some(("queued", "hello")));
        assert_eq!(user_text(&event("a", "system", "Your turn:\nhello")), None);
        assert_eq!(user_text(&event("a", "message", "You:\nhello")), None);
    }

    fn long_chain() -> Vec<Entry> {
        let mut events = Vec::new();
        for index in 0..30 {
            let (text, category) = match index % 3 {
                0 => ("Read\na.ts", "tool_result"),
                1 => ("TodoWrite\nx", "tool_result"),
                _ if index == 5 => ("Read\nmissing.ts", "error"),
                _ => ("Bash\nnpm test", "tool_result"),
            };
            events.push(event(&format!("u{index}"), "tool_use", text));
            events.push(event(&format!("tool-result:{index}"), category, "out"));
        }
        entries(events)
    }

    #[test]
    fn folding_never_hides_commands_or_failures() {
        let events = long_chain();
        let items = fold(rows(&events), &events, &HashSet::new());
        assert!(items.iter().any(|item| matches!(item, Item::Fold(_))));
        for item in &items {
            if let Item::Fold(rows) = item {
                for row in rows {
                    assert!(!row.failed(&events) && events[row.head].kind != Kind::Shell);
                }
            }
        }
        let shells = items.iter().filter(|item| matches!(item, Item::Row(row) if events[row.head].kind == Kind::Shell)).count();
        assert_eq!(shells, 9);
        assert!(items.iter().any(|item| matches!(item, Item::Row(row) if row.failed(&events))));
        let hidden: usize = items.iter().map(|item| if let Item::Fold(rows) = item { rows.len() } else { 0 }).sum();
        let shown = items.iter().filter(|item| matches!(item, Item::Row(_))).count();
        assert_eq!(hidden + shown, 30);
    }

    #[test]
    fn an_open_fold_shows_every_step() {
        let events = long_chain();
        let open: HashSet<String> = events.iter().map(|entry| format!("fold:{}", entry.event.id)).collect();
        let items = fold(rows(&events), &events, &open);
        assert_eq!(items.iter().filter(|item| matches!(item, Item::Row(_))).count(), 30);
    }

    #[test]
    fn neighbouring_reads_share_a_node() {
        let events = entries((0..4).map(|index| event(&format!("u{index}"), "tool_use", "Read\na.ts")).collect());
        assert!(matches!(&fold(rows(&events), &events, &HashSet::new())[..], [Item::Group(rows)] if rows.len() == 4));
        let items = fold(rows(&events), &events, &HashSet::from(["u0".into()]));
        assert_eq!(items.len(), 5);
    }

    #[test]
    fn describes_the_command_that_ran() {
        let mut shell = event("a", "tool_use", "Bash\nnpm test -- net/");
        shell.title = Some(Text::new("Run the network tests"));
        let described = describe(&Entry::new(shell), "/w");
        assert_eq!(described.subject, "npm test -- net/");
        assert_eq!(described.detail, "Run the network tests");
        assert_eq!(described.input.as_deref(), Some("$ npm test -- net/"));
        let read = describe(&Entry::new(event("a", "tool_use", "Read\n/w/src/net/stream.ts")), "/w");
        assert_eq!((&*read.subject, &*read.detail), ("stream.ts", "src/net"));
        let browser = describe(&Entry::new(event("a", "tool_use", "anvil_browser/take_snapshot\nhttp://x")), "/w");
        assert_eq!((&*browser.verb, &*browser.subject, &*browser.detail), ("Browser", "take snapshot", "http://x"));
    }
}
