use crate::theme::Theme;
use crate::view::VLine;
use crate::wrap::{Spans, width, wrap};
use ratatui::text::{Line, Span};
use unicode_width::UnicodeWidthStr;
use xai_grok_markdown::{StreamingMarkdownRenderer, Syntect};

pub const INDENT: usize = 2;

pub struct Stream {
    renderer: StreamingMarkdownRenderer,
    width: usize,
    settled_source: usize,
    settled: usize,
    pub key: (usize, usize, u32),
}

impl Stream {
    pub fn new(theme: &Theme, width: usize) -> Self {
        let mut renderer = StreamingMarkdownRenderer::new(theme.markdown(), true);
        let width = width.saturating_sub(INDENT).max(8);
        renderer.set_max_table_width(Some(width));
        Self { renderer, width, settled_source: 0, settled: 0, key: (0, 0, 0) }
    }

    pub fn update(&mut self, text: &str, syntect: Option<&Syntect>, theme: &Theme, out: &mut Vec<VLine>, base: usize) {
        match text.strip_prefix(self.renderer.source()) {
            Some(rest) => self.renderer.push(rest),
            None => {
                self.renderer.clear();
                self.renderer.push(text);
                self.settled = 0;
                self.settled_source = 0;
            }
        }
        self.renderer.render(syntect);
        let settled_source = self.renderer.frozen_lines_count();
        if settled_source < self.settled_source {
            self.settled = 0;
            self.settled_source = 0;
        }
        out.truncate(base + self.settled);
        let lines = self.renderer.view().lines;
        for (index, line) in lines.iter().enumerate().skip(self.settled_source) {
            if index == settled_source {
                self.settled = out.len() - base;
                self.settled_source = settled_source;
            }
            push_line(line, self.width, theme, out);
        }
        if settled_source == lines.len() {
            self.settled = out.len() - base;
            self.settled_source = settled_source;
        }
        while out.len() > base + self.settled && out.last().is_some_and(|line| line.fill.is_none() && line.text().trim().is_empty()) {
            out.pop();
        }
    }
}

fn hang(spans: &Spans) -> Spans {
    let mut prefix = Spans::new();
    for span in spans {
        let content = &*span.content;
        let trimmed = content.trim();
        let number = trimmed.strip_suffix(['.', ')']).is_some_and(|digits| digits.parse::<u32>().is_ok());
        if trimmed == "│" {
            prefix.push(span.clone());
        } else if trimmed.is_empty() || matches!(trimmed, "•" | "[x]" | "[ ]") || number {
            prefix.push(Span::raw(" ".repeat(content.width())));
        } else {
            break;
        }
    }
    prefix
}

fn push_line(line: &Line<'static>, limit: usize, theme: &Theme, out: &mut Vec<VLine>) {
    let mut spans: Spans = line.spans.iter().map(|span| Span::styled(span.content.clone(), line.style.patch(span.style))).collect();
    if line.style.bg.is_some() {
        let mut soft = false;
        for mut row in wrap(spans, limit.saturating_sub(4), &[]) {
            row.insert(0, Span::raw("    "));
            out.push(VLine { fill: Some((INDENT as u16, theme.raised)), gutter: 4, soft, mark: true, ..VLine::new(row) });
            soft = true;
        }
        return;
    }
    if let [only] = spans.as_mut_slice()
        && &*only.content == "───"
    {
        only.content = "─".repeat(limit).into();
    }
    let hang = hang(&spans);
    let gutter = width(&hang) as u16;
    let mut soft = false;
    for mut row in wrap(spans, limit, &hang) {
        row.insert(0, Span::raw("  "));
        out.push(VLine { gutter: INDENT as u16 + if soft { gutter } else { 0 }, soft, mark: true, ..VLine::new(row) });
        soft = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::DARK;

    const DOCUMENT: &str = "# Title\n\nA paragraph with **bold**, `code` and [a link](https://example.com) that is long enough to wrap twice at this width.\n\n- one item that also wraps because it is long\n  - nested\n1. first\n\n> a quote that wraps because it is long enough\n\n```rust\nfn main() {\n\n\tprintln!(\"a long line of code that wraps around the edge\");\n}\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nLast words.";

    fn render(chunks: &[&str]) -> Vec<String> {
        let syntect = DARK.syntect();
        let mut stream = Stream::new(&DARK, 42);
        let mut out = vec![VLine::default()];
        let mut text = String::new();
        for chunk in chunks {
            text.push_str(chunk);
            stream.update(&text, Some(&syntect), &DARK, &mut out, 1);
        }
        out.iter().map(VLine::text).collect()
    }

    #[test]
    fn streaming_ends_with_the_same_lines_as_rendering_once() {
        let whole = render(&[DOCUMENT]);
        for size in [1, 7, 40] {
            let characters: Vec<char> = DOCUMENT.chars().collect();
            let chunks: Vec<String> = characters.chunks(size).map(|chunk| chunk.iter().collect()).collect();
            assert_eq!(render(&chunks.iter().map(String::as_str).collect::<Vec<_>>()), whole, "{size}");
        }
        assert!(whole.iter().all(|line| line.trim_end().width() <= 42), "{whole:#?}");
        assert!(whole.contains(&"  │ enough".to_string()), "{whole:#?}");
    }

    #[test]
    fn a_rewritten_message_replaces_the_old_text() {
        let mut stream = Stream::new(&DARK, 42);
        let mut out = Vec::new();
        stream.update("First\n\nSecond\n\nThird", None, &DARK, &mut out, 0);
        stream.update("Other", None, &DARK, &mut out, 0);
        assert_eq!(out.iter().map(VLine::text).collect::<Vec<_>>(), ["  Other"]);
    }
}
