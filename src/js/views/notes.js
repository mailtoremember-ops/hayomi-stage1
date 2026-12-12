// notes.js v6 — auto-save בלבד עם פידבק + סדר ידני לרשימה
// תיקונים ביחס לגרסה הקודמת:
//  • שמירות רצות בטור (לא חופפות), ומה שהוקלד תוך כדי שמירה לא נחשב "נקי"
//  • flush() — שמירה מיידית של שינויים תלויים לפני נעילה / טעינה מחדש
//  • כשל בשמירה מוצג למשתמש (ולא רק ל-console)
//  • clear() — מנקה מצב ותצוגה בנעילה
// סדר ידני: כפתורי ▲▼ (ו-Alt+חצים). הסדר נשמר ב-backend; עריכת פתק לא מזיזה אותו,
// ופתק חדש נכנס לראש הרשימה.

(function () {

  const notesList      = document.getElementById('notes-list');
  const addNoteBtn     = document.getElementById('add-note-btn');
  const noteEmpty      = document.getElementById('note-empty');
  const noteEditArea   = document.getElementById('note-edit-area');
  const noteTitleInp   = document.getElementById('note-title');
  const noteContentHost = document.getElementById('note-content-host');
  const deleteNoteBtn  = document.getElementById('delete-note-btn');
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

  let initialized = false;
  function initOnce() {
    if (initialized) return;
    initialized = true;

    // כל שינוי בתוכן (הקלדה, עיצוב, הדבקה) מסמן את הפתק כמלוכלך
    noteEditor = window.Editor.create(noteContentHost, {
      mode: 'note', placeholder: 'כתוב כאן...', onInput: markDirty,
    });

    addNoteBtn.addEventListener('click',    createNote);
    deleteNoteBtn.addEventListener('click', deleteActive);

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
      if (e.ctrlKey && (e.key === 's' || e.key === 'S' || e.key === 'ס')) {
        const tab = document.getElementById('tab-notes');
        if (!tab.classList.contains('hidden')) {
          e.preventDefault();
          saveActive(true);
        }
      }
    });
  }

  function toggleSidebar() {
    sidebarOpen = !sidebarOpen;
    notesSidebar.style.display            = sidebarOpen ? '' : 'none';
    notesLayout.style.gridTemplateColumns = sidebarOpen ? '220px 1fr' : '1fr';
    sidebarToggle.textContent = sidebarOpen ? '◀' : '▶';
    sidebarToggle.title       = sidebarOpen ? 'סגור רשימה' : 'פתח רשימה';
  }

  async function load() {
    initOnce();
    // שינויים שעדיין לא נשמרו חייבים להישמר לפני שמושכים מחדש מה-backend,
    // אחרת הטעינה תדרוס את מה שהוקלד
    await flush();
    try { notes = await API.getNotes(); }
    catch (e) { console.error('notes load:', e); notes = []; }
    renderList();
    if (activeId && notes.find(n => n.id === activeId)) openNote(activeId);
    else showEmpty();
  }

  function renderList() {
    notesList.innerHTML = '';
    if (notes.length === 0) {
      notesList.innerHTML =
        '<div style="padding:.8rem;font-size:.82rem;color:var(--text-muted);text-align:center;">אין רשימות עדיין</div>';
      return;
    }
    notes.forEach((note, index) => {
      const item  = document.createElement('div');
      item.className  = 'note-list-item' + (note.id === activeId ? ' active' : '');
      item.dataset.id = note.id;

      const title = document.createElement('span');
      title.className   = 'note-list-title';
      title.textContent = note.title || 'ללא כותרת';

      const del = document.createElement('button');
      del.className   = 'btn-danger btn';
      del.textContent = '✕';
      del.title       = 'מחיקה';
      del.style.cssText = 'font-size:.72rem;padding:.15rem .35rem;opacity:0;transition:opacity 150ms;flex-shrink:0;';

      // הזזה ברשימה — מופיעים במעבר עכבר, כמו כפתור המחיקה
      const mini = (label, tip, disabled) => {
        const b = document.createElement('button');
        b.className   = 'btn btn-ghost';
        b.textContent = label;
        b.title       = tip;
        b.disabled    = disabled;
        b.style.cssText = 'font-size:.68rem;padding:.1rem .3rem;opacity:0;transition:opacity 150ms;flex-shrink:0;';
        return b;
      };
      const up   = mini('▲', 'העלה', index === 0);
      const down = mini('▼', 'הורד', index === notes.length - 1);
      up.addEventListener('click',   e => { e.stopPropagation(); moveNote(note.id, -1); });
      down.addEventListener('click', e => { e.stopPropagation(); moveNote(note.id, +1); });

      const show = () => {
        [up, down].forEach(b => b.style.opacity = b.disabled ? '.3' : '1');
        del.style.opacity = '1';
      };
      const hide = () => {
        [up, down, del].forEach(b => b.style.opacity = '0');
      };
      item.addEventListener('mouseenter', show);
      item.addEventListener('mouseleave', hide);

      del.addEventListener('click', async e => {
        e.stopPropagation();
        if (!await confirmDialog('למחוק את הפתק?')) return;
        await deleteNote(note.id);
      });

      item.addEventListener('click', async () => {
        if (isDirty) await saveActive(false);
        openNote(note.id);
      });

      item.append(title, up, down, del);
      notesList.appendChild(item);
    });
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
    hideSaveIndicator();
    noteEditor.focus();
  }

  function showEmpty() {
    activeId = null;
    isDirty  = false;
    noteEmpty.classList.remove('hidden');
    noteEditArea.classList.add('hidden');
    notesList.querySelectorAll('.note-list-item').forEach(el =>
      el.classList.remove('active')
    );
  }

  async function createNote() {
    await reorderChain;
    if (isDirty) await saveActive(false);
    try {
      const note = await API.createNote({ title: 'רשימה חדשה', content: '', html: null });
      notes.unshift(note);
      renderList();
      openNote(note.id);
      noteTitleInp.select();
    } catch (e) {
      alert('שגיאה ביצירת רשימה: ' + e);
    }
  }

  function markDirty() {
    isDirty = true;
    editVersion++;
    hideSaveIndicator();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveActive(true), 1500);
  }

  // ── שמירה ────────────────────────────────────────────────────
  // כל השמירות עוברות בטור: שמירה חדשה מתחילה רק אחרי שהקודמת הסתיימה.
  let saveChain = Promise.resolve(true);

  function saveActive(showFeedback = false) {
    const run = saveChain.then(() => doSave(showFeedback));
    saveChain = run.catch(() => false);
    return run;                     // מחזיר true/false: האם הכל נשמר
  }

  // אף פעם לא זורק; מחזיר true אם אין מה לשמור או שהשמירה הצליחה
  async function doSave(showFeedback) {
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
      if (showFeedback && !isDirty) showSaveIndicator();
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
    if (!isDirty) { await saveChain; return true; }
    return saveActive(false);
  }

  let indicatorTimer = null;
  function showSaveIndicator() {
    saveIndicator.textContent = '✓ נשמר';
    saveIndicator.style.color = 'var(--accent)';
    saveIndicator.classList.remove('hidden');
    clearTimeout(indicatorTimer);
    indicatorTimer = setTimeout(hideSaveIndicator, 2000);
  }
  function showSaveError() {
    saveIndicator.textContent = '⚠ השמירה נכשלה';
    saveIndicator.style.color = 'var(--danger)';
    saveIndicator.classList.remove('hidden');
    clearTimeout(indicatorTimer);   // נשאר מוצג עד הקלדה או שמירה מוצלחת
  }
  function hideSaveIndicator() { saveIndicator.classList.add('hidden'); }

  // ── סדר ידני ─────────────────────────────────────────────────
  // כתיבות הסדר רצות בטור, כל אחת עם הרשימה כפי שהיתה ברגע הלחיצה
  let reorderChain = Promise.resolve();

  function moveNote(id, delta) {
    const i = notes.findIndex(n => n.id === id);
    const j = i + delta;
    if (i === -1 || j < 0 || j >= notes.length) return;
    [notes[i], notes[j]] = [notes[j], notes[i]];
    renderList();
    persistOrder();
  }

  function persistOrder() {
    const ids = notes.map(n => n.id);
    reorderChain = reorderChain.then(async () => {
      try {
        await API.reorderNotes(ids);
      } catch (e) {
        console.error('reorder:', e);
        alert('שגיאה בשמירת סדר הרשימות: ' + e);
        try { notes = await API.getNotes(); renderList(); } catch (_) {}   // סנכרון מחדש
      }
    });
    return reorderChain;
  }

  async function deleteActive() {
    if (!activeId) return;
    if (!await confirmDialog('למחוק את הפתק?')) return;
    await deleteNote(activeId);
  }

  async function deleteNote(id) {
    await reorderChain;
    try {
      await API.deleteNote(id);
      notes = notes.filter(n => n.id !== id);
      if (activeId === id) {
        isDirty = false;
        clearTimeout(saveTimer);
        notes.length > 0 ? openNote(notes[0].id) : showEmpty();
      }
      renderList();
    } catch (e) {
      alert('שגיאה במחיקה: ' + e);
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
    hideSaveIndicator();
    noteEmpty.classList.remove('hidden');
    noteEditArea.classList.add('hidden');
  }

  window.NotesView = { load, flush, clear };

})();
