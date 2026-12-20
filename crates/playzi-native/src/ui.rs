use crate::{
    catalog::{self, Card, PAGE, Section},
    media::{Backend, Ready, Session},
};
use iced::{
    Alignment, Color, Element, Fill, Font, Subscription, Task, Theme,
    widget::{
        button, column, container, horizontal_space, image, row, scrollable, slider, text,
        text_input,
    },
};
use std::{path::PathBuf, time::Duration};

const MUTED: Color = Color::from_rgb(0.62, 0.66, 0.74);
const ACCENT: Color = Color::from_rgb(0.58, 0.82, 1.);
const BOLD: Font = Font {
    weight: iced::font::Weight::Bold,
    ..Font::DEFAULT
};

pub fn run() -> iced::Result {
    iced::application("Playzi  /  Nativo", App::update, App::view)
        .theme(|_| Theme::TokyoNight)
        .window(iced::window::Settings {
            size: iced::Size::new(1280., 820.),
            min_size: Some(iced::Size::new(890., 600.)),
            ..Default::default()
        })
        .subscription(App::subscription)
        .run_with(App::start)
}

#[derive(Clone, Debug)]
enum Msg {
    Nav(Section),
    Page(usize),
    Search(String),
    Apply,
    Loaded(u64, Result<(usize, Vec<Card>), String>),
    Play(usize, bool),
    Prepared(u64, Result<Ready, String>),
    Tick,
    Toggle,
    Stop,
    Volume(f64),
    Seek(f64),
    Release,
    Exit,
}
struct App {
    data: PathBuf,
    section: Section,
    query: String,
    filter: String,
    page: usize,
    total: usize,
    cards: Vec<Card>,
    revision: u64,
    loading: bool,
    problem: Option<String>,
    backend: Backend,
    generation: u64,
    session: Option<Session>,
    title: String,
    notice: String,
    volume: f64,
    drag: Option<f64>,
    smoke: bool,
}
fn short(s: &str, n: usize) -> String {
    let mut iter = s.chars();
    let mut out = iter.by_ref().take(n).collect::<String>();
    if iter.next().is_some() {
        out.push('…')
    }
    out
}
fn clock(t: f64) -> String {
    let seconds = t.max(0.) as usize;
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

impl App {
    fn start() -> (Self, Task<Msg>) {
        let root = std::env::var_os("PLAYZI_ROOT")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../data-dev-desktop/bench")
            });
        let smoke = std::env::args().any(|a| a == "--smoke");
        let mut app = Self {
            data: root.join("data"),
            backend: Backend::new(root),
            section: Section::Home,
            query: String::new(),
            filter: String::new(),
            page: 0,
            total: 0,
            cards: vec![],
            revision: 0,
            loading: true,
            problem: None,
            generation: 0,
            session: None,
            title: String::new(),
            notice: String::new(),
            volume: 4.,
            drag: None,
            smoke,
        };
        let task = app.reload();
        let task = if smoke {
            Task::batch([
                task,
                Task::perform(
                    async { tokio::time::sleep(Duration::from_secs(18)).await },
                    |_| Msg::Exit,
                ),
            ])
        } else {
            task
        };
        (app, task)
    }
    fn reload(&mut self) -> Task<Msg> {
        self.revision += 1;
        let rev = self.revision;
        self.loading = true;
        self.cards.clear();
        self.problem = None;
        let (data, section, q, page) = (
            self.data.clone(),
            self.section,
            self.filter.clone(),
            self.page,
        );
        Task::perform(
            async move {
                tokio::task::spawn_blocking(move || catalog::page(&data, section, &q, page))
                    .await
                    .unwrap_or_else(|_| Err("No se pudo abrir la página.".into()))
            },
            move |r| Msg::Loaded(rev, r),
        )
    }
    fn subscription(&self) -> Subscription<Msg> {
        if self.session.is_some() {
            iced::time::every(Duration::from_millis(400)).map(|_| Msg::Tick)
        } else {
            Subscription::none()
        }
    }
    fn stop(&mut self) {
        self.generation += 1;
        self.session.take();
        self.title.clear();
        self.notice.clear();
        self.drag = None;
    }
    fn update(&mut self, msg: Msg) -> Task<Msg> {
        match msg {
            Msg::Nav(section) => {
                self.section = section;
                self.page = 0;
                self.query.clear();
                self.filter.clear();
                return self.reload();
            }
            Msg::Page(p) => {
                self.page = p;
                return self.reload();
            }
            Msg::Search(s) => self.query = s,
            Msg::Apply => {
                self.filter = self.query.clone();
                self.page = 0;
                return self.reload();
            }
            Msg::Loaded(id, result) if id == self.revision => {
                self.loading = false;
                match result {
                    Ok((total, cards)) => {
                        self.total = total;
                        self.cards = cards;
                        if self.smoke {
                            println!(
                                "P9 section={:?} page={} total={} visible={} covers={}",
                                self.section,
                                self.page,
                                total,
                                self.cards.len(),
                                self.cards.iter().filter(|c| c.cover.is_some()).count()
                            );
                        }
                    }
                    Err(e) => {
                        self.total = 0;
                        self.problem = Some(e);
                    }
                }
            }
            Msg::Play(index, music) => {
                let Some(item) = self.cards.get(index).map(|c| c.item.clone()) else {
                    return Task::none();
                };
                self.stop();
                let generation = self.generation;
                self.title = item.title;
                self.notice = "Preparando reproducción…".into();
                return Task::perform(
                    self.backend
                        .clone()
                        .prepare(item.url, music, item.quality, item.audio_lang),
                    move |r| Msg::Prepared(generation, r),
                );
            }
            Msg::Prepared(id, result) if id == self.generation => {
                match result.and_then(|ready| ready.play(self.volume)) {
                    Ok(session) => {
                        self.session = Some(session);
                        self.notice.clear()
                    }
                    Err(e) => {
                        self.stop();
                        self.notice = e;
                    }
                }
            }
            Msg::Tick => {
                if let Some(s) = &mut self.session {
                    match s.poll() {
                        Ok(true) => {}
                        Ok(false) => self.stop(),
                        Err(e) => {
                            self.stop();
                            self.notice = e
                        }
                    }
                }
            }
            Msg::Toggle => {
                if let Some(s) = &mut self.session {
                    s.pause()
                }
            }
            Msg::Volume(v) => {
                self.volume = v;
                if let Some(s) = &self.session {
                    s.volume(v)
                }
            }
            Msg::Seek(t) => self.drag = Some(t),
            Msg::Release => {
                if let (Some(s), Some(t)) = (&self.session, self.drag.take()) {
                    s.seek(t)
                }
            }
            Msg::Stop => self.stop(),
            Msg::Exit => return iced::exit(),
            _ => {}
        }
        Task::none()
    }
    fn tile(&self, index: usize, card: &Card) -> Element<'_, Msg> {
        let item = &card.item;
        let picture: Element<'_, Msg> = match &card.cover {
            Some(h) => image(h.clone())
                .width(Fill)
                .height(137)
                .content_fit(iced::ContentFit::Cover)
                .into(),
            None => container(
                text(
                    item.channel
                        .chars()
                        .take(2)
                        .collect::<String>()
                        .to_uppercase(),
                )
                .shaping(text::Shaping::Advanced)
                .size(34)
                .font(BOLD)
                .color(ACCENT),
            )
            .center_x(Fill)
            .center_y(137)
            .style(container::dark)
            .into(),
        };
        let music = self.section == Section::Music;
        let body = column![
            picture,
            text(short(&item.title, 26))
                .shaping(text::Shaping::Advanced)
                .color(Color::WHITE)
                .font(BOLD)
                .size(15)
                .height(22),
            row![
                text(short(&item.channel, 18))
                    .shaping(text::Shaping::Advanced)
                    .size(13)
                    .color(MUTED),
                horizontal_space(),
                text(item.duration.clone()).size(13).color(MUTED)
            ]
            .height(18),
            row![
                button(text(if music { "Escuchar" } else { "Ver video" }).size(13))
                    .on_press(Msg::Play(index, music))
                    .padding([6, 12]),
                button(text(if music { "Ver video" } else { "Solo audio" }).size(13))
                    .on_press(Msg::Play(index, !music))
                    .style(button::text)
                    .padding([6, 10])
            ]
            .spacing(4)
        ]
        .spacing(7);
        container(body)
            .width(Fill)
            .padding(10)
            .style(container::rounded_box)
            .into()
    }
    fn view(&self) -> Element<'_, Msg> {
        let mut nav = row![
            text("playzi").size(32).font(BOLD).color(ACCENT),
            horizontal_space()
        ]
        .align_y(Alignment::Center)
        .spacing(10);
        for section in Section::ALL {
            nav = nav.push(
                button(text(section.title()).size(15))
                    .padding([10, 16])
                    .style(if self.section == section {
                        button::primary
                    } else {
                        button::text
                    })
                    .on_press(Msg::Nav(section)),
            );
        }
        let bar = row![
            text(self.section.title()).size(26).font(BOLD),
            text(if self.total == 1 {
                "1 elemento".to_string()
            } else {
                format!("{} elementos", self.total)
            })
            .size(14)
            .color(MUTED),
            horizontal_space(),
            text_input("Buscar por título o canal", &self.query)
                .width(275)
                .padding(10)
                .on_input(Msg::Search)
                .on_submit(Msg::Apply),
            button("Buscar")
                .style(button::secondary)
                .padding(10)
                .on_press(Msg::Apply)
        ]
        .spacing(14)
        .align_y(Alignment::Center);
        let mut grid = column![].spacing(14);
        if self.loading {
            grid = grid.push(text("Cargando catálogo…").color(MUTED))
        } else if let Some(e) = &self.problem {
            grid = grid.push(text(e.as_str()))
        } else if self.cards.is_empty() {
            grid = grid.push(text("No hay resultados en esta sección.").color(MUTED))
        }
        for (line, chunk) in self.cards.chunks(4).enumerate() {
            let mut tiles = row![].spacing(14);
            for (i, card) in chunk.iter().enumerate() {
                tiles = tiles.push(self.tile(line * 4 + i, card))
            }
            for _ in chunk.len()..4 {
                tiles = tiles.push(horizontal_space())
            }
            grid = grid.push(tiles);
        }
        let pages = self.total.div_ceil(PAGE).max(1);
        let pagination = row![
            button("Anterior")
                .style(button::secondary)
                .on_press_maybe((!self.loading && self.page > 0).then(|| Msg::Page(self.page - 1))),
            text(format!("{} / {}", self.page + 1, pages)).size(14),
            button("Siguiente").style(button::secondary).on_press_maybe(
                (!self.loading && self.page + 1 < pages).then_some(Msg::Page(self.page + 1))
            ),
        ]
        .spacing(16)
        .align_y(Alignment::Center);
        let mut controls = row![].spacing(14).align_y(Alignment::Center);
        if let Some(s) = &self.session {
            let pos = self.drag.unwrap_or(s.position);
            controls = controls
                .push(button(if s.paused { "Continuar" } else { "Pausar" }).on_press(Msg::Toggle))
                .push(
                    text(short(&self.title, 26))
                        .shaping(text::Shaping::Advanced)
                        .size(14)
                        .width(210),
                )
                .push(text(clock(pos)).size(14))
                .push(slider(0.0..=s.duration.max(1.), pos, Msg::Seek).on_release(Msg::Release))
                .push(text(clock(s.duration)).size(14))
                .push(text("Vol.").size(14))
                .push(slider(0.0..=100., self.volume, Msg::Volume).width(95));
        } else {
            controls = controls
                .push(
                    text(if self.notice.is_empty() {
                        "Elige un video o una canción para empezar."
                    } else {
                        &self.notice
                    })
                    .size(15)
                    .color(MUTED),
                )
                .push(horizontal_space());
        }
        if !self.title.is_empty() {
            controls = controls.push(
                button("Detener")
                    .style(button::secondary)
                    .on_press(Msg::Stop),
            )
        }
        let footer = container(controls)
            .padding(15)
            .width(Fill)
            .style(container::rounded_box);
        container(
            column![
                nav,
                bar,
                scrollable(grid).height(Fill),
                container(pagination).center_x(Fill),
                footer
            ]
            .spacing(16),
        )
        .padding([18, 30])
        .into()
    }
}
