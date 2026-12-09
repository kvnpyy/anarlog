use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_specta::Event;

use crate::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum TalkTrackKind {
    Intro,
    Tip,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TalkTrackState {
    pub kind: TalkTrackKind,
    pub cue: String,
    pub line: String,
    pub enabled: bool,
}

pub const WINDOW_LABEL: &str = "talk-track";

const TIP_WIDTH: f64 = 232.0;
const TIP_HEIGHT: f64 = 86.0;
const INTRO_WIDTH: f64 = 248.0;
const INTRO_HEIGHT: f64 = 116.0;
// Matches the recording pill's visible edge, not its window frame.
// The pill window sits 8pt from the work area, and the glass is inset another 4pt.
const PILL_SCREEN_MARGIN: f64 = 8.0;
const PILL_INSET: f64 = 4.0;
const PILL_HEIGHT: f64 = 38.0;
const PILL_HOVER_RESERVED: f64 = 21.0;
const STACK_GAP: f64 = 6.0;
const PILL_WINDOW_HEIGHT: f64 = PILL_HEIGHT + PILL_HOVER_RESERVED + PILL_INSET * 2.0;
const RIGHT_INSET: f64 = PILL_SCREEN_MARGIN + PILL_INSET;
const TOP_OFFSET: f64 = PILL_SCREEN_MARGIN + PILL_WINDOW_HEIGHT - PILL_INSET + STACK_GAP;

pub fn set_app_handle(app: tauri::AppHandle<tauri::Wry>) {
    let _ = APP.set(app);
}

pub fn show() -> Result<(), Error> {
    let app = app()?;
    let window = ensure_window(&app)?;
    let kind = current_state()
        .map(|state| state.kind)
        .unwrap_or(TalkTrackKind::Intro);
    place_top_right(&window, kind)?;
    window.show()?;
    crate::window::exclude_from_capture(&window);
    Ok(())
}

pub fn hide() -> Result<(), Error> {
    if let Ok(app) = app()
        && let Some(window) = app.get_webview_window(WINDOW_LABEL)
    {
        window.hide()?;
    }
    if let Ok(mut state) = LAST_STATE.lock() {
        *state = None;
    }
    Ok(())
}

pub fn update(state: TalkTrackState) -> Result<(), Error> {
    if let Ok(mut last) = LAST_STATE.lock() {
        *last = Some(state.clone());
    }
    let app = app()?;
    let window = ensure_window(&app)?;
    place_top_right(&window, state.kind)?;
    let _ = crate::events::TalkTrackOverlayState { state }.emit(app);
    if !window.is_visible().unwrap_or(false) {
        window.show()?;
        crate::window::exclude_from_capture(&window);
    }
    Ok(())
}

static APP: std::sync::OnceLock<tauri::AppHandle<tauri::Wry>> = std::sync::OnceLock::new();
static LAST_STATE: std::sync::Mutex<Option<TalkTrackState>> = std::sync::Mutex::new(None);

pub fn current_state() -> Option<TalkTrackState> {
    LAST_STATE.lock().ok().and_then(|state| state.clone())
}

fn app() -> Result<&'static tauri::AppHandle<tauri::Wry>, Error> {
    APP.get()
        .ok_or_else(|| Error::PanelError("talk track window is not ready".to_string()))
}

fn ensure_window(
    app: &tauri::AppHandle<tauri::Wry>,
) -> Result<tauri::WebviewWindow<tauri::Wry>, Error> {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        return Ok(window);
    }

    let builder = tauri::WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        tauri::WebviewUrl::App("app/talk-track".into()),
    )
    .title(crate::window::product_window_title(app))
    .inner_size(INTRO_WIDTH, INTRO_HEIGHT)
    .visible(false)
    .focused(false)
    .decorations(false)
    .shadow(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .closable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible_on_all_workspaces(true)
    .content_protected(true)
    .background_color(tauri::window::Color(0, 0, 0, 0));
    #[cfg(any(not(target_os = "macos"), feature = "macos-private-api"))]
    let builder = builder.transparent(true);
    let window = builder.disable_drag_drop_handler().build()?;
    crate::window::exclude_from_capture(&window);
    Ok(window)
}

fn aligned_origin(work_x: f64, work_y: f64, work_width: f64, window_width: f64) -> (f64, f64) {
    (
        work_x + work_width - window_width - RIGHT_INSET,
        work_y + TOP_OFFSET,
    )
}

fn window_size(kind: TalkTrackKind) -> (f64, f64) {
    match kind {
        TalkTrackKind::Intro => (INTRO_WIDTH, INTRO_HEIGHT),
        TalkTrackKind::Tip => (TIP_WIDTH, TIP_HEIGHT),
    }
}

fn place_top_right(
    window: &tauri::WebviewWindow<tauri::Wry>,
    kind: TalkTrackKind,
) -> Result<(), Error> {
    let (width, height) = window_size(kind);
    window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(width, height)))?;
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.app_handle().primary_monitor().ok().flatten())
        .ok_or(Error::MonitorNotFound)?;
    let scale = monitor.scale_factor();
    let work_area = monitor.work_area();
    let origin = work_area.position.to_logical::<f64>(scale);
    let size = work_area.size.to_logical::<f64>(scale);
    let (x, y) = aligned_origin(origin.x, origin.y, size.width, width);
    window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{aligned_origin, PILL_HEIGHT, PILL_INSET, PILL_SCREEN_MARGIN, STACK_GAP};

    #[test]
    fn shares_the_recording_pills_right_edge_and_sits_just_below_it() {
        let work_x = 0.0;
        let work_y = 0.0;
        let work_width = 1440.0;
        let note_width = 232.0;
        let (x, y) = aligned_origin(work_x, work_y, work_width, note_width);

        let pill_right = work_x + work_width - PILL_SCREEN_MARGIN - PILL_INSET;
        let note_right = x + note_width;
        assert_eq!(note_right, pill_right);

        let pill_bottom = PILL_SCREEN_MARGIN
            + (PILL_HEIGHT + 21.0 + PILL_INSET * 2.0)
            - PILL_INSET;
        assert_eq!(y, pill_bottom + STACK_GAP);
    }
}
