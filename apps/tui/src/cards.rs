use crate::view::{Hit, Pane, Source, VLine};
use crate::wrap::{Spans, wrap};

pub struct Cards<A> {
    items: Vec<Vec<VLine>>,
    actions: Vec<Option<A>>,
    pub cursor: Option<A>,
    pub pane: Pane,
    place: usize,
    seen: Option<A>,
    pub width: usize,
}

impl Source for Vec<Vec<VLine>> {
    fn count(&self) -> usize {
        self.len()
    }

    fn lines(&mut self, item: usize, _width: u16) -> &[VLine] {
        &self[item]
    }
}

impl<A: Clone + PartialEq> Default for Cards<A> {
    fn default() -> Self {
        Self { items: Vec::new(), actions: Vec::new(), cursor: None, pane: Pane::at_start(), place: 0, seen: None, width: 80 }
    }
}

impl<A: Clone + PartialEq> Cards<A> {
    pub fn clear(&mut self) {
        self.items.clear();
        self.actions.clear();
    }

    pub fn say(&mut self, spans: Spans) {
        self.add(None, spans, Vec::new());
    }

    pub fn gap(&mut self) {
        self.say(Spans::new());
    }

    pub fn add(&mut self, action: Option<A>, first: Spans, rest: Vec<Spans>) {
        let rest = rest.into_iter().map(|spans| [vec!["  ".into()], spans].concat()).collect();
        self.flow(action, first, rest);
    }

    pub fn flow(&mut self, action: Option<A>, first: Spans, rest: Vec<Spans>) {
        let indent = |spans: Spans| [vec!["  ".into()], spans].concat();
        let mut lines: Vec<VLine> = Vec::new();
        for (index, spans) in std::iter::once(first).chain(rest).enumerate() {
            let hang = if index == 0 { &["  ".into()][..] } else { &["    ".into()] };
            for spans in wrap(indent(spans), self.width, hang) {
                let hit = if action.is_some() { Hit::Toggle } else { Hit::None };
                lines.push(VLine { gutter: 2, mark: action.is_some(), hit, ..VLine::new(spans) });
            }
        }
        self.items.push(lines);
        self.actions.push(action);
    }

    fn position(&self) -> Option<usize> {
        self.cursor.as_ref()?;
        self.actions.iter().position(|action| *action == self.cursor)
    }

    pub fn settle(&mut self) {
        if self.position().is_none() {
            let choices = self.actions.iter().enumerate().filter(|(_, action)| action.is_some());
            self.cursor = choices.min_by_key(|(index, _)| index.abs_diff(self.place)).and_then(|(_, action)| action.clone());
        }
        self.place = self.position().unwrap_or(0);
    }

    pub fn step(&mut self, delta: isize) {
        let choices: Vec<usize> = (0..self.actions.len()).filter(|index| self.actions[*index].is_some()).collect();
        let current = self.position().and_then(|place| choices.iter().position(|index| *index == place)).unwrap_or(0);
        let next = current.saturating_add_signed(delta).min(choices.len().saturating_sub(1));
        if next == current && delta != 0 {
            self.pane.scroll(&mut self.items, delta);
        }
        if let Some(index) = choices.get(next) {
            self.cursor = self.actions[*index].clone();
            self.place = *index;
        }
    }

    pub fn choose(&mut self, item: usize) -> bool {
        let Some(action) = self.actions.get(item).cloned().flatten() else { return false };
        self.cursor = Some(action);
        self.seen = self.cursor.clone();
        true
    }

    pub fn scroll(&mut self, delta: isize) {
        self.pane.scroll(&mut self.items, delta);
    }

    pub fn draw(&mut self, buffer: &mut ratatui::buffer::Buffer, area: ratatui::layout::Rect, theme: &crate::theme::Theme, focused: bool, spinner: &'static str) {
        self.settle();
        let place = self.position();
        if self.seen != self.cursor {
            self.seen = self.cursor.clone();
            if let Some(place) = place {
                self.pane.draw(&mut self.items, buffer, area, theme, None, spinner);
                self.pane.reveal(&mut self.items, place);
                ratatui::widgets::Widget::render(ratatui::widgets::Clear, area, buffer);
                buffer.set_style(area, ratatui::style::Style::new().bg(theme.canvas).fg(theme.fg));
            }
        }
        self.pane.draw(&mut self.items, buffer, area, theme, place.filter(|_| focused), spinner);
    }

    pub fn source(&mut self) -> (&mut Pane, &mut dyn Source) {
        (&mut self.pane, &mut self.items)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrolls_to_the_last_row_of_a_short_window() {
        let mut cards: Cards<usize> = Cards::default();
        for row in 0..20 {
            cards.add(Some(row), vec![format!("row {row}").into()], Vec::new());
        }
        let area = ratatui::layout::Rect::new(0, 0, 40, 6);
        let shown = |cards: &mut Cards<usize>| {
            let mut buffer = ratatui::buffer::Buffer::empty(area);
            cards.draw(&mut buffer, area, &crate::theme::DARK, true, "");
            cards.pane.rows.iter().map(|pos| pos.item).collect::<Vec<_>>()
        };
        assert_eq!(shown(&mut cards), [0, 1, 2, 3, 4, 5]);
        for (step, row) in [(5, 5), (3, 8), (99, 19), (-1, 18), (-10, 8), (-99, 0)] {
            cards.step(step);
            assert!(shown(&mut cards).contains(&row), "{row}");
        }
    }

    #[test]
    fn keeps_its_place_when_a_row_goes_away() {
        let mut cards: Cards<char> = Cards::default();
        let fill = |cards: &mut Cards<char>, names: &str| {
            cards.clear();
            cards.say(vec!["title".into()]);
            for name in names.chars() {
                cards.add(Some(name), vec![name.to_string().into()], Vec::new());
            }
            cards.settle();
        };
        fill(&mut cards, "abc");
        assert_eq!(cards.cursor, Some('a'));
        cards.step(1);
        fill(&mut cards, "xabc");
        assert_eq!(cards.cursor, Some('b'));
        fill(&mut cards, "xac");
        assert_eq!(cards.cursor, Some('c'));
        cards.step(9);
        assert_eq!(cards.cursor, Some('c'));
        assert!(!cards.choose(0));
    }
}
