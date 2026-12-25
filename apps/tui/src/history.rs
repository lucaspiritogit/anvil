use crate::protocol::{EventsPage, TaskEvent};
use crate::steps::{self, Kind};
use crate::view::Layout;
use std::collections::{HashMap, HashSet};

pub const LIMIT: usize = 10_000;
pub const PAGE: usize = 1_000;

pub struct Entry {
    pub event: TaskEvent,
    pub kind: Kind,
    pub version: u32,
    pub layout: Option<Layout>,
}

impl Entry {
    pub fn new(event: TaskEvent) -> Self {
        Self { kind: steps::kind(&event), event, version: 0, layout: None }
    }

    fn order(&self) -> i64 {
        self.event.sequence.unwrap_or(0)
    }

    fn replace(&mut self, event: TaskEvent) {
        self.kind = steps::kind(&event);
        self.event = event;
        self.version = self.version.wrapping_add(1);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Latest,
    Older,
    Newer,
}

#[derive(Debug)]
pub struct Request {
    pub direction: Direction,
    pub cursor: Option<i64>,
    live: HashMap<String, TaskEvent>,
    newest_live: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    None,
    Text,
    Structure,
}

pub struct History {
    pub events: Vec<Entry>,
    pub has_older: bool,
    pub has_newer: bool,
    pub following: bool,
    pub loaded: bool,
    pub request: Option<Request>,
    limit: usize,
}

impl Default for History {
    fn default() -> Self {
        Self { events: Vec::new(), has_older: false, has_newer: false, following: true, loaded: false, request: None, limit: LIMIT }
    }
}

impl History {
    pub fn begin(&mut self, direction: Direction) -> Option<i64> {
        let cursor = match direction {
            Direction::Latest => None,
            Direction::Older => self.events.first().and_then(|entry| entry.event.sequence),
            Direction::Newer => self.events.last().and_then(|entry| entry.event.sequence),
        };
        self.request = Some(Request { direction, cursor, live: HashMap::new(), newest_live: 0 });
        cursor
    }

    pub fn apply_event(&mut self, mut event: TaskEvent) -> Change {
        let index = self.events.iter().rposition(|entry| entry.event.id == event.id);
        let Some(sequence) = event.sequence.or_else(|| index.and_then(|index| self.events[index].event.sequence)) else {
            return Change::None;
        };
        event.sequence = Some(sequence);
        if let Some(request) = &mut self.request {
            request.newest_live = request.newest_live.max(sequence);
            let wanted = match (request.direction, request.cursor) {
                (Direction::Older, Some(cursor)) => sequence < cursor,
                (Direction::Newer, Some(cursor)) => sequence > cursor,
                _ => true,
            };
            if wanted {
                request.live.insert(event.id.clone(), event.clone());
            }
        }
        if let Some(index) = index {
            let entry = &mut self.events[index];
            let same = entry.event.category == event.category;
            let kind = entry.kind;
            entry.replace(event);
            return if same && kind == entry.kind { Change::Text } else { Change::Structure };
        }
        let beyond = sequence > self.events.last().map_or(0, Entry::order);
        if !(self.following && beyond) {
            self.has_newer |= beyond;
            return Change::None;
        }
        self.events.push(Entry::new(event));
        if self.events.len() > self.limit {
            self.events.drain(..self.events.len() - self.limit);
            self.has_older = true;
        }
        Change::Structure
    }

    pub fn apply_page(&mut self, page: EventsPage) {
        let Some(request) = self.request.take() else { return };
        let ids: HashSet<String> = page.events.iter().map(|event| event.id.clone()).collect();
        let tail = page.newest_cursor.map(|cursor| cursor.sequence).or(request.cursor).unwrap_or(0);
        let reaches_tail = match request.direction {
            Direction::Latest => true,
            Direction::Newer => !page.has_newer,
            Direction::Older => false,
        };
        let mut merged: HashMap<String, Entry> = std::mem::take(&mut self.events).into_iter().map(|entry| (entry.event.id.clone(), entry)).collect();
        let first = page.events.first().and_then(|event| event.sequence).unwrap_or(0);
        let joined = merged.values().any(|entry| entry.order() >= first);
        if request.direction == Direction::Latest {
            merged.retain(|id, entry| ids.contains(id) || request.live.contains_key(id) || joined && entry.order() < first);
        }
        let live = request.live.into_values().filter(|event| ids.contains(&event.id) || merged.contains_key(&event.id) || reaches_tail && event.sequence.unwrap_or(0) > tail);
        for event in page.events.into_iter().chain(live.collect::<Vec<_>>()) {
            match merged.get_mut(&event.id) {
                Some(entry) if entry.event.text == event.text && entry.event.category == event.category => {}
                Some(entry) => entry.replace(event),
                None => {
                    merged.insert(event.id.clone(), Entry::new(event));
                }
            }
        }
        let mut events: Vec<Entry> = merged.into_values().collect();
        events.sort_by_key(Entry::order);
        let trimmed = events.len() > self.limit;
        if trimmed {
            if request.direction == Direction::Older {
                events.truncate(self.limit);
            } else {
                events.drain(..events.len() - self.limit);
            }
        }
        match request.direction {
            Direction::Older => {
                self.has_older = page.has_older;
                self.has_newer |= trimmed;
            }
            direction => {
                self.has_older = trimmed || if direction == Direction::Latest && !joined { page.has_older } else { self.has_older };
                self.has_newer = page.has_newer || request.newest_live > events.last().map_or(0, Entry::order);
            }
        }
        self.following = !self.has_newer;
        self.events = events;
        self.loaded = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::Cursor;
    use crate::steps::tests::event;

    fn at(id: &str, sequence: i64, text: &str) -> TaskEvent {
        TaskEvent { sequence: Some(sequence), ..event(id, "message", text) }
    }

    fn page(range: std::ops::RangeInclusive<i64>, has_older: bool, has_newer: bool) -> EventsPage {
        EventsPage {
            newest_cursor: Some(Cursor { sequence: *range.end() }),
            events: range.map(|sequence| at(&sequence.to_string(), sequence, "saved")).collect(),
            has_older,
            has_newer,
        }
    }

    fn sequences(history: &History) -> Vec<i64> {
        history.events.iter().map(Entry::order).collect()
    }

    #[test]
    fn keeps_live_events_that_arrive_during_a_request() {
        let mut history = History::default();
        history.begin(Direction::Latest);
        history.apply_event(at("3", 3, "newer text"));
        history.apply_event(at("4", 4, "live"));
        history.apply_page(page(1..=3, false, false));
        assert_eq!(sequences(&history), [1, 2, 3, 4]);
        assert_eq!(&*history.events[2].event.text, "newer text");
        assert!(history.following);
    }

    #[test]
    fn replaces_a_streaming_event_in_place() {
        let mut history = History::default();
        history.begin(Direction::Latest);
        history.apply_page(page(1..=3, false, false));
        assert_eq!(history.apply_event(at("2", 2, "more")), Change::Text);
        assert_eq!(history.apply_event(at("9", 9, "new")), Change::Structure);
        assert_eq!(sequences(&history), [1, 2, 3, 9]);
    }

    #[test]
    fn older_pages_trim_the_tail_and_newer_pages_restore_it() {
        let mut history = History { limit: 4, ..History::default() };
        history.begin(Direction::Latest);
        history.apply_page(page(5..=8, true, false));
        assert_eq!(history.begin(Direction::Older), Some(5));
        history.apply_page(page(3..=4, true, false));
        assert_eq!(sequences(&history), [3, 4, 5, 6]);
        assert!(history.has_newer && !history.following);
        assert_eq!(history.apply_event(at("9", 9, "live")), Change::None);
        assert_eq!(history.begin(Direction::Newer), Some(6));
        history.apply_page(page(7..=9, false, false));
        assert_eq!(sequences(&history), [6, 7, 8, 9]);
        assert!(history.following && history.has_older);
    }

    #[test]
    fn a_reconnect_keeps_the_loaded_history_when_nothing_is_missing() {
        let mut history = History::default();
        history.begin(Direction::Latest);
        history.apply_page(page(1..=6, false, false));
        history.begin(Direction::Latest);
        history.apply_page(page(5..=9, true, false));
        assert_eq!(sequences(&history), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        assert!(!history.has_older);
        history.begin(Direction::Latest);
        history.apply_page(page(20..=22, true, false));
        assert_eq!(sequences(&history), [20, 21, 22]);
        assert!(history.has_older);
    }

    #[test]
    fn an_older_page_keeps_following_the_tail() {
        let mut history = History::default();
        history.begin(Direction::Latest);
        history.apply_page(page(5..=8, true, false));
        history.begin(Direction::Older);
        assert_eq!(history.apply_event(at("9", 9, "live")), Change::Structure);
        history.apply_page(page(1..=4, false, false));
        assert_eq!(sequences(&history), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        assert!(history.following && !history.has_older);
    }
}
