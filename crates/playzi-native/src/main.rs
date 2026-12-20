#[cfg(windows)]
mod catalog;
#[cfg(windows)]
mod media;
#[cfg(windows)]
mod ui;

#[cfg(windows)]
fn main() -> iced::Result {
    ui::run()
}

#[cfg(not(windows))]
fn main() {
    eprintln!("El piloto de Playzi nativo requiere Windows.");
}
