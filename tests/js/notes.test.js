// בדיקות לוגיקת השמירה של הפתקים (notes.js) מול DOM מדומה פשוט.
// תופס את שני באגי "אובדן עריכות": הקלדה בזמן שמירה, וטעינה מחדש עם שינויים תלויים.
const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const path   = require('path');
const vm     = require('vm');

const SRC = path.join(__dirname, '..', '..', 'src', 'js');

const { el } = require('./fakedom');

// העורך יוצר את אזור הכתיבה דרך document.createElement; מאתרים אותו ואת פריטי הרשימה לפי className
const areaOf    = items => items.find(i => i.className === 'rte-area');
const noteItems = items => items.filter(i => String(i.className).startsWith('note-list-item'));
function type(items, html) {                 // "הקלדה": משנים את ה-DOM של העורך ומפעילים input
  const a = areaOf(items);
  a.innerHTML = html;
  a.fire('input');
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
      createRange: () => ({ setStart() {}, setEnd() {} }),
      addEventListener: (ev, fn) => { (docHandlers[ev] = docHandlers[ev] || []).push(fn); },
      execCommand: () => true,
      queryCommandState: () => false,
      activeElement: null,
    },
    confirmDialog: async () => true,
    showError: m => alerts.push(m),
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
  // העורך (editor.js) תלוי במנקה (sanitize.js) — טוענים את שניהם לפני notes.js
  ['sanitize.js', 'editor.js', 'find.js', path.join('views', 'notes.js')].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f }));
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
  await noteItems(items)[0].fire('click');
  await new Promise(r => setTimeout(r, 0));

  type(items, 'v1');
  const saving = env.NotesView.flush();                // מתחילה שמירה של v1 (תקועה על gate)
  await new Promise(r => setTimeout(r, 0));
  type(items, 'v1+v2');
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
    await noteItems(items)[0].fire('click');
    await new Promise(r => setTimeout(r, 0));
    type(items, 'חשוב');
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
  await noteItems(items)[0].fire('click');
  await new Promise(r => setTimeout(r, 0));

  type(items, 'הוקלד ולא נשמר עדיין');
  await env.NotesView.load();                                    // כמו מעבר טאב מהיר
  assert.strictEqual(server[0].content, 'הוקלד ולא נשמר עדיין');
  assert.strictEqual(areaOf(items).innerHTML, '<div>הוקלד ולא נשמר עדיין</div>');
  env.NotesView.clear();
});

test('clear מנקה שדות ומצב', async () => {
  const env = setup({ notes: baseNotes, updateNote: async n => n });
  const items = [];
  env.ctx.document.createElement = () => { const e = el(); items.push(e); return e; };
  await env.NotesView.load();
  await noteItems(items)[0].fire('click');
  await new Promise(r => setTimeout(r, 0));
  assert.strictEqual(areaOf(items).innerHTML, '<div>תוכן</div>');
  env.NotesView.clear();
  assert.strictEqual(areaOf(items).innerHTML, '');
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
// פריטי הרשימה של הרינדור האחרון (n פתקים)
const rows = (items, n) => noteItems(items).slice(-n);

async function loaded(opts) {
  const env = setup(opts);
  const items = [];
  env.ctx.document.createElement = () => { const e = el(); items.push(e); return e; };
  await env.NotesView.load();
  return { env, items };
}

test('▲▼: מזיזים את הפתק הפתוח; ה-backend מקבל את הרשימה המלאה בסדר החדש', async () => {
  const { env, items } = await loaded({ notes: three, updateNote: async n => n });
  const up = env.els['note-up-btn'], down = env.els['note-down-btn'];
  click(rows(items, 3)[0]);                // פותחים את א
  await tick();
  assert.strictEqual(up.disabled, true,  'הראשון לא ניתן להעלאה');
  assert.strictEqual(down.disabled, false);

  click(down);                             // א למטה → ב, א, ג
  await tick();
  assert.deepStrictEqual(env.reorders.at(-1), [2, 1, 3]);
  click(down);                             // → ב, ג, א
  await tick();
  assert.deepStrictEqual(env.reorders.at(-1), [2, 3, 1]);
  assert.strictEqual(down.disabled, true, 'האחרון לא ניתן להורדה');
  click(up);
  await tick();
  assert.deepStrictEqual(env.reorders.at(-1), [2, 1, 3]);
  env.NotesView.clear();
});

test('בלי פתק פתוח: ▲▼ ומחיקה מושבתים ולא שולחים כלום', async () => {
  const { env } = await loaded({ notes: three, updateNote: async n => n });
  for (const id of ['note-up-btn', 'note-down-btn', 'delete-note-btn']) {
    assert.strictEqual(env.els[id].disabled, true, id);
    click(env.els[id]);
  }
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
  const firstRender = noteItems(items).slice(0, 3);   // ה-div של כל פתק
  click(firstRender[1]);                                                  // פותחים את ב
  await tick();
  type(items, 'ב ערוך');
  await env.NotesView.flush();
  assert.strictEqual(env.calls.length, 1);

  click(env.els['note-down-btn']);          // ב למטה. אם ב היה קופץ לראש — הסדר היה אחר
  await tick();
  assert.deepStrictEqual(env.reorders.at(-1), [1, 3, 2]);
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
    click(rows(items, 3)[0]);
    await tick();
    click(env.els['note-down-btn']);
    await tick(); await tick();
    assert.strictEqual(env.alerts.length, 1);
    assert.match(env.alerts[0], /סדר הרשימות/);
    assert.strictEqual(env.getNotesCalls(), before + 1, 'צריך סנכרון מחדש');
  } finally { console.error = origError; }
  env.NotesView.clear();
});

test('Alt+חץ מזיז את הפתק הפתוח', async () => {
  const { env, items } = await loaded({ notes: three, updateNote: async n => n });
  const firstRender = noteItems(items).slice(0, 3);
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

// ── טקסט מעוצב בפתקים ────────────────────────────────────────

test('פתק מעוצב נשמר עם html מנוקה וטקסט רגיל לחיפוש; בלי עיצוב — html הוא null', async () => {
  const { env, items } = await loaded({
    notes: three, updateNote: async n => ({ ...three[0], title: n.title, content: n.content, html: n.html }),
  });
  await click(noteItems(items)[0]);
  await tick();

  type(items, '<div>טקסט <b>מודגש</b> <font size="5">גדול</font></div><ul><li>א</li></ul>');
  await env.NotesView.flush();
  const saved = env.calls.at(-1);
  assert.strictEqual(saved.html, '<div>טקסט <b>מודגש</b> <big>גדול</big></div><ul><li>א</li></ul>');
  assert.strictEqual(saved.content, 'טקסט מודגש גדול\n• א');

  type(items, '<div>רק טקסט</div><div>ושורה שנייה</div>');
  await env.NotesView.flush();
  const plain = env.calls.at(-1);
  assert.strictEqual(plain.html, null);
  assert.strictEqual(plain.content, 'רק טקסט\nושורה שנייה');
  env.NotesView.clear();
});

test('פתק שנטען עם html מוצג מנוקה (גם אם ה-html השמור עוין)', async () => {
  const hostile = [{
    id: 1, title: 'x', content: 'c', created_at: 'x', updated_at: 'x',
    html: '<div><b>בסדר</b><img src=x onerror=alert(1)><script>alert(2)</script></div>',
  }];
  const { env, items } = await loaded({ notes: hostile, updateNote: async n => n });
  await click(noteItems(items)[0]);
  await tick();
  assert.strictEqual(areaOf(items).innerHTML, '<div><b>בסדר</b></div>');
  env.NotesView.clear();
});

test('פתק ישן בלי html נפתח כטקסט רגיל, עם שורות', async () => {
  const legacy = [{ id: 1, title: 'ישן', content: 'שורה 1\n\nשורה 3', created_at: 'x', updated_at: 'x' }];
  const { env, items } = await loaded({ notes: legacy, updateNote: async n => n });
  await click(noteItems(items)[0]);
  await tick();
  assert.strictEqual(areaOf(items).innerHTML, '<div>שורה 1</div><div><br></div><div>שורה 3</div>');
  // פתיחה בלבד לא יוצרת שמירה
  assert.strictEqual(await env.NotesView.flush(), true);
  assert.strictEqual(env.calls.length, 0);
  env.NotesView.clear();
});

// ── שמירה שקטה, Ctrl+S וכשל ─────────────────────────────────

const key = (env, ev) => env.docHandlers.keydown.forEach(h => h({ preventDefault() {}, ...ev }));
const shown = env => !env.els['save-indicator'].classList.contains('hidden');
const save = async n => ({ ...three[0], id: n.id, title: n.title, content: n.content });

// כמו ב-HTML: ההודעה מתחילה מוסתרת
async function openFirst(opts) {
  const res = await loaded(opts);
  click(rows(res.items, opts.notes.length)[0]);
  await tick();
  return res;
}

test('שמירה אוטומטית שקטה; Ctrl+S מציג אישור, גם כשאין מה לשמור', async () => {
  const { env, items } = await openFirst({ notes: three, updateNote: save });
  type(items, 'שקט');
  await new Promise(r => setTimeout(r, 1700));
  assert.strictEqual(env.calls.length, 1);
  assert.strictEqual(shown(env), false);
  // פריסה עברית: e.key הוא 'ד', ומה שקובע הוא המקש הפיזי
  key(env, { ctrlKey: true, code: 'KeyS', key: 'ד' });
  await tick();
  assert.strictEqual(shown(env), true);
  assert.match(env.els['save-indicator'].textContent, /נשמר/);
  env.NotesView.clear();
});

test('Ctrl+X בפריסה עברית (key="ס") לא נתפס כשמירה', async () => {
  const { env } = await openFirst({ notes: three, updateNote: save });
  let prevented = false;
  key(env, { ctrlKey: true, code: 'KeyX', key: 'ס', preventDefault() { prevented = true; } });
  await tick();
  assert.strictEqual(prevented, false);
  env.NotesView.clear();
});

test('כשל בשמירה: לא עוזבים את הפתק, וההודעה נשארת עד להצלחה', async () => {
  let fail = true;
  const { env, items } = await openFirst({
    notes: three, updateNote: async n => { if (fail) throw 'boom'; return save(n); },
  });
  const origError = console.error; console.error = () => {};
  try {
    type(items, 'חשוב');
    click(rows(items, 3)[1]);
    await tick();
    assert.strictEqual(env.els['note-title'].value, 'א', 'נשארים בפתק');
    assert.strictEqual(areaOf(items).innerHTML, 'חשוב');
    type(items, 'חשוב מאוד');
    assert.strictEqual(shown(env), true, 'הקלדה לא מסתירה את השגיאה');
    await env.NotesView.load();                      // מעבר טאב לא דורס את העורך
    assert.strictEqual(areaOf(items).innerHTML, 'חשוב מאוד');
    fail = false;
    assert.strictEqual(await env.NotesView.flush(), true);
    assert.strictEqual(shown(env), false);
  } finally { console.error = origError; }
  env.NotesView.clear();
});

// ── חיפוש ────────────────────────────────────────────────────

const lib = [
  { id: 1, title: 'קניות',  content: 'חלב',        created_at: 'x', updated_at: 'x' },
  { id: 2, title: 'Ideas',  content: 'שולחן\u00a0עץ', created_at: 'x', updated_at: 'x' },
  { id: 3, title: 'תזכורת', content: 'לקנות חלב',  created_at: 'x', updated_at: 'x' },
];
// ה-DOM המדומה לא מנקה ילדים ב-innerHTML='', לכן סופרים פריטים שנוצרו מאז החיפוש
function search(env, items, q) {
  const before = noteItems(items).length;
  env.els['note-search'].value = q;
  env.els['note-search'].fire('input');
  return noteItems(items).slice(before);
}

test('חיפוש: בכותרת ובתוכן, בלי תלות ברישיות; הזזה מושבתת', async () => {
  const { env, items } = await openFirst({ notes: lib, updateNote: save });
  assert.deepStrictEqual(search(env, items, 'חלב').map(i => i.dataset.id), [1, 3]);
  assert.deepStrictEqual(search(env, items, 'ideas').map(i => i.dataset.id), [2]);
  assert.deepStrictEqual(search(env, items, 'שולחן עץ').map(i => i.dataset.id), [2]);
  assert.strictEqual(env.els['note-down-btn'].disabled, true);
  assert.strictEqual(env.els['delete-note-btn'].disabled, false);
  key(env, { altKey: true, key: 'ArrowDown' });
  await tick();
  assert.strictEqual(env.reorders.length, 0);

  env.els['note-search-clear'].fire('click');
  assert.strictEqual(env.els['note-down-btn'].disabled, false);
  env.NotesView.clear();
  assert.strictEqual(env.els['note-search'].value, '');
});

test('חיפוש: פתק לא נעלם מהרשימה תוך כדי עריכה, ומחיקה פותחת תוצאה', async () => {
  const { env, items } = await openFirst({
    notes: lib, updateNote: async n => ({ ...lib[0], title: n.title, content: n.content }),
  });
  let question = '';
  env.ctx.confirmDialog = async m => { question = m; return true; };
  search(env, items, 'חלב');
  const before = noteItems(items).length;
  type(items, 'לחם');
  await env.NotesView.flush();
  assert.deepStrictEqual(noteItems(items).slice(before).map(i => i.dataset.id), [1, 3]);

  click(env.els['delete-note-btn']);
  await tick();
  assert.match(question, /"קניות"/);
  assert.strictEqual(env.els['note-title'].value, 'תזכורת');
  env.NotesView.clear();
});

// ── מופעים בתוך הפתק ─────────────────────────────────────────

const txt  = data => ({ nodeType: 3, data });
const node = (nodeName, ...childNodes) => ({ nodeType: 1, nodeName, childNodes });

test('איתור: מילה שחלקה מודגש נמצאת; מופע לא נמשך בין שורות', () => {
  const { ctx } = setup({ notes: [], updateNote: async n => n });
  const a = txt('אמר של'), b = txt('ום'), c = txt('Abc abc');
  const root = node('DIV', node('DIV', a, node('B', b)), node('DIV', c));

  const [hit, ...rest] = ctx.window.NoteFind.locate(root, 'שלום');
  assert.strictEqual(rest.length, 0);
  assert.strictEqual(hit.startNode, a);
  assert.strictEqual(hit.startOffset, 4);
  assert.strictEqual(hit.endNode, b);
  assert.strictEqual(hit.endOffset, 2);

  assert.strictEqual(ctx.window.NoteFind.locate(root, 'ABC').length, 2);
  assert.strictEqual(ctx.window.NoteFind.locate(root, 'וםAbc').length, 0);
  assert.strictEqual(ctx.window.NoteFind.locate(root, '').length, 0);
});

test('ניווט: מונה, Enter ו-Shift+Enter במעגל, ונעילה מנקה', async () => {
  const { env, items } = await openFirst({ notes: lib, updateNote: save });
  areaOf(items).childNodes = [txt('חלב וחלב ועוד חלב')];   // ל-DOM המדומה אין צמתי טקסט
  const count = () => env.els['note-find-count'].textContent;
  const press = shiftKey => env.els['note-search'].fire('keydown', { key: 'Enter', shiftKey, preventDefault() {} });

  search(env, items, 'חלב');
  assert.strictEqual(count(), '1 מתוך 3');
  press(true);
  assert.strictEqual(count(), '3 מתוך 3');
  press(false);
  assert.strictEqual(count(), '1 מתוך 3');
  env.els['note-find-next'].fire('click');
  assert.strictEqual(count(), '2 מתוך 3');

  env.NotesView.clear();
  assert.strictEqual(env.els['note-find'].classList.contains('hidden'), true);
  press(false);
  assert.strictEqual(count(), 'אין מופעים בפתק');
});

test('Ctrl+F פותח חיפוש, Esc סוגר ומנקה; אחרי נעילה לא קורה כלום', async () => {
  const { env } = await openFirst({ notes: lib, updateNote: save });
  const box = env.els['note-search-box'], inp = env.els['note-search'];
  const isOpen = () => !box.classList.contains('hidden');

  let prevented = false;                                   // פריסה עברית: key הוא 'כ'
  key(env, { ctrlKey: true, code: 'KeyF', key: 'כ', preventDefault() { prevented = true; } });
  assert.strictEqual(prevented, true);
  assert.strictEqual(isOpen(), true);

  inp.value = 'חלב';
  inp.fire('input');
  assert.strictEqual(env.els['note-down-btn'].disabled, true);
  key(env, { key: 'Escape' });
  assert.strictEqual(isOpen(), false);
  assert.strictEqual(inp.value, '');
  assert.strictEqual(env.els['note-down-btn'].disabled, false);

  env.NotesView.clear();
  key(env, { ctrlKey: true, code: 'KeyF' });
  assert.strictEqual(isOpen(), false);
});

// ── סגירת החלון (close-guard.js) ────────────────────────────

function withTauri(env, { confirm = true } = {}) {
  const invoked = [], asked = [];
  let close;
  env.ctx.__TAURI__ = {
    tauri: { invoke: async cmd => { invoked.push(cmd); } },
    event: { listen: (_name, fn) => { close = fn; } },
  };
  env.ctx.confirmDialog = async m => { asked.push(m); return confirm; };
  vm.runInContext(fs.readFileSync(path.join(SRC, 'close-guard.js'), 'utf8'), env.ctx);
  return { invoked, asked, close: () => close() };
}

test('סגירה: שומרת את מה שעוד לא נשמר ורק אז סוגרת', async () => {
  const { env, items } = await openFirst({ notes: three, updateNote: save });
  const win = withTauri(env);
  type(items, 'הוקלד רגע לפני הסגירה');
  await win.close();
  assert.strictEqual(env.calls.at(-1).content, 'הוקלד רגע לפני הסגירה');
  assert.deepStrictEqual(win.invoked, ['close_ack', 'close_window']);
  assert.strictEqual(win.asked.length, 0);
  env.NotesView.clear();
});

test('סגירה אחרי כשל בשמירה: שואלים, ו"ביטול" משאיר את החלון פתוח', async () => {
  const { env, items } = await openFirst({ notes: three, updateNote: async () => { throw 'boom'; } });
  const win = withTauri(env, { confirm: false });
  const origError = console.error; console.error = () => {};
  try {
    type(items, 'לא יישמר');
    await win.close();
    assert.strictEqual(win.asked.length, 1);
    assert.deepStrictEqual(win.invoked, ['close_ack']);
  } finally { console.error = origError; }
  env.NotesView.clear();
});

test('סגירה: רשומה ביומן שלא נשמרה — שואלים, ו"ביטול" משאיר את החלון פתוח', async () => {
  const { env } = await openFirst({ notes: three, updateNote: save });
  env.ctx.JournalView = { isDirty: () => true };
  const win = withTauri(env, { confirm: false });
  await win.close();
  assert.strictEqual(win.asked.length, 1);
  assert.deepStrictEqual(win.invoked, ['close_ack']);
  env.NotesView.clear();
});

test('סגירה: רשומה ביומן שלא נשמרה — אישור סוגר את החלון', async () => {
  const { env } = await openFirst({ notes: three, updateNote: save });
  env.ctx.JournalView = { isDirty: () => true };
  const win = withTauri(env, { confirm: true });
  await win.close();
  assert.strictEqual(win.asked.length, 1);
  assert.deepStrictEqual(win.invoked, ['close_ack', 'close_window']);
  env.NotesView.clear();
});

test('סגירה: יומן נקי (או בלי isDirty) — סוגרים בלי לשאול', async () => {
  const { env } = await openFirst({ notes: three, updateNote: save });
  env.ctx.JournalView = { isDirty: () => false };
  const win = withTauri(env);
  await win.close();
  assert.strictEqual(win.asked.length, 0);
  assert.deepStrictEqual(win.invoked, ['close_ack', 'close_window']);
  env.NotesView.clear();
});
