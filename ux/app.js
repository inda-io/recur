(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CAT = Object.fromEntries(Api.CATEGORIES.map(c => [c.id, c]));
  const color = id => `var(--${CAT[id] ? id : 'ink-3'})`;
  const { MONTHS } = Recur;

  const state = {
    tenant: null,
    start: null,          // first month shown: {y, m}
    upDays: +(localStorage.getItem('recur.upDays') || 30),
    focus: null,          // date holding the grid's tab stop
    occ: [],              // occurrences in the visible 12 months
    tasks: [],
  };

  const fmt = (d, opts) => {
    const p = Recur.parse(d);
    return new Date(Date.UTC(p.y, p.m - 1, p.d)).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
  };
  const horizon = () => Recur.addDays(Recur.today(), Api.HORIZON_DAYS);
  const windowRange = () => {
    const s = state.start, e = Recur.addMonths(s.y, s.m, 11);
    return { from: Recur.iso(s.y, s.m, 1), to: Recur.iso(e.y, e.m, Recur.daysInMonth(e.y, e.m)), e };
  };
  const relDays = n => n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`;

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.h);
    toast.h = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // ---------------------------------------------------------------- data
  async function refresh() {
    const { from, to } = windowRange();
    const T = Recur.today();
    const [occ, near, tasks] = await Promise.all([
      Api.getOccurrences(state.tenant, from, to),
      Api.getOccurrences(state.tenant, Recur.addDays(T, -365), Recur.addDays(T, state.upDays - 1)),
      Api.getTasks(state.tenant),
    ]);
    state.occ = occ;
    state.tasks = tasks;
    renderGrid();
    renderUpcoming(near);
    if ($('#day').open) renderDay($('#day').dataset.date);
    if ($('#drawer').open && $('#drawer').dataset.view === 'list') renderTaskList();
  }

  const byDate = list => list.reduce((m, o) => ((m[o.date] ||= []).push(o), m), {});

  // ---------------------------------------------------------------- year planner
  function renderGrid() {
    const T = Recur.today(), H = horizon();
    const s = state.start;
    const { from, to, e } = windowRange();
    const due = byDate(state.occ);
    if (!state.focus || state.focus < from || state.focus > to) state.focus = T >= from && T <= to ? T : from;

    $('#range-label').innerHTML = s.y === e.y
      ? `${MONTHS[s.m - 1]} to ${MONTHS[e.m - 1]} <small>${s.y}</small>`
      : `${MONTHS[s.m - 1]} <small>${s.y}</small> to ${MONTHS[e.m - 1]} <small>${e.y}</small>`;

    let h = '<div class="colhead corner" aria-hidden="true"></div>';
    for (let d = 1; d <= 31; d++) h += `<div class="colhead" aria-hidden="true">${d}</div>`;
    h += '<div class="colhead total" aria-hidden="true">Due</div>';

    for (let i = 0; i < 12; i++) {
      const { y, m } = Recur.addMonths(s.y, s.m, i);
      const dim = Recur.daysInMonth(y, m);
      const current = y === Recur.parse(T).y && m === Recur.parse(T).m;
      let total = 0;
      h += `<div class="rowhead${current ? ' current' : ''}"><b>${MONTHS[m - 1].slice(0, 3)}</b>${i === 0 || m === 1 ? `<span>${y}</span>` : ''}</div>`;
      for (let d = 1; d <= 31; d++) {
        if (d > dim) { h += '<div class="cell void" aria-hidden="true"></div>'; continue; }
        const date = Recur.iso(y, m, d);
        const wd = Recur.weekday(date);
        const items = due[date] || [];
        total += items.length;
        const cls = ['cell'];
        if (wd === 0 || wd === 6) cls.push('we');
        if (date === T) cls.push('today');
        if (date > H) cls.push('beyond');
        let style = '';
        if (items.length) {
          cls.push('due');
          const open = items.filter(o => o.status !== 'done');
          if (!open.length) cls.push('done');
          else if (date < T) cls.push('overdue');
          const shown = open.length ? open : items;
          const cats = [...new Set(shown.map(o => o.category))];
          const ink = c => open.length ? color(c) : `color-mix(in srgb, ${color(c)} 22%, white)`;
          style = cats.length === 1
            ? `background:${ink(cats[0])}`
            : `background:linear-gradient(${cats.map((c, k) => `${ink(c)} ${k * 100 / cats.length}% ${(k + 1) * 100 / cats.length}%`).join(',')})`;
        }
        const label = `${fmt(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${items.length ? `, ${items.length} due` : ''}${cls.includes('overdue') ? ', overdue' : ''}${date === T ? ', today' : ''}`;
        h += `<button type="button" class="${cls.join(' ')}" style="${style}" data-date="${date}" tabindex="${date === state.focus ? 0 : -1}" aria-label="${label}">`
          + `${'SMTWTFS'[wd]}${items.length > 1 ? `<span class="count">${items.length}</span>` : ''}</button>`;
      }
      h += `<div class="rowtotal${total ? '' : ' zero'}" aria-label="${total} due in ${MONTHS[m - 1]}">${total}</div>`;
    }
    $('#grid').innerHTML = h;
  }

  function renderLegend() {
    const cats = Api.CATEGORIES.map(c => `<li><i class="swatch" style="background:${color(c.id)}"></i>${esc(c.name)}</li>`).join('');
    $('#legend').innerHTML = cats
      + `<li><i class="swatch" style="background:var(--overdue)"></i>Overdue</li>`
      + `<li><i class="swatch done" style="background:var(--ink-3)"></i>All done</li>`
      + `<li><i class="swatch today"></i>Today</li>`
      + `<li><i class="swatch beyond"></i>Not scheduled yet (beyond ${Api.HORIZON_DAYS} days)</li>`;
  }

  function shiftMonths(n) {
    state.start = Recur.addMonths(state.start.y, state.start.m, n);
    refresh();
  }

  function moveFocus(date) {
    const { from, to } = windowRange();
    state.focus = date;
    if (date < from) { shiftMonths(-1); }
    else if (date > to) { shiftMonths(1); }
    else renderGrid();
    requestAnimationFrame(() => $(`.cell[data-date="${state.focus}"]`)?.focus());
  }

  $('#grid').addEventListener('click', e => {
    const c = e.target.closest('.cell[data-date]');
    if (c) { state.focus = c.dataset.date; openDay(c.dataset.date); }
  });
  $('#grid').addEventListener('keydown', e => {
    const c = e.target.closest('.cell[data-date]');
    if (!c) return;
    const d = c.dataset.date, p = Recur.parse(d);
    const sameDay = n => { const t = Recur.addMonths(p.y, p.m, n); return Recur.iso(t.y, t.m, Math.min(p.d, Recur.daysInMonth(t.y, t.m))); };
    const map = {
      ArrowLeft: () => Recur.addDays(d, -1),
      ArrowRight: () => Recur.addDays(d, 1),
      ArrowUp: () => sameDay(-1),
      ArrowDown: () => sameDay(1),
      Home: () => Recur.iso(p.y, p.m, 1),
      End: () => Recur.iso(p.y, p.m, Recur.daysInMonth(p.y, p.m)),
    };
    if (map[e.key]) { e.preventDefault(); moveFocus(map[e.key]()); }
  });
  $('#prev').onclick = () => shiftMonths(-1);
  $('#next').onclick = () => shiftMonths(1);
  $('#today-btn').onclick = () => {
    const p = Recur.parse(Recur.today());
    state.start = { y: p.y, m: p.m };
    state.focus = Recur.today();
    refresh();
  };

  // ---------------------------------------------------------------- due items
  function itemHTML(o, { showDate = false, edit = false } = {}) {
    const done = o.status === 'done';
    const meta = [showDate ? `Due ${fmt(o.date, { day: 'numeric', month: 'short' })}` : '', o.owner].filter(Boolean).map(esc).join(', ');
    return `<div class="item${done ? ' is-done' : ''}">
      <input type="checkbox" data-done="${o.date}|${o.taskId}" ${done ? 'checked' : ''} aria-label="Mark ${esc(o.title)} done">
      <div class="item-title"><i class="swatch" style="background:${color(o.category)}"></i><span>${esc(o.title)}</span></div>
      ${meta ? `<div class="item-meta">${meta}</div>` : ''}
      ${edit ? `<div class="item-meta">${esc(o.rule)}${done && o.doneAt ? `. Marked done ${fmt(o.doneAt.slice(0, 10), { day: 'numeric', month: 'short' })}` : ''}</div>` : ''}
      ${edit && o.notes ? `<p class="item-notes">${esc(o.notes)}</p>` : ''}
      ${edit ? `<button type="button" class="item-edit" data-edit="${o.taskId}">Edit task</button>` : ''}
    </div>`;
  }

  document.addEventListener('change', async e => {
    const box = e.target.closest('[data-done]');
    if (!box) return;
    const [date, taskId] = box.dataset.done.split('|');
    await Api.setDone(state.tenant, date, taskId, box.checked);
    toast(box.checked ? 'Marked done' : 'Marked not done');
    refresh();
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    const task = state.tasks.find(t => t.id === b.dataset.edit);
    if (task) { $('#day').close(); openDrawer(); renderForm(task); }
  });

  // ---------------------------------------------------------------- upcoming pane
  function renderUpcoming(near) {
    const T = Recur.today();
    const late = near.filter(o => o.date < T && o.status !== 'done');
    const ahead = byDate(near.filter(o => o.date >= T));
    let h = '';
    if (late.length) {
      h += `<div class="up-group late"><div class="up-date"><strong>Overdue</strong><span>${late.length} open</span></div>`
        + late.map(o => itemHTML(o, { showDate: true })).join('') + '</div>';
    }
    for (const date of Object.keys(ahead).sort()) {
      const n = Recur.diffDays(T, date);
      const title = n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : fmt(date, { weekday: 'short', day: 'numeric', month: 'short' });
      h += `<div class="up-group"><div class="up-date"><strong>${title}</strong><span>${n > 1 ? relDays(n) : fmt(date, { day: 'numeric', month: 'short' })}</span></div>`
        + ahead[date].map(o => itemHTML(o)).join('') + '</div>';
    }
    $('#up-list').innerHTML = h || `<p class="up-empty">Nothing due in the next ${state.upDays} days. Pick a longer range above, or add a recurring task.</p>`;
  }
  $('#up-days').onchange = e => {
    state.upDays = +e.target.value;
    localStorage.setItem('recur.upDays', state.upDays);
    refresh();
  };

  // ---------------------------------------------------------------- day dialog
  function renderDay(date) {
    const items = state.occ.filter(o => o.date === date);
    const n = Recur.diffDays(Recur.today(), date);
    $('#day-title').innerHTML = `${fmt(date, { weekday: 'long', day: 'numeric', month: 'long' })}<small>${Recur.parse(date).y}, ${relDays(n)}</small>`;
    let body = items.map(o => itemHTML(o, { edit: true })).join('');
    if (!items.length) body = date > horizon()
      ? `<p class="day-none">Due dates this far out are not scheduled yet. They appear once the date is within ${Api.HORIZON_DAYS} days.</p>`
      : '<p class="day-none">Nothing due on this day.</p>';
    $('#day-body').innerHTML = body;
  }
  function openDay(date) {
    $('#day').dataset.date = date;
    renderDay(date);
    $('#day').showModal();
  }
  $('#day-add').onclick = () => {
    const date = $('#day').dataset.date;
    $('#day').close();
    openDrawer();
    renderForm(null, date);
  };

  // ---------------------------------------------------------------- task drawer
  function openDrawer() {
    if (!$('#drawer').open) $('#drawer').showModal();
    renderTaskList();
  }
  $('#open-tasks').onclick = openDrawer;
  $('#drawer-back').onclick = () => renderTaskList();

  function nextDue(t) {
    const T = Recur.today();
    return Recur.occurrences(t, T, Recur.addDays(T, 800))[0];
  }

  function renderTaskList(filter = '') {
    const dr = $('#drawer');
    dr.dataset.view = 'list';
    $('#drawer-title').textContent = 'Recurring tasks';
    $('#drawer-back').hidden = true;
    const T = Recur.today();
    $('#drawer-body').innerHTML = `
      <div class="task-tools">
        <label class="sr-only" for="task-q">Find a task</label>
        <input id="task-q" type="search" placeholder="Find a task" value="${esc(filter)}" autocomplete="off">
        <button class="btn btn-primary" type="button" id="new-task">New task</button>
      </div>
      <ul class="task-list" id="task-list"></ul>`;
    const draw = q => {
      const list = state.tasks.filter(t => !q || (t.title + ' ' + (t.owner || '')).toLowerCase().includes(q.toLowerCase()));
      $('#task-list').innerHTML = list.length ? list.map(t => {
        const n = nextDue(t);
        return `<li><button type="button" data-task="${t.id}">
          <i class="swatch" style="background:${color(t.category)}"></i>
          <span class="t">${esc(t.title)}</span>
          <span class="n">${n ? `<b>${fmt(n, { day: 'numeric', month: 'short' })}</b>${relDays(Recur.diffDays(T, n))}` : 'Ended'}</span>
          <span class="r">${esc(Recur.describe(t))}${t.owner ? `, ${esc(t.owner)}` : ''}</span>
        </button></li>`;
      }).join('') : `<li class="up-empty">${q ? 'No task matches that search.' : 'No recurring tasks yet. Add the first one with New task.'}</li>`;
    };
    draw(filter);
    $('#task-q').oninput = e => draw(e.target.value);
    $('#new-task').onclick = () => renderForm(null);
    $('#task-list').onclick = e => {
      const b = e.target.closest('[data-task]');
      if (b) renderForm(state.tasks.find(t => t.id === b.dataset.task));
    };
  }

  function renderForm(task, date) {
    const dr = $('#drawer');
    dr.dataset.view = 'form';
    const isNew = !task;
    const D = date || Recur.today();
    const p = Recur.parse(D);
    const t = task || {
      title: '', category: 'compliance', frequency: 'monthly', interval: 1,
      weekday: Recur.weekday(D), day: p.d, month: p.m, startDate: D, endDate: '', owner: '', notes: '',
    };
    $('#drawer-title').textContent = isNew ? 'New recurring task' : 'Edit recurring task';
    $('#drawer-back').hidden = false;

    const opt = (v, label, sel) => `<option value="${v}"${sel ? ' selected' : ''}>${label}</option>`;
    const days = sel => Array.from({ length: 31 }, (_, i) => opt(i + 1, i + 1, sel === i + 1)).join('');
    const radio = (name, v, label, sel) => `<label><input type="radio" name="${name}" value="${v}"${sel ? ' checked' : ''}><span>${label}</span></label>`;

    $('#drawer-body').innerHTML = `
      <form class="form" id="task-form" novalidate>
        <label class="field"><span>Task</span>
          <input name="title" value="${esc(t.title)}" placeholder="e.g. Fire extinguisher AMC renewal" required autocomplete="off">
        </label>
        <p class="err" id="title-err" hidden>Give the task a name.</p>

        <fieldset class="field"><legend>Category</legend>
          <div class="cats">${Api.CATEGORIES.map(c => `<label><input type="radio" name="category" value="${c.id}"${t.category === c.id ? ' checked' : ''}><span><i class="swatch" style="background:${color(c.id)}"></i>${esc(c.name)}</span></label>`).join('')}</div>
        </fieldset>

        <fieldset class="field"><legend>Repeats</legend>
          <div class="seg">${radio('frequency', 'weekly', 'Weekly', t.frequency === 'weekly')}${radio('frequency', 'monthly', 'Monthly', t.frequency === 'monthly')}${radio('frequency', 'annual', 'Yearly', t.frequency === 'annual')}</div>
        </fieldset>

        <div class="field">
          <div class="rule">
            <label for="f-interval">Every</label>
            <input id="f-interval" name="interval" type="number" min="1" max="52" value="${t.interval || 1}">
            <span id="unit"></span>
            <span data-for="weekly">on</span>
            <span data-for="monthly">on the</span>
            <select name="mday" data-for="monthly" aria-label="Day of the month">${days(t.frequency === 'monthly' ? t.day : p.d)}${opt(0, 'last day', t.frequency === 'monthly' && t.day === 0)}</select>
            <span data-for="annual">on</span>
            <select name="aday" data-for="annual" aria-label="Day">${days(t.frequency === 'annual' ? t.day : p.d)}</select>
            <select name="month" data-for="annual" aria-label="Month">${MONTHS.map((n, i) => opt(i + 1, n, (t.month || p.m) === i + 1)).join('')}</select>
          </div>
          <div class="seg" data-for="weekly" role="radiogroup" aria-label="Day of the week">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n, i) => radio('weekday', (i + 1) % 7, n, (t.weekday ?? Recur.weekday(D)) === (i + 1) % 7)).join('')}</div>
        </div>

        <div class="row">
          <label class="field"><span>Starts</span><input type="date" name="startDate" value="${t.startDate}" required></label>
          <label class="field"><span>Ends <span class="hint">optional</span></span><input type="date" name="endDate" value="${t.endDate || ''}"></label>
        </div>
        <p class="err" id="date-err" hidden></p>

        <label class="field"><span>Owner <span class="hint">optional</span></span>
          <input name="owner" value="${esc(t.owner)}" placeholder="Who makes sure it gets done" autocomplete="off">
        </label>
        <label class="field"><span>Notes <span class="hint">optional</span></span>
          <textarea name="notes" rows="3" placeholder="Vendor, portal, contract number">${esc(t.notes)}</textarea>
        </label>

        <div class="preview" id="preview" aria-live="polite"></div>

        <div class="form-actions">
          <button class="btn btn-primary" type="submit">${isNew ? 'Add task' : 'Save changes'}</button>
          <button class="btn" type="button" id="cancel">Cancel</button>
          <span class="spacer"></span>
          ${isNew ? '' : '<button class="btn btn-danger" type="button" id="delete">Delete task</button>'}
        </div>
      </form>`;

    const form = $('#task-form');
    const f = form.elements;
    const collect = () => {
      const freq = f.frequency.value;
      return {
        ...(task || {}),
        title: f.title.value.trim(),
        category: f.category.value,
        frequency: freq,
        interval: Math.max(1, parseInt(f.interval.value, 10) || 1),
        weekday: +f.weekday.value,
        day: freq === 'monthly' ? +f.mday.value : +f.aday.value,
        month: +f.month.value,
        startDate: f.startDate.value,
        endDate: f.endDate.value,
        owner: f.owner.value.trim(),
        notes: f.notes.value.trim(),
      };
    };
    const sync = () => {
      const x = collect();
      const plural = x.interval > 1;
      $('#unit').textContent = { weekly: 'week', monthly: 'month', annual: 'year' }[x.frequency] + (plural ? 's' : '');
      form.querySelectorAll('[data-for]').forEach(el => { el.hidden = el.dataset.for !== x.frequency; });
      const pv = $('#preview');
      if (!x.startDate) { pv.innerHTML = '<p>Pick a start date to see the due dates.</p>'; return; }
      const from = x.startDate > Recur.today() ? x.startDate : Recur.today();
      const next = Recur.occurrences(x, from, Recur.addDays(from, 3700)).slice(0, 6);
      pv.innerHTML = `<h3>${esc(Recur.describe(x))}. Next due:</h3>`
        + (next.length ? `<ol>${next.map(d => `<li>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</li>`).join('')}</ol>` : '<p>No due dates after today with these settings.</p>');
    };
    form.addEventListener('input', sync);
    sync();
    if (isNew) f.title.focus();

    form.onsubmit = async e => {
      e.preventDefault();
      const x = collect();
      const titleBad = !x.title;
      const dateMsg = !x.startDate ? 'Pick a start date.' : x.endDate && x.endDate < x.startDate ? 'The end date must be on or after the start date.' : '';
      f.title.setAttribute('aria-invalid', titleBad);
      $('#title-err').hidden = !titleBad;
      $('#date-err').hidden = !dateMsg;
      $('#date-err').textContent = dateMsg;
      if (titleBad) { f.title.focus(); return; }
      if (dateMsg) { f.startDate.focus(); return; }
      await Api.saveTask(state.tenant, x);
      toast(isNew ? 'Task added' : 'Changes saved');
      await refresh();
      renderTaskList();
    };
    $('#cancel').onclick = () => renderTaskList();
    const del = $('#delete');
    if (del) del.onclick = async () => {
      if (!confirm(`Delete "${task.title}"? Its future due dates will be removed.`)) return;
      await Api.deleteTask(state.tenant, task.id);
      toast('Task deleted');
      await refresh();
      renderTaskList();
    };
  }

  // close buttons + click on backdrop
  document.querySelectorAll('dialog').forEach(d => {
    d.addEventListener('click', e => {
      if (e.target === d || e.target.closest('[data-close]')) d.close();
    });
  });
  $('#day').addEventListener('close', () => $(`.cell[data-date="${state.focus}"]`)?.focus());

  // ---------------------------------------------------------------- start
  async function init() {
    const tenants = await Api.listTenants();
    const saved = localStorage.getItem('recur.tenant');
    state.tenant = tenants.some(t => t.id === saved) ? saved : tenants[0].id;
    $('#tenant').innerHTML = tenants.map(t => `<option value="${t.id}"${t.id === state.tenant ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
    $('#tenant').onchange = e => {
      state.tenant = e.target.value;
      localStorage.setItem('recur.tenant', state.tenant);
      refresh();
    };
    $('#up-days').value = String(state.upDays);
    const p = Recur.parse(Recur.today());
    state.start = { y: p.y, m: p.m };
    renderLegend();
    refresh();
  }
  init();
})();
