// api.js v4
// שכבת הגישה ל-backend. בדפדפן (בלי Tauri) טוענת את mock.js לפי דרישה —
// בהפצה mock.js לא נטען בכלל.
const isTauri = typeof window.__TAURI__ !== 'undefined';

let mockReady = null;
function loadMock() {
  if (!mockReady) {
    mockReady = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src     = 'js/mock.js';
      s.onload  = resolve;
      s.onerror = () => reject(new Error('mock.js לא נטען'));
      document.head.appendChild(s);
    });
  }
  return mockReady;
}

async function invoke(cmd, args = {}) {
  if (isTauri) return window.__TAURI__.tauri.invoke(cmd, args);
  await loadMock();
  const fn = window.__MOCK__[cmd];
  if (!fn) throw new Error(`mock: פקודה לא קיימת — ${cmd}`);
  return fn(args);
}

// שמות הארגומנטים הראשיים הם camelCase (Tauri ממיר ל-snake_case ב-Rust).
// שדות בתוך אובייקטים (entry, note, params) נשלחים כפי שהם — ראו models.rs.
// אחרי שינוי ברשומות רשימת הקטגוריות נאספת מחדש
const changed = p => p.finally(() => window.Categories?.clear());

const API = {
  isInitialized:  ()                         => invoke('is_initialized'),
  unlock:         (password)                 => invoke('unlock', { password }),
  lock:           ()                         => invoke('lock'),
  changePassword: (oldPassword, newPassword) =>
                    invoke('change_password', { oldPassword, newPassword }),

  getEntries:      ()                        => invoke('get_entries'),
  getEntriesByDay: (day)                     => invoke('get_entries_by_day', { day }),
  getEntry:        (id)                      => invoke('get_entry',    { id }),
  // createdAt (UTC ISO) ו-day (יום מקומי YYYY-MM-DD) אופציונליים
  createEntry:     (entry, createdAt, day)   => changed(invoke('create_entry', { entry, createdAt, day })),
  updateEntry:     (entry)                   => changed(invoke('update_entry', { entry })),
  deleteEntry:     (id)                      => changed(invoke('delete_entry', { id })),
  getCategories:   ()                        => invoke('get_categories'),
  searchEntries:   (params)                  => invoke('search_entries', { params }),

  getNotes:       ()                         => invoke('get_notes'),
  getNote:        (id)                       => invoke('get_note',   { id }),
  createNote:     (note)                     => invoke('create_note',{ note }),
  updateNote:     (note)                     => invoke('update_note',{ note }),
  deleteNote:     (id)                       => invoke('delete_note',{ id }),
  // ids = כל הפתקים הקיימים, מלמעלה למטה
  reorderNotes:   (ids)                      => invoke('reorder_notes',{ ids }),
};

window.API = API;
