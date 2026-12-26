use anvil_tui::terminal::{self, Terminal};
use anvil_tui::{Msg, address, app::App, local::Local, net::Client, theme};
use std::env;
use std::process::ExitCode;
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

const HELP: &str = "Anvil in the terminal

Usage: anvil-tui [--server <address>] [--theme dark|light]
       anvil-tui status
       anvil-tui stop

  --server <address>   Anvil server to use. Default: ANVIL_SERVER_URL, or this computer.
                       Other computers need an https address, such as their Tailscale one.
  --theme <name>       Use dark or light colours. Default: ask the terminal.
  --version            Print the version.

  status               Show the server on this computer.
  stop                 Stop the server that anvil-tui started.

On this computer, anvil-tui uses the Anvil server that is already running. If there is
none, it offers to download one from GitHub into ~/.anvil-composer/server, and starts it.
That server shares its tasks with the Anvil app and keeps running after you quit.

ANVIL_SERVER_PORT (4780) and ANVIL_DATA_DIR (~/.anvil-composer) change the port and folder.";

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
                println!("anvil-tui {}", option_env!("ANVIL_TUI_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")));
                return ExitCode::SUCCESS;
            }
            ("status", None) => return finish(Local::from_environment().map(|local| local.status())),
            #[cfg(windows)]
            ("interrupt", Some(pid)) => return if pid.parse().is_ok_and(anvil_tui::system::send_interrupt) { ExitCode::SUCCESS } else { ExitCode::FAILURE },
            ("stop", None) => return finish(Local::from_environment().and_then(|local| local.stop())),
            ("--server", Some(value)) => server = Some(value),
            ("--theme", Some(value)) if value == "dark" => chosen = Some(theme::DARK),
            ("--theme", Some(value)) if value == "light" => chosen = Some(theme::LIGHT),
            _ => {
                eprintln!("{HELP}");
                return ExitCode::from(2);
            }
        }
    }
    if !terminal::interactive() {
        eprintln!("anvil-tui needs an interactive terminal.");
        return ExitCode::from(2);
    }
    let mut started = false;
    let (address, local) = match server {
        Some(server) => match address::parse(&server) {
            Ok(address) => (address, None),
            Err(error) => {
                eprintln!("{error}");
                return ExitCode::from(2);
            }
        },
        None => {
            let prepared = Local::from_environment().and_then(|mut local| local.ensure().map(|new| (local, new)));
            match prepared {
                Ok((local, new)) => {
                    started = new;
                    (local.address(), Some(local))
                }
                Err(error) => {
                    eprintln!("{error}");
                    return ExitCode::FAILURE;
                }
            }
        }
    };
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
    if address::is_local(&app.client.address) {
        app.here = env::current_dir().ok().map(anvil_tui::folder::repository).and_then(|(path, repository)| Some((anvil_tui::folder::slashed(path.to_str()?), repository)));
    }
    app.local = local;
    app.started = started;
    terminal::listen(tx.clone());
    std::thread::spawn(move || {
        let _ = tx.send(Msg::Syntect(Arc::new(theme.syntect())));
    });
    let result = run(&mut app, &mut terminal, &rx);
    terminal::restore();
    if app.started {
        println!("The Anvil server keeps running, so your tasks continue. Stop it with: anvil-tui stop");
    }
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn finish(result: Result<String, String>) -> ExitCode {
    match result {
        Ok(text) => {
            println!("{text}");
            ExitCode::SUCCESS
        }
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
        if let Some(edit) = app.edit.take() {
            let result = terminal.away(|| anvil_tui::editor::edit(&edit))?;
            app.edited(edit, result);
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
