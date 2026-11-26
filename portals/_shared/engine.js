/* SmartSchool offline engine — Dexie-style minimal IndexedDB outbox (zero deps)
   Contract: packages/shared/contract.js is the single source of truth.
   Every write goes local-first into IndexedDB, then drains to POST /api/sync/push
   with client_uuid dedup. Survives refresh. */

const API = (() => {
  const host = location.hostname;
  if (host.startsWith('api.')) return '/api';
  if (host === 'localhost' || host === '127.0.0.1') return '/api';
  const port = location.port ? ':' + location.port : '';
  return location.protocol + '//' + location.hostname.replace(/^(www|office|staff|portal)\./, 'api.') + port + '/api';
})();

/* ---- tiny IndexedDB wrapper ---- */
function openDb(name, store) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(store, { keyPath: 'client_uuid' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbPut(store, item) {
  const db = await openDb('smartschool', store);
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(item);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
async function idbAll(store) {
  const db = await openDb('smartschool', store);
  return new Promise((res, rej) => {
    const rq = db.transaction(store).objectStore(store).getAll();
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
async function idbDelete(store, key) {
  const db = await openDb('smartschool', store);
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

/* ---- queue state ---- */
let syncing = false;
const listeners = [];
export function onSyncState(fn) { listeners.push(fn); fn(state()); }
export function state() { return { ..._state }; }
let _state = { status: 'green', queued: 0, lastSync: null, conflict: null, items: [] };
function emit() { listeners.forEach((f) => f(_state)); }

let loginPromise;
function savedToken() { return localStorage.getItem('ss_token'); }
function clearLogin() {
  localStorage.removeItem('ss_token');
  localStorage.removeItem('ss_profile');
}
export async function login() {
  if (loginPromise) return loginPromise;
  loginPromise = (async () => {
    const statusResponse = await fetch(API + '/setup/status');
    const status = await statusResponse.json();
    if (!statusResponse.ok) throw new Error(status.error || 'Unable to check setup status');
    const setupRequired = status.setup_required;
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'auth-screen';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'auth-title');
      const backgroundState = [...document.body.children].map((element) => [element, element.inert]);
      backgroundState.forEach(([element]) => { element.inert = true; });
      const demoRoles = location.hostname.startsWith('office.')
        ? ['admin', 'accountant']
        : location.hostname.startsWith('staff.')
          ? ['teacher', 'admin']
          : location.hostname.startsWith('portal.')
            ? ['student', 'parent']
            : ['admin', 'accountant', 'teacher', 'parent', 'student'];
      const availableDemoRoles = demoRoles.filter((role) => (status.demo_login_roles || demoRoles).includes(role));
      const roleNames = { admin: 'Administrator', accountant: 'Accountant', teacher: 'Teacher', parent: 'Parent', student: 'Student' };
      const card = document.createElement('form');
      card.className = 'auth-form';
      const heading = setupRequired ? 'Set up your school' : 'Welcome back';
      const intro = setupRequired
        ? 'Create your administrator account with the one-time setup token from the server console.'
        : 'Sign in to continue to your secure school workspace.';
      const passwordMinimum = setupRequired ? 'minlength="12"' : '';
      const setupField = setupRequired
        ? '<label class="auth-field">One-time setup token<input name="setup_token" autocomplete="off" required></label><label class="auth-field">Your name<input name="name" autocomplete="name" minlength="2" maxlength="100" required></label>'
        : '';
      const demoButtons = status.demo_login_enabled && !setupRequired && availableDemoRoles.length
        ? `<div class="auth-demo-list" role="group" aria-label="Local demo accounts">${availableDemoRoles.map((role) => `<button class="auth-demo-button" type="button" data-demo-role="${role}">Continue as ${roleNames[role]}</button>`).join('')}</div>`
        : '';
      card.innerHTML = `<a class="auth-mobile-brand" href="/"><img src="/_shared/smartschool-mark.svg" alt=""><span>SmartSchool</span></a><span class="auth-eyebrow">${setupRequired ? 'FIRST-TIME SETUP' : 'SECURE SCHOOL ACCESS'}</span><h1 id="auth-title">${heading}</h1><p class="auth-intro">${intro}</p>${setupField}<label class="auth-field">Username<input name="username" autocomplete="username" minlength="3" maxlength="32" required></label><label class="auth-field">Password<input name="password" type="password" autocomplete="current-password" ${passwordMinimum} maxlength="128" required></label><p class="auth-error" role="alert" hidden></p><button class="auth-submit" type="submit">${setupRequired ? 'Create administrator account' : 'Sign in securely'}</button>${demoButtons ? `<div class="auth-divider"><span>or use a local demo account</span></div>${demoButtons}` : ''}<p class="auth-session-note">You’ll stay signed in for up to 30 days on this device.</p>`;
      overlay.innerHTML = `<section class="auth-layout"><aside class="auth-story"><a class="auth-brand" href="/"><img src="/_shared/smartschool-mark.svg" alt=""><span>SmartSchool</span></a><div class="auth-story-copy"><span>LEARN WITH PURPOSE</span><h2>Every day is a chance to grow.</h2><p>One secure place for students, families, teachers, and school teams.</p></div><svg class="auth-illustration" viewBox="0 0 360 240" aria-hidden="true"><circle cx="284" cy="50" r="28" fill="#b7ee76"/><path d="M8 205c49-43 90-36 128-7 50-38 106-54 216-9v51H8z" fill="#315c46"/><path d="m85 132 95-65 95 65v87H85z" fill="#f7f5ed"/><path d="m69 134 111-78 111 78-15 17-96-67-96 67z" fill="#b7ee76"/><path d="M151 164h58v55h-58zM111 151h25v25h-25zM227 151h25v25h-25z" fill="#12342b"/><path d="M161 175h38" stroke="#fffefa" stroke-linecap="round" stroke-width="4"/><path d="M180 63V31M165 42l15-11 15 11" fill="none" stroke="#fffefa" stroke-linecap="round" stroke-linejoin="round" stroke-width="5"/></svg><p class="auth-story-foot">Respect · Responsibility · Curiosity</p></aside></section>`;
      overlay.querySelector('.auth-layout').appendChild(card);
      document.body.appendChild(overlay);
      overlay.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return;
        const focusable = [...overlay.querySelectorAll('a[href], input:not([disabled]), button:not([disabled])')]
          .filter((element) => element.getClientRects().length > 0);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      });
      const finishLogin = (body) => {
        localStorage.setItem('ss_token', body.token);
        localStorage.setItem('ss_profile', JSON.stringify(body.user));
        backgroundState.forEach(([element, inert]) => { element.inert = inert; });
        overlay.remove();
        window.dispatchEvent(new CustomEvent('smartschool-login', { detail: body.user }));
        resolve(body.user);
      };
      card.addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = card.querySelector('button');
        const message = card.querySelector('.auth-error');
        button.disabled = true;
        const payload = {
          username: card.querySelector('[name="username"]').value.trim(),
          password: card.querySelector('[name="password"]').value
        };
        const endpoint = setupRequired ? '/setup/initial-admin' : '/auth';
        if (setupRequired) {
          payload.setup_token = card.querySelector('[name="setup_token"]').value.trim();
          payload.name = card.querySelector('[name="name"]').value.trim();
        }
        try {
          const response = await fetch(API + endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || 'Sign in failed');
          finishLogin(body);
        } catch (error) {
          message.textContent = error.message;
          message.hidden = false;
          button.disabled = false;
        }
      });
      overlay.querySelectorAll('[data-demo-role]').forEach((button) => {
        button.addEventListener('click', async () => {
          const demoButtons = [...overlay.querySelectorAll('[data-demo-role]')];
          const message = card.querySelector('.auth-error');
          demoButtons.forEach((item) => { item.disabled = true; });
          try {
            const response = await fetch(API + '/demo/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ role: button.dataset.demoRole })
            });
            const body = await response.json();
            if (!response.ok) throw new Error(body.error || 'Demo sign-in failed');
            finishLogin(body);
          } catch (error) {
            message.textContent = error.message;
            message.hidden = false;
            demoButtons.forEach((item) => { item.disabled = false; });
          }
        });
      });
      card.querySelector('[name="setup_token"], [name="username"]').focus();
    });
  })().finally(() => { loginPromise = null; });
  return loginPromise;
}
async function authenticatedFetch(path, options = {}, retried = false, expectedUserId) {
  if (!savedToken()) await login();
  const headers = { ...(options.headers || {}), Authorization: `Bearer ${savedToken()}` };
  const response = await fetch(API + path, { ...options, headers });
  if (response.status === 401 && !retried) {
    clearLogin();
    await login();
    const loggedInUser = currentUser();
    if (expectedUserId && (!loggedInUser || loggedInUser.id !== expectedUserId)) return response;
    return authenticatedFetch(path, options, true, expectedUserId);
  }
  return response;
}
export function currentUser() {
  try { return JSON.parse(localStorage.getItem('ss_profile') || 'null'); } catch { return null; }
}
export async function logout() {
  const token = savedToken();
  if (token) {
    try {
      const response = await fetch(API + '/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok && response.status !== 401) throw new Error(`Server sign-out failed (${response.status})`);
    } finally {
      clearLogin();
      window.dispatchEvent(new CustomEvent('smartschool-logout'));
    }
    return;
  }
  clearLogin();
  window.dispatchEvent(new CustomEvent('smartschool-logout'));
}

export async function enqueue(type, payload) {
  const user = currentUser() || await login();
  payload.client_uuid = payload.client_uuid || (crypto.randomUUID ? crypto.randomUUID() : 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2));
  await idbPut('outbox', { client_uuid: payload.client_uuid, type, payload, owner_id: user.id, enqueued_at: new Date().toISOString() });
  _state.queued = (await idbAll('outbox')).length;
  _state.status = _state.queued > 0 ? 'amber' : 'green';
  _state.items = await idbAll('outbox');
  emit();
  void drain();
}

export async function drain() {
  if (syncing) return;
  syncing = true;
  try {
    const items = await idbAll('outbox');
    _state.queued = items.length;
    if (!items.length) {
      _state.status = navigator.onLine ? 'green' : 'amber';
      emit(); return;
    }
    if (!navigator.onLine) { _state.status = 'amber'; _state.items = items; emit(); syncing = false; return; }
    const user = currentUser() || await login();
    const ownedItems = items.filter((item) => item.owner_id === user.id);
    const unassignedItems = items.filter((item) => !item.owner_id);
    if (!ownedItems.length) {
      _state.status = unassignedItems.length ? 'red' : 'amber';
      _state.conflict = unassignedItems.length ? 'Some queued records have no account owner and were not synced.' : null;
      _state.items = items;
      emit();
      return;
    }
    _state.status = 'amber'; emit();
    const res = await authenticatedFetch('/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: localStorage.getItem('ss_device') || (localStorage.setItem('ss_device', 'dev_' + Math.random().toString(36).slice(2, 10)), localStorage.getItem('ss_device')), pushed_at: new Date().toISOString(), entries: ownedItems.map((i) => ({ type: i.type, payload: i.payload })) })
    }, false, user.id);
    const body = await res.json();
    if (res.status === 401 || res.status === 403) {
      _state.status = 'red';
      _state.conflict = 'Permission/auth error while syncing — check role credentials.';
      emit(); syncing = false; return;
    }
    for (const r of (body.results || [])) {
      if (r.ok) await idbDelete('outbox', r.client_uuid);
      else { _state.status = 'red'; _state.conflict = (r.errors || []).join('; '); }
    }
    const remaining = await idbAll('outbox');
    _state.queued = remaining.length;
    _state.items = remaining;
    if (_state.status !== 'red') {
      _state.status = remaining.length ? 'amber' : 'green';
      _state.conflict = remaining.some((item) => !item.owner_id)
        ? 'Some queued records have no account owner and were not synced.'
        : null;
      _state.lastSync = new Date().toLocaleTimeString();
    }
    emit();
  } catch (e) {
    _state.status = 'amber';
    _state.items = await idbAll('outbox');
    _state.queued = _state.items.length;
    emit();
  } finally { syncing = false; }
}

window.addEventListener('online', () => { void drain(); });
setInterval(() => void drain(), 20000);
void drain();

/* ---- API helpers (network-first reads) ---- */
export async function apiGet(path, fallback = []) {
  try {
    const res = await authenticatedFetch(path);
    if (!res.ok) {
      const error = new Error('HTTP ' + res.status);
      error.status = res.status;
      throw error;
    }
    const data = await res.json();
    try { await idbPut('cache', { client_uuid: 'cache:' + path, payload: data, at: Date.now() }); } catch { }
    return data;
  } catch (error) {
    if (error.status) throw error;
    const cached = await idbAll('cache');
    const hit = cached.find((c) => c.client_uuid === 'cache:' + path);
    return hit ? hit.payload : fallback;
  }
}

export async function apiPost(path, body) {
  const res = await authenticatedFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
