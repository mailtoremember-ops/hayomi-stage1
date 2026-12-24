// commands.rs v5
// שכבה דקה: כל פקודה נועלת את הכספת (mutex אחד לכל הפעולות), וקוראת ל-Vault.
// mutex יחיד = אין מצב שפקודה מקבילה משתמשת במצב ישן באמצע שינוי סיסמה.

use std::sync::{Mutex, MutexGuard};

use tauri::State;

use crate::models::*;
use crate::vault::{Vault, VaultError};

pub struct AppState {
    pub vault: Mutex<Vault>,
}

#[derive(Debug, serde::Serialize)]
pub struct CmdError(String);

impl From<VaultError> for CmdError {
    fn from(e: VaultError) -> Self {
        CmdError(e.to_string())
    }
}

type Cmd<T> = Result<T, CmdError>;

fn lock_vault(app: &AppState) -> Result<MutexGuard<'_, Vault>, CmdError> {
    app.vault.lock().map_err(|_| CmdError("lock error".into()))
}

// ── אימות ────────────────────────────────────────────────────

#[tauri::command]
pub fn is_initialized(state: State<AppState>) -> Cmd<bool> {
    let v = lock_vault(&state)?;
    Ok(v.is_initialized()?)
}

/// פותח כספת קיימת; אם עדיין אין כספת — יוצר אותה עם הסיסמה שהוקלדה
/// (אותה התנהגות כמו בגרסה הקודמת: "בחר סיסמה חדשה" ואז כניסה).
#[tauri::command]
pub fn unlock(state: State<AppState>, password: String) -> Cmd<UnlockResult> {
    let mut v = lock_vault(&state)?;
    if v.is_initialized()? {
        v.unlock(&password)?;
    } else {
        v.initialize(&password)?;
    }
    Ok(UnlockResult { success: true })
}

#[tauri::command]
pub fn lock(state: State<AppState>) -> Cmd<bool> {
    let mut v = lock_vault(&state)?;
    v.lock();
    Ok(true)
}

#[tauri::command]
pub fn change_password(
    state: State<AppState>,
    old_password: String,
    new_password: String,
) -> Cmd<bool> {
    let mut v = lock_vault(&state)?;
    v.change_password(&old_password, &new_password)?;
    Ok(true)
}

// ── רשומות ───────────────────────────────────────────────────

#[tauri::command]
pub fn get_entries(state: State<AppState>) -> Cmd<Vec<Entry>> {
    let v = lock_vault(&state)?;
    Ok(v.get_entries()?)
}

/// כל הרשומות של יום מקומי אחד (YYYY-MM-DD)
#[tauri::command]
pub fn get_entries_by_day(state: State<AppState>, day: String) -> Cmd<Vec<Entry>> {
    let v = lock_vault(&state)?;
    Ok(v.get_entries_by_day(&day)?)
}

#[tauri::command]
pub fn get_entry(state: State<AppState>, id: i64) -> Cmd<Entry> {
    let v = lock_vault(&state)?;
    Ok(v.get_entry(id)?)
}

/// created_at (UTC) ו-day (יום מקומי) אופציונליים.
/// בלי day — מחושב מ-created_at; בלי שניהם — "עכשיו".
#[tauri::command]
pub fn create_entry(
    state: State<AppState>,
    entry: NewEntry,
    created_at: Option<String>,
    day: Option<String>,
) -> Cmd<Entry> {
    let v = lock_vault(&state)?;
    Ok(v.create_entry(&entry, created_at.as_deref(), day.as_deref())?)
}

#[tauri::command]
pub fn update_entry(state: State<AppState>, entry: UpdateEntry) -> Cmd<Entry> {
    let v = lock_vault(&state)?;
    Ok(v.update_entry(&entry)?)
}

#[tauri::command]
pub fn delete_entry(state: State<AppState>, id: i64) -> Cmd<DeleteResult> {
    let v = lock_vault(&state)?;
    Ok(v.delete_entry(id)?)
}

#[tauri::command]
pub fn search_entries(state: State<AppState>, params: SearchParams) -> Cmd<Vec<Entry>> {
    let v = lock_vault(&state)?;
    Ok(v.search_entries(&params)?)
}

#[tauri::command]
pub fn get_categories(state: State<AppState>) -> Cmd<Vec<(String, usize)>> {
    let v = lock_vault(&state)?;
    Ok(v.get_categories()?)
}

// ── פתקים ────────────────────────────────────────────────────

#[tauri::command]
pub fn get_notes(state: State<AppState>) -> Cmd<Vec<Note>> {
    let v = lock_vault(&state)?;
    Ok(v.get_notes()?)
}

#[tauri::command]
pub fn get_note(state: State<AppState>, id: i64) -> Cmd<Note> {
    let v = lock_vault(&state)?;
    Ok(v.get_note(id)?)
}

#[tauri::command]
pub fn create_note(state: State<AppState>, note: NewNote) -> Cmd<Note> {
    let v = lock_vault(&state)?;
    Ok(v.create_note(&note)?)
}

#[tauri::command]
pub fn update_note(state: State<AppState>, note: UpdateNote) -> Cmd<Note> {
    let v = lock_vault(&state)?;
    Ok(v.update_note(&note)?)
}

/// ids = כל הפתקים הקיימים, מלמעלה למטה
#[tauri::command]
pub fn reorder_notes(state: State<AppState>, ids: Vec<i64>) -> Cmd<bool> {
    let v = lock_vault(&state)?;
    v.reorder_notes(&ids)?;
    Ok(true)
}

#[tauri::command]
pub fn delete_note(state: State<AppState>, id: i64) -> Cmd<DeleteResult> {
    let v = lock_vault(&state)?;
    Ok(v.delete_note(id)?)
}
