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

#[tauri::command]
pub fn open_workshop(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    return windows::open_workshop(&app);
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Steam Workshop is unavailable".into())
    }
}

#[cfg(windows)]
pub use windows::{configure, start, workshop_client, workshop_items};

#[cfg(not(windows))]
pub fn workshop_items(_: &tauri::AppHandle) -> Option<Vec<(u64, Option<std::path::PathBuf>)>> {
    None
}

#[cfg(windows)]
mod windows {
    use super::SteamStatus;
    use std::{
        iter::once,
        ptr::null,
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc, Arc, Mutex,
        },
        thread,
        time::{Duration, Instant},
    };
    use steamworks::{AppId, Client, GameOverlayActivated};
    use tauri::{AppHandle, Manager, Wry};
    use tauri_plugin_steam_overlay_surface as overlay;
    use windows_sys::Win32::UI::{
        Shell::ShellExecuteW,
        WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK, SW_SHOWNORMAL},
    };

    const SPACEWAR: AppId = AppId(480);

    struct SteamSession {
        client: Client,
        active: Arc<AtomicBool>,
        last_overlay_close: Arc<Mutex<Option<Instant>>>,
        _stop_pump: mpsc::Sender<()>,
    }

    pub fn start() -> Option<Client> {
        match connect() {
            Ok(client) => client,
            Err(error) => {
                let title: Vec<_> = "Duchies & Crowns".encode_utf16().chain(once(0)).collect();
                let text: Vec<_> = format!(
                    "Не удалось подключиться к Steam. Запустите клиент Steam и откройте игру снова.\n\n{error}"
                ).encode_utf16().chain(once(0)).collect();
                unsafe {
                    MessageBoxW(
                        std::ptr::null_mut(),
                        text.as_ptr(),
                        title.as_ptr(),
                        MB_ICONERROR | MB_OK,
                    );
                }
                None
            }
        }
    }

    fn connect() -> Result<Option<Client>, String> {
        let steam_supplied_id = std::env::var("SteamAppId")
            .ok()
            .and_then(|value| value.parse::<u32>().ok())
            .filter(|&id| id != 0);
        if let Some(app_id) = option_env!("DUCHIES_RELEASE_STEAM_ID") {
            let app_id = AppId(app_id.parse().expect("App ID validated at build time"));
            let installed_in_library = std::env::current_exe().is_ok_and(|exe| {
                exe.ancestors().any(|path| {
                    path.file_name()
                        .is_some_and(|name| name.eq_ignore_ascii_case("common"))
                        && path
                            .parent()
                            .and_then(|p| p.file_name())
                            .is_some_and(|name| name.eq_ignore_ascii_case("steamapps"))
                })
            });
            if installed_in_library && steamworks::restart_app_if_necessary(app_id) {
                return Ok(None);
            }
            let client = if steam_supplied_id.is_some() {
                Client::init().map_err(|error| error.to_string())?
            } else {
                connect_local(app_id)?
            };
            if client.utils().app_id() != app_id {
                return Err(
                    "Steam передал другой App ID. Откройте игру из её библиотеки Steam.".into(),
                );
            }
            return Ok(Some(client));
        }

        // A depot launched by Steam already has an identity. Double-clicking
        // a local QA build instead uses Valve's shared Spacewar test ID.
        if steam_supplied_id.is_some() {
            return Client::init().map(Some).map_err(|error| error.to_string());
        }
        connect_local(SPACEWAR).map(Some)
    }

    fn connect_local(app_id: AppId) -> Result<Client, String> {
        let initial_error = match Client::init_app(app_id) {
            Ok(client) => return Ok(client),
            Err(error) => error,
        };

        let url: Vec<_> = "steam://open/main".encode_utf16().chain(once(0)).collect();
        let started = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                null(),
                url.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        if started as isize <= 32 {
            return Err(initial_error.to_string());
        }
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            thread::sleep(Duration::from_millis(750));
            match Client::init_app(app_id) {
                Ok(client) => return Ok(client),
                Err(error) if Instant::now() >= deadline => return Err(error.to_string()),
                Err(_) => {}
            }
        }
    }

    pub fn configure(builder: tauri::Builder<Wry>, client: Client) -> tauri::Builder<Wry> {
        builder.plugin(overlay::init()).plugin(
            tauri::plugin::Builder::<Wry>::new("steamworks")
                .setup(move |app, _| {
                    let active = Arc::new(AtomicBool::new(false));
                    let overlay_active = Arc::clone(&active);
                    let last_overlay_close = Arc::new(Mutex::new(None));
                    let overlay_close = Arc::clone(&last_overlay_close);
                    let app_handle = app.clone();
                    let callback = client.register_callback(move |event: GameOverlayActivated| {
                        if !event.active {
                            if let Ok(mut closed) = overlay_close.lock() {
                                *closed = Some(Instant::now());
                            }
                        }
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
                        last_overlay_close,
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
            };
        }
        SteamStatus::default()
    }

    pub fn open_overlay(app: &AppHandle) {
        if let Some(session) = app.try_state::<SteamSession>() {
            // The closing keypress can reach WebView2 again during the native
            // overlay's focus handoff, even if Chromium marks it non-repeating.
            let just_closed = session.last_overlay_close.lock().is_ok_and(|closed| {
                closed.is_some_and(|time| time.elapsed() < Duration::from_millis(600))
            });
            if !session.active.load(Ordering::Relaxed)
                && !just_closed
                && overlay::surface_active()
                && session.client.utils().is_overlay_enabled()
            {
                session.client.friends().activate_game_overlay("");
            }
        }
    }

    fn workshop_session(app: &AppHandle) -> Option<tauri::State<'_, SteamSession>> {
        let session = app.try_state::<SteamSession>()?;
        (session.client.utils().app_id() != SPACEWAR).then_some(session)
    }

    pub fn workshop_client(app: &AppHandle) -> Option<Client> {
        workshop_session(app).map(|session| session.client.clone())
    }

    pub fn workshop_items(app: &AppHandle) -> Option<Vec<(u64, Option<std::path::PathBuf>)>> {
        use steamworks::ItemState;
        let session = workshop_session(app)?;
        let ugc = session.client.ugc();
        let busy = ItemState::DOWNLOADING | ItemState::DOWNLOAD_PENDING | ItemState::NEEDS_UPDATE;
        Some(
            ugc.subscribed_items(false)
                .into_iter()
                .take(256)
                .map(|id| {
                    let state = ugc.item_state(id);
                    let path = if state.contains(ItemState::INSTALLED)
                        && !state.intersects(busy | ItemState::LEGACY_ITEM)
                    {
                        ugc.item_install_info(id).map(|info| info.folder.into())
                    } else {
                        None
                    };
                    (id.0, path)
                })
                .collect(),
        )
    }

    pub fn open_workshop(app: &AppHandle) -> Result<(), String> {
        let session = workshop_session(app).ok_or("Steam Workshop is unavailable")?;
        let url = format!(
            "steam://url/SteamWorkshopPage/{}",
            session.client.utils().app_id().0
        );
        std::process::Command::new("explorer.exe")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}
