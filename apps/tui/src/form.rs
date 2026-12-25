use crate::app::{Action, App, Loaded, Modal, text_area};
use crate::net::Wait;
use crate::picker::{Choice, Picker};
use crate::protocol::{Branches, GitStatus, Models, Task};
use serde_json::json;
use xai_ratatui_textarea::{TextArea, TextAreaState};

pub const PROJECT: usize = 0;
pub const AGENT: usize = 1;
pub const MODEL: usize = 2;
pub const EFFORT: usize = 3;
pub const PROMPT: usize = 4;
pub const NO_REPOSITORY: &str = "Not a Git repository yet. Press Ctrl+G to run git init there and start.";

pub struct Form {
    pub project: String,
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

impl App {
    pub fn new_task(&mut self) {
        if !self.online() {
            return self.fail("Not connected to Anvil.");
        }
        if self.form.is_some() {
            return;
        }
        if self.world.projects.is_empty() {
            return self.add_project();
        }
        let known = |id: &String| self.world.projects.iter().any(|project| project.id == *id);
        let inside = |path: &str| self.here.as_ref().is_some_and(|(here, _)| here == path);
        let here = self.world.projects.iter().find(|project| inside(&project.path)).map(|project| project.id.clone());
        let project = [self.open_task().and_then(|task| task.project_id.clone()), here, self.world.preferences.last_project_id.clone()]
            .into_iter()
            .flatten()
            .find(known)
            .or_else(|| self.world.projects.first().map(|project| project.id.clone()));
        let Some(project) = project else {
            return;
        };
        let preferred = &self.world.preferences.composer.agent_id;
        let Some(agent) = self.agent(preferred).or(self.agents.first()).map(|agent| agent.id.clone()) else {
            return self.fail("This Anvil server offers no agents.");
        };
        self.form = Some(Form {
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

    pub fn load_models(&mut self) {
        let Some(form) = &mut self.form else { return };
        form.models = Loaded::Loading;
        let agent = form.agent.clone();
        let input = json!({ "agentId": agent, "workspaceId": self.world.workspace.id });
        self.client.call::<Models, _>("agents:models", Some(input), Wait::Read, move |app, result| {
            app.dirty = true;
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
            PROJECT => form.project = value,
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
            PROJECT => ("Project", self.world.projects.iter().map(|project| choice(&project.name, &project.id)).chain([add]).collect()),
            AGENT => ("Agent", self.agents.iter().map(|agent| choice(&agent.label, &agent.id)).collect()),
            MODEL => match &form.models {
                Loaded::Ready(models) => ("Model", models.models.iter().map(|id| choice(models.display_by_model.get(id).map_or(id, |display| &display.name), id)).collect()),
                _ => ("Model", Vec::new()),
            },
            _ => ("Thinking level", form.efforts().iter().map(|effort| choice(effort, effort)).collect()),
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
        let current = match field {
            PROJECT => &form.project,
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
        let local = self.form.as_ref().and_then(|form| self.agent(&form.agent)).is_some_and(|agent| agent.execution_protocol.as_deref() == Some("antigravity-cli"));
        let online = self.online();
        let Some(form) = &mut self.form else { return };
        let prompt = form.prompt.text().trim().to_string();
        form.error = match &form.models {
            _ if form.sending => return,
            _ if prompt.is_empty() => Some("Write what the agent should do.".into()),
            _ if !online => Some("Not connected to Anvil.".into()),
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
        let mut input = json!({
            "workspaceId": workspace,
            "projectId": project,
            "agentId": form.agent,
            "prompt": prompt,
            "model": form.model,
            "checkoutMode": if local { "local" } else { "worktree" },
        });
        if let Some(effort) = &form.effort {
            input["reasoningEffort"] = json!(effort);
        }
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
                client.request::<Task>("tasks:start", Some(input), Wait::Write)
            },
            |app, result| {
                app.dirty = true;
                match result {
                    Ok(task) => {
                        let id = task.id.clone();
                        app.form = None;
                        app.tasks.entry(id.clone()).or_insert(task);
                        app.list_changed();
                        app.show(&id);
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
