use crate::markdown::Stream;
use crate::theme::Theme;
use crate::wrap::Spans;
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::text::Span;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Hit {
    #[default]
    None,
    Toggle,
    Jump(usize),
}

#[derive(Clone, Debug, Default)]
pub struct VLine {
    pub spans: Spans,
    pub gutter: u16,
    pub fill: Option<(u16, Color)>,
    pub soft: bool,
    pub spin: bool,
    pub mark: bool,
    pub hit: Hit,
}

impl VLine {
    pub fn new(spans: Spans) -> Self {
        Self { spans, ..Self::default() }
    }

    pub fn text(&self) -> String {
        self.spans.iter().map(|span| &*span.content).collect()
    }
}

#[derive(Default)]
pub struct Layout {
    pub signature: u64,
    pub lines: Vec<VLine>,
    pub stream: Option<Box<Stream>>,
}

pub trait Source {
    fn count(&self) -> usize;
    fn lines(&mut self, item: usize, width: u16) -> &[VLine];
    fn follows(&self) -> bool {
        false
    }
}

impl Source for Vec<VLine> {
    fn count(&self) -> usize {
        1
    }

    fn lines(&mut self, _item: usize, _width: u16) -> &[VLine] {
        self
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Pos {
    pub item: usize,
    pub line: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Point {
    pub pos: Pos,
    pub column: u16,
}

#[derive(Default)]
pub struct Pane {
    pub top: Option<Pos>,
    pub area: Rect,
    pub rows: Vec<Pos>,
    pub selection: Option<(Point, Point)>,
}

impl Pane {
    pub fn at_start() -> Self {
        Self { top: Some(Pos::default()), ..Self::default() }
    }

    fn tail(&self, source: &mut dyn Source) -> Pos {
        let mut left = self.area.height as usize;
        for item in (0..source.count()).rev() {
            let count = source.lines(item, self.area.width).len();
            if count >= left {
                return Pos { item, line: count - left };
            }
            left -= count;
        }
        Pos::default()
    }

    pub fn scroll(&mut self, source: &mut dyn Source, delta: isize) {
        if source.count() == 0 || self.area.height == 0 {
            return;
        }
        let tail = self.tail(source);
        let mut top = self.top.unwrap_or(tail).min(tail);
        let mut left = delta.unsigned_abs();
        while left > 0 {
            if delta < 0 {
                if top.line >= left {
                    top.line -= left;
                    break;
                }
                left -= top.line;
                if top.item == 0 {
                    top.line = 0;
                    break;
                }
                top.item -= 1;
                top.line = source.lines(top.item, self.area.width).len();
            } else {
                let rest = source.lines(top.item, self.area.width).len().saturating_sub(top.line);
                if rest > left {
                    top.line += left;
                    break;
                }
                left -= rest;
                if top.item + 1 >= source.count() || top >= tail {
                    top = tail;
                    break;
                }
                top = Pos { item: top.item + 1, line: 0 };
            }
        }
        self.top = (top < tail || !source.follows()).then_some(top.min(tail));
    }

    pub fn reveal(&mut self, source: &mut dyn Source, item: usize) {
        if item >= source.count() {
            return;
        }
        let visible = self.rows.iter().filter(|pos| pos.item == item).count();
        let count = source.lines(item, self.area.width).len();
        if visible > 0 && visible >= count.min(self.area.height as usize) {
            return;
        }
        let above = self.rows.first().is_none_or(|first| item <= first.item);
        self.top = Some(Pos { item, line: 0 });
        if above {
            self.scroll(source, -1);
        } else {
            let mut left = (self.area.height as usize).saturating_sub(count + 1);
            let mut top = Pos { item, line: 0 };
            while left > 0 && top.item > 0 {
                let above = source.lines(top.item - 1, self.area.width).len();
                top = Pos { item: top.item - 1, line: above.saturating_sub(left) };
                left = left.saturating_sub(above);
            }
            self.top = Some(top.min(self.tail(source)));
        }
    }

    pub fn jump(&mut self, source: &mut dyn Source, item: usize) {
        self.top = Some(Pos { item, line: 0 });
        self.scroll(source, -1);
    }

    pub fn hit(&self, column: u16, row: u16) -> Option<Point> {
        if !self.area.contains((column, row).into()) {
            return None;
        }
        self.point(column, row)
    }

    pub fn point(&self, column: u16, row: u16) -> Option<Point> {
        let index = (row.max(self.area.y) - self.area.y) as usize;
        let last = self.rows.len().checked_sub(1)?;
        Some(Point { pos: self.rows[index.min(last)], column: column.saturating_sub(self.area.x) })
    }

    pub fn selected(&self) -> Option<(Point, Point)> {
        self.selection.filter(|(anchor, head)| anchor != head).map(|(anchor, head)| (anchor.min(head), anchor.max(head)))
    }

    pub fn selected_text(&self, source: &mut dyn Source) -> Option<String> {
        let (start, end) = self.selected()?;
        let mut text = String::new();
        for item in start.pos.item..=end.pos.item.min(source.count().saturating_sub(1)) {
            for (line, vline) in source.lines(item, self.area.width).iter().enumerate() {
                let pos = Pos { item, line };
                if pos < start.pos || pos > end.pos {
                    continue;
                }
                let from = if pos == start.pos { start.column } else { 0 }.max(vline.gutter);
                let to = if pos == end.pos { end.column } else { u16::MAX };
                if !text.is_empty() && !vline.soft {
                    text.truncate(text.trim_end_matches(' ').len());
                    text.push('\n');
                }
                text.push_str(&slice(&vline.text(), from, to));
            }
        }
        text.truncate(text.trim_end().len());
        Some(text).filter(|text| !text.trim().is_empty())
    }

    pub fn draw(&mut self, source: &mut dyn Source, buffer: &mut Buffer, area: Rect, theme: &Theme, cursor: Option<usize>, spinner: &'static str) {
        self.area = area;
        self.rows.clear();
        if source.count() == 0 || area.height == 0 || area.width == 0 {
            return;
        }
        let tail = self.tail(source);
        let mut top = self.top.unwrap_or(tail);
        if top >= tail {
            top = tail;
        }
        let selection = self.selected();
        let mut y = area.y;
        let mut skip = top.line;
        for item in top.item..source.count() {
            let lines = source.lines(item, area.width);
            for (line, vline) in lines.iter().enumerate().skip(skip.min(lines.len().saturating_sub(1))) {
                if y >= area.bottom() {
                    return;
                }
                let pos = Pos { item, line };
                self.rows.push(pos);
                let current = cursor == Some(item);
                let focused = current && vline.hit == Hit::Toggle && vline.gutter < 3;
                draw_line(vline, buffer, Rect { y, height: 1, ..area }, theme, focused, spinner);
                if current && vline.mark {
                    buffer.set_string(area.x, y, "▎", Style::new().fg(theme.accent));
                }
                if let Some((start, end)) = selection
                    && (start.pos..=end.pos).contains(&pos)
                {
                    let from = if pos == start.pos { start.column } else { 0 }.max(vline.gutter);
                    let to = if pos == end.pos { end.column } else { crate::wrap::width(&vline.spans) as u16 };
                    for x in from..to.min(area.width) {
                        buffer[(area.x + x, y)].set_style(Style::new().bg(theme.selected).fg(theme.fg));
                    }
                }
                y += 1;
            }
            skip = 0;
        }
    }
}

fn draw_line(vline: &VLine, buffer: &mut Buffer, area: Rect, theme: &Theme, focused: bool, spinner: &'static str) {
    if let Some((from, color)) = vline.fill {
        let area = Rect { x: area.x + from.min(area.width), width: area.width.saturating_sub(from), ..area };
        buffer.set_style(area, Style::new().bg(color));
    }
    if focused {
        buffer.set_style(area, Style::new().bg(theme.selected));
    }
    let mut x = area.x;
    for (index, span) in vline.spans.iter().enumerate() {
        let content = if vline.spin && index == 1 { spinner } else { &*span.content };
        (x, _) = buffer.set_stringn(x, area.y, content, area.right().saturating_sub(x) as usize, span.style);
        if x >= area.right() {
            break;
        }
    }
}

fn slice(text: &str, from: u16, to: u16) -> String {
    let mut column = 0;
    let mut out = String::new();
    for grapheme in text.graphemes(true) {
        if column >= to {
            break;
        }
        if column >= from {
            out.push_str(grapheme);
        }
        column += grapheme.width() as u16;
    }
    out
}

pub fn span(text: impl Into<String>, style: Style) -> Span<'static> {
    Span::styled(text.into(), style)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake {
        sizes: Vec<usize>,
        asked: Vec<usize>,
        lines: Vec<VLine>,
    }

    impl Fake {
        fn new(sizes: &[usize]) -> Self {
            Self { sizes: sizes.into(), asked: Vec::new(), lines: Vec::new() }
        }
    }

    impl Source for Fake {
        fn count(&self) -> usize {
            self.sizes.len()
        }

        fn lines(&mut self, item: usize, _width: u16) -> &[VLine] {
            self.asked.push(item);
            self.lines = (0..self.sizes[item]).map(|line| VLine::new(vec![Span::raw(format!("{item}.{line}"))])).collect();
            &self.lines
        }

        fn follows(&self) -> bool {
            true
        }
    }

    fn shown(pane: &mut Pane, source: &mut Fake) -> Vec<String> {
        let area = Rect::new(0, 0, 8, 5);
        let mut buffer = Buffer::empty(area);
        pane.draw(source, &mut buffer, area, &crate::theme::DARK, None, "");
        (0..5).map(|y| (0..8).map(|x| buffer[(x, y)].symbol()).collect::<String>().trim().to_string()).collect()
    }

    #[test]
    fn follows_the_tail_until_scrolled() {
        let mut source = Fake::new(&[3, 3, 3]);
        let mut pane = Pane::default();
        assert_eq!(shown(&mut pane, &mut source), ["1.1", "1.2", "2.0", "2.1", "2.2"]);
        source.sizes[2] = 5;
        assert_eq!(shown(&mut pane, &mut source)[4], "2.4");
        pane.scroll(&mut source, -2);
        let before = shown(&mut pane, &mut source);
        source.sizes[2] = 9;
        source.sizes.push(4);
        assert_eq!(shown(&mut pane, &mut source), before);
        pane.scroll(&mut source, 100);
        assert_eq!(pane.top, None);
        assert_eq!(shown(&mut pane, &mut source)[4], "3.3");
    }

    #[test]
    fn scrolling_up_and_down_returns_to_the_same_place() {
        let mut source = Fake::new(&[3, 1, 7, 2, 4]);
        let mut pane = Pane::default();
        shown(&mut pane, &mut source);
        pane.scroll(&mut source, -6);
        let place = pane.top;
        pane.scroll(&mut source, -4);
        pane.scroll(&mut source, 4);
        assert_eq!(pane.top, place);
        pane.scroll(&mut source, -100);
        assert_eq!(shown(&mut pane, &mut source)[0], "0.0");
    }

    #[test]
    fn lays_out_only_what_is_near_the_screen() {
        let mut source = Fake::new(&[2; 1000]);
        let mut pane = Pane { top: Some(Pos { item: 500, line: 1 }), ..Pane::default() };
        shown(&mut pane, &mut source);
        assert!(source.asked.iter().all(|item| (500..504).contains(item) || *item > 995), "{:?}", source.asked);
    }

    #[test]
    fn copies_without_gutters_and_joins_wrapped_lines() {
        let line = |text: &str, soft| VLine { gutter: 2, soft, ..VLine::new(vec![Span::raw(text.to_string())]) };
        let mut source = vec![line("│ npm run ", false), line("│ test", true), line("│ 漢字 ok", false)];
        let area = Rect::new(0, 0, 20, 5);
        let mut pane = Pane { area, ..Pane::at_start() };
        let point = |line, column| Point { pos: Pos { item: 0, line }, column };
        pane.selection = Some((point(2, 6), point(0, 0)));
        assert_eq!(pane.selected_text(&mut source).unwrap(), "npm run test\n漢字");
        pane.selection = Some((point(1, 3), point(1, 3)));
        assert_eq!(pane.selected_text(&mut source), None);
    }
}
