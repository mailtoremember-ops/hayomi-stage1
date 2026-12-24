// composer.js v1 — תיבת הכתיבה של רשומה (עורך + אופי/דירוג/קטגוריה + כפתור שליחה),
// כרכיב אחד שמופעל פעמיים: בפאנל ההוספה, ובתוך כרטיס בזמן עריכה.
//
// שימוש:
//   const c = Composer.create(hostElement, {
//     variant:     'panel' | 'card',      // card: כפתור ביטול נוסף + Escape מבטל
//     placeholder, submitTitle,
//     onSubmit(), onCancel(),             // onCancel — רק ב-card
//     onChange({ tone, rating, category }) // כשמשתנה אופי/דירוג/קטגוריה
//   });
//   c.getValue()  → { content, html, empty, tone, rating, category }
//   c.setValue(entry, { openMeta })   c.clear()   c.focus()
//   c.setBusy(bool)   c.isDirty()   c.destroy()
//
// אין כאן ids: כל המצב והאלמנטים סגורים בתוך המופע, כך שאפשר להפעיל כמה מופעים במקביל.
// תלוי בעזרים הגלובליים של app.js (initToneSelector, initRatingPopup, ...) — נקראים בזמן
// היצירה, לא בזמן הטעינה, ולכן סדר הטעינה של הסקריפטים לא משנה.
(function () {

  const TONES = [['positive', 'חיובי'], ['neutral', 'ניטרלי'], ['negative', 'שלילי']];

  function node(tag, cls) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  }

  function button(cls, title, iconHtml) {
    const b = node('button', cls);
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = iconHtml;
    return b;
  }

  function create(host, opts) {
    opts = opts || {};
    const isCard = opts.variant === 'card';

    let tone     = null;
    let rating   = null;
    let metaOpen = false;
    let initial  = null;          // תמונת מצב להשוואה ב-isDirty()

    // ── מבנה ──
    const root       = node('div', 'composer' + (isCard ? ' composer-card' : ''));
    const editorHost = node('div', 'composer-editor');
    const bar        = node('div', 'composer-bar');
    const metaRow    = node('div', 'panel-meta-row hidden');

    // הכפתור חייב להיות האח הקודם של החלון: המאזין הגלובלי ב-app.js סוגר חלונות
    // לפי popup.previousElementSibling
    const toneWrap   = node('div', 'composer-pop');
    const toneBtn    = node('button', 'tone-btn');
    toneBtn.type = 'button';
    toneBtn.textContent = 'אופי';
    const tonePopup  = node('div', 'tone-popup tone-selector hidden');
    TONES.forEach(([val, label]) => {
      const b = node('button', 'tone-btn');
      b.type = 'button';
      b.dataset.tone = val;
      b.textContent  = label;
      tonePopup.appendChild(b);
    });
    toneWrap.append(toneBtn, tonePopup);

    const ratingWrap  = node('div', 'composer-pop');
    const ratingBtn   = node('button', 'rating-btn');
    ratingBtn.type = 'button';
    ratingBtn.textContent = 'דירוג';
    const ratingPopup = node('div', 'rating-popup hidden');
    for (let i = 1; i <= 10; i++) {
      const b = node('button');
      b.type = 'button';
      b.textContent = i;
      b.dataset.val = i;
      ratingPopup.appendChild(b);
    }
    ratingWrap.append(ratingBtn, ratingPopup);

    const catInput = node('input', 'cat-text-input');
    catInput.type = 'text';
    catInput.placeholder = 'קטגוריה...';

    metaRow.append(toneWrap, ratingWrap, catInput);
    window.Categories.attach(catInput);

    const actions    = node('div', 'composer-actions');
    const metaToggle = button('meta-toggle-btn', 'אופי, דירוג, קטגוריה', window.Icons.tag);
    const cancelBtn  = isCard ? button('cancel-btn', 'בטל עריכה', window.Icons.close) : null;
    const submitTitle = opts.submitTitle || 'הוסף רשומה';
    const submitBtn  = button('submit-btn', submitTitle, isCard ? window.Icons.check : window.Icons.send);
    actions.append(metaToggle);
    if (cancelBtn) actions.append(cancelBtn);
    actions.append(submitBtn);

    bar.append(metaRow, actions);
    root.append(editorHost, bar);
    host.textContent = '';
    host.appendChild(root);

    const editor = window.Editor.create(editorHost, { mode: 'entry', placeholder: opts.placeholder || '' });

    // ── תצוגה ──
    function emitChange() {
      if (opts.onChange) opts.onChange({ tone, rating, category: catInput.value.trim() || null });
    }

    // הכפתור מציג את הבחירה, בצבע שלה
    function renderToneButton() {
      const chosen = tone && tonePopup.querySelector(`[data-tone="${tone}"]`);
      toneBtn.textContent = chosen ? chosen.textContent : 'אופי';
      toneBtn.className   = 'tone-btn' + (chosen ? ` active-${tone}` : '');
    }

    // נקודה על כפתור התגית: נבחרו ערכים והשורה סגורה
    function renderSelectionDot() {
      const hasValue = !!(tone || rating || catInput.value.trim());
      metaToggle.classList.toggle('has-selection', !metaOpen && hasValue);
    }

    function setMeta(open) {
      metaOpen = open;
      metaRow.classList.toggle('hidden', !open);
      metaToggle.classList.toggle('active', open);
      renderSelectionDot();
    }

    // ── חיווט ──
    window.initPopupToggle(toneBtn, tonePopup);
    window.initToneSelector(tonePopup, t => {
      tone = t;
      renderToneButton();
      tonePopup.classList.add('hidden');
      renderSelectionDot();
      emitChange();
    });
    window.initRatingPopup(ratingBtn, ratingPopup, v => {
      rating = v;
      renderSelectionDot();
      emitChange();
    });
    catInput.addEventListener('input', () => { renderSelectionDot(); emitChange(); });

    metaToggle.addEventListener('click', e => {
      e.stopPropagation();
      setMeta(!metaOpen);
      window.closePopups();
    });

    // Enter = שורה חדשה בלבד, שליחה רק עם הכפתור
    submitBtn.addEventListener('click', () => { if (opts.onSubmit) opts.onSubmit(); });
    if (cancelBtn) cancelBtn.addEventListener('click', () => { if (opts.onCancel) opts.onCancel(); });

    if (isCard) {
      root.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !opts.onCancel) return;
        e.preventDefault();
        e.stopPropagation();          // לא לסגור בטעות גם את הפאנל או חלון אחר
        opts.onCancel();
      });
    }

    // ── API ──
    function snapshot() {
      const v = editor.getValue();
      return JSON.stringify([v.content, v.html, tone, rating, catInput.value.trim() || null]);
    }

    function getValue() {
      const v = editor.getValue();
      return {
        content: v.content, html: v.html, empty: v.empty,
        tone: tone || null, rating: rating || null, category: catInput.value.trim() || null,
      };
    }

    function setValue(entry, o) {
      entry = entry || {};
      editor.setValue(entry);
      tone   = entry.tone   || null;
      rating = entry.rating || null;
      catInput.value = entry.category || '';
      window.setToneSelector(tonePopup, tone);
      window.setRatingBtn(ratingBtn, rating);
      renderToneButton();
      window.closePopups();
      setMeta(!!(o && o.openMeta));
      initial = snapshot();
    }

    function clear() {
      setValue(null);
    }

    function focus()        { editor.focus(); }
    function setBusy(busy)  { submitBtn.disabled = !!busy; }
    function isDirty()      { return initial !== null && snapshot() !== initial; }

    function destroy() {
      editor.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
    }

    initial = snapshot();

    return { el: root, getValue, setValue, clear, focus, setBusy, isDirty, destroy };
  }

  window.Composer = { create };

})();
