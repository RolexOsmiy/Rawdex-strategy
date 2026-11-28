fn main() {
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
        "set_graphics",
        "set_fullscreen",
        "close_game",
        "steam_status",
        "open_steam_overlay",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("failed to configure the Tauri build");
}
