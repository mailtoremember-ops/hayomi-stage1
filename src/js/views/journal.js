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
  let editing      = null;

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
      if (!await leaveEditing()) return;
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
    if (!active || !pinnedToday || editing) return;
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
    if (pinnedToday && !editing) currentDate = new Date();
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
    if (!await leaveEditing()) return;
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
    if (editing && (editing.key !== dayKey(currentDate) ||
                    !(list || []).some(e => e.id === editing.id))) dropEditing();
    entriesEl.innerHTML = '';
    if (!list || list.length === 0) {
      entriesEl.innerHTML =
        '<div class="empty-state">אין רשומות להיום.<br>לחץ על + כדי להוסיף.</div>';
      return;
    }
    // הכרטיס שבעריכה נשמר כמות שהוא — כך הוספה/מחיקה של רשומה אחרת לא מוחקת טקסט שלא נשמר
    list.forEach(entry => entriesEl.appendChild(
      editing && editing.id === entry.id ? editing.card : buildCard(entry)));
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
      alert('שגיאה בהוספת רשומה: ' + e);
    } finally {
      composer.setBusy(false);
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

  // ── עריכה במקום ──────────────────────────────────────────────
  function findCard(id) {
    return Array.from(entriesEl.children).find(c => c.dataset && c.dataset.id == id) || null;
  }

  function latest(ed) {
    return (dayCache.get(ed.key) || []).find(e => e.id === ed.id) || ed.entry;
  }

  // משחרר את העורך ומוותר על העריכה, בלי לגעת ב-DOM של הרשימה
  function dropEditing() {
    if (!editing) return;
    editing.composer.destroy();
    editing = null;
  }

  async function startEdit(entry) {
    if (editing) {
      if (editing.id === entry.id) { editing.composer.focus(); return; }
      if (!await leaveEditing()) return;
    }
    const target = findCard(entry.id);        // ייתכן שהרשימה נבנתה מחדש בזמן ההמתנה
    if (!target) return;

    const editCard = document.createElement('div');
    editCard.className  = cardClass(entry.tone) + ' editing';
    editCard.dataset.id = entry.id;

    const composer = window.Composer.create(editCard, {
      variant:     'card',
      submitTitle: 'שמור',
      onSubmit:    saveEdit,
      onCancel:    cancelEdit,
      onChange:    m => { editCard.className = cardClass(m.tone) + ' editing'; },
    });
    composer.setValue(entry, { openMeta: !!(entry.tone || entry.rating != null || entry.category) });

    target.replaceWith(editCard);
    editing = { id: entry.id, key: dayKey(currentDate), entry, card: editCard, composer, saving: false };
    composer.focus();
  }

  function cancelEdit() {
    const ed = editing;
    if (!ed || ed.saving) return;
    editing = null;
    ed.composer.destroy();
    if (ed.card.isConnected) ed.card.replaceWith(buildCard(latest(ed)));
  }

  // לפני מעבר יום: אם יש שינויים שלא נשמרו — שואלים; אחרת סוגרים בשקט.
  // true = אפשר להמשיך
  async function leaveEditing() {
    const ed = editing;
    if (!ed) return true;
    if (ed.saving) return false;
    if (ed.composer.isDirty() &&
        !await confirmDialog('לבטל את השינויים ברשומה?', 'בטל שינויים')) return false;
    if (editing === ed) cancelEdit();
    return true;
  }

  async function saveEdit() {
    const ed = editing;
    if (!ed || ed.saving) return;
    const value = ed.composer.getValue();
    if (value.empty) { ed.composer.focus(); return; }
    ed.saving = true;
    ed.composer.setBusy(true);
    try {
      const updated = await API.updateEntry({
        id: ed.id, content: value.content, html: value.html,
        tone: value.tone, rating: value.rating, category: value.category,
      });
      // המטמון של היום שבו התחילה העריכה (לא בהכרח היום המוצג עכשיו)
      const list = dayCache.get(ed.key);
      if (list) {
        const idx = list.findIndex(e => e.id === updated.id);
        if (idx !== -1) {
          const next = list.slice();
          next[idx] = updated;
          dayCache.set(ed.key, next);
        }
      }
      // אם בינתיים נעלמה העריכה (נעילה) — לא מציגים כלום
      if (editing === ed) {
        editing = null;
        ed.composer.destroy();
        if (ed.card.isConnected) ed.card.replaceWith(buildCard(updated));
      }
    } catch (e) {
      alert('שגיאה בשמירה: ' + e);
      if (editing === ed) { ed.saving = false; ed.composer.setBusy(false); }
    }
  }

  // ── ניקוי בנעילה: אין תוכן מפוענח בזיכרון ה-JS או ב-DOM ───────
  function clear() {
    active = false;
    viewToken++;                       // תשובות שעדיין בדרך יתעלמו
    dayCache.clear();
    entriesEl.textContent = '';
    if (composer) composer.clear();
    dropEditing();
    closePanel();
  }

  // יש טקסט שעוד לא נשמר: טיוטה בפאנל, או עריכה במקום שלא נשמרה
  function isDirty() {
    return !!((composer && composer.isDirty()) ||
              (editing && editing.composer.isDirty()));
  }

  // נקרא כשהרשומות השתנו מחוץ למסך הזה (למשל מחיקה בהיסטוריה)
  function invalidate() {
    dayCache.clear();
  }

  window.JournalView = { load, clear, invalidate, isDirty };

})();
