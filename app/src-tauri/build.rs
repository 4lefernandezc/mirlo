fn main() {
    // The app manifest generates `allow-<command>` permissions for the
    // commands exposed to the injected bridge. They are referenced by the
    // `main-capability` in capabilities/main.json, which is what grants the
    // remote player page access to this reviewed surface (docs/architecture.md).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_config",
            "manage_settings",
            "manage_storage",
            "manage_library",
            "open_music_link",
            "palette_action",
            "restore_session",
            "get_player_config",
            "set_plugin_config",
            "lyrics_timing",
            "reset_plugin",
            "set_session_mode",
            "get_plugin_manifest",
            "get_settings_locale",
            "get_settings_runtime",
            "inspect_extensions",
            "show_guide",
            "update_action",
            "patch_settings",
            "get_sleep_timer",
            "set_sleep_timer",
            "report_player_state",
            "reload_player",
            "open_settings",
            "restart_app",
        ]),
    ))
    .expect("failed to run tauri-build");
}
