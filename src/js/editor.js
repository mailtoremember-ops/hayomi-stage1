// editor.js v1 — עורך טקסט קטן על contenteditable, בלי ספריות.
//
// • mode 'entry': הדגשה בלבד, ב-Ctrl+B וללא כפתורים — לרשומות יומן
// • mode 'note' : הדגשה, נטוי, קו תחתון, שלושה גדלים, רשימות — לפתקים
//
// העורך עצמו לא סומך על ה-DOM: כל קריאה של התוכן עוברת דרך Sanitize.clean
// (ניקוי ונרמול), וכל הצבה של תוכן עוברת דרך אותו ניקוי. הדבקה מוכנסת כטקסט
// רגיל בלבד. הניקוי רץ בשמירה ובהצגה — לא בכל הקלדה.
//
// שימוש:
//   const ed = Editor.create(hostElement, { mode, placeholder, onInput, className });
//   ed.getValue()  → { content (טקסט רגיל), html (מנוקה, או null אם אין עיצוב), empty }
//   ed.setValue({ content, html })      ed.clear()      ed.focus()      ed.destroy()
(function () {

  const BUTTONS = {
    entry: [],
    note: [
      { cmd: 'bold',      label: 'B', title: 'הדגשה (Ctrl+B)',   cls: 'rte-b', state: true },
      { cmd: 'italic',    label: 'I', title: 'נטוי (Ctrl+I)',    cls: 'rte-i', state: true },
      { cmd: 'underline', label: 'U', title: 'קו תחתון (Ctrl+U)', cls: 'rte-u', state: true },
      { sep: true },
      { cmd: 'size-s', label: 'א', title: 'גופן קטן',  cls: 'rte-size-s' },
      { cmd: 'size-n', label: 'א', title: 'גופן רגיל', cls: 'rte-size-n' },
      { cmd: 'size-l', label: 'א', title: 'גופן גדול', cls: 'rte-size-l' },
      { sep: true },
      { cmd: 'insertUnorderedList', label: '•',  title: 'רשימת נקודות',   cls: 'rte-ul', state: true },
      { cmd: 'insertOrderedList',   label: '1.', title: 'רשימה ממוספרת', cls: 'rte-ol', state: true },
    ],
  };

  // גדלים לפי סקאלת ה-HTML (1–7): קטן=2, רגיל=3, גדול=5 — מנורמלים ב-sanitize.js
  const FONT_SIZE = { 'size-s': '2', 'size-n': '3', 'size-l': '5' };

  function exec(cmd) {
    if (FONT_SIZE[cmd]) document.execCommand('fontSize', false, FONT_SIZE[cmd]);
    else document.execCommand(cmd, false, null);
  }

  function create(host, opts) {
    opts = opts || {};
    const mode = opts.mode === 'entry' ? 'entry' : 'note';

    const root = document.createElement('div');
    root.className = 'rte rte-' + mode + (opts.className ? ' ' + opts.className : '');

    const toolbar = document.createElement('div');
    toolbar.className = 'rte-toolbar';

    const area = document.createElement('div');
    area.className = 'rte-area';
    area.setAttribute('contenteditable', 'true');
    area.setAttribute('role', 'textbox');
    area.setAttribute('aria-multiline', 'true');
    area.setAttribute('data-placeholder', opts.placeholder || '');
    area.dataset.empty = 'true';

    // ── כפתורים ──
    const stateButtons = [];
    BUTTONS[mode].forEach(def => {
      if (def.sep) {
        const sep = document.createElement('span');
        sep.className = 'rte-sep';
        toolbar.appendChild(sep);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rte-btn ' + def.cls;
      btn.textContent = def.label;
      btn.title = def.title;
      // mousedown + preventDefault: הלחיצה לא גונבת את הפוקוס והסימון מהעורך
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => runCommand(def.cmd));
      toolbar.appendChild(btn);
      if (def.state) stateButtons.push({ cmd: def.cmd, el: btn });
    });

    if (BUTTONS[mode].length) root.appendChild(toolbar);
    root.appendChild(area);
    host.textContent = '';
    host.appendChild(root);

    // ── פעולות ──
    function notify() {
      syncEmpty();
      refreshState();
      if (opts.onInput) opts.onInput();
    }

    function runCommand(cmd) {
      if (document.activeElement !== area) area.focus();
      exec(cmd);
      notify();
    }

    function syncEmpty() {
      const hasText = (area.textContent || '').trim() !== '';
      const hasList = typeof area.querySelector === 'function' && !!area.querySelector('li');
      area.dataset.empty = (hasText || hasList) ? 'false' : 'true';
    }

    function refreshState() {
      if (document.activeElement !== area) return;
      stateButtons.forEach(b => {
        let on = false;
        try { on = document.queryCommandState(b.cmd); } catch (_) { /* לא נתמך */ }
        b.el.classList.toggle('active', !!on);
      });
    }

    function inList() {
      try {
        return document.queryCommandState('insertUnorderedList') ||
               document.queryCommandState('insertOrderedList');
      } catch (_) { return false; }
    }

    // ── אירועים ──
    area.addEventListener('focus', () => {
      try {                                    // תגיות (b/i/u/font) ולא style, ושורות כ-div
        document.execCommand('styleWithCSS', false, false);
        document.execCommand('defaultParagraphSeparator', false, 'div');
      } catch (_) { /* לא קריטי */ }
      refreshState();
    });

    area.addEventListener('input', notify);
    area.addEventListener('keyup', refreshState);
    area.addEventListener('mouseup', refreshState);
    document.addEventListener('selectionchange', refreshState);

    area.addEventListener('keydown', e => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !e.shiftKey) {
        // לפי e.code — עובד גם בפריסת מקלדת עברית
        if (e.code === 'KeyB') { e.preventDefault(); runCommand('bold'); return; }
        if (e.code === 'KeyI') {
          e.preventDefault();
          if (mode === 'note') runCommand('italic');       // ברשומות: חסום בכוונה
          return;
        }
        if (e.code === 'KeyU') {
          e.preventDefault();
          if (mode === 'note') runCommand('underline');
          return;
        }
      }
      // Tab בתוך רשימה היה יוצר רשימה מקוננת — לא נתמך
      if (e.key === 'Tab' && inList()) e.preventDefault();
    });

    // הדבקה: טקסט רגיל בלבד (בלי HTML חיצוני)
    area.addEventListener('paste', e => {
      e.preventDefault();
      const cd = e.clipboardData || window.clipboardData;
      const text = cd ? cd.getData('text/plain') : '';
      if (!text) return;
      if (!document.execCommand('insertText', false, text.replace(/\r\n?/g, '\n'))) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount) {
          sel.deleteFromDocument();
          sel.getRangeAt(0).insertNode(document.createTextNode(text));
          sel.collapseToEnd();
        }
      }
      notify();
    });

    // גרירה לתוך העורך — חסומה (היתה מכניסה HTML/קבצים)
    area.addEventListener('dragover', e => e.preventDefault());
    area.addEventListener('drop', e => e.preventDefault());

    // ── API ──
    function getValue() {
      const c = window.Sanitize.clean(area.innerHTML, { mode });
      return { content: c.text, html: c.formatted ? c.html : null, empty: c.empty };
    }

    function setValue(item) {
      const html = item && item.html;
      area.innerHTML = html
        ? window.Sanitize.clean(html, { mode }).html
        : window.Sanitize.fromPlain((item && item.content) || '');
      syncEmpty();
      refreshState();
    }

    function clear() {
      area.innerHTML = '';
      syncEmpty();
    }

    function focus() {
      area.focus();
      try {                                    // סמן בסוף התוכן
        const range = document.createRange();
        range.selectNodeContents(area);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (_) { /* לא קריטי */ }
    }

    // שחרור: המאזין על document לא נעלם מעצמו כשהעורך יוצא מה-DOM
    function destroy() {
      document.removeEventListener('selectionchange', refreshState);
    }

    return { el: root, area, getValue, setValue, clear, focus, destroy };
  }

  window.Editor = { create };

})();
