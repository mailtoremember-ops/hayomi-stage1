// find.js — איתור והארה של מופעי טקסט בתוך אזור הכתיבה.
//
// ההארה נעשית ב-CSS Custom Highlight API: צובעים Range-ים בלי לגעת ב-DOM של
// העורך, ולכן שום סימון לא יכול להישמר בתוך הפתק.

(function () {

  // תגיות ששוברות שורה: מופע לא נמשך מעבר להן (שאר התגיות הן עיצוב בתוך שורה)
  const LINE_BREAKS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'BR']);

  // השוואה בלי תלות ברישיות; אורך המחרוזת נשמר, כדי שמיקומים יתאימו לטקסט המקורי
  const normalize = s => String(s || '')
    .replace(/ /g, ' ')
    .replace(/./gsu, c => { const low = c.toLowerCase(); return low.length === c.length ? low : c; });

  // מחזיר את המופעים (ללא חפיפה) כקצוות בתוך צמתי הטקסט שמתחת ל-root
  function locate(root, query) {
    const needle = normalize(query);
    if (!needle) return [];

    let text = '';
    const parts = [];                               // { node, start }
    // דגל ולא text.endsWith: בדיקה על מחרוזת שנבנית בהדרגה מאטה מאוד פתקים גדולים
    let atLineStart = true;
    const breakLine = () => { if (!atLineStart) { text += '\n'; atLineStart = true; } };
    (function walk(node) {
      for (const child of node.childNodes || []) {
        if (child.nodeType === 3) {
          parts.push({ node: child, start: text.length });
          text += child.data;
          if (child.data) atLineStart = child.data.endsWith('\n');
        } else {
          const block = LINE_BREAKS.has(child.nodeName);
          if (block) breakLine();
          walk(child);
          if (block) breakLine();
        }
      }
    })(root);

    const hay = normalize(text);
    const found = [];
    let p = 0;
    // הצומת שבו נמצא התו במיקום pos (המיקומים רק עולים, ולכן הסריקה חד-כיוונית)
    const at = pos => {
      while (p + 1 < parts.length && parts[p + 1].start <= pos) p++;
      return { node: parts[p].node, offset: pos - parts[p].start };
    };
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
      const from = at(i);
      const to   = at(i + needle.length - 1);
      found.push({ startNode: from.node, startOffset: from.offset,
                   endNode: to.node, endOffset: to.offset + 1 });
    }
    return found;
  }

  function create(area) {
    let ranges  = [];
    let current = 0;
    let query   = '';

    function paint() {
      const registry = window.CSS && window.CSS.highlights;
      if (!registry) return;                        // דפדפן ישן: ניווט בלי צבע
      registry.delete('note-find');
      registry.delete('note-find-current');
      if (!ranges.length) return;
      registry.set('note-find', new window.Highlight(...ranges));
      const top = new window.Highlight(ranges[current]);
      top.priority = 1;
      registry.set('note-find-current', top);
    }

    // גלילה של אזור הכתיבה בלבד, ורק אם המופע מחוץ לתצוגה
    function reveal() {
      const range = ranges[current];
      if (!range || !range.getBoundingClientRect) return;
      const hit  = range.getBoundingClientRect();
      const view = area.getBoundingClientRect();
      if (hit.top < view.top || hit.bottom > view.bottom) {
        area.scrollTop += hit.top - view.top - (view.height - hit.height) / 2;
      }
    }

    // keepPosition: רענון אחרי הקלדה — נשארים על אותו מספר מופע ולא גוללים
    function search(q, { keepPosition = false } = {}) {
      query  = q;
      ranges = locate(area, query).map(m => {
        const r = document.createRange();
        r.setStart(m.startNode, m.startOffset);
        r.setEnd(m.endNode, m.endOffset);
        return r;
      });
      current = keepPosition ? Math.max(0, Math.min(current, ranges.length - 1)) : 0;
      paint();
      if (!keepPosition) reveal();
    }

    // מעבר למופע הבא (1) או הקודם (-1), במעגל
    function step(delta) {
      if (!ranges.length) return;
      current = (current + delta + ranges.length) % ranges.length;
      paint();
      reveal();
    }

    function clear() {
      ranges  = [];                                 // בנעילה: לא משאירים הפניות לטקסט
      current = 0;
      query   = '';
      paint();
    }

    return {
      search, step, clear,
      refresh:  () => search(query, { keepPosition: true }),
      position: () => ({ index: ranges.length ? current + 1 : 0, total: ranges.length }),
    };
  }

  window.NoteFind = { create, locate };

})();
