// journal.js v6
// • טעינה לפי יום (שאילתה על אינדקס, מפענחת רק את היום המוצג)
// • מטמון של היום המוצג ושני הימים הסמוכים — מעבר בין ימים מיידי
// • יום מקומי (לא UTC) בכל חישוב של "היום"
// • clear() — מנקה מצב ותצוגה בנעילה
// • עורך עם הדגשה בלבד (editor.js); התצוגה מנקה את ה-HTML לפני כל הצגה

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
  const entryHost     = document.getElementById('new-entry-editor');
  const submitBtn     = document.getElementById('entry-submit-btn');
  const catInput      = document.getElementById('new-entry-cat');
  const ratingBtn     = document.getElementById('rating-btn');
  const ratingPopup   = document.getElementById('rating-popup');
  const toneContainer = document.querySelector('#tab-journal .tone-selector');
  const metaToggle    = document.getElementById('meta-toggle');
  const metaRow       = document.getElementById('meta-row');
  const toneBtn       = document.getElementById('tone-btn');
  const tonePopup     = document.getElementById('tone-popup');

  const editModal       = document.getElementById('edit-modal');
  const editHost        = document.getElementById('edit-entry-editor');
  const editToneSel     = document.getElementById('edit-tone-selector');
  const editRatingBtn   = document.getElementById('edit-rating-btn');
  const editRatingPopup = document.getElementById('edit-rating-popup');
  const editCatInput    = document.getElementById('edit-entry-cat');
  const editSaveBtn     = document.getElementById('edit-save-btn');
  const editCancelBtn   = document.getElementById('edit-cancel-btn');

  let currentDate  = new Date();
  let pinnedToday  = true;      // true = התצוגה עוקבת אחרי "היום" (גם אחרי חצות)
  let active       = false;     // false כשהאפליקציה נעולה
  let newTone      = null;
  let newRating    = null;
  let panelOpen    = false;
  let metaOpen     = false;
  let editingEntry = null;
  let entryEditor  = null;      // עורך הרשומה החדשה
  let editEditor   = null;      // עורך חלון העריכה
  let editTone     = null;
  let editRating   = null;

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

    entryEditor = window.Editor.create(entryHost, { mode: 'entry', placeholder: 'כתוב משהו…' });
    editEditor  = window.Editor.create(editHost,  { mode: 'entry', className: 'rte-modal' });

    window.initPopupToggle(toneBtn, tonePopup);
    window.initToneSelector(toneContainer, t => {
      newTone = t;
      renderToneButton();
      tonePopup.classList.add('hidden');
    });
    window.initRatingPopup(ratingBtn, ratingPopup, v => { newRating = v; });
    window.initToneSelector(editToneSel, t => { editTone = t; });
    window.initRatingPopup(editRatingBtn, editRatingPopup, v => { editRating = v; });

    // date-prev (ימין) = יום קודם, date-next (שמאל) = יום הבא
    datePrev.addEventListener('click', () => navigate(-1));
    dateNext.addEventListener('click', () => navigate(+1));

    // datepicker — לחיצה על אזור התאריך
    const dateNavCenter = document.querySelector('.date-nav-center');
    dateNavCenter.addEventListener('click', openDatePicker);

    datePickerInp.addEventListener('change', e => {
      const val = e.target.value;
      if (!val) return;
      const chosen = new Date(val + 'T12:00:00');
      if (dayKey(chosen) > dayKey(new Date())) return;
      currentDate = chosen;
      pinnedToday = dayKey(chosen) === dayKey(new Date());
      showCurrent();
    });

    fab.addEventListener('click', togglePanel);
    panelOverlay.addEventListener('click', closePanel);

    metaToggle.addEventListener('click', e => {
      e.stopPropagation();
      metaOpen = !metaOpen;
      metaRow.classList.toggle('hidden', !metaOpen);
      metaToggle.classList.toggle('active', metaOpen);
      window.closePopups();
      renderSelectionDot();
    });

    // Enter = שורה חדשה בלבד, שליחה רק עם כפתור
    submitBtn.addEventListener('click', addEntry);

    editSaveBtn.addEventListener('click',  saveEdit);
    editCancelBtn.addEventListener('click', closeEdit);
    editModal.addEventListener('click', e => {
      if (e.target === editModal) closeEdit();
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && panelOpen) closePanel();
    });

    // חצות: אם האפליקציה נשארה פתוחה והתצוגה עוקבת אחרי "היום" — מתקדמים ליום החדש
    setInterval(rolloverCheck, 30000);
    window.addEventListener('focus', rolloverCheck);
  }

  function rolloverCheck() {
    if (!active || !pinnedToday) return;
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

  // ── אופי ─────────────────────────────────────────────────────
  // הכפתור מציג את הבחירה, בצבע שלה
  function renderToneButton() {
    const chosen = newTone && toneContainer.querySelector(`[data-tone="${newTone}"]`);
    toneBtn.textContent = chosen ? chosen.textContent : 'אופי';
    toneBtn.className   = 'tone-btn' + (chosen ? ` active-${newTone}` : '');
  }

  function renderSelectionDot() {
    const hasValue = !!(newTone || newRating || catInput.value.trim());
    metaToggle.classList.toggle('has-selection', !metaOpen && hasValue);
  }

  // ── panel ────────────────────────────────────────────────────
  function togglePanel() { panelOpen ? closePanel() : openPanel(); }

  function openPanel() {
    panelOpen = true;
    entryPanel.classList.remove('panel-hidden');
    panelOverlay.classList.remove('hidden');
    fab.classList.add('fab-open');
    entryEditor.clear();
    catInput.value            = '';
    newTone                   = null;
    newRating                 = null;
    metaOpen                  = false;
    metaRow.classList.add('hidden');
    metaToggle.classList.remove('active');
    toneContainer.querySelectorAll('.tone-btn').forEach(b => b.className = 'tone-btn');
    window.setRatingBtn(ratingBtn, null);
    renderToneButton();
    renderSelectionDot();
    window.closePopups();
    setTimeout(() => entryEditor.focus(), 50);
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
    if (pinnedToday) currentDate = new Date();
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

  function navigate(delta) {
    const d = shiftDay(currentDate, delta);
    if (dayKey(d) > dayKey(new Date())) return;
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
    entriesEl.innerHTML = '';
    if (!list || list.length === 0) {
      entriesEl.innerHTML =
        '<div class="empty-state">אין רשומות להיום.<br>לחץ על + כדי להוסיף.</div>';
      return;
    }
    list.forEach(entry => entriesEl.appendChild(buildCard(entry)));
  }

  function currentList() {
    return dayCache.get(dayKey(currentDate)) || [];
  }

  function buildCard(entry) {
    const card = document.createElement('div');
    card.className  = 'entry-card' + (entry.tone ? ` tone-${entry.tone}` : '');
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

    const editBtn = document.createElement('button');
    editBtn.className     = 'btn btn-ghost';
    editBtn.style.cssText = 'padding:.2rem .5rem;font-size:.78rem;';
    editBtn.textContent   = '✎';
    editBtn.addEventListener('click', () => openEdit(entry));

    const delBtn = document.createElement('button');
    delBtn.className   = 'btn-danger btn';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', () => deleteEntry(entry.id));

    actions.append(editBtn, delBtn);

    const content = document.createElement('div');
    content.className   = 'entry-content';
    window.Sanitize.setContent(content, entry, 'entry');

    card.append(actions, meta, content);
    return card;
  }

  // ── הוספה / מחיקה / עריכה ────────────────────────────────────
  async function addEntry() {
    const value = entryEditor.getValue();
    if (value.empty) { entryEditor.focus(); return; }
    submitBtn.disabled = true;
    try {
      const key       = dayKey(currentDate);            // היום המקומי שבו נכתבת הרשומה
      const isToday   = key === dayKey(new Date());
      const createdAt = isToday ? undefined : selectedDateISO();
      const entry = await API.createEntry(
        { content: value.content, html: value.html, tone: newTone || null,
          rating: newRating || null, category: catInput.value.trim() || null },
        createdAt,
        key
      );
      const list = (dayCache.get(key) || []).slice();
      list.push(entry);
      list.sort(byTime);
      dayCache.set(key, list);
      closePanel();
      if (dayKey(currentDate) === key) {
        renderEntries(list);
        setTimeout(() =>
          entriesEl.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50
        );
      }
    } catch (e) {
      alert('שגיאה בהוספת רשומה: ' + e);
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function deleteEntry(id) {
    if (!await confirmDialog('למחוק את הרשומה?')) return;
    try {
      await API.deleteEntry(id);
      const key = dayKey(currentDate);
      dayCache.set(key, currentList().filter(e => e.id !== id));
      renderEntries(currentList());
    } catch (e) { alert('שגיאה במחיקה: ' + e); }
  }

  function openEdit(entry) {
    editingEntry       = entry;
    editTone           = entry.tone   || null;
    editRating         = entry.rating || null;
    editEditor.setValue(entry);
    editCatInput.value = entry.category || '';
    window.setToneSelector(editToneSel, editTone);
    window.setRatingBtn(editRatingBtn, editRating);
    editModal.classList.remove('hidden');
    editEditor.focus();
  }

  function closeEdit() {
    editModal.classList.add('hidden');
    editingEntry = null;
  }

  async function saveEdit() {
    if (!editingEntry) return;
    const value = editEditor.getValue();
    if (value.empty) return;
    editSaveBtn.disabled = true;
    try {
      const updated = await API.updateEntry({
        id: editingEntry.id, content: value.content, html: value.html,
        tone: editTone || null, rating: editRating || null,
        category: editCatInput.value.trim() || null,
      });
      const key  = dayKey(currentDate);
      const list = currentList().slice();
      const idx  = list.findIndex(e => e.id === updated.id);
      if (idx !== -1) list[idx] = updated;
      dayCache.set(key, list);
      closeEdit();
      renderEntries(list);
    } catch (e) {
      alert('שגיאה בשמירה: ' + e);
    } finally {
      editSaveBtn.disabled = false;
    }
  }

  // ── ניקוי בנעילה: אין תוכן מפוענח בזיכרון ה-JS או ב-DOM ───────
  function clear() {
    active = false;
    viewToken++;                       // תשובות שעדיין בדרך יתעלמו
    dayCache.clear();
    entriesEl.textContent = '';
    if (entryEditor) entryEditor.clear();
    if (editEditor)  editEditor.clear();
    catInput.value        = '';
    editCatInput.value    = '';
    newTone = null; newRating = null; editTone = null; editRating = null;
    closePanel();
    closeEdit();
  }

  // נקרא כשהרשומות השתנו מחוץ למסך הזה (למשל מחיקה בהיסטוריה)
  function invalidate() {
    dayCache.clear();
  }

  window.JournalView = { load, clear, invalidate };

})();
