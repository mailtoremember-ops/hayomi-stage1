// הרצה:  TZ=Asia/Jerusalem node --test tests/js
const test   = require('node:test');
const assert = require('node:assert');
const { makeContext, load } = require('./harness');

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const inJerusalem = TZ === 'Asia/Jerusalem';

function utilCtx() {
  const ctx = makeContext();
  load(ctx, 'util.js');
  return ctx.window.Util;
}

function appCtx() {
  const ctx = makeContext();
  load(ctx, 'app.js');
  return ctx.window;
}

test('הבדיקות רצות באזור הזמן של ישראל', () => {
  assert.strictEqual(TZ, 'Asia/Jerusalem',
    'יש להריץ עם TZ=Asia/Jerusalem — אחרת בדיקות אזור הזמן חסרות משמעות');
});

test('dayKey: רשומה בין 00:00 ל-02:00 נשארת ביום המקומי (ולא ביום ה-UTC הקודם)', { skip: !inJerusalem }, () => {
  const { dayKey } = utilCtx();
  const d = new Date(2024, 0, 15, 0, 30);            // 15 בינואר, 00:30 שעון ישראל
  assert.strictEqual(d.toISOString().slice(0, 10), '2024-01-14');   // זה הבאג שהיה
  assert.strictEqual(dayKey(d), '2024-01-15');                      // וזה התיקון
});

test('dayKey: קיץ (UTC+3) — 01:30 נשאר ביום המקומי', { skip: !inJerusalem }, () => {
  const { dayKey } = utilCtx();
  const d = new Date(2024, 6, 10, 1, 30);
  assert.strictEqual(d.toISOString().slice(0, 10), '2024-07-09');
  assert.strictEqual(dayKey(d), '2024-07-10');
});

test('dayKey: ריפוד אפסים', () => {
  const { dayKey } = utilCtx();
  assert.strictEqual(dayKey(new Date(2024, 2, 5, 12)), '2024-03-05');
});

test('shiftDay: חודשים, שנים ומעבר שעון קיץ', () => {
  const { dayKey, shiftDay } = utilCtx();
  assert.strictEqual(dayKey(shiftDay(new Date(2024, 2, 1, 12), -1)), '2024-02-29');   // שנה מעוברת
  assert.strictEqual(dayKey(shiftDay(new Date(2024, 11, 31, 12), +1)), '2025-01-01');
  // 29.3.2024 — מעבר לשעון קיץ בישראל; יום קלנדרי אחד קדימה, לא 24 שעות
  assert.strictEqual(dayKey(shiftDay(new Date(2024, 2, 28, 23, 30), +1)), '2024-03-29');
  assert.strictEqual(dayKey(shiftDay(new Date(2024, 2, 29, 23, 30), +1)), '2024-03-30');
});

test('shiftDay: לא משנה את התאריך המקורי', () => {
  const { shiftDay } = utilCtx();
  const d = new Date(2024, 5, 1, 12);
  shiftDay(d, 5);
  assert.strictEqual(d.getDate(), 1);
});

test('תאריך עברי: א בתשרי תשפ"ה (ראש השנה)', () => {
  const w = appCtx();
  assert.strictEqual(w.toHebrewDate(new Date(2024, 9, 3, 12)), `יום חמישי, א' בתשרי תשפ"ה`);
});

test('תאריך עברי: ט"ו בתשרי (טו ולא י"ה)', () => {
  const w = appCtx();
  assert.strictEqual(w.toHebrewDate(new Date(2024, 9, 17, 12)), `יום חמישי, ט"ו בתשרי תשפ"ה`);
});

test('תאריך עברי: ט"ז (טז ולא י"ו)', () => {
  const w = appCtx();
  const out = w.toHebrewDate(new Date(2024, 9, 18, 12));
  assert.ok(out.includes('ט"ז'), out);
});

test('תאריך עברי: "יום" מופיע פעם אחת בלבד', () => {
  const w = appCtx();
  const out = w.toHebrewDate(new Date(2024, 9, 3, 12));
  assert.strictEqual(out.split('יום').length - 1, 1, out);
});

test('תאריך עברי: השנה הנוכחית (5787) מוצגת כתשפ"ז', () => {
  const w = appCtx();
  // 1 בתשרי תשפ"ז = 12 בספטמבר 2026
  const out = w.toHebrewDate(new Date(2026, 8, 12, 12));
  assert.ok(out.endsWith(`תשפ"ז`), out);
});
