use crate::protocol::Diff;
use crate::text::plural;
use crate::theme::{Theme, fg};
use crate::view::{Hit, Source, VLine, span};
use crate::wrap::{Spans, expand_tabs, truncate, wrap};
use ratatui::style::{Color, Style, Stylize};
use ratatui::text::Span;
use std::collections::HashSet;
use std::ops::Range;
use std::path::Path;
use std::sync::Arc;
use xai_grok_markdown::Syntect;

const CHUNK: usize = 200;
const MAX_HIGHLIGHTED: usize = 2_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineKind {
    Hunk,
    Context,
    Added,
    Removed,
    Note,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiffLine {
    pub kind: LineKind,
    pub text: String,
    pub number: Option<u32>,
}

#[derive(Clone, Debug, Default)]
pub struct DiffFile {
    pub path: String,
    pub note: String,
    pub lines: Vec<DiffLine>,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Default)]
struct Hunk {
    old: u32,
    new: u32,
    old_left: u32,
    new_left: u32,
}

impl Hunk {
    fn parse(line: &str) -> Option<Self> {
        let (old, rest) = line.strip_prefix("@@ -")?.split_once(" +")?;
        let (new, _) = rest.split_once(" @@")?;
        let range = |text: &str| {
            let (start, count) = text.split_once(',').unwrap_or((text, "1"));
            Some((start.parse().ok()?, count.parse().ok()?))
        };
        let ((old, old_left), (new, new_left)) = (range(old)?, range(new)?);
        Some(Self { old, new, old_left, new_left })
    }

    fn line(&mut self, line: &str) -> DiffLine {
        let mut chars = line.chars();
        let sign = chars.next();
        let text = chars.as_str().to_string();
        let mut next = |old: bool, new: bool| {
            let number = if new { self.new } else { self.old };
            if old {
                self.old += 1;
                self.old_left = self.old_left.saturating_sub(1);
            }
            if new {
                self.new += 1;
                self.new_left = self.new_left.saturating_sub(1);
            }
            Some(number)
        };
        match sign {
            Some('+') => DiffLine { kind: LineKind::Added, text, number: next(false, true) },
            Some('-') => DiffLine { kind: LineKind::Removed, text, number: next(true, false) },
            Some('\\') => DiffLine { kind: LineKind::Note, text: text.trim().into(), number: None },
            _ => DiffLine { kind: LineKind::Context, text, number: next(true, true) },
        }
    }
}

pub fn parse_hunks(text: &str) -> Vec<DiffLine> {
    let mut hunk = Hunk::default();
    text.lines()
        .map(|line| match Hunk::parse(line) {
            Some(next) => {
                hunk = next;
                DiffLine { kind: LineKind::Hunk, text: line.into(), number: None }
            }
            None => hunk.line(line),
        })
        .collect()
}

pub fn parse_patch(patch: &str) -> Vec<DiffFile> {
    let mut files: Vec<DiffFile> = Vec::new();
    let mut hunk = Hunk::default();
    let mut old_path = String::new();
    for line in patch.lines() {
        if (hunk.old_left > 0 || hunk.new_left > 0) && !line.starts_with("diff --git ") {
            if let Some(file) = files.last_mut() {
                file.lines.push(hunk.line(line));
            }
            continue;
        }
        if let Some(header) = line.strip_prefix("diff --git ") {
            hunk = Hunk::default();
            files.push(DiffFile { path: header_path(header), ..DiffFile::default() });
            continue;
        }
        let Some(file) = files.last_mut() else { continue };
        let mut note = |text: &str| {
            if !file.note.is_empty() {
                file.note.push_str(" · ");
            }
            file.note.push_str(text);
        };
        if let Some(next) = Hunk::parse(line) {
            hunk = next;
            file.lines.push(DiffLine { kind: LineKind::Hunk, text: line.into(), number: None });
        } else if let Some(path) = line.strip_prefix("--- ").or_else(|| line.strip_prefix("+++ ")).and_then(patch_path) {
            file.path = path;
        } else if let Some(path) = line.strip_prefix("rename from ") {
            old_path = unquote(path);
        } else if let Some(path) = line.strip_prefix("rename to ") {
            note(&format!("Renamed from {old_path}"));
            file.path = unquote(path);
        } else if line.starts_with("new file mode ") {
            note("New file");
        } else if line.starts_with("deleted file mode ") {
            note("Deleted");
        } else if line.starts_with("new mode ") {
            note("Mode changed");
        } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
            note("Binary file");
        } else if line.starts_with('\\') {
            file.lines.push(hunk.line(line));
        }
    }
    for file in &mut files {
        file.additions = file.lines.iter().filter(|line| line.kind == LineKind::Added).count();
        file.deletions = file.lines.iter().filter(|line| line.kind == LineKind::Removed).count();
    }
    files
}

fn header_path(header: &str) -> String {
    if header.ends_with('"')
        && let Some(start) = header.rfind(" \"")
    {
        return unquote(&header[start + 1..]).trim_start_matches("b/").to_string();
    }
    let middle = header.len() / 2;
    let path = match header.as_bytes().get(middle) {
        Some(b' ') => &header[middle + 1..],
        _ => header.rsplit_once(" b/").map_or(header, |(_, path)| path),
    };
    path.strip_prefix("b/").unwrap_or(path).to_string()
}

fn patch_path(value: &str) -> Option<String> {
    let path = unquote(value.trim_end_matches('\t'));
    if path == "/dev/null" { None } else { path.get(2..).map(str::to_string) }
}

fn unquote(value: &str) -> String {
    let Some(inner) = value.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')) else {
        return value.to_string();
    };
    let mut bytes = Vec::with_capacity(inner.len());
    let mut rest = inner.as_bytes();
    while let [first, tail @ ..] = rest {
        rest = tail;
        if *first != b'\\' {
            bytes.push(*first);
            continue;
        }
        let octal = tail.get(..3).and_then(|digits| std::str::from_utf8(digits).ok()).and_then(|digits| u8::from_str_radix(digits, 8).ok());
        if let Some(byte) = octal {
            bytes.push(byte);
            rest = &tail[3..];
        } else if let [escaped, after @ ..] = tail {
            bytes.push(match escaped {
                b'n' => b'\n',
                b't' => b'\t',
                other => *other,
            });
            rest = after;
        }
    }
    crate::text::clean(&String::from_utf8_lossy(&bytes)).into_owned()
}

pub struct Look<'a> {
    pub theme: &'a Theme,
    pub syntect: Option<&'a Syntect>,
    pub width: usize,
    pub prefix: Span<'static>,
    pub numbers: bool,
    pub wrapped: bool,
}

pub fn draw_lines(path: &str, lines: &[DiffLine], look: &Look) -> Vec<VLine> {
    let theme = look.theme;
    let mut old = look.syntect.and_then(|syntect| syntect.highlight_lines_by_file_path(Path::new(path)));
    let mut new = look.syntect.and_then(|syntect| syntect.highlight_lines_by_file_path(Path::new(path)));
    let digits = if look.numbers { lines.iter().filter_map(|line| line.number).max().unwrap_or(0).to_string().len().max(3) + 1 } else { 0 };
    let indent = crate::wrap::width(std::slice::from_ref(&look.prefix));
    let gutter = indent + digits + 3;
    let room = look.width.saturating_sub(gutter + 1).max(4);
    let mut out = Vec::with_capacity(lines.len());
    for (index, line) in lines.iter().enumerate() {
        let (sign, mark, tint, plain) = match line.kind {
            LineKind::Added => ("+", theme.ok.text, theme.ok.tint, theme.fg),
            LineKind::Removed => ("−", theme.danger.text, theme.danger.tint, theme.soft),
            _ => (" ", theme.faint, theme.raised, theme.dim),
        };
        let fill = Some((indent as u16, tint));
        match line.kind {
            LineKind::Hunk => {
                if look.numbers || index > 0 {
                    let text = if look.numbers { line.text.clone() } else { "⋯".into() };
                    let mut spans = vec![look.prefix.clone(), span(format!(" {text}"), fg(theme.faint))];
                    truncate(&mut spans, look.width);
                    out.push(VLine { fill, gutter: gutter as u16, ..VLine::new(spans) });
                }
                continue;
            }
            LineKind::Note => {
                out.push(VLine { fill, gutter: gutter as u16, ..VLine::new(vec![look.prefix.clone(), span(format!("   {}", line.text), fg(theme.faint))]) });
                continue;
            }
            _ => {}
        }
        let highlighted = highlight(&mut old, &mut new, line, look.syntect);
        let mut code: Spans = highlighted.unwrap_or_else(|| vec![span(line.text.clone(), fg(plain))]);
        if line.kind == LineKind::Context {
            for span in &mut code {
                span.style = Style::new().fg(theme.dim);
            }
        }
        let rows = if look.wrapped {
            wrap(code, room, &[])
        } else {
            expand_tabs(&mut code);
            truncate(&mut code, room);
            vec![code]
        };
        for (row, mut code) in rows.into_iter().enumerate() {
            let mut spans = vec![look.prefix.clone()];
            if digits > 0 {
                let number = line.number.filter(|_| row == 0).map(|number| number.to_string()).unwrap_or_default();
                spans.push(span(format!("{number:>digits$}"), fg(theme.faint)));
            }
            spans.push(span(format!(" {} ", if row == 0 { sign } else { " " }), fg(mark)));
            spans.append(&mut code);
            out.push(VLine { fill, gutter: gutter as u16, soft: row > 0, ..VLine::new(spans) });
        }
    }
    out
}

type Lines<'a> = Option<syntect::easy::HighlightLines<'a>>;

fn highlight(old: &mut Lines, new: &mut Lines, line: &DiffLine, syntect: Option<&Syntect>) -> Option<Spans> {
    let syntax = &syntect?.syntax_set;
    let text = format!("{}\n", line.text);
    let run = |lines: &mut Lines| -> Option<Spans> {
        let parts = lines.as_mut()?.highlight_line(&text, syntax).ok()?;
        Some(
            parts
                .into_iter()
                .map(|(style, part)| {
                    let color = style.foreground;
                    span(part.trim_end_matches('\n'), Style::new().fg(Color::Rgb(color.r, color.g, color.b)))
                })
                .filter(|span| !span.content.is_empty())
                .collect(),
        )
    };
    match line.kind {
        LineKind::Removed => run(old),
        LineKind::Added => run(new),
        _ => {
            run(old);
            run(new)
        }
    }
}

enum Block {
    Summary,
    File(usize),
    Lines(usize, Range<usize>),
}

pub struct Changes {
    pub files: Vec<DiffFile>,
    commits: Vec<String>,
    blocks: Vec<Block>,
    layouts: Vec<Option<(u16, Vec<VLine>)>>,
    closed: HashSet<usize>,
    theme: Theme,
    syntect: Option<Arc<Syntect>>,
}

impl Changes {
    pub fn new(diff: &Diff, theme: Theme, syntect: Option<Arc<Syntect>>) -> Self {
        let commits = diff.commits.iter().map(|commit| format!("{}  {}", commit.sha.get(..7).unwrap_or(&commit.sha), commit.subject)).collect();
        let mut changes = Self { files: parse_patch(&diff.patch), commits, blocks: Vec::new(), layouts: Vec::new(), closed: HashSet::new(), theme, syntect };
        changes.rebuild();
        changes
    }

    pub fn restyle(&mut self, theme: Theme, syntect: Option<Arc<Syntect>>) {
        self.theme = theme;
        self.syntect = syntect;
        self.layouts.iter_mut().for_each(|layout| *layout = None);
    }

    fn rebuild(&mut self) {
        self.blocks = vec![Block::Summary];
        for (index, file) in self.files.iter().enumerate() {
            self.blocks.push(Block::File(index));
            if !self.closed.contains(&index) {
                self.blocks.extend((0..file.lines.len()).step_by(CHUNK).map(|start| Block::Lines(index, start..(start + CHUNK).min(file.lines.len()))));
            }
        }
        self.layouts = self.blocks.iter().map(|_| None).collect();
    }

    pub fn toggle(&mut self, item: usize) {
        if let Some(Block::File(file)) = self.blocks.get(item) {
            let file = *file;
            if !self.closed.remove(&file) {
                self.closed.insert(file);
            }
            self.rebuild();
        }
    }

    pub fn file_at(&self, item: usize) -> Option<usize> {
        match self.blocks.get(item)? {
            Block::Summary => None,
            Block::File(file) | Block::Lines(file, _) => Some(*file),
        }
    }

    pub fn item_of(&self, file: usize) -> Option<usize> {
        self.blocks.iter().position(|block| matches!(block, Block::File(index) if *index == file))
    }

    pub fn is_file(&self, item: usize) -> bool {
        matches!(self.blocks.get(item), Some(Block::File(_)))
    }

    pub fn totals(&self) -> (usize, usize) {
        self.files.iter().fold((0, 0), |(add, remove), file| (add + file.additions, remove + file.deletions))
    }

    fn file_spans(&self, file: &DiffFile) -> Spans {
        let theme = &self.theme;
        let (name, folder) = crate::text::split_path(&file.path);
        let mut spans = vec![span(name.to_string(), fg(theme.fg).bold())];
        if !folder.is_empty() {
            spans.push(span(format!("  {folder}"), fg(theme.faint)));
        }
        spans.extend(counts(file.additions, file.deletions, theme));
        if !file.note.is_empty() {
            spans.push(span(format!("  {}", file.note), fg(theme.dim)));
        }
        spans
    }

    fn layout(&self, block: &Block, width: usize) -> Vec<VLine> {
        let theme = &self.theme;
        match block {
            Block::Summary => {
                let (added, removed) = self.totals();
                let mut head = vec![span("  ", Style::new()), span(plural(self.files.len(), "file changed", "files changed"), fg(theme.fg).bold())];
                head.extend(counts(added, removed, theme));
                let mut lines = vec![VLine::new(head)];
                for (index, file) in self.files.iter().enumerate() {
                    let mut spans = vec![span("  ", Style::new())];
                    spans.extend(self.file_spans(file));
                    truncate(&mut spans, width);
                    let hit = Hit::Jump(self.item_of(index).unwrap_or(0));
                    lines.push(VLine { gutter: 2, hit, ..VLine::new(spans) });
                }
                if !self.commits.is_empty() {
                    lines.push(VLine::default());
                    lines.push(VLine::new(vec![span(format!("  {}", plural(self.commits.len(), "commit", "commits")), fg(theme.dim))]));
                    for commit in &self.commits {
                        let mut spans = vec![span(format!("  {commit}"), fg(theme.soft))];
                        truncate(&mut spans, width);
                        lines.push(VLine { gutter: 2, ..VLine::new(spans) });
                    }
                }
                lines
            }
            Block::File(index) => {
                let arrow = if self.closed.contains(index) { "▸ " } else { "▾ " };
                let mut spans = vec![span(arrow, fg(theme.faint))];
                spans.extend(self.file_spans(&self.files[*index]));
                truncate(&mut spans, width);
                vec![VLine::default(), VLine { gutter: 2, hit: Hit::Toggle, fill: Some((0, theme.overlay)), ..VLine::new(spans) }]
            }
            Block::Lines(index, range) => {
                let file = &self.files[*index];
                let look =
                    Look { theme, syntect: self.syntect.as_deref().filter(|_| file.lines.len() <= MAX_HIGHLIGHTED), width, prefix: Span::raw(""), numbers: true, wrapped: true };
                draw_lines(&file.path, &file.lines[range.clone()], &look)
            }
        }
    }
}

pub fn counts(additions: usize, deletions: usize, theme: &Theme) -> Spans {
    let mut spans = Spans::new();
    if additions > 0 {
        spans.push(span(format!("  +{additions}"), fg(theme.ok.text)));
    }
    if deletions > 0 {
        spans.push(span(format!("{}−{deletions}", if additions > 0 { " " } else { "  " }), fg(theme.danger.text)));
    }
    spans
}

impl Source for Changes {
    fn count(&self) -> usize {
        self.blocks.len()
    }

    fn lines(&mut self, item: usize, width: u16) -> &[VLine] {
        if self.layouts[item].as_ref().is_none_or(|(laid_out, _)| *laid_out != width) {
            self.layouts[item] = Some((width, self.layout(&self.blocks[item], width as usize)));
        }
        self.layouts[item].as_ref().map_or(&[], |(_, lines)| lines)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATCH: &str = "diff --git a/src/a.ts b/src/a.ts\nindex 1..2 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,4 @@ fn\n one\n-two\n+2\n+--- not a header\n three\n@@ -10 +11 @@\n-x\n+y\n\\ No newline at end of file\ndiff --git a/old name.txt b/new name.txt\nsimilarity index 100%\nrename from old name.txt\nrename to new name.txt\ndiff --git \"a/caf\\303\\251.png\" \"b/caf\\303\\251.png\"\nnew file mode 100644\nBinary files /dev/null and b/x differ\ndiff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n";

    #[test]
    fn reads_files_counts_and_line_numbers() {
        let files = parse_patch(PATCH);
        let summary: Vec<_> = files.iter().map(|file| (&*file.path, &*file.note, file.additions, file.deletions)).collect();
        assert_eq!(
            summary,
            [("src/a.ts", "", 3, 2), ("new name.txt", "Renamed from old name.txt", 0, 0), ("café.png", "New file · Binary file", 0, 0), ("gone.ts", "Deleted", 0, 1),]
        );
        let numbers: Vec<_> = files[0].lines.iter().map(|line| line.number).collect();
        assert_eq!(numbers, [None, Some(1), Some(2), Some(2), Some(3), Some(4), None, Some(10), Some(11), None]);
        assert_eq!(files[0].lines[4].text, "--- not a header");
    }

    #[test]
    fn draws_every_changed_line_with_a_sign() {
        let mut changes = Changes::new(&Diff { patch: crate::text::Text::new(PATCH), commits: Vec::new() }, crate::theme::DARK, None);
        let text: Vec<String> = (0..changes.count()).flat_map(|item| changes.lines(item, 60).iter().map(VLine::text).collect::<Vec<_>>()).collect();
        assert!(text.iter().any(|line| line == "   2 − two"), "{text:#?}");
        assert!(text.iter().any(|line| line == "   2 + 2"));
        let before = changes.count();
        changes.toggle(1);
        assert_eq!(changes.count(), before - 1);
        changes.toggle(1);
        assert_eq!(changes.count(), before);
    }
}
