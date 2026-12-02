fn main() {
    println!("cargo:rerun-if-env-changed=DUCHIES_STEAM_APP_ID");
    println!("cargo:rerun-if-env-changed=DUCHIES_STEAM_DEVELOPMENT");
    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    let development = std::env::var("DUCHIES_STEAM_DEVELOPMENT").as_deref() == Ok("1");
    let app_id = std::env::var("DUCHIES_STEAM_APP_ID")
        .ok()
        .or_else(|| (release && !development).then(|| "5780120".into()));
    if let Some(app_id) = app_id {
        assert!(
            app_id.parse::<u32>().is_ok_and(|id| id != 0 && id != 480),
            "DUCHIES_STEAM_APP_ID must be the game's own Steam App ID"
        );
        println!("cargo:rustc-env=DUCHIES_RELEASE_STEAM_ID={app_id}");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let dll = "steam/steam_api64.dll";
        println!("cargo:rerun-if-changed={dll}");
        let out_dir = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let profile_dir = out_dir.ancestors().nth(3).expect("Cargo profile directory");
        std::fs::copy(dll, profile_dir.join("steam_api64.dll"))
            .expect("failed to stage the Steamworks runtime next to the Windows executable");
    }

    let commands = tauri_build::AppManifest::new().commands(&[
        "get_settings",
        "sync_achievements",
        "load_player_data",
        "save_player_data",
        "set_graphics",
        "set_fullscreen",
        "close_game",
        "steam_status",
        "open_steam_overlay",
        "list_mods",
        "restore_workshop_mods",
        "read_mod_model",
        "read_mod_asset",
        "open_mods_folder",
        "open_workshop",
        "workshop_project",
        "workshop_projects",
        "publish_workshop_mod",
        "open_workshop_item",
        "open_workshop_agreement",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("failed to configure the Tauri build");
}
