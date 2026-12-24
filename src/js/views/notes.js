// notes.js v9 — שמירה אוטומטית שקטה + סרגל כלים + חיפוש לפי דרישה (Ctrl+F) + סדר ידני
// תיקונים ביחס לגרסה הקודמת:
//  • שמירות רצות בטור (לא חופפות), ומה שהוקלד תוך כדי שמירה לא נחשב "נקי"
//  • flush() — שמירה מיידית של שינויים תלויים לפני נעילה / טעינה מחדש
//  • כשל בשמירה מוצג למשתמש, ונשאר מוצג עד לשמירה מוצלחת
//  • אישור "נשמר" מוצג רק אחרי Ctrl+S; שמירה אוטומטית שקטה
//  • אם השמירה נכשלה לא עוזבים את הפתק, כדי שהעריכה לא תאבד
//  • clear() — מנקה מצב ותצוגה בנעילה
// סדר ידני: כפתורי ▲▼ בסרגל (ו-Alt+חצים), מושבתים בזמן חיפוש. הסדר נשמר ב-backend; עריכת פתק לא מזיזה אותו,
// ופתק חדש נכנס לראש הרשימה.

(function () {

  const notesList      = document.getElementById('notes-list');
  const addNoteBtn     = document.getElementById('add-note-btn');
  const noteEmpty      = document.getElementById('note-empty');
  const noteEditArea   = document.getElementById('note-edit-area');
  const noteTitleInp   = document.getElementById('note-title');
  const noteContentHost = document.getElementById('note-content-host');
  const deleteNoteBtn  = document.getElementById('delete-note-btn');
  const upNoteBtn      = document.getElementById('note-up-btn');
  const downNoteBtn    = document.getElementById('note-down-btn');
  const searchInp      = document.getElementById('note-search');
  const searchBox      = document.getElementById('note-search-box');
  const searchBtn      = document.getElementById('note-search-toggle');
  const searchClearBtn = document.getElementById('note-search-clear');
  const findBar        = document.getElementById('note-find');
  const findCount      = document.getElementById('note-find-count');
  const findPrevBtn    = document.getElementById('note-find-prev');
  const findNextBtn    = document.getElementById('note-find-next');
  const sidebarToggle  = document.getElementById('sidebar-toggle');
  const notesLayout    = document.querySelector('.notes-layout');
  const notesSidebar   = document.querySelector('.notes-sidebar');
  const saveIndicator  = document.getElementById('save-indicator');

  let notes       = [];
  let activeId    = null;
  let saveTimer   = null;
  let isDirty     = false;
  let editVersion = 0;            // עולה בכל הקלדה; מזהה הקלדה שקרתה בזמן שמירה
  let sidebarOpen = true;
  let noteEditor  = null;         // עורך הטקסט המעוצב (editor.js)
  let finder      = null;         // הארה וניווט בין מופעים בפתק הפתוח (find.js)
  let matches     = null;         // Set של מזהים שתואמים לחיפוש; null = אין חיפוש
  let searchOpen  = false;        // שדה החיפוש מוצג רק לפי דרישה
  let loaded      = false;        // false אחרי נעילה: קיצורי מקלדת לא פותחים כלום
  let saveFailed  = false;        // הודעת הכשל נשארת עד לשמירה מוצלחת

  let initialized = false;
  function initOnce() {
    if (initialized) return;
    initialized = true;

    // כל שינוי בתוכן (הקלדה, עיצוב, הדבקה) מסמן את הפתק כמלוכלך
    noteEditor = window.Editor.create(noteContentHost, {
      mode: 'note', placeholder: 'כתוב כאן...', onInput: markDirty,
    });

    finder = window.NoteFind.create(noteEditor.area);

    addNoteBtn.addEventListener('click',    createNote);
    deleteNoteBtn.addEventListener('click', deleteActive);
    upNoteBtn.addEventListener('click',     () => moveNote(activeId, -1));
    downNoteBtn.addEventListener('click',   () => moveNote(activeId, +1));
    searchInp.addEventListener('input',     applySearch);
    searchInp.addEventListener('keydown',   e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      stepMatch(e.shiftKey ? -1 : +1);
    });
    findPrevBtn.addEventListener('click',   () => stepMatch(-1));
    findNextBtn.addEventListener('click',   () => stepMatch(+1));
    searchClearBtn.addEventListener('click', closeSearch);
    searchBtn.addEventListener('click',      () => (searchOpen ? closeSearch() : openSearch()));

    // Ctrl+F פותח חיפוש (במקום החיפוש המובנה של הדפדפן), Esc סוגר
    document.addEventListener('keydown', e => {
      const tab = document.getElementById('tab-notes');
      if (!loaded || tab.classList.contains('hidden')) return;
      if (e.ctrlKey && !e.altKey && e.code === 'KeyF') {
        e.preventDefault();
        openSearch();
      } else if (e.key === 'Escape' && searchOpen) {
        e.preventDefault();
        closeSearch();
      }
    });

    noteTitleInp.addEventListener('input',   markDirty);

    sidebarToggle.addEventListener('click', toggleSidebar);

    // Alt+חץ למעלה/למטה — הזזת הפתק הפתוח ברשימה
    document.addEventListener('keydown', e => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      const tab = document.getElementById('tab-notes');
      if (tab.classList.contains('hidden') || !activeId) return;
      e.preventDefault();
      moveNote(activeId, e.key === 'ArrowUp' ? -1 : +1);
    });

    // Ctrl+S — שמירה מיידית (גם בפריסת מקלדת עברית)
    document.addEventListener('keydown', e => {
      // לפי e.code — המקש הפיזי, בלי תלות בפריסת המקלדת
      if (e.ctrlKey && !e.altKey && e.code === 'KeyS') {
        const tab = document.getElementById('tab-notes');
        if (!tab.classList.contains('hidden')) {
          e.preventDefault();
          saveManually();
        }
      }
    });
  }

  function toggleSidebar() {
    if (sidebarOpen && searchOpen) closeSearch();   // לא משאירים סינון פעיל שלא רואים
    sidebarOpen = !sidebarOpen;
    notesSidebar.style.display            = sidebarOpen ? '' : 'none';
    notesLayout.style.gridTemplateColumns = sidebarOpen ? '220px 1fr' : '1fr';
    const label = sidebarOpen ? 'סגור רשימה' : 'פתח רשימה';
    sidebarToggle.title = label;
    sidebarToggle.setAttribute('aria-label', label);
  }

  async function load() {
    initOnce();
    // שינויים שעדיין לא נשמרו חייבים להישמר לפני שמושכים מחדש מה-backend,
    // אחרת הטעינה תדרוס את מה שהוקלד. אם השמירה נכשלה — לא טוענים מחדש.
    if (!await flush()) return;
    try { notes = await API.getNotes(); }
    catch (e) { console.error('notes load:', e); notes = []; }
    loaded = true;
    computeMatches();
    renderList();
    if (activeId && notes.find(n => n.id === activeId)) openNote(activeId);
    else showEmpty();
  }

  // ── חיפוש ────────────────────────────────────────────────────
  function openSearch() {
    if (!sidebarOpen) toggleSidebar();
    setSearchOpen(true);
    searchInp.focus();
    searchInp.select();                       // Ctrl+F חוזר: מוכן להקלדת מילה חדשה
  }

  // סגירה מנקה את הסינון ואת ההארות
  function closeSearch() {
    hideSearch();
    applySearch();
    if (activeId) noteEditor.area.focus({ preventScroll: true });
  }

  function hideSearch() {
    searchInp.value = '';
    setSearchOpen(false);
  }

  function setSearchOpen(open) {
    searchOpen = open;
    searchBox.classList.toggle('hidden', !open);
    searchBtn.classList.toggle('active', open);
  }

  // ההתאמות מחושבות רק כשטקסט החיפוש משתנה (ובטעינה), ולא אחרי שמירה:
  // כך פתק לא נעלם מהרשימה תוך כדי עריכה.
  const normalize = s => String(s || '').replace(/\u00a0/g, ' ').toLowerCase();

  function computeMatches() {
    const q = normalize(searchInp.value.trim());
    if (!q) { matches = null; return; }
    matches = new Set(notes.filter(n => {
      // בפתק הפתוח עם שינויים שטרם נשמרו מחפשים במה שמוצג בעורך
      const live = n.id === activeId && isDirty;
      const title   = live ? noteTitleInp.value : n.title;
      const content = live ? noteEditor.getValue().content : n.content;
      return normalize(title).includes(q) || normalize(content).includes(q);
    }).map(n => n.id));
  }

  function applySearch() {
    computeMatches();
    renderList();
    updateToolbar();
    showMatches();
  }

  // ── מופעים בפתק הפתוח ────────────────────────────────────────
  // נקרא כשמשתנה טקסט החיפוש או הפתק הפתוח: קופץ למופע הראשון
  function showMatches() {
    if (!finder) return;
    if (matches && activeId) finder.search(searchInp.value.trim());
    else finder.clear();
    updateFindBar();
  }

  function stepMatch(delta) {
    finder.step(delta);
    updateFindBar();
  }

  function updateFindBar() {
    const { index, total } = finder.position();
    findBar.classList.toggle('hidden', !matches || !activeId);
    findCount.textContent = total ? `${index} מתוך ${total}` : 'אין מופעים בפתק';
    findPrevBtn.disabled = findNextBtn.disabled = total < 2;
  }

  const visibleNotes = () => matches ? notes.filter(n => matches.has(n.id)) : notes;

  function renderList() {
    notesList.innerHTML = '';
    const shown = visibleNotes();
    if (shown.length === 0) {
      notesList.innerHTML =
        '<div style="padding:.8rem;font-size:.82rem;color:var(--text-muted);text-align:center;">' +
        (matches ? 'לא נמצאו פתקים' : 'אין רשימות עדיין') + '</div>';
      return;
    }
    shown.forEach(note => {
      const item  = document.createElement('div');
      item.className  = 'note-list-item' + (note.id === activeId ? ' active' : '');
      item.dataset.id = note.id;
      item.title      = note.title || 'ללא כותרת';     // tooltip לכותרת ארוכה

      const title = document.createElement('span');
      title.className   = 'note-list-title';
      title.textContent = note.title || 'ללא כותרת';

      item.addEventListener('click', async () => {
        if (await saveBeforeLeaving()) openNote(note.id);
      });

      item.append(title);
      notesList.appendChild(item);
    });
  }

  function updateToolbar() {
    const i = notes.findIndex(n => n.id === activeId);
    const canMove = i !== -1 && !matches;
    upNoteBtn.disabled     = !canMove || i === 0;
    downNoteBtn.disabled   = !canMove || i === notes.length - 1;
    deleteNoteBtn.disabled = i === -1;
  }

  function openNote(id) {
    const note = notes.find(n => n.id === id);
    if (!note) { showEmpty(); return; }
    activeId             = id;
    isDirty              = false;
    noteTitleInp.value   = note.title;
    noteEditor.setValue(note);              // html אם יש, אחרת טקסט רגיל
    noteEmpty.classList.add('hidden');
    noteEditArea.classList.remove('hidden');
    noteEditArea.style.display = 'flex';
    notesList.querySelectorAll('.note-list-item').forEach(el =>
      el.classList.toggle('active', parseInt(el.dataset.id, 10) === id)
    );
    resetSaveIndicator();
    updateToolbar();
    noteEditor.focus();
    showMatches();                          // אחרי focus, כדי שהגלילה למופע תנצח
  }

  function showEmpty() {
    activeId = null;
    isDirty  = false;
    noteEmpty.classList.remove('hidden');
    noteEditArea.classList.add('hidden');
    notesList.querySelectorAll('.note-list-item').forEach(el =>
      el.classList.remove('active')
    );
    resetSaveIndicator();
    updateToolbar();
    showMatches();
  }

  async function createNote() {
    await reorderChain;
    if (!await saveBeforeLeaving()) return;
    try {
      const note = await API.createNote({ title: 'רשימה חדשה', content: '', html: null });
      notes.unshift(note);
      hideSearch();                             // שהפתק החדש יופיע ברשימה
      matches = null;
      renderList();
      openNote(note.id);
      noteTitleInp.select();
    } catch (e) {
      showError('שגיאה ביצירת רשימה: ' + e);
    }
  }

  function markDirty() {
    isDirty = true;
    editVersion++;
    hideSavedMessage();
    if (matches) { finder.refresh(); updateFindBar(); }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveActive, 1500);
  }

  // ── שמירה ────────────────────────────────────────────────────
  // כל השמירות עוברות בטור: שמירה חדשה מתחילה רק אחרי שהקודמת הסתיימה.
  let saveChain = Promise.resolve(true);

  function saveActive() {
    const run = saveChain.then(doSave);
    saveChain = run.catch(() => false);
    return run;                     // מחזיר true/false: האם הכל נשמר
  }

  // אף פעם לא זורק; מחזיר true אם אין מה לשמור או שהשמירה הצליחה
  async function doSave() {
    if (!activeId || !isDirty) return true;
    clearTimeout(saveTimer);

    // לוכדים את מה שיישמר ברגע זה (מה שיוקלד אחר כך ייחשב שינוי חדש)
    const id      = activeId;
    const version = editVersion;
    const title   = noteTitleInp.value.trim() || 'ללא כותרת';
    const value   = noteEditor.getValue();   // { content: טקסט רגיל לחיפוש, html: מנוקה או null }

    try {
      const updated = await API.updateNote({ id, title, content: value.content, html: value.html });
      const idx = notes.findIndex(n => n.id === id);
      if (idx !== -1) notes[idx] = updated;       // עריכה לא משנה את מקום הפתק ברשימה

      // "נקי" רק אם בזמן השמירה לא הוקלד דבר; אחרת נשאר מלוכלך וישמר שוב
      if (activeId === id && editVersion === version) isDirty = false;

      renderList();
      if (saveFailed) resetSaveIndicator();
      return true;
    } catch (e) {
      console.error('saveActive:', e);
      showSaveError();
      return false;
    }
  }

  // שמירה מיידית של שינויים תלויים (נעילה, מעבר טאב, טעינה מחדש).
  // מחזיר false אם נשארו שינויים שלא נשמרו.
  async function flush() {
    clearTimeout(saveTimer);
    await reorderChain;
    const saved = await saveBeforeLeaving();   // כולל מה שהוקלד תוך כדי שמירה
    await saveChain;
    return saved;
  }

  // לפני מעבר לפתק אחר: שומרים עד שהכל נקי. false = השמירה נכשלה, נשארים כאן.
  async function saveBeforeLeaving() {
    while (activeId && isDirty) {
      if (!await saveActive()) return false;
    }
    return true;
  }

  // Ctrl+S — אישור מוצג גם כשהכל כבר נשמר אוטומטית
  async function saveManually() {
    if (!activeId) return;
    if (await saveActive() && !isDirty) showSaveIndicator();
  }

  let indicatorTimer = null;
  function showSaveIndicator() {
    saveIndicator.textContent = '✓ נשמר';
    saveIndicator.style.color = 'var(--accent)';
    saveIndicator.classList.remove('hidden');
    clearTimeout(indicatorTimer);
    indicatorTimer = setTimeout(hideSavedMessage, 2000);
  }
  function showSaveError() {
    saveFailed = true;
    saveIndicator.textContent = '⚠ השמירה נכשלה';
    saveIndicator.style.color = 'var(--danger)';
    saveIndicator.classList.remove('hidden');
    clearTimeout(indicatorTimer);   // נשאר מוצג עד שמירה מוצלחת
  }
  function hideSavedMessage() { if (!saveFailed) saveIndicator.classList.add('hidden'); }
  function resetSaveIndicator() {
    saveFailed = false;
    clearTimeout(indicatorTimer);
    saveIndicator.classList.add('hidden');
  }

  // ── סדר ידני ─────────────────────────────────────────────────
  // כתיבות הסדר רצות בטור, כל אחת עם הרשימה כפי שהיתה ברגע הלחיצה
  let reorderChain = Promise.resolve();

  function moveNote(id, delta) {
    if (matches) return;              // הזזה בתוך רשימה מסוננת אינה מוגדרת
    const i = notes.findIndex(n => n.id === id);
    const j = i + delta;
    if (i === -1 || j < 0 || j >= notes.length) return;
    [notes[i], notes[j]] = [notes[j], notes[i]];
    renderList();
    updateToolbar();
    // שהפתק שהוזז יישאר בתצוגה (הכפתורים כבר לא צמודים אליו)
    notesList.querySelector?.('.note-list-item.active')?.scrollIntoView?.({ block: 'nearest' });
    persistOrder();
  }

  function persistOrder() {
    const ids = notes.map(n => n.id);
    reorderChain = reorderChain.then(async () => {
      try {
        await API.reorderNotes(ids);
      } catch (e) {
        console.error('reorder:', e);
        showError('שגיאה בשמירת סדר הרשימות: ' + e);
        try { notes = await API.getNotes(); renderList(); updateToolbar(); } catch (_) {}   // סנכרון מחדש
      }
    });
    return reorderChain;
  }

  async function deleteActive() {
    const note = notes.find(n => n.id === activeId);
    if (!note) return;
    // השם בשאלה: הכפתור מרוחק מהפתק, ובחיפוש ייתכן שהפתק כלל לא ברשימה
    const name = noteTitleInp.value.trim() || 'ללא כותרת';
    if (!await confirmDialog(`למחוק את הפתק "${name}"?`)) return;
    await deleteNote(note.id);
  }

  async function deleteNote(id) {
    clearTimeout(saveTimer);
    await reorderChain;
    await saveChain;                  // שלא תרוץ שמירה על פתק שנמחק
    try {
      await API.deleteNote(id);
      notes = notes.filter(n => n.id !== id);
      if (activeId === id) {
        isDirty = false;
        const next = visibleNotes()[0];
        next ? openNote(next.id) : showEmpty();
      }
      renderList();
      updateToolbar();
    } catch (e) {
      if (isDirty) saveTimer = setTimeout(saveActive, 1500);
      showError('שגיאה במחיקה: ' + e);
    }
  }

  // ── ניקוי בנעילה: אין תוכן מפוענח בזיכרון ה-JS או ב-DOM ───────
  // חשוב: לקרוא ל-flush() לפני, כי כאן כל מה שלא נשמר נמחק.
  function clear() {
    clearTimeout(saveTimer);
    clearTimeout(indicatorTimer);
    notes    = [];
    activeId = null;
    isDirty  = false;
    editVersion++;
    notesList.textContent = '';
    noteTitleInp.value    = '';
    if (noteEditor) noteEditor.clear();
    loaded  = false;
    hideSearch();
    matches = null;
    resetSaveIndicator();
    updateToolbar();
    showMatches();                              // מסיר את ההארות
    noteEmpty.classList.remove('hidden');
    noteEditArea.classList.add('hidden');
  }

  window.NotesView = { load, flush, clear };

})();
