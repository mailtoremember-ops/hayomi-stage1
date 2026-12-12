// sanitize.js v1 — ניקוי ונרמול של טקסט מעוצב
//
// העיקרון: לא "מסננים" HTML קיים — קוראים אותו ובונים מחדש מסמך חדש מאוצר מילים
// סגור. הפלט מכיל רק את התגיות  div  br  b  i  u  small  big  ul  ol  li
// בלי אף מאפיין (attribute), וכל טקסט עובר escape. לכן הפלט בטוח מעצם הבנייה:
// אין בו script, אין מאפייני אירועים, אין style ואין קישורים — לא משנה מה נכנס.
//
// שני מצבים:
//   'note'  — הדגשה, נטוי, קו תחתון, שלושה גדלים, רשימות
//   'entry' — הדגשה בלבד (שאר העיצוב נשמט, רשימות הופכות לשורות רגילות)
//
// קלט שאינו תקין (תגיות שבורות, ישויות לא מוכרות, תווי בקרה) לא זורק שגיאה.
(function () {

  // ── אוצר מילים ──────────────────────────────────────────────

  // תגיות שמשמען הפרדת שורה/בלוק (התוכן נשמר, התגית עצמה לא)
  const BLOCK = new Set([
    'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'section',
    'article', 'header', 'footer', 'aside', 'nav', 'main', 'table', 'thead', 'tbody',
    'tfoot', 'tr', 'td', 'th', 'caption', 'form', 'fieldset', 'legend', 'figure',
    'figcaption', 'dl', 'dt', 'dd', 'address', 'center', 'details', 'summary', 'hr',
  ]);

  // תגיות שהתוכן שלהן נזרק לגמרי (לא רק התגית)
  const DROP_CONTENT = new Set([
    'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'textarea',
    'title', 'head', 'svg', 'math', 'select', 'option', 'applet', 'frameset', 'xmp',
    'plaintext', 'noembed', 'noframes',
  ]);

  // תגיות שמשפיעות על סגנון הטקסט שבתוכן
  const STYLE_TAGS = new Set([
    'b', 'strong', 'i', 'em', 'u', 'ins', 'small', 'big', 'font', 'span',
  ]);

  const MAX_ENTITY_CODEPOINT = 0x10FFFF;

  // ── ישויות HTML ─────────────────────────────────────────────

  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  function decodeEntities(s) {
    if (s.indexOf('&') === -1) return s;
    return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,8});/g, (m, body) => {
      if (body[0] === '#') {
        const cp = body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        if (cp === 0xA0) return ' ';
        if (cp === 10) return '\n';
        // תווי בקרה, surrogates וערכים מחוץ לטווח — נשמטים
        if (cp < 0x20 || (cp >= 0x7F && cp < 0xA0) || (cp >= 0xD800 && cp <= 0xDFFF) ||
            cp > MAX_ENTITY_CODEPOINT) return '';
        return String.fromCodePoint(cp);
      }
      const v = NAMED[body.toLowerCase()];
      return v === undefined ? m : v;        // ישות לא מוכרת — נשארת כטקסט (ותעבור escape)
    });
  }

  function escapeText(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // תווי בקרה (חוץ משורה חדשה) — נמחקים; טאב ו-NBSP הופכים לרווח
  function stripControls(s) {
    return s.replace(/[\t\u00A0]/g, ' ').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  }

  // ── מאפיינים וסגנון ─────────────────────────────────────────

  function parseAttrs(s) {
    const out = {};
    const re = /([^\s=\/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const k = m[1].toLowerCase();
      if (!(k in out)) {
        out[k] = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
      }
    }
    return out;
  }

  // גודל → 's' (קטן) | 'n' (רגיל) | 'l' (גדול) | undefined
  function sizeFromFontAttr(v) {
    const n = parseInt(v, 10);
    if (!(n >= 1 && n <= 7)) return undefined;
    return n <= 2 ? 's' : n <= 4 ? 'n' : 'l';
  }

  function sizeFromCss(v) {
    v = v.trim().toLowerCase();
    const kw = {
      'xx-small': 's', 'x-small': 's', small: 's', smaller: 's',
      medium: 'n', large: 'n',
      'x-large': 'l', 'xx-large': 'l', 'xxx-large': 'l', larger: 'l',
    };
    if (kw[v]) return kw[v];
    const m = /^([0-9]*\.?[0-9]+)\s*(px|pt|em|rem|%)$/.exec(v);
    if (!m) return undefined;
    let px = parseFloat(m[1]);
    if (m[2] === 'pt')  px *= 4 / 3;
    if (m[2] === 'em' || m[2] === 'rem') px *= 16;
    if (m[2] === '%')   px = px / 100 * 16;
    return px < 14 ? 's' : px <= 18 ? 'n' : 'l';
  }

  // מחזיר {b,i,u,size} — כל שדה true/false/undefined (undefined = אין השפעה)
  function effectFrom(name, attrs) {
    const e = {};
    switch (name) {
      case 'b': case 'strong': e.b = true; break;
      case 'i': case 'em':     e.i = true; break;
      case 'u': case 'ins':    e.u = true; break;
      case 'small':            e.size = 's'; break;
      case 'big':              e.size = 'l'; break;
      case 'font':
        if (attrs.size !== undefined) e.size = sizeFromFontAttr(attrs.size);
        break;
      default: break;
    }
    if (attrs.style) {
      attrs.style.split(';').forEach(decl => {
        const idx = decl.indexOf(':');
        if (idx === -1) return;
        const prop = decl.slice(0, idx).trim().toLowerCase();
        const val  = decl.slice(idx + 1).trim().toLowerCase();
        if (prop === 'font-weight') {
          if (val === 'bold' || val === 'bolder' || /^[6-9]00$/.test(val)) e.b = true;
          else if (val === 'normal' || val === 'lighter' || /^[1-5]00$/.test(val)) e.b = false;
        } else if (prop === 'font-style') {
          if (val === 'italic' || val === 'oblique') e.i = true;
          else if (val === 'normal') e.i = false;
        } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
          if (val.indexOf('underline') !== -1) e.u = true;
          else if (val === 'none') e.u = false;
        } else if (prop === 'font-size') {
          const sz = sizeFromCss(val);
          if (sz) e.size = sz;
        }
      });
    }
    return e;
  }

  // הסגנון האפקטיבי = ההגדרה הפנימית ביותר בערימה לכל שדה
  function effectiveStyle(stack) {
    const st = { b: false, i: false, u: false, size: 'n' };
    for (let k = 0; k < stack.length; k++) {
      const e = stack[k].effect;
      if (e.b !== undefined)    st.b = e.b;
      if (e.i !== undefined)    st.i = e.i;
      if (e.u !== undefined)    st.u = e.u;
      if (e.size !== undefined) st.size = e.size;
    }
    return st;
  }

  // ── הפונקציה הראשית ─────────────────────────────────────────

  function clean(input, opts) {
    const mode = opts && opts.mode === 'entry' ? 'entry' : 'note';
    const src  = typeof input === 'string' ? input : '';

    const lines = [];            // { kind: 'p'|'ul'|'ol', list: id, runs: [{t,b,i,u,s}] }
    let cur = null;
    const stack = [];            // { name, effect }
    const listStack = [];        // { type, id }
    let nextListId = 1;
    let inLi = false;
    let blockDepth = 0;          // כמה div/p/li פתוחים כרגע

    function newLine() {
      if (inLi && mode === 'note') {
        const top = listStack.length ? listStack[listStack.length - 1] : { type: 'ul', id: 0 };
        return { kind: top.type, list: top.id, runs: [] };
      }
      return { kind: 'p', list: 0, runs: [] };
    }
    function flushLine() {
      if (cur) { lines.push(cur); cur = null; }
    }
    function lineBreak() {                       // <br> או שורה חדשה בתוך טקסט
      if (!cur) cur = newLine();
      flushLine();
    }

    function addRun(text) {
      if (text === '') return;
      if (!cur) cur = newLine();
      const st = effectiveStyle(stack);
      const run = {
        t: text,
        b: st.b,
        i: mode === 'note' ? st.i : false,
        u: mode === 'note' ? st.u : false,
        s: mode === 'note' ? st.size : 'n',
      };
      const last = cur.runs[cur.runs.length - 1];
      if (last && last.b === run.b && last.i === run.i && last.u === run.u && last.s === run.s) {
        last.t += run.t;
      } else {
        cur.runs.push(run);
      }
    }

    function addText(raw) {
      const text = stripControls(decodeEntities(raw));
      if (text === '') return;
      const wsOnly = /^\s*$/.test(text);
      const hasNl  = /[\r\n]/.test(text);

      if (wsOnly && !cur) {
        // רווחי עיצוב בין תגיות — מתעלמים. רווח בודד בתוך שורה ריקה של div/li — נשמר.
        if (hasNl || blockDepth === 0) return;
        addRun(text);
        return;
      }
      if (wsOnly && hasNl) {                     // ירידת שורה "עיצובית" בין תגיות inline = רווח
        addRun(' ');
        return;
      }
      const parts = text.split(/\r\n|\r|\n/);
      parts.forEach((part, idx) => {
        if (idx > 0) lineBreak();
        addRun(part);
      });
    }

    function onOpen(name, attrs) {
      if (name === 'br') { lineBreak(); return; }

      if (name === 'ul' || name === 'ol') {
        flushLine();
        if (listStack.length === 0) listStack.push({ type: name, id: nextListId++ });
        else listStack.push(listStack[listStack.length - 1]);      // רשימה מקוננת — משטחים
        return;
      }
      if (name === 'li') {
        flushLine();
        if (listStack.length === 0) listStack.push({ type: 'ul', id: nextListId++ });
        inLi = true;
        blockDepth++;
        return;
      }
      if (BLOCK.has(name)) {
        flushLine();
        if (name === 'div' || name === 'p') blockDepth++;
        return;
      }
      if (STYLE_TAGS.has(name)) {
        stack.push({ name, effect: effectFrom(name, attrs) });
      }
      // כל תגית אחרת (a, code, img, ...) — מתעלמים מהתגית, התוכן נשמר
    }

    function onClose(name) {
      if (name === 'ul' || name === 'ol') {
        flushLine();
        if (listStack.length) listStack.pop();
        if (listStack.length === 0) inLi = false;
        return;
      }
      if (name === 'li') {
        flushLine();
        inLi = false;
        if (blockDepth > 0) blockDepth--;
        return;
      }
      if (BLOCK.has(name)) {
        flushLine();
        if ((name === 'div' || name === 'p') && blockDepth > 0) blockDepth--;
        return;
      }
      if (STYLE_TAGS.has(name)) {
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].name === name) { stack.length = k; break; }
        }
      }
    }

    // ── מנתח (tokenizer) ──
    const n = src.length;
    let i = 0;
    while (i < n) {
      const lt = src.indexOf('<', i);
      if (lt === -1) { addText(src.slice(i)); break; }
      if (lt > i) addText(src.slice(i, lt));

      if (src.startsWith('<!--', lt)) {                       // הערה
        const end = src.indexOf('-->', lt + 4);
        i = end === -1 ? n : end + 3;
        continue;
      }
      const c1 = src[lt + 1];
      if (c1 === '!' || c1 === '?') {                         // doctype / הוראות עיבוד
        const end = src.indexOf('>', lt + 2);
        i = end === -1 ? n : end + 1;
        continue;
      }
      if (c1 === '/') {                                       // תגית סוגרת
        const re = /<\/\s*([A-Za-z][A-Za-z0-9:_-]*)[^>]*>/y;
        re.lastIndex = lt;
        const m = re.exec(src);
        if (!m) { addText('<'); i = lt + 1; continue; }       // '<' בודד — טקסט
        onClose(m[1].toLowerCase());
        i = lt + m[0].length;
        continue;
      }
      const re = /<([A-Za-z][A-Za-z0-9:_-]*)/y;               // תגית פותחת
      re.lastIndex = lt;
      const m = re.exec(src);
      if (!m) { addText('<'); i = lt + 1; continue; }

      let j = lt + m[0].length;
      let quote = null;
      for (; j < n; j++) {                                    // מחפשים את ה-'>' מחוץ למירכאות
        const ch = src[j];
        if (quote) { if (ch === quote) quote = null; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') break;
      }
      if (j >= n) { i = n; continue; }                        // תגית שלא נסגרה — נזרקת עד הסוף

      const name  = m[1].toLowerCase();
      const attrs = parseAttrs(src.slice(lt + m[0].length, j));
      i = j + 1;

      if (DROP_CONTENT.has(name)) {                           // מדלגים על כל התוכן עד התגית הסוגרת
        const closeRe = new RegExp('</\\s*' + name + '[\\s>/]', 'ig');
        closeRe.lastIndex = i;
        const cm = closeRe.exec(src);
        if (!cm) { i = n; continue; }
        const gt = src.indexOf('>', cm.index);
        i = gt === -1 ? n : gt + 1;
        continue;
      }
      onOpen(name, attrs);
    }
    flushLine();

    // ── ניקוי שורות ריקות בהתחלה ובסוף ──
    const isEmptyLine = l => l.runs.every(r => !/\S/.test(r.t));
    while (lines.length && isEmptyLine(lines[0])) lines.shift();
    while (lines.length && isEmptyLine(lines[lines.length - 1])) lines.pop();

    // ── בנייה מחדש: HTML קנוני וטקסט רגיל ──
    function runHtml(r) {
      let s = escapeText(r.t);
      if (r.u) s = '<u>' + s + '</u>';
      if (r.i) s = '<i>' + s + '</i>';
      if (r.b) s = '<b>' + s + '</b>';
      if (r.s === 's') s = '<small>' + s + '</small>';
      else if (r.s === 'l') s = '<big>' + s + '</big>';
      return s;
    }
    const lineHtml = l => l.runs.map(runHtml).join('');
    const lineText = l => l.runs.map(r => r.t).join('');

    let html = '';
    const textLines = [];
    let formatted = false;
    let k = 0;
    while (k < lines.length) {
      const l = lines[k];
      if (l.kind === 'p') {
        const inner = lineHtml(l);
        html += inner === '' ? '<div><br></div>' : '<div>' + inner + '</div>';
        textLines.push(lineText(l));
        l.runs.forEach(r => { if (r.b || r.i || r.u || r.s !== 'n') formatted = true; });
        k++;
        continue;
      }
      // רצף פריטי רשימה מאותה רשימה
      const kind = l.kind, id = l.list;
      html += '<' + kind + '>';
      let num = 0;
      while (k < lines.length && lines[k].kind === kind && lines[k].list === id) {
        const li = lines[k];
        const inner = lineHtml(li);
        html += inner === '' ? '<li><br></li>' : '<li>' + inner + '</li>';
        num++;
        textLines.push((kind === 'ul' ? '• ' : num + '. ') + lineText(li));
        li.runs.forEach(r => { if (r.b || r.i || r.u || r.s !== 'n') formatted = true; });
        k++;
      }
      html += '</' + kind + '>';
      formatted = true;                                       // רשימה היא עיצוב
    }

    const text  = textLines.join('\n').trim();
    const empty = lines.every(isEmptyLine);
    return { html, text, empty, formatted };
  }

  // טקסט רגיל (רשומה ישנה בלי html) → HTML קנוני של שורות
  function fromPlain(text) {
    const s = stripControls(typeof text === 'string' ? text : '');
    if (s === '') return '';
    return s.split(/\r\n|\r|\n/)
      .map(l => (l === '' ? '<div><br></div>' : '<div>' + escapeText(l) + '</div>'))
      .join('');
  }

  // מציב תוכן באלמנט תצוגה: html מנוקה אם יש, אחרת טקסט רגיל (textContent)
  function setContent(el, item, mode) {
    if (item && item.html) el.innerHTML = clean(item.html, { mode }).html;
    else el.textContent = (item && item.content) || '';
  }

  window.Sanitize = { clean, fromPlain, setContent, escapeText };

})();
