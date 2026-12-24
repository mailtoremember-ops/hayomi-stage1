// card-editor.js — עריכת רשומה בתוך הכרטיס, משותף ליומן ולהיסטוריה
(function () {

  const cardClass = tone => 'entry-card' + (tone ? ` tone-${tone}` : '') + ' editing';

  // find(id) → הכרטיס המוצג · build(entry) → כרטיס רגיל
  // latest(entry, ctx) → הגרסה העדכנית · onSaved(updated, ctx) → עדכון נתוני המסך
  function create({ find, build, latest, onSaved }) {
    let ed = null;                       // { id, entry, ctx, card, composer, saving }

    // משחרר את העורך ומוותר על העריכה, בלי לגעת ב-DOM
    function drop() {
      if (!ed) return;
      ed.composer.destroy();
      ed = null;
    }

    function cancel() {
      const cur = ed;
      if (!cur || cur.saving) return;
      drop();
      if (cur.card.isConnected) cur.card.replaceWith(build(latest(cur.entry, cur.ctx)));
    }

    // אם יש שינויים שלא נשמרו — שואלים; אחרת סוגרים בשקט. true = אפשר להמשיך
    async function leave() {
      const cur = ed;
      if (!cur) return true;
      if (cur.saving) return false;
      if (cur.composer.isDirty() &&
          !await confirmDialog('לבטל את השינויים ברשומה?', 'בטל שינויים')) return false;
      if (ed === cur) cancel();
      return true;
    }

    async function save() {
      const cur = ed;
      if (!cur || cur.saving) return;
      const value = cur.composer.getValue();
      if (value.empty) { cur.composer.focus(); return; }
      cur.saving = true;
      cur.composer.setBusy(true);
      try {
        const updated = await API.updateEntry({
          id: cur.id, content: value.content, html: value.html,
          tone: value.tone, rating: value.rating, category: value.category,
        });
        // אם בינתיים נעלמה העריכה (נעילה) — לא מציגים כלום
        const open = ed === cur;
        onSaved(updated, cur.ctx);
        if (open) {
          drop();
          if (cur.card.isConnected) cur.card.replaceWith(build(updated));
        }
      } catch (e) {
        showError('שגיאה בשמירה: ' + e);
        if (ed === cur) { cur.saving = false; cur.composer.setBusy(false); }
      }
    }

    async function start(entry, ctx) {
      if (ed) {
        if (ed.id === entry.id) { ed.composer.focus(); return; }
        if (!await leave()) return;
      }
      const target = find(entry.id);     // ייתכן שהרשימה נבנתה מחדש בזמן ההמתנה
      if (!target) return;

      const card = document.createElement('div');
      card.className  = cardClass(entry.tone);
      card.dataset.id = entry.id;

      const composer = window.Composer.create(card, {
        variant:     'card',
        submitTitle: 'שמור',
        onSubmit:    save,
        onCancel:    cancel,
        onChange:    m => { card.className = cardClass(m.tone); },
      });
      composer.setValue(entry, { openMeta: !!(entry.tone || entry.rating != null || entry.category) });

      target.replaceWith(card);
      ed = { id: entry.id, entry, ctx, card, composer, saving: false };
      composer.focus();
    }

    return {
      start, leave, drop,
      // לפני עריכה/מחיקה של אותה רשומה במסך אחר
      release: async id => (ed && ed.id === id ? leave() : true),
      forget:  id => { if (ed && ed.id === id) drop(); },
      isDirty: () => !!(ed && ed.composer.isDirty()),
      get id()   { return ed ? ed.id : null; },
      get ctx()  { return ed ? ed.ctx : null; },
      get card() { return ed ? ed.card : null; },
    };
  }

  window.CardEditor = { create };

})();
