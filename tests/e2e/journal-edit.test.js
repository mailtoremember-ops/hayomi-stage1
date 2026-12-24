// בדיקות קצה-לקצה לעריכה במקום ול-composer, מול index.html האמיתי ו-mock.js ב-jsdom.
// לא רצות ב-CI (ה-glob שם הוא tests/js/*.test.js): jsdom אינו תלות של הפרויקט.
// הרצה:  npm i --no-save jsdom  &&  TZ=Asia/Jerusalem node --test tests/e2e/
const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const fs   = require('fs');
const http = require('http');
let JSDOM, VirtualConsole;
try { ({ JSDOM, VirtualConsole } = require('jsdom')); } catch (_) { /* אין jsdom — מדלגים */ }

const SRC = path.join(__dirname, '..', '..', 'src');

// מגישים את src/ משרת מקומי: localStorage לא זמין ב-origin של file://,
// וגם כך הבדיקה לא תלויה בגרסת jsdom (API טעינת המשאבים השתנה בין גרסאות)
let server = null;
function serve() {
  if (server) return server;
  server = http.createServer((req, res) => {
    try {
      const file = path.join(SRC, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!file.startsWith(SRC)) throw new Error('outside');
      const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
      res.writeHead(200, { 'content-type': type + '; charset=utf-8' });
      res.end(fs.readFileSync(file));
    } catch (_) { res.writeHead(404); res.end(); }
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => { server.unref(); r(server); }));
}

const windows = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function boot() {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.detail || e.message || e)));
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const srv = await serve();
  const dom = await JSDOM.fromURL(`http://127.0.0.1:${srv.address().port}/index.html`, {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.Element.prototype.scrollIntoView = () => {};
      w.showError = m => errors.push('error: ' + m);
      w.HTMLElement.prototype.showPicker = () => {};
    },
  });
  const w = dom.window, d = w.document;
  windows.push(w);
  const $ = (s, r) => (r || d).querySelector(s);
  const $$ = (s, r) => Array.from((r || d).querySelectorAll(s));
  const until = async (fn, msg) => {
    for (let i = 0; i < 250; i++) { const v = fn(); if (v) return v; await sleep(20); }
    assert.fail('timeout: ' + msg);
  };
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  const type = (area, text) => { area.innerHTML = text; area.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const key = (el, k) => el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  // app.js מחבר את מאזיני הנעילה רק אחרי שהסקריפטים נטענו (resources: 'usable' הוא אסינכרוני)
  await until(() => typeof w.confirmDialog === 'function' && w.JournalView && w.API, 'scripts loaded');
  await w.API.isInitialized();
  await sleep(100);
  $('#password-input').value = 'demo';
  click($('#unlock-btn'));
  await until(() => $('#app-shell').classList.contains('visible'),
              'unlocked (lock-error: ' + $('#lock-error').textContent + '; ' + errors.join('|') + ')');
  await sleep(150);
  return { w, d, $, $$, until, click, type, key, errors, sleep };
}

// הוספת רשומה דרך הפאנל, ומחזירה את הכרטיס שנוצר
async function addViaPanel(t, text) {
  const { $, $$, click, type, until } = t;
  const before = $$('#journal-entries .entry-card').length;
  click($('#journal-fab'));
  type($('#entry-panel .rte-area'), text);
  click($('#entry-panel .submit-btn'));
  await until(() => $$('#journal-entries .entry-card').length === before + 1, 'entry added');
  return $$('#journal-entries .entry-card').pop();
}

const suite = JSDOM ? test : test.skip;

// חלונות jsdom מחזיקים טיימרים (setInterval של חצות, נעילה אוטומטית) — בלי סגירה התהליך לא יוצא
test.after(() => { windows.forEach(w => { try { w.close(); } catch (_) {} }); if (server) server.close(); });

suite('אין יותר חלון עריכה; עריכה פותחת composer בתוך הכרטיס', async () => {
  const t = await boot();
  assert.strictEqual(t.$('#edit-modal'), null);
  const card = await addViaPanel(t, 'שלום עולם');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const editing = await t.until(() => t.$('.entry-card.editing'), 'editing card');
  assert.ok(t.$('.rte-area', editing));
  assert.strictEqual(t.$('.rte-area', editing).textContent, 'שלום עולם');
  assert.strictEqual(t.$$('.entry-card.editing').length, 1);
  assert.deepStrictEqual(t.errors, []);
});

suite('שמירה: טקסט, אופי, דירוג וקטגוריה נשמרים ב-backend ומוצגים בכרטיס', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'לפני');
  const id = card.dataset.id;
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.type(t.$('.rte-area', ed), 'אחרי');
  t.click(t.$('.meta-toggle-btn', ed));
  t.click(t.$('.tone-btn', ed));                                  // כפתור האופי
  t.click(t.$('.tone-popup [data-tone="positive"]', ed));
  assert.ok(t.$('.entry-card.editing').classList.contains('tone-positive'), 'רצועת הצבע מתעדכנת מיד');
  t.click(t.$('.rating-btn', ed));
  t.click(t.$('.rating-popup [data-val="7"]', ed));
  t.$('.cat-text-input', ed).value = 'בדיקה';
  t.$('.cat-text-input', ed).dispatchEvent(new t.w.Event('input', { bubbles: true }));
  t.click(t.$('.submit-btn', ed));
  await t.until(() => !t.$('.entry-card.editing'), 'edit closed');
  const saved = t.$(`#journal-entries .entry-card[data-id="${id}"]`);
  assert.ok(saved.textContent.includes('אחרי'));
  assert.ok(saved.textContent.includes('חיובי') && saved.textContent.includes('7') && saved.textContent.includes('בדיקה'));
  const day = t.w.Util.dayKey(new Date());
  const stored = (await t.w.API.getEntriesByDay(day)).find(e => String(e.id) === String(id));
  assert.strictEqual(stored.content, 'אחרי');
  assert.strictEqual(stored.tone, 'positive');
  assert.strictEqual(stored.rating, 7);
  assert.strictEqual(stored.category, 'בדיקה');
  assert.deepStrictEqual(t.errors, []);
});

suite('Escape וכפתור ביטול מחזירים את הכרטיס כמות שהיה', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'מקורי');
  for (const how of ['esc', 'btn']) {
    t.click(t.$('button[aria-label="עריכה"]', t.$$('#journal-entries .entry-card').pop()));
    const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
    t.type(t.$('.rte-area', ed), 'שונה');
    if (how === 'esc') t.key(t.$('.rte-area', ed), 'Escape'); else t.click(t.$('.cancel-btn', ed));
    await t.until(() => !t.$('.entry-card.editing'), 'closed');
    assert.ok(t.$$('#journal-entries .entry-card').pop().textContent.includes('מקורי'));
  }
  assert.deepStrictEqual(t.errors, []);
});

suite('שמירה של רשומה ריקה לא נשלחת — נשארים בעריכה', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'x');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.type(t.$('.rte-area', ed), '');
  t.click(t.$('.submit-btn', ed));
  await t.sleep(80);
  assert.ok(t.$('.entry-card.editing'), 'ריק — נשארים בעריכה');
});

suite('מעבר יום עם שינויים שלא נשמרו שואל; "ביטול" משאיר בעריכה', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'טיוטה');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.click(t.$('#date-prev'));                                   // בלי שינוי — עובר בשקט
  await t.until(() => !t.$('.entry-card.editing'), 'closed silently');
  t.click(t.$('#date-next'));
  await t.sleep(150);
  t.click(t.$('button[aria-label="עריכה"]', t.$$('#journal-entries .entry-card').pop()));
  const ed2 = await t.until(() => t.$('.entry-card.editing'), 'editing again');
  t.type(t.$('.rte-area', ed2), 'שונה!');
  const before = t.$('#journal-date-greg').textContent;
  t.click(t.$('#date-prev'));
  await t.until(() => !t.$('#confirm-overlay').classList.contains('hidden'), 'confirm shown');
  t.click(t.$('#confirm-no'));
  await t.sleep(80);
  assert.ok(t.$('.entry-card.editing'), 'נשארים בעריכה');
  assert.strictEqual(t.$('#journal-date-greg').textContent, before);
  assert.strictEqual(t.$('.entry-card.editing .rte-area').textContent, 'שונה!');
  t.click(t.$('#date-prev'));
  await t.until(() => !t.$('#confirm-overlay').classList.contains('hidden'), 'confirm again');
  t.click(t.$('#confirm-ok'));
  await t.until(() => t.$('#journal-date-greg').textContent !== before, 'navigated');
  assert.ok(!t.$('.entry-card.editing'));
  assert.deepStrictEqual(t.errors, []);
});

suite('הוספת רשומה מהפאנל באמצע עריכה לא מוחקת את הטקסט שבעריכה', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'ראשונה');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.type(t.$('.rte-area', ed), 'עריכה באמצע');
  await addViaPanel(t, 'שנייה');
  await t.sleep(150);
  const still = t.$('.entry-card.editing');
  assert.ok(still, 'העריכה שרדה');
  assert.strictEqual(t.$('.rte-area', still).textContent, 'עריכה באמצע');
  assert.strictEqual(t.$$('#journal-entries .entry-card').length >= 2, true);
});

suite('מעבר טאב וחזרה לא דורס עריכה', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'טאב');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.type(t.$('.rte-area', ed), 'טקסט שלא נשמר');
  t.click(t.$('.tab-btn[data-tab="history"]'));
  await t.sleep(150);
  t.click(t.$('.tab-btn[data-tab="journal"]'));
  await t.sleep(200);
  const still = t.$('.entry-card.editing');
  assert.ok(still);
  assert.strictEqual(t.$('.rte-area', still).textContent, 'טקסט שלא נשמר');
  assert.deepStrictEqual(t.errors, []);
});

suite('נעילה באמצע עריכה: לא נשאר טקסט מפוענח ב-DOM', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'סוד גדול');
  t.click(t.$('button[aria-label="עריכה"]', card));
  await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.type(t.$('.entry-card.editing .rte-area'), 'סוד גדול מאוד');
  t.w.JournalView.clear();
  assert.ok(!t.$('.entry-card.editing'));
  assert.ok(!t.d.body.textContent.includes('סוד גדול'));
  assert.deepStrictEqual(t.errors, []);
});

suite('חלון האופי והדירוג בכרטיס נפתחים כלפי מטה ונסגרים בלחיצה בחוץ', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'פופאפ');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.click(t.$('.meta-toggle-btn', ed));
  t.click(t.$('.rating-btn', ed));
  assert.ok(!t.$('.rating-popup', ed).classList.contains('hidden'));
  t.click(t.d.body);
  assert.ok(t.$('.rating-popup', ed).classList.contains('hidden'));
});

suite('הפאנל משתמש באותו composer: אופי, דירוג וקטגוריה נשמרים, והוא מתאפס בפתיחה מחדש', async () => {
  const t = await boot();
  const panel = t.$('#entry-panel');
  assert.strictEqual(t.$('#new-entry-editor'), null, 'ה-HTML הכפול נמחק');
  assert.strictEqual(t.$$('.rating-popup').length, 1, 'חלון דירוג אחד בלבד — של הפאנל');
  t.click(t.$('#journal-fab'));
  t.type(t.$('.rte-area', panel), 'מהפאנל');
  t.click(t.$('.meta-toggle-btn', panel));
  t.click(t.$('.tone-btn', panel));
  t.click(t.$('.tone-popup [data-tone="negative"]', panel));
  t.click(t.$('.rating-btn', panel));
  t.click(t.$('.rating-popup [data-val="3"]', panel));
  t.$('.cat-text-input', panel).value = 'עבודה';
  const before = t.$$('#journal-entries .entry-card').length;
  t.click(t.$('.submit-btn', panel));
  await t.until(() => t.$$('#journal-entries .entry-card').length === before + 1, 'added');
  const card = t.$$('#journal-entries .entry-card').pop();
  assert.ok(card.classList.contains('tone-negative'));
  assert.ok(card.textContent.includes('שלילי') && card.textContent.includes('3') && card.textContent.includes('עבודה'));
  // פתיחה מחדש: הכול מתאפס
  t.click(t.$('#journal-fab'));
  assert.strictEqual(t.$('.rte-area', panel).textContent, '');
  assert.strictEqual(t.$('.cat-text-input', panel).value, '');
  assert.strictEqual(t.$('.tone-btn', panel).textContent, 'אופי');
  assert.strictEqual(t.$('.rating-btn', panel).textContent, 'דירוג');
  assert.ok(t.$('.panel-meta-row', panel).classList.contains('hidden'));
  assert.deepStrictEqual(t.errors, []);
});

suite('טיוטה בפאנל ועריכה בכרטיס בלתי תלויות: שני composers חיים במקביל', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'קיימת');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  t.type(t.$('.rte-area', ed), 'עריכה');
  t.click(t.$('.meta-toggle-btn', ed));
  t.click(t.$('.rating-btn', ed));
  t.click(t.$('.rating-popup [data-val="9"]', ed));
  // הפאנל לא הושפע מהכרטיס
  assert.strictEqual(t.$('#entry-panel .rating-btn').textContent, 'דירוג');
  assert.strictEqual(t.$('.rating-btn', ed).textContent, '9');
});

suite('טאב היומן הוא flex (אחרת אזור הרשומות לא גולל), ונעלם כשעוברים טאב', async () => {
  const t = await boot();
  const tab = t.$('#tab-journal');
  assert.strictEqual(t.w.getComputedStyle(tab).display, 'flex');
  t.click(t.$('.tab-btn[data-tab="history"]'));
  await t.sleep(100);
  assert.strictEqual(t.w.getComputedStyle(tab).display, 'none');
});

suite('טיוטה בפאנל נשמרת אחרי סגירה בלי שליחה, ו-isDirty משקף אותה', async () => {
  const t = await boot();
  const panel = t.$('#entry-panel');
  assert.strictEqual(t.w.JournalView.isDirty(), false);
  t.click(t.$('#journal-fab'));
  t.type(t.$('.rte-area', panel), 'טיוטה שלא נשלחה');
  assert.strictEqual(t.w.JournalView.isDirty(), true);
  t.key(t.w.document, 'Escape');                         // סוגר את הפאנל
  assert.ok(panel.classList.contains('panel-hidden'));
  t.click(t.$('#journal-fab'));                          // פותחים שוב
  assert.strictEqual(t.$('.rte-area', panel).textContent, 'טיוטה שלא נשלחה');
  // אחרי שליחה — הטיוטה מתנקה והמצב נקי
  const before = t.$$('#journal-entries .entry-card').length;
  t.click(t.$('.submit-btn', panel));
  await t.until(() => t.$$('#journal-entries .entry-card').length === before + 1, 'added');
  assert.strictEqual(t.w.JournalView.isDirty(), false);
  t.click(t.$('#journal-fab'));
  assert.strictEqual(t.$('.rte-area', panel).textContent, '');
  assert.deepStrictEqual(t.errors, []);
});

suite('עריכה במקום שלא נשמרה נחשבת מלוכלכת', async () => {
  const t = await boot();
  const card = await addViaPanel(t, 'מקורי');
  t.click(t.$('button[aria-label="עריכה"]', card));
  const ed = await t.until(() => t.$('.entry-card.editing'), 'editing');
  assert.strictEqual(t.w.JournalView.isDirty(), false);
  t.type(t.$('.rte-area', ed), 'שונה');
  assert.strictEqual(t.w.JournalView.isDirty(), true);
});
