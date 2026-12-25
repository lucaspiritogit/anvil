use crate::history::Entry;
use crate::protocol::{Settings, Task};
use crate::steps::{Kind, is_result, user_text};
use crate::text::{first_line, tokens};
use crate::theme::{Theme, fg};
use crate::view::{Hit, VLine, span};
use crate::wrap::{Spans, truncate, wrap};
use ratatui::style::{Color, Stylize};
use ratatui::text::Span;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Part {
    User,
    Reply,
    Thinking,
    Read,
    Shell,
    Edit,
    Tool,
    Image,
}

const PARTS: [(Part, &str); 8] = [
    (Part::User, "Your messages"),
    (Part::Reply, "Agent replies"),
    (Part::Thinking, "Thinking"),
    (Part::Read, "File reads and searches"),
    (Part::Shell, "Shell output"),
    (Part::Edit, "Edits"),
    (Part::Tool, "MCP and other tools"),
    (Part::Image, "Images"),
];

#[derive(Debug)]
struct Item {
    part: Part,
    label: String,
    tokens: f64,
    event: Option<usize>,
}

#[derive(Debug)]
pub struct Analysis {
    parts: Vec<(Part, &'static str, f64)>,
    other: f64,
    scaled: bool,
    compacted: bool,
    partial: bool,
    largest: Vec<Item>,
}

fn estimate(text: &str) -> f64 {
    (text.chars().count() as f64 / 4.0).ceil()
}

fn analyze(events: &[Entry], prompt: &str, complete: bool, used: Option<f64>) -> Analysis {
    let mut items: Vec<Item> = Vec::new();
    let mut tools: HashMap<&str, usize> = HashMap::new();
    let mut last_tool: Option<usize> = None;
    let mut text: Option<usize> = None;
    let mut compacted = false;
    if complete && !prompt.trim().is_empty() {
        items.push(Item { part: Part::User, label: first_line(prompt.trim()).into(), tokens: estimate(prompt), event: None });
    }
    for (index, entry) in events.iter().enumerate() {
        let event = &entry.event;
        if event.worker_id.is_some() {
            continue;
        }
        if entry.kind == Kind::Compaction {
            items.clear();
            tools.clear();
            (last_tool, text, compacted) = (None, None, true);
            continue;
        }
        let mut add = |part, label: String, tokens| {
            items.push(Item { part, label, tokens, event: Some(index) });
            items.len() - 1
        };
        if event.kind == "delivery" {
            if let Some((_, message)) = user_text(event) {
                add(Part::User, first_line(message.trim()).into(), estimate(message));
                text = None;
            }
        } else if event.kind == "output" && event.category == "tool_use" {
            let part = match entry.kind {
                Kind::Read | Kind::Search if !event.text.starts_with("mcp__") => Part::Read,
                Kind::Shell => Part::Shell,
                Kind::Edit => Part::Edit,
                _ => Part::Tool,
            };
            let label = event.title.as_deref().map(str::to_string).unwrap_or_else(|| event.text.lines().take(2).map(str::trim).collect::<Vec<_>>().join(" "));
            let edits: f64 = event.edits.iter().flatten().map(|edit| estimate(&edit.hunks)).sum();
            let tool = add(part, label, estimate(&event.text) + edits);
            tools.insert(event.id.trim_start_matches("tool-use:"), tool);
            (last_tool, text) = (Some(tool), None);
        } else if event.kind == "output" && is_result(event) {
            match tools.get(event.id.trim_start_matches("tool-result:")).copied().or(last_tool) {
                Some(owner) => items[owner].tokens += estimate(&event.text),
                None => {
                    add(Part::Tool, "Tool result".into(), estimate(&event.text));
                }
            }
            text = None;
        } else if event.kind == "output" && matches!(&*event.category, "message" | "thinking") {
            let part = if event.category == "message" { Part::Reply } else { Part::Thinking };
            match text.filter(|item| items[*item].part == part) {
                Some(item) => items[item].tokens += estimate(&event.text),
                None => {
                    items.push(Item { part, label: first_line(event.text.trim()).into(), tokens: estimate(&event.text), event: Some(index) });
                    text = Some(items.len() - 1);
                }
            }
        }
        for media in event.media.iter().flatten() {
            if let (Some(width), Some(height)) = (media.width, media.height) {
                let label = media.source.as_deref().unwrap_or("Image").to_string();
                items.push(Item { part: Part::Image, label, tokens: (width * height / 750.0).ceil().min(1600.0), event: Some(index) });
            }
        }
    }
    let total: f64 = items.iter().map(|item| item.tokens).sum();
    let scale = used.filter(|used| total > *used).map_or(1.0, |used| used / total);
    for item in &mut items {
        item.tokens = if scale < 1.0 { (item.tokens * scale).floor() } else { item.tokens };
    }
    let parts: Vec<_> = PARTS
        .iter()
        .map(|(part, label)| (*part, *label, items.iter().filter(|item| item.part == *part).map(|item| item.tokens).sum::<f64>()))
        .filter(|(.., tokens)| used.is_some() && *tokens > 0.0)
        .collect();
    items.sort_by(|first, second| second.tokens.total_cmp(&first.tokens));
    items.truncate(6);
    Analysis {
        other: used.map_or(0.0, |used| used - parts.iter().map(|(.., tokens)| tokens).sum::<f64>()),
        parts,
        scaled: scale < 1.0,
        compacted,
        partial: !complete && !compacted,
        largest: items,
    }
}

pub fn percent(task: &Task) -> Option<f64> {
    Some((task.context_used()? / task.context_size()? * 100.0).round())
}

pub fn gauge(percent: f64, cells: usize, settings: &Settings, danger: bool, theme: &Theme) -> Spans {
    let at = |value: f64| ((value / 100.0 * cells as f64).round() as usize).min(cells);
    let filled = at(percent).max(usize::from(percent > 0.0));
    let limit = settings.compact_at();
    let mark = limit.map(|value| at(value).min(cells - 1));
    let color = match limit {
        _ if danger => theme.danger.mark,
        limit if percent >= limit.unwrap_or(75.0) => theme.warn.mark,
        _ => theme.soft,
    };
    (0..cells)
        .map(|cell| match cell {
            _ if mark == Some(cell) => span("┃", fg(theme.dim)),
            _ if cell < filled => span("━", fg(color)),
            _ => span("─", fg(theme.line_strong)),
        })
        .collect()
}

fn color(part: Part, theme: &Theme) -> Color {
    match part {
        Part::User => theme.accent,
        Part::Reply => theme.fg,
        Part::Thinking => theme.review.mark,
        Part::Read => theme.run.mark,
        Part::Shell => theme.ok.mark,
        Part::Edit => theme.warn.mark,
        Part::Tool => theme.danger.mark,
        Part::Image => theme.dim,
    }
}

pub struct Facts<'a> {
    pub task: &'a Task,
    pub settings: &'a Settings,
    pub events: &'a [Entry],
    pub complete: bool,
    pub can_compact: bool,
    pub busy: bool,
}

pub fn lines(facts: &Facts, theme: &Theme, limit: usize) -> Vec<VLine> {
    let Facts { task, settings, .. } = *facts;
    let mut out: Vec<VLine> = Vec::new();
    let bar = limit.saturating_sub(4).clamp(10, 72);
    let push = |spans: Spans, out: &mut Vec<VLine>| {
        let mut spans = spans;
        spans.insert(0, Span::raw("  "));
        truncate(&mut spans, limit);
        out.push(VLine { gutter: 2, ..VLine::new(spans) });
    };
    let note = |text: String, color: Color, out: &mut Vec<VLine>| {
        for row in wrap(vec![span(text, fg(color))], bar, &[]) {
            push(row, out);
        }
    };
    let heading = |title: &str, aside: &str, out: &mut Vec<VLine>| {
        out.push(VLine::default());
        let gap = bar.saturating_sub(title.len() + aside.len());
        push(vec![span(title.to_string(), fg(theme.fg).bold()), Span::raw(" ".repeat(gap)), span(aside.to_string(), fg(theme.faint))], out);
        out.push(VLine::default());
    };
    let value = |label: &str, text: String, out: &mut Vec<VLine>| {
        let gap = bar.saturating_sub(label.len() + text.chars().count());
        push(vec![span(label.to_string(), fg(theme.soft)), Span::raw(" ".repeat(gap)), span(text, fg(theme.fg))], out);
    };

    let (used, size) = (task.context_used(), task.context_size());
    match used {
        None => note("The agent has not reported how full its context is yet.".into(), theme.dim, &mut out),
        Some(used) => {
            let percent = percent(task);
            let head = percent.map_or(tokens(used), |percent| format!("{percent:.0}%"));
            let rest = size.map_or("  tokens used, window size unknown".into(), |size| format!("  {} of {} tokens", tokens(used), tokens(size)));
            push(vec![span(head, fg(theme.fg).bold()), span(rest, fg(theme.dim))], &mut out);
            if let Some(percent) = percent {
                push(gauge(percent, bar, settings, task.context_compaction_error.is_some(), theme), &mut out);
            }
        }
    }
    let hint = if task.compacting() || facts.busy {
        Some("Compacting…".into())
    } else if facts.can_compact && task.running() {
        Some("You can compact when this turn ends.".into())
    } else if size.is_some() {
        Some(settings.compact_at().map_or("Automatic compaction is off".into(), |limit| format!("Compacts automatically at {limit:.0}%")))
    } else {
        None
    };
    if let Some(hint) = hint {
        note(hint, theme.dim, &mut out);
    }
    if facts.can_compact && !task.running() && !task.compacting() && !facts.busy {
        push(vec![span("c", fg(theme.fg).bold()), span("  Compact now: summarize earlier model history in this session", fg(theme.dim))], &mut out);
    }
    if let Some(error) = &task.context_compaction_error {
        note(error.to_string(), theme.danger.text, &mut out);
    }

    let analysis = analyze(facts.events, &task.prompt, facts.complete, used);
    if let Some(used) = used.filter(|_| !analysis.parts.is_empty()) {
        heading("What fills it", "Estimated", &mut out);
        let mut rows: Vec<_> = analysis.parts.iter().map(|(part, label, tokens)| (color(*part, theme), *label, *tokens)).collect();
        if analysis.other > 0.0 {
            rows.push((theme.line_strong, "Everything else", analysis.other));
        }
        let mut stack = Spans::new();
        let mut drawn = 0;
        let mut sum = 0.0;
        for (color, _, tokens) in &rows {
            sum += tokens;
            let end = ((sum / used * bar as f64).round() as usize).min(bar);
            stack.push(span("█".repeat(end.saturating_sub(drawn)), fg(*color)));
            drawn = drawn.max(end);
        }
        push(stack, &mut out);
        out.push(VLine::default());
        for (color, label, count) in rows {
            let share = count / used * 100.0;
            let share = if share > 0.0 && share < 1.0 { "<1%".into() } else { format!("{share:.0}%") };
            let text = format!("~{}", tokens(count));
            let gap = bar.saturating_sub(2 + label.len() + text.len() + 6);
            push(
                vec![span("■ ", fg(color)), span(label, fg(theme.soft)), Span::raw(" ".repeat(gap)), span(text, fg(theme.dim)), span(format!("{share:>6}"), fg(theme.fg))],
                &mut out,
            );
        }
        out.push(VLine::default());
        let text = if analysis.scaled {
            "The transcript text is larger than the measured total, so these shares are scaled down to fit it.".into()
        } else {
            format!(
                "Counted from the transcript{}. Everything else is the rest of the measured total: the system prompt, tool definitions{}{} and hidden input.",
                if analysis.compacted { " since the last compaction" } else { "" },
                if analysis.compacted { ", the summary" } else { "" },
                if analysis.partial { ", older steps" } else { "" },
            )
        };
        note(text, theme.faint, &mut out);
    }
    if !analysis.largest.is_empty() {
        heading("Largest items", "Estimated", &mut out);
        for item in &analysis.largest {
            let text = format!("~{}", tokens(item.tokens));
            let label = crate::wrap::clip(&item.label, bar.saturating_sub(text.len() + 4));
            let gap = bar.saturating_sub(2 + crate::wrap::width(&[Span::raw(label.clone())]) + text.len());
            push(vec![span("■ ", fg(color(item.part, theme))), span(label, fg(theme.soft)), Span::raw(" ".repeat(gap)), span(text, fg(theme.dim))], &mut out);
            if let (Some(event), Some(line)) = (item.event, out.last_mut()) {
                line.hit = Hit::Jump(event);
            }
        }
    }
    if task.total_tokens > 0.0 {
        heading("Billed so far", "Measured", &mut out);
        for (label, count) in [("Tokens", task.total_tokens), ("Input", task.input_tokens), ("Cached", task.cached_tokens), ("Output", task.output_tokens)] {
            if count > 0.0 {
                value(label, tokens(count), &mut out);
            }
        }
        if let Some(cost) = task.cost_usd {
            value("Cost", format!("${cost:.2}"), &mut out);
        }
        out.push(VLine::default());
        note("Adds up every model request, so it is larger than the context.".into(), theme.faint, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::COMPACTED;
    use crate::steps::tests::{entries, event};

    fn text(count: usize) -> String {
        "x".repeat(count * 4)
    }

    #[test]
    fn splits_the_measured_total() {
        let events = entries(vec![event("tool-use:1", "tool_use", "Bash\nls"), event("tool-result:1", "tool_result", &text(100)), event("m", "message", &text(50))]);
        let analysis = analyze(&events, &text(10), true, Some(1000.0));
        let parts: Vec<_> = analysis.parts.iter().map(|(.., tokens)| *tokens).collect();
        assert_eq!(parts, [10.0, 50.0, 102.0]);
        assert_eq!(analysis.other, 838.0);
        assert!(!analysis.scaled && !analysis.partial);
        assert_eq!(analysis.largest[0].event, Some(0));
    }

    #[test]
    fn starts_again_after_compaction_and_scales_down_when_too_large() {
        let events = entries(vec![event("a", "message", &text(500)), event("c", "system", COMPACTED), event("b", "message", &text(100))]);
        let analysis = analyze(&events, "", false, Some(50.0));
        assert!(analysis.scaled && analysis.compacted && !analysis.partial);
        assert_eq!(analysis.parts[0].2, 50.0);
        assert_eq!(analysis.other, 0.0);
    }

    #[test]
    fn says_so_when_nothing_was_measured() {
        let task = Task::default();
        let settings = Settings::default();
        let facts = Facts { task: &task, settings: &settings, events: &[], complete: true, can_compact: false, busy: false };
        let text: Vec<_> = lines(&facts, &crate::theme::DARK, 80).iter().map(VLine::text).collect();
        assert_eq!(text, ["  The agent has not reported how full its context is yet."]);
    }

    #[test]
    fn the_gauge_marks_the_compaction_point() {
        let cells = gauge(50.0, 10, &Settings::default(), false, &crate::theme::DARK);
        assert_eq!(cells.iter().map(|cell| &*cell.content).collect::<String>(), "━━━━━───┃─");
    }
}
