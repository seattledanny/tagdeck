mod id3_flush;
mod scanner;
mod serato_markers;
mod serato_sessions;
mod serato_db;
mod history_import;
mod library_backup;
mod serato_init;
mod drive_ops;
mod drive_inspect;
mod file_ops;
mod legacy_migration;
mod library_cache;
mod serato_history_export;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            id3_flush::flush_pending_edits,
            scanner::scan_drive,
            scanner::cancel_scan,
            scanner::remove_folder,
            scanner::init_drive_library,
            drive_inspect::inspect_directory,
            history_import::import_serato_history_csv,
            serato_sessions::import_serato_sessions,
            serato_db::populate_serato_sql,
            serato_db::discover_serato_libraries,
            library_backup::backup_library,
            library_backup::list_library_backups,
            serato_init::init_serato_drive,
            drive_ops::clone_drive,
            drive_ops::sync_drives,
            file_ops::rename_files,
            file_ops::reveal_in_finder,
            file_ops::open_url,
            legacy_migration::inspect_legacy_library,
            legacy_migration::migrate_legacy_library,
            library_cache::cache_active_library_db,
            library_cache::cached_library_db_path,
            serato_history_export::import_serato_history_export,
            serato_history_export::discover_serato_history_export,
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
