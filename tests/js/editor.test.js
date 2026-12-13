// בדיקות לעורך (editor.js) מול DOM מדומה: פקודות, קיצורי מקלדת, הדבקה, וערכים.
// התנהגות הדפדפן עצמה (execCommand, selection) נבדקת ידנית באפליקציה.
const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const path   = require('path');
const vm     = require('vm');
const { el } = require('./fakedom');

const SRC = path.join(__dirname, '..', '..', 'src', 'js');

function setup({ inList = false } = {}) {
  const cmds = [];
  const docHandlers = {};
  const ctx = {
    console,
    document: {
      createElement: () => el(),
      addEventListener: (ev, fn) => { (docHandlers[ev] = docHandlers[ev] || []).push(fn); },
      removeEventListener: (ev, fn) => { docHandlers[ev] = (docHandlers[ev] || []).filter(h => h !== fn); },
      execCommand: (cmd, ui, val) => { cmds.push([cmd, val]); return true; },
      queryCommandState: cmd => (inList && /List$/.test(cmd)),
      activeElement: null,
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  ['sanitize.js', 'editor.js'].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f }));
  const make = (mode, opts = {}) => {
    const host = el();
    let inputs = 0;
    const ed = ctx.Editor.create(host, { mode, placeholder: 'כתוב', onInput: () => { inputs++; }, ...opts });
    return { ed, host, inputCount: () => inputs };
  };
  return { ctx, cmds, make, docHandlers };
}

const key = (code, extra = {}) => {
  const ev = { code, key: '', ctrlKey: true, altKey: false, shiftKey: false, defaultPrevented: false,
               preventDefault() { ev.defaultPrevented = true; }, ...extra };
  return ev;
};
const buttons = ed => ed.el.children[0].children.filter(c => c.className && c.className.startsWith('rte-btn'));

test('סרגל הכלים: רשומה — ללא כפתורים; פתק — שמונה כפתורים כולל גדלים ורשימות', () => {
  const { make } = setup();
  const entry = make('entry').ed, note = make('note').ed;
  assert.strictEqual(buttons(entry).length, 0);
  assert.strictEqual(buttons(note).length, 8);
  assert.deepStrictEqual(buttons(note).map(b => b.title).slice(0, 3),
    ['הדגשה (Ctrl+B)', 'נטוי (Ctrl+I)', 'קו תחתון (Ctrl+U)']);
});

test('כפתורים מפעילים את הפקודה הנכונה: עיצוב, שלושת הגדלים ושתי הרשימות', () => {
  const { make, cmds } = setup();
  const { ed, inputCount } = make('note');
  const byTitle = t => buttons(ed).find(b => b.title === t);
  byTitle('הדגשה (Ctrl+B)').fire('click');
  byTitle('נטוי (Ctrl+I)').fire('click');
  byTitle('קו תחתון (Ctrl+U)').fire('click');
  byTitle('גופן קטן').fire('click');
  byTitle('גופן רגיל').fire('click');
  byTitle('גופן גדול').fire('click');
  byTitle('רשימת נקודות').fire('click');
  byTitle('רשימה ממוספרת').fire('click');
  assert.deepStrictEqual(cmds.filter(c => c[0] !== 'styleWithCSS' && c[0] !== 'defaultParagraphSeparator'), [
    ['bold', null], ['italic', null], ['underline', null],
    ['fontSize', '2'], ['fontSize', '3'], ['fontSize', '5'],
    ['insertUnorderedList', null], ['insertOrderedList', null],
  ]);
  assert.strictEqual(inputCount(), 8, 'כל פקודת עיצוב מסמנת שינוי');
});

test('mousedown על כפתור לא גונב את הפוקוס מהעורך', () => {
  const { make } = setup();
  const { ed } = make('note');
  let prevented = false;
  buttons(ed)[0].fire('mousedown', { preventDefault() { prevented = true; } });
  assert.strictEqual(prevented, true);
});

test('Ctrl+B בכל מצב; Ctrl+I / Ctrl+U רק בפתק (ברשומה חסומים)', () => {
  const { make, cmds } = setup();
  const entry = make('entry').ed, note = make('note').ed;

  const kb = key('KeyB'); entry.area.fire('keydown', kb);
  assert.strictEqual(kb.defaultPrevented, true);
  assert.ok(cmds.some(c => c[0] === 'bold'));

  cmds.length = 0;
  const ki = key('KeyI'); entry.area.fire('keydown', ki);
  const ku = key('KeyU'); entry.area.fire('keydown', ku);
  assert.strictEqual(ki.defaultPrevented && ku.defaultPrevented, true, 'חסומים אך לא פועלים');
  assert.ok(!cmds.some(c => c[0] === 'italic' || c[0] === 'underline'));

  note.area.fire('keydown', key('KeyI'));
  note.area.fire('keydown', key('KeyU'));
  assert.ok(cmds.some(c => c[0] === 'italic'));
  assert.ok(cmds.some(c => c[0] === 'underline'));
});

test('קיצורים לפי e.code — עובדים גם כשהמקלדת עברית (e.key אינו "b")', () => {
  const { make, cmds } = setup();
  const { ed } = make('entry');
  ed.area.fire('keydown', key('KeyB', { key: 'נ' }));
  assert.ok(cmds.some(c => c[0] === 'bold'));
});

test('Ctrl+Shift / Alt עם B לא מופעלים כהדגשה', () => {
  const { make, cmds } = setup();
  const { ed } = make('note');
  ed.area.fire('keydown', key('KeyB', { shiftKey: true }));
  ed.area.fire('keydown', key('KeyB', { altKey: true }));
  assert.ok(!cmds.some(c => c[0] === 'bold'));
});

test('Tab בתוך רשימה נחסם (לא יוצר רשימה מקוננת); מחוץ לרשימה — לא נוגעים', () => {
  const inside = setup({ inList: true }).make('note').ed;
  const t1 = { key: 'Tab', ctrlKey: false, preventDefault() { t1.p = true; } };
  inside.area.fire('keydown', t1);
  assert.strictEqual(t1.p, true);

  const outside = setup({ inList: false }).make('note').ed;
  const t2 = { key: 'Tab', ctrlKey: false, preventDefault() { t2.p = true; } };
  outside.area.fire('keydown', t2);
  assert.strictEqual(t2.p, undefined);
});

test('הדבקה: טקסט רגיל בלבד — HTML מהלוח לא נכנס', () => {
  const { make, cmds } = setup();
  const { ed, inputCount } = make('note');
  const ev = {
    preventDefault() { ev.p = true; },
    clipboardData: { getData: t => (t === 'text/plain' ? 'שורה 1\r\nשורה 2' : '<img src=x onerror=alert(1)>') },
  };
  ed.area.fire('paste', ev);
  assert.strictEqual(ev.p, true);
  assert.deepStrictEqual(cmds.at(-1), ['insertText', 'שורה 1\nשורה 2']);
  assert.strictEqual(inputCount(), 1);
});

test('גרירה לתוך העורך חסומה', () => {
  const { make } = setup();
  const { ed } = make('note');
  const ev = { preventDefault() { ev.p = true; } };
  ed.area.fire('drop', ev);
  assert.strictEqual(ev.p, true);
});

test('setValue/getValue: html מנוקה, טקסט רגיל, ו-null כשאין עיצוב', () => {
  const { make } = setup();
  const { ed } = make('note');

  ed.setValue({ content: 'x', html: '<div><b>שלום</b> <script>1</script>עולם</div>' });
  assert.strictEqual(ed.area.innerHTML, '<div><b>שלום</b> עולם</div>');
  let v = ed.getValue();
  assert.deepStrictEqual({ ...v }, { content: 'שלום עולם', html: '<div><b>שלום</b> עולם</div>', empty: false });

  ed.setValue({ content: 'שורה\n\nעוד' });                       // טקסט רגיל, בלי html
  assert.strictEqual(ed.area.innerHTML, '<div>שורה</div><div><br></div><div>עוד</div>');
  v = ed.getValue();
  assert.strictEqual(v.html, null, 'בלי עיצוב — לא נשמר html');
  assert.strictEqual(v.content, 'שורה\n\nעוד');
});

test('מצב רשומה: html עם נטוי/גודל/רשימה מנוקה להדגשה בלבד', () => {
  const { make } = setup();
  const { ed } = make('entry');
  ed.setValue({ content: 'x', html: '<div><i>a</i><big><b>b</b></big></div><ul><li>c</li></ul>' });
  assert.strictEqual(ed.area.innerHTML, '<div>a<b>b</b></div><div>c</div>');
});

test('empty / clear', () => {
  const { make } = setup();
  const { ed } = make('note');
  assert.strictEqual(ed.getValue().empty, true);
  ed.area.innerHTML = '<div><br></div><div> </div>';
  assert.strictEqual(ed.getValue().empty, true);
  ed.area.innerHTML = '<div>טקסט</div>';
  assert.strictEqual(ed.getValue().empty, false);
  ed.clear();
  assert.strictEqual(ed.area.innerHTML, '');
  assert.strictEqual(ed.getValue().empty, true);
});

test('אחרי הקלדה, getValue קורא את ה-DOM העדכני (גם תוכן עוין שהוכנס ידנית)', () => {
  const { make } = setup();
  const { ed } = make('entry');
  ed.area.innerHTML = '<div onclick="x()">טקסט<img src=x onerror=alert(1)></div>';
  assert.deepStrictEqual({ ...ed.getValue() }, { content: 'טקסט', html: null, empty: false });
});

test('destroy: המאזין על document משוחרר, ולא נשאר אחד לכל עריכה', () => {
  const { make, docHandlers } = setup();
  const a = make('entry').ed, b = make('entry').ed;
  assert.strictEqual(docHandlers.selectionchange.length, 2);
  a.destroy();
  assert.strictEqual(docHandlers.selectionchange.length, 1);
  b.destroy();
  assert.strictEqual(docHandlers.selectionchange.length, 0);
});
