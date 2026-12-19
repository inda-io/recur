// Date + recurrence rules. Mirror of Recur.Core/Recurrence.cs (the server is authoritative; this previews dates).
// Dates are 'YYYY-MM-DD' strings, computed in UTC so
// DST never shifts a day. The scheduler job must expand dates with these same rules.
const Recur = (() => {
  const DAY = 86400000;
  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return { y, m, d }; };
  const toUTC = s => { const p = parse(s); return Date.UTC(p.y, p.m - 1, p.d); };
  const fromUTC = t => { const d = new Date(t); return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); };
  const addDays = (s, n) => fromUTC(toUTC(s) + n * DAY);
  const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / DAY);
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const weekday = s => new Date(toUTC(s)).getUTCDay();
  const today = () => { const d = new Date(); return iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
  const addMonths = (y, m, n) => { const k = y * 12 + (m - 1) + n; return { y: Math.floor(k / 12), m: (k % 12) + 1 }; };

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  function occurrences(t, from, to) {
    const out = [];
    if (t.frequency === 'once') return t.startDate >= from && t.startDate <= to ? [t.startDate] : out;
    const start = t.startDate > from ? t.startDate : from;
    const end = t.endDate && t.endDate < to ? t.endDate : to;
    if (start > end) return out;
    const n = Math.max(1, t.interval | 0);
    const s0 = parse(t.startDate);

    if (t.frequency === 'weekly') {
      const first = addDays(t.startDate, (t.weekday - weekday(t.startDate) + 7) % 7);
      const k = first < start ? Math.ceil(diffDays(first, start) / (7 * n)) : 0;
      for (let d = addDays(first, k * 7 * n); d <= end; d = addDays(d, 7 * n)) out.push(d);
    } else if (t.frequency === 'monthly') {
      const st = parse(start);
      let idx = Math.max(0, (st.y - s0.y) * 12 + (st.m - s0.m));
      idx = Math.ceil(idx / n) * n;
      for (; ; idx += n) {
        const { y, m } = addMonths(s0.y, s0.m, idx);
        const dim = daysInMonth(y, m);
        const d = iso(y, m, t.day === 0 || t.day > dim ? dim : t.day);
        if (d > end) break;
        if (d >= start) out.push(d);
      }
    } else if (t.frequency === 'annual') {
      let yi = Math.max(0, parse(start).y - s0.y);
      yi = Math.ceil(yi / n) * n;
      for (; ; yi += n) {
        const y = s0.y + yi;
        const d = iso(y, t.month, Math.min(t.day, daysInMonth(y, t.month)));
        if (d > end) break;
        if (d >= start) out.push(d);
      }
    }
    return out;
  }

  const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

  function describe(t) {
    if (t.frequency === 'once') return 'One time';
    const n = Math.max(1, t.interval | 0);
    if (t.frequency === 'weekly')
      return n === 1 ? `Every ${WEEKDAYS[t.weekday]}` : `Every ${n} weeks on ${WEEKDAYS[t.weekday]}`;
    if (t.frequency === 'monthly') {
      const on = t.day === 0 ? 'the last day' : `the ${ordinal(t.day)}`;
      return n === 1 ? `Monthly on ${on}` : `Every ${n} months on ${on}`;
    }
    const on = `${t.day} ${MONTHS[t.month - 1].slice(0, 3)}`;
    return n === 1 ? `Yearly on ${on}` : `Every ${n} years on ${on}`;
  }

  return { iso, parse, addDays, diffDays, daysInMonth, weekday, today, addMonths, occurrences, describe, MONTHS, WEEKDAYS };
})();
