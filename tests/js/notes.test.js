// בדיקות לוגיקת השמירה של הפתקים (notes.js) מול DOM מדומה פשוט.
// תופס את שני באגי "אובדן עריכות": הקלדה בזמן שמירה, וטעינה מחדש עם שינויים תלויים.
const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const path   = require('path');
const vm     = require('vm');

const SRC = path.join(__dirname, '..', '..', 'src', 'js');

function el() {
  const handlers = {};
  const classes = new Set();
  return {
    value: '', textContent: '', innerHTML: '', style: {}, dataset: {}, title: '',
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c),
      toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
      contains: c => classes.has(c),
    },
    addEventListener: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); },
    fire: (ev, arg) => (handlers[ev] || []).forEach(fn => fn(arg || {})),
    appendChild() {}, append() {}, focus() {}, select() {},
    querySelectorAll: () => [],
  };
}

function setup({ updateNote, notes, reorder }) {
  const els = {};
  const getEl = id => (els[id] = els[id] || el());
  const calls = [];
  const reorders = [];
  const alerts = [];
  const docHandlers = {};
  let getNotesCalls = 0;
  const ctx = {
    console, Promise, setTimeout, clearTimeout, parseInt,
    document: {
      getElementById: getEl,
      querySelector: () => el(),
      createElement: () => el(),
      addEventListener: (ev, fn) => { (docHandlers[ev] = docHandlers[ev] || []).push(fn); },
    },
    confirmDialog: async () => true,
    alert: m => alerts.push(m),
    API: {
      getNotes: async () => { getNotesCalls++; return notes.map(n => ({ ...n })); },
      reorderNotes: async ids => { reorders.push(ids); if (reorder) return reorder(ids); return true; },
      updateNote: async n => { calls.push(n); return updateNote(n); },
      createNote: async () => { throw new Error('unused'); },
      deleteNote: async () => ({ success: true }),
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'views', 'notes.js'), 'utf8'), ctx);
  return { ctx, els, calls, reorders, alerts, docHandlers, getNotesCalls: () => getNotesCalls, NotesView: ctx.window.NotesView };
}

const baseNotes = [{ id: 1, title: 'כותרת', content: 'תוכן', created_at: 'x', updated_at: 'x' }];

// הנעת פתק לפתיחה: load → רשימה → openNote(1) דרך הפעלת הפעולה של ה-active
async function open(env) {
  await env.NotesView.load();
  // load לא פותח פתק כשאין activeId; פותחים באמצעות קליק על פריט ברשימה.
  // renderList משתמש ב-createElement שמדומה, לכן נפתח ישירות דרך שדות העריכה:
}

test('הקלדה בזמן שמירה לא נחשבת "נקייה" — ונשמרת בשמירה הבאה', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const env = setup({
    notes: baseNotes,
    updateNote: async n => { await gate; return { ...baseNotes[0], title: n.title, content: n.content, updated_at: 'y' }; },
  });
  // "פותחים" פתק: ה-API של המודול חושף רק load/flush/clear, אז מפעילים יצירת פתק פתוח
  // דרך טעינה + קליק על הפריט הראשון ברשימה.
  const items = [];
  env.ctx.document.createElement = () => { const e = el(); items.push(e); return e; };
  await env.NotesView.load();
  // הפריט הראשון שנוצר ב-renderList הוא ה-div של הפתק (item); לוחצים עליו
  const item = items.find(i => i.fire && true); // ה-div הראשון
  await item.fire('click');
  await new Promise(r => setTimeout(r, 0));

  env.els['note-content'].value = 'v1';
  env.els['note-content'].fire('input');
  const saving = env.NotesView.flush();                // מתחילה שמירה של v1 (תקועה על gate)
  await new Promise(r => setTimeout(r, 0));
  env.els['note-content'].value = 'v1+v2';             // הקלדה בזמן השמירה
  env.els['note-content'].fire('input');
  release();
  await saving;

  const second = await env.NotesView.flush();          // חייבת לשמור את v1+v2
  assert.strictEqual(second, true);
  const contents = env.calls.map(c => c.content);
  assert.deepStrictEqual(contents, ['v1', 'v1+v2']);
  await env.NotesView.flush();
  assert.strictEqual(env.calls.length, 2, 'אין שמירה מיותרת כשהכל נקי');
  env.NotesView.clear();
});

test('כשל בשמירה: flush מחזיר false והשינוי נשאר תלוי (ולא "נשמר")', async () => {
  let fail = true;
  const env = setup({
    notes: baseNotes,
    updateNote: async n => {
      if (fail) throw new Error('boom');
      return { ...baseNotes[0], title: n.title, content: n.content, updated_at: 'y' };
    },
  });
  const items = [];
  env.ctx.document.createElement = () => { const e = el(); items.push(e); return e; };
  const origError = console.error; console.error = () => {};
  try {
    await env.NotesView.load();
    await items[0].fire('click');
    await new Promise(r => setTimeout(r, 0));
    env.els['note-content'].value = 'חשוב';
    env.els['note-content'].fire('input');
    assert.strictEqual(await env.NotesView.flush(), false);
    assert.match(env.els['save-indicator'].textContent, /נכשלה/);
    fail = false;
    assert.strictEqual(await env.NotesView.flush(), true);   // ניסיון חוזר שומר את אותו תוכן
    assert.strictEqual(env.calls.at(-1).content, 'חשוב');
  } finally { console.error = origError; }
  env.NotesView.clear();
});

test('טעינה מחדש (מעבר טאב) שומרת שינויים תלויים לפני שמושכת מה-backend', async () => {
  const server = [{ ...baseNotes[0] }];
  const env = setup({
    notes: server,
    updateNote: async n => {
      server[0] = { ...server[0], title: n.title, content: n.content, updated_at: 'y' };
      return server[0];
    },
  });
  env.ctx.API.getNotes = async () => server.map(n => ({ ...n }));
  const items = [];
  env.ctx.document.createElement = () => { const e = el(); items.push(e); return e; };
  await env.NotesView.load();
  await items[0].fire('click');
  await new Promise(r => setTimeout(r, 0));

  env.els['note-content'].value = 'הוקלד ולא נשמר עדיין';
  env.els['note-content'].fire('input');
  await env.NotesView.load();                                    // כמו מעבר טאב מהיר
  assert.strictEqual(server[0].content, 'הוקלד ולא נשמר עדיין');
  assert.strictEqual(env.els['note-content'].value, 'הוקלד ולא נשמר עדיין');
  env.NotesView.clear();
});

test('clear מנקה שדות ומצב', async () => {
  const env = setup({ notes: baseNotes, updateNote: async n => n });
  const items = [];
  env.ctx.document.createElement = () => { const e = el(); items.push(e); return e; };
  await env.NotesView.load();
  await items[0].fire('click');
  await new Promise(r => setTimeout(r, 0));
  assert.strictEqual(env.els['note-content'].value, 'תוכן');
  env.NotesView.clear();
  assert.strictEqual(env.els['note-content'].value, '');
  assert.strictEqual(env.els['note-title'].value, '');
  assert.strictEqual(await env.NotesView.flush(), true);          // אין מה לשמור אחרי ניקוי
  assert.strictEqual(env.calls.length, 0);
});


// ── סדר ידני ─────────────────────────────────────────────────

const three = [
  { id: 1, title: 'א', content: 'a', created_at: 'x', updated_at: 'x' },
  { id: 2, title: 'ב', content: 'b', created_at: 'x', updated_at: 'x' },
  { id: 3, title: 'ג', content: 'c', created_at: 'x', updated_at: 'x' },
];
const click = el => el.fire('click', { stopPropagation() {} });
const tick  = () => new Promise(r => setTimeout(r, 0));
// הכפתורים של הרינדור האחרון (n פתקים)
const latest = (items, title, n) => items.filter(i => i.title === title).slice(-n);

async function loaded(opts) {
  const env = setup(opts);
  const items = [];
  env.ctx.document.createElement = () => { const e = el(); items.push(e); return e; };
  await env.NotesView.load();
  return { env, items };
}

test('▲▼: הזזה מעדכנת את ה-backend ברשימה המלאה לפי הסדר החדש', async () => {
  const { env, items } = await loaded({ notes: three, updateNote: async n => n });
  const ups = latest(items, 'העלה', 3), downs = latest(items, 'הורד', 3);
  assert.strictEqual(ups[0].disabled, true,  'הראשון לא ניתן להעלאה');
  assert.strictEqual(downs[2].disabled, true, 'האחרון לא ניתן להורדה');

  click(downs[0]);                         // א למטה → ב, א, ג
  await tick();
  assert.deepStrictEqual(env.reorders.at(-1), [2, 1, 3]);

  click(latest(items, 'העלה', 3)[2]);      // ג למעלה → ב, ג, א
  await tick();
  assert.deepStrictEqual(env.reorders.at(-1), [2, 3, 1]);
  assert.strictEqual(env.reorders.length, 2);
  env.NotesView.clear();
});

test('▲▼: לחיצה על כפתור מושבת (קצה הרשימה) לא שולחת כלום', async () => {
  const { env, items } = await loaded({ notes: three, updateNote: async n => n });
  click(latest(items, 'העלה', 3)[0]);
  click(latest(items, 'הורד', 3)[2]);
  await tick();
  assert.strictEqual(env.reorders.length, 0);
  env.NotesView.clear();
});

test('עריכת פתק לא מזיזה אותו ברשימה', async () => {
  const server = three.map(n => ({ ...n }));
  const { env, items } = await loaded({
    notes: server,
    updateNote: async n => ({ ...server[1], title: n.title, content: n.content, updated_at: 'y' }),
  });
  const firstRender = items.filter((_, i) => i % 5 === 0).slice(0, 3);   // ה-div של כל פתק
  click(firstRender[1]);                                                  // פותחים את ב
  await tick();
  env.els['note-content'].value = 'ב ערוך';
  env.els['note-content'].fire('input');
  await env.NotesView.flush();
  assert.strictEqual(env.calls.length, 1);

  click(latest(items, 'הורד', 3)[0]);       // א למטה. אם ב היה קופץ לראש — הסדר היה אחר
  await tick();
  assert.deepStrictEqual(env.reorders.at(-1), [2, 1, 3]);
  env.NotesView.clear();
});

test('כשל בשמירת סדר: מוצגת שגיאה והרשימה נטענת מחדש מה-backend', async () => {
  const { env, items } = await loaded({
    notes: three, updateNote: async n => n,
    reorder: async () => { throw 'רשימת הפתקים אינה תואמת'; },
  });
  const origError = console.error; console.error = () => {};
  try {
    const before = env.getNotesCalls();
    click(latest(items, 'הורד', 3)[0]);
    await tick(); await tick();
    assert.strictEqual(env.alerts.length, 1);
    assert.match(env.alerts[0], /סדר הרשימות/);
    assert.strictEqual(env.getNotesCalls(), before + 1, 'צריך סנכרון מחדש');
  } finally { console.error = origError; }
  env.NotesView.clear();
});

test('Alt+חץ מזיז את הפתק הפתוח', async () => {
  const { env, items } = await loaded({ notes: three, updateNote: async n => n });
  const firstRender = items.filter((_, i) => i % 5 === 0).slice(0, 3);
  click(firstRender[0]);                                                  // פותחים את א
  await tick();
  const handlers = env.docHandlers.keydown;
  let prevented = false;
  handlers.forEach(h => h({ altKey: true, key: 'ArrowDown', preventDefault() { prevented = true; } }));
  await tick();
  assert.strictEqual(prevented, true);
  assert.deepStrictEqual(env.reorders.at(-1), [2, 1, 3]);

  // בלי Alt — לא קורה כלום
  const n = env.reorders.length;
  handlers.forEach(h => h({ altKey: false, key: 'ArrowDown', preventDefault() {} }));
  await tick();
  assert.strictEqual(env.reorders.length, n);
  env.NotesView.clear();
});
