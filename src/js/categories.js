// categories.js — הצעות קטגוריה לשדה: נאספות רק כשנוגעים בשדה
(function () {

  let cache = null;              // Promise של [[שם, מספר רשומות]]
  let menu  = null;
  let owner = null;              // השדה שהתפריט שלו פתוח
  let items = [];
  let active = -1;

  function close() {
    if (menu) menu.remove();
    menu = owner = null;
    items = [];
    active = -1;
  }

  // אחרי שינוי ברשומות ובנעילה: לא משאירים שמות בזיכרון
  function clear() {
    cache = null;
    close();
  }

  function load() {
    if (!cache) {
      cache = window.API.getCategories();
      cache.catch(() => { cache = null; });
    }
    return cache;
  }

  function pick(input, name) {
    close();
    input.value = name;
    input.dataset.picking = '1';                      // שלא ייפתח מחדש
    input.dispatchEvent(new Event('input', { bubbles: true }));
    delete input.dataset.picking;
  }

  async function open(input) {
    const request = load();
    let all;
    try { all = await request; } catch { return; }
    // בינתיים יצאו מהשדה, ננעל או שהנתונים השתנו
    if (document.activeElement !== input || cache !== request) return;
    close();
    const typed = input.value.trim().toLowerCase();
    const found = all.filter(([name]) =>
      name.toLowerCase().includes(typed) && name.toLowerCase() !== typed);
    if (!found.length) return;

    owner = input;
    menu  = document.createElement('div');
    menu.className = 'cat-menu';
    menu.setAttribute('role', 'listbox');
    items = found.map(([name, count]) => {
      const item = document.createElement('div');
      item.className = 'cat-menu-item';
      item.setAttribute('role', 'option');
      const label = document.createElement('span');
      label.textContent = name;
      const num = document.createElement('small');
      num.textContent = count;
      item.append(label, num);
      item.addEventListener('mousedown', e => e.preventDefault());   // הפוקוס נשאר בשדה
      item.addEventListener('click', e => { e.stopPropagation(); pick(input, name); });
      item.dataset.name = name;
      menu.appendChild(item);
      return item;
    });
    document.body.appendChild(menu);

    // מתחת לשדה, ואם אין מקום — מעליו
    const r = input.getBoundingClientRect();
    menu.style.minWidth = `${Math.max(160, r.width)}px`;
    const below = r.bottom + 4 + menu.offsetHeight <= window.innerHeight;
    menu.style.top   = `${below ? r.bottom + 4 : r.top - 4 - menu.offsetHeight}px`;
    menu.style.right = `${document.documentElement.clientWidth - r.right}px`;
  }

  function move(delta) {
    active = (active + delta + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle('active', i === active));
    items[active].scrollIntoView({ block: 'nearest' });
  }

  function attach(input) {
    input.classList.add('has-suggestions');
    input.setAttribute('autocomplete', 'off');
    input.addEventListener('focus', () => open(input));
    input.addEventListener('click', () => open(input));
    input.addEventListener('input', () => { if (!input.dataset.picking) open(input); });
    input.addEventListener('blur',  () => { if (owner === input) close(); });
    input.addEventListener('keydown', e => {
      if (owner !== input) return;
      if (e.key === 'ArrowDown')      move(1);
      else if (e.key === 'ArrowUp')   move(active < 0 ? 0 : -1);
      else if (e.key === 'Enter' && active >= 0) pick(input, items[active].dataset.name);
      else if (e.key === 'Escape')    close();
      else return;
      e.preventDefault();
      e.stopPropagation();                            // Escape לא יבטל את העריכה
    });
  }

  window.addEventListener('resize', close);
  // גלילה של המסך מזיזה את השדה; גלילה בתוך התפריט עצמו לא
  window.addEventListener('scroll', e => { if (menu && e.target !== menu) close(); }, true);

  window.Categories = { attach, clear };

})();
