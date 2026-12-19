// Client for the Recur API (Recur.Web/RecurApi.cs). The session is inda's cookie, sent same-origin.
const Api = (() => {
  const CATEGORIES = [
    { id: 'compliance', name: 'Compliance' },
    { id: 'renewal', name: 'Renewal & AMC' },
    { id: 'payment', name: 'Payment' },
    { id: 'maintenance', name: 'Maintenance' },
    { id: 'personal', name: 'Personal' },
  ];
  const ROLES = [
    { id: 'owner', name: 'Owner', help: 'Manages people and the board, and edits tasks' },
    { id: 'editor', name: 'Editor', help: 'Adds, edits and ticks off tasks' },
    { id: 'viewer', name: 'Viewer', help: 'Sees the board; ticks off tasks assigned to them' },
  ];

  class AuthError extends Error { constructor() { super('Your session ended. Sign in again.'); } }

  async function call(method, url, body, contentType) {
    let r;
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = contentType || 'application/json';
    try {
      r = await fetch(url, {
        method, credentials: 'same-origin', headers,
        body: body === undefined ? undefined : contentType ? body : JSON.stringify(body),
      });
    } catch {
      throw new Error("Can't reach Recur. Check your connection and try again.");
    }
    if (r.status === 401) throw new AuthError();
    if (!r.ok) {
      let msg = r.status === 404 ? 'That no longer exists. Refresh to see the latest.' : `The server couldn't do that (${r.status}).`;
      try { const p = await r.json(); if (p.title && (r.status === 400 || r.status === 403)) msg = p.title; } catch { }
      throw new Error(msg);
    }
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  }
  const b = id => `/api/boards/${encodeURIComponent(id)}`;

  return {
    CATEGORIES, ROLES, AuthError,
    signInUrl: () => `/inda/login?reply_url=${encodeURIComponent(location.pathname + location.search)}`,

    me: () => call('GET', '/api/me'),
    setName: name => call('PUT', '/api/me', { name }),
    setPhoto: blob => call('PUT', '/api/me/photo', blob, 'image/jpeg'),
    removePhoto: () => call('DELETE', '/api/me/photo'),
    pushOn: sub => call('PUT', '/api/me/push', sub),
    pushOff: device => call('DELETE', `/api/me/push/${encodeURIComponent(device)}`),
    pushTest: device => call('POST', `/api/me/push/${encodeURIComponent(device)}/test`),

    createBoard: name => call('POST', '/api/boards', { name }),
    renameBoard: (id, name) => call('PUT', b(id), { name }),
    deleteBoard: id => call('DELETE', b(id)),

    getMembers: id => call('GET', `${b(id)}/members`),
    invite: (id, phone, name, role) => call('POST', `${b(id)}/members`, { phone, name, role }),
    setRole: (id, phone, role) => call('PUT', `${b(id)}/members/${phone}`, { role }),
    removeMember: (id, phone) => call('DELETE', `${b(id)}/members/${phone}`),

    getTasks: id => call('GET', `${b(id)}/tasks`),
    saveTask: (id, task) => task.id
      ? call('PUT', `${b(id)}/tasks/${encodeURIComponent(task.id)}`, task)
      : call('POST', `${b(id)}/tasks`, task),
    deleteTask: (id, taskId) => call('DELETE', `${b(id)}/tasks/${encodeURIComponent(taskId)}`),

    getOccurrences: (id, from, to) => call('GET', `${b(id)}/occurrences?from=${from}&to=${to}`),
    setDone: (id, date, taskId, done) => call('PUT', `${b(id)}/occurrences/${date}/${encodeURIComponent(taskId)}`, { done }),
  };
})();
