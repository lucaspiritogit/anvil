use crate::Msg;
use crate::app::App;
use crate::system;
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use crossterm::event::{self, Event};
#[cfg(unix)]
use crossterm::event::{DisableBracketedPaste, EnableBracketedPaste, KeyboardEnhancementFlags, PopKeyboardEnhancementFlags, PushKeyboardEnhancementFlags};
#[cfg(any(windows, test))]
use crossterm::event::{KeyCode, KeyEventKind, KeyModifiers};
use crossterm::terminal::{BeginSynchronizedUpdate, EndSynchronizedUpdate, EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode};
use crossterm::{cursor, execute, queue};
use ratatui::backend::CrosstermBackend;
use std::io::{self, BufWriter, IsTerminal, Stdout, Write};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::thread;
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;
use xai_grok_markdown::ColorLevel;

static ENTERED: AtomicBool = AtomicBool::new(false);
pub static AWAY: AtomicBool = AtomicBool::new(false);
static INPUT: Mutex<()> = Mutex::new(());
#[cfg(unix)]
const MOUSE_ON: &[u8] = b"\x1b[?1000h\x1b[?1002h\x1b[?1006h";
#[cfg(unix)]
const MOUSE_OFF: &[u8] = b"\x1b[?1006l\x1b[?1002l\x1b[?1000l";
const MAX_COPY: usize = 1024 * 1024;

pub struct Terminal {
    inner: ratatui::Terminal<CrosstermBackend<BufWriter<Stdout>>>,
}

pub fn interactive() -> bool {
    io::stdin().is_terminal() && io::stdout().is_terminal()
}

pub fn color_level() -> ColorLevel {
    let level = xai_grok_markdown::terminal_color_level();
    let _ = xai_grok_markdown::set_color_level(ColorLevel::TrueColor);
    level
}

impl Terminal {
    pub fn enter() -> io::Result<Self> {
        let default = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            restore();
            default(info);
            std::process::exit(101);
        }));
        begin()?;
        let backend = CrosstermBackend::new(BufWriter::with_capacity(64 * 1024, io::stdout()));
        Ok(Self { inner: ratatui::Terminal::new(backend)? })
    }

    pub fn away<T>(&mut self, work: impl FnOnce() -> T) -> io::Result<T> {
        AWAY.store(true, Ordering::SeqCst);
        let input = INPUT.lock();
        restore();
        let result = work();
        let back = begin().and_then(|()| self.inner.clear());
        AWAY.store(false, Ordering::SeqCst);
        drop(input);
        back.map(|()| result)
    }

    pub fn draw(&mut self, app: &mut App) -> io::Result<()> {
        queue!(self.inner.backend_mut(), BeginSynchronizedUpdate)?;
        self.inner.draw(|frame| {
            let area = frame.area();
            if let Some(position) = app.draw(area, frame.buffer_mut()) {
                frame.set_cursor_position(position);
            }
        })?;
        execute!(self.inner.backend_mut(), EndSynchronizedUpdate)
    }
}

fn begin() -> io::Result<()> {
    enable_raw_mode()?;
    ENTERED.store(true, Ordering::SeqCst);
    let mut out = io::stdout();
    execute!(out, EnterAlternateScreen)?;
    #[cfg(unix)]
    {
        execute!(out, EnableBracketedPaste, PushKeyboardEnhancementFlags(KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES))?;
        out.write_all(MOUSE_ON)?;
    }
    #[cfg(windows)]
    execute!(out, event::EnableMouseCapture)?;
    out.flush()
}

pub fn restore() {
    if !ENTERED.swap(false, Ordering::SeqCst) {
        return;
    }
    let mut out = io::stdout();
    #[cfg(unix)]
    {
        let _ = out.write_all(MOUSE_OFF);
        let _ = execute!(out, EndSynchronizedUpdate, PopKeyboardEnhancementFlags, DisableBracketedPaste);
    }
    #[cfg(windows)]
    let _ = execute!(out, EndSynchronizedUpdate, event::DisableMouseCapture);
    let _ = execute!(out, LeaveAlternateScreen, cursor::Show);
    let _ = disable_raw_mode();
}

pub fn copy(text: &str) -> io::Result<()> {
    let end = text.floor_char_boundary(MAX_COPY);
    let mut out = io::stdout();
    write!(out, "\x1b]52;c;{}\x07", BASE64_STANDARD.encode(&text[..end]))?;
    out.flush()
}

pub fn listen(tx: Sender<Msg>) {
    let signals = tx.clone();
    if let Ok(guard) = system::on_signal(move || {
        let _ = signals.send(Msg::Quit);
        thread::sleep(Duration::from_secs(1));
        restore();
        std::process::exit(1);
    }) {
        std::mem::forget(guard);
    }
    thread::spawn(move || {
        loop {
            if AWAY.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(50));
                continue;
            }
            let Ok(input) = INPUT.lock() else { break };
            let events = match event::poll(Duration::from_millis(250)) {
                Ok(true) => read(),
                Ok(false) => continue,
                Err(error) => Err(error),
            };
            drop(input);
            let Ok(events) = events else { break };
            for event in events {
                if tx.send(Msg::Input(event)).is_err() {
                    return;
                }
            }
        }
        let _ = tx.send(Msg::Quit);
    });
}

#[cfg(unix)]
fn read() -> io::Result<Vec<Event>> {
    event::read().map(|event| vec![event])
}

#[cfg(windows)]
fn read() -> io::Result<Vec<Event>> {
    let mut events = vec![event::read()?];
    let mut wait = Duration::ZERO;
    while events.last().and_then(typed).is_some() && event::poll(wait)? {
        let next = event::read()?;
        if !matches!(&next, Event::Key(key) if key.kind == KeyEventKind::Release) {
            events.push(next);
            wait = Duration::from_millis(10);
        }
    }
    Ok(pasted(events))
}

#[cfg(any(windows, test))]
fn typed(event: &Event) -> Option<char> {
    let Event::Key(key) = event else { return None };
    let altgr = KeyModifiers::CONTROL | KeyModifiers::ALT;
    match key.code {
        _ if key.kind == KeyEventKind::Release => None,
        KeyCode::Char(char) if (key.modifiers - KeyModifiers::SHIFT).is_empty() || key.modifiers.contains(altgr) => Some(char),
        KeyCode::Enter if key.modifiers.is_empty() => Some('\n'),
        KeyCode::Tab if key.modifiers.is_empty() => Some('\t'),
        _ => None,
    }
}

#[cfg(any(windows, test))]
fn pasted(mut events: Vec<Event>) -> Vec<Event> {
    let count = events.iter().take_while(|event| typed(event).is_some()).count();
    let text: String = events[..count].iter().filter_map(typed).collect();
    if count > 2 && text.contains(['\n', '\t']) {
        events.splice(..count, [Event::Paste(text)]);
    }
    for event in &mut events {
        if let Event::Key(key) = event
            && matches!(key.code, KeyCode::Char(_))
            && key.modifiers.contains(KeyModifiers::CONTROL | KeyModifiers::ALT)
        {
            key.modifiers -= KeyModifiers::CONTROL | KeyModifiers::ALT;
        }
    }
    events
}

pub fn is_light() -> bool {
    background().or_else(from_environment).is_some_and(|luminance| luminance > 0.5)
}

fn from_environment() -> Option<f32> {
    let value = std::env::var("COLORFGBG").ok()?;
    let background: u8 = value.rsplit(';').next()?.parse().ok()?;
    Some(if matches!(background, 7 | 9..=15) { 1.0 } else { 0.0 })
}

#[cfg(windows)]
fn background() -> Option<f32> {
    None
}

#[cfg(unix)]
fn background() -> Option<f32> {
    let mut out = io::stdout();
    out.write_all(b"\x1b]11;?\x1b\\\x1b[c").ok()?;
    out.flush().ok()?;
    let deadline = Instant::now() + Duration::from_millis(50);
    let mut reply = Vec::new();
    while !answered(&reply) {
        let left = deadline.checked_duration_since(Instant::now())?;
        reply.extend_from_slice(&read_available(left)?);
    }
    parse_background(&String::from_utf8_lossy(&reply))
}

#[cfg(any(unix, test))]
fn answered(reply: &[u8]) -> bool {
    reply.windows(3).position(|part| part == b"\x1b[?").is_some_and(|start| reply[start..].contains(&b'c'))
}

#[cfg(unix)]
fn read_available(timeout: Duration) -> Option<Vec<u8>> {
    let mut poll = libc::pollfd { fd: libc::STDIN_FILENO, events: libc::POLLIN, revents: 0 };
    let mut buffer = [0u8; 256];
    let count = unsafe {
        if libc::poll(&mut poll, 1, timeout.as_millis() as i32) <= 0 {
            return None;
        }
        libc::read(libc::STDIN_FILENO, buffer.as_mut_ptr().cast(), buffer.len())
    };
    (count > 0).then(|| buffer[..count as usize].to_vec())
}

#[cfg(any(unix, test))]
fn parse_background(reply: &str) -> Option<f32> {
    let (_, rest) = reply.split_once("rgb:")?;
    let mut parts = rest.split(['/', '\x1b', '\x07']).take(3).map(|part| {
        let digits = part.get(..part.len().min(4))?;
        let max = 16u32.pow(digits.len() as u32) - 1;
        u32::from_str_radix(digits, 16).ok().map(|value| value as f32 / max.max(1) as f32)
    });
    let (red, green, blue) = (parts.next()??, parts.next()??, parts.next()??);
    Some(0.2126 * red + 0.7152 * green + 0.0722 * blue)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: KeyCode, modifiers: KeyModifiers) -> Event {
        Event::Key(event::KeyEvent::new(code, modifiers))
    }

    #[test]
    fn joins_pasted_lines_and_reads_altgr() {
        let plain = KeyModifiers::NONE;
        let (a, enter) = (key(KeyCode::Char('a'), plain), key(KeyCode::Enter, plain));
        assert_eq!(pasted(vec![a.clone(), enter.clone(), a.clone()]), [Event::Paste("a\na".into())]);
        assert_eq!(pasted(vec![a.clone(), enter.clone()]), [a.clone(), enter.clone()]);
        assert_eq!(pasted(vec![enter.clone()]), [enter]);
        assert_eq!(pasted(vec![key(KeyCode::Char('@'), KeyModifiers::CONTROL | KeyModifiers::ALT)]), [key(KeyCode::Char('@'), plain)]);
        let control = key(KeyCode::Char('n'), KeyModifiers::CONTROL);
        assert_eq!(pasted(vec![control.clone()]), [control]);
    }

    #[test]
    fn reads_the_background_colour() {
        assert!(parse_background("\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b[?62c").unwrap() > 0.9);
        assert!(parse_background("\x1b]11;rgb:16/16/16\x07").unwrap() < 0.2);
        assert_eq!(parse_background("\x1b[?62c"), None);
        assert!(answered(b"\x1b]11;rgb:0/0/0\x07\x1b[?1;2c"));
        assert!(!answered(b"\x1b]11;rgb:0/0/0c"));
    }
}
