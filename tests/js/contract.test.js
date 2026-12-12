// בדיקות חוזה: api.js ↔ mock.js. אם מישהו משנה שם ארגומנט בצד אחד ולא בשני —
// כאן זה ייכשל, ולא "באפליקציה אחרי יומיים".
// (החוזה מול Rust נשמר ידנית: commands.rs / models.rs — ראו הערה ב-mock.js)
const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const path   = require('path');
const vm     = require('vm');

const SRC = path.join(__dirname, '..', '..', 'src', 'js');

function freshApp(search = '') {
  const store = {};
  const ctx = {
    console, Date, Math, JSON, Promise, URLSearchParams, Object, Array, Number, String, Error, RegExp, Set, Map,
    setTimeout, clearTimeout,
    location: { search },
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; },
      get length() { return Object.keys(store).length; },
    },
  };
  // Object.keys(localStorage) צריך לעבוד כמו בדפדפן
  const ls = new Proxy(ctx.localStorage, {
    ownKeys: () => Object.keys(store),
    getOwnPropertyDescriptor: (t, k) =>
      k in store ? { enumerable: true, configurable: true, value: store[k] } : Reflect.getOwnPropertyDescriptor(t, k),
  });
  ctx.localStorage = ls;
  ctx.window = ctx;
  // api.js טוען את mock.js דרך <script> — מדמים את זה
  ctx.document = {
    head: {
      appendChild(el) {
        const code = fs.readFileSync(path.join(SRC, '..', el.src), 'utf8');
        vm.runInContext(code, ctx, { filename: el.src });
        setTimeout(() => el.onload && el.onload(), 0);
      },
    },
    createElement: () => ({}),
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'api.js'), 'utf8'), ctx, { filename: 'api.js' });
  const API = ctx.window.API;
  // קריאה גולמית ל-mock (עוקפת את עטיפת ה-API) — לבדיקת שמות ארגומנטים שגויים
  API.__raw = async (cmd, args) => { await API.isInitialized(); return ctx.__MOCK__[cmd](args); };
  return API;
}

const rejects = async (p, re) => {
  try { await p; } catch (e) { assert.match(String(e), re); return; }
  assert.fail('הציפייה היתה לשגיאה');
};

test('כל פקודות ה-API עוברות את אימות הארגומנטים של ה-mock', async () => {
  const API = freshApp();
  assert.strictEqual(await API.isInitialized(), true);          // נתוני הדגמה
  await API.unlock('demo');
  await API.getEntries();
  await API.getEntriesByDay('2024-05-01');
  const e = await API.createEntry({ content: 'x', tone: null, rating: null, category: null });
  await API.getEntry(e.id);
  await API.updateEntry({ id: e.id, content: 'y', tone: 'positive', rating: 5, category: 'c' });
  await API.searchEntries({ query: null, category: null, tone: null, dateFrom: null, dateTo: null });
  await API.deleteEntry(e.id);
  const n = await API.createNote({ title: 't', content: 'c' });
  await API.getNotes();
  await API.getNote(n.id);
  await API.updateNote({ id: n.id, title: 't2', content: 'c2' });
  await API.reorderNotes((await API.getNotes()).map(x => x.id));
  await API.deleteNote(n.id);
  await API.changePassword('demo', 'demo2');
  await API.lock();
});

test('ארגומנט עם שם שגוי נכשל (כמו ב-Tauri)', async () => {
  const API = freshApp();
  await API.unlock('demo');
  await rejects(window_invoke(API, 'create_entry', { entry: { content: 'x' }, created_at: 'x' }), /invalid args/);
  await rejects(window_invoke(API, 'change_password', { old_password: 'a', new_password: 'b' }), /invalid args/);
  await rejects(window_invoke(API, 'get_entries_by_day', {}), /invalid args/);
});

const window_invoke = (API, cmd, args) => API.__raw(cmd, args);

test('שדות לא מוכרים בתוך entry / params נדחים', async () => {
  const API = freshApp();
  await API.unlock('demo');
  await rejects(API.createEntry({ content: 'x', created_at: 'oops' }), /לא מוכרים/);
  await rejects(API.searchEntries({ date_from: '2024-01-01' }), /לא מוכרים/);
});

test('כספת חדשה (?fresh=1): is_initialized=false, unlock יוצר, וסיסמה שגויה אחר כך נדחית', async () => {
  const API = freshApp('?fresh=1');
  assert.strictEqual(await API.isInitialized(), false);
  await API.unlock('mypass');
  assert.strictEqual(await API.isInitialized(), true);
  await API.lock();
  await rejects(API.unlock('wrong'), /סיסמה שגויה/);
  await API.unlock('mypass');
});

test('נעילה חוסמת גישה', async () => {
  const API = freshApp();
  await rejects(API.getEntries(), /נעולה/);
  await API.unlock('demo');
  await API.lock();
  await rejects(API.getEntriesByDay('2024-01-01'), /נעולה/);
});

test('day: נשמר כפי שנשלח, וחותמת הזמן מנורמלת', async () => {
  const API = freshApp('?fresh=1');
  await API.unlock('p');
  const e = await API.createEntry({ content: 'אחרי חצות', tone: null, rating: null, category: null },
                                  '2024-05-01T21:30:00Z', '2024-05-02');
  assert.strictEqual(e.day, '2024-05-02');
  assert.strictEqual(e.created_at, '2024-05-01T21:30:00.000Z');
  assert.strictEqual((await API.getEntriesByDay('2024-05-02')).length, 1);
  assert.strictEqual((await API.getEntriesByDay('2024-05-01')).length, 0);
});

test('בלי day: מחושב מ-created_at (UTC) — כמו ב-Rust', async () => {
  const API = freshApp('?fresh=1');
  await API.unlock('p');
  const e = await API.createEntry({ content: 'x' }, '2024-05-01T21:30:00.000Z');
  assert.strictEqual(e.day, '2024-05-01');
});

test('ולידציה: דירוג, תאריך וחותמת זמן', async () => {
  const API = freshApp('?fresh=1');
  await API.unlock('p');
  await rejects(API.createEntry({ content: 'x', rating: 11 }), /1 ל-10/);
  await rejects(API.createEntry({ content: 'x', rating: 0 }), /1 ל-10/);   // 0 נחשב ערך, לא "ריק"
  await rejects(API.createEntry({ content: 'x' }, 'garbage'), /חותמת זמן/);
  await rejects(API.createEntry({ content: 'x' }, undefined, '2024-1-5'), /תאריך/);
  await rejects(API.getEntriesByDay('nope'), /תאריך/);
});

test('חיפוש: טווח תאריכים לפי day, טון בצד ה-backend, וטקסט', async () => {
  const API = freshApp('?fresh=1');
  await API.unlock('p');
  const mk = (c, tone, day) => API.createEntry({ content: c, tone, rating: null, category: 'ק' },
                                               `${day}T08:00:00.000Z`, day);
  await mk('א ים', 'positive', '2024-01-10');
  await mk('ב עבודה', 'negative', '2024-02-15');
  await mk('ג בית', 'neutral', '2024-03-20');
  const n = async p => (await API.searchEntries(p)).length;
  assert.strictEqual(await n({}), 3);
  assert.strictEqual(await n({ dateFrom: '2024-02-01' }), 2);
  assert.strictEqual(await n({ dateTo: '2024-02-15' }), 2);
  assert.strictEqual(await n({ tone: 'negative' }), 1);
  assert.strictEqual(await n({ query: 'עבודה' }), 1);
  assert.strictEqual(await n({ dateFrom: '2024-02-01', tone: 'positive' }), 0);
});


test('פתקים: חדש למעלה, סידור ידני נשמר, עריכה לא מזיזה, ורשימה לא תואמת נדחית', async () => {
  const API = freshApp('?fresh=1');
  await API.unlock('p');
  const a = (await API.createNote({ title: 'א', content: '1' })).id;
  const b = (await API.createNote({ title: 'ב', content: '2' })).id;
  const c = (await API.createNote({ title: 'ג', content: '3' })).id;
  // Array.from: מערכים שנוצרו בתוך ה-vm הם מ-realm אחר ולא עוברים deepStrictEqual
  const ids = async () => Array.from((await API.getNotes()).map(n => n.id));
  assert.deepStrictEqual(await ids(), [c, b, a]);

  await API.reorderNotes([a, c, b]);
  assert.deepStrictEqual(await ids(), [a, c, b]);

  await API.updateNote({ id: b, title: 'ב2', content: 'x' });
  assert.deepStrictEqual(await ids(), [a, c, b]);          // עריכה לא מזיזה

  const d = (await API.createNote({ title: 'ד', content: '4' })).id;
  assert.deepStrictEqual(await ids(), [d, a, c, b]);       // חדש למעלה גם אחרי סידור

  await rejects(API.reorderNotes([a, c]), /אינה תואמת/);           // חסר
  await rejects(API.reorderNotes([a, c, b, b, d]), /אינה תואמת/);  // כפול
  await rejects(API.reorderNotes([a, c, b, 999]), /אינה תואמת/);   // לא קיים
  assert.deepStrictEqual(await ids(), [d, a, c, b]);        // לא השתנה

  await API.lock();
  await rejects(API.reorderNotes([a]), /נעולה/);
});


test('html: נשמר ומוחזר ברשומות ובפתקים; null כשאין; ושדה לא-מחרוזת נדחה', async () => {
  const API = freshApp('?fresh=1');
  await API.unlock('p');
  const e = await API.createEntry({ content: 'היום הלכתי', html: '<div><b>היום</b> הלכתי</div>' });
  assert.strictEqual(e.html, '<div><b>היום</b> הלכתי</div>');
  const plain = await API.createEntry({ content: 'פשוט' });
  assert.strictEqual(plain.html, null);

  const u = await API.updateEntry({ id: e.id, content: 'פשוט עכשיו', html: null });
  assert.strictEqual(u.html, null);
  assert.strictEqual((await API.getEntry(e.id)).html, null);

  const n = await API.createNote({ title: 't', content: '• א', html: '<ul><li>א</li></ul>' });
  assert.strictEqual(n.html, '<ul><li>א</li></ul>');
  const nu = await API.updateNote({ id: n.id, title: 't', content: 'x', html: null });
  assert.strictEqual(nu.html, null);

  await rejects(API.createEntry({ content: 'x', html: 5 }), /invalid html/);
  await rejects(API.createNote({ title: 't', content: 'c', html: 'a'.repeat(2000001) }), /גדול מדי/);
});

test('חיפוש רואה את content (טקסט רגיל) ולא את סימוני ה-html', async () => {
  const API = freshApp('?fresh=1');
  await API.unlock('p');
  await API.createEntry({ content: 'היום הלכתי לים', html: '<div>היום <b>הלכתי</b> לים</div>' });
  assert.strictEqual((await API.searchEntries({ query: 'הלכתי לים' })).length, 1);
  assert.strictEqual((await API.searchEntries({ query: '<b>' })).length, 0);
});
