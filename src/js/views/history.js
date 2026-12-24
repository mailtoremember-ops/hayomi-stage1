// history.js v6
// • כל הסינונים (כולל טון) מתבצעים ב-backend; הטון הוא חלק מהנתונים המוצפנים
// • הקיבוץ לפי היום המקומי השמור ברשומה (day)
// • רינדור בחלקים: לא מציירים אלפי כרטיסים בבת אחת, אלא ממשיכים בגלילה
// • שורת החיפוש קבועה למעלה; רק הרשומות גוללות (#history-entries הוא אזור הגלילה)
// • פאנל החיפוש נפתח ונסגר מכפתור בסרגל; נקודה על הכפתור כשהפאנל סגור ויש סינון פעיל
// • clear() — מנקה תוצאות וחיפוש בנעילה

(function () {

  const searchText  = document.getElementById('search-text');
  const searchCat   = document.getElementById('search-cat');
  const searchTone  = document.getElementById('search-tone');
  const searchFrom  = document.getElementById('search-from');
  const searchTo    = document.getElementById('search-to');
  const clearBtn    = document.getElementById('search-clear');
  const container   = document.getElementById('history-entries');
  const toggleBtn   = document.getElementById('history-filter-toggle');
  const filtersWrap = document.getElementById('history-filters');

  const { dayKey, weekStart, hebMonthStart } = window.Util;
  const ranges = [
    { btn: document.getElementById('range-week'),  start: weekStart },
    { btn: document.getElementById('range-month'), start: hebMonthStart },
  ];

  // לכל תאריך: כפתור גלוי עם טקסט ברור, ושדה date מוסתר שמחזיק את הערך
  const dateFields = [searchFrom, searchTo].map(input => {
    const btn = input.previousElementSibling;
    return { input, btn, placeholder: btn.textContent };
  });

  const CHUNK = 40;                 // כמה כרטיסים לצייר בכל פעם

  let searchTimer = null;
  let searchToken = 0;              // מונע מתשובה איטית לדרוס חיפוש חדש יותר
  let groups      = [];             // [{ key, items }]
  let nextGroup   = 0;
  let sentinel    = null;
  let observer    = null;
  let filtersOpen = true;           // ברירת מחדל: פתוח (החיפוש הוא הפעולה העיקרית בטאב)

  const editor = window.CardEditor.create({
    find:   id => Array.from(container.children).find(c => c.dataset.id == id) || null,
    build:  buildCard,
    latest: entry => groups.flatMap(g => g.items).find(e => e.id === entry.id) || entry,
    onSaved: updated => {
      groups.forEach(g => { g.items = g.items.map(e => e.id === updated.id ? updated : e); });
      window.JournalView?.invalidate?.();   // מסך היומן שומר רשומות במטמון
    },
  });

  async function startEdit(entry) {
    if (window.JournalView && !await window.JournalView.release(entry.id)) return;
    await editor.start(entry);
  }

  // כרטיס שבעריכה לא נעלם בגלל חיפוש או סינון: אם אינו ברשימה, נשאר בראשה
  function keepEditorVisible() {
    const card = editor.card;
    if (card && !card.isConnected &&
        !groups.some(g => g.items.some(e => e.id === editor.id))) container.prepend(card);
  }

  // ── הדגשת מילות החיפוש ───────────────────────────────────────
  let shownQuery  = null;           // מילת החיפוש של התוצאות שמוצגות עכשיו
  let paintQueued = false;

  function paintMatches() {
    paintQueued = false;
    const registry = window.CSS && window.CSS.highlights;
    if (!registry) return;
    registry.delete('history-find');
    if (!shownQuery) return;
    const found = [];
    container.querySelectorAll('.entry-content').forEach(content => {
      window.NoteFind.locate(content, shownQuery).forEach(m => {
        const r = document.createRange();
        r.setStart(m.startNode, m.startOffset);
        r.setEnd(m.endNode, m.endOffset);
        found.push(r);
      });
    });
    if (found.length) registry.set('history-find', new window.Highlight(...found));
  }

  // פעם אחת אחרי שכל הכרטיסים כבר בדף
  function queuePaint() {
    if (paintQueued) return;
    paintQueued = true;
    queueMicrotask(paintMatches);
  }

  let initialized = false;
  function initOnce() {
    if (initialized) return;
    initialized = true;

    toggleBtn.innerHTML = window.Icons.search;
    window.Categories.attach(searchCat);
    toggleBtn.addEventListener('click', () => setFiltersOpen(!filtersOpen));
    syncFilterState();

    searchText.addEventListener('input',  () => { syncFilterState(); debounceSearch(); });
    searchCat.addEventListener('input',   () => { syncFilterState(); debounceSearch(); });

    // לחיצה נוספת על טווח פעיל מבטלת אותו
    ranges.forEach(range => range.btn.addEventListener('click', () => {
      const active = isRangeActive(range);
      const today  = new Date();
      searchFrom.value = active ? '' : dayKey(range.start(today));
      searchTo.value   = active ? '' : dayKey(today);
      syncDateButtons();
      doSearch();
    }));
    searchTone.addEventListener('change', () => doSearch());
    dateFields.forEach(({ input, btn }) => {
      btn.addEventListener('click', () => {
        try { input.showPicker(); } catch { input.click(); }
      });
      input.addEventListener('change', () => { syncDateButtons(); doSearch(); });
    });

    clearBtn.addEventListener('click', () => {
      searchText.value  = '';
      searchCat.value   = '';
      searchTone.value  = '';
      searchFrom.value  = '';
      searchTo.value    = '';
      syncDateButtons();
      doSearch();
      searchText.focus({ preventScroll: true });
    });
  }

  // ההדגשה נגזרת מערכי התאריכים, ולכן בחירה ידנית מסירה אותה מעצמה
  function isRangeActive({ start }) {
    const today = new Date();
    return searchFrom.value === dayKey(start(today)) && searchTo.value === dayKey(today);
  }

  // ── פאנל החיפוש: פתיחה/סגירה ────────────────────────────────
  function hasActiveFilter() {
    return !!(searchText.value.trim() || searchCat.value.trim() ||
              searchTone.value || searchFrom.value || searchTo.value);
  }

  // מצב הכפתור והפאנל נגזר כולו מ-filtersOpen ומערכי השדות
  function syncFilterState() {
    clearBtn.classList.toggle('invisible', !hasActiveFilter());
    ranges.forEach(r => r.btn.setAttribute('aria-pressed', String(isRangeActive(r))));
    filtersWrap.classList.toggle('collapsed', !filtersOpen);
    toggleBtn.classList.toggle('active', filtersOpen);
    // נקודה: הפאנל סגור והרשימה מסוננת — כדי שלא יחשבו שרשומות חסרות
    toggleBtn.classList.toggle('has-filter', !filtersOpen && hasActiveFilter());
    const label = filtersOpen ? 'הסתר חיפוש' : 'הצג חיפוש';
    toggleBtn.title = label;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('aria-expanded', String(filtersOpen));
  }

  function setFiltersOpen(open) {
    filtersOpen = open;
    syncFilterState();
    if (open) {
      searchText.focus({ preventScroll: true });
    } else if (filtersWrap.contains(document.activeElement)) {
      toggleBtn.focus({ preventScroll: true });   // שהפוקוס לא ילך לאיבוד עם השדה שהוסתר
    }
  }

  function syncDateButtons() {
    dateFields.forEach(({ input, btn, placeholder }) => {
      btn.textContent = input.value
        ? btn.dataset.prefix + window.toGregorianShort(new Date(input.value + 'T12:00:00'))
        : placeholder;
      btn.classList.toggle('has-value', !!input.value);
    });
  }

  function debounceSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(doSearch, 300);
  }

  async function load() {
    initOnce();
    // חזרה ללשונית באמצע עריכה: לא בונים מחדש, כדי לא לאבד טקסט וגלילה
    if (editor.card?.isConnected) return;
    await doSearch();
  }

  function showMessage(text) {
    stopObserving();
    container.textContent = '';
    const div = document.createElement('div');
    div.className   = 'empty-state';
    div.textContent = text;
    container.appendChild(div);
  }

  async function doSearch() {
    const token = ++searchToken;
    syncFilterState();
    // התוצאות הקודמות נשארות על המסך עד שהחדשות מוכנות — בלי ריצוד
    if (!container.firstChild) showMessage('טוען...');
    const params = {
      query:    searchText.value.trim() || null,
      category: searchCat.value.trim()  || null,
      tone:     searchTone.value        || null,
      dateFrom: searchFrom.value        || null,
      dateTo:   searchTo.value          || null,
    };
    try {
      const entries = await API.searchEntries(params);
      if (token !== searchToken) return;
      shownQuery = params.query;
      render(entries);
    } catch (e) {
      if (token !== searchToken) return;
      showMessage('שגיאה: ' + e);
      groups = [];
      keepEditorVisible();
    }
  }

  // ── רינדור בחלקים ────────────────────────────────────────────
  function stopObserving() {
    if (observer) observer.disconnect();
    if (sentinel) { sentinel.remove(); sentinel = null; }
  }

  function render(entries) {
    stopObserving();
    container.textContent = '';
    container.scrollTop = 0;
    groups    = [];
    nextGroup = 0;
    if (entries.length === 0) {
      showMessage('לא נמצאו רשומות.');
      keepEditorVisible();
      return;
    }
    groups = groupByDay(entries);
    renderMore();
    keepEditorVisible();
  }

  function renderMore() {
    stopObserving();
    let drawn = 0;
    while (nextGroup < groups.length && drawn < CHUNK) {
      const { key, items } = groups[nextGroup++];
      const date = new Date(key + 'T12:00:00');

      const header = document.createElement('div');
      header.className = 'date-header';
      const hebSpan = document.createElement('span');
      hebSpan.className   = 'date-header-heb';
      hebSpan.textContent = window.toHebrewDate(date);
      const gregSpan = document.createElement('span');
      gregSpan.className   = 'date-header-greg';
      gregSpan.textContent = window.toGregorianShort(date);
      header.append(hebSpan, gregSpan);
      container.appendChild(header);

      items.forEach(entry => container.appendChild(
        editor.id === entry.id ? editor.card : buildCard(entry)));
      drawn += items.length;
    }
    if (nextGroup < groups.length) armSentinel();
  }

  function armSentinel() {
    sentinel = document.createElement('div');
    sentinel.style.height = '1px';
    container.appendChild(sentinel);

    if (!('IntersectionObserver' in window)) {
      renderMore();                 // אין תמיכה — מציירים הכל
      return;
    }
    if (!observer) {
      // root = אזור הגלילה עצמו: הגלילה כבר לא של החלון, ובלי זה ה-rootMargin
      // לא היה מקדים את הטעינה מעבר לקצה הנראה של האזור
      observer = new IntersectionObserver(items => {
        if (items.some(i => i.isIntersecting)) renderMore();
      }, { root: container, rootMargin: '600px' });
    }
    observer.observe(sentinel);
  }

  // קיבוץ לפי היום המקומי השמור (day), לא לפי תאריך ה-UTC
  function groupByDay(entries) {
    const map = new Map();
    entries.forEach(e => {
      if (!map.has(e.day)) map.set(e.day, []);
      map.get(e.day).push(e);
    });
    return Array.from(map.entries()).map(([key, items]) => ({ key, items }));
  }

  function buildCard(entry) {
    const card = document.createElement('div');
    card.className = 'entry-card' + (entry.tone ? ` tone-${entry.tone}` : '');
    card.dataset.id = entry.id;

    const meta = document.createElement('div');
    meta.className = 'entry-meta';

    if (entry.tone) {
      const map = { positive: 'חיובי', neutral: 'ניטרלי', negative: 'שלילי' };
      const tag = document.createElement('span');
      tag.className   = `tag tag-tone-${entry.tone}`;
      tag.textContent = map[entry.tone];
      meta.appendChild(tag);
    }
    if (entry.rating != null) {
      const tag = document.createElement('span');
      tag.className   = 'tag tag-rating';
      tag.textContent = entry.rating;
      meta.appendChild(tag);
    }
    if (entry.category) {
      const tag = document.createElement('span');
      tag.className   = 'tag';
      tag.textContent = entry.category;
      meta.appendChild(tag);
    }

    const actions = document.createElement('div');
    actions.className = 'entry-actions';
    actions.append(
      window.Icons.button('pencil', 'עריכה', () => startEdit(entry)),
      window.Icons.button('trash', 'מחיקה', () => deleteEntry(entry.id), true));

    const content = document.createElement('div');
    content.className   = 'entry-content';
    window.Sanitize.setContent(content, entry, 'entry');

    card.append(actions, meta, content);
    window.Collapse.attach(content, entry.id, shownQuery);
    queuePaint();
    return card;
  }

  async function deleteEntry(id) {
    if (!await confirmDialog('למחוק את הרשומה?')) return;
    // מחיקה לא צריכה להקפיץ את הגלילה לראש: זוכרים מיקום ומשחזרים אחרי הרינדור מחדש
    const keep = container.scrollTop;
    try {
      await API.deleteEntry(id);
      editor.forget(id);
      window.JournalView?.invalidate?.();   // מסך היומן שומר רשומות במטמון
      await doSearch();
      container.scrollTop = keep;
    } catch (e) {
      showError('שגיאה במחיקה: ' + e);
    }
  }

  // ── ניקוי בנעילה ─────────────────────────────────────────────
  function clear() {
    searchToken++;                  // תשובות שעדיין בדרך יתעלמו
    clearTimeout(searchTimer);
    stopObserving();
    editor.drop();
    groups    = [];
    nextGroup = 0;
    container.textContent = '';
    shownQuery = null;
    paintMatches();
    searchText.value = '';
    searchCat.value  = '';
    searchTone.value = '';
    searchFrom.value = '';
    searchTo.value   = '';
    syncDateButtons();
    if (initialized) syncFilterState();
  }

  window.HistoryView = { load, clear,
                         isDirty: () => editor.isDirty(),
                         release: id => editor.release(id),
                         forget:  id => editor.forget(id) };

})();
