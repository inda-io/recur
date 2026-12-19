(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CAT = Object.fromEntries(Api.CATEGORIES.map(c => [c.id, c]));
  const ROLE = Object.fromEntries(Api.ROLES.map(r => [r.id, r]));
  const cat = id => CAT[id] ? id : 'compliance';
  const { MONTHS } = Recur;
  const phoneView = matchMedia('(max-width: 760px)');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const state = {
    me: null,          // { phone, name, photo, boards: [{id, name, role}], today, horizon }
    boardId: null,
    members: [],       // [{ phone, name, role, photo }]
    tasks: [],
    occ: [],           // due dates in the 12 months from `start`
    near: [],          // overdue + coming up
    start: null,       // first month of the loaded window {y, m}
    month: null,       // month shown on a phone {y, m}
    focus: null,       // date holding the grid's tab stop
    upDays: +(localStorage.getItem('recur.upDays') || 30),
    whose: localStorage.getItem('recur.whose') || 'all',
  };

  // ---------------------------------------------------------------- helpers
  // Building an Intl formatter is slow (the year grid needs 372 labels), so keep one per option set.
  const formatters = new Map();
  const fmt = (d, opts) => {
    const key = JSON.stringify(opts);
    let f = formatters.get(key);
    if (!f) formatters.set(key, f = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts }));
    const p = Recur.parse(d.slice(0, 10));
    return f.format(new Date(Date.UTC(p.y, p.m - 1, p.d)));
  };
  const today = () => state.me?.today || Recur.today();
  const horizon = () => state.me?.horizon || Recur.addDays(today(), 540);
  const relDays = n => n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`;
  const phoneText = p => `+91 ${p.slice(0, 5)} ${p.slice(5)}`;
  const normPhone = s => {
    let d = String(s || '').replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? d : null;
  };
  const monthKey = ({ y, m }) => y * 12 + m;
  const board = () => state.me?.boards.find(b => b.id === state.boardId);
  const role = () => board()?.role || 'viewer';
  const canEdit = () => role() === 'owner' || role() === 'editor';
  const isOwner = () => role() === 'owner';
  const canTick = o => canEdit() || o.assignee === state.me.phone;
  const member = phone => state.members.find(m => m.phone === phone);
  const displayName = (name, phone) => name && name !== phone ? name : phoneText(phone);
  const firstName = phone => { const m = member(phone); return m ? displayName(m.name, m.phone).split(' ')[0] : 'Former member'; };

  const AV = ['#CFE0F7', '#CDEBDB', '#F9DCC4', '#E3D8F6', '#FBE0EA', '#D6EEF0', '#F2ECC2'];
  function avatar(phone, size = '', person) {
    const p = person || member(phone) || (phone === state.me?.phone ? { name: state.me.name, photo: state.me.photo } : null);
    const name = p?.name && p.name !== phone ? p.name : '';
    const bg = AV[[...String(phone)].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
    const initials = name ? name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() : String(phone).slice(-2);
    return `<span class="av ${size}" style="--av:${bg}" aria-hidden="true">${p?.photo ? `<img src="${esc(p.photo)}" alt="">` : esc(initials)}</span>`;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.h);
    toast.h = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /** Runs an API call: a lapsed session goes back to sign-in, anything else shows its message and rethrows. */
  async function guard(fn) {
    try { return await fn(); }
    catch (e) {
      if (e instanceof Api.AuthError) showGate(); else toast(e.message);
      throw e;
    }
  }
  const quiet = p => p.catch(() => { });

  function setView(v) {
    document.body.dataset.view = v;
    if (v !== 'app') document.querySelectorAll('dialog[open]').forEach(d => d.close());
  }

  // ---------------------------------------------------------------- data
  const windowRange = () => {
    const s = state.start, e = Recur.addMonths(s.y, s.m, 11);
    return { from: Recur.iso(s.y, s.m, 1), to: Recur.iso(e.y, e.m, Recur.daysInMonth(e.y, e.m)), e };
  };

  async function refresh({ paint = true } = {}) {
    const id = state.boardId;
    if (!id) return;
    const { from, to } = windowRange();
    const T = today();
    const [tasks, occ, near] = await guard(() => Promise.all([
      Api.getTasks(id),
      Api.getOccurrences(id, from, to),
      Api.getOccurrences(id, Recur.addDays(T, -365), Recur.addDays(T, state.upDays - 1)),
    ]));
    if (id !== state.boardId) return;
    const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
    const enrich = o => ({ ...o, rule: byId[o.taskId] ? Recur.describe(byId[o.taskId]) : 'Task deleted', notes: byId[o.taskId]?.notes });
    state.tasks = tasks;
    state.occ = occ.map(enrich);
    state.near = near.map(enrich);
    if (!paint) return;
    render();
    if ($('#day').open) renderDay($('#day').dataset.date);
    if ($('#drawer').open && $('#drawer').dataset.view === 'list') renderTaskList($('#task-q')?.value || '');
  }

  async function loadMembers() {
    state.members = await guard(() => Api.getMembers(state.boardId));
  }

  const byDate = list => list.reduce((m, o) => ((m[o.date] ||= []).push(o), m), {});

  function render() {
    if (phoneView.matches) renderMonth(); else renderGrid();
    renderUpcoming();
  }

  /** Class list, inline colours and label for one day, shared by the year and month grids. */
  function paint(date, items) {
    const T = today();
    const wd = Recur.weekday(date);
    const cls = ['cell'];
    if (wd === 0 || wd === 6) cls.push('we');
    if (date === T) cls.push('today');
    if (date > horizon()) cls.push('beyond');
    let style = '';
    if (items.length) {
      cls.push('due');
      const open = items.filter(o => o.status !== 'done');
      if (!open.length) cls.push('done');
      else if (date < T) cls.push('overdue');
      const cats = [...new Set((open.length ? open : items).map(o => cat(o.category)))];
      const fill = c => open.length ? `var(--c-${c})` : `color-mix(in srgb, var(--c-${c}) 40%, white)`;
      const bg = cats.length === 1 ? fill(cats[0])
        : `linear-gradient(${cats.map((c, k) => `${fill(c)} ${k * 100 / cats.length}% ${(k + 1) * 100 / cats.length}%`).join(',')})`;
      style = `background:${bg};color:var(--c-${cats[0]}-ink)`;
    }
    const label = `${fmt(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${items.length ? `, ${items.length} due` : ''}${cls.includes('overdue') ? ', overdue' : ''}${date === T ? ', today' : ''}`;
    return { cls: cls.join(' '), style, label };
  }

  // ---------------------------------------------------------------- year planner (desktop)
  function renderGrid() {
    const T = today();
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
    const tp = Recur.parse(T);
    for (let i = 0; i < 12; i++) {
      const { y, m } = Recur.addMonths(s.y, s.m, i);
      const dim = Recur.daysInMonth(y, m);
      let total = 0;
      h += `<div class="rowhead${y === tp.y && m === tp.m ? ' current' : ''}"><b>${MONTHS[m - 1].slice(0, 3)}</b>${i === 0 || m === 1 ? `<span>${y}</span>` : ''}</div>`;
      for (let d = 1; d <= 31; d++) {
        if (d > dim) { h += '<div class="cell void" aria-hidden="true"></div>'; continue; }
        const date = Recur.iso(y, m, d);
        const items = due[date] || [];
        total += items.length;
        const p = paint(date, items);
        h += `<button type="button" class="${p.cls}" style="${p.style}" data-date="${date}" tabindex="${date === state.focus ? 0 : -1}" aria-label="${p.label}">`
          + `${'SMTWTFS'[Recur.weekday(date)]}${items.length > 1 ? `<span class="count">${items.length}</span>` : ''}</button>`;
      }
      h += `<div class="rowtotal${total ? '' : ' zero'}" aria-label="${total} due in ${MONTHS[m - 1]}">${total}</div>`;
    }
    $('#grid').innerHTML = h;
  }

  function renderLegend() {
    $('#legend').innerHTML = Api.CATEGORIES.map(c => `<li><i class="swatch" style="background:var(--c-${c.id})"></i>${esc(c.name)}</li>`).join('')
      + `<li><i class="swatch" style="background:var(--c-overdue)"></i>Overdue</li>`
      + `<li><i class="swatch" style="background:color-mix(in srgb, var(--c-compliance) 40%, white)"></i>All done</li>`
      + `<li><i class="swatch today"></i>Today</li>`
      + `<li><i class="swatch beyond"></i>Not scheduled yet (after ${fmt(horizon(), { day: 'numeric', month: 'short', year: 'numeric' })})</li>`;
  }

  function shiftMonths(n) {
    state.start = Recur.addMonths(state.start.y, state.start.m, n);
    renderGrid();
    quiet(refresh());
  }

  function moveFocus(date) {
    const { from, to } = windowRange();
    state.focus = date;
    if (date < from) shiftMonths(-1);
    else if (date > to) shiftMonths(1);
    else renderGrid();
    requestAnimationFrame(() => $(`#grid .cell[data-date="${state.focus}"]`)?.focus());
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
      ArrowLeft: () => Recur.addDays(d, -1), ArrowRight: () => Recur.addDays(d, 1),
      ArrowUp: () => sameDay(-1), ArrowDown: () => sameDay(1),
      Home: () => Recur.iso(p.y, p.m, 1), End: () => Recur.iso(p.y, p.m, Recur.daysInMonth(p.y, p.m)),
    };
    if (map[e.key]) { e.preventDefault(); moveFocus(map[e.key]()); }
  });
  $('#prev').onclick = () => shiftMonths(-1);
  $('#next').onclick = () => shiftMonths(1);
  $('#today-btn').onclick = () => {
    const p = Recur.parse(today());
    state.start = { y: p.y, m: p.m };
    state.focus = today();
    quiet(refresh());
  };

  // ---------------------------------------------------------------- month view (phone)
  function renderMonth() {
    const { y, m } = state.month;
    const T = today();
    const due = byDate(state.occ);
    const first = Recur.iso(y, m, 1);
    const dim = Recur.daysInMonth(y, m);
    const last = Recur.iso(y, m, dim);
    if (!state.focus || state.focus < first || state.focus > last) state.focus = T >= first && T <= last ? T : first;
    $('#month-label').innerHTML = `${MONTHS[m - 1]} <small>${y}</small>`;
    const lead = (Recur.weekday(first) + 6) % 7; // Monday first
    let h = '<span class="cell void"></span>'.repeat(lead);
    for (let d = 1; d <= dim; d++) {
      const date = Recur.iso(y, m, d);
      const items = due[date] || [];
      const p = paint(date, items);
      h += `<button type="button" class="${p.cls}" style="${p.style}" data-date="${date}" tabindex="${date === state.focus ? 0 : -1}" aria-label="${p.label}">${d}${items.length > 1 ? `<span class="count">${items.length}</span>` : ''}</button>`;
    }
    h += '<span class="cell void"></span>'.repeat((7 - (lead + dim) % 7) % 7);
    $('#month-grid').innerHTML = h;
  }

  /** Moves the phone's month by n, reloading when it leaves the loaded 12 months. */
  function changeMonth(n) {
    state.month = Recur.addMonths(state.month.y, state.month.m, n);
    state.focus = null;
    const k = monthKey(state.month), s = monthKey(state.start);
    if (k < s || k > s + 11) {
      state.start = n < 0 ? Recur.addMonths(state.month.y, state.month.m, -11) : { ...state.month };
      renderMonth();
      quiet(refresh());
    } else renderMonth();
  }

  /** Slides the grid out, swaps the month, slides the new one in. */
  function slideMonth(dir) {
    const grid = $('#month-grid'), w = $('#month-swipe').clientWidth;
    if (reduceMotion.matches) { grid.style.transform = ''; changeMonth(dir); return; }
    grid.classList.add('anim');
    grid.style.transform = `translateX(${-dir * w}px)`;
    setTimeout(() => {
      grid.classList.remove('anim');
      changeMonth(dir);
      grid.style.transform = `translateX(${dir * w}px)`;
      void grid.offsetWidth;
      grid.classList.add('anim');
      grid.style.transform = 'translateX(0)';
    }, 200);
  }

  (() => {
    const sw = $('#month-swipe'), grid = $('#month-grid');
    let sx = null, sy = 0, dx = 0, dragging = false, swallowClick = false;
    sw.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      sx = e.clientX; sy = e.clientY; dx = 0; dragging = false;
    });
    sw.addEventListener('pointermove', e => {
      if (sx === null) return;
      const mx = e.clientX - sx, my = e.clientY - sy;
      if (!dragging) {
        if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.2) {
          dragging = true;
          sw.setPointerCapture(e.pointerId);
          grid.classList.remove('anim');
        } else if (Math.abs(my) > 10) { sx = null; return; }
      }
      if (dragging) { dx = mx; grid.style.transform = `translateX(${dx}px)`; }
    });
    const end = () => {
      if (sx === null) return;
      sx = null;
      if (!dragging) return;
      dragging = false;
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 0);
      if (Math.abs(dx) > Math.min(80, sw.clientWidth * .2)) slideMonth(dx < 0 ? 1 : -1);
      else { grid.classList.add('anim'); grid.style.transform = 'translateX(0)'; }
    };
    sw.addEventListener('pointerup', end);
    sw.addEventListener('pointercancel', end);
    grid.addEventListener('click', e => {
      if (swallowClick) { e.preventDefault(); return; }
      const c = e.target.closest('.cell[data-date]');
      if (c) { state.focus = c.dataset.date; openDay(c.dataset.date); }
    });
    grid.addEventListener('keydown', e => {
      const c = e.target.closest('.cell[data-date]');
      if (!c) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (!step) return;
      e.preventDefault();
      const target = Recur.addDays(c.dataset.date, step);
      const tp = Recur.parse(target);
      if (tp.m !== state.month.m || tp.y !== state.month.y) changeMonth(step > 0 ? 1 : -1);
      state.focus = target;
      renderMonth();
      $(`#month-grid .cell[data-date="${target}"]`)?.focus();
    });
  })();
  $('#m-prev').onclick = () => slideMonth(-1);
  $('#m-next').onclick = () => slideMonth(1);
  $('#m-today').onclick = () => {
    const p = Recur.parse(today());
    changeMonth(monthKey(p) - monthKey(state.month));
  };

  phoneView.addEventListener('change', () => {
    if (!state.boardId) return;
    if (phoneView.matches) {
      // keep the month in the loaded window
      const k = monthKey(state.month), s = monthKey(state.start);
      if (k < s || k > s + 11) state.month = { ...state.start };
    }
    render();
  });

  // ---------------------------------------------------------------- due items
  function itemHTML(o, { showDate = false, detail = false } = {}) {
    const done = o.status === 'done';
    const meta = [showDate ? `Due ${fmt(o.date, { day: 'numeric', month: 'short' })}` : '', o.assignee ? firstName(o.assignee) : ''].filter(Boolean).map(esc).join(', ');
    const doneBy = done && o.doneBy ? ` by ${esc(o.doneBy === state.me.phone ? 'you' : firstName(o.doneBy))}` : '';
    return `<div class="item${done ? ' is-done' : ''}">
      <input type="checkbox" data-done="${o.date}|${esc(o.taskId)}" ${done ? 'checked' : ''} ${canTick(o) ? '' : 'disabled'} aria-label="Mark ${esc(o.title)} done">
      <div class="item-title"><i class="dot" style="background:var(--c-${cat(o.category)})"></i><span>${esc(o.title)}</span></div>
      ${o.assignee ? `<span class="item-who" title="${esc(firstName(o.assignee))}">${avatar(o.assignee, 'av-sm')}</span>` : ''}
      ${meta ? `<div class="item-meta">${meta}</div>` : ''}
      ${detail ? `<div class="item-meta">${esc(o.rule)}${done && o.doneAt ? `. Done ${fmt(o.doneAt, { day: 'numeric', month: 'short' })}${doneBy}` : ''}</div>` : ''}
      ${detail && o.notes ? `<p class="item-notes">${esc(o.notes)}</p>` : ''}
      ${detail && canEdit() && state.tasks.some(t => t.id === o.taskId) ? `<button type="button" class="item-edit" data-edit="${esc(o.taskId)}">Edit task</button>` : ''}
    </div>`;
  }

  document.addEventListener('change', async e => {
    const box = e.target.closest('[data-done]');
    if (!box) return;
    const [date, taskId] = box.dataset.done.split('|');
    box.disabled = true;
    try {
      await guard(() => Api.setDone(state.boardId, date, taskId, box.checked));
      toast(box.checked ? 'Marked done' : 'Marked not done');
    } catch { box.checked = !box.checked; }
    box.disabled = false;
    quiet(refresh());
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    const task = state.tasks.find(t => t.id === b.dataset.edit);
    if (task) { $('#day').close(); openDrawer('list'); renderForm(task); }
  });

  // ---------------------------------------------------------------- coming up
  function renderUpcoming() {
    const T = today();
    const mine = state.whose === 'mine';
    const list = state.near.filter(o => !mine || o.assignee === state.me.phone);
    const late = list.filter(o => o.date < T && o.status !== 'done');
    const ahead = byDate(list.filter(o => o.date >= T));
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
    $('#up-list').innerHTML = h || `<p class="up-empty">${!state.tasks.length
      ? (canEdit() ? 'No tasks on this board yet. Add a renewal, filing or bill to get started.' : 'No tasks on this board yet.')
      : mine ? `Nothing assigned to you in the next ${state.upDays} days.` : `Nothing due in the next ${state.upDays} days. Pick a longer range above.`}</p>`;
  }
  $('#up-days').onchange = e => {
    state.upDays = +e.target.value;
    localStorage.setItem('recur.upDays', state.upDays);
    quiet(refresh());
  };
  document.querySelectorAll('input[name=whose]').forEach(r => {
    r.checked = r.value === state.whose;
    r.onchange = () => { state.whose = r.value; localStorage.setItem('recur.whose', r.value); renderUpcoming(); };
  });

  // ---------------------------------------------------------------- day sheet
  function renderDay(date) {
    const items = state.occ.filter(o => o.date === date);
    const n = Recur.diffDays(today(), date);
    $('#day-title').innerHTML = `${fmt(date, { weekday: 'long', day: 'numeric', month: 'long' })}<small>${Recur.parse(date).y}, ${relDays(n)}</small>`;
    $('#day-body').innerHTML = items.map(o => itemHTML(o, { detail: true })).join('') || (date > horizon()
      ? '<p class="day-none">Repeating tasks this far out aren\'t scheduled yet. Each month Recur schedules the next 18 months.</p>'
      : '<p class="day-none">Nothing due on this day.</p>');
    $('#day-add').hidden = !canEdit();
  }
  function openDay(date) {
    $('#day').dataset.date = date;
    renderDay(date);
    $('#day').showModal();
  }
  $('#day-add').onclick = () => {
    const date = $('#day').dataset.date;
    $('#day').close();
    openDrawer('list');
    renderForm(null, date);
  };

  // ---------------------------------------------------------------- drawer
  function openDrawer(view) {
    if (!$('#drawer').open) $('#drawer').showModal();
    ({ list: renderTaskList, people: renderPeople, profile: renderProfile })[view]();
  }
  function drawerHead(view, title, back = false) {
    $('#drawer').dataset.view = view;
    $('#drawer-title').textContent = title;
    $('#drawer-back').hidden = !back;
  }
  $('#open-tasks').onclick = () => openDrawer('list');
  $('#open-board').onclick = () => openDrawer('people');
  $('#open-profile').onclick = () => openDrawer('profile');
  $('#drawer-back').onclick = () => renderTaskList();
  $('#fab').onclick = () => { openDrawer('list'); renderForm(null); };

  // ---------------- all tasks
  function nextDue(t) {
    const T = today();
    return Recur.occurrences(t, t.frequency === 'once' ? '0000-01-01' : T, Recur.addDays(T, 800))[0];
  }

  function renderTaskList(filter = '') {
    drawerHead('list', 'Tasks');
    const T = today();
    $('#drawer-body').innerHTML = `
      <div class="task-tools">
        <label class="sr-only" for="task-q">Find a task</label>
        <input id="task-q" type="search" placeholder="Find a task" value="${esc(filter)}" autocomplete="off">
        ${canEdit() ? '<button class="btn btn-primary" type="button" id="new-task">New task</button>' : ''}
      </div>
      <ul class="task-list" id="task-list"></ul>`;
    const draw = q => {
      const list = state.tasks.filter(t => !q || (t.title + ' ' + (t.assignee ? firstName(t.assignee) : '')).toLowerCase().includes(q.toLowerCase()));
      $('#task-list').innerHTML = list.length ? list.map(t => {
        const n = nextDue(t);
        const inner = `<i class="dot" style="background:var(--c-${cat(t.category)})"></i>
          <span class="t">${esc(t.title)}</span>
          <span class="n">${n ? `<b>${fmt(n, { day: 'numeric', month: 'short' })}</b>${relDays(Recur.diffDays(T, n))}` : 'Ended'}</span>
          <span class="r">${esc(Recur.describe(t))}${t.assignee ? `, ${esc(firstName(t.assignee))}` : ''}</span>`;
        return canEdit() ? `<li><button type="button" data-task="${esc(t.id)}">${inner}</button></li>` : `<li class="task-row">${inner}</li>`;
      }).join('') : `<li class="up-empty">${q ? 'No task matches that search.' : canEdit() ? 'No tasks yet. Add the first one with New task.' : 'No tasks on this board yet.'}</li>`;
    };
    draw(filter);
    $('#task-q').oninput = e => draw(e.target.value);
    if ($('#new-task')) $('#new-task').onclick = () => renderForm(null);
    $('#task-list').onclick = e => {
      const b = e.target.closest('[data-task]');
      if (b) renderForm(state.tasks.find(t => t.id === b.dataset.task));
    };
  }

  // ---------------- add / edit a task
  function renderForm(task, date) {
    const isNew = !task;
    drawerHead('form', isNew ? 'New task' : 'Edit task', true);
    const D = date || today();
    const p = Recur.parse(D);
    const t = task || {
      title: '', category: 'compliance', frequency: 'monthly', interval: 1, weekday: Recur.weekday(D),
      day: p.d, month: p.m, startDate: D, endDate: null, assignee: state.me.phone, notes: '',
    };
    const opt = (v, label, sel) => `<option value="${v}"${sel ? ' selected' : ''}>${esc(label)}</option>`;
    const days = sel => Array.from({ length: 31 }, (_, i) => opt(i + 1, i + 1, sel === i + 1)).join('');
    const radio = (name, v, label, sel) => `<label><input type="radio" name="${name}" value="${v}"${sel ? ' checked' : ''}><span>${label}</span></label>`;
    const dayOfMonth = t.frequency === 'weekly' || t.frequency === 'once' ? p.d : (t.day || p.d);

    $('#drawer-body').innerHTML = `
      <form class="form" id="task-form" novalidate>
        <label class="field"><span>Task</span>
          <input name="title" value="${esc(t.title)}" placeholder="e.g. Fire extinguisher AMC renewal" required maxlength="200" autocomplete="off">
        </label>
        <p class="err" id="title-err" hidden>Give the task a name.</p>

        <fieldset class="field"><legend>Repeats</legend>
          <div class="seg">${radio('frequency', 'once', 'One time', t.frequency === 'once')}${radio('frequency', 'weekly', 'Weekly', t.frequency === 'weekly')}${radio('frequency', 'monthly', 'Monthly', t.frequency === 'monthly')}${radio('frequency', 'annual', 'Yearly', t.frequency === 'annual')}</div>
        </fieldset>

        <div class="field" data-repeat>
          <div class="rule">
            <label for="f-interval">Every</label>
            <input id="f-interval" name="interval" type="number" min="1" max="52" value="${t.interval || 1}">
            <span id="unit"></span>
            <span data-for="weekly">on</span>
            <span data-for="monthly">on the</span>
            <select name="mday" data-for="monthly" aria-label="Day of the month">${days(dayOfMonth)}${opt(0, 'last day', t.frequency === 'monthly' && t.day === 0)}</select>
            <span data-for="annual">on</span>
            <select name="aday" data-for="annual" aria-label="Day">${days(dayOfMonth)}</select>
            <select name="month" data-for="annual" aria-label="Month">${MONTHS.map((n, i) => opt(i + 1, n, (t.frequency === 'annual' ? t.month : p.m) === i + 1)).join('')}</select>
          </div>
          <div class="seg seg-sm" data-for="weekly" role="radiogroup" aria-label="Day of the week">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n, i) => radio('weekday', (i + 1) % 7, n, (t.frequency === 'weekly' ? t.weekday : Recur.weekday(D)) === (i + 1) % 7)).join('')}</div>
        </div>

        <div class="row">
          <label class="field"><span id="start-label">Starts</span><input type="date" name="startDate" value="${t.startDate}" required></label>
          <label class="field" data-repeat><span>Ends <span class="hint">optional</span></span><input type="date" name="endDate" value="${t.endDate || ''}"></label>
        </div>
        <p class="err" id="date-err" hidden></p>

        <label class="field"><span>Assigned to</span>
          <select name="assignee">${opt('', 'Nobody')}${state.members.map(m => opt(m.phone, m.phone === state.me.phone ? `${displayName(m.name, m.phone)} (you)` : displayName(m.name, m.phone), t.assignee === m.phone)).join('')}</select>
        </label>

        <fieldset class="field"><legend>Category</legend>
          <div class="cats">${Api.CATEGORIES.map(c => `<label style="--cat:var(--c-${c.id});--cat-ink:var(--c-${c.id}-ink)"><input type="radio" name="category" value="${c.id}"${t.category === c.id ? ' checked' : ''}><span><i class="dot" style="background:var(--c-${c.id}-ink)"></i>${esc(c.name)}</span></label>`).join('')}</div>
        </fieldset>

        <label class="field"><span>Notes <span class="hint">optional</span></span>
          <textarea name="notes" rows="3" maxlength="2000" placeholder="Vendor, portal, contract number">${esc(t.notes)}</textarea>
        </label>

        <div class="preview" id="preview" aria-live="polite"></div>
        <p class="err" id="save-err" hidden></p>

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
        id: task?.id,
        title: f.title.value.trim(),
        category: f.category.value,
        frequency: freq,
        interval: freq === 'once' ? 1 : Math.max(1, Math.min(52, parseInt(f.interval.value, 10) || 1)),
        weekday: +f.weekday.value,
        day: freq === 'monthly' ? +f.mday.value : +f.aday.value,
        month: +f.month.value,
        startDate: f.startDate.value,
        endDate: freq === 'once' ? null : f.endDate.value || null,
        assignee: f.assignee.value || null,
        notes: f.notes.value.trim() || null,
      };
    };
    const sync = () => {
      const x = collect();
      const once = x.frequency === 'once';
      form.querySelectorAll('[data-repeat]').forEach(el => { el.hidden = once; });
      $('#start-label').textContent = once ? 'Due on' : 'Starts';
      $('#unit').textContent = { weekly: 'week', monthly: 'month', annual: 'year', once: '' }[x.frequency] + (x.interval > 1 ? 's' : '');
      form.querySelectorAll('[data-for]').forEach(el => { el.hidden = el.dataset.for !== x.frequency; });
      const pv = $('#preview');
      if (!x.startDate) { pv.innerHTML = `<p>Pick ${once ? 'the due date' : 'a start date'} to see when it's due.</p>`; return; }
      if (once) { pv.innerHTML = `<h3>Due once, on ${fmt(x.startDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.</h3>`; return; }
      const from = x.startDate > today() ? x.startDate : today();
      const next = Recur.occurrences(x, from, Recur.addDays(from, 3700)).slice(0, 6);
      pv.innerHTML = `<h3>${esc(Recur.describe(x))}. Next due:</h3>`
        + (next.length ? `<ol>${next.map(d => `<li>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</li>`).join('')}</ol>` : '<p>No due dates after today with these settings.</p>');
    };
    form.addEventListener('input', sync);
    sync();
    if (isNew && !phoneView.matches) f.title.focus();

    form.onsubmit = async e => {
      e.preventDefault();
      const x = collect();
      const titleBad = !x.title;
      const dateMsg = !x.startDate ? (x.frequency === 'once' ? 'Pick the due date.' : 'Pick a start date.')
        : x.endDate && x.endDate < x.startDate ? 'The end date must be on or after the start date.' : '';
      f.title.setAttribute('aria-invalid', titleBad);
      $('#title-err').hidden = !titleBad;
      $('#date-err').hidden = !dateMsg;
      $('#date-err').textContent = dateMsg;
      if (titleBad) { f.title.focus(); return; }
      if (dateMsg) { f.startDate.focus(); return; }
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        await Api.saveTask(state.boardId, x);
        toast(isNew ? 'Task added' : 'Changes saved');
        await quiet(refresh());
        renderTaskList();
      } catch (err) {
        if (err instanceof Api.AuthError) return showGate();
        $('#save-err').hidden = false;
        $('#save-err').textContent = err.message;
        btn.disabled = false;
      }
    };
    $('#cancel').onclick = () => renderTaskList();
    const del = $('#delete');
    if (del) del.onclick = async () => {
      if (!confirm(`Delete "${task.title}"? Its open due dates are removed; ones already done stay in the history.`)) return;
      try {
        await guard(() => Api.deleteTask(state.boardId, task.id));
        toast('Task deleted');
        await quiet(refresh());
        renderTaskList();
      } catch { }
    };
  }

  // ---------------- people on the board
  function renderPeople() {
    const b = board();
    drawerHead('people', 'People');
    const owner = isOwner();
    const owners = state.members.filter(m => m.role === 'owner').length;
    const meMember = member(state.me.phone);
    const canLeave = !(meMember?.role === 'owner' && owners === 1);
    $('#drawer-body').innerHTML = `
      ${owner ? `
      <form class="form form-inline" id="rename-form" novalidate>
        <label class="field"><span>Board name</span><input name="name" value="${esc(b.name)}" required maxlength="80" autocomplete="off"></label>
        <div class="form-actions"><button class="btn" type="submit">Rename board</button></div>
      </form>` : `<p class="drawer-intro">You're ${role() === 'editor' ? 'an editor' : 'a viewer'} on <strong>${esc(b.name)}</strong>: ${role() === 'editor'
        ? 'you can add, edit and tick off tasks. An owner manages who is on the board.'
        : 'you can see the board and tick off tasks assigned to you. An owner manages who is on the board.'}</p>`}

      ${owner ? `
      <form class="form form-inline" id="invite-form" novalidate>
        <h3 class="section-title" style="padding:0">Invite someone</h3>
        <div class="row">
          <label class="field"><span>Name</span><input name="name" required maxlength="60" autocomplete="off" placeholder="e.g. Priya Nair"></label>
          <label class="field"><span>Mobile number</span>
            <span class="phone-input"><span aria-hidden="true">+91</span><input name="phone" inputmode="numeric" autocomplete="off" placeholder="98450 12345" required aria-label="Mobile number"></span>
          </label>
        </div>
        <label class="field"><span>They can</span>
          <select name="role">${Api.ROLES.map(r => `<option value="${r.id}"${r.id === 'editor' ? ' selected' : ''}>${esc(r.name)}: ${esc(r.help.toLowerCase())}</option>`).join('')}</select>
        </label>
        <p class="note">They'll see this board the next time they sign in with that number.</p>
        <p class="err" id="invite-err" hidden></p>
        <div class="form-actions"><button class="btn btn-primary" type="submit">Invite</button></div>
      </form>` : ''}

      <h3 class="section-title">${state.members.length} ${state.members.length === 1 ? 'person' : 'people'}</h3>
      <ul class="task-list members">${state.members.map(m => {
        const self = m.phone === state.me.phone;
        const roleCtl = owner
          ? `<select data-role="${m.phone}" aria-label="What ${esc(displayName(m.name, m.phone))} can do">${Api.ROLES.map(r => `<option value="${r.id}"${r.id === m.role ? ' selected' : ''}>${r.name}</option>`).join('')}</select>`
          : `<span class="role-chip">${ROLE[m.role]?.name || m.role}</span>`;
        return `<li class="member">${avatar(m.phone, '', m)}
          <span class="t">${esc(displayName(m.name, m.phone))}${self ? '<span class="you">You</span>' : ''}</span>
          <span class="r">${phoneText(m.phone)}</span>
          <span class="acts">${roleCtl}${owner && !self ? `<button class="btn btn-danger btn-sm" type="button" data-remove="${m.phone}">Remove</button>` : ''}</span>
        </li>`;
      }).join('')}</ul>

      <div class="danger-zone">
        ${canLeave ? '<button class="btn" type="button" id="leave">Leave board</button>' : ''}
        ${owner ? '<button class="btn btn-danger" type="button" id="delete-board">Delete board</button>' : ''}
      </div>`;

    const reload = async () => { await quiet(loadMembers()); if ($('#drawer').dataset.view === 'people') renderPeople(); };

    $('#rename-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const name = e.target.elements.name.value.trim();
      if (!name) return;
      try {
        await guard(() => Api.renameBoard(state.boardId, name));
        b.name = name;
        fillBoardPicker();
        toast('Board renamed');
      } catch { }
    });

    $('#invite-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target.elements;
      const name = f.name.value.trim(), phone = normPhone(f.phone.value);
      const msg = !name ? "Enter the person's name." : !phone ? 'Enter a 10-digit Indian mobile number.' : '';
      $('#invite-err').hidden = !msg;
      $('#invite-err').textContent = msg;
      f.phone.setAttribute('aria-invalid', !!name && !phone);
      if (msg) return;
      try {
        await Api.invite(state.boardId, phone, name, f.role.value);
        toast(`${name} is on the board`);
        reload();
      } catch (err) {
        if (err instanceof Api.AuthError) return showGate();
        $('#invite-err').hidden = false;
        $('#invite-err').textContent = err.message;
      }
    });

    $('#drawer-body').querySelectorAll('[data-role]').forEach(sel => sel.onchange = async () => {
      try {
        await guard(() => Api.setRole(state.boardId, sel.dataset.role, sel.value));
        toast('Updated');
        if (sel.dataset.role === state.me.phone) await reloadMe();
      } catch { }
      reload();
    });

    $('#drawer-body').querySelector('.members').onclick = async e => {
      const btn = e.target.closest('[data-remove]');
      if (!btn) return;
      const m = member(btn.dataset.remove);
      if (!confirm(`Remove ${displayName(m.name, m.phone)} from ${b.name}?`)) return;
      try { await guard(() => Api.removeMember(state.boardId, m.phone)); toast('Removed'); reload(); } catch { }
    };

    if ($('#leave')) $('#leave').onclick = async () => {
      if (!confirm(`Leave ${b.name}? You'll need an owner to invite you again.`)) return;
      try { await guard(() => Api.removeMember(state.boardId, state.me.phone)); toast(`You left ${b.name}`); $('#drawer').close(); await reloadMe(); } catch { }
    };
    if ($('#delete-board')) $('#delete-board').onclick = async () => {
      if (!confirm(`Delete ${b.name} with all its tasks and history, for everyone? This can't be undone.`)) return;
      try { await guard(() => Api.deleteBoard(state.boardId)); toast('Board deleted'); $('#drawer').close(); await reloadMe(); } catch { }
    };
  }

  // ---------------- profile
  // ---------------------------------------------------------------- installable app and notifications
  const Pwa = (() => {
    let installPrompt = null;
    addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      installPrompt = e;
      // Chrome can offer this after the drawer is already open: show the Install button then.
      if ($('#drawer').open && $('#drawer').dataset.view === 'profile') renderProfile();
    });
    addEventListener('appinstalled', () => { installPrompt = null; toast('Recur is installed'); });
    const reg = 'serviceWorker' in navigator ? navigator.serviceWorker.register('/sw.js').catch(() => null) : Promise.resolve(null);
    const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const android = /android/i.test(navigator.userAgent);
    const pushable = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    /** A random id this browser keeps, so the server can tell your devices apart. */
    const device = () => {
      let id = localStorage.getItem('recur.device');
      if (!id) localStorage.setItem('recur.device', id = crypto.randomUUID());
      return id;
    };
    const keyBytes = k => Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - k.length % 4) % 4)), c => c.charCodeAt(0));
    async function subscription() { const r = await reg; return r ? r.pushManager.getSubscription() : null; }
    async function isOn() { return Notification.permission === 'granted' && !!(await subscription()); }
    async function turnOn(key) {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error(perm === 'denied'
        ? "Notifications are blocked for Recur in this browser's settings."
        : 'Notifications were not allowed.');
      const r = await navigator.serviceWorker.ready;
      const old = await r.pushManager.getSubscription();
      if (old) await old.unsubscribe();
      const sub = (await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) })).toJSON();
      await Api.pushOn({ device: device(), endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth });
      await quiet(Api.pushTest(device()));
    }
    async function turnOff() {
      const sub = await subscription();
      await Api.pushOff(device());
      if (sub) await sub.unsubscribe();
    }
    async function install() {
      if (!installPrompt) return false;
      installPrompt.prompt();
      const { outcome } = await installPrompt.userChoice;
      installPrompt = null;
      return outcome === 'accepted';
    }
    return { standalone, ios, android, pushable, isOn, turnOn, turnOff, install, canInstall: () => !!installPrompt };
  })();

  /** The "On this device" block of the profile drawer: notifications switch and install. */
  function deviceHTML() {
    const me = state.me;
    let push = '';
    if (me.pushKey) {
      const why = !Pwa.pushable()
        ? (Pwa.ios && !Pwa.standalone()
          ? 'On iPhone and iPad, add Recur to your Home Screen first, then turn this on there.'
          : "This browser can't show notifications.")
        : Notification.permission === 'denied'
          ? "Blocked in this browser's settings. Allow notifications for this site, then try again."
          : "A morning reminder of what's due, and a note when a task is assigned to you.";
      const off = !Pwa.pushable() || Notification.permission === 'denied';
      push = `<label class="pref"><span><strong>Notifications</strong><small id="push-note">${why}</small></span>
        <input type="checkbox" role="switch" id="push-toggle"${off ? ' disabled' : ''}></label>`;
    }
    let install = '';
    if (!Pwa.standalone() && (Pwa.canInstall() || Pwa.ios || Pwa.android)) {
      install = Pwa.canInstall()
        ? `<div class="pref"><span><strong>Install Recur</strong><small>Open it from your home screen or dock, like an app.</small></span>
            <button class="btn" type="button" id="install">Install</button></div>`
        : Pwa.ios
          ? `<div class="pref"><span><strong>Add to Home Screen</strong><small>In Safari, tap Share, then Add to Home Screen.</small></span></div>`
          : `<div class="pref"><span><strong>Install Recur</strong><small>In Chrome's menu (⋮), tap Install app or Add to Home screen.</small></span></div>`;
    }
    return push || install ? `<section class="prefs" aria-labelledby="prefs-h"><h3 id="prefs-h">On this device</h3>${push}${install}</section>` : '';
  }

  function wireDevice() {
    const t = $('#push-toggle');
    if (t) {
      if (!t.disabled) Pwa.isOn().then(on => { t.checked = on; });
      t.onchange = async () => {
        const want = t.checked;
        t.disabled = true;
        try {
          if (want) { await Pwa.turnOn(state.me.pushKey); toast('Notifications are on'); }
          else { await Pwa.turnOff(); toast('Notifications are off'); }
        } catch (e) {
          t.checked = !want;
          toast(e.message || "Couldn't change notifications.");
        }
        t.disabled = Notification.permission === 'denied';
        if (t.disabled) $('#push-note').textContent = "Blocked in this browser's settings. Allow notifications for this site, then try again.";
      };
    }
    if ($('#install')) $('#install').onclick = async () => { if (await Pwa.install()) renderProfile(); };
  }

  function renderProfile() {
    drawerHead('profile', 'Your profile');
    const me = state.me;
    $('#drawer-body').innerHTML = `
      <div class="profile-head">
        ${avatar(me.phone, 'av-lg', me)}
        <div class="acts">
          <button class="btn" type="button" id="photo-pick">${me.photo ? 'Change picture' : 'Add a picture'}</button>
          ${me.photo ? '<button class="btn btn-quiet" type="button" id="photo-remove">Remove</button>' : ''}
        </div>
      </div>
      <form class="form" id="name-form" novalidate>
        <label class="field"><span>Name</span><input name="name" value="${esc(me.name)}" required maxlength="60" autocomplete="name"></label>
        <label class="field"><span>Mobile number</span><input value="${phoneText(me.phone)}" readonly></label>
        <p class="note">Board members see your name and picture. Your number is how you sign in and how others invite you.</p>
        <p class="err" id="name-err" hidden></p>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit">Save name</button>
          <span class="spacer"></span>
          <a class="link" href="/inda/logout">Sign out</a>
        </div>
      </form>
      ${deviceHTML()}`;
    wireDevice();
    $('#photo-pick').onclick = () => $('#photo-file').click();
    if ($('#photo-remove')) $('#photo-remove').onclick = async () => {
      try { await guard(() => Api.removePhoto()); me.photo = null; afterProfileChange('Picture removed'); } catch { }
    };
    $('#name-form').onsubmit = async e => {
      e.preventDefault();
      const name = e.target.elements.name.value.trim();
      $('#name-err').hidden = !!name;
      $('#name-err').textContent = 'Enter your name.';
      if (!name) return;
      try { await guard(() => Api.setName(name)); me.name = name; afterProfileChange('Name saved'); } catch { }
    };
  }

  /** Square-crops and shrinks the picked picture to a 256px JPEG before upload. */
  async function toJpeg(file) {
    const img = await createImageBitmap(file);
    const s = 256, c = document.createElement('canvas');
    c.width = c.height = s;
    const m = Math.min(img.width, img.height);
    c.getContext('2d').drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, s, s);
    return new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  }
  $('#photo-file').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let jpeg;
    try { jpeg = await toJpeg(file); } catch { return toast("Couldn't read that picture. Try a JPEG or PNG."); }
    try {
      const p = await guard(() => Api.setPhoto(jpeg));
      state.me.photo = p.photo;
      afterProfileChange('Picture saved');
    } catch { }
  };

  async function afterProfileChange(msg) {
    toast(msg);
    paintMe();
    await quiet(loadMembers());
    if ($('#drawer').open && $('#drawer').dataset.view === 'profile') renderProfile();
    render();
  }

  // close buttons + click on backdrop
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => {
    if (e.target === d || e.target.closest('[data-close]')) d.close();
  }));
  $('#day').addEventListener('close', () => document.querySelector(`.cell[data-date="${state.focus}"]:not([hidden])`)?.focus());

  // ---------------------------------------------------------------- signed out / setup / start
  function showGate() {
    $('#sign-in').href = Api.signInUrl();
    if (!$('#gate-art').childElementCount) {
      const cols = { 1: 'payment', 7: 'compliance', 12: 'payment', 20: 'compliance', 28: 'maintenance' };
      const yearly = { '2-14': 'renewal', '4-9': 'renewal', '7-22': 'renewal', '10-3': 'renewal', '11-29': 'compliance' };
      let h = '';
      for (let m = 0; m < 12; m++) for (let d = 1; d <= 31; d++) {
        const c = yearly[`${m}-${d}`] || cols[d];
        h += `<i${c ? ` style="background:var(--c-${c})"` : ''}></i>`;
      }
      $('#gate-art').innerHTML = h;
    }
    setView('gate');
  }

  function showSetup(cancellable) {
    $('#setup-title').textContent = cancellable ? 'Start another board' : 'Start your first board';
    $('#setup-text').textContent = cancellable
      ? 'A board holds one set of tasks, like an office, a shop or your home. Invite people to it under People.'
      : `You're signed in as ${phoneText(state.me.phone)}. Boards others invite you to appear here automatically; you can also start your own.`;
    $('#setup-cancel').hidden = !cancellable;
    $('#board-err').hidden = true;
    $('#board-form').reset();
    setView('setup');
    $('#board-form').elements.name.focus();
  }
  $('#setup-cancel').onclick = () => { fillBoardPicker(); setView('app'); };
  $('#board-form').onsubmit = async e => {
    e.preventDefault();
    const name = e.target.elements.name.value.trim();
    $('#board-err').hidden = !!name;
    $('#board-err').textContent = 'Give the board a name.';
    if (!name) return;
    try {
      const b = await Api.createBoard(name);
      state.me.boards = [...state.me.boards, b].sort((a, c) => a.name.localeCompare(c.name));
      await selectBoard(b.id);
      toast(`Created ${b.name}`);
    } catch (err) {
      if (err instanceof Api.AuthError) return showGate();
      $('#board-err').hidden = false;
      $('#board-err').textContent = err.message;
    }
  };

  function fillBoardPicker() {
    $('#board').innerHTML = state.me.boards.map(b => `<option value="${esc(b.id)}"${b.id === state.boardId ? ' selected' : ''}>${esc(b.name)}</option>`).join('')
      + '<option value="__new">New board…</option>';
    $('#role-chip').textContent = ROLE[role()]?.name || '';
  }
  $('#board').onchange = e => { if (e.target.value === '__new') showSetup(true); else selectBoard(e.target.value); };

  function paintMe() { $('#open-profile').innerHTML = avatar(state.me.phone, '', state.me); }

  async function selectBoard(id) {
    const first = !state.boardId;
    state.boardId = id;
    localStorage.setItem('recur.board', id);
    fillBoardPicker();
    $('#fab').hidden = !canEdit();
    setView('app');
    // Keep the previous board on screen, dimmed, until this one's data is in; then paint once.
    if (first) render();
    document.body.classList.add('loading');
    try { await quiet(Promise.all([loadMembers(), refresh({ paint: false })])); }
    finally { document.body.classList.remove('loading'); }
    if (id !== state.boardId) return;
    render();
  }

  /** Re-reads the profile and board list (after leaving, deleting or a role change). */
  async function reloadMe() {
    state.me = await guard(() => Api.me());
    paintMe();
    if (!state.me.boards.length) return showSetup(false);
    await selectBoard(state.me.boards.some(b => b.id === state.boardId) ? state.boardId : state.me.boards[0].id);
  }

  async function init() {
    $('#up-days').value = String(state.upDays);
    try {
      state.me = await Api.me();
    } catch (e) {
      if (e instanceof Api.AuthError) return showGate();
      setView('gate');
      $('#gate-title').textContent = "Recur can't load right now";
      $('#gate .gate-card p').textContent = e.message;
      $('#sign-in').textContent = 'Try again';
      $('#sign-in').href = location.href;
      return;
    }
    const p = Recur.parse(today());
    state.start = { y: p.y, m: p.m };
    state.month = { y: p.y, m: p.m };
    paintMe();
    renderLegend();
    if (!state.me.boards.length) return showSetup(false);
    const saved = localStorage.getItem('recur.board');
    selectBoard(state.me.boards.some(b => b.id === saved) ? saved : state.me.boards[0].id);
  }
  init();
})();
