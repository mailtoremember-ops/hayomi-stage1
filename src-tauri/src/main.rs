// main.rs v5
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod close_guard;
mod commands;
mod crypto;
mod models;
mod vault;

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::Manager;

use commands::AppState;
use vault::Vault;

fn main() {
    let db_path = get_db_path();
    let vault = Vault::open(&db_path).expect("לא ניתן לפתוח את מסד הנתונים");

    let state = AppState { vault: Mutex::new(vault) };

    tauri::Builder::default()
        // חייב להיות ראשון: מונע הפעלה כפולה, ומקפיץ את החלון הקיים לקדמה
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(state)
        .manage(close_guard::CloseGate::default())
        .on_window_event(close_guard::on_window_event)
        .setup(|app| {
            // רשת ביטחון: החלון מוגדר visible:false ומוצג אחרי שחזור מצב מה-JS.
            // אם השחזור נכשל, מציגים אותו כאן אחרי 3 שניות כדי שלא יישאר מוסתר.
            if let Some(win) = app.get_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::is_initialized,
            commands::unlock,
            commands::lock,
            commands::change_password,
            commands::get_entries,
            commands::get_entries_by_day,
            commands::get_entry,
            commands::create_entry,
            commands::update_entry,
            commands::delete_entry,
            commands::search_entries,
            commands::get_categories,
            commands::get_notes,
            commands::get_note,
            commands::create_note,
            commands::update_note,
            commands::reorder_notes,
            commands::delete_note,
            close_guard::close_ack,
            close_guard::close_window,
        ])
        .run(tauri::generate_context!())
        .expect("שגיאה בהפעלת האפליקציה");
}

/// הקובץ החדש journal.v2.db — הקובץ הישן journal.db נשאר במקומו ולא נוגעים בו
fn get_db_path() -> PathBuf {
    if let Some(dir) = dirs_next::data_dir() {
        let app_dir = dir.join("com.hadaf.hayomi");
        std::fs::create_dir_all(&app_dir).ok();
        return app_dir.join("journal.v2.db");
    }
    PathBuf::from("journal.v2.db")
}
