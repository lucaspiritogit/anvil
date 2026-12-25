use serde::{Deserialize, Deserializer, Serialize};
use std::borrow::Cow;
use std::fmt;
use std::ops::Deref;

#[derive(Clone, Default, PartialEq, Eq, Hash, Serialize)]
pub struct Text(String);

impl Text {
    pub fn new(value: impl Into<String>) -> Self {
        let value = value.into();
        match clean(&value) {
            Cow::Borrowed(_) => Self(value),
            Cow::Owned(cleaned) => Self(cleaned),
        }
    }
}

impl Deref for Text {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Text {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(formatter)
    }
}

impl fmt::Display for Text {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(formatter)
    }
}

impl<'de> Deserialize<'de> for Text {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(Self::new)
    }
}

fn unsafe_char(value: char) -> bool {
    matches!(value,
        '\0'..='\u{8}' | '\u{b}'..='\u{1f}' | '\u{7f}'..='\u{9f}'
        | '\u{ad}' | '\u{61c}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
        | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}')
}

pub fn clean(text: &str) -> Cow<'_, str> {
    let Some(first) = text.find(unsafe_char) else {
        return Cow::Borrowed(text);
    };
    let mut out = String::with_capacity(text.len());
    out.push_str(&text[..first]);
    let mut chars = text[first..].chars().peekable();
    while let Some(char) = chars.next() {
        match char {
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    out.push('\n');
                }
            }
            '\u{2028}' | '\u{2029}' => out.push('\n'),
            '\u{1b}' => match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    skip_control_sequence(&mut chars);
                }
                Some(']' | 'P' | 'X' | '^' | '_') => {
                    chars.next();
                    skip_control_string(&mut chars);
                }
                Some(' '..='/') => {
                    while chars.next_if(|next| matches!(next, ' '..='/')).is_some() {}
                    chars.next_if(|next| matches!(next, '0'..='~'));
                }
                Some('0'..='~') => {
                    chars.next();
                }
                _ => {}
            },
            '\u{9b}' => skip_control_sequence(&mut chars),
            '\u{90}' | '\u{98}' | '\u{9d}'..='\u{9f}' => skip_control_string(&mut chars),
            char if unsafe_char(char) => {}
            char => out.push(char),
        }
    }
    Cow::Owned(out)
}

type Chars<'a> = std::iter::Peekable<std::str::Chars<'a>>;

fn skip_control_sequence(chars: &mut Chars) {
    while chars.next_if(|next| matches!(next, ' '..='?')).is_some() {}
    chars.next_if(|next| matches!(next, '@'..='~'));
}

fn skip_control_string(chars: &mut Chars) {
    while let Some(next) = chars.next_if(|next| *next != '\n') {
        if next == '\u{7}' || next == '\u{9c}' {
            return;
        }
        if next == '\u{1b}' {
            chars.next_if_eq(&'\\');
            return;
        }
    }
}

pub fn first_line(text: &str) -> &str {
    text.lines().next().unwrap_or("").trim()
}

pub fn count_lines(text: &str) -> usize {
    text.lines().count()
}

pub fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

pub fn duration(ms: i64) -> String {
    let seconds = (ms.max(0) + 500) / 1000;
    match (seconds / 3600, seconds / 60 % 60, seconds % 60) {
        (0, 0, seconds) => format!("{seconds}s"),
        (0, minutes, 0) => format!("{minutes}m"),
        (0, minutes, seconds) => format!("{minutes}m {seconds}s"),
        (hours, 0, _) => format!("{hours}h"),
        (hours, minutes, _) => format!("{hours}h {minutes}m"),
    }
}

pub fn age(ms: i64) -> String {
    let minutes = ms.max(0) / 60_000;
    match minutes {
        0 => "now".into(),
        1..60 => format!("{minutes}m"),
        60..1440 => format!("{}h", minutes / 60),
        _ => format!("{}d", minutes / 1440),
    }
}

pub fn tokens(count: f64) -> String {
    if count >= 999_950.0 {
        format!("{:.1}M", count / 1_000_000.0)
    } else if count >= 9_950.0 {
        format!("{:.0}K", count / 1000.0)
    } else if count >= 1000.0 {
        format!("{:.1}K", count / 1000.0)
    } else {
        format!("{count:.0}")
    }
}

pub fn relative<'a>(path: &'a str, cwd: &str) -> &'a str {
    path.strip_prefix(cwd.trim_end_matches(['/', '\\'])).and_then(|rest| rest.strip_prefix(['/', '\\'])).unwrap_or(path)
}

pub fn split_path(path: &str) -> (&str, &str) {
    match path.trim_end_matches(['/', '\\']).rsplit_once(['/', '\\']) {
        Some((folder, name)) => (name, folder),
        None => (path, ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_sequences_that_could_drive_the_terminal() {
        for (raw, expected) in [
            ("plain é 漢字 👩‍💻\n\tok", "plain é 漢字 👩‍💻\n\tok"),
            ("\u{1b}[31mred\u{1b}[0m", "red"),
            ("\u{1b}]0;title\u{7}after", "after"),
            ("\u{1b}]52;c;ZXZpbA==\u{1b}\\after", "after"),
            ("\u{1b}Pq#0\u{1b}\\x", "x"),
            ("\u{1b}(0line\u{1b}(B", "line"),
            ("\u{9b}2Jx\u{9d}0;t\u{9c}y", "xy"),
            ("a\u{8}\u{7f}\0b", "ab"),
            ("one\r\ntwo\rthree", "one\ntwo\nthree"),
            ("safe\u{202e}gnp.exe", "safegnp.exe"),
            ("\u{1b}]8;;unterminated\nnext line", "\nnext line"),
            ("\u{1b}", ""),
            ("\u{1b}\u{1b}[2Jx", "x"),
        ] {
            assert_eq!(clean(raw), expected, "{raw:?}");
        }
    }

    #[test]
    fn cleaning_leaves_nothing_to_clean() {
        let raw: String = (0..0x2100).filter_map(char::from_u32).collect();
        let cleaned = clean(&raw).into_owned();
        assert!(!cleaned.contains(unsafe_char));
        assert_eq!(clean(&cleaned), cleaned);
    }

    #[test]
    fn cleans_while_decoding() {
        let text: Text = serde_json::from_str(r#""\u001b[2Jhi\u0007""#).unwrap();
        assert_eq!(&*text, "hi");
    }

    #[test]
    fn formats_numbers() {
        assert_eq!(duration(499), "0s");
        assert_eq!(duration(3_573_000), "59m 33s");
        assert_eq!(duration(7_260_000), "2h 1m");
        assert_eq!(tokens(128_400.0), "128K");
        assert_eq!(tokens(1_250_000.0), "1.2M");
        assert_eq!(relative("/a/b/c.ts", "/a/b"), "c.ts");
        assert_eq!(relative("/a/bc.ts", "/a/b"), "/a/bc.ts");
    }
}
