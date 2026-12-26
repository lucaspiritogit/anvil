use crate::app::{Action, App, Click, Focus, Modal, Tab};
use crate::factories::Question;
use crate::form::{EFFORT, PROMPT, WORKFLOW};
use crate::status;
use crate::text::clean;
use crate::transcript::Transcript;
use crate::view::{Hit, Pane, Source};
use crossterm::event::{Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use xai_ratatui_textarea::TextArea;

const WHEEL: isize = 3;

fn plain(key: &KeyEvent) -> Option<char> {
    match key.code {
        KeyCode::Char(char) if (key.modifiers - KeyModifiers::SHIFT).is_empty() => Some(char),
        _ => None,
    }
}

fn newline(key: &KeyEvent) -> bool {
    match key.code {
        KeyCode::Enter => key.modifiers.contains(KeyModifiers::SHIFT),
        KeyCode::Char('j') => key.modifiers == KeyModifiers::CONTROL,
        _ => false,
    }
}

impl App {
    pub fn input(&mut self, event: Event) {
        match event {
            Event::Key(key) if key.kind != KeyEventKind::Release => self.key(key),
            Event::Mouse(mouse) => {
                self.mouse(mouse);
                return;
            }
            Event::Paste(text) => self.paste(&clean(&text)),
            Event::Resize(..) => {}
            _ => return,
        }
        self.dirty = true;
    }

    fn paste(&mut self, text: &str) {
        let first = text.lines().next().unwrap_or("").trim();
        if let Some(modal) = &mut self.modal {
            match modal {
                Modal::Pick(picker) => {
                    picker.query.push_str(first);
                    picker.search();
                }
                Modal::Folder(_) => self.folder_text(|path, fresh| if fresh { *path = first.into() } else { path.push_str(first) }),
                Modal::Accounts(accounts) => {
                    if let Some(input) = accounts.input() {
                        input.push_str(first);
                    }
                }
                Modal::Ask(ask) => ask.text.push_str(&text.split_whitespace().collect::<Vec<_>>().join(" ")),
                _ => {}
            }
        } else if self.filtering {
            self.filter.push_str(text.lines().next().unwrap_or(""));
            self.list_changed();
        } else if self.factories.shown {
        } else if let Some(open) = &mut self.open {
            self.focus = Focus::Composer;
            open.draft.insert_str_replacing_selection(text);
            self.draft_changed();
        } else if let Some(form) = &mut self.form {
            self.focus = Focus::Composer;
            form.focus = PROMPT;
            form.prompt.insert_str_replacing_selection(text);
        }
    }

    fn key(&mut self, key: KeyEvent) {
        let control = key.modifiers == KeyModifiers::CONTROL;
        if control && key.code == KeyCode::Char('c') {
            return self.interrupt();
        }
        if self.modal.is_some() {
            return self.modal_key(key);
        }
        match key.code {
            KeyCode::F(1) => return self.run(Action::Help),
            KeyCode::Char('p') if control => return self.run(Action::Palette),
            KeyCode::F(2) => return self.run(Action::Workspaces),
            KeyCode::F(3) => return self.run(Action::Factories),
            KeyCode::Char('n') if control => return self.run(Action::NewTask),
            KeyCode::Char('r') if control && self.can_restart() => return self.run(Action::Restart),
            KeyCode::Char('b') if control => return self.run(Action::Sidebar),
            KeyCode::Char('o') if control => {
                let next = self.next_tab();
                return self.run(Action::Tab(next));
            }
            KeyCode::Char('x') if control && self.open_task().is_some_and(|task| task.running()) => return self.run(Action::Stop),
            KeyCode::PageUp | KeyCode::PageDown if self.open.is_some() && self.focus != Focus::List => {
                let page = self.pane().map_or(10, |(pane, _)| pane.area.height.saturating_sub(2) as isize);
                return self.scroll(if key.code == KeyCode::PageUp { -page } else { page });
            }
            _ => {}
        }
        match self.focus {
            _ if self.filtering => self.filter_key(key),
            Focus::Composer | Focus::Output if self.factories.shown => self.factories_key(key),
            Focus::Composer if self.open.is_some() => self.composer_key(key),
            Focus::Composer if self.home() => self.form_key(key),
            Focus::Output if self.open.is_some() => self.output_key(key),
            _ => self.list_key(key),
        }
    }

    fn interrupt(&mut self) {
        if self.modal.take().is_some() {
            return;
        }
        if self.filtering || !self.filter.is_empty() {
            self.filtering = false;
            self.filter.clear();
            return self.list_changed();
        }
        if self.factories.shown {
            return self.leave_factories();
        }
        if self.open.is_none()
            && let Some(form) = self.form.as_mut().filter(|form| !form.prompt.is_empty())
        {
            form.prompt.set_text("");
            return;
        }
        match self.open.as_mut().filter(|open| !open.draft.is_empty()) {
            Some(open) => {
                open.draft.set_text("");
                open.recall = None;
                self.draft_changed();
            }
            None => self.quit = true,
        }
    }

    fn modal_key(&mut self, key: KeyEvent) {
        let text = plain(&key);
        let control = key.modifiers == KeyModifiers::CONTROL;
        if key.code == KeyCode::Esc {
            let back = match &mut self.modal {
                Some(Modal::Accounts(accounts)) => accounts.leave(),
                _ => false,
            };
            if !back {
                self.modal = None;
            }
            return;
        }
        match self.modal.as_mut() {
            Some(Modal::Help(scroll)) => match key.code {
                KeyCode::Down | KeyCode::PageDown | KeyCode::Char('j') => *scroll += 1,
                KeyCode::Up | KeyCode::PageUp | KeyCode::Char('k') => *scroll = scroll.saturating_sub(1),
                _ => self.modal = None,
            },
            Some(Modal::Pick(picker)) => match key.code {
                KeyCode::Down | KeyCode::Tab => picker.step(1),
                KeyCode::Up | KeyCode::BackTab => picker.step(-1),
                KeyCode::PageDown => picker.step(8),
                KeyCode::PageUp => picker.step(-8),
                KeyCode::Char('n') if key.modifiers == KeyModifiers::CONTROL => picker.step(1),
                KeyCode::Char('p') if key.modifiers == KeyModifiers::CONTROL => picker.step(-1),
                KeyCode::Char('u') if key.modifiers == KeyModifiers::CONTROL => {
                    picker.query.clear();
                    picker.search();
                }
                KeyCode::Backspace => {
                    picker.query.pop();
                    picker.search();
                }
                KeyCode::Enter => {
                    let action = picker.chosen();
                    self.modal = None;
                    if let Some(action) = action {
                        self.run(action);
                    }
                }
                _ => {
                    if let Some(char) = text {
                        picker.query.push(char);
                        picker.search();
                    }
                }
            },
            Some(Modal::Folder(_)) => match key.code {
                KeyCode::Down => self.folder_step(1),
                KeyCode::Up => self.folder_step(-1),
                KeyCode::Tab | KeyCode::Right => self.folder_complete(None),
                KeyCode::Enter => self.folder_enter(),
                KeyCode::Char('u') if control => self.folder_text(|path, _| path.clear()),
                KeyCode::Char('w') if control => self.folder_text(|path, _| path.truncate(crate::folder::split(path.trim_end_matches('/')).0.len())),
                KeyCode::Backspace => self.folder_text(|path, _| {
                    path.pop();
                }),
                _ => {
                    if let Some(char) = text {
                        self.folder_text(|path, _| path.push(char));
                    }
                }
            },
            Some(Modal::Accounts(accounts)) => {
                let last = accounts.open.as_ref().map_or(self.agents.len(), |agent| accounts.steps(agent).len()).saturating_sub(1);
                let place = if accounts.open.is_some() { &mut accounts.option } else { &mut accounts.cursor };
                match key.code {
                    KeyCode::Down | KeyCode::Tab => *place = (*place + 1).min(last),
                    KeyCode::Up | KeyCode::BackTab => *place = place.saturating_sub(1),
                    KeyCode::Enter => self.accounts_enter(),
                    KeyCode::Char('o') if control => self.open_account_link(),
                    KeyCode::Char('y') if control => self.copy_account_link(),
                    KeyCode::Char('x') if control => self.cancel_account(),
                    KeyCode::Char('n') if control => {
                        self.modal = None;
                        self.new_task();
                    }
                    KeyCode::Char('u') if control => {
                        if let Some(input) = accounts.input() {
                            input.clear();
                        }
                    }
                    KeyCode::Backspace => {
                        if let Some(input) = accounts.input() {
                            input.pop();
                        }
                    }
                    _ => {
                        if let (Some(input), Some(char)) = (accounts.input(), text) {
                            input.push(char);
                        }
                    }
                }
            }
            Some(Modal::Ask(ask)) => match key.code {
                KeyCode::Enter => self.ask_enter(),
                KeyCode::Backspace => {
                    ask.text.pop();
                }
                KeyCode::Char('u') if control => ask.text.clear(),
                KeyCode::Char('w') if control => {
                    let end = ask.text.trim_end().rfind(' ').map_or(0, |space| space + 1);
                    ask.text.truncate(end);
                }
                _ => ask.text.extend(text),
            },
            Some(Modal::Ship(ship)) => match key.code {
                KeyCode::Left | KeyCode::Right | KeyCode::Tab | KeyCode::BackTab | KeyCode::Up | KeyCode::Down => ship.focus = 1 - ship.focus,
                KeyCode::Char('p') => self.toggle_push(),
                KeyCode::Enter => self.press_ship(None),
                _ => {}
            },
            None => {}
        }
    }

    fn toggle_push(&mut self) {
        if let Some(Modal::Ship(ship)) = &mut self.modal
            && ship.sync.as_ref().is_none_or(|sync| sync.behind == 0)
        {
            ship.push = !ship.push;
        }
    }

    fn press_ship(&mut self, button: Option<usize>) {
        let Some(Modal::Ship(ship)) = &self.modal else { return };
        match button.unwrap_or(ship.focus) {
            0 => self.modal = None,
            1 => self.confirm_ship(),
            _ => self.toggle_push(),
        }
    }

    fn form_key(&mut self, key: KeyEvent) {
        let Some(form) = &mut self.form else { return };
        let field = form.focus;
        match key.code {
            KeyCode::Char('g') if key.modifiers == KeyModifiers::CONTROL => return self.git_init(),
            KeyCode::Esc if field == PROMPT => {
                self.focus = Focus::List;
                return;
            }
            KeyCode::Esc => form.focus = PROMPT,
            KeyCode::Tab => form.focus = (field + 1) % (PROMPT + 1),
            KeyCode::BackTab => form.focus = (field + PROMPT) % (PROMPT + 1),
            _ if field == PROMPT => {
                if newline(&key) {
                    form.prompt.insert_str("\n");
                } else if key.code == KeyCode::Enter {
                    self.start_task();
                } else if key.code == KeyCode::Up && form.prompt.is_empty() {
                    self.focus = Focus::List;
                } else if key.code == KeyCode::Down && form.prompt.is_empty() {
                    form.focus = 0;
                } else if key.code == KeyCode::Char('?') && form.prompt.is_empty() {
                    self.run(Action::Help);
                } else {
                    form.prompt.input(key);
                    form.error = None;
                    if let Some(text) = form.prompt.take_clipboard() {
                        self.copy(text);
                    }
                }
                return;
            }
            KeyCode::Down => form.focus += 1,
            KeyCode::Up => form.focus = field.checked_sub(1).unwrap_or(PROMPT),
            KeyCode::Left => self.cycle_field(field, -1),
            KeyCode::Right => self.cycle_field(field, 1),
            KeyCode::Enter | KeyCode::Char(' ') => self.pick_field(field),
            _ if plain(&key).is_some() => {
                form.focus = PROMPT;
                form.prompt.input(key);
            }
            _ => {}
        }
        let modern = self.modern();
        if let Some(form) = &mut self.form
            && (form.focus == EFFORT && form.efforts().is_empty() || form.focus == WORKFLOW && !modern)
        {
            let back = matches!(key.code, KeyCode::Up | KeyCode::BackTab);
            form.focus = if back { form.focus - 1 } else { form.focus + 1 };
        }
    }

    fn factories_key(&mut self, key: KeyEvent) {
        let detail = self.factories.open.is_some();
        let page = self.pane().map_or(10, |(pane, _)| pane.area.height.saturating_sub(2) as isize);
        let step = |app: &mut App, delta| if detail { app.factories.cards.step(delta) } else { app.factories.list.step(delta) };
        match key.code {
            KeyCode::Down => step(self, 1),
            KeyCode::Up => step(self, -1),
            KeyCode::PageDown => self.scroll(page),
            KeyCode::PageUp => self.scroll(-page),
            KeyCode::Enter | KeyCode::Right => self.factory_enter(),
            KeyCode::Tab | KeyCode::BackTab => self.focus = Focus::List,
            KeyCode::Esc | KeyCode::Left => self.leave_factories(),
            _ => match plain(&key) {
                Some('j') => step(self, 1),
                Some('k') => step(self, -1),
                Some('g') if detail => step(self, -10_000),
                Some('G') => step(self, 10_000),
                Some(' ' | 'l') => self.factory_enter(),
                Some('q' | 'h') => self.leave_factories(),
                Some('?') => self.run(Action::Help),
                Some('n') if !detail => self.ask(Question::New),
                Some('g') => self.ask(Question::Generate),
                Some(char @ ('a' | 'c' | 'D')) if !self.factories.draft => match char {
                    'a' => self.activate_factory(),
                    'c' => self.ask(Question::Duplicate),
                    _ if self.modern() => self.delete_factory(),
                    _ => self.fail("This Anvil server is too old to delete a factory."),
                },
                _ => {}
            },
        }
    }

    fn crew_key(&mut self, key: KeyEvent, character: Option<char>) {
        let Some(open) = &mut self.open else { return };
        match (key.code, character) {
            (KeyCode::Down, _) | (_, Some('j')) => open.crew.cards.step(1),
            (KeyCode::Up, _) | (_, Some('k')) => open.crew.cards.step(-1),
            (_, Some('g')) => open.crew.cards.step(-10_000),
            (_, Some('G')) => open.crew.cards.step(10_000),
            (KeyCode::Enter, _) | (_, Some(' ' | 'o')) => self.crew_enter(),
            (_, Some('b')) => self.send_findings(),
            (_, Some('x')) => self.dismiss_finding(),
            (_, Some('p')) => self.pick_pattern(),
            _ => {}
        }
    }

    fn filter_key(&mut self, key: KeyEvent) {
        match key.code {
            KeyCode::Esc => {
                self.filtering = false;
                self.filter.clear();
            }
            KeyCode::Enter => {
                self.filtering = false;
                return self.open_cursor();
            }
            KeyCode::Down | KeyCode::Up => return self.move_list(if key.code == KeyCode::Down { 1 } else { -1 }),
            KeyCode::Backspace => {
                self.filter.pop();
            }
            _ => match plain(&key) {
                Some(char) => self.filter.push(char),
                None => return,
            },
        }
        self.list_changed();
    }

    fn open_cursor(&mut self) {
        if let Some(id) = self.list_cursor.clone() {
            self.show(&id);
        }
    }

    fn list_key(&mut self, key: KeyEvent) {
        match key.code {
            KeyCode::Down => self.move_list(1),
            KeyCode::Up => self.move_list(-1),
            KeyCode::PageDown => self.move_list(10),
            KeyCode::PageUp => self.move_list(-10),
            KeyCode::Enter | KeyCode::Right => self.open_cursor(),
            KeyCode::Esc if !self.filter.is_empty() => {
                self.filter.clear();
                self.list_changed();
            }
            KeyCode::Tab | KeyCode::Esc => self.focus = Focus::Composer,
            _ => match plain(&key) {
                Some('j') => self.move_list(1),
                Some('k') => self.move_list(-1),
                Some('l') => self.open_cursor(),
                Some('g') => self.move_list(-(self.rows.len() as isize)),
                Some('G') => self.move_list(self.rows.len() as isize),
                Some('/') => self.run(Action::Filter),
                Some('n') => self.run(Action::NewTask),
                Some('p') => self.run(Action::AddProject),
                Some('s') => self.run(Action::Accounts),
                Some('w') => self.run(Action::Workspaces),
                Some('f') => self.run(Action::Factories),
                Some('?') => self.run(Action::Help),
                Some('a') => {
                    self.archived = !self.archived;
                    self.list_changed();
                }
                Some('q') => self.quit = true,
                _ => {}
            },
        }
    }

    fn output_key(&mut self, key: KeyEvent) {
        let Some(open) = &mut self.open else { return };
        let tab = open.tab;
        let selectable = |transcript: &Transcript, item: usize| transcript.selectable(item);
        match key.code {
            KeyCode::Tab | KeyCode::Esc if open.pane.selection.is_some() || key.code == KeyCode::Tab => {
                open.pane.selection = None;
                if key.code == KeyCode::Tab {
                    self.focus = Focus::Composer;
                }
                return;
            }
            KeyCode::BackTab | KeyCode::Esc => {
                self.focus = Focus::List;
                return;
            }
            KeyCode::Home => return self.run(Action::Start),
            KeyCode::End => return self.run(Action::Latest),
            _ => {}
        }
        let character = plain(&key);
        match character {
            Some('1') => return self.run(Action::Tab(Tab::Output)),
            Some('2') => return self.run(Action::Tab(Tab::Changes)),
            Some('3') => return self.run(Action::Tab(Tab::Context)),
            Some('4') => return self.run(Action::Tab(Tab::Crew)),
            Some('i') => {
                self.focus = Focus::Composer;
                return;
            }
            Some('?') => return self.run(Action::Help),
            Some('/') => return self.run(Action::Filter),
            Some('S') => return self.run(Action::Ship),
            Some('Y') => return self.run(Action::CopyReply),
            Some('q') => {
                self.focus = Focus::List;
                return;
            }
            Some('d') => return self.scroll(10),
            Some('u') => return self.scroll(-10),
            _ => {}
        }
        if tab == Tab::Crew {
            return self.crew_key(key, character);
        }
        match (tab, key.code, character) {
            (Tab::Output, KeyCode::Down, _) | (Tab::Output, _, Some('j')) => self.step(true, selectable),
            (Tab::Output, KeyCode::Up, _) | (Tab::Output, _, Some('k')) => self.step(false, selectable),
            (Tab::Output, KeyCode::Enter, _) | (Tab::Output, _, Some(' ' | 'o')) => {
                if open.cursor.is_none() {
                    self.step(false, selectable);
                }
                if let Some(item) = self.open.as_ref().and_then(|open| open.cursor) {
                    self.toggle(item);
                }
            }
            (Tab::Output, _, Some('y')) => {
                let text = match (open.pane.selected_text(&mut open.transcript), open.cursor) {
                    (Some(text), _) => Some(text),
                    (None, Some(cursor)) => Some(open.transcript.raw_text(cursor)),
                    _ => None,
                };
                match text {
                    Some(text) => self.copy(text),
                    None => self.say("Select a step with j and k first."),
                }
            }
            (Tab::Output, _, Some('f')) => self.run(Action::Failure(true)),
            (Tab::Output, _, Some('F')) => self.run(Action::Failure(false)),
            (Tab::Output, _, Some('E')) => self.run(Action::ExpandAll),
            (Tab::Output, _, Some('C')) => self.run(Action::CollapseAll),
            (Tab::Output, _, Some('g')) => self.run(Action::Start),
            (Tab::Output, _, Some('G')) => self.run(Action::Latest),
            (Tab::Changes, _, Some(direction @ ('f' | 'F'))) => {
                if let crate::app::Loaded::Ready(changes) = &mut open.changes {
                    let current = open.changes_pane.rows.first().and_then(|pos| changes.file_at(pos.item));
                    let next = match (current, direction) {
                        (None, _) => 0,
                        (Some(file), 'f') => file + 1,
                        (Some(file), _) => file.saturating_sub(1),
                    };
                    if let Some(item) = changes.item_of(next) {
                        open.changes_pane.jump(changes, item);
                        open.changes_pane.scroll(changes, 2);
                    }
                }
            }
            (Tab::Context, _, Some('c')) => self.run(Action::Compact),
            (_, KeyCode::Down, _) | (_, _, Some('j')) => self.scroll(1),
            (_, KeyCode::Up, _) | (_, _, Some('k')) => self.scroll(-1),
            (_, _, Some('g')) => self.scroll(-1_000_000),
            (_, _, Some('G')) => self.scroll(1_000_000),
            _ => {}
        }
    }

    fn composer_key(&mut self, key: KeyEvent) {
        let gate = self.open_task().and_then(status::gate);
        let Some(open) = &mut self.open else { return };
        if gate.is_some_and(|gate| gate.approval) && !open.revising {
            match key.code {
                KeyCode::Left | KeyCode::Up | KeyCode::BackTab => open.gate_choice = open.gate_choice.saturating_sub(1),
                KeyCode::Right | KeyCode::Down => open.gate_choice = (open.gate_choice + 1).min(2),
                KeyCode::Enter => {
                    let choice = open.gate_choice;
                    self.gate_option(choice);
                }
                KeyCode::Tab | KeyCode::Esc => self.focus = Focus::Output,
                _ => match plain(&key) {
                    Some(choice @ '1'..='3') => self.gate_option(choice as usize - '1' as usize),
                    Some('?') => self.run(Action::Help),
                    _ => {}
                },
            }
            return;
        }
        let commands = open.matching_commands().len();
        if commands > 0 {
            match key.code {
                KeyCode::Down => {
                    open.command = (open.command + 1).min(commands - 1);
                    return;
                }
                KeyCode::Up => {
                    open.command = open.command.saturating_sub(1);
                    return;
                }
                KeyCode::Tab | KeyCode::Enter if !newline(&key) => {
                    let command = open.command;
                    return self.use_command(command);
                }
                KeyCode::Esc => {
                    open.commands_closed = true;
                    return;
                }
                _ => {}
            }
        }
        if matches!(key.code, KeyCode::Up | KeyCode::Down) && key.modifiers.is_empty() && self.recall(key.code == KeyCode::Up) {
            return;
        }
        let Some(open) = &mut self.open else { return };
        match key.code {
            _ if newline(&key) => open.draft.insert_str("\n"),
            KeyCode::Enter => return self.send(key.modifiers.contains(KeyModifiers::ALT)),
            KeyCode::Tab => {
                self.focus = Focus::Output;
                return;
            }
            KeyCode::BackTab => {
                self.focus = Focus::List;
                return;
            }
            KeyCode::Esc if open.crew.answering.is_some() => {
                open.crew.answering = None;
                self.focus = Focus::Output;
                return;
            }
            KeyCode::Esc if open.revising => {
                open.revising = false;
                return;
            }
            KeyCode::Esc => {
                self.focus = Focus::Output;
                return;
            }
            KeyCode::Char('?') if open.draft.is_empty() => return self.run(Action::Help),
            _ => {
                let before = open.draft.text().len();
                open.draft.input(key);
                if open.draft.text().len() != before {
                    open.recall = None;
                }
                if let Some(text) = open.draft.take_clipboard() {
                    self.copy(text);
                }
            }
        }
        self.draft_changed();
    }

    fn pane(&mut self) -> Option<(&mut Pane, &mut dyn Source)> {
        if self.factories.shown {
            return Some(if self.factories.open.is_some() { self.factories.cards.source() } else { self.factories.list.source() });
        }
        let open = self.open.as_mut()?;
        Some(match open.tab {
            Tab::Crew => open.crew.cards.source(),
            Tab::Output => (&mut open.pane, &mut open.transcript),
            Tab::Changes => match &mut open.changes {
                crate::app::Loaded::Ready(changes) => (&mut open.changes_pane, changes),
                _ => return None,
            },
            Tab::Context => (&mut open.context_pane, &mut open.context),
        })
    }

    fn scroll(&mut self, delta: isize) {
        if let Some((pane, source)) = self.pane() {
            pane.scroll(source, delta);
        }
        self.load_at_edges();
    }

    fn mouse(&mut self, mouse: MouseEvent) {
        let (x, y) = (mouse.column, mouse.row);
        let over_list = self.clicks.iter().any(|(area, click)| *click == Click::Focus(Focus::List) && area.contains((x, y).into()));
        self.dirty = true;
        match mouse.kind {
            MouseEventKind::ScrollDown | MouseEventKind::ScrollUp => {
                let delta = if mouse.kind == MouseEventKind::ScrollDown { WHEEL } else { -WHEEL };
                match &mut self.modal {
                    Some(Modal::Help(scroll)) => *scroll = scroll.saturating_add_signed(delta as i16),
                    Some(Modal::Pick(picker)) => picker.step(delta.signum()),
                    Some(Modal::Ship(_) | Modal::Ask(_)) => {}
                    None if over_list => self.list_scroll = self.list_scroll.saturating_add_signed(delta).min(self.rows.len().saturating_sub(self.list_height)),
                    Some(Modal::Folder(_)) => self.folder_step(delta.signum()),
                    Some(Modal::Accounts(_)) => {}
                    None => self.scroll(delta),
                }
            }
            MouseEventKind::Down(MouseButton::Left) => self.press(mouse),
            MouseEventKind::Drag(MouseButton::Left) if self.drag => {
                if let Some((pane, source)) = self.pane() {
                    if y <= pane.area.y {
                        pane.scroll(source, -1);
                    } else if y + 1 >= pane.area.bottom() {
                        pane.scroll(source, 1);
                    }
                    if let (Some(point), Some((anchor, _))) = (pane.point(x, y), pane.selection) {
                        pane.selection = Some((anchor, point));
                    }
                }
            }
            MouseEventKind::Up(MouseButton::Left) if self.drag => {
                self.drag = false;
                let Some((pane, source)) = self.pane() else { return };
                if let Some(text) = pane.selected_text(source) {
                    return self.copy(text);
                }
                pane.selection = None;
                if let Some(point) = pane.hit(x, y) {
                    let hit = source.lines(point.pos.item, pane.area.width).get(point.pos.line).map_or(Hit::None, |line| line.hit);
                    self.click_line(point.pos.item, hit);
                }
            }
            MouseEventKind::Drag(MouseButton::Left) | MouseEventKind::Up(MouseButton::Left) => self.text_mouse(mouse),
            _ => self.dirty = false,
        }
    }

    fn click_line(&mut self, item: usize, hit: Hit) {
        if self.factories.shown {
            let chosen = if self.factories.open.is_some() { self.factories.cards.choose(item) } else { self.factories.list.choose(item) };
            if chosen {
                self.factory_enter();
            }
            return;
        }
        let Some(open) = &mut self.open else { return };
        match (open.tab, hit) {
            (Tab::Output, hit) => {
                if open.transcript.selectable(item) {
                    open.cursor = Some(item);
                }
                if hit == Hit::Toggle {
                    self.toggle(item);
                }
            }
            (Tab::Changes, hit) => {
                if let crate::app::Loaded::Ready(changes) = &mut open.changes {
                    match hit {
                        Hit::Jump(item) => open.changes_pane.jump(changes, item),
                        Hit::Toggle => changes.toggle(item),
                        Hit::None => {}
                    }
                }
            }
            (Tab::Crew, _) if open.crew.cards.choose(item) => self.crew_enter(),
            (Tab::Context, Hit::Jump(event)) => self.jump_to_event(event),
            _ => {}
        }
    }

    fn text_mouse(&mut self, mouse: MouseEvent) {
        let area = |wanted: Click| self.clicks.iter().rfind(|(_, click)| *click == wanted).map(|(area, _)| *area);
        let (field, composer) = (area(Click::Field(PROMPT)), area(Click::Focus(Focus::Composer)));
        let forward = |text: &mut TextArea, state, area| {
            text.handle_mouse(mouse, area, state);
            text.take_clipboard()
        };
        let copied = match (&mut self.form, &mut self.open) {
            (Some(form), None) => field.and_then(|area| forward(&mut form.prompt, form.prompt_state, area)),
            (_, Some(open)) => composer.and_then(|area| forward(&mut open.draft, open.draft_state, area)),
            _ => None,
        };
        if let Some(text) = copied.filter(|text| !text.is_empty()) {
            self.copy(text);
        }
    }

    fn press(&mut self, mouse: MouseEvent) {
        let point = (mouse.column, mouse.row);
        let click = self.clicks.iter().rfind(|(area, _)| area.contains(point.into())).map(|(_, click)| click.clone());
        if self.modal.is_some() && !matches!(click, Some(Click::Choice(_) | Click::Ship(_) | Click::Submit)) {
            self.modal = None;
            return;
        }
        match click {
            Some(Click::Run(action)) => self.run(action),
            Some(Click::Step(event)) => self.jump_to_event(event),
            Some(Click::Choice(index)) => {
                if let Some(Modal::Pick(picker)) = &mut self.modal {
                    picker.cursor = index;
                    let action = picker.chosen();
                    self.modal = None;
                    if let Some(action) = action {
                        self.run(action);
                    }
                } else if let Some(Modal::Folder(_)) = &self.modal {
                    self.folder_complete(Some(index));
                } else if let Some(Modal::Accounts(accounts)) = &mut self.modal {
                    if accounts.open.is_some() {
                        accounts.option = index
                    } else {
                        accounts.cursor = index
                    }
                    self.accounts_enter();
                }
            }
            Some(Click::Gate(option)) => self.gate_option(option),
            Some(Click::Ship(button)) => self.press_ship(Some(button)),
            Some(Click::Command(index)) => self.use_command(index),
            Some(Click::Turn(item)) => {
                if let Some(open) = &mut self.open {
                    open.pane.jump(&mut open.transcript, item);
                }
            }
            Some(Click::Field(field)) => {
                self.focus = Focus::Composer;
                if let Some(form) = &mut self.form {
                    form.focus = field;
                }
                if field == PROMPT { self.text_mouse(mouse) } else { self.pick_field(field) }
            }
            Some(Click::Submit) => {}
            Some(Click::Focus(Focus::Output)) => {
                self.focus = Focus::Output;
                self.drag = true;
                if let Some((pane, _)) = self.pane()
                    && let Some(point) = pane.hit(mouse.column, mouse.row)
                {
                    pane.selection = Some((point, point));
                }
            }
            Some(Click::Focus(focus)) => {
                self.focus = focus;
                if focus == Focus::Composer {
                    self.text_mouse(mouse);
                }
            }
            None => {}
        }
    }
}
