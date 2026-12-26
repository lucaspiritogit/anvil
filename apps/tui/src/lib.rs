pub mod accounts;
pub mod address;
pub mod app;
pub mod cards;
pub mod context;
pub mod crew;
pub mod diff;
pub mod editor;
pub mod factories;
pub mod folder;
pub mod form;
pub mod history;
pub mod keys;
pub mod local;
pub mod markdown;
pub mod net;
pub mod picker;
pub mod protocol;
pub mod release;
pub mod status;
pub mod steps;
pub mod system;
pub mod terminal;
pub mod text;
pub mod theme;
pub mod transcript;
pub mod ui;
pub mod view;
pub mod wrap;

use app::App;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub type Reply = Box<dyn FnOnce(&mut App) + Send>;

pub enum Msg {
    Input(crossterm::event::Event),
    Link(net::Link),
    Server(protocol::ServerEvent),
    Reply(Reply),
    Notice(String),
    Syntect(Arc<xai_grok_markdown::Syntect>),
    Quit,
}

const TOAST: Duration = Duration::from_secs(5);

impl App {
    pub fn receive(&mut self, message: Msg) {
        match message {
            Msg::Input(event) => self.input(event),
            Msg::Link(link) => self.linked(link),
            Msg::Server(event) => self.server(event),
            Msg::Reply(apply) => apply(self),
            Msg::Notice(text) => self.fail(text),
            Msg::Syntect(syntect) => self.set_syntect(syntect),
            Msg::Quit => self.quit = true,
        }
    }

    pub fn next_wake(&self, spin: Duration) -> Duration {
        let offline = matches!(self.connection, app::Connection::Offline { .. });
        let toast = self.toast.as_ref().map(|(.., at)| (*at + TOAST).saturating_duration_since(Instant::now()));
        let pace = match () {
            _ if self.spinning => spin,
            _ if offline => Duration::from_secs(1),
            _ => Duration::from_secs(60),
        };
        toast.map_or(pace, |toast| toast.min(pace))
    }

    pub fn wake(&mut self) {
        if self.toast.as_ref().is_some_and(|(.., at)| at.elapsed() >= TOAST) {
            self.toast = None;
        }
        self.dirty = true;
    }
}
