// harness.js — טוען את קבצי ה-JS של הממשק ב-sandbox עם DOM מדומה,
// כדי לבדוק פונקציות טהורות (תאריך עברי, יום מקומי) ללא דפדפן.
const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const SRC = path.join(__dirname, '..', '..', 'src', 'js');

function fakeElement() {
  const handler = {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'classList') return { add() {}, remove() {}, toggle() {}, contains: () => false };
      if (prop === 'style' || prop === 'dataset') return {};
      if (prop === 'value' || prop === 'textContent' || prop === 'innerHTML') return '';
      if (prop === 'querySelectorAll') return () => [];
      if (prop === 'then') return undefined;           // לא להיראות כמו Promise
      return () => fakeElement();
    },
    set() { return true; },
    apply() { return fakeElement(); },
  };
  return new Proxy(function () {}, handler);
}

function makeContext() {
  const ctx = {
    console,
    Intl, Date, Math, JSON, Promise, parseInt, setTimeout, clearTimeout, setInterval: () => 0,
    localStorage: { getItem: () => null, setItem() {} },
    document: {
      getElementById: () => fakeElement(),
      querySelector: () => fakeElement(),
      querySelectorAll: () => [],
      addEventListener() {},
      documentElement: { style: {} },
      createElement: () => fakeElement(),
    },
  };
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  ctx.window.removeEventListener = () => {};
  ctx.API = { isInitialized: async () => true };
  ctx.window.API = ctx.API;
  vm.createContext(ctx);
  return ctx;
}

function load(ctx, relPath) {
  const code = fs.readFileSync(path.join(SRC, relPath), 'utf8');
  vm.runInContext(code, ctx, { filename: relPath });
}

module.exports = { makeContext, load };
