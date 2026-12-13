// icons.js v1 — אייקוני SVG אחידים (קו 2px, currentColor), כדי שכל הכפתורים ייראו כמשפחה אחת.
// המחרוזות קבועות בקוד (לא מגיעות מהמשתמש), ולכן בטוח להכניס אותן ב-innerHTML.
(function () {

  function svg(inner, sw) {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
           'stroke-width="' + (sw || 2) + '" stroke-linecap="round" stroke-linejoin="round" ' +
           'aria-hidden="true">' + inner + '</svg>';
  }

  const Icons = {
    search: svg('<circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/>'),
    tag:    svg('<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/>' +
                '<line x1="7" y1="7" x2="7.01" y2="7"/>'),
    send:   svg('<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>', 2.5),
    check:  svg('<polyline points="20 6 9 17 4 12"/>', 2.5),
    close:  svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
    pencil: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
    trash:  svg('<polyline points="3 6 5 6 21 6"/>' +
                '<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>' +
                '<path d="M10 11v6"/><path d="M14 11v6"/>' +
                '<path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>'),
  };

  // כפתור אייקון: name מתוך Icons, label לנגישות ול-tooltip
  Icons.button = function (name, label, onClick, danger) {
    const b = document.createElement('button');
    b.type      = 'button';
    b.className = 'icon-btn' + (danger ? ' danger' : '');
    b.title     = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = Icons[name];
    b.addEventListener('click', onClick);
    return b;
  };

  window.Icons = Icons;

})();
