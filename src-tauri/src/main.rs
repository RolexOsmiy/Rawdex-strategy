#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State, WebviewWindow, WebviewWindowBuilder};

mod achievements;
#[cfg(windows)]
mod desktop_webview;
mod mods;
mod player_data;
use player_data::{DataFile, PlayerData};
mod steam;
mod storage;
mod workshop_publish;

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Settings {
    fullscreen: bool,
    render_scale: f32,
    msaa: bool,
    fps_counter: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            fullscreen: true,
            render_scale: 1.0,
            msaa: true,
            fps_counter: false,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphicsPatch {
    render_scale: Option<f32>,
    msaa: Option<bool>,
    fps_counter: Option<bool>,
}

struct SettingsFile {
    settings: Mutex<Settings>,
    player_data: Arc<PlayerData>,
}

impl SettingsFile {
    fn load(path: PathBuf, player_data: Arc<PlayerData>) -> Self {
        let saved = player_data
            .load(DataFile::Window)
            .ok()
            .flatten()
            .and_then(|data| serde_json::from_str(&data).ok());
        let migrate = saved.is_none();
        let settings = saved
            .or_else(|| {
                fs::read(&path)
                    .ok()
                    .and_then(|data| serde_json::from_slice(&data).ok())
            })
            .unwrap_or_default();
        let file = Self {
            settings: Mutex::new(settings),
            player_data,
        };
        if migrate {
            if let Err(error) = file.update(|_| {}) {
                eprintln!("Не удалось перенести настройки окна: {error}");
            }
        }
        file
    }

    fn update(&self, apply: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut current = self.settings.lock().map_err(|error| error.to_string())?;
        let mut next = current.clone();
        apply(&mut next);
        let data = serde_json::to_string(&next).map_err(|error| error.to_string())?;
        self.player_data
            .save(DataFile::Window, data)
            .map_err(|error| error.to_string())?;
        *current = next;
        Ok(())
    }
}

#[tauri::command]
fn get_settings(state: State<SettingsFile>) -> Result<Settings, String> {
    state
        .settings
        .lock()
        .map(|settings| settings.clone())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn set_graphics(patch: GraphicsPatch, state: State<SettingsFile>) -> Result<(), String> {
    state.update(|settings| {
        if let Some(scale @ (0.5 | 0.75 | 1.0)) = patch.render_scale {
            settings.render_scale = scale;
        }
        if let Some(msaa) = patch.msaa {
            settings.msaa = msaa;
        }
        if let Some(fps_counter) = patch.fps_counter {
            settings.fps_counter = fps_counter;
        }
    })
}

#[tauri::command]
fn set_fullscreen(
    window: WebviewWindow,
    on: bool,
    state: State<SettingsFile>,
) -> Result<bool, String> {
    window
        .set_fullscreen(on)
        .map_err(|error| error.to_string())?;
    if let Err(error) = state.update(|settings| settings.fullscreen = on) {
        eprintln!("Не удалось сохранить полноэкранный режим: {error}");
    }
    Ok(on)
}

#[tauri::command]
fn close_game(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|error| error.to_string())
}

fn main() {
    #[cfg(windows)]
    let Some(steam_client) = steam::start() else {
        return;
    };
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    #[cfg(windows)]
    let builder = steam::configure(builder, steam_client.clone());

    builder
        .invoke_handler(tauri::generate_handler![
            get_settings,
            achievements::sync_achievements,
            player_data::load_player_data,
            player_data::save_player_data,
            set_graphics,
            set_fullscreen,
            close_game,
            steam::steam_status,
            steam::open_steam_overlay,
            mods::list_mods,
            mods::restore_workshop_mods,
            mods::read_mod_model,
            mods::read_mod_asset,
            mods::open_mods_folder,
            steam::open_workshop,
            workshop_publish::workshop_project,
            workshop_publish::workshop_projects,
            workshop_publish::publish_workshop_mod,
            workshop_publish::open_workshop_item,
            workshop_publish::open_workshop_agreement
        ])
        .setup(move |app| {
            let storage = storage::GameStorage::open(app.handle())?;
            let profile = storage.webview();
            #[cfg(windows)]
            app.manage(achievements::Achievements::load(
                steam_client.clone(),
                &storage.root,
            ));
            let player_data = Arc::new(PlayerData::new(
                &storage.root,
                #[cfg(windows)]
                steam_client,
            ));
            let settings_path = storage.settings();
            let settings = SettingsFile::load(settings_path, player_data.clone());
            let session = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default();
            let startup_data = serde_json::json!({
                "session": session.as_nanos().to_string(),
                "preferences": player_data.load(DataFile::Preferences).ok().flatten(),
                "language": player_data.load(DataFile::Language).ok().flatten(),
                "mods": player_data.load(DataFile::Mods).ok().flatten(),
            });
            app.manage(player_data);
            let fullscreen = settings.settings.lock().unwrap().fullscreen;
            app.manage(storage);
            app.manage(settings);

            let window = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .fullscreen(fullscreen)
                .data_directory(profile)
                .devtools(false)
                .on_navigation(|url| {
                    matches!(
                        (url.scheme(), url.host_str()),
                        ("https", Some("tauri.localhost")) | ("tauri", Some("localhost"))
                    ) && matches!(url.path(), "/" | "/index.html")
                })
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .initialization_script(format!("window.nativePlayerData = {startup_data};"))
                .initialization_script(include_str!("native-settings.js"))
                .initialization_script(include_str!("desktop-input.js"))
                .build()?;

            #[cfg(windows)]
            window.with_webview(|webview| {
                if let Err(error) = desktop_webview::configure(webview) {
                    eprintln!("Не удалось применить настройки игрового окна: {error}");
                }
            })?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("не удалось запустить Duchies & Crowns");
}
