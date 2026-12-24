// journal.js v7
// • טעינה לפי יום (שאילתה על אינדקס, מפענחת רק את היום המוצג)
// • מטמון של היום המוצג ושני הימים הסמוכים — מעבר בין ימים מיידי
// • יום מקומי (לא UTC) בכל חישוב של "היום"
// • clear() — מנקה מצב ותצוגה בנעילה
// • עורך עם הדגשה בלבד (editor.js); התצוגה מנקה את ה-HTML לפני כל הצגה
// • עריכת רשומה במקום, בתוך הכרטיס (composer.js) — בלי חלון קופץ

(function () {

  const dateHeb       = document.getElementById('journal-date-heb');
  const dateGreg      = document.getElementById('journal-date-greg');
  const datePrev      = document.getElementById('date-prev');
  const dateNext      = document.getElementById('date-next');
  const datePickerInp = document.getElementById('journal-datepicker');
  const entriesEl     = document.getElementById('journal-entries');

  const fab           = document.getElementById('journal-fab');
  const entryPanel    = document.getElementById('entry-panel');
  const panelOverlay  = document.getElementById('panel-overlay');
  const composerHost  = document.getElementById('new-entry-composer');

  let currentDate  = new Date();
  let pinnedToday  = true;      // true = התצוגה עוקבת אחרי "היום" (גם אחרי חצות)
  let active       = false;     // false כשהאפליקציה נעולה
  let panelOpen    = false;
  let composer     = null;      // תיבת הכתיבה של הרשומה החדשה (composer.js)
  // עריכה במקום: { id, key, entry, card, composer, saving } או null. רשומה אחת בכל רגע.

  // יום (YYYY-MM-DD) → רשומות. מכיל לכל היותר את היום המוצג והסמוכים לו.
  const dayCache = new Map();
  let viewToken  = 0;           // מונע מתשובה איטית לדרוס תצוגה חדשה יותר

  // ── תאריכים: יום מקומי (util.js) ─────────────────────────────
  const { dayKey, shiftDay } = window.Util;

  // חותמת UTC לרשומה ביום עבר: היום שנבחר, בשעה הנוכחית
  function selectedDateISO() {
    const now = new Date();
    const d   = new Date(currentDate);
    d.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), 0);
    return d.toISOString();
  }

  function byTime(a, b) {
    if (a.created_at < b.created_at) return -1;
    if (a.created_at > b.created_at) return 1;
    return a.id - b.id;
  }

  // ── אתחול חד-פעמי ────────────────────────────────────────────
  let initialized = false;
  function initOnce() {
    if (initialized) return;
    initialized = true;

    composer = window.Composer.create(composerHost, {
      placeholder: 'כתוב משהו…',
      submitTitle: 'הוסף רשומה',
      onSubmit:    addEntry,        // Enter = שורה חדשה בלבד, שליחה רק עם הכפתור
    });

    // date-prev (ימין) = יום קודם, date-next (שמאל) = יום הבא
    datePrev.addEventListener('click', () => navigate(-1));
    dateNext.addEventListener('click', () => navigate(+1));

    // datepicker — לחיצה על אזור התאריך
    const dateNavCenter = document.querySelector('.date-nav-center');
    dateNavCenter.addEventListener('click', openDatePicker);

    datePickerInp.addEventListener('change', async e => {
      const val = e.target.value;
      if (!val) return;
      const chosen = new Date(val + 'T12:00:00');
      if (dayKey(chosen) > dayKey(new Date())) return;
      if (!await editor.leave()) return;
      currentDate = chosen;
      pinnedToday = dayKey(chosen) === dayKey(new Date());
      showCurrent();
    });

    fab.addEventListener('click', togglePanel);
    panelOverlay.addEventListener('click', closePanel);

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && panelOpen) closePanel();
    });

    // חצות: אם האפליקציה נשארה פתוחה והתצוגה עוקבת אחרי "היום" — מתקדמים ליום החדש
    setInterval(rolloverCheck, 30000);
    window.addEventListener('focus', rolloverCheck);
  }

  function rolloverCheck() {
    if (!active || !pinnedToday || editor.id !== null) return;
    if (dayKey(new Date()) === dayKey(currentDate)) return;
    currentDate = new Date();
    showCurrent();
  }

  // ── datepicker ───────────────────────────────────────────────
  // השדה יושב קבוע מתחת לתאריך (CSS). הזזה שלו מיד לפני showPicker לא נקלטת
  // בזמן, והלוח היה נפתח בפעם הראשונה במקום הלא נכון.
  function openDatePicker() {
    datePickerInp.max   = dayKey(new Date());
    datePickerInp.value = dayKey(currentDate);

    try {
      datePickerInp.showPicker();
    } catch {
      datePickerInp.click();
    }
  }

  // ── panel ────────────────────────────────────────────────────
  function togglePanel() { panelOpen ? closePanel() : openPanel(); }

  function openPanel() {
    panelOpen = true;
    entryPanel.classList.remove('panel-hidden');
    panelOverlay.classList.remove('hidden');
    fab.classList.add('fab-open');
    // הטיוטה נשמרת בין פתיחות (Esc / לחיצה על הרקע לא מוחקות טקסט);
    // הניקוי נעשה רק אחרי הוספה מוצלחת (addEntry) או בנעילה (clear)
    setTimeout(() => composer.focus(), 50);
  }

  function closePanel() {
    panelOpen = false;
    entryPanel.classList.add('panel-hidden');
    panelOverlay.classList.add('hidden');
    fab.classList.remove('fab-open');
  }

  // ── טעינה ותצוגה ─────────────────────────────────────────────
  async function load() {
    initOnce();
    active = true;
    if (pinnedToday && editor.id === null) currentDate = new Date();
    await showCurrent();
  }

  async function loadDay(key) {
    if (dayCache.has(key)) return dayCache.get(key);
    const list = await API.getEntriesByDay(key);
    // אם בינתיים נכנס ערך למטמון (למשל רשומה חדשה) — הוא הקובע
    if (!dayCache.has(key)) dayCache.set(key, list);
    return dayCache.get(key);
  }

  async function showCurrent() {
    const token = ++viewToken;
    const key   = dayKey(currentDate);
    renderDate();
    let list;
    try {
      list = await loadDay(key);
    } catch (e) {
      if (token !== viewToken) return;
      console.error('journal load:', e);
      entriesEl.textContent = '';
      const msg = document.createElement('div');
      msg.className   = 'empty-state';
      msg.textContent = 'שגיאה בטעינת היום: ' + e;
      entriesEl.appendChild(msg);
      return;
    }
    if (token !== viewToken) return;
    renderEntries(list);
    warmNeighbors(key);
  }

  // טוען ברקע את היום הקודם והבא, ומשחרר ימים רחוקים מהמטמון
  function warmNeighbors(key) {
    const today = dayKey(new Date());
    const keep  = new Set([key]);
    [-1, +1].forEach(delta => {
      const k = dayKey(shiftDay(currentDate, delta));
      if (k > today) return;
      keep.add(k);
      if (!dayCache.has(k)) loadDay(k).catch(() => {});
    });
    for (const k of Array.from(dayCache.keys())) {
      if (!keep.has(k)) dayCache.delete(k);
    }
  }

  async function navigate(delta) {
    const d = shiftDay(currentDate, delta);
    if (dayKey(d) > dayKey(new Date())) return;
    if (!await editor.leave()) return;
    currentDate = d;
    pinnedToday = dayKey(d) === dayKey(new Date());
    showCurrent();
  }

  function renderDate() {
    const isToday = dayKey(currentDate) === dayKey(new Date());
    dateHeb.textContent    = window.toHebrewDate(currentDate);
    dateGreg.textContent   = window.toGregorianShort(currentDate);
    dateNext.disabled      = isToday;
    dateNext.style.opacity = isToday ? '.3' : '1';
  }

  function renderEntries(list) {
    // עריכה שהרשומה שלה כבר לא ברשימה (נמחקה במקום אחר) או שהיום התחלף — מתבטלת
    if (editor.id !== null && (editor.ctx !== dayKey(currentDate) ||
                    !(list || []).some(e => e.id === editor.id))) editor.drop();
    entriesEl.innerHTML = '';
    if (!list || list.length === 0) {
      entriesEl.innerHTML =
        '<div class="empty-state">אין רשומות להיום.<br>לחץ על + כדי להוסיף.</div>';
      return;
    }
    // הכרטיס שבעריכה נשמר כמות שהוא — כך הוספה/מחיקה של רשומה אחרת לא מוחקת טקסט שלא נשמר
    list.forEach(entry => entriesEl.appendChild(
      editor.id === entry.id ? editor.card : buildCard(entry)));
  }

  function currentList() {
    return dayCache.get(dayKey(currentDate)) || [];
  }

  function cardClass(tone) {
    return 'entry-card' + (tone ? ` tone-${tone}` : '');
  }

  function buildCard(entry) {
    const card = document.createElement('div');
    card.className  = cardClass(entry.tone);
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

    const editBtn = window.Icons.button('pencil', 'עריכה', () => startEdit(entry));
    const delBtn  = window.Icons.button('trash',  'מחיקה', () => deleteEntry(entry.id), true);

    actions.append(editBtn, delBtn);

    const content = document.createElement('div');
    content.className   = 'entry-content';
    window.Sanitize.setContent(content, entry, 'entry');

    card.append(actions, meta, content);
    window.Collapse.attach(content, entry.id);
    return card;
  }

  // ── הוספה / מחיקה / עריכה ────────────────────────────────────
  async function addEntry() {
    const value = composer.getValue();
    if (value.empty) { composer.focus(); return; }
    composer.setBusy(true);
    try {
      const key       = dayKey(currentDate);            // היום המקומי שבו נכתבת הרשומה
      const isToday   = key === dayKey(new Date());
      const createdAt = isToday ? undefined : selectedDateISO();
      const entry = await API.createEntry(
        { content: value.content, html: value.html, tone: value.tone,
          rating: value.rating, category: value.category },
        createdAt,
        key
      );
      const list = (dayCache.get(key) || []).slice();
      list.push(entry);
      list.sort(byTime);
      dayCache.set(key, list);
      composer.clear();
      closePanel();
      if (dayKey(currentDate) === key) {
        renderEntries(list);
        setTimeout(() =>
          entriesEl.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50
        );
      }
    } catch (e) {
      showError('שגיאה בהוספת רשומה: ' + e);
    } finally {
      composer.setBusy(false);
    }
  }

  async function deleteEntry(id) {
    if (!await confirmDialog('למחוק את הרשומה?')) return;
    try {
      await API.deleteEntry(id);
      window.HistoryView?.forget(id);
      const key = dayKey(currentDate);
      dayCache.set(key, currentList().filter(e => e.id !== id));
      renderEntries(currentList());
    } catch (e) { showError('שגיאה במחיקה: ' + e); }
  }

  // ── עריכה במקום ──────────────────────────────────────────────
  function findCard(id) {
    return Array.from(entriesEl.children).find(c => c.dataset && c.dataset.id == id) || null;
  }

  const editor = window.CardEditor.create({
    find:   findCard,
    build:  buildCard,
    latest: (entry, key) => (dayCache.get(key) || []).find(e => e.id === entry.id) || entry,
    // המטמון של היום שבו התחילה העריכה (לא בהכרח היום המוצג עכשיו)
    onSaved: (updated, key) => {
      const list = dayCache.get(key);
      if (list) dayCache.set(key, list.map(e => e.id === updated.id ? updated : e));
    },
  });

  async function startEdit(entry) {
    if (window.HistoryView && !await window.HistoryView.release(entry.id)) return;
    await editor.start(entry, dayKey(currentDate));
  }

  // ── ניקוי בנעילה: אין תוכן מפוענח בזיכרון ה-JS או ב-DOM ───────
  function clear() {
    active = false;
    viewToken++;                       // תשובות שעדיין בדרך יתעלמו
    dayCache.clear();
    entriesEl.textContent = '';
    if (composer) composer.clear();
    editor.drop();
    closePanel();
  }

  // יש טקסט שעוד לא נשמר: טיוטה בפאנל, או עריכה במקום שלא נשמרה
  function isDirty() {
    return !!((composer && composer.isDirty()) ||
              editor.isDirty());
  }

  // נקרא כשהרשומות השתנו מחוץ למסך הזה (למשל מחיקה בהיסטוריה)
  function invalidate() {
    dayCache.clear();
  }

  window.JournalView = { load, clear, invalidate, isDirty,
                         release: id => editor.release(id) };

})();
