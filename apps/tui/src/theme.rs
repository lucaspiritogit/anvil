use anstyle::{Effects, RgbColor};
use ratatui::buffer::Buffer;
use ratatui::style::{Color, Modifier, Style};
use std::str::FromStr;
use syntect::highlighting::{Color as SynColor, FontStyle, ScopeSelectors, StyleModifier, Theme as SynTheme, ThemeItem, ThemeSettings};
use xai_grok_markdown::{ColorLevel, MarkdownStyle, Syntect, rgb_to_ansi16, rgb_to_ansi256};

#[derive(Clone, Copy)]
pub struct Tone {
    pub mark: Color,
    pub text: Color,
    pub tint: Color,
}

#[derive(Clone, Copy)]
pub struct Theme {
    pub dark: bool,
    pub void: Color,
    pub backdrop: Color,
    pub canvas: Color,
    pub raised: Color,
    pub overlay: Color,
    pub hover: Color,
    pub selected: Color,
    pub line: Color,
    pub line_strong: Color,
    pub rail: Color,
    pub fg: Color,
    pub soft: Color,
    pub dim: Color,
    pub faint: Color,
    pub accent: Color,
    pub run: Tone,
    pub ok: Tone,
    pub warn: Tone,
    pub danger: Tone,
    pub review: Tone,
}

const fn hex(value: u32) -> Color {
    Color::Rgb((value >> 16) as u8, (value >> 8) as u8, value as u8)
}

const fn tone(mark: u32, text: u32, tint: u32) -> Tone {
    Tone { mark: hex(mark), text: hex(text), tint: hex(tint) }
}

pub const DARK: Theme = Theme {
    dark: true,
    void: hex(0x080808),
    backdrop: hex(0x080808),
    canvas: hex(0x161616),
    raised: hex(0x1e1e1e),
    overlay: hex(0x242424),
    hover: hex(0x2b2b2b),
    selected: hex(0x303030),
    line: hex(0x272727),
    line_strong: hex(0x3a3a3a),
    rail: hex(0x5a5a5a),
    fg: hex(0xededed),
    soft: hex(0xc8c8c8),
    dim: hex(0xa3a3a3),
    faint: hex(0x868686),
    accent: hex(0xff6a1f),
    run: tone(0x6ea8ff, 0x8dbbff, 0x121c2e),
    ok: tone(0x5fd38a, 0x7fe0a3, 0x13241a),
    warn: tone(0xf2c14e, 0xf5cf72, 0x2a2312),
    danger: tone(0xff5f5f, 0xff8a8a, 0x2a1415),
    review: tone(0xb794f6, 0xc9aef8, 0x221b2f),
};

pub const LIGHT: Theme = Theme {
    dark: false,
    void: hex(0xf7f7f7),
    backdrop: hex(0xe3e3e3),
    canvas: hex(0xffffff),
    raised: hex(0xf5f5f5),
    overlay: hex(0xf2f2f2),
    hover: hex(0xebebeb),
    selected: hex(0xe6e6e6),
    line: hex(0xe3e3e3),
    line_strong: hex(0xc8c8c8),
    rail: hex(0xa6a6a6),
    fg: hex(0x161616),
    soft: hex(0x3a3a3a),
    dim: hex(0x5c5c5c),
    faint: hex(0x6a6a6a),
    accent: hex(0xc2440a),
    run: tone(0x1c5fc4, 0x1c5fc4, 0xe5eefc),
    ok: tone(0x167240, 0x167240, 0xe2f3e8),
    warn: tone(0x855800, 0x855800, 0xfaf0d9),
    danger: tone(0xb62c2c, 0xb62c2c, 0xfce8e8),
    review: tone(0x6a43c0, 0x6a43c0, 0xeee8fb),
};

fn rgb(color: Color) -> RgbColor {
    match color {
        Color::Rgb(red, green, blue) => RgbColor(red, green, blue),
        _ => RgbColor(0, 0, 0),
    }
}

pub fn fg(color: Color) -> Style {
    Style::new().fg(color)
}

fn adapt(color: Color, level: ColorLevel) -> Color {
    match (color, level) {
        (Color::Rgb(..), ColorLevel::None) => Color::Reset,
        (Color::Rgb(..), ColorLevel::Basic) => Color::Indexed(anstyle::Ansi256Color::from_ansi(rgb_to_ansi16(rgb(color))).0),
        (Color::Rgb(..), ColorLevel::Ansi256) => Color::Indexed(rgb_to_ansi256(rgb(color)).0),
        _ => color,
    }
}

impl Theme {
    pub fn finish(&self, buffer: &mut Buffer, level: ColorLevel) {
        if level == ColorLevel::TrueColor {
            return;
        }
        for cell in &mut buffer.content {
            if level < ColorLevel::Ansi256 {
                if cell.bg == self.selected {
                    cell.modifier |= Modifier::REVERSED;
                }
                cell.bg = Color::Reset;
            }
            cell.bg = adapt(cell.bg, level);
            cell.fg = adapt(cell.fg, level);
        }
    }

    pub fn markdown(&self) -> MarkdownStyle {
        let color = |color: Color| anstyle::Style::new().fg_color(Some(rgb(color).into()));
        let hidden = anstyle::Style::new().effects(Effects::HIDDEN);
        let heading = color(self.fg).bold();
        MarkdownStyle {
            heading_inner: [heading.underline(), heading, heading, heading, color(self.soft).bold(), color(self.soft).bold()],
            heading_outer: [hidden; 6],
            strong_inner: anstyle::Style::new().bold(),
            strong_outer: hidden,
            emphasis_inner: anstyle::Style::new().italic(),
            emphasis_outer: hidden,
            strikethrough_inner: anstyle::Style::new().strikethrough(),
            strikethrough_outer: hidden,
            inline_code_inner: color(self.ok.text),
            inline_code_outer: hidden,
            blockquote_outer: color(self.line_strong),
            task_checked: color(self.ok.text),
            task_unchecked: color(self.faint),
            list_item: color(self.faint),
            rule: color(self.line_strong),
            link_outer: color(self.faint),
            link_text: color(self.run.text).underline(),
            link_url: color(self.faint),
            link_title: color(self.faint),
            code_outer: hidden,
            code_language: hidden,
            code_untagged: color(self.soft),
            code_background: anstyle::Style::new().bg_color(Some(rgb(self.raised).into())),
            table_outer: color(self.line_strong),
            text: color(self.fg),
            math: color(self.fg),
        }
    }

    pub fn syntect(&self) -> Syntect {
        let color = |color: Color| {
            let RgbColor(r, g, b) = rgb(color);
            SynColor { r, g, b, a: 255 }
        };
        let item = |scopes: &str, tone: Color, font_style: Option<FontStyle>| ThemeItem {
            scope: ScopeSelectors::from_str(scopes).expect("valid scopes"),
            style: StyleModifier { foreground: Some(color(tone)), background: None, font_style },
        };
        let theme = SynTheme {
            name: None,
            author: None,
            settings: ThemeSettings { foreground: Some(color(self.soft)), ..ThemeSettings::default() },
            scopes: vec![
                item("comment, punctuation.definition.comment", self.faint, Some(FontStyle::ITALIC)),
                item("string, constant.character, markup.inline.raw", self.ok.text, None),
                item("keyword, storage, variable.language, constant.language", self.review.text, None),
                item("constant.numeric, constant.other, support.constant, meta.attribute, entity.other.attribute-name", self.warn.text, None),
                item("entity.name.function, support.function, variable.function, entity.name.tag", self.run.text, None),
                item("entity.name.type, entity.name.class, support.type, support.class", self.fg, None),
                item("keyword.operator, punctuation", self.dim, None),
                item("markup.inserted", self.ok.text, None),
                item("markup.deleted, invalid", self.danger.text, None),
            ],
        };
        Syntect { theme, syntax_set: xai_grok_markdown::syntax_set() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn luminance(color: Color) -> f64 {
        let RgbColor(red, green, blue) = rgb(color);
        let channel = |value: u8| {
            let value = f64::from(value) / 255.0;
            if value <= 0.03928 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
        };
        0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
    }

    fn contrast(first: Color, second: Color) -> f64 {
        let (first, second) = (luminance(first), luminance(second));
        (first.max(second) + 0.05) / (first.min(second) + 0.05)
    }

    #[test]
    fn text_is_readable_on_every_surface() {
        for theme in [DARK, LIGHT] {
            for surface in [theme.void, theme.canvas, theme.raised, theme.selected] {
                for text in [theme.fg, theme.soft, theme.dim, theme.faint, theme.ok.text, theme.danger.text, theme.run.text] {
                    let ratio = contrast(text, surface);
                    assert!(ratio >= 3.5, "{text:?} on {surface:?}: {ratio:.2}");
                }
            }
        }
    }
}
