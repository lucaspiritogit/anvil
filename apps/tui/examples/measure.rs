use anvil_tui::app::{Action, App, Tab};
use anvil_tui::{Msg, net::Client, protocol, theme};
use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Terminal, TerminalOptions, Viewport, backend::CrosstermBackend, layout::Rect};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};
use xai_grok_markdown::ColorLevel;

type Screen = Terminal<CrosstermBackend<std::io::Sink>>;

fn draw(app: &mut App, screen: &mut Screen) {
    screen
        .draw(|frame| {
            let area = frame.area();
            if let Some(position) = app.draw(area, frame.buffer_mut()) {
                frame.set_cursor_position(position);
            }
        })
        .unwrap();
}

fn report(name: &str, mut times: Vec<Duration>) {
    times.sort_unstable();
    let at = |share: f64| times[((times.len() - 1) as f64 * share) as usize].as_secs_f64() * 1000.0;
    println!("{name:<44} n={:<5} p50 {:>6.2} ms   p95 {:>6.2} ms   max {:>6.2} ms", times.len(), at(0.5), at(0.95), at(1.0));
}

fn main() {
    let server = std::env::args().nth(1).expect("usage: measure <fake server address>");
    let (tx, rx) = mpsc::channel();
    let client = Client::new(server, tx);
    client.listen();
    let mut app = App::new(client, theme::DARK, ColorLevel::TrueColor);
    app.receive(Msg::Syntect(Arc::new(theme::DARK.syntect())));
    let size = Rect::new(0, 0, 200, 50);
    let screen = |size| Terminal::with_options(CrosstermBackend::new(std::io::sink()), TerminalOptions { viewport: Viewport::Fixed(size) }).unwrap();
    let mut wide = screen(size);

    let ready = |app: &mut App, screen: &mut Screen, done: &dyn Fn(&App) -> bool| {
        while !done(app) {
            app.receive(rx.recv_timeout(Duration::from_secs(5)).expect("the server stopped answering"));
            draw(app, screen);
        }
    };
    ready(&mut app, &mut wide, &|app| app.online());
    app.run(Action::Open("big".into()));
    ready(&mut app, &mut wide, &|app| app.open.as_ref().is_some_and(|open| open.transcript.history.loaded && !open.transcript.history.has_older));
    println!("events loaded: {}", app.open.as_ref().unwrap().transcript.history.events.len());

    let timed = |app: &mut App, screen: &mut Screen, message: Msg| {
        let start = Instant::now();
        app.receive(message);
        draw(app, screen);
        start.elapsed()
    };
    let paragraphs: String = (0..)
        .map(|index| match index % 9 {
            4 => format!("```ts\nexport const step{index} = async (input: string) => {{\n  return input.length > {index} // check\n}}\n```\n\n"),
            7 => format!("- item **{index}** with `code`\n- another item that is long enough to wrap on a narrow terminal, but not on a wide one\n\n"),
            _ => format!("Paragraph {index} explains **what changed** in `module-{index}` and why the old code was slow, with enough words to wrap more than once.\n\n"),
        })
        .scan(0, |size, part| {
            *size += part.len();
            (*size < 60_000).then_some(part)
        })
        .collect();
    let frame = |end: usize| {
        let event = serde_json::json!({ "id": "live", "taskId": "big", "sequence": 9_000_000, "ts": 1, "stream": "stdout", "kind": "output", "category": "message", "text": &paragraphs[..end] });
        event.to_string()
    };
    let mut streaming = Vec::new();
    let mut typing = Vec::new();
    let mut end = 0;
    while end < paragraphs.len() {
        end = (end + 120).min(paragraphs.len());
        let payload = frame(end);
        let start = Instant::now();
        let event = protocol::decode("task:event", &payload).unwrap().unwrap();
        app.receive(Msg::Server(event));
        draw(&mut app, &mut wide);
        streaming.push(start.elapsed());
        typing.push(timed(&mut app, &mut wide, Msg::Input(Event::Key(KeyEvent::new(KeyCode::Char('a'), KeyModifiers::NONE)))));
    }
    println!("streamed message: {} bytes", paragraphs.len());
    report("streaming: decode, lay out and draw", streaming);
    report("typing while the message grows", typing);

    let wheel = |kind| Msg::Input(Event::Mouse(MouseEvent { kind, column: 120, row: 20, modifiers: KeyModifiers::NONE }));
    report("wheel up through new rows", (0..2_000).map(|_| timed(&mut app, &mut wide, wheel(MouseEventKind::ScrollUp))).collect());
    report("wheel down through laid out rows", (0..2_000).map(|_| timed(&mut app, &mut wide, wheel(MouseEventKind::ScrollDown))).collect());

    let mut jumps = Vec::new();
    for _ in 0..50 {
        for action in [Action::Start, Action::Latest] {
            let start = Instant::now();
            app.run(action);
            draw(&mut app, &mut wide);
            jumps.push(start.elapsed());
        }
    }
    report("jump to the start and the end", jumps);

    let mut resizes = Vec::new();
    for width in 100..200 {
        let mut other = screen(Rect::new(0, 0, width, 50));
        let start = Instant::now();
        draw(&mut app, &mut other);
        resizes.push(start.elapsed());
    }
    report("first frame at a new width", resizes);

    let mut contexts = Vec::new();
    for _ in 0..50 {
        app.run(Action::Tab(Tab::Output));
        draw(&mut app, &mut wide);
        let start = Instant::now();
        app.run(Action::Tab(Tab::Context));
        draw(&mut app, &mut wide);
        contexts.push(start.elapsed());
    }
    report("open the context view", contexts);
}
