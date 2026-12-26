use crate::text::Text;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::HashMap;

pub const COMPACTED: &str = "Context compacted. Earlier model history was summarized; this log is unchanged.";

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub workspace_id: String,
    pub project_id: Option<String>,
    pub parent_task_id: Option<String>,
    pub kind: Option<String>,
    pub checkout_mode: Option<String>,
    pub agent_id: String,
    pub agent_label: Text,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub prompt: Text,
    pub title: Text,
    pub cwd: Text,
    pub status: String,
    pub delivery_status: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub settled_at: Option<i64>,
    pub error: Option<Text>,
    pub delivery_error: Option<Text>,
    pub last_message: Option<Text>,
    pub branch_name: Option<Text>,
    pub base_branch: Option<Text>,
    pub base_commit: Option<String>,
    pub head_commit: Option<String>,
    pub pushed_commit: Option<String>,
    pub review_paths: Option<Vec<Text>>,
    #[serde(default)]
    pub files_changed: u32,
    #[serde(default)]
    pub additions: u32,
    #[serde(default)]
    pub deletions: u32,
    pub session_id: Option<String>,
    pub factory_run: Option<FactoryRun>,
    pub crew_pattern: Option<String>,
    pub prompt_queue: Option<Vec<QueuedPrompt>>,
    pub triage: Option<Triage>,
    pub context_used: Option<f64>,
    pub context_size: Option<f64>,
    #[serde(default)]
    pub context_compacting: Option<bool>,
    pub context_compaction_error: Option<Text>,
    #[serde(default)]
    pub input_tokens: f64,
    #[serde(default)]
    pub output_tokens: f64,
    #[serde(default)]
    pub cached_tokens: f64,
    #[serde(default)]
    pub total_tokens: f64,
    pub cost_usd: Option<f64>,
    pub checks: Option<Checks>,
    pub working_time_ms: Option<i64>,
    pub working_started_at: Option<i64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryRun {
    pub name: Option<Text>,
    pub waiting_for: Option<Text>,
    pub gate_kind: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct QueuedPrompt {
    pub id: String,
    pub message: Text,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Triage {
    pub seen_at: Option<i64>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Checks {
    pub status: String,
    pub command: Option<Text>,
}

impl Task {
    pub fn is_session(&self) -> bool {
        self.kind.as_deref() == Some("session")
    }

    pub fn is_local(&self) -> bool {
        self.checkout_mode.as_deref() == Some("local")
    }

    pub fn running(&self) -> bool {
        self.status == "running"
    }

    pub fn activity_at(&self) -> i64 {
        self.ended_at.unwrap_or(self.started_at)
    }

    pub fn compacting(&self) -> bool {
        self.context_compacting == Some(true)
    }

    pub fn context_used(&self) -> Option<f64> {
        self.context_used.filter(|used| *used >= 0.0)
    }

    pub fn context_size(&self) -> Option<f64> {
        self.context_size.filter(|size| *size > 0.0)
    }

    pub fn working_ms(&self, now: i64) -> i64 {
        match (self.working_time_ms, self.working_started_at) {
            (None, None) => (now - self.started_at).max(0),
            (measured, open) => measured.unwrap_or(0) + open.map_or(0, |start| (now - start).max(0)),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEvent {
    pub id: String,
    pub task_id: String,
    pub sequence: Option<i64>,
    pub worker_id: Option<String>,
    pub ts: i64,
    pub stream: String,
    pub kind: String,
    pub category: String,
    pub text: Text,
    pub title: Option<Text>,
    pub edits: Option<Vec<Edit>>,
    pub media: Option<Vec<Media>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Edit {
    pub path: Text,
    pub additions: u32,
    pub deletions: u32,
    pub hunks: Text,
    pub omitted: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Media {
    pub source: Option<Text>,
    pub width: Option<f64>,
    pub height: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Cursor {
    pub sequence: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsPage {
    pub events: Vec<TaskEvent>,
    pub newest_cursor: Option<Cursor>,
    pub has_older: bool,
    pub has_newer: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub name: Text,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub auto_compact_context: Option<bool>,
    pub context_compaction_threshold: Option<f64>,
}

impl Settings {
    pub fn compact_at(&self) -> Option<f64> {
        (self.auto_compact_context != Some(false)).then(|| self.context_compaction_threshold.unwrap_or(75.0))
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    #[serde(default)]
    pub composer: ComposerPreferences,
    pub last_project_id: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ComposerPreferences {
    pub agent_id: String,
    pub models_by_agent: HashMap<String, String>,
    pub reasoning_by_agent_model: HashMap<String, String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: Text,
    #[serde(default)]
    pub path: Text,
    #[serde(default)]
    pub ship_pushes: bool,
    pub ship_branch: Option<Text>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Snapshot {
    pub workspaces: Vec<Workspace>,
    pub workspace: Workspace,
    pub settings: Settings,
    pub preferences: Preferences,
    pub projects: Vec<Project>,
    pub tasks: Vec<Task>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub label: Text,
    pub execution_protocol: Option<String>,
    #[serde(default)]
    pub supports_steering: bool,
    #[serde(default)]
    pub supports_compaction: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Models {
    pub models: Vec<String>,
    #[serde(default)]
    pub display_by_model: HashMap<String, ModelDisplay>,
    #[serde(default)]
    pub reasoning_by_model: HashMap<String, Reasoning>,
    pub error: Option<Text>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ModelDisplay {
    pub name: Text,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Reasoning {
    pub options: Vec<ReasoningOption>,
    pub default: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ReasoningOption {
    pub id: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Commands {
    pub commands: Vec<Command>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub name: Text,
    #[serde(default)]
    pub description: Text,
    pub insert_text: Text,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub path_exists: bool,
    pub git_available: bool,
    pub is_repository: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Branches {
    pub current_branch: Option<Text>,
    pub default_branch: Option<Text>,
    pub default_worktree_base: Option<WorktreeBase>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct WorktreeBase {
    #[serde(rename = "ref")]
    pub reference: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Commit {
    pub sha: Text,
    pub subject: Text,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Diff {
    pub patch: Text,
    #[serde(default)]
    pub commits: Vec<Commit>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub branch: Text,
    pub ahead: u32,
    pub behind: u32,
    #[serde(default)]
    pub overlapping_paths: Vec<Text>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePreferences {
    pub workspace_id: String,
    pub preferences: Preferences,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettings {
    pub workspace_id: String,
    pub settings: Settings,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rewound {
    pub task_id: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Health {
    pub ok: bool,
    pub service: Text,
    pub ready: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub workspace_id: String,
    pub agent_id: String,
    pub status: String,
    #[serde(default)]
    pub accounts: Vec<Text>,
    pub message: Option<Text>,
    pub session_id: Option<String>,
    pub terminal_session_id: Option<String>,
    pub auth_url: Option<String>,
    pub auth_action: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Callback {
    pub error: Option<Text>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Terminal {
    pub data: String,
    pub sequence: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutput {
    pub session_id: String,
    pub data: String,
    pub sequence: u64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Folders {
    pub path: String,
    pub directories: Vec<FolderItem>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FolderItem {
    pub name: String,
    pub repository: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Workflows {
    pub selected: String,
    pub options: Vec<Workflow>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Workflow {
    pub id: String,
    pub kind: String,
    pub label: Text,
    #[serde(default)]
    pub description: Text,
    pub seat: Option<FactoryModel>,
    pub error: Option<Text>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryModel {
    pub agent_id: String,
    #[serde(default)]
    pub model: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FactoryLibrary {
    pub active: Option<String>,
    pub items: Vec<FactoryItem>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FactoryItem {
    pub id: String,
    pub name: Text,
    #[serde(default)]
    pub description: Option<Text>,
    #[serde(default)]
    pub stages: usize,
    pub error: Option<Text>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Factory {
    pub id: String,
    pub revision: String,
    pub files: HashMap<String, String>,
    pub name: Option<Text>,
    pub description: Option<Text>,
    pub default_model: Option<FactoryModel>,
    pub worker_models: HashMap<String, FactoryModel>,
    pub blueprint: Option<Value>,
    pub errors: Vec<Text>,
}

impl Factory {
    pub fn stages(&self) -> Option<&Map<String, Value>> {
        self.blueprint.as_ref()?.get("stages")?.as_object()
    }

    pub fn strategy(&self) -> Option<&Value> {
        self.blueprint.as_ref()?.get("x-anvil-strategy")
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct FactoryChange {
    pub id: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CrewSnapshot {
    pub crew: CrewState,
    pub workers: Vec<CrewWorker>,
    #[serde(default)]
    pub messages: Vec<CrewMessage>,
    pub items: Vec<CrewItem>,
    pub results: Vec<CrewResult>,
    pub issues: Option<Vec<CrewIssue>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewState {
    pub task_id: String,
    pub pattern: String,
    pub workflow: Value,
    pub stage: Text,
    #[serde(default)]
    pub round: u32,
    pub status: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewWorker {
    pub id: String,
    pub role: String,
    pub label: Text,
    pub agent_id: String,
    pub model: Option<Text>,
    pub status: String,
    #[serde(default)]
    pub assignment: CrewAssignment,
    pub error: Option<Text>,
    #[serde(default)]
    pub total_tokens: f64,
    pub cost_usd: Option<f64>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct CrewAssignment {
    pub summary: Option<Text>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewMessage {
    pub text: Text,
    pub route: Option<CrewRoute>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CrewRoute {
    pub reply: Option<Text>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewItem {
    pub id: String,
    pub worker_id: Option<String>,
    pub kind: String,
    pub title: Text,
    pub body: Option<Text>,
    pub reply: Option<Text>,
    #[serde(default)]
    pub options: Vec<Text>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewResult {
    pub worker_id: Option<String>,
    pub kind: String,
    pub payload: Value,
}

#[derive(Clone, Debug, Deserialize)]
pub struct CrewIssue {
    pub key: String,
    pub severity: String,
    pub body: Text,
    pub file: Option<Text>,
    pub line: Option<u32>,
    #[serde(default)]
    pub sources: Vec<Text>,
    pub state: String,
}

#[derive(Debug)]
pub enum ServerEvent {
    Factory(FactoryChange),
    Crew(Box<CrewSnapshot>),
    Account(Account),
    Terminal(TerminalOutput),
    Task(Box<Task>),
    TaskDeleted(String),
    Event(Box<TaskEvent>),
    Rewound(String),
    Selected(Box<Snapshot>),
    Projects(Vec<Project>),
    Preferences(WorkspacePreferences),
    Settings(WorkspaceSettings),
    ModelsChanged,
}

pub fn decode(channel: &str, payload: &str) -> serde_json::Result<Option<ServerEvent>> {
    use serde_json::from_str;
    Ok(Some(match channel {
        "task:updated" => ServerEvent::Task(from_str(payload)?),
        "task:deleted" => ServerEvent::TaskDeleted(from_str(payload)?),
        "task:event" => ServerEvent::Event(from_str(payload)?),
        "task:rewound" => ServerEvent::Rewound(from_str::<Rewound>(payload)?.task_id),
        "workspaces:selected" => ServerEvent::Selected(from_str(payload)?),
        "projects:changed" => ServerEvent::Projects(from_str(payload)?),
        "workspaces:preferences:changed" => ServerEvent::Preferences(from_str(payload)?),
        "settings:changed" => ServerEvent::Settings(from_str(payload)?),
        "accounts:changed" => ServerEvent::Account(from_str(payload)?),
        "terminals:output" => ServerEvent::Terminal(from_str(payload)?),
        "factories:changed" => ServerEvent::Factory(from_str(payload)?),
        "crew:updated" => ServerEvent::Crew(from_str(payload)?),
        "agents:models:changed" => ServerEvent::ModelsChanged,
        _ => return Ok(None),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_a_task_with_nulls_and_unknown_fields() {
        let payload = r#"{"id":"t1","workspaceId":"w","projectId":"p","agentId":"codex","agentLabel":"Codex",
            "prompt":"Fix \u001b[31mit","title":"Fix it","cwd":"/tmp/x","status":"running","deliveryStatus":"working",
            "startedAt":1700000000000,"endedAt":null,"inputTokens":10,"outputTokens":2,"cachedTokens":0,"totalTokens":12,
            "costUsd":null,"filesChanged":0,"additions":0,"deletions":0,"contextUsed":1200.0,"contextSize":null,
            "factoryRun":{"name":"Plan","stage":"plan","waitingFor":"Approve the plan?","gateKind":"approval"},
            "promptQueue":[{"id":"q","message":"next"}],"triage":{},"somethingNew":{"a":1}}"#;
        let Some(ServerEvent::Task(task)) = decode("task:updated", payload).unwrap() else { panic!() };
        assert_eq!(&*task.prompt, "Fix it");
        assert_eq!(task.context_used(), Some(1200.0));
        assert_eq!(task.context_size(), None);
        assert!(!task.is_session());
        assert_eq!(task.factory_run.unwrap().gate_kind.as_deref(), Some("approval"));
    }

    #[test]
    fn decodes_events_with_edits() {
        let payload = r#"{"id":"tool-use:1","taskId":"t1","sequence":4,"ts":1,"stream":"stdout","kind":"output","category":"tool_use",
            "text":"Edit\nsrc/a.ts","edits":[{"path":"src/a.ts","additions":1,"deletions":0,"hunks":"@@ -1 +1,2 @@\n a\n+b","omitted":3}],
            "media":[{"id":"m","source":"screenshot","width":10,"height":20}]}"#;
        let Some(ServerEvent::Event(event)) = decode("task:event", payload).unwrap() else { panic!() };
        assert_eq!(event.edits.unwrap()[0].omitted, Some(3));
        assert_eq!(event.sequence, Some(4));
    }

    #[test]
    fn ignores_channels_it_does_not_use() {
        assert!(decode("terminal:data", "{\"x\":1}").unwrap().is_none());
        assert!(decode("task:updated", "{}").is_err());
    }

    #[test]
    fn compaction_point_follows_the_settings() {
        assert_eq!(Settings::default().compact_at(), Some(75.0));
        let off = Settings { auto_compact_context: Some(false), context_compaction_threshold: Some(60.0) };
        assert_eq!(off.compact_at(), None);
    }
}
