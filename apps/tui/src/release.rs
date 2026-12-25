use crate::system;
use ring::digest::{Context, SHA256};
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use ureq::{Agent, AgentBuilder, Response};

const RELEASES: &str = "https://github.com/lucaspiritogit/anvil/releases";
const MAX_ARCHIVE: u64 = 1024 * 1024 * 1024;
const MAX_CHECKSUMS: u64 = 64 * 1024;
const ARCHIVE: &str = if cfg!(windows) { "zip" } else { "tar.gz" };
const LAUNCHER: &str = if cfg!(windows) { "anvil-server.cmd" } else { "anvil-server" };
const NODE: &str = if cfg!(windows) { "runtime/node.exe" } else { "runtime/node" };
const NATIVE_CHECK: &str =
    "require('node-pty'); const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:'); db.prepare('SELECT 1').get(); db.close()";

pub fn releases() -> String {
    std::env::var("ANVIL_TUI_RELEASES").ok().filter(|_| cfg!(debug_assertions)).unwrap_or_else(|| RELEASES.into())
}

pub fn version(text: &str) -> Option<[u64; 3]> {
    let mut parts = text.split('.').map(|part| part.bytes().all(|byte| byte.is_ascii_digit()).then(|| part.parse().ok()).flatten());
    let version = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(version)
}

pub fn tagged(location: &str) -> Option<&str> {
    let (_, tag) = location.rsplit_once("/releases/tag/v")?;
    version(tag).map(|_| tag)
}

pub fn target(system: &str, machine: &str) -> Option<&'static str> {
    match (system, machine) {
        ("macos", "aarch64") => Some("macos-arm64"),
        ("macos", "x86_64") => Some("macos-x64"),
        ("linux", "x86_64") => Some("linux-x64"),
        ("windows", "x86_64") => Some("windows-x64"),
        _ => None,
    }
}

pub fn checksum<'a>(sums: &'a str, name: &str) -> Option<&'a str> {
    sums.lines().find_map(|line| {
        let (sum, file) = line.trim().split_once(char::is_whitespace)?;
        let file = file.trim_start().trim_start_matches('*').trim_start_matches("./");
        (file == name && sum.len() == 64 && sum.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(sum)
    })
}

pub fn contained(listing: &str, name: &str) -> bool {
    !listing.is_empty() && listing.lines().all(|entry| entry.strip_prefix(name).is_some_and(|rest| rest.starts_with('/')) && !entry.split('/').any(|part| part == ".."))
}

fn agent() -> Agent {
    AgentBuilder::new()
        .https_only(releases().starts_with("https://"))
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .user_agent("anvil-tui")
        .build()
}

fn get(url: &str) -> Result<Response, String> {
    match agent().get(url).call() {
        Ok(response) => Ok(response),
        Err(ureq::Error::Status(status, _)) => Err(format!("GitHub answered with status {status} for {url}")),
        Err(ureq::Error::Transport(error)) => Err(format!("Could not download from GitHub: {}", error.kind())),
    }
}

pub fn latest(limit: Duration) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let agent = AgentBuilder::new().https_only(releases().starts_with("https://")).redirects(0).timeout(limit).user_agent("anvil-tui").build();
        let answer = agent.get(&format!("{}/latest", releases())).call().ok();
        let _ = tx.send(answer.and_then(|response| tagged(response.header("location")?).map(str::to_string)));
    });
    rx.recv_timeout(limit).ok().flatten().ok_or_else(|| "Could not reach GitHub to find the latest Anvil server.".into())
}

pub struct Archive {
    pub version: String,
    pub name: String,
}

impl Archive {
    pub fn new(version: String, target: &str) -> Self {
        Self { name: format!("Anvil-server-{version}-{target}"), version }
    }

    fn url(&self, file: &str) -> String {
        format!("{}/download/v{}/{file}", releases(), self.version)
    }

    pub fn size(&self) -> Option<u64> {
        get(&self.url(&format!("{}.{ARCHIVE}", self.name))).ok()?.header("content-length")?.parse().ok()
    }

    pub fn unpack(&self, work: &Path, mut report: impl FnMut(u64, Option<u64>)) -> Result<(), String> {
        let file = format!("{}.{ARCHIVE}", self.name);
        let mut sums = String::new();
        get(&self.url("SHA256SUMS.txt"))?.into_reader().take(MAX_CHECKSUMS).read_to_string(&mut sums).map_err(|error| format!("Could not read the checksums: {error}"))?;
        let expected = checksum(&sums, &file).ok_or_else(|| format!("Release {} has no checksum for {file}.", self.version))?;

        let path = work.join(&file);
        let response = get(&self.url(&file))?;
        let total = response.header("content-length").and_then(|length| length.parse().ok());
        let mut reader = response.into_reader();
        let mut output = File::create(&path).map_err(|error| error.to_string())?;
        let mut hash = Context::new(&SHA256);
        let mut buffer = vec![0; 64 * 1024];
        let mut received = 0;
        loop {
            let read = reader.read(&mut buffer).map_err(|error| format!("The download was interrupted: {error}"))?;
            if read == 0 {
                break;
            }
            received += read as u64;
            if received > MAX_ARCHIVE {
                return Err("The download is larger than expected.".into());
            }
            hash.update(&buffer[..read]);
            output.write_all(&buffer[..read]).map_err(|error| format!("Could not save the download: {error}"))?;
            report(received, total);
        }
        if total.is_some_and(|total| total != received) {
            return Err("The download was interrupted.".into());
        }
        let actual: String = hash.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
        if !actual.eq_ignore_ascii_case(expected) {
            return Err("The download does not match its checksum, so it was deleted.".into());
        }

        let listing = output_of(system::tar().arg("-tzf").arg(&path))?;
        if !contained(&listing, &self.name) {
            return Err("The download has unexpected contents, so it was deleted.".into());
        }
        output_of(system::tar().arg("-xzf").arg(&path).arg("-C").arg(work))?;
        let root = work.join(&self.name);
        if installed(&root).as_ref() != Some(&self.version) {
            return Err("The download has unexpected contents, so it was deleted.".into());
        }
        output_of(Command::new(root.join(NODE)).args(["-e", NATIVE_CHECK]).current_dir(root.join("app")))
            .map_err(|error| format!("The Anvil server does not run on this system: {error}"))?;
        Ok(())
    }
}

fn output_of(command: &mut Command) -> Result<String, String> {
    let output = command.output().map_err(|error| format!("Could not run {}: {error}", command.get_program().to_string_lossy()))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(crate::text::clean(error.lines().find(|line| !line.trim().is_empty()).unwrap_or("it stopped with an error")).into_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub fn installed(root: &Path) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct Package {
        version: String,
    }
    let complete = [LAUNCHER, NODE, "app/server/index.js"].iter().all(|file| root.join(file).is_file());
    let package: Package = serde_json::from_slice(&std::fs::read(root.join("app/package.json")).ok()?).ok()?;
    (complete && version(&package.version).is_some()).then_some(package.version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_orders_versions() {
        assert_eq!(version("3.0.0"), Some([3, 0, 0]));
        assert!(version("3.10.0") > version("3.9.12"));
        for text in ["", "3", "3.0", "3.0.0.1", "v3.0.0", "3.0.0-beta.1", "+3.0.0", "3..0", "../3.0.0"] {
            assert_eq!(version(text), None, "{text}");
        }
        assert_eq!(tagged("https://github.com/lucaspiritogit/anvil/releases/tag/v3.0.0"), Some("3.0.0"));
        assert_eq!(tagged("https://github.com/lucaspiritogit/anvil/releases"), None);
        assert_eq!(tagged("https://github.com/x/releases/tag/v3.0.0/../../evil"), None);
    }

    #[test]
    fn finds_the_checksum_of_one_file() {
        let (one, two) = ("a".repeat(64), "b".repeat(64));
        let sums = format!("{one}  ./Anvil-server-3.0.0-macos-arm64.tar.gz\n{two} *Anvil-server-3.0.0-linux-x64.tar.gz\nshort  file\n");
        assert_eq!(checksum(&sums, "Anvil-server-3.0.0-macos-arm64.tar.gz"), Some(&*one));
        assert_eq!(checksum(&sums, "Anvil-server-3.0.0-linux-x64.tar.gz"), Some(&*two));
        assert_eq!(checksum(&sums, "Anvil-server-3.0.0-macos-x64.tar.gz"), None);
        assert_eq!(checksum(&sums, "file"), None);
    }

    #[test]
    fn accepts_only_archives_with_one_folder() {
        assert!(contained("Anvil/\nAnvil/app/server/index.js\n", "Anvil"));
        for listing in ["", "Anvil/a\nother/b\n", "Anvil/../../b\n", "/Anvil/a\n", "Anvil-2/a\n", "../Anvil/a\n"] {
            assert!(!contained(listing, "Anvil"), "{listing}");
        }
    }

    #[test]
    fn knows_the_systems_with_a_download() {
        assert_eq!(target("macos", "aarch64"), Some("macos-arm64"));
        assert_eq!(target("linux", "aarch64"), None);
        assert_eq!(target("windows", "x86_64"), Some("windows-x64"));
    }
}
