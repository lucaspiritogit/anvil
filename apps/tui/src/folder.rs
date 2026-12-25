use crate::app::{App, Modal};
use crate::net::Wait;
use crate::protocol::{Folders, Project};
use serde_json::json;
use std::path::PathBuf;

pub struct Folder {
    pub path: String,
    pub home: Option<String>,
    pub shown: String,
    pub folders: Vec<(String, bool)>,
    pub cursor: Option<usize>,
    pub sending: bool,
    pub error: Option<String>,
    fresh: bool,
    offer: bool,
}

fn drive(path: &str) -> bool {
    matches!(path.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic())
}

pub fn slashed(path: &str) -> String {
    if drive(path) || path.starts_with("\\\\") { path.replace('\\', "/") } else { path.to_string() }
}

fn absolute(path: &str) -> bool {
    path.starts_with('/') || (drive(path) && path[2..].starts_with('/'))
}

pub fn split(path: &str) -> (&str, &str) {
    path.rfind('/').map_or(("", path), |end| path.split_at(end + 1))
}

pub fn expand(path: &str, home: Option<&str>) -> String {
    match (path.strip_prefix('~'), home) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') => format!("{home}{rest}"),
        _ => path.to_string(),
    }
}

pub fn complete(path: &str, names: &[&str], chosen: usize) -> String {
    let (parent, typed) = split(path);
    let Some(name) = names.get(chosen) else { return path.to_string() };
    let common = names.iter().fold(names[0], |common, name| {
        let end = common.char_indices().zip(name.chars()).find(|((_, left), right)| left != right).map_or(common.len().min(name.len()), |((at, _), _)| at);
        &common[..end]
    });
    if names.len() > 1 && common.len() > typed.len() { format!("{parent}{common}") } else { format!("{parent}{name}/") }
}

pub fn repository(folder: PathBuf) -> (PathBuf, bool) {
    match folder.ancestors().find(|parent| parent.join(".git").exists()) {
        Some(root) => (root.to_path_buf(), true),
        None => (folder, false),
    }
}

impl Folder {
    pub fn matches(&self) -> Vec<&(String, bool)> {
        let (_, typed) = split(&self.path);
        let typed = typed.to_lowercase();
        self.folders.iter().filter(|(name, _)| name.to_lowercase().starts_with(&typed)).collect()
    }

    pub fn offered(&self) -> bool {
        self.fresh && self.offer
    }

    fn complete(&mut self) {
        let matches = self.matches();
        let names: Vec<&str> = matches.iter().map(|(name, _)| &**name).collect();
        self.path = match self.cursor.and_then(|cursor| names.get(cursor)) {
            Some(name) => format!("{}{name}/", split(&self.path).0),
            None => complete(&self.path, &names, 0),
        };
    }
}

impl App {
    pub fn here(&self) -> Option<&(String, bool)> {
        self.here.as_ref().filter(|(path, _)| !self.world.projects.iter().any(|project| slashed(&project.path) == *path))
    }

    pub fn add_project(&mut self) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        let offer = self.here().is_some();
        let path = self.here().map_or("~/".into(), |(path, _)| path.clone());
        self.modal = Some(Modal::Folder(Folder { path, home: None, shown: String::new(), folders: Vec::new(), cursor: None, sending: false, error: None, fresh: true, offer }));
        self.client.call::<Folders, _>("projects:browse", Some(json!({})), Wait::Read, |app, result| {
            app.dirty = true;
            if let (Some(Modal::Folder(folder)), Ok(listing)) = (&mut app.modal, result) {
                let home = slashed(&listing.path);
                if let Some(rest) = folder.path.strip_prefix(&home).filter(|rest| rest.starts_with('/')) {
                    folder.path = format!("~{rest}");
                }
                folder.home = Some(home);
                app.folder_changed();
            }
        });
    }

    pub fn folder_changed(&mut self) {
        let Some(Modal::Folder(folder)) = &mut self.modal else { return };
        folder.error = None;
        folder.cursor = None;
        if folder.home.as_deref().is_some_and(drive) {
            folder.path = folder.path.replace('\\', "/");
        }
        let parent = expand(split(&folder.path).0, folder.home.as_deref());
        if parent == folder.shown || !absolute(&parent) {
            return;
        }
        folder.shown = parent.clone();
        folder.folders.clear();
        self.client.call::<Folders, _>("projects:browse", Some(json!({ "path": parent })), Wait::Read, move |app, result| {
            app.dirty = true;
            if let (Some(Modal::Folder(folder)), Ok(listing)) = (&mut app.modal, result)
                && folder.shown == parent
            {
                folder.folders = listing.directories.into_iter().map(|item| (item.name, item.repository)).collect();
            }
        });
    }

    pub fn folder_text(&mut self, change: impl FnOnce(&mut String, bool)) {
        let Some(Modal::Folder(folder)) = &mut self.modal else { return };
        change(&mut folder.path, folder.fresh);
        folder.fresh = false;
        self.folder_changed();
    }

    pub fn folder_step(&mut self, delta: isize) {
        let Some(Modal::Folder(folder)) = &mut self.modal else { return };
        let last = folder.matches().len().checked_sub(1);
        folder.cursor = last.map(|last| folder.cursor.map_or(if delta > 0 { 0 } else { last }, |cursor| cursor.saturating_add_signed(delta).min(last)));
    }

    pub fn folder_complete(&mut self, chosen: Option<usize>) {
        let Some(Modal::Folder(folder)) = &mut self.modal else { return };
        folder.cursor = chosen.or(folder.cursor);
        folder.complete();
        folder.fresh = false;
        self.folder_changed();
    }

    pub fn folder_enter(&mut self) {
        let workspace = self.world.workspace.id.clone();
        let Some(Modal::Folder(folder)) = &mut self.modal else { return };
        if folder.cursor.is_some() {
            return self.folder_complete(None);
        }
        let path = expand(folder.path.trim(), folder.home.as_deref());
        if folder.sending {
            return;
        }
        if !absolute(&path) {
            folder.error = Some("Write the full path, starting with /, ~ or a drive such as C:/.".into());
            return;
        }
        folder.sending = true;
        self.client.call::<Project, _>("projects:add", Some(json!({ "path": path, "workspaceId": workspace })), Wait::Write, |app, result| {
            app.dirty = true;
            match result {
                Ok(project) => {
                    if matches!(app.modal, Some(Modal::Folder(_))) {
                        app.modal = None;
                    }
                    let id = project.id.clone();
                    app.say(format!("Added {}.", project.name));
                    if !app.world.projects.iter().any(|other| other.id == id) {
                        app.world.projects.push(project);
                    }
                    app.new_task();
                    app.set_field(crate::form::PROJECT, id);
                }
                Err(error) => {
                    if let Some(Modal::Folder(folder)) = &mut app.modal {
                        folder.sending = false;
                        folder.error = Some(if error.contains("ENOENT") { "This folder does not exist.".into() } else { error });
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completes_folder_names() {
        assert_eq!(complete("~/de", &["desktop-app", "desktop-web"], 0), "~/desktop-");
        assert_eq!(complete("~/desktop-", &["desktop-app", "desktop-web"], 1), "~/desktop-web/");
        assert_eq!(complete("/work/an", &["anvil"], 0), "/work/anvil/");
        assert_eq!(complete("/work/ÅN", &["Ångström", "Ånger"], 0), "/work/Ång");
        assert_eq!(complete("/work/none", &[], 0), "/work/none");
        assert_eq!(complete("/work/de", &["Dev", "dev"], 0), "/work/Dev/");
    }

    #[test]
    fn reads_windows_paths() {
        assert_eq!(slashed("C:\\Users\\me"), "C:/Users/me");
        assert_eq!(slashed("/a\\b"), "/a\\b");
        assert_eq!(expand("~/a", Some("C:/Users/me")), "C:/Users/me/a");
        assert_eq!(split("C:/Users"), ("C:/", "Users"));
        for (path, expected) in [("C:/", true), ("/a", true), ("C:", false), ("C:a", false), ("a/b", false), ("é:/", false)] {
            assert_eq!(absolute(path), expected, "{path}");
        }
    }

    #[test]
    fn expands_only_the_home_folder() {
        assert_eq!(expand("~/a", Some("/home/me")), "/home/me/a");
        assert_eq!(expand("~", Some("/home/me")), "/home/me");
        assert_eq!(expand("~other/a", Some("/home/me")), "~other/a");
        assert_eq!(expand("/a/~", Some("/home/me")), "/a/~");
        assert_eq!(split("/a/b"), ("/a/", "b"));
    }
}
