use crate::protocol::Task;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Running,
    NeedsInput,
    Review,
    Done,
    Failed,
    Idle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Group {
    NeedsYou,
    Running,
    Done,
    Archived,
}

impl Group {
    pub const ALL: [Self; 4] = [Self::NeedsYou, Self::Running, Self::Done, Self::Archived];

    pub fn label(self) -> &'static str {
        match self {
            Self::NeedsYou => "Needs you",
            Self::Running => "Running",
            Self::Done => "Done",
            Self::Archived => "Archived",
        }
    }
}

fn working(task: &Task) -> bool {
    task.settled_at.is_none() && (task.running() || matches!(&*task.delivery_status, "finalizing" | "did_not_commit" | "merge_conflict"))
}

pub fn finished_unseen(task: &Task) -> bool {
    task.settled_at.is_none()
        && !working(task)
        && matches!(&*task.status, "succeeded" | "failed")
        && task.activity_at() > task.triage.as_ref().and_then(|triage| triage.seen_at).unwrap_or(0)
}

fn greeting(message: &str) -> bool {
    let message = message.to_lowercase();
    let rest = ["hello", "hi", "hey"]
        .iter()
        .find_map(|word| message.strip_prefix(word).filter(|rest| rest.starts_with(['!', ',', '.', ' '])))
        .unwrap_or(&message)
        .trim_start_matches(['!', ',', '.', ' ']);
    let question = rest.trim_end_matches('?').trim_end_matches(" today");
    matches!(question, "how can i help" | "how can i help you" | "what can i help you with" | "what would you like to work on")
}

fn asks_question(task: &Task) -> bool {
    task.last_message.as_deref().map(str::trim).is_some_and(|message| message.ends_with('?') && !greeting(message))
}

fn budget_paused(task: &Task) -> bool {
    task.error.as_deref().is_some_and(|error| error.starts_with("Budget paused"))
        || task.delivery_status == "preparing" && task.delivery_error.as_deref().is_some_and(|error| error.starts_with("Budget paused") || error.starts_with("Blocked"))
}

fn waiting(task: &Task) -> bool {
    task.factory_run.as_ref().is_some_and(|run| run.waiting_for.is_some())
}

pub fn status(task: &Task) -> Status {
    let unseen = || if finished_unseen(task) { Status::Review } else { Status::Done };
    if task.settled_at.is_none() {
        if waiting(task) && matches!(&*task.status, "running" | "pending") || budget_paused(task) {
            return Status::NeedsInput;
        }
        if working(task) {
            return Status::Running;
        }
    } else {
        return match &*task.status {
            "failed" => Status::Failed,
            "succeeded" => Status::Done,
            _ => Status::Idle,
        };
    }
    match (&*task.status, &*task.delivery_status) {
        ("pending" | "cancelled", _) => Status::Idle,
        ("failed", _) | (_, "failed" | "agent_failed") => Status::Failed,
        _ if asks_question(task) => Status::NeedsInput,
        (_, "reviewable") => Status::Review,
        _ if task.is_session() => match unseen() {
            Status::Review => Status::Review,
            _ => Status::Idle,
        },
        (_, "approved") => Status::Done,
        (_, "unavailable") => Status::Idle,
        _ => unseen(),
    }
}

pub fn label(task: &Task) -> &'static str {
    let status = status(task);
    let gate = waiting(task) && task.factory_run.as_ref().is_some_and(|run| run.gate_kind.as_deref() != Some("question"));
    match status {
        Status::NeedsInput if budget_paused(task) => "Budget paused",
        Status::NeedsInput if gate => "Approval required",
        _ if task.delivery_status == "merge_conflict" => "Resolving conflicts",
        _ if task.status == "cancelled" => "Cancelled",
        Status::NeedsInput => "Needs input",
        _ if task.status == "pending" && task.error.is_some() => "Paused",
        _ if task.status == "pending" => "Queued",
        _ if task.delivery_status == "approved" => "Shipped",
        Status::Review if task.delivery_status != "reviewable" => "New reply",
        Status::Review => "Ready for review",
        Status::Running => "Running",
        Status::Done => "Done",
        Status::Failed => "Failed",
        Status::Idle => "Idle",
    }
}

pub fn group(task: &Task) -> Group {
    if task.settled_at.is_some() {
        return Group::Archived;
    }
    match status(task) {
        Status::NeedsInput | Status::Review | Status::Failed => Group::NeedsYou,
        Status::Running => Group::Running,
        Status::Idle if task.status == "pending" => Group::Running,
        Status::Idle | Status::Done => Group::Done,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Gate {
    pub opened_at: i64,
    pub approval: bool,
    pub text: String,
}

pub fn gate(task: &Task) -> Option<Gate> {
    let run = task.factory_run.as_ref()?;
    let text = run.waiting_for.as_ref()?;
    (task.status == "pending" && task.settled_at.is_none()).then_some(())?;
    Some(Gate { opened_at: task.ended_at?, approval: run.gate_kind.as_deref() != Some("question"), text: text.to_string() })
}

pub fn can_ship(task: &Task) -> bool {
    task.settled_at.is_none() && task.delivery_status == "reviewable" && !task.running()
}

pub fn has_diff(task: &Task) -> bool {
    match (&*task.status, &*task.delivery_status) {
        (_, "reviewable" | "approved") => true,
        ("pending", _) if task.error.is_none() => false,
        _ if task.is_local() => task.review_paths.as_ref().is_some_and(|paths| !paths.is_empty()),
        _ => task.base_commit.is_some() && task.head_commit.is_some() && task.files_changed > 0,
    }
}

pub fn diff_revision(task: &Task) -> String {
    format!("{}|{:?}|{:?}|{:?}|{:?}", task.id, task.base_commit, task.head_commit, task.review_paths, task.ended_at.filter(|_| task.is_local()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::FactoryRun;
    use crate::text::Text;

    fn task(status: &str, delivery: &str) -> Task {
        Task { status: status.into(), delivery_status: delivery.into(), started_at: 5, ended_at: Some(10), ..Task::default() }
    }

    #[test]
    fn groups_like_the_sidebar() {
        for (value, expected, name) in [
            (task("running", "working"), Group::Running, "Running"),
            (task("succeeded", "reviewable"), Group::NeedsYou, "Ready for review"),
            (task("failed", "agent_failed"), Group::NeedsYou, "Failed"),
            (task("succeeded", "approved"), Group::Done, "Shipped"),
            (task("pending", "preparing"), Group::Running, "Queued"),
            (task("cancelled", "unavailable"), Group::Done, "Cancelled"),
            (task("succeeded", "no_changes"), Group::NeedsYou, "New reply"),
            (task("succeeded", "merge_conflict"), Group::Running, "Resolving conflicts"),
            (Task { settled_at: Some(1), ..task("succeeded", "approved") }, Group::Archived, "Shipped"),
            (Task { last_message: Some(Text::new("Which one?")), ..task("succeeded", "no_changes") }, Group::NeedsYou, "Needs input"),
        ] {
            assert_eq!((group(&value), label(&value)), (expected, name));
        }
    }

    #[test]
    fn a_greeting_is_not_a_question() {
        assert!(greeting("Hi! How can I help you today?"));
        assert!(!greeting("Hi! Which file should I change?"));
    }

    #[test]
    fn opens_a_gate_only_while_the_task_waits() {
        let run = |kind: &str| Some(FactoryRun { name: None, waiting_for: Some(Text::new("Go?")), gate_kind: Some(kind.into()) });
        let waiting = Task { factory_run: run("approval"), ..task("pending", "preparing") };
        assert_eq!(gate(&waiting), Some(Gate { opened_at: 10, approval: true, text: "Go?".into() }));
        assert_eq!(label(&waiting), "Approval required");
        assert_eq!(gate(&Task { factory_run: run("question"), ..task("running", "working") }), None);
        assert!(!gate(&Task { factory_run: run("question"), ..task("pending", "preparing") }).unwrap().approval);
    }
}
