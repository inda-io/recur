// In-browser stand-in for the Azure Tables API (see DATA_MODEL.md).
// Every call is async and tenant-scoped so the bodies can be swapped for fetch().
const Api = (() => {
  const KEY = 'recur.v1';
  const HORIZON_DAYS = 500; // the build job never schedules further ahead than this

  const CATEGORIES = [
    { id: 'compliance', name: 'Compliance' },
    { id: 'renewal', name: 'Renewal & AMC' },
    { id: 'payment', name: 'Payment' },
    { id: 'maintenance', name: 'Maintenance' },
  ];



  function load() {
    try { const raw = localStorage.getItem(KEY); if (raw) return JSON.parse(raw); } catch { }
    return seed();
  }
  const persist = () => localStorage.setItem(KEY, JSON.stringify(db));
  const uid = () => Math.random().toString(36).slice(2, 10);

  function seed() {
    const T = Recur.today();
    const y = Recur.parse(T).y;
    const ago = Recur.addDays(T, -420);
    const mk = (o) => ({ id: uid(), interval: 1, startDate: ago, endDate: '', owner: '', notes: '', ...o });
    const tenants = {
      acme: {
        name: 'Acme Facilities',
        tasks: [
          mk({ title: 'GSTR-3B filing', category: 'compliance', frequency: 'monthly', day: 20, owner: 'Priya (Accounts)', notes: 'File on the GST portal; keep the challan in the monthly folder.' }),
          mk({ title: 'TDS deposit', category: 'compliance', frequency: 'monthly', day: 7, owner: 'Priya (Accounts)' }),
          mk({ title: 'Advance tax instalment', category: 'compliance', frequency: 'monthly', interval: 3, day: 15, startDate: `${y - 1}-06-01`, owner: 'CA office' }),
          mk({ title: 'ROC annual return', category: 'compliance', frequency: 'annual', month: 11, day: 29, owner: 'Company secretary' }),
          mk({ title: 'Fire extinguisher AMC', category: 'renewal', frequency: 'annual', month: 3, day: 15, owner: 'Admin', notes: 'Vendor: SafeGuard Services. Ask for refill certificates.' }),
          mk({ title: 'Lift AMC renewal', category: 'renewal', frequency: 'annual', month: 1, day: 10, owner: 'Admin' }),
          mk({ title: 'Trade licence renewal', category: 'renewal', frequency: 'annual', month: 4, day: 30, owner: 'Admin' }),
          mk({ title: 'Domain and email renewal', category: 'renewal', frequency: 'annual', month: 8, day: 22, owner: 'IT' }),
          mk({ title: 'Office rent', category: 'payment', frequency: 'monthly', day: 1, owner: 'Accounts' }),
          mk({ title: 'Electricity bill', category: 'payment', frequency: 'monthly', day: 12, owner: 'Accounts' }),
          mk({ title: 'Internet bill', category: 'payment', frequency: 'monthly', day: 0, owner: 'Accounts' }),
          mk({ title: 'Generator test run', category: 'maintenance', frequency: 'weekly', weekday: 1, interval: 2, owner: 'Facilities' }),
          mk({ title: 'Server backup restore test', category: 'maintenance', frequency: 'monthly', day: 28, owner: 'IT' }),
        ],
        status: {},
      },
      northwind: {
        name: 'Northwind Clinic',
        tasks: [
          mk({ title: 'Biomedical waste licence', category: 'renewal', frequency: 'annual', month: 6, day: 30, owner: 'Dr. Rao' }),
          mk({ title: 'X-ray equipment AMC', category: 'renewal', frequency: 'annual', month: 2, day: 1, owner: 'Admin' }),
          mk({ title: 'Staff payroll', category: 'payment', frequency: 'monthly', day: 0, owner: 'Accounts' }),
          mk({ title: 'PF and ESI deposit', category: 'compliance', frequency: 'monthly', day: 15, owner: 'Accounts' }),
          mk({ title: 'Fridge temperature log review', category: 'maintenance', frequency: 'weekly', weekday: 1, owner: 'Head nurse' }),
        ],
        status: {},
      },
    };
    // Mark past occurrences done, but leave the two most recent of a couple of tasks open (overdue).
    for (const t of Object.values(tenants)) {
      t.tasks.forEach((task, i) => {
        const past = Recur.occurrences(task, ago, Recur.addDays(T, -1));
        const keepOpen = i % 4 === 1 ? 1 : 0;
        past.slice(0, past.length - keepOpen).forEach(d => {
          t.status[`${d}|${task.id}`] = { status: 'done', doneAt: d + 'T10:00:00Z' };
        });
      });
    }
    const out = { tenants };
    localStorage.setItem(KEY, JSON.stringify(out));
    return out;
  }

  let db = load();
  const tenant = id => db.tenants[id];

  return {
    HORIZON_DAYS,
    CATEGORIES,
    async listTenants() { return Object.entries(db.tenants).map(([id, t]) => ({ id, name: t.name })); },
    async getTasks(tid) { return structuredClone(tenant(tid).tasks).sort((a, b) => a.title.localeCompare(b.title)); },
    async saveTask(tid, task) {
      const list = tenant(tid).tasks;
      if (!task.id) task.id = uid();
      const i = list.findIndex(t => t.id === task.id);
      if (i >= 0) list[i] = task; else list.push(task);
      persist();
      return structuredClone(task);
    },
    async deleteTask(tid, id) {
      const t = tenant(tid);
      t.tasks = t.tasks.filter(x => x.id !== id);
      persist();
    },
    // Simulates reading occurrence rows the build job wrote: nothing beyond today + HORIZON_DAYS.
    async getOccurrences(tid, from, to) {
      const t = tenant(tid);
      const horizon = Recur.addDays(Recur.today(), HORIZON_DAYS);
      const until = to < horizon ? to : horizon;
      const out = [];
      for (const task of t.tasks) {
        for (const d of Recur.occurrences(task, from, until)) {
          const s = t.status[`${d}|${task.id}`];
          out.push({
            date: d, taskId: task.id, title: task.title, category: task.category,
            owner: task.owner, notes: task.notes, rule: Recur.describe(task),
            status: s ? s.status : 'open', doneAt: s ? s.doneAt : null,
          });
        }
      }
      return out.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
    },
    async setDone(tid, date, taskId, done) {
      const key = `${date}|${taskId}`;
      if (done) tenant(tid).status[key] = { status: 'done', doneAt: new Date().toISOString() };
      else delete tenant(tid).status[key];
      persist();
    },
    async reset() { localStorage.removeItem(KEY); db = seed(); },
  };
})();
