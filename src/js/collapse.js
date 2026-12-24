// collapse.js — קיצור רשומות ארוכות עם "הצג עוד" (ליומן ולהיסטוריה)
(function () {

  const KEY = 'preview_lines';
  const DEFAULT = 6;
  const SLACK = 2;                       // חריגה של עד 2 שורות מוצגת במלואה

  const expanded = new Set();            // מזהי רשומות שנפתחו (נשמר גם אחרי רינדור מחדש)
  const states = new WeakMap();          // content → { id, btn, query }

  function lines() {                     // 0 = ללא הגבלה
    const n = parseInt(localStorage.getItem(KEY) ?? DEFAULT, 10);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT;
  }

  // האם מילת החיפוש נמצאת מתחת לקו החיתוך
  function matchHidden(content, query, limit) {
    const hit = window.NoteFind?.locate(content, query)[0];
    if (!hit) return false;
    const r = document.createRange();
    r.setStart(hit.startNode, hit.startOffset);
    r.setEnd(hit.endNode, hit.endOffset);
    return r.getBoundingClientRect().bottom - content.getBoundingClientRect().top > limit;
  }

  function update(content) {
    const s = states.get(content);
    if (!s || !content.clientWidth) return;          // עדיין לא מוצג — ה-observer יקרא שוב
    const n  = lines();
    const lh = parseFloat(getComputedStyle(content).lineHeight) || 22;
    const long = n > 0 && content.scrollHeight > (n + SLACK) * lh + 1;

    if (long && s.query) {
      if (matchHidden(content, s.query, n * lh)) expanded.add(s.id);
      s.query = null;                                // פעם אחת, כדי שאפשר יהיה לסגור
    }
    const clamp = long && !expanded.has(s.id);
    content.style.maxHeight = clamp ? `${n * lh}px` : '';
    content.classList.toggle('clamped', clamp);
    s.btn.hidden = !long;
    s.btn.textContent = clamp ? 'הצג עוד' : 'הצג פחות';
    s.btn.setAttribute('aria-expanded', String(!clamp));
  }

  const observer = window.ResizeObserver && new ResizeObserver(items =>
    requestAnimationFrame(() => items.forEach(i => update(i.target))));

  // נקרא אחרי שהתוכן כבר בתוך הכרטיס
  function attach(content, id, query) {
    if (!observer) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'show-more-btn';
    btn.hidden = true;
    btn.addEventListener('click', () => {
      const closing = expanded.delete(id);
      if (!closing) expanded.add(id);
      update(content);
      if (closing) content.parentElement.scrollIntoView({ block: 'nearest' });
    });
    content.after(btn);
    content.classList.add('collapsible');
    states.set(content, { id, btn, query });
    observer.observe(content);
    queueMicrotask(() => update(content));         // מקצרים לפני הציור הראשון
  }

  function setLines(n) {
    localStorage.setItem(KEY, n);
    expanded.clear();
    document.querySelectorAll('.entry-content.collapsible').forEach(update);
  }

  window.Collapse = { attach, lines, setLines };

})();
