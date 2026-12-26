use crate::app::{Action, App, Focus, Loaded, Modal, text_area};
use crate::folder::slashed;
use crate::net::Wait;
use crate::picker::{Choice, Picker};
use crate::protocol::{Branches, GitStatus, Models, Task, Workflow, Workflows};
use serde_json::json;
use xai_ratatui_textarea::{TextArea, TextAreaState};

pub const AGENT: usize = 0;
pub const MODEL: usize = 1;
pub const EFFORT: usize = 2;
pub const KIND: usize = 3;
pub const WORKFLOW: usize = 4;
pub const PROJECT: usize = 5;
pub const PROMPT: usize = 6;
pub const NO_REPOSITORY: &str = "Not a Git repository yet. Press Ctrl+G to run git init there and start.";

pub struct Form {
    pub session: bool,
    pub workflow: Option<String>,
    pub project: Option<String>,
    pub agent: String,
    pub model: String,
    pub effort: Option<String>,
    pub prompt: TextArea,
    pub prompt_state: TextAreaState,
    pub focus: usize,
    pub models: Loaded<Models>,
    pub sending: bool,
    pub error: Option<String>,
}

impl Form {
    pub fn efforts(&self) -> Vec<String> {
        match &self.models {
            Loaded::Ready(models) => {
                models.reasoning_by_model.get(&self.model).map(|reasoning| reasoning.options.iter().map(|option| option.id.clone()).collect()).unwrap_or_default()
            }
            _ => Vec::new(),
        }
    }

    pub fn model_name(&self) -> String {
        match &self.models {
            Loaded::Ready(models) => models.display_by_model.get(&self.model).map_or(self.model.clone(), |display| display.name.to_string()),
            _ => self.model.clone(),
        }
    }
}

pub const FACTORY: &str = "factory:";

fn session_title(prompt: &str) -> String {
    let line = prompt.lines().next().unwrap_or("").trim();
    if line.chars().count() > 60 { format!("{}…", line.chars().take(59).collect::<String>().trim_end()) } else { line.into() }
}

impl App {
    pub fn home(&self) -> bool {
        self.open.is_none() && self.form.is_some() && self.online()
    }

    pub fn new_task(&mut self) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        let project = self.open_task().and_then(|task| task.project_id.clone());
        self.close_task();
        self.factories.shown = false;
        self.ready_form();
        let Some(form) = &mut self.form else { return self.fail("This Anvil server offers no agents.") };
        form.project = project.or(form.project.take());
        form.focus = PROMPT;
        self.focus = Focus::Composer;
    }

    pub fn ready_form(&mut self) {
        let known = |id: &String| self.world.projects.iter().any(|project| project.id == *id);
        let inside = |path: &str| self.here.as_ref().is_some_and(|(here, _)| *here == slashed(path));
        let here = self.world.projects.iter().find(|project| inside(&project.path)).map(|project| project.id.clone());
        let first = self.world.projects.first().map(|project| project.id.clone());
        let project = [here, self.world.preferences.last_project_id.clone(), first].into_iter().flatten().find(known);
        if let Some(form) = &mut self.form {
            if form.project.as_ref().is_some_and(|id| !known(id)) {
                form.project = project;
            }
            return;
        }
        let preferred = &self.world.preferences.composer.agent_id;
        let Some(agent) = self.agent(preferred).or(self.agents.first()).map(|agent| agent.id.clone()) else { return };
        self.form = Some(Form {
            session: false,
            workflow: None,
            project,
            agent,
            model: String::new(),
            effort: None,
            prompt: text_area(&self.theme),
            prompt_state: TextAreaState::default(),
            focus: PROMPT,
            models: Loaded::Not,
            sending: false,
            error: None,
        });
        self.load_models();
    }

    pub fn move_form(&mut self) {
        let Some(old) = self.form.take() else { return };
        self.ready_form();
        if let Some(form) = &mut self.form {
            form.session = old.session;
            form.prompt = old.prompt;
            form.prompt_state = old.prompt_state;
        }
    }

    pub fn load_workflows(&mut self) {
        let workspace = self.world.workspace.id.clone();
        self.client.call::<Workflows, _>("workflows:list", Some(json!(workspace)), Wait::Read, move |app, result| {
            if app.world.workspace.id != workspace {
                return;
            }
            app.dirty = true;
            app.workflows = result.ok();
            let known =
                app.workflows.as_ref().is_some_and(|list| list.options.iter().any(|option| app.form.as_ref().is_some_and(|form| form.workflow.as_ref() == Some(&option.id))));
            if let Some(form) = app.form.as_mut().filter(|form| !(known || form.session && form.workflow.as_deref() == Some("chat"))) {
                form.workflow = None;
            }
        });
    }

    pub fn workflow_id(&self) -> String {
        let form = self.form.as_ref();
        let fallback = if form.is_some_and(|form| form.session) { Some("auto".into()) } else { self.workflows.as_ref().map(|list| list.selected.clone()) };
        form.and_then(|form| form.workflow.clone()).or(fallback).unwrap_or_default()
    }

    pub fn workflow(&self) -> Option<&Workflow> {
        let id = self.workflow_id();
        self.workflows.as_ref()?.options.iter().find(|option| option.id == id)
    }

    fn workflow_choices(&self) -> Vec<Choice> {
        let (Some(list), Some(form)) = (&self.workflows, &self.form) else { return Vec::new() };
        let set = |id: &str| Action::Set(WORKFLOW, id.to_string());
        let mut choices = Vec::new();
        if form.session {
            choices.push(Choice::new("Auto", "chooses a factory when it helps", set("auto")));
            choices.push(Choice::new("Chat", "no factory", set("chat")));
        }
        let usable = list.options.iter().filter(|option| option.error.is_none() && (option.kind == "factory" || !form.session));
        choices.extend(usable.map(|option| Choice::new(&option.label, &option.kind, set(&option.id))));
        choices
    }

    pub fn load_models(&mut self) {
        let Some(form) = &mut self.form else { return };
        form.models = Loaded::Loading;
        let agent = form.agent.clone();
        let workspace = self.world.workspace.id.clone();
        let input = json!({ "agentId": agent, "workspaceId": workspace });
        self.client.call::<Models, _>("agents:models", Some(input), Wait::Read, move |app, result| {
            app.dirty = true;
            if app.world.workspace.id != workspace {
                return;
            }
            let preferred = app.world.preferences.composer.models_by_agent.get(&agent).cloned();
            let Some(form) = app.form.as_mut().filter(|form| form.agent == agent) else { return };
            match result {
                Ok(Models { error: Some(error), models, .. }) if models.is_empty() => form.models = Loaded::Failed(error.to_string()),
                Ok(models) => {
                    if !models.models.contains(&form.model) {
                        form.model = preferred.filter(|model| models.models.contains(model)).or_else(|| models.models.first().cloned()).unwrap_or_default();
                    }
                    form.models = Loaded::Ready(models);
                    app.default_effort();
                }
                Err(error) => form.models = Loaded::Failed(error),
            }
        });
    }

    fn default_effort(&mut self) {
        let Some(form) = &mut self.form else { return };
        let key = json!([form.agent, form.model]).to_string();
        let preferred = self.world.preferences.composer.reasoning_by_agent_model.get(&key);
        let fallback = match &form.models {
            Loaded::Ready(models) => models.reasoning_by_model.get(&form.model).and_then(|reasoning| reasoning.default.clone()),
            _ => None,
        };
        let options = form.efforts();
        form.effort = preferred.filter(|effort| options.contains(effort)).cloned().or(fallback).filter(|effort| options.contains(effort));
    }

    pub fn set_field(&mut self, field: usize, value: String) {
        let Some(form) = &mut self.form else { return };
        form.error = None;
        match field {
            KIND if form.session != (value == "session") => {
                form.session = !form.session;
                form.workflow = None;
            }
            WORKFLOW => form.workflow = Some(value),
            PROJECT => form.project = Some(value).filter(|value| !value.is_empty()),
            AGENT if form.agent != value => {
                form.agent = value;
                form.model.clear();
                form.effort = None;
                self.load_models();
            }
            MODEL => {
                form.model = value;
                self.default_effort();
            }
            EFFORT => form.effort = Some(value).filter(|value| !value.is_empty()),
            _ => {}
        }
    }

    fn field_choices(&self, field: usize) -> (&'static str, Vec<Choice>) {
        let Some(form) = &self.form else { return ("", Vec::new()) };
        let add = Choice::new("Add a project…", "", Action::AddProject);
        let choice = |label: &str, id: &str| Choice::new(&crate::text::clean(label), "", Action::Set(field, id.to_string()));
        match field {
            KIND => ("Start a", vec![choice("Task", "task"), choice("Session", "session")]),
            PROJECT => ("Project", self.world.projects.iter().map(|project| choice(&project.name, &project.id)).chain([choice("No project", ""), add]).collect()),
            WORKFLOW => ("Workflow", self.workflow_choices()),
            AGENT => ("Provider", self.agents.iter().map(|agent| choice(&agent.label, &agent.id)).collect()),
            MODEL => match &form.models {
                Loaded::Ready(models) => ("Model", models.models.iter().map(|id| choice(models.display_by_model.get(id).map_or(id, |display| &display.name), id)).collect()),
                _ => ("Model", Vec::new()),
            },
            _ => ("Effort", form.efforts().iter().map(|effort| choice(effort, effort)).collect()),
        }
    }

    pub fn pick_field(&mut self, field: usize) {
        if field == MODEL && self.form.as_ref().is_some_and(|form| matches!(form.models, Loaded::Failed(_))) {
            return self.show_accounts();
        }
        let (title, choices) = self.field_choices(field);
        if !choices.is_empty() {
            self.modal = Some(Modal::Pick(Picker::new(title, choices)));
        }
    }

    pub fn cycle_field(&mut self, field: usize, delta: isize) {
        let (_, choices) = self.field_choices(field);
        let Some(form) = &self.form else { return };
        let workflow = self.workflow_id();
        let (none, kind) = (String::new(), if form.session { "session" } else { "task" }.to_string());
        let current = match field {
            KIND => &kind,
            WORKFLOW => &workflow,
            PROJECT => form.project.as_ref().unwrap_or(&none),
            AGENT => &form.agent,
            MODEL => &form.model,
            _ => form.effort.as_ref().unwrap_or(&form.model),
        };
        let values: Vec<&String> = choices.iter().filter_map(|choice| if let Action::Set(_, value) = &choice.action { Some(value) } else { None }).collect();
        if values.is_empty() {
            return;
        }
        let index = values.iter().position(|value| *value == current).map_or(0, |index| (index as isize + delta).rem_euclid(values.len() as isize) as usize);
        let value = values[index].clone();
        self.set_field(field, value);
    }

    pub fn git_init(&mut self) {
        let Some(form) = self.form.as_mut().filter(|form| form.error.as_deref() == Some(NO_REPOSITORY)) else { return };
        form.error = None;
        form.sending = true;
        self.client.call::<GitStatus, _>("projects:git-init", Some(json!(form.project)), Wait::Write, |app, result| {
            app.dirty = true;
            let Some(form) = &mut app.form else { return };
            form.sending = false;
            match result {
                Ok(_) => app.start_task(),
                Err(error) => form.error = Some(error),
            }
        });
    }

    pub fn start_task(&mut self) {
        let workspace = self.world.workspace.id.clone();
        let plain = self.form.as_ref().and_then(|form| self.agent(&form.agent)).is_some_and(|agent| agent.execution_protocol.as_deref() == Some("antigravity-cli"));
        let online = self.online();
        let Some(form) = &mut self.form else { return };
        let prompt = form.prompt.text().trim().to_string();
        form.error = match &form.models {
            _ if form.sending => return,
            _ if prompt.is_empty() => Some("Write a message first.".into()),
            _ if !online => Some("Not connected to Anvil.".into()),
            _ if plain && form.session => Some("This provider runs tasks only. Choose Task or another provider.".into()),
            Loaded::Loading | Loaded::Not => Some("Wait until the models have loaded.".into()),
            Loaded::Failed(error) => Some(error.clone()),
            Loaded::Ready(_) if form.model.is_empty() => Some("Choose a model.".into()),
            Loaded::Ready(_) => None,
        };
        if form.error.is_some() {
            return;
        }
        form.sending = true;
        let project = form.project.clone();
        let local = plain || form.session || project.is_none();
        let mut input = json!({
            "workspaceId": workspace,
            "agentId": form.agent,
            "prompt": prompt,
            "model": form.model,
            "checkoutMode": if local { "local" } else { "worktree" },
        });
        if let Some(project) = &project {
            input["projectId"] = json!(project);
        }
        if form.session {
            input["kind"] = json!("session");
            input["runTitle"] = json!(session_title(&prompt));
            match form.workflow.as_deref() {
                Some("chat") => input["sessionMode"] = json!("chat"),
                Some(workflow) if workflow.starts_with(FACTORY) => {
                    input["sessionMode"] = json!("factory");
                    input["factoryId"] = json!(&workflow[FACTORY.len()..]);
                }
                _ => {}
            }
        } else if self.workflows.is_some() {
            input["workflow"] = json!(form.workflow.as_deref().unwrap_or("default"));
        }
        let composer = &mut self.world.preferences.composer;
        composer.agent_id = form.agent.clone();
        composer.models_by_agent.insert(form.agent.clone(), form.model.clone());
        if let Some(effort) = &form.effort {
            input["reasoningEffort"] = json!(effort);
            composer.reasoning_by_agent_model.insert(json!([form.agent, form.model]).to_string(), effort.clone());
        }
        let preferences = json!({ "workspaceId": workspace, "patch": { "composer": composer } });
        self.client.run(
            move |client| {
                if !local {
                    let status: GitStatus = client.request("projects:git-status", Some(json!(project)), Wait::Read)?;
                    if !status.path_exists || !status.git_available {
                        return Err("Anvil cannot use Git in this project's folder. Check the project on the computer that runs Anvil.".into());
                    }
                    if !status.is_repository {
                        return Err(NO_REPOSITORY.into());
                    }
                    let branches: Branches = client.request("projects:branches", Some(json!(project)), Wait::Read)?;
                    if let Some(base) = branches.default_worktree_base {
                        input["startBase"] = json!(base.reference);
                    }
                }
                let _ = client.request::<serde_json::Value>("workspaces:preferences:set", Some(preferences), Wait::Write);
                client.request::<Task>("tasks:start", Some(input), Wait::Write)
            },
            |app, result| {
                app.dirty = true;
                match result {
                    Ok(task) => {
                        let id = task.id.clone();
                        let home = app.home();
                        if let Some(form) = &mut app.form {
                            form.sending = false;
                            form.session = false;
                            form.workflow = None;
                            form.prompt.set_text("");
                        }
                        app.tasks.entry(id.clone()).or_insert(task);
                        app.list_changed();
                        if home {
                            app.show(&id);
                        }
                    }
                    Err(error) => {
                        if let Some(form) = &mut app.form {
                            form.sending = false;
                            form.error = Some(error);
                        }
                    }
                }
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::session_title;

    #[test]
    fn names_a_session_after_its_first_line() {
        assert_eq!(session_title(" Plan it \nmore"), "Plan it");
        let long = session_title(&"é".repeat(80));
        assert!(long.chars().count() == 60 && long.ends_with('…'));
    }
}
