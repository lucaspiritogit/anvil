pub use platform::*;

#[cfg(unix)]
mod platform {
    use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
    use signal_hook::iterator::{Handle, Signals};
    use std::io;
    use std::os::unix::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::time::Duration;

    pub const CONNECT: Duration = Duration::from_secs(2);

    pub struct Guard(Handle);

    impl Drop for Guard {
        fn drop(&mut self) {
            self.0.close();
        }
    }

    pub fn on_signal(action: impl Fn() + Send + 'static) -> io::Result<Guard> {
        let mut signals = Signals::new([SIGHUP, SIGINT, SIGTERM])?;
        let guard = Guard(signals.handle());
        std::thread::spawn(move || {
            let away = || crate::terminal::AWAY.load(std::sync::atomic::Ordering::SeqCst);
            if signals.forever().any(|signal| signal != SIGINT || !away()) {
                action();
            }
        });
        Ok(guard)
    }

    pub fn full(path: &Path) -> PathBuf {
        path.canonicalize().unwrap_or(path.into())
    }

    pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
        std::fs::rename(from, to)
    }

    pub fn tar() -> Command {
        Command::new("tar")
    }

    pub fn server(root: &Path) -> Command {
        let mut command = Command::new(root.join("anvil-server"));
        unsafe {
            command.pre_exec(|| if libc::setsid() < 0 { Err(io::Error::last_os_error()) } else { Ok(()) });
        }
        command
    }

    pub fn servers(root: &Path) -> Vec<u32> {
        let Some(root) = root.to_str() else { return Vec::new() };
        commands().into_iter().filter(|(_, command)| runs(command, root)).map(|(pid, _)| pid).collect()
    }

    pub fn interrupt(pid: u32) {
        unsafe {
            libc::kill(pid as i32, libc::SIGTERM);
        }
    }

    pub fn browser(url: &str) -> Command {
        let mut command = Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" });
        command.arg(url);
        command
    }

    fn runs(command: &str, root: &str) -> bool {
        command.strip_prefix(&format!("{root}/runtime/node {root}/app/server/index.js")).is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
    }

    fn commands() -> Vec<(u32, String)> {
        if cfg!(target_os = "linux") {
            let Ok(entries) = std::fs::read_dir("/proc") else { return Vec::new() };
            return entries
                .flatten()
                .filter_map(|entry| {
                    let pid = entry.file_name().to_str()?.parse().ok()?;
                    let command = std::fs::read(entry.path().join("cmdline")).ok()?;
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
    }
}

#[cfg(windows)]
mod platform {
    use std::io;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::Mutex;
    use std::thread;
    use std::time::Duration;
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    use windows_sys::Win32::System::Console::{AttachConsole, CTRL_C_EVENT, FreeConsole, GenerateConsoleCtrlEvent, SetConsoleCtrlHandler};
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    pub const CONNECT: Duration = Duration::from_millis(500);

    type Action = Box<dyn Fn() + Send>;
    static ACTION: Mutex<Option<Action>> = Mutex::new(None);

    pub struct Guard;

    impl Drop for Guard {
        fn drop(&mut self) {
            if let Ok(mut action) = ACTION.lock() {
                *action = None;
            }
        }
    }

    unsafe extern "system" fn handle(_: u32) -> i32 {
        match ACTION.lock() {
            _ if crate::terminal::AWAY.load(std::sync::atomic::Ordering::SeqCst) => 1,
            Ok(action) => action.as_ref().map(|action| action()).is_some().into(),
            Err(_) => 0,
        }
    }

    pub fn on_signal(action: impl Fn() + Send + 'static) -> io::Result<Guard> {
        if let Ok(mut current) = ACTION.lock() {
            *current = Some(Box::new(action));
        }
        unsafe {
            SetConsoleCtrlHandler(Some(handle), 0);
            if SetConsoleCtrlHandler(Some(handle), 1) == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(Guard)
    }

    pub fn full(path: &Path) -> PathBuf {
        std::path::absolute(path).unwrap_or(path.into())
    }

    pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
        for _ in 0..50 {
            match std::fs::rename(from, to) {
                Err(error) if error.kind() == io::ErrorKind::PermissionDenied => thread::sleep(Duration::from_millis(200)),
                result => return result,
            }
        }
        std::fs::rename(from, to)
    }

    fn system(program: &str) -> PathBuf {
        PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into())).join("System32").join(program)
    }

    pub fn tar() -> Command {
        Command::new(system("tar.exe"))
    }

    pub fn server(root: &Path) -> Command {
        let mut command = Command::new(root.join("runtime\\node.exe"));
        command.arg(root.join("app\\server\\index.js")).arg("--headless").env("ANVIL_PACKAGED", "1").creation_flags(CREATE_NO_WINDOW);
        command
    }

    pub fn servers(root: &Path) -> Vec<u32> {
        let (Ok(node), Ok(entry)) = (root.join("runtime\\node.exe").canonicalize(), root.join("app\\server\\index.js").canonicalize()) else {
            return Vec::new();
        };
        let same = |path: Option<&Path>, file: &Path| path.is_some_and(|path| path.file_name() == file.file_name() && path.canonicalize().is_ok_and(|path| path == file));
        let mut system = System::new();
        let details = ProcessRefreshKind::nothing().with_exe(UpdateKind::Always).with_cmd(UpdateKind::Always);
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, details);
        let matching = system.processes().iter().filter(|(_, process)| same(process.exe(), &node) && same(process.cmd().get(1).map(Path::new), &entry));
        matching.map(|(pid, _)| pid.as_u32()).collect()
    }

    pub fn interrupt(pid: u32) {
        if let Ok(program) = std::env::current_exe() {
            let _ = Command::new(program).arg("interrupt").arg(pid.to_string()).creation_flags(CREATE_NO_WINDOW).status();
        }
    }

    pub fn send_interrupt(pid: u32) -> bool {
        unsafe {
            FreeConsole();
            let sent = AttachConsole(pid) != 0 && SetConsoleCtrlHandler(None, 1) != 0 && GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0) != 0;
            thread::sleep(Duration::from_millis(200));
            sent
        }
    }

    pub fn browser(url: &str) -> Command {
        let mut command = Command::new(system("rundll32.exe"));
        command.arg("url.dll,FileProtocolHandler").arg(url);
        command
    }
}
