// mock.js v5 — לדפדפן בלבד (בלי Tauri). נטען לפי דרישה מ-api.js.
//
// המטרה: להתנהג כמו ה-backend האמיתי (vault.rs), כדי שלא יתרחק שוב:
//  • שמות הארגומנטים מאומתים מול הרשימה שלמטה — ארגומנט שגוי נכשל כמו ב-Tauri
//  • is_initialized אמיתי: בלי כספת, unlock יוצר אותה (בדיקת מסך הסיסמה הראשונה)
//  • day (יום מקומי) נשמר ומוחזר, חותמות זמן מנורמלות ל-...mmmZ, דירוג מאומת
//  • סינון תאריכים לפי day, וסינון טון בצד ה-backend
//
// קישור ...?fresh=1 מנקה את נתוני ההדגמה ומתחיל ממצב "כספת חדשה".
// כשמשנים חוזה ב-Rust (commands.rs / models.rs) — לעדכן גם כאן.

(function () {
  if (window.__TAURI__) return;

  const DB = {
    get: (k) => { try { return JSON.parse(localStorage.getItem('mock_' + k)); } catch { return null; } },
    set: (k, v) => localStorage.setItem('mock_' + k, JSON.stringify(v)),
  };

  const FRESH = new URLSearchParams(location.search).has('fresh');
  if (FRESH) {
    // מצב "כספת חדשה": בלי סיסמה ובלי נתונים → בדיקת מסך יצירת הסיסמה הראשונה
    Object.keys(localStorage).filter(k => k.startsWith('mock_')).forEach(k => localStorage.removeItem(k));
    DB.set('initialized', true);       // מונע זריעה מחדש
    DB.set('entries', []);
    DB.set('notes', []);
    DB.set('entry_seq', 1);
    DB.set('note_seq', 1);
  }

  // ── עזר ──────────────────────────────────────────────────
  const pad = n => String(n).padStart(2, '0');
  const localDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const delay = (ms = 40) => new Promise(r => setTimeout(r, ms));
  const now   = () => new Date().toISOString();           // תמיד ...mmmZ
  const err   = (msg) => Promise.reject(msg);

  const TS_RE  = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?Z$/;
  const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  function validDay(s) {
    const m = typeof s === 'string' && DAY_RE.exec(s);
    return !!m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31;
  }
  function normalizeTs(s) {
    const m = typeof s === 'string' && TS_RE.exec(s);
    if (!m || !validDay(`${m[1]}-${m[2]}-${m[3]}`) || +m[4] > 23 || +m[5] > 59 || +m[6] > 59) return null;
    const frac = ((m[7] || '') + '000').slice(0, 3);
    return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${frac}Z`;
  }
  const byTime = (a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id - b.id;

  // ── נתוני הדגמה ───────────────────────────────────────────
  if (!DB.get('initialized')) {
    DB.set('initialized', true);
    DB.set('password', 'demo');
    const mk = (id, daysAgo, content, tone, rating, category) => {
      const d = new Date(Date.now() - 86400000 * daysAgo);
      return { id, day: localDay(d), content, html: null, tone, rating, category,
               created_at: d.toISOString(), updated_at: d.toISOString() };
    };
    DB.set('entries', [
      mk(1, 2, 'התחלתי את היום בהרגשה טובה, ישנתי מצוין הלילה.', 'positive', 7, 'בריאות'),
      mk(2, 1, 'פגישה קשה בעבודה, הרגשתי שלא הקשיבו לי.', 'negative', 3, 'עבודה'),
      mk(3, 1, 'ארוחת ערב משפחתית נעימה, שיחה טובה עם הילדים.', 'positive', 8, 'משפחה'),
    ]);
    DB.set('entry_seq', 4);
    DB.set('notes', [
      { id: 1, title: 'תובנות', content: 'כשאני ישן טוב — כל היום טוב יותר.', html: null,
        position: 1, created_at: now(), updated_at: now() },
    ]);
    DB.set('note_seq', 2);
  }
  let unlocked = false;

  // ── חוזה: שמות ארגומנטים ──────────────────────────────────
  // ארגומנטים ראשיים הם camelCase (Tauri ממיר ל-snake_case).
  const ARGS = {
    is_initialized: [], unlock: ['password'], lock: [],
    change_password: ['oldPassword', 'newPassword'],
    get_entries: [], get_entries_by_day: ['day'], get_entry: ['id'],
    create_entry: ['entry', 'createdAt', 'day'], update_entry: ['entry'],
    delete_entry: ['id'], search_entries: ['params'], get_categories: [],
    get_notes: [], get_note: ['id'], create_note: ['note'],
    update_note: ['note'], delete_note: ['id'], reorder_notes: ['ids'],
  };
  const OPTIONAL = { create_entry: ['createdAt', 'day'] };

  // שדות בתוך אובייקטים (ב-Rust: serde — כאן מחמירים כדי לחשוף סטיות)
  const FIELDS = {
    newEntry:    ['content', 'html', 'tone', 'rating', 'category'],
    updateEntry: ['id', 'content', 'html', 'tone', 'rating', 'category'],
    newNote:     ['title', 'content', 'html'],
    updateNote:  ['id', 'title', 'content', 'html'],
    search:      ['query', 'category', 'tone', 'dateFrom', 'dateTo'],
  };
  function checkFields(obj, allowed, what) {
    if (!obj || typeof obj !== 'object') return `invalid ${what}`;
    const bad = Object.keys(obj).filter(k => obj[k] !== undefined && !allowed.includes(k));
    return bad.length ? `invalid ${what}: שדות לא מוכרים: ${bad.join(', ')}` : null;
  }

  const TONES = ['positive', 'neutral', 'negative'];
  const MAX_HTML = 2000000;
  function checkHtml(h) {
    if (h == null) return null;
    if (typeof h !== 'string') return 'invalid html';
    return h.length > MAX_HTML ? 'התוכן גדול מדי' : null;
  }
  function checkEntryValues(e) {
    if (typeof e.content !== 'string') return 'invalid entry: content';
    const hb = checkHtml(e.html);
    if (hb) return hb;
    if (e.tone != null && !TONES.includes(e.tone)) return 'invalid entry: tone';
    if (e.rating != null && !(Number.isInteger(e.rating) && e.rating >= 1 && e.rating <= 10))
      return 'דירוג חייב להיות בין 1 ל-10';
    return null;
  }

  // ── הפקודות ───────────────────────────────────────────────
  const IMPL = {

    is_initialized: async () => { await delay(); return DB.get('password') != null; },

    // כמו ב-commands.rs: כספת קיימת → פתיחה; אין כספת → יצירה
    unlock: async ({ password }) => {
      await delay(200);
      if (!password) return err('הסיסמה ריקה');
      if (DB.get('password') == null) {
        DB.set('password', password);
      } else if (password !== DB.get('password')) {
        return err('סיסמה שגויה');
      }
      unlocked = true;
      return { success: true };
    },

    lock: async () => { await delay(); unlocked = false; return true; },

    change_password: async ({ oldPassword, newPassword }) => {
      await delay(200);
      if (!newPassword) return err('הסיסמה ריקה');
      if (!unlocked) return err('האפליקציה נעולה');
      if (oldPassword !== DB.get('password')) return err('סיסמה ישנה שגויה');
      DB.set('password', newPassword);
      return true;
    },

    // ── entries ──────────────────────────────────────────────
    get_entries: async () => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      return [...(DB.get('entries') || [])].sort(byTime);
    },

    get_entries_by_day: async ({ day }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      if (!validDay(day)) return err('תאריך לא תקין (נדרש YYYY-MM-DD)');
      return (DB.get('entries') || []).filter(e => e.day === day).sort(byTime);
    },

    get_entry: async ({ id }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const e = (DB.get('entries') || []).find(e => e.id === id);
      if (!e) return err('רשומה לא נמצאה');
      return e;
    },

    create_entry: async ({ entry, createdAt, day }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const bad = checkFields(entry, FIELDS.newEntry, 'entry') || checkEntryValues(entry);
      if (bad) return err(bad);

      let ts = now();
      if (createdAt != null) {
        ts = normalizeTs(createdAt);
        if (!ts) return err('חותמת זמן לא תקינה');
      }
      if (day != null && !validDay(day)) return err('תאריך לא תקין (נדרש YYYY-MM-DD)');

      const entries = DB.get('entries') || [];
      const id      = DB.get('entry_seq') || 1;
      const newEntry = {
        id,
        day:        day != null ? day : ts.slice(0, 10),   // כמו ב-Rust: בלי day → UTC
        content:    entry.content,
        html:       entry.html     || null,
        tone:       entry.tone     || null,
        rating:     entry.rating   || null,
        category:   entry.category || null,
        created_at: ts,
        updated_at: ts,
      };
      entries.push(newEntry);
      DB.set('entries', entries);
      DB.set('entry_seq', id + 1);
      return newEntry;
    },

    update_entry: async ({ entry }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const bad = checkFields(entry, FIELDS.updateEntry, 'entry') || checkEntryValues(entry);
      if (bad) return err(bad);
      const entries = DB.get('entries') || [];
      const idx = entries.findIndex(e => e.id === entry.id);
      if (idx === -1) return err('רשומה לא נמצאה');
      entries[idx] = {
        ...entries[idx],
        content:  entry.content,
        html:     entry.html     || null,
        tone:     entry.tone     || null,
        rating:   entry.rating   || null,
        category: entry.category || null,
        updated_at: now(),
      };
      DB.set('entries', entries);
      return entries[idx];
    },

    delete_entry: async ({ id }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      DB.set('entries', (DB.get('entries') || []).filter(e => e.id !== id));
      return { success: true };
    },

    get_categories: async () => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const all = await IMPL.search_entries({ params: {
        query: null, category: null, tone: null, dateFrom: null, dateTo: null } });
      const counts = new Map();
      all.forEach(e => {
        const name = (e.category || '').trim();
        if (name) counts.set(name, (counts.get(name) || 0) + 1);
      });
      return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    },

    search_entries: async ({ params }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const bad = checkFields(params, FIELDS.search, 'params');
      if (bad) return err(bad);
      if (params.tone != null && !TONES.includes(params.tone)) return err('invalid params: tone');
      for (const k of ['dateFrom', 'dateTo']) {
        if (params[k] && !validDay(params[k])) return err('תאריך לא תקין (נדרש YYYY-MM-DD)');
      }

      let entries = [...(DB.get('entries') || [])];
      const q = (params.query || '').trim().toLowerCase();
      const c = (params.category || '').trim().toLowerCase();
      if (params.dateFrom) entries = entries.filter(e => e.day >= params.dateFrom);
      if (params.dateTo)   entries = entries.filter(e => e.day <= params.dateTo);
      if (params.tone)     entries = entries.filter(e => e.tone === params.tone);
      if (q) entries = entries.filter(e => e.content.toLowerCase().includes(q));
      if (c) entries = entries.filter(e => (e.category || '').toLowerCase().includes(c));
      return entries.sort(byTime);
    },

    // ── notes ────────────────────────────────────────────────
    get_notes: async () => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      return [...(DB.get('notes') || [])].sort(
        (a, b) => ((a.position ?? 0) - (b.position ?? 0)) || (b.id - a.id)
      );
    },

    get_note: async ({ id }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const n = (DB.get('notes') || []).find(n => n.id === id);
      if (!n) return err('רשומה לא נמצאה');
      return n;
    },

    create_note: async ({ note }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const bad = checkFields(note, FIELDS.newNote, 'note') || checkHtml(note.html);
      if (bad) return err(bad);
      const notes = DB.get('notes') || [];
      const id    = DB.get('note_seq') || 1;
      const ts    = now();
      // חדש למעלה: position קטן מכל הקיימים (כמו ב-Rust)
      const position = notes.reduce((min, n) => Math.min(min, n.position ?? 0), 1) - 1;
      const newNote = { id, title: note.title, content: note.content, html: note.html || null,
                        position, created_at: ts, updated_at: ts };
      notes.push(newNote);
      DB.set('notes', notes);
      DB.set('note_seq', id + 1);
      return newNote;
    },

    update_note: async ({ note }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      const bad = checkFields(note, FIELDS.updateNote, 'note') || checkHtml(note.html);
      if (bad) return err(bad);
      const notes = DB.get('notes') || [];
      const idx   = notes.findIndex(n => n.id === note.id);
      if (idx === -1) return err('רשומה לא נמצאה');
      notes[idx] = { ...notes[idx], title: note.title, content: note.content,
                     html: note.html || null, updated_at: now() };
      DB.set('notes', notes);
      return notes[idx];
    },

    // ids חייב להיות בדיוק קבוצת הפתקים הקיימים (בלי חסרים/כפולים/לא-קיימים)
    reorder_notes: async ({ ids }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      if (!Array.isArray(ids) || !ids.every(Number.isInteger)) return err('invalid args: ids');
      const notes = DB.get('notes') || [];
      const have  = notes.map(n => n.id).sort((a, b) => a - b);
      const want  = [...ids].sort((a, b) => a - b);
      if (have.length !== want.length || have.some((v, i) => v !== want[i])) {
        return err('רשימת הפתקים אינה תואמת את הקיימים — הסדר לא עודכן');
      }
      ids.forEach((id, i) => { notes.find(n => n.id === id).position = i + 1; });
      DB.set('notes', notes);
      return true;
    },

    delete_note: async ({ id }) => {
      await delay();
      if (!unlocked) return err('האפליקציה נעולה');
      DB.set('notes', (DB.get('notes') || []).filter(n => n.id !== id));
      return { success: true };
    },
  };

  // ── עטיפה: אימות שמות הארגומנטים לפני הרצה ────────────────
  const MOCK = {};
  Object.keys(IMPL).forEach(cmd => {
    MOCK[cmd] = (args = {}) => {
      const allowed  = ARGS[cmd];
      const optional = OPTIONAL[cmd] || [];
      const given    = Object.keys(args).filter(k => args[k] !== undefined);
      const unknown  = given.filter(k => !allowed.includes(k));
      const missing  = allowed.filter(k => !optional.includes(k) && !given.includes(k));
      if (unknown.length || missing.length) {
        return err(`invalid args for command \`${cmd}\`: ` +
          (unknown.length ? `לא מוכר: ${unknown.join(', ')}. ` : '') +
          (missing.length ? `חסר: ${missing.join(', ')}.` : ''));
      }
      return IMPL[cmd](args);
    };
  });

  window.__MOCK__ = MOCK;
  console.info('[mock] פועל במצב דפדפן');
})();
