use std::env;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug)]
pub struct Edit {
    pub path: String,
    pub revision: String,
    pub text: String,
}

fn chosen() -> Option<String> {
    ["VISUAL", "EDITOR"].into_iter().filter_map(|name| env::var(name).ok()).find(|value| !value.trim().is_empty())
}

#[cfg(unix)]
fn command(file: &Path) -> Command {
    let found = |name: &str| env::var_os("PATH").is_some_and(|path| env::split_paths(&path).any(|folder| folder.join(name).is_file()));
    let editor = chosen().unwrap_or(if found("nano") { "nano" } else { "vi" }.into());
    let mut command = Command::new("/bin/sh");
    command.arg("-c").arg(format!("{editor} \"$@\"")).arg("editor").arg(file);
    command
}

#[cfg(windows)]
fn command(file: &Path) -> Command {
    let editor = chosen().unwrap_or("notepad.exe".into());
    let trimmed = editor.trim();
    let (program, rest) = match trimmed.strip_prefix('"').and_then(|rest| rest.split_once('"')) {
        Some(parts) => parts,
        None if Path::new(trimmed).is_file() => (trimmed, ""),
        None => trimmed.split_once(' ').unwrap_or((trimmed, "")),
    };
    let mut command = Command::new(program);
    command.args(rest.split_whitespace()).arg(file);
    command
}

fn folder() -> io::Result<PathBuf> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos());
    let path = env::temp_dir().join(format!("anvil-tui-{}-{stamp}", std::process::id()));
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700).create(&path)?;
    #[cfg(windows)]
    std::fs::create_dir(&path)?;
    Ok(path)
}

fn file_name(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or("");
    let name: String = name.chars().filter(|char| char.is_alphanumeric() || "._-".contains(*char)).collect();
    if name.trim_start_matches(['.', '-']).is_empty() { "file.md".into() } else { name.trim_start_matches(['.', '-']).into() }
}

pub fn edit(edit: &Edit) -> Result<String, String> {
    let folder = folder().map_err(|error| format!("Could not create a temporary file: {error}"))?;
    let file = folder.join(file_name(&edit.path));
    let result = std::fs::write(&file, &edit.text).map_err(|error| format!("Could not create a temporary file: {error}")).and_then(|()| match command(&file).status() {
        Ok(status) if status.success() => std::fs::read_to_string(&file).map_err(|error| format!("Could not read the edited file: {error}")),
        Ok(_) => Err("The editor stopped with an error, so nothing changed. Set EDITOR to choose another one.".into()),
        Err(error) => Err(format!("Could not open the editor: {error}. Set EDITOR to choose another one.")),
    });
    let _ = std::fs::remove_dir_all(&folder);
    result
}

#[cfg(test)]
mod tests {
    use super::file_name;

    #[test]
    fn names_the_file_like_the_original() {
        assert_eq!(file_name("workers/planner/worker.md"), "worker.md");
        assert_eq!(file_name("prompts/-x $(rm).md"), "xrm.md");
        assert_eq!(file_name(".."), "file.md");
    }
}
