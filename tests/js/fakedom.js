// fakedom.js — אלמנט DOM מדומה פשוט לבדיקות (שדות רגילים + לכידת מאזיני אירועים)
function el() {
  const handlers = {};
  const classes = new Set();
  const e = {
    value: '', textContent: '', innerHTML: '', style: {}, dataset: {}, title: '', className: '',
    children: [], attrs: {},
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c),
      toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
      contains: c => classes.has(c),
    },
    setAttribute(k, v) { e.attrs[k] = String(v); },
    getAttribute(k) { return e.attrs[k]; },
    removeAttribute(k) { delete e.attrs[k]; },
    addEventListener(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    fire(ev, arg) { (handlers[ev] || []).forEach(fn => fn(arg || {})); },
    appendChild(c) { e.children.push(c); return c; },
    append(...cs) { cs.forEach(c => e.children.push(c)); },
    focus() {}, select() {},
    querySelectorAll: () => [],
  };
  return e;
}
module.exports = { el };
