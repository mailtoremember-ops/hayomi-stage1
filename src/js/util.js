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

  // יום ראשון של השבוע שבו נמצא d
  function weekStart(d) {
    return shiftDay(d, -d.getDay());
  }

  const hebDayFormat = new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric' });

  // א' בחודש העברי שבו נמצא d: הולכים אחורה יום-יום, כך שגם אדר א'/ב' מסתדרים מעצמם
  function hebMonthStart(d) {
    let r = new Date(d);
    r.setHours(12, 0, 0, 0);
    for (let i = 0; i < 30; i++) {
      if (parseInt(hebDayFormat.format(r), 10) === 1) break;
      r = shiftDay(r, -1);
    }
    return r;
  }

  window.Util = { pad, dayKey, shiftDay, weekStart, hebMonthStart };

})();
