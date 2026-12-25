use crate::app::Action;

pub struct Choice {
    pub label: String,
    pub hint: String,
    pub action: Action,
}

impl Choice {
    pub fn new(label: &str, hint: &str, action: Action) -> Self {
        Self { label: label.into(), hint: hint.into(), action }
    }
}

pub struct Picker {
    pub title: &'static str,
    pub query: String,
    pub choices: Vec<Choice>,
    pub matches: Vec<usize>,
    pub cursor: usize,
}

impl Picker {
    pub fn new(title: &'static str, choices: Vec<Choice>) -> Self {
        let matches = (0..choices.len()).collect();
        Self { title, query: String::new(), choices, matches, cursor: 0 }
    }

    pub fn search(&mut self) {
        let query = self.query.to_lowercase();
        let words: Vec<&str> = query.split_whitespace().collect();
        self.matches = (0..self.choices.len())
            .filter(|index| {
                let label = self.choices[*index].label.to_lowercase();
                words.iter().all(|word| label.contains(word))
            })
            .collect();
        self.matches.sort_by_key(|index| !self.choices[*index].label.to_lowercase().starts_with(&query));
        self.cursor = 0;
    }

    pub fn step(&mut self, delta: isize) {
        self.cursor = self.cursor.saturating_add_signed(delta).min(self.matches.len().saturating_sub(1));
    }

    pub fn chosen(&self) -> Option<Action> {
        self.matches.get(self.cursor).map(|index| self.choices[*index].action.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_every_word_and_prefers_prefixes() {
        let mut picker = Picker::new("Commands", ["Show changes", "New task", "Archive this task", "Task list"].map(|label| Choice::new(label, "", Action::Help)).into());
        picker.query = "task".into();
        picker.search();
        assert_eq!(picker.matches, [3, 1, 2]);
        picker.query = "this arch".into();
        picker.search();
        assert_eq!(picker.matches, [2]);
        picker.step(5);
        assert_eq!(picker.cursor, 0);
    }
}
