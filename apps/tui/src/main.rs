use anvil_tui::terminal::{self, Terminal};
use anvil_tui::{Msg, address, app::App, net::Client, theme};
use std::env;
use std::process::ExitCode;
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

const HELP: &str = "Anvil in the terminal

Usage: anvil-tui [--server <address>] [--theme dark|light]

  --server <address>   Anvil server to use. Default: ANVIL_SERVER_URL, or this computer.
                       Other computers need an https address, such as their Tailscale one.
  --theme <name>       Use dark or light colours. Default: ask the terminal.
  --version            Print the version.

No server running? Open the Anvil app, or run `npm run serve` in the Anvil folder.";

fn main() -> ExitCode {
    let mut server = env::var("ANVIL_SERVER_URL").ok().filter(|value| !value.is_empty());
    let mut chosen = None;
    let mut arguments = env::args().skip(1);
    while let Some(argument) = arguments.next() {
        match (argument.as_str(), arguments.next()) {
            ("--help" | "-h", _) => {
                println!("{HELP}");
                return ExitCode::SUCCESS;
            }
            ("--version" | "-V", _) => {
                println!("anvil-tui {}", env!("CARGO_PKG_VERSION"));
                return ExitCode::SUCCESS;
            }
            ("--server", Some(value)) => server = Some(value),
            ("--theme", Some(value)) if value == "dark" => chosen = Some(theme::DARK),
            ("--theme", Some(value)) if value == "light" => chosen = Some(theme::LIGHT),
            _ => {
                eprintln!("{HELP}");
                return ExitCode::from(2);
            }
        }
    }
    let address = match address::parse(server.as_deref().unwrap_or(address::DEFAULT)) {
        Ok(address) => address,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    if !terminal::interactive() {
        eprintln!("anvil-tui needs an interactive terminal.");
        return ExitCode::from(2);
    }
    let (tx, rx) = mpsc::channel();
    let client = Client::new(address, tx.clone());
    client.listen();
    let mut terminal = match Terminal::enter() {
        Ok(terminal) => terminal,
        Err(error) => {
            terminal::restore();
            eprintln!("Could not set up the terminal: {error}");
            return ExitCode::FAILURE;
        }
    };
    let theme = chosen.unwrap_or(if terminal::is_light() { theme::LIGHT } else { theme::DARK });
    let mut app = App::new(client, theme, terminal::color_level());
    terminal::listen(tx.clone());
    std::thread::spawn(move || {
        let _ = tx.send(Msg::Syntect(Arc::new(theme.syntect())));
    });
    let result = run(&mut app, &mut terminal, &rx);
    terminal::restore();
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn run(app: &mut App, terminal: &mut Terminal, rx: &mpsc::Receiver<Msg>) -> std::io::Result<()> {
    const FRAME: Duration = Duration::from_millis(16);
    const INPUT_FRAME: Duration = Duration::from_millis(4);
    const SPIN: Duration = Duration::from_millis(100);
    let mut drawn = Instant::now() - FRAME;
    let mut urgent = false;
    loop {
        let wait = if app.dirty { (if urgent { INPUT_FRAME } else { FRAME }).saturating_sub(drawn.elapsed()) } else { app.next_wake(SPIN).saturating_sub(drawn.elapsed()) };
        let mut next = match rx.recv_timeout(wait) {
            Ok(message) => Some(message),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                app.wake();
                None
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
        };
        while let Some(message) = next {
            urgent |= matches!(message, Msg::Input(_));
            app.receive(message);
            next = rx.try_recv().ok().filter(|_| !app.quit);
        }
        if app.quit {
            return Ok(());
        }
        let limit = if urgent { INPUT_FRAME } else { FRAME };
        if app.dirty && drawn.elapsed() >= limit {
            app.dirty = false;
            urgent = false;
            terminal.draw(app)?;
            drawn = Instant::now();
            if let Some(text) = app.copied.take() {
                terminal::copy(&text)?;
            }
        }
    }
}
