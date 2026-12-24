// close-guard.js — שמירת שינויים תלויים לפני שהחלון נסגר (הצד השני: close_guard.rs).
// בדפדפן (בלי Tauri) לא עושה כלום.

(function () {

  const tauri = window.__TAURI__;
  if (!tauri || !tauri.event) return;

  async function onCloseRequested() {
    await tauri.tauri.invoke('close_ack');

    let saved = false;
    try { saved = await window.NotesView?.flush?.() ?? true; }
    catch (e) { console.error('flush before close:', e); }

    if (!saved && !await window.confirmDialog(
      'השמירה נכשלה, והשינויים האחרונים יאבדו. לסגור בכל זאת?', 'סגור')) return;

    // רשומה חדשה שלא נשלחה, או עריכה שלא נשמרה — שואלים לפני שמאבדים אותן
    let journalDirty = false;
    try { journalDirty = !!window.JournalView?.isDirty?.() ||
                         !!window.HistoryView?.isDirty?.(); }
    catch (e) { console.error('journal dirty check:', e); }

    if (journalDirty && !await window.confirmDialog(
      'יש רשומה שלא נשמרה. לסגור בכל זאת?', 'סגור')) return;

    await tauri.tauri.invoke('close_window');
  }

  tauri.event.listen('app-close-requested', onCloseRequested);

})();
