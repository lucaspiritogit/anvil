use anvil_tui::app::{Action, App, ListRow, Tab};
use anvil_tui::net::{Client, Link};
use anvil_tui::{Msg, protocol, theme};
use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use serde_json::{Value, json};
use std::sync::mpsc;
use xai_grok_markdown::ColorLevel;

fn task(id: &str, title: &str, status: &str, delivery: &str) -> Value {
    json!({ "id": id, "workspaceId": "w", "projectId": "p", "agentId": "codex", "agentLabel": "Codex", "prompt": title, "title": title, "cwd": "/work", "status": status,
        "deliveryStatus": delivery, "startedAt": 1, "endedAt": 1_000, "inputTokens": 0, "outputTokens": 0, "cachedTokens": 0, "totalTokens": 0, "costUsd": null,
        "filesChanged": 0, "additions": 0, "deletions": 0, "triage": { "seenAt": 2_000 }, "contextUsed": 50_000, "contextSize": 200_000 })
}

fn app() -> App {
    let (tx, _) = mpsc::channel();
    let mut app = App::new(Client::new("http://127.0.0.1:9".into(), tx), theme::DARK, ColorLevel::TrueColor);
    let workspace = json!({ "id": "w", "name": "Default", "createdAt": 1 });
    let mut waiting = task("ask", "Pick a library", "pending", "preparing");
    waiting["factoryRun"] = json!({ "name": "Plan", "stage": "plan", "gateKind": "approval", "waitingFor": "Use the small one?" });
    let snapshot = json!({ "workspaces": [workspace], "workspace": workspace, "settings": { "autoCompactContext": true, "contextCompactionThreshold": 75 },
        "preferences": { "composer": { "agentId": "codex", "modelsByAgent": {}, "reasoningByAgentModel": {} } },
        "projects": [{ "id": "p", "name": "Anvil", "path": "/work", "createdAt": 1 }],
        "tasks": [task("one", "Fix the banner", "succeeded", "no_changes"), waiting], "taskResultNotices": [] });
    let agents = json!([{ "id": "codex", "label": "Codex", "command": "codex", "args": [], "description": "", "supportsSteering": true }]);
    app.receive(Msg::Link(Link::Online { snapshot: serde_json::from_value(snapshot).unwrap(), agents: serde_json::from_value(agents).unwrap() }));
    app
}

fn event(app: &mut App, sequence: i64, id: &str, category: &str, text: &str) {
    let payload = json!({ "id": id, "taskId": "one", "sequence": sequence, "ts": sequence, "stream": "stdout", "kind": "output", "category": category, "text": text });
    app.receive(Msg::Server(protocol::decode("task:event", &payload.to_string()).unwrap().unwrap()));
}

fn screen(app: &mut App, width: u16, height: u16) -> Vec<String> {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
    terminal
        .draw(|frame| {
            app.draw(frame.area(), frame.buffer_mut());
        })
        .unwrap();
    let buffer = terminal.backend().buffer();
    (0..height).map(|y| (0..width).map(|x| buffer[(x, y)].symbol()).collect::<String>().trim_end().to_string()).collect()
}

fn press(app: &mut App, code: KeyCode) {
    app.receive(Msg::Input(Event::Key(KeyEvent::new(code, KeyModifiers::NONE))));
}

#[test]
fn lists_tasks_by_what_they_need() {
    let mut app = app();
    press(&mut app, KeyCode::Esc);
    let lines = screen(&mut app, 60, 14);
    let expected = [
        "",
        " ▟▙ Anvil  Default ▾",
        "",
        "  / Filter",
        "",
        "  Tasks  2",
        "  Needs you  1",
        "  ? Pick a library  Anvil",
        "",
        "  Done  1",
        "  ✓ Fix the banner  Anvil",
        "",
        "  ● 127.0.0.1:9",
        "",
    ];
    for (line, expected) in lines.iter().zip(expected) {
        assert!(line.replace('▎', " ").starts_with(expected), "{line:?} should start with {expected:?}\n{}", lines.join("\n"));
    }
}

#[test]
fn draws_the_chain_in_run_order_with_failures_open() {
    let mut app = app();
    app.run(Action::Open("one".into()));
    event(&mut app, 1, "tool-use:1", "tool_use", "Read\n/work/src/banner.ts");
    event(&mut app, 2, "tool-result:1", "tool_result", "a\nb");
    event(&mut app, 3, "tool-use:2", "tool_use", "Bash\nnpm test");
    event(&mut app, 4, "tool-result:2", "error", "1 test failed\u{1b}[2J");
    event(&mut app, 5, "say", "message", "The **banner** works.");
    let lines = screen(&mut app, 80, 20);
    let expected = [
        "  ┃ Fix the banner",
        "",
        "  ╭ → Read     banner.ts  src  2 lines",
        "  ╰ $ Shell    npm test  failed",
        "          1 test failed",
        "",
        "    The banner works.",
        "",
        "    ✓ Done",
    ];
    let start = lines.iter().position(|line| line.contains("┃ Fix the banner")).unwrap();
    let shown: Vec<&str> = lines[start..start + expected.len()].iter().map(|line| line.trim_start()).collect();
    assert_eq!(shown, expected.map(str::trim_start), "\n{}", lines.join("\n"));
    assert!(lines[1].contains("2 steps") && lines[1].contains("25%"), "{}", lines[1]);
}

#[test]
fn a_step_opens_and_closes_from_the_keyboard() {
    let mut app = app();
    app.run(Action::Open("one".into()));
    event(&mut app, 1, "tool-use:1", "tool_use", "Bash\nls");
    event(&mut app, 2, "tool-result:1", "tool_result", "first\nsecond");
    assert!(!screen(&mut app, 80, 20).join("\n").contains("second"));
    press(&mut app, KeyCode::Tab);
    press(&mut app, KeyCode::Enter);
    assert!(screen(&mut app, 80, 20).join("\n").contains("second"));
    press(&mut app, KeyCode::Enter);
    assert!(!screen(&mut app, 80, 20).join("\n").contains("second"));
}

#[test]
fn shows_the_gate_and_the_measured_context() {
    let mut app = app();
    app.run(Action::Open("ask".into()));
    let text = screen(&mut app, 80, 24).join("\n");
    for part in ["Use the small one?", "1 Approve", "2 Request changes", "3 Stop"] {
        assert!(text.contains(part), "{part}\n{text}");
    }
    app.run(Action::Tab(Tab::Context));
    let text = screen(&mut app, 80, 24).join("\n");
    assert!(text.contains("50K of 200K tokens") && text.contains("Compacts automatically at 75%"), "{text}");
}

#[test]
fn draws_at_any_size() {
    let mut app = app();
    app.run(Action::Open("one".into()));
    event(&mut app, 1, "say", "message", "汉字 👩‍💻 | a | b |\n\n```rs\nfn main() {}\n```");
    for action in [
        None,
        Some(Action::Open("ask".into())),
        Some(Action::Tab(Tab::Context)),
        Some(Action::Tab(Tab::Changes)),
        Some(Action::Help),
        Some(Action::NewTask),
        Some(Action::Factories),
    ] {
        if let Some(action) = action {
            app.modal = None;
            app.run(action);
        }
        for width in 1..70 {
            for height in [1, 2, 3, 5, 8, 13, 30] {
                screen(&mut app, width, height);
            }
        }
    }
}

#[test]
fn masks_an_api_key_and_leaves_it_out_of_the_composer() {
    let mut app = app();
    app.agents[0].id = "openrouter".into();
    press(&mut app, KeyCode::Esc);
    press(&mut app, KeyCode::Char('s'));
    press(&mut app, KeyCode::Enter);
    press(&mut app, KeyCode::Enter);
    app.receive(Msg::Input(Event::Paste("sk-secret\n".into())));
    let shown = screen(&mut app, 80, 24).join("\n");
    assert!(shown.contains("❯ •••••••••") && !shown.contains("secret"), "{shown}");
    press(&mut app, KeyCode::Esc);
    press(&mut app, KeyCode::Enter);
    assert!(screen(&mut app, 80, 24).join("\n").contains("Paste the API key"));
    assert!(app.sent.is_empty() && app.drafts.is_empty() && app.copied.is_none());
}

#[test]
fn guides_the_first_run_at_every_size() {
    let mut app = app();
    app.tasks.clear();
    app.world.projects.clear();
    app.here = Some(("/work/site".into(), true));
    app.list_changed();
    for (width, height) in [(30, 8), (80, 24), (120, 40)] {
        screen(&mut app, width, height);
    }
    assert!(screen(&mut app, 80, 24).join("\n").contains("add site as a project"));
    app.run(Action::AddProject);
    let shown = screen(&mut app, 80, 24).join("\n");
    assert!(shown.contains("Add this folder as a project?") && shown.contains("/work/site"), "{shown}");
    for (width, height) in [(30, 8), (31, 9), (200, 50)] {
        screen(&mut app, width, height);
    }
}

#[test]
fn keeps_sessions_and_their_tasks_apart_from_other_tasks() {
    let mut app = app();
    for (id, title, status, delivery, kind, parent) in [
        ("s", "Plan the release", "succeeded", "no_changes", "session", None),
        ("busy", "Write the notes", "running", "working", "task", Some("s")),
        ("quiet", "Check the links", "succeeded", "approved", "task", Some("s")),
        ("orphan", "Lost its session", "succeeded", "approved", "task", Some("gone")),
    ] {
        let mut value = task(id, title, status, delivery);
        value["kind"] = json!(kind);
        value["parentTaskId"] = json!(parent);
        app.tasks.insert(id.into(), serde_json::from_value(value).unwrap());
    }
    app.list_changed();
    let row = |id: &str| ListRow::Task(id.into());
    assert_eq!(app.rows[..5], [ListRow::Section("Sessions", 1), row("s"), row("busy"), ListRow::Gap, ListRow::Section("Tasks", 3)]);
    assert!(app.rows.contains(&row("orphan")) && !app.rows.contains(&row("quiet")));
    app.run(Action::Open("s".into()));
    assert_eq!(app.rows.iter().filter(|other| [row("busy"), row("quiet")].contains(other)).count(), 2);
    assert!(screen(&mut app, 120, 40).join("\n").contains("Session  Anvil / Plan the release"));
    app.run(Action::NewTask);
    app.filter = "links".into();
    app.list_changed();
    assert_eq!(app.rows, [ListRow::Section("Sessions", 1), row("s"), row("quiet")]);
}

#[test]
fn starts_on_a_message_box_that_keeps_its_text() {
    let mut app = app();
    for char in "sway".chars() {
        press(&mut app, KeyCode::Char(char));
    }
    let shown = screen(&mut app, 120, 40).join("\n");
    for part in ["sway", " Codex ", " Task ", " Anvil "] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    app.run(Action::Open("one".into()));
    app.run(Action::NewTask);
    assert!(screen(&mut app, 120, 40).join("\n").contains("sway"));
    press(&mut app, KeyCode::Tab);
    assert!(screen(&mut app, 120, 40).join("\n").contains("←/→ change"));
    press(&mut app, KeyCode::Char('!'));
    assert!(screen(&mut app, 120, 40).join("\n").contains("sway!"));
}

fn workflows(app: &mut App) {
    let options = json!({ "selected": "agent", "options": [
        { "id": "agent", "kind": "agent", "label": "Single agent", "description": "" },
        { "id": "council", "kind": "crew", "label": "Council of models", "description": "Several models plan." },
        { "id": "factory:bad", "kind": "factory", "label": "Broken", "description": "", "error": "No stages" }] });
    app.workflows = Some(serde_json::from_value(options).unwrap());
}

#[test]
fn offers_workflows_only_when_the_server_knows_them() {
    let mut app = app();
    for _ in 0..4 {
        press(&mut app, KeyCode::Tab);
    }
    assert!(screen(&mut app, 120, 40).join("\n").contains("Project   ←/→ change"));
    app.run(Action::NewTask);
    workflows(&mut app);
    for _ in 0..4 {
        press(&mut app, KeyCode::Tab);
    }
    press(&mut app, KeyCode::Right);
    let shown = screen(&mut app, 120, 40).join("\n");
    assert!(shown.contains("Workflow   ←/→ change") && shown.contains(" Council of models "), "{shown}");
    press(&mut app, KeyCode::Right);
    assert!(screen(&mut app, 120, 40).join("\n").contains(" Single agent "));
}

#[test]
fn draws_a_factory_in_the_order_of_its_file_at_any_size() {
    let mut app = app();
    workflows(&mut app);
    app.run(Action::Factories);
    let factory = json!({ "id": "f", "revision": "1", "name": "Ship\u{1b}[2J it", "files": { "factory.yaml": "" }, "errors": [], "defaultModel": { "agentId": "codex", "model": "m" },
        "blueprint": { "worker": "lead", "start": { "to": "write" }, "x-anvil-strategy": { "profile": "balanced", "strong": { "agentId": "codex", "model": "big" } }, "stages": {
            "write": { "worker": "lead", "to": "check" }, "check": { "worker": "lead", "x-anvil-tier": "strong", "to": [{ "stage": "write", "when": "It \u{1b}[31mfailed" }, { "stage": "end", "when": "Done" }] } } } });
    app.factories.open = Some(serde_json::from_value(factory).unwrap());
    let shown = screen(&mut app, 120, 40).join("\n");
    let place = |part: &str| shown.find(part).unwrap_or_else(|| panic!("{part}\n{shown}"));
    assert!(place("├ Write  Lead  Codex · m  (default)") < place("├ Check  Lead  Codex · big  (strategy)"));
    assert!(shown.contains("→ Write  It failed") && shown.contains("Factories / Ship it") && !shown.contains('\u{1b}'), "{shown}");
    for width in 1..70 {
        for height in [1, 5, 8, 13, 30] {
            screen(&mut app, width, height);
        }
    }
}

#[test]
fn shows_a_crew_that_waits_for_its_pattern() {
    let mut app = app();
    app.tasks.get_mut("one").unwrap().crew_pattern = Some("single".into());
    app.run(Action::Open("one".into()));
    app.run(Action::Tab(Tab::Crew));
    assert!(screen(&mut app, 100, 30).join("\n").contains("Loading the crew…"));
    let crew = json!({ "crew": { "taskId": "one", "pattern": "single", "workflow": { "auto": true, "roles": {} }, "stage": "Confirm", "round": 0, "status": "waiting", "updatedAt": 1 },
        "workers": [], "messages": [], "items": [], "results": [{ "kind": "triage", "payload": { "pattern": "lanes", "reasons": ["Two\u{1b}[2J parts"], "complexity": "split" } }] });
    app.receive(Msg::Server(protocol::decode("crew:updated", &crew.to_string()).unwrap().unwrap()));
    let shown = screen(&mut app, 100, 30).join("\n");
    for part in ["Start with split into lanes?", "· Two parts", "? Triage ─ ○ Build", "Choose another pattern…"] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    for width in 1..70 {
        for height in [1, 5, 8, 13, 30] {
            screen(&mut app, width, height);
        }
    }
}
