use serde::Serialize;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamStatus {
    app_id: Option<u32>,
    connected: bool,
    overlay_enabled: bool,
    overlay_surface_ready: bool,
    overlay_surface_error: Option<String>,
    overlay_active: bool,
    initialization_error: Option<String>,
}

#[tauri::command]
pub fn steam_status(app: tauri::AppHandle) -> SteamStatus {
    #[cfg(windows)]
    return windows::status(&app);
    #[cfg(not(windows))]
    {
        let _ = app;
        SteamStatus::default()
    }
}

#[tauri::command]
pub fn open_steam_overlay(app: tauri::AppHandle) {
    #[cfg(windows)]
    windows::open_overlay(&app);
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
pub use windows::configure;

#[cfg(windows)]
mod windows {
    use super::SteamStatus;
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Arc,
        },
        time::Duration,
    };
    use steamworks::{AppId, Client, GameOverlayActivated};
    use tauri::{AppHandle, Manager, Wry};
    use tauri_plugin_steam_overlay_surface as overlay;

    const SPACEWAR: AppId = AppId(480);

    struct SteamSession {
        client: Client,
        active: Arc<AtomicBool>,
        _stop_pump: mpsc::Sender<()>,
    }

    pub fn configure(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
        let test_mode = std::env::args_os().any(|arg| arg == "--steam-test");
        let client = if test_mode {
            Client::init_app(SPACEWAR)
        } else {
            Client::init()
        };
        let client = match client {
            Ok(client) => client,
            Err(error) => {
                return builder.manage(SteamStatus {
                    initialization_error: test_mode.then(|| error.to_string()),
                    ..SteamStatus::default()
                })
            }
        };

        builder.plugin(overlay::init()).plugin(
            tauri::plugin::Builder::<Wry>::new("steamworks")
                .js_init_script(include_str!("steam-shortcut.js"))
                .setup(move |app, _| {
                    let active = Arc::new(AtomicBool::new(false));
                    let overlay_active = Arc::clone(&active);
                    let app_handle = app.clone();
                    let callback = client.register_callback(move |event: GameOverlayActivated| {
                        overlay::on_overlay_activated(&app_handle, event.active);
                        overlay_active.store(event.active, Ordering::Relaxed);
                    });
                    let (stop_pump, stop) = mpsc::channel();
                    let callback_client = client.clone();
                    std::thread::Builder::new()
                        .name("steam-callbacks".into())
                        .spawn(move || {
                            let _callback = callback;
                            while let Err(mpsc::RecvTimeoutError::Timeout) =
                                stop.recv_timeout(Duration::from_millis(16))
                            {
                                callback_client.run_callbacks();
                            }
                        })?;
                    app.manage(SteamSession {
                        client,
                        active,
                        _stop_pump: stop_pump,
                    });
                    Ok(())
                })
                .build(),
        )
    }

    pub fn status(app: &AppHandle) -> SteamStatus {
        if let Some(session) = app.try_state::<SteamSession>() {
            let utils = session.client.utils();
            return SteamStatus {
                app_id: Some(utils.app_id().0),
                connected: session.client.user().logged_on(),
                overlay_enabled: utils.is_overlay_enabled(),
                overlay_surface_ready: overlay::surface_active(),
                overlay_surface_error: overlay::surface_error(),
                overlay_active: session.active.load(Ordering::Relaxed),
                ..SteamStatus::default()
            };
        }
        app.try_state::<SteamStatus>()
            .map(|state| SteamStatus {
                initialization_error: state.initialization_error.clone(),
                ..SteamStatus::default()
            })
            .unwrap_or_default()
    }

    pub fn open_overlay(app: &AppHandle) {
        if let Some(session) = app.try_state::<SteamSession>() {
            if !session.active.load(Ordering::Relaxed)
                && overlay::surface_active()
                && session.client.utils().is_overlay_enabled()
            {
                session.client.friends().activate_game_overlay("");
            }
        }
    }
}
