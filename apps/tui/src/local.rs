use crate::protocol::{Health, Snapshot};
use crate::release::{self, Archive, version};
use crate::text::{clean, plural};
use std::env;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const MAX_LOG: u64 = 1024 * 1024;
const KEPT_LOG: u64 = 256 * 1024;
const START: Duration = Duration::from_secs(90);
const STOP: Duration = Duration::from_secs(15);

enum Port {
    Free,
    Starting,
    Ready,
    Foreign,
}

#[derive(Clone)]
pub struct Local {
    data: PathBuf,
    root: PathBuf,
    port: u16,
}

struct Work(PathBuf);

impl Drop for Work {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Interrupt {
    handle: signal_hook::iterator::Handle,
    work: Arc<Mutex<Option<PathBuf>>>,
}

impl Interrupt {
    fn new() -> Result<Self, String> {
        use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
        let mut signals = signal_hook::iterator::Signals::new([SIGHUP, SIGINT, SIGTERM]).map_err(|error| error.to_string())?;
        let work: Arc<Mutex<Option<PathBuf>>> = Arc::default();
        let interrupt = Self { handle: signals.handle(), work: work.clone() };
        thread::spawn(move || {
            if signals.forever().next().is_some() {
                if let Ok(work) = work.lock()
                    && let Some(path) = &*work
                {
                    let _ = fs::remove_dir_all(path);
                }
                println!();
                std::process::exit(130);
            }
        });
        Ok(interrupt)
    }

    fn cleans(&self, path: Option<PathBuf>) {
        if let Ok(mut work) = self.work.lock() {
            *work = path;
        }
    }
}

impl Drop for Interrupt {
    fn drop(&mut self) {
        self.handle.close();
    }
}

fn ask(question: &str) -> bool {
    print!("{question} [Y/n] ");
    let _ = io::stdout().flush();
    let mut answer = String::new();
    io::stdin().read_line(&mut answer).is_ok_and(|read| read > 0) && matches!(answer.trim().to_lowercase().as_str(), "" | "y" | "yes")
}

fn short(path: &Path) -> String {
    match env::home_dir().and_then(|home| path.strip_prefix(home.canonicalize().unwrap_or(home)).ok().map(Path::to_path_buf)) {
        Some(rest) => format!("~/{}", rest.display()),
        None => path.display().to_string(),
    }
}

fn megabytes(bytes: u64) -> String {
    format!("{} MB", bytes.div_ceil(1_000_000))
}

pub fn runs(command: &str, root: &str) -> bool {
    command.strip_prefix(&format!("{root}/runtime/node {root}/app/server/index.js")).is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
}

fn commands() -> Vec<(i32, String)> {
    if cfg!(target_os = "linux") {
        let Ok(entries) = fs::read_dir("/proc") else { return Vec::new() };
        return entries
            .flatten()
            .filter_map(|entry| {
                let pid = entry.file_name().to_str()?.parse().ok()?;
                let command = fs::read(entry.path().join("cmdline")).ok()?;
                Some((pid, String::from_utf8_lossy(&command).trim_end_matches('\0').replace('\0', " ")))
            })
            .collect();
    }
    let Ok(output) = Command::new("/bin/ps").args(["-axww", "-o", "pid=,command="]).output() else { return Vec::new() };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.trim_start().split_once(' '))
        .filter_map(|(pid, command)| Some((pid.parse().ok()?, command.trim_start().to_string())))
        .collect()
}

impl Local {
    pub fn from_environment() -> Result<Self, String> {
        let port = match env::var("ANVIL_SERVER_PORT").ok().filter(|port| !port.is_empty()) {
            None => 4780,
            Some(port) => port.parse().ok().filter(|port| *port > 0).ok_or("ANVIL_SERVER_PORT must be between 1 and 65535.")?,
        };
        let data = match env::var_os("ANVIL_DATA_DIR").filter(|path| !path.is_empty()) {
            Some(path) => PathBuf::from(path),
            None => env::home_dir().ok_or("Could not find your home folder.")?.join(".anvil-composer"),
        };
        if !data.is_absolute() {
            return Err("ANVIL_DATA_DIR must be an absolute path.".into());
        }
        let root = data.canonicalize().unwrap_or(data.clone()).join("server");
        Ok(Self { data, root, port })
    }

    pub fn address(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn current(&self) -> PathBuf {
        self.root.join("current")
    }

    fn log(&self) -> PathBuf {
        self.root.join("server.log")
    }

    fn probe(&self) -> Port {
        let address = SocketAddr::from(([127, 0, 0, 1], self.port));
        match TcpStream::connect_timeout(&address, Duration::from_secs(2)) {
            Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => return Port::Free,
            Err(_) => return Port::Foreign,
            Ok(_) => {}
        }
        let agent = ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(2)).build();
        let health =
            agent.get(&format!("{}/health", self.address())).call().ok().and_then(|response| serde_json::from_reader::<_, Health>(response.into_reader().take(64 * 1024)).ok());
        match health {
            Some(health) if &*health.service == "anvil" && health.ok => {
                if health.ready {
                    Port::Ready
                } else {
                    Port::Starting
                }
            }
            _ => Port::Foreign,
        }
    }

    fn foreign(&self) -> String {
        format!("Another program uses port {}, and it is not Anvil. Stop it, or set ANVIL_SERVER_PORT to a free port.", self.port)
    }

    pub fn ready(&self) -> bool {
        matches!(self.probe(), Port::Ready)
    }

    fn wait(&self) -> Result<(), String> {
        let start = Instant::now();
        while start.elapsed() < START {
            match self.probe() {
                Port::Ready => return Ok(()),
                Port::Free if self.running().is_empty() => return Err("The Anvil server stopped while it was starting. Run anvil-tui again.".into()),
                Port::Free if start.elapsed() > Duration::from_secs(20) => {
                    return Err("The Anvil server for this data folder runs on another port. Set ANVIL_SERVER_PORT to that port, or run anvil-tui stop.".into());
                }
                Port::Foreign if start.elapsed() > Duration::from_secs(5) => return Err(self.foreign()),
                _ => thread::sleep(Duration::from_millis(100)),
            }
        }
        Err("The Anvil server is still starting. Wait a moment, then run anvil-tui again.".into())
    }

    fn lock(&self, waiting: impl FnOnce()) -> Result<File, String> {
        let failed = |error: io::Error| format!("Could not use {}: {error}", self.root.display());
        DirBuilder::new().recursive(true).mode(0o700).create(&self.root).map_err(failed)?;
        let file = OpenOptions::new().create(true).write(true).truncate(false).open(self.root.join("lock")).map_err(failed)?;
        if file.try_lock().is_err() {
            waiting();
            file.lock().map_err(failed)?;
        }
        Ok(file)
    }

    fn settled(&self, waiting: impl FnOnce()) -> Result<bool, String> {
        match self.probe() {
            Port::Ready => return Ok(true),
            Port::Foreign => return Err(self.foreign()),
            Port::Free if self.running().is_empty() => return Ok(false),
            _ => {}
        }
        waiting();
        self.wait().map(|()| true)
    }

    pub fn ensure(&mut self) -> Result<bool, String> {
        let waiting = || println!("Waiting for the Anvil server to finish starting…");
        if self.ready() || self.settled(waiting)? {
            return Ok(false);
        }
        let interrupt = Interrupt::new()?;
        let _lock = self.lock(|| println!("Another anvil-tui is setting up the server. Waiting…"))?;
        if let Ok(root) = self.root.canonicalize() {
            self.root = root;
        }
        if self.settled(waiting)? {
            return Ok(false);
        }
        self.tidy();
        match release::installed(&self.current()) {
            None => self.install(&interrupt)?,
            Some(current) => self.update(&current, &interrupt),
        }
        println!("Starting the Anvil server…");
        self.start()
    }

    pub fn restart(&self) -> Result<bool, String> {
        let _lock = self.lock(|| {})?;
        if self.settled(|| {})? {
            return Ok(false);
        }
        if release::installed(&self.current()).is_none() {
            return Err("The Anvil server is not installed here. Quit, then run anvil-tui again to install it.".into());
        }
        self.start()
    }

    fn tidy(&self) {
        let (current, previous) = (self.current(), self.root.join("previous"));
        if !current.exists() && previous.exists() {
            let _ = fs::rename(&previous, &current);
        }
        for entry in fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name == "previous" || name.starts_with("download-") || name.starts_with("current.previous-") {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    fn install(&self, interrupt: &Interrupt) -> Result<(), String> {
        let Some(target) = release::target(env::consts::OS, env::consts::ARCH) else {
            return Err(format!(
                "No Anvil server is running at {}, and there is no server download for this system ({} {}).\nStart one from a clone of Anvil with `npm run serve`, or use another one with --server <address>.",
                self.address(),
                env::consts::OS,
                env::consts::ARCH
            ));
        };
        let version = release::latest(Duration::from_secs(15))?;
        let archive = Archive::new(version, target);
        println!("anvil-tui needs the Anvil server, which runs your agents and keeps your tasks.\nIt is not running or installed here yet.\n");
        self.describe(&archive);
        if !ask("Download and start it?") {
            return Err("Nothing was downloaded. Run anvil-tui again when you want to, or use another server with --server <address>.".into());
        }
        self.download(&archive, interrupt)
    }

    fn describe(&self, archive: &Archive) {
        println!("  Version   {}", archive.version);
        if let Some(size) = archive.size() {
            println!("  Download  about {}", megabytes(size));
        }
        println!("  From      {}\n  Folder    {}\n", release::releases(), short(&self.root));
    }

    fn update(&self, current: &str, interrupt: &Interrupt) {
        let skipped = self.root.join("skipped-version");
        let Ok(latest) = release::latest(Duration::from_secs(2)) else { return };
        let Some(target) = release::target(env::consts::OS, env::consts::ARCH) else { return };
        if version(&latest) <= version(current) || fs::read_to_string(&skipped).is_ok_and(|version| version == latest) {
            return;
        }
        let archive = Archive::new(latest, target);
        println!("A newer Anvil server is available. This one is {current}.\n");
        self.describe(&archive);
        if !ask("Update it now?") {
            let _ = fs::write(&skipped, &archive.version);
            println!("Anvil {current} stays. You will not be asked about {} again.", archive.version);
        } else if let Err(error) = self.download(&archive, interrupt) {
            println!("{error}\nThe update did not finish, so Anvil {current} starts instead.");
        }
    }

    fn download(&self, archive: &Archive, interrupt: &Interrupt) -> Result<(), String> {
        let work = Work(self.root.join(format!("download-{}", std::process::id())));
        interrupt.cleans(Some(work.0.clone()));
        fs::create_dir(&work.0).map_err(|error| format!("Could not use {}: {error}", self.root.display()))?;
        let mut shown = Instant::now() - Duration::from_secs(1);
        let result = archive.unpack(&work.0, |received, total| {
            let done = total == Some(received);
            if done || shown.elapsed() > Duration::from_millis(100) {
                shown = Instant::now();
                let total = total.map(|total| format!(" of {} ({}%)", megabytes(total), received * 100 / total.max(1))).unwrap_or_default();
                print!("\r\x1b[KDownloading {}{total}{}", megabytes(received), if done { "\nChecking and unpacking…" } else { "" });
                let _ = io::stdout().flush();
            }
        });
        println!();
        result?;
        let (current, previous) = (self.current(), self.root.join("previous"));
        let place = || {
            if current.exists() {
                fs::rename(&current, &previous)?;
            }
            fs::rename(work.0.join(&archive.name), &current).inspect_err(|_| {
                let _ = fs::rename(&previous, &current);
            })
        };
        place().map_err(|error| format!("Could not install the server in {}: {error}", self.root.display()))?;
        interrupt.cleans(None);
        let _ = fs::remove_dir_all(previous);
        println!("Installed Anvil {} in {}", archive.version, short(&current));
        Ok(())
    }

    pub fn trim_log(&self) -> io::Result<u64> {
        let mut file = OpenOptions::new().create(true).read(true).append(true).mode(0o600).open(self.log())?;
        let length = file.metadata()?.len();
        if length <= MAX_LOG {
            return Ok(length);
        }
        let mut kept = Vec::new();
        file.seek(SeekFrom::Start(length - KEPT_LOG))?;
        file.read_to_end(&mut kept)?;
        file.set_len(0)?;
        file.write_all(&kept)?;
        Ok(kept.len() as u64)
    }

    fn output(&self, from: u64) -> String {
        let mut text = Vec::new();
        if let Ok(mut file) = File::open(self.log()) {
            let _ = file.seek(SeekFrom::Start(from));
            let _ = file.take(KEPT_LOG).read_to_end(&mut text);
        }
        clean(&String::from_utf8_lossy(&text)).into_owned()
    }

    fn start(&self) -> Result<bool, String> {
        let failed = |error: io::Error| format!("Could not start the Anvil server: {error}");
        let from = self.trim_log().map_err(failed)?;
        let log = OpenOptions::new().append(true).open(self.log()).map_err(failed)?;
        let mut command = Command::new(self.current().join("anvil-server"));
        command
            .env("ANVIL_DATA_DIR", &self.data)
            .env("ANVIL_SERVER_PORT", self.port.to_string())
            .current_dir(&self.root)
            .stdin(Stdio::null())
            .stdout(log.try_clone().map_err(failed)?)
            .stderr(log);
        unsafe {
            command.pre_exec(|| if libc::setsid() < 0 { Err(io::Error::last_os_error()) } else { Ok(()) });
        }
        let mut child = command.spawn().map_err(failed)?;
        let deadline = Instant::now() + START;
        while Instant::now() < deadline {
            if child.try_wait().map_err(failed)?.is_some() {
                if !matches!(self.probe(), Port::Free) {
                    return self.wait().map(|()| false);
                }
                let output = self.output(from);
                let lines: Vec<&str> = output.lines().filter(|line| !line.trim().is_empty()).collect();
                let tail = lines[lines.len().saturating_sub(12)..].join("\n");
                return Err(format!("The Anvil server stopped while it was starting.\n\n{tail}\n\nThe full log is in {}", short(&self.log())));
            }
            if self.output(from).contains("Anvil server listening at") && self.ready() {
                thread::spawn(move || child.wait());
                return Ok(true);
            }
            thread::sleep(Duration::from_millis(50));
        }
        Err(format!("The Anvil server is still starting. The log is in {}", short(&self.log())))
    }

    fn running(&self) -> Vec<i32> {
        let current = self.current();
        let Some(root) = current.to_str() else { return Vec::new() };
        commands().into_iter().filter(|(_, command)| runs(command, root)).map(|(pid, _)| pid).collect()
    }

    pub fn status(&self) -> String {
        let installed = release::installed(&self.current()).map_or("not installed by anvil-tui".into(), |version| format!("version {version} in {}", short(&self.current())));
        let state = match self.probe() {
            Port::Free => "not running".into(),
            Port::Foreign => format!("another program uses port {}", self.port),
            _ if self.running().is_empty() => format!("running at {}, not started by anvil-tui", self.address()),
            _ => format!("running at {}, started by anvil-tui", self.address()),
        };
        format!("Server   {state}\nInstall  {installed}\nLog      {}", short(&self.log()))
    }

    pub fn stop(&self) -> Result<String, String> {
        let running = self.running();
        if running.is_empty() {
            return match self.probe() {
                Port::Free | Port::Foreign => Ok("No Anvil server started by anvil-tui is running.".into()),
                _ => Err(format!("The Anvil server at {} was not started by anvil-tui, so it was left alone. Stop it where it was started.", self.address())),
            };
        }
        let (tx, _) = std::sync::mpsc::channel();
        let snapshot = crate::net::Client::new(self.address(), tx).request::<Snapshot>("workspaces:snapshot", None, crate::net::Wait::Read);
        let warning = match &snapshot {
            Err(_) => Some("Anvil did not say whether tasks are running.".into()),
            Ok(snapshot) => match snapshot.tasks.iter().filter(|task| task.running()).count() {
                0 if snapshot.workspaces.len() > 1 => Some(format!("No task runs in {}, but tasks in other workspaces could.", snapshot.workspace.name)),
                0 => None,
                count => Some(format!("{} running and will be interrupted.", plural(count, "task is", "tasks are"))),
            },
        };
        if let Some(warning) = warning {
            println!("{warning}");
            if !ask("Stop the server?") {
                return Err("The server keeps running.".into());
            }
        }
        for pid in self.running() {
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
        }
        let deadline = Instant::now() + STOP;
        while Instant::now() < deadline {
            if self.running().is_empty() {
                return Ok("The Anvil server stopped.".into());
            }
            thread::sleep(Duration::from_millis(100));
        }
        Err("The Anvil server has not stopped yet. Check it again with anvil-tui status.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_only_its_own_server() {
        let root = "/Users/a b/.anvil-composer/server/current";
        assert!(runs(&format!("{root}/runtime/node {root}/app/server/index.js --headless"), root));
        assert!(runs(&format!("{root}/runtime/node {root}/app/server/index.js"), root));
        for command in [
            "node out/server/index.js --headless".to_string(),
            "/Applications/Anvil.app/Contents/MacOS/Anvil /Applications/Anvil.app/Contents/Resources/app/server/index.js".into(),
            format!("{root}/runtime/node {root}/app/server/index.js.bak"),
            format!("{root}/runtime/node -e {root}/app/server/index.js"),
            format!("vim {root}/app/server/index.js"),
            format!("/other{root}/runtime/node /other{root}/app/server/index.js"),
        ] {
            assert!(!runs(&command, root), "{command}");
        }
    }

    #[test]
    fn keeps_the_end_of_a_long_log() {
        let root = env::temp_dir().join(format!("anvil-tui-log-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let _work = Work(root.clone());
        let local = Local { data: root.clone(), root, port: 9 };
        assert_eq!(local.trim_log().unwrap(), 0);
        fs::write(local.log(), "x".repeat(MAX_LOG as usize) + "the end").unwrap();
        assert_eq!(local.trim_log().unwrap(), KEPT_LOG);
        assert!(fs::read_to_string(local.log()).unwrap().ends_with("the end"));
    }
}
