// util.js v1 — פונקציות טהורות (ללא DOM) כדי שאפשר יהיה לבדוק אותן ב-CI
(function () {

  function pad(n) { return String(n).padStart(2, '0'); }

  // מפתח יום (YYYY-MM-DD) לפי אזור הזמן המקומי.
  // בכוונה לא toISOString(): הוא UTC, ובישראל בין 00:00 ל-02:00/03:00
  // היה מחזיר את היום הקודם.
  function dayKey(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // מזיז תאריך ב-delta ימים קלנדריים (לא 24 שעות — בטוח מול מעבר שעון קיץ)
  function shiftDay(d, delta) {
    const r = new Date(d);
    r.setDate(r.getDate() + delta);
    return r;
  }

  window.Util = { pad, dayKey, shiftDay };

})();
