// close_guard.rs — סגירת החלון ממתינה לשמירת מה שעוד לא נשמר.
//
// לחיצה על ✕ (או Alt+F4) נעצרת ונשלחת ל-JS (close-guard.js). הוא מאשר קבלה,
// שומר, ואז קורא ל-close_window. אם לא התקבל אישור בתוך ACK_TIMEOUT (ה-JS לא
// נטען או תקוע) — החלון נסגר בכל זאת, כדי שלא יישאר חלון שאי אפשר לסגור.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{GlobalWindowEvent, Manager, State, Window, WindowEvent};

const ACK_TIMEOUT: Duration = Duration::from_secs(3);

// window.close() שנקרא מהקוד אינו מייצר CloseRequested (בניגוד ללחיצה על ✕),
// ולכן הסגירה המאושרת לא נעצרת כאן שוב.
#[derive(Default)]
pub struct CloseGate {
    acked: AtomicBool,
}

pub fn on_window_event(event: GlobalWindowEvent) {
    let api = match event.event() {
        WindowEvent::CloseRequested { api, .. } => api,
        _ => return,
    };
    let window = event.window().clone();
    window
        .state::<CloseGate>()
        .acked
        .store(false, Ordering::SeqCst);
    api.prevent_close();
    let _ = window.emit("app-close-requested", ());

    std::thread::spawn(move || {
        std::thread::sleep(ACK_TIMEOUT);
        if !window.state::<CloseGate>().acked.load(Ordering::SeqCst) {
            let _ = window.close();
        }
    });
}

#[tauri::command]
pub fn close_ack(gate: State<CloseGate>) {
    gate.acked.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn close_window(window: Window) {
    // close() ולא exit(): הסגירה הרגילה מאפשרת לתוסף מצב-החלון לשמור לקובץ
    let _ = window.close();
}
