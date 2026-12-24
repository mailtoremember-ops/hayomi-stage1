// בדיקות קצה-לקצה לפאנל החיפוש המתקפל ולאזור הגלילה של טאב ההיסטוריה (index.html האמיתי + mock.js ב-jsdom).
// לא רצות ב-CI (jsdom אינו תלות של הפרויקט). הרצה:
//   npm i --no-save jsdom  &&  TZ=Asia/Jerusalem node --test tests/e2e/
const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const fs     = require('fs');
const http   = require('http');
let JSDOM, VirtualConsole;
try { ({ JSDOM, VirtualConsole } = require('jsdom')); } catch (_) { /* אין jsdom — מדלגים */ }

const SRC = path.join(__dirname, '..', '..', 'src');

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
  const observers = [];                                   // jsdom אין IntersectionObserver — מדמים ולוכדים
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.detail || e.message || e)));
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const srv = await serve();
  const dom = await JSDOM.fromURL(`http://127.0.0.1:${srv.address().port}/index.html?fresh=1`, {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.Element.prototype.scrollIntoView = () => {};
      w.showError = m => errors.push('error: ' + m);
      w.HTMLElement.prototype.showPicker = () => {};
      w.IntersectionObserver = class {
        constructor(cb, opts) { this.cb = cb; this.opts = opts; this.targets = new Set(); observers.push(this); }
        observe(t) { this.targets.add(t); }
        disconnect() { this.targets.clear(); }
      };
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
  const fire  = (el, type) => el.dispatchEvent(new w.Event(type, { bubbles: true }));

  await until(() => typeof w.confirmDialog === 'function' && w.HistoryView && w.API, 'scripts loaded');
  await w.API.isInitialized();
  await sleep(100);
  $('#password-input').value = 'pw1234';
  $('#password-confirm-input').value = 'pw1234';
  click($('#unlock-btn'));
  await until(() => $('#app-shell').classList.contains('visible'), 'unlocked: ' + errors.join('|'));
  return { w, d, $, $$, until, click, fire, errors, sleep, observers };
}

async function seed(t, days) {                            // רשומה אחת בכל יום, ימים שונים
  for (let i = 0; i < days; i++) {
    const day = `2024-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + i % 28).padStart(2, '0')}`;
    await t.w.API.createEntry({ content: 'רשומה ' + i, tone: i === 0 ? 'positive' : null, rating: null,
                                category: i === 0 ? 'מיוחדת' : null }, `${day}T08:00:00.000Z`, day);
  }
}

async function openHistory(t) {
  t.click(t.$('.tab-btn[data-tab="history"]'));
  await t.until(() => !t.$('#tab-history').classList.contains('hidden'), 'history visible');
  await t.sleep(80);
}

const suite = JSDOM ? test : test.skip;
test.after(() => { windows.forEach(w => { try { w.close(); } catch (_) {} }); if (server) server.close(); });

suite('מבנה: הטאב flex בלי גלילה, אזור הרשומות הוא הגולל, והחיפוש מחוצה לו', async () => {
  const t = await boot();
  await openHistory(t);
  const tab = t.$('#tab-history'), list = t.$('#history-entries');
  assert.strictEqual(t.w.getComputedStyle(tab).display, 'flex');
  assert.strictEqual(t.w.getComputedStyle(tab).overflowY, 'hidden');
  assert.strictEqual(t.w.getComputedStyle(list).overflowY, 'auto');
  assert.ok(!list.contains(t.$('.search-bar')), 'שורת החיפוש לא בתוך אזור הגלילה');
  assert.ok(t.$('.search-bar').closest('#tab-history'));
  t.click(t.$('.tab-btn[data-tab="journal"]'));
  await t.sleep(80);
  assert.strictEqual(t.w.getComputedStyle(tab).display, 'none', 'נעלם במעבר טאב');
  assert.deepStrictEqual(t.errors, []);
});

suite('כפתור הפאנל: ברירת מחדל פתוח; לחיצה סוגרת ופותחת, עם aria ותווית', async () => {
  const t = await boot();
  await openHistory(t);
  const btn = t.$('#history-filter-toggle'), wrap = t.$('#history-filters');
  assert.ok(btn.querySelector('svg'), 'האייקון הוצב');
  assert.strictEqual(btn.getAttribute('aria-expanded'), 'true');
  assert.ok(!wrap.classList.contains('collapsed'));
  t.click(btn);
  assert.ok(wrap.classList.contains('collapsed'));
  assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(btn.getAttribute('aria-label'), 'הצג חיפוש');
  t.click(btn);
  assert.ok(!wrap.classList.contains('collapsed'));
  assert.strictEqual(btn.getAttribute('aria-label'), 'הסתר חיפוש');
  assert.deepStrictEqual(t.errors, []);
});

suite('נקודת סימון: רק כשהפאנל סגור ויש סינון פעיל; נעלמת בפתיחה ובניקוי', async () => {
  const t = await boot();
  await seed(t, 3);
  await openHistory(t);
  const btn = t.$('#history-filter-toggle');
  t.click(btn);
  assert.ok(!btn.classList.contains('has-filter'), 'סגור בלי סינון — אין נקודה');
  t.click(btn);

  t.$('#search-text').value = 'רשומה 1';
  t.fire(t.$('#search-text'), 'input');
  await t.sleep(400);                                     // debounce + חיפוש
  assert.strictEqual(t.$$('#history-entries .entry-card').length, 1);
  assert.ok(!btn.classList.contains('has-filter'), 'פתוח — אין נקודה');
  t.click(btn);
  assert.ok(btn.classList.contains('has-filter'), 'סגור עם סינון — יש נקודה');
  assert.strictEqual(t.$$('#history-entries .entry-card').length, 1, 'הסינון נשאר בתוקף כשהפאנל סגור');
  t.click(btn);
  assert.ok(!btn.classList.contains('has-filter'));

  // כל סוג סינון מדליק את הנקודה
  for (const [sel, val, ev] of [['#search-cat', 'מיוחדת', 'input'], ['#search-tone', 'positive', 'change']]) {
    t.$('#search-text').value = '';
    t.$('#search-cat').value = '';
    t.$('#search-tone').value = '';
    t.$(sel).value = val; t.fire(t.$(sel), ev);
    await t.sleep(400);
    t.click(btn);
    assert.ok(btn.classList.contains('has-filter'), sel);
    t.click(btn);
  }

  // ניקוי כשהפאנל סגור (דרך clear של הנעילה) מסיר את הנקודה
  t.click(btn);
  assert.ok(btn.classList.contains('has-filter'));
  t.w.HistoryView.clear();
  assert.ok(!btn.classList.contains('has-filter'));
  assert.strictEqual(t.$('#search-cat').value, '');
  assert.deepStrictEqual(t.errors, []);
});

suite('פוקוס: פתיחה ממקדת את החיפוש; סגירה עם פוקוס בפנים מחזירה אותו לכפתור', async () => {
  const t = await boot();
  await openHistory(t);
  const btn = t.$('#history-filter-toggle'), inp = t.$('#search-text');
  inp.focus();
  t.click(btn);
  assert.strictEqual(t.d.activeElement, btn);
  t.click(btn);
  assert.strictEqual(t.d.activeElement, inp);
});

suite('טעינה הדרגתית: ה-observer נקשר לאזור הגלילה, וממשיך לצייר כשהסנטינל נראה', async () => {
  const t = await boot();
  await seed(t, 60);
  await openHistory(t);
  const list = t.$('#history-entries');
  await t.until(() => t.$$('#history-entries .entry-card').length === 40, 'first chunk');
  const obs = t.observers.at(-1);
  assert.strictEqual(obs.opts.root, list, 'root = אזור הגלילה');
  assert.strictEqual(obs.targets.size, 1);
  obs.cb([{ isIntersecting: true }]);
  assert.strictEqual(t.$$('#history-entries .entry-card').length, 60);
  assert.strictEqual(obs.targets.size, 0, 'אחרי הרשומה האחרונה אין סנטינל');
  assert.deepStrictEqual(t.errors, []);
});

suite('מחיקה בהיסטוריה עדיין עובדת ומרעננת את הרשימה', async () => {
  const t = await boot();
  await seed(t, 3);
  await openHistory(t);
  await t.until(() => t.$$('#history-entries .entry-card').length === 3, '3 cards');
  t.click(t.$('#history-entries button[aria-label="מחיקה"]'));
  await t.until(() => !t.$('#confirm-overlay').classList.contains('hidden'), 'confirm');
  t.click(t.$('#confirm-ok'));
  await t.until(() => t.$$('#history-entries .entry-card').length === 2, 'deleted');
  assert.deepStrictEqual(t.errors, []);
});
