use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::Instant;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum EntryKind {
    User,
    Agent,
    System,
    Error,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: u64,
    kind: EntryKind,
    content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    title: String,
    entries: Vec<Entry>,
    history: Vec<String>,
    fullscreen: bool,
}

struct AppState {
    title: String,
    entries: Vec<Entry>,
    history: Vec<String>,
    next_id: u64,
    started: Instant,
    timing: bool,
    reopen_started: Option<Instant>,
}

fn fake_entries(count: usize) -> Vec<Entry> {
    let mut entries = Vec::with_capacity(count);
    for i in 0..count {
        let kind = match i % 4 {
            0 => EntryKind::User,
            1 => EntryKind::Agent,
            2 => EntryKind::System,
            _ => EntryKind::Error,
        };
        let content = if i % 37 == 5 {
            format!("line {i} one\nline {i} two\nline {i} three")
        } else if i % 53 == 9 {
            format!(
                "long wrapped line {i} {}",
                "the quick brown fox jumps over the lazy dog ".repeat(4)
            )
        } else {
            match kind {
                EntryKind::User => format!("user line {i}"),
                EntryKind::Agent => format!("agent reply {i} · something short"),
                EntryKind::System => format!("system note {i}"),
                EntryKind::Error => format!("error line {i}"),
            }
        };
        entries.push(Entry {
            id: (i as u64) + 1,
            kind,
            content,
        });
    }
    entries
}

#[tauri::command]
fn snapshot(
    state: tauri::State<'_, Mutex<AppState>>,
    window: tauri::WebviewWindow,
) -> Result<Snapshot, String> {
    let state = state.lock().map_err(|_| "state poisoned".to_string())?;
    Ok(Snapshot {
        title: state.title.clone(),
        entries: state.entries.clone(),
        history: state.history.clone(),
        fullscreen: window.is_fullscreen().unwrap_or(false),
    })
}

#[tauri::command]
fn submit_input(
    app: tauri::AppHandle,
    state: tauri::State<'_, Mutex<AppState>>,
    text: String,
) -> Result<(), String> {
    let (entry, history) = {
        let mut state = state.lock().map_err(|_| "state poisoned".to_string())?;
        let id = state.next_id;
        state.next_id += 1;
        let entry = Entry {
            id,
            kind: EntryKind::User,
            content: text.clone(),
        };
        state.entries.push(entry.clone());
        if state.history.last().map(|last| last != &text).unwrap_or(true) {
            state.history.push(text);
        }
        (entry, state.history.clone())
    };
    app.emit("entry-added", &entry)
        .map_err(|error| error.to_string())?;
    app.emit("history-updated", &history)
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn clear_view(app: tauri::AppHandle, state: tauri::State<'_, Mutex<AppState>>) -> Result<(), String> {
    {
        let mut state = state.lock().map_err(|_| "state poisoned".to_string())?;
        state.entries.clear();
    }
    app.emit("view-cleared", ())
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn hide_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
fn frontend_ready(
    app: tauri::AppHandle,
    state: tauri::State<'_, Mutex<AppState>>,
    stage: String,
    render_ms: f64,
) -> Result<(), String> {
    let (timing, total_ms) = {
        let state = state.lock().map_err(|_| "state poisoned".to_string())?;
        (state.timing, state.started.elapsed().as_secs_f64() * 1000.0)
    };
    if timing {
        eprintln!("PLATO_READY stage={stage} total_ms={total_ms:.1} render_ms={render_ms:.1}");
    }
    // Test-only switch: hide shortly after the prompt is focused so reopen
    // timing can be measured without synthetic keyboard events.
    if stage == "focus" {
        if let Some(ms) = std::env::var("PLATO_TEST_HIDE_MS")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
        {
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(ms));
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            });
        }
    }
    Ok(())
}

#[tauri::command]
fn frontend_focused(state: tauri::State<'_, Mutex<AppState>>) -> Result<(), String> {
    let mut state = state.lock().map_err(|_| "state poisoned".to_string())?;
    if let Some(started) = state.reopen_started.take() {
        if state.timing {
            eprintln!(
                "PLATO_REOPEN total_ms={:.1}",
                started.elapsed().as_secs_f64() * 1000.0
            );
        }
    }
    Ok(())
}

fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let app_menu = Submenu::with_items(
        app,
        "plato",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let hide_window = MenuItem::with_id(app, "hide-window", "Hide Window", true, Some("CmdOrCtrl+W"))?;
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &hide_window,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;

    Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu])
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started = Instant::now();
    let timing = std::env::var_os("PLATO_TIMING").is_some();
    let fake_count = std::env::var("PLATO_FAKE_ENTRIES")
        .ok()
        .and_then(|value| value.parse::<usize>().ok());

    let (entries, next_id) = match fake_count {
        Some(count) => {
            let entries = fake_entries(count);
            let next_id = entries.len() as u64 + 1;
            (entries, next_id)
        }
        None => (Vec::new(), 1),
    };

    let state = AppState {
        title: "new session".to_string(),
        entries,
        history: Vec::new(),
        next_id,
        started,
        timing,
        reopen_started: None,
    };

    let app = tauri::Builder::default()
        .manage(Mutex::new(state))
        .menu(move |app| {
            let menu = build_menu(app);
            if timing {
                eprintln!(
                    "PLATO_BOOT menu_ready_ms={:.1}",
                    started.elapsed().as_secs_f64() * 1000.0
                );
            }
            menu
        })
        .setup(move |_app| {
            if timing {
                eprintln!(
                    "PLATO_BOOT setup_ms={:.1}",
                    started.elapsed().as_secs_f64() * 1000.0
                );
            }
            Ok(())
        })
        .on_page_load(move |_webview, payload| {
            if timing {
                let event = match payload.event() {
                    tauri::webview::PageLoadEvent::Started => "started",
                    tauri::webview::PageLoadEvent::Finished => "finished",
                };
                eprintln!(
                    "PLATO_BOOT page_{event}_ms={:.1}",
                    started.elapsed().as_secs_f64() * 1000.0
                );
            }
        })
        .on_menu_event(|app, event| {
            if event.id() == "hide-window" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Resized(_) => {
                let fullscreen = window.is_fullscreen().unwrap_or(false);
                let _ = window.emit("window-state", fullscreen);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            submit_input,
            clear_view,
            hide_window,
            frontend_ready,
            frontend_focused
        ])
        .build(tauri::generate_context!())
        .expect("error while building plato");

    app.run(|app_handle, event| match event {
        RunEvent::Reopen { .. } => {
            if let Some(state) = app_handle.try_state::<Mutex<AppState>>() {
                if let Ok(mut state) = state.lock() {
                    state.reopen_started = Some(Instant::now());
                }
            }
            show_main_window(app_handle);
        }
        _ => {}
    });
}
