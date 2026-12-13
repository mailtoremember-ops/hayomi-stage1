// history.js v5
// • כל הסינונים (כולל טון) מתבצעים ב-backend; הטון הוא חלק מהנתונים המוצפנים
// • הקיבוץ לפי היום המקומי השמור ברשומה (day)
// • רינדור בחלקים: לא מציירים אלפי כרטיסים בבת אחת, אלא ממשיכים בגלילה
// • clear() — מנקה תוצאות וחיפוש בנעילה

(function () {

  const searchText  = document.getElementById('search-text');
  const searchCat   = document.getElementById('search-cat');
  const searchTone  = document.getElementById('search-tone');
  const searchFrom  = document.getElementById('search-from');
  const searchTo    = document.getElementById('search-to');
  const clearBtn    = document.getElementById('search-clear');
  const container   = document.getElementById('history-entries');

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

  let initialized = false;
  function initOnce() {
    if (initialized) return;
    initialized = true;

    searchText.addEventListener('input',  () => debounceSearch());
    searchCat.addEventListener('input',   () => debounceSearch());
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
    });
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
    showMessage('טוען...');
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
      render(entries);
    } catch (e) {
      if (token !== searchToken) return;
      showMessage('שגיאה: ' + e);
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
    groups    = [];
    nextGroup = 0;
    if (entries.length === 0) {
      showMessage('לא נמצאו רשומות.');
      return;
    }
    groups = groupByDay(entries);
    renderMore();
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

      items.forEach(entry => container.appendChild(buildCard(entry)));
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
      observer = new IntersectionObserver(items => {
        if (items.some(i => i.isIntersecting)) renderMore();
      }, { rootMargin: '600px' });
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
    const delBtn = document.createElement('button');
    delBtn.className   = 'btn-danger btn';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', () => deleteEntry(entry.id));
    actions.appendChild(delBtn);

    const content = document.createElement('div');
    content.className   = 'entry-content';
    window.Sanitize.setContent(content, entry, 'entry');

    card.append(actions, meta, content);
    return card;
  }

  async function deleteEntry(id) {
    if (!await confirmDialog('למחוק את הרשומה?')) return;
    try {
      await API.deleteEntry(id);
      window.JournalView?.invalidate?.();   // מסך היומן שומר רשומות במטמון
      await doSearch();
    } catch (e) {
      alert('שגיאה במחיקה: ' + e);
    }
  }

  // ── ניקוי בנעילה ─────────────────────────────────────────────
  function clear() {
    searchToken++;                  // תשובות שעדיין בדרך יתעלמו
    clearTimeout(searchTimer);
    stopObserving();
    groups    = [];
    nextGroup = 0;
    container.textContent = '';
    searchText.value = '';
    searchCat.value  = '';
    searchTone.value = '';
    searchFrom.value = '';
    searchTo.value   = '';
    syncDateButtons();
  }

  window.HistoryView = { load, clear };

})();
