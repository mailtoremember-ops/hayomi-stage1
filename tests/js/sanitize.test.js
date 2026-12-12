// בדיקות למנקה הטקסט המעוצב (sanitize.js): ביטחון, נרמול, ואי-שינוי של טקסט רגיל.
const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const path   = require('path');
const vm     = require('vm');

const ctx = { console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'js', 'sanitize.js'), 'utf8'), ctx);
const S = ctx.Sanitize;

const note  = x => S.clean(x, { mode: 'note' });
const entry = x => S.clean(x, { mode: 'entry' });

// הפלט חייב להיות מורכב רק מתגיות מהרשימה, בלי מאפיינים, וטקסט עם escape
const ALLOWED_OUTPUT = /^(?:[^<>&]|&amp;|&lt;|&gt;|<\/?(?:div|b|i|u|small|big|ul|ol|li)>|<br>)*$/;

// ── ביטחון ──────────────────────────────────────────────────

const HOSTILE = [
  '<script>alert(1)</script>',
  '<SCRIPT SRC=//evil.example/x.js></SCRIPT>',
  '<img src=x onerror=alert(1)>',
  '<img src="x" onerror="alert(1)">',
  '<svg onload=alert(1)><circle/></svg>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<a href="javascript:alert(1)">click</a>',
  '<a href=" jav&#x09;ascript:alert(1)">click</a>',
  '<div style="background:url(javascript:alert(1))">x</div>',
  '<span style="font-size:expression(alert(1))">x</span>',
  '<body onload=alert(1)>',
  '<input autofocus onfocus=alert(1)>',
  '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
  '<object data="data:text/html,<script>alert(1)</script>"></object>',
  '<style>@import "http://evil.example/x.css"</style>',
  '<div onmouseover="alert(1)">hover</div>',
  '<b onclick=alert(1)>x</b>',
  '<!--<script>alert(1)</script>-->',
  '<![CDATA[<script>alert(1)</script>]]>',
  '"><script>alert(1)</script>',
  "'><script>alert(1)</script>",
  '<scr<script>ipt>alert(1)</scr</script>ipt>',
  '&lt;script&gt;alert(1)&lt;/script&gt;',
  '<textarea><script>alert(1)</script></textarea>',
  '<template><script>alert(1)</script></template>',
  '<form action="javascript:alert(1)"><button>x</button></form>',
];

test('קלט עוין: הפלט מכיל רק תגיות מורשות, בלי מאפיינים ובלי טקסט שאפשר להריץ', () => {
  for (const input of HOSTILE) {
    for (const mode of ['note', 'entry']) {
      const out = S.clean(input, { mode }).html;
      assert.match(out, ALLOWED_OUTPUT, `מצב ${mode}, קלט: ${input}\nפלט: ${out}`);
      assert.ok(!/<script|<img|<svg|<iframe|<a[\s>]|onerror|onclick|onload|javascript:|<style/i.test(out),
        `נשאר תוכן מסוכן: ${out}`);
    }
  }
});

test('תוכן של script / style / iframe נזרק, לא רק התגית', () => {
  assert.strictEqual(note('a<script>alert(1)</script>b').text, 'ab');
  assert.strictEqual(note('a<style>body{display:none}</style>b').text, 'ab');
  assert.strictEqual(note('a<iframe>secret</iframe>b').text, 'ab');
  assert.strictEqual(note('a<script>never closed').text, 'a');
});

test('טקסט שנראה כמו תגית עובר escape ונשאר טקסט', () => {
  const r = note('&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.strictEqual(r.html, '<div>&lt;script&gt;alert(1)&lt;/script&gt;</div>');
  assert.strictEqual(r.text, '<script>alert(1)</script>');
});

test('fuzz: 3000 מחרוזות אקראיות מתגיות/מירכאות/ישויות — הפלט תמיד בטוח ויציב', () => {
  const pieces = ['<', '>', '</', '/>', '"', "'", '=', '&', ';', '&lt;', '&#', '<b>', '</b>', '<i>',
    '<u>', '<div>', '</div>', '<br>', '<ul>', '<li>', '</li>', '</ul>', '<ol>', '<font size=5>',
    '<span style="font-weight:bold">', '<script>', '</script>', '<img src=x onerror=1>', 'onerror=',
    'javascript:', 'abc', 'שלום', ' ', '\n', '\t', '\u0000', '&#x41;', '&nbsp;', '<!--', '-->', '<![CDATA[',
    '<a href=', '<small>', '<big>', '<p>', '</p>'];
  let seed = 12345;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let t = 0; t < 3000; t++) {
    let s = '';
    const len = 1 + rnd(25);
    for (let k = 0; k < len; k++) s += pieces[rnd(pieces.length)];
    for (const mode of ['note', 'entry']) {
      const r = S.clean(s, { mode });
      assert.match(r.html, ALLOWED_OUTPUT, `קלט: ${JSON.stringify(s)}\nפלט: ${r.html}`);
      // אי-שינוי: ניקוי של פלט מנוקה לא משנה אותו
      assert.strictEqual(S.clean(r.html, { mode }).html, r.html, `לא יציב: ${JSON.stringify(s)}`);
      assert.strictEqual(S.clean(r.html, { mode }).text, r.text);
    }
  }
});

// ── נרמול ───────────────────────────────────────────────────

test('הדגשה, נטוי וקו תחתון — גם בצורות החלופיות (strong, em, ins, style)', () => {
  assert.strictEqual(note('<strong>a</strong>').html, '<div><b>a</b></div>');
  assert.strictEqual(note('<em>a</em>').html, '<div><i>a</i></div>');
  assert.strictEqual(note('<ins>a</ins>').html, '<div><u>a</u></div>');
  assert.strictEqual(note('<span style="font-weight: 700; font-style: italic; text-decoration: underline">a</span>').html,
    '<div><b><i><u>a</u></i></b></div>');
  assert.strictEqual(note('<b><span style="font-weight:normal">a</span>b</b>').html, '<div>a<b>b</b></div>');
});

test('שלושה גדלי גופן: font size, small/big וסגנון CSS', () => {
  assert.strictEqual(note('<font size="1">a</font>').html, '<div><small>a</small></div>');
  assert.strictEqual(note('<font size="2">a</font>').html, '<div><small>a</small></div>');
  assert.strictEqual(note('<font size="3">a</font>').html, '<div>a</div>');
  assert.strictEqual(note('<font size="4">a</font>').html, '<div>a</div>');
  assert.strictEqual(note('<font size="5">a</font>').html, '<div><big>a</big></div>');
  assert.strictEqual(note('<font size="7">a</font>').html, '<div><big>a</big></div>');
  assert.strictEqual(note('<span style="font-size: 10px">a</span>').html, '<div><small>a</small></div>');
  assert.strictEqual(note('<span style="font-size: 16px">a</span>').html, '<div>a</div>');
  assert.strictEqual(note('<span style="font-size: 24px">a</span>').html, '<div><big>a</big></div>');
  assert.strictEqual(note('<span style="font-size: x-large">a</span>').html, '<div><big>a</big></div>');
  // גודל רגיל מפורש בתוך גדול מבטל אותו
  assert.strictEqual(note('<big>a<font size="3">b</font></big>').html, '<div><big>a</big>b</div>');
});

test('שורות: div, p, br, שורה ריקה, ושורות עיצוב בין תגיות', () => {
  assert.strictEqual(note('abc<div>def</div>').html, '<div>abc</div><div>def</div>');
  assert.strictEqual(note('<p>a</p><p>b</p>').html, '<div>a</div><div>b</div>');
  assert.strictEqual(note('a<br>b').html, '<div>a</div><div>b</div>');
  assert.strictEqual(note('<div>a<br></div>').html, '<div>a</div>', 'br אחרון בבלוק לא יוצר שורה');
  assert.strictEqual(note('<div>a</div><div><br></div><div>b</div>').html,
    '<div>a</div><div><br></div><div>b</div>');
  assert.strictEqual(note('<div>\n  <div>x</div>\n  <div>y</div>\n</div>').html, '<div>x</div><div>y</div>');
});

test('שורות ריקות בתחילת ובסוף המסמך נחתכות, באמצע נשמרות', () => {
  assert.strictEqual(note('<div><br></div><div>a</div><div><br></div>').html, '<div>a</div>');
  assert.strictEqual(note('<div>a</div><div><br></div><div><br></div><div>b</div>').html,
    '<div>a</div><div><br></div><div><br></div><div>b</div>');
});

test('רשימות: נקודות, ממוספרות, שתי רשימות נפרדות, ורשימה מקוננת משוטחת', () => {
  assert.strictEqual(note('<ul><li>a</li><li>b</li></ul>').html, '<ul><li>a</li><li>b</li></ul>');
  assert.strictEqual(note('<ol><li>a</li><li>b</li></ol>').text, '1. a\n2. b');
  assert.strictEqual(note('<ul><li>a</li></ul><ul><li>b</li></ul>').html, '<ul><li>a</li></ul><ul><li>b</li></ul>');
  assert.strictEqual(note('<ol><li>a</li></ol><ol><li>b</li></ol>').text, '1. a\n1. b');
  assert.strictEqual(note('<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>').html,
    '<ul><li>a</li><li>b</li><li>c</li></ul>');
  assert.strictEqual(note('<ul><li><b>a</b> b</li></ul>').html, '<ul><li><b>a</b> b</li></ul>');
  assert.strictEqual(note('<ul><li>a</li></ul>x').html, '<ul><li>a</li></ul><div>x</div>');
  assert.strictEqual(note('<li>stray</li>').html, '<ul><li>stray</li></ul>');
});

test('רשימה ריקה / פריט ריק', () => {
  assert.strictEqual(note('<ul><li></li></ul>').empty, true);
  assert.strictEqual(note('<ul><li>a</li><li><br></li><li>b</li></ul>').html,
    '<ul><li>a</li><li><br></li><li>b</li></ul>');
});

test('מצב רשומה: רק הדגשה — נטוי, קו תחתון, גודל ורשימות נשמטים', () => {
  assert.strictEqual(entry('<b>a</b><i>b</i><u>c</u><big>d</big>').html, '<div><b>a</b>bcd</div>');
  assert.strictEqual(entry('<ul><li>a</li><li>b</li></ul>').html, '<div>a</div><div>b</div>');
  assert.strictEqual(entry('<ul><li>a</li></ul>').formatted, false);
  assert.strictEqual(entry('<b>a</b>').formatted, true);
});

test('ישויות: מפוענחות פעם אחת, לא מוכרות נשארות טקסט, בקרה נמחקת', () => {
  assert.strictEqual(note('a&amp;lt;b').text, 'a&lt;b');
  assert.strictEqual(note('&#65;&#x42;').text, 'AB');
  assert.strictEqual(note('a&nbsp;b').text, 'a b');
  assert.strictEqual(note('&bogus;').text, '&bogus;');
  assert.strictEqual(note('a\u0000b\u0007c').text, 'abc');
  assert.strictEqual(note('&#0;&#xD800;&#x110000;x').text, 'x');
});

test('רווחים מרובים נשמרים (העורך עובד ב-pre-wrap)', () => {
  assert.strictEqual(note('<div>a   b</div>').html, '<div>a   b</div>');
});

// ── טקסט רגיל והשוואות ──────────────────────────────────────

test('טקסט רגיל: fromPlain ↔ clean הם הפכים, כולל עברית, שורות ריקות ותווים מיוחדים', () => {
  const plain = 'שורה ראשונה\n\nשורה <שלישית> & "ציטוט"\n  מוזחת';
  const html = S.fromPlain(plain);
  assert.strictEqual(html,
    '<div>שורה ראשונה</div><div><br></div><div>שורה &lt;שלישית&gt; &amp; "ציטוט"</div><div>  מוזחת</div>');
  const back = note(html);
  assert.strictEqual(back.text, plain);
  assert.strictEqual(back.formatted, false);
  assert.strictEqual(back.html, html);
});

test('empty: רווחים ושורות ריקות בלבד נחשבים ריק', () => {
  assert.strictEqual(note('').empty, true);
  assert.strictEqual(note('   ').empty, true);
  assert.strictEqual(note('<div><br></div><div> </div>').empty, true);
  assert.strictEqual(note('<div>a</div>').empty, false);
  assert.strictEqual(S.clean(undefined).empty, true);
  assert.strictEqual(S.clean(null).html, '');
  assert.strictEqual(S.clean(42).html, '');
});

test('החיפוש רואה את הטקסט שבתוך ההדגשה', () => {
  const r = note('<div>היום <b>הלכתי</b> לים</div>');
  assert.ok(r.text.includes('הלכתי לים'.slice(0, 5)));
  assert.strictEqual(r.text, 'היום הלכתי לים');
});

test('שמירה וטעינה של הדגשה וגדלים יוצאת זהה', () => {
  const src = '<div><big><b>כותרת</b></big></div><div>טקסט <small>קטן</small> ו<i>נטוי</i> ו<u>קו</u></div>' +
              '<ul><li>א</li><li><b>ב</b></li></ul><ol><li>ג</li></ol>';
  const once = note(src).html;
  assert.strictEqual(once, src);
  assert.strictEqual(note(once).html, once);
});

test('setContent: html מנוקה לפני הצגה; בלי html — טקסט רגיל ללא פירוש תגיות', () => {
  const el = { innerHTML: '', textContent: '' };
  S.setContent(el, { content: 'x', html: '<b>a</b><script>1</script>' }, 'entry');
  assert.strictEqual(el.innerHTML, '<div><b>a</b></div>');
  const el2 = { innerHTML: '', textContent: '' };
  S.setContent(el2, { content: '<b>לא תגית</b>', html: null }, 'entry');
  assert.strictEqual(el2.textContent, '<b>לא תגית</b>');
  assert.strictEqual(el2.innerHTML, '');
});
