use ratatui::text::Span;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

pub type Spans = Vec<Span<'static>>;

const TAB: usize = 4;

pub fn width(spans: &[Span]) -> usize {
    spans.iter().map(|span| span.content.width()).sum()
}

pub fn expand_tabs(spans: &mut Spans) {
    let mut column = 0;
    for span in spans {
        if !span.content.contains('\t') {
            column += span.content.width();
            continue;
        }
        let mut text = String::with_capacity(span.content.len() + TAB);
        for grapheme in span.content.graphemes(true) {
            if grapheme == "\t" {
                let fill = TAB - column % TAB;
                text.extend(std::iter::repeat_n(' ', fill));
                column += fill;
            } else {
                text.push_str(grapheme);
                column += grapheme.width();
            }
        }
        span.content = text.into();
    }
}

pub fn truncate(spans: &mut Spans, limit: usize) -> bool {
    if width(spans) <= limit {
        return false;
    }
    let mut left = limit.saturating_sub(1);
    let mut kept = Spans::new();
    for span in spans.drain(..) {
        let used = span.content.width();
        if used <= left {
            left -= used;
            kept.push(span);
            continue;
        }
        let mut end = 0;
        for (index, grapheme) in span.content.grapheme_indices(true) {
            if grapheme.width() > left {
                break;
            }
            left -= grapheme.width();
            end = index + grapheme.len();
        }
        if limit > 0 {
            kept.push(Span::styled(format!("{}…", span.content[..end].trim_end()), span.style));
        }
        break;
    }
    *spans = kept;
    true
}

pub fn clip(text: &str, limit: usize) -> String {
    let mut spans = vec![Span::raw(text.to_string())];
    truncate(&mut spans, limit);
    spans.into_iter().map(|span| span.content.into_owned()).collect()
}

pub fn wrap(mut spans: Spans, limit: usize, hang: &[Span<'static>]) -> Vec<Spans> {
    expand_tabs(&mut spans);
    let limit = limit.max(2);
    if width(&spans) <= limit {
        return vec![spans];
    }
    let hang_width = width(hang);
    let hang = if hang_width + 8 > limit { &[] } else { hang };
    let hang_width = width(hang);
    let mut lines = Vec::new();
    let mut line = Spans::new();
    let mut used = 0;
    let mut start = 0;
    let mut space: Option<(usize, usize, usize)> = None;
    for span in spans {
        let mut text = String::new();
        for grapheme in span.content.graphemes(true) {
            let size = grapheme.width();
            if used + size > limit && used > start {
                if !text.is_empty() {
                    line.push(Span::styled(std::mem::take(&mut text), span.style));
                }
                let mut carried = Spans::new();
                if grapheme == " " {
                    line.push(Span::styled(" ", span.style));
                    lines.push(std::mem::take(&mut line));
                } else {
                    if let Some((index, byte, _)) = space.filter(|(.., column)| *column > start) {
                        carried = line.split_off(index + 1);
                        let tail = line[index].content[byte..].to_string();
                        if !tail.is_empty() {
                            carried.insert(0, Span::styled(tail, line[index].style));
                        }
                        let head = line[index].content[..byte].to_string();
                        line[index].content = head.into();
                    }
                    lines.push(std::mem::take(&mut line));
                }
                line.extend_from_slice(hang);
                used = hang_width + width(&carried);
                line.append(&mut carried);
                start = hang_width;
                space = None;
                if grapheme == " " {
                    continue;
                }
            }
            text.push_str(grapheme);
            used += size;
            if grapheme == " " && used > start + 1 {
                space = Some((line.len(), text.len(), used - 1));
            }
        }
        if !text.is_empty() {
            line.push(Span::styled(text, span.style));
        }
    }
    if width(&line) > start || lines.is_empty() {
        lines.push(line);
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::style::{Style, Stylize};

    fn plain(lines: Vec<Spans>) -> Vec<String> {
        lines.iter().map(|line| line.iter().map(|span| &*span.content).collect()).collect()
    }

    fn wrapped(text: &str, limit: usize) -> Vec<String> {
        plain(wrap(vec![Span::raw(text.to_string())], limit, &[]))
    }

    #[test]
    fn breaks_at_spaces_and_splits_long_words() {
        assert_eq!(wrapped("the quick brown fox", 10), ["the quick ", "brown fox"]);
        assert_eq!(wrapped("abcdefghijkl", 5), ["abcde", "fghij", "kl"]);
        assert_eq!(wrapped("aa bbbbbbbbbb c", 6), ["aa ", "bbbbbb", "bbbb c"]);
        assert_eq!(wrapped("", 5), [""]);
        assert_eq!(wrapped("abcde f", 5), ["abcde ", "f"]);
    }

    #[test]
    fn never_splits_wide_characters() {
        assert_eq!(wrapped("漢字漢字漢", 5), ["漢字", "漢字", "漢"]);
        assert_eq!(wrapped("👩‍💻👩‍💻👩‍💻", 4), ["👩‍💻👩‍💻", "👩‍💻"]);
    }

    #[test]
    fn keeps_styles_and_hangs_continuations() {
        let spans = vec![Span::raw("• one "), Span::styled("two three", Style::new().bold()), Span::raw(" four five")];
        let lines = wrap(spans, 12, &[Span::raw("  ")]);
        assert!(lines[1][1].style == Style::new().bold());
        assert_eq!(plain(lines), ["• one two ", "  three four ", "  five"]);
    }

    #[test]
    fn every_line_fits_and_no_text_is_lost() {
        let text = "Lorem ipsum 漢字 dolor-sit/amet  consectetur 👍 adipiscing elit, sed do eiusmod tempor".repeat(3);
        for limit in 2..60 {
            let spans: Spans = text.split_inclusive('i').map(|part| Span::raw(part.to_string())).collect();
            let lines = plain(wrap(spans, limit, &[]));
            assert!(lines.iter().all(|line| line.trim_end().width() <= limit), "{limit}: {lines:?}");
            assert_eq!(lines.concat(), text, "{limit}");
        }
    }

    #[test]
    fn truncates_with_an_ellipsis() {
        assert_eq!(clip("hello world", 7), "hello…");
        assert_eq!(clip("漢字漢字", 5), "漢字…");
        assert_eq!(clip("short", 5), "short");
        assert_eq!(clip("x", 0), "");
    }

    #[test]
    fn expands_tabs_to_stops() {
        let mut spans = vec![Span::raw("a\tb"), Span::raw("\tc")];
        expand_tabs(&mut spans);
        assert_eq!(spans.iter().map(|span| &*span.content).collect::<String>(), "a   b   c");
    }
}
