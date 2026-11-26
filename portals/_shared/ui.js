/* Shared UI: sync pill, drawer, cmd-k */
import { state, onSyncState, drain, currentUser, logout, login } from './engine.js';

export function mountSyncPill() {
  const controls = document.getElementById('workspace-controls') || document.body;
  const account = document.createElement('button');
  account.id = 'accountControl';
  account.type = 'button';
  account.style.cssText = 'position:fixed;top:12px;left:14px;z-index:50;padding:7px 12px;border:1px solid var(--border);border-radius:99px;background:var(--surface);color:var(--ink);font:inherit;font-size:.8rem;cursor:pointer';
  const renderAccount = (user) => {
    account.textContent = user ? `${user.name} · ${user.role} · Sign out` : 'Sign in';
  };
  renderAccount(currentUser());
  account.addEventListener('click', async () => {
    if (!currentUser()) { await login(); return; }
    try {
      await logout();
      window.location.reload();
    } catch (error) {
      account.textContent = 'Signed out locally; server sign-out failed';
      account.title = error.message;
      window.setTimeout(() => window.location.reload(), 1800);
    }
  });
  window.addEventListener('smartschool-login', (event) => renderAccount(event.detail));
  controls.appendChild(account);

  const pill = document.createElement('div');
  pill.id = 'syncPill';
  pill.innerHTML = '<span class="dot"></span><span class="label">…</span><span class="count"></span>';
  const drawer = document.createElement('div');
  drawer.id = 'syncDrawer';
  drawer.className = 'card hidden';
  controls.appendChild(pill);
  document.body.appendChild(drawer);
  pill.addEventListener('click', () => {
    drawer.classList.toggle('hidden');
    if (!drawer.classList.contains('hidden')) renderDrawer();
  });
  onSyncState((s) => {
    pill.className = s.status;
    const label = s.status === 'green' ? (s.lastSync ? 'Synced • ' + s.lastSync : 'Synced • just now')
      : s.status === 'amber' ? `Offline • ${s.queued} queued`
        : 'Sync Attention';
    pill.querySelector('.label').textContent = label;
    pill.querySelector('.count').textContent = s.queued ? `(${s.queued})` : '';
    if (drawer && !drawer.classList.contains('hidden')) renderDrawer();
  });
  function renderDrawer() {
    const s = state();
    drawer.innerHTML = `<strong>Sync queue (${s.queued})</strong>` +
      (s.conflict ? `<p class="badge bad" style="margin-top:8px">${s.conflict}</p>` : '') +
      (s.items.length ? s.items.slice(0, 20).map((i) =>
        `<p style="margin-top:8px;font-size:.85rem"><span class="badge warn">${i.type}</span> <span class="tnum">${i.payload.client_uuid.slice(0, 14)}…</span></p>`
      ).join('') : '<p style="margin-top:8px;color:var(--muted)">Queue is empty — all work is on the server.</p>');
  }
  window.addEventListener('keydown', (e) => { if (e.key === 'F5') { e.preventDefault(); void drain(); } });
}

/* Ctrl+K fuzzy search over local students */
export function mountCommandBar(studentsLoader) {
  const overlay = document.createElement('div');
  overlay.id = 'cmdk';
  overlay.className = 'hidden';
  overlay.innerHTML = '<div><input id="cmdk-input" placeholder="Search students… (name, roll, phone)"><ul id="cmdk-list"></ul></div>';
  document.body.appendChild(overlay);
  const input = overlay.querySelector('input'), list = overlay.querySelector('ul');
  const close = () => overlay.classList.add('hidden');
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault(); overlay.classList.remove('hidden'); input.value = ''; input.focus(); render('');
    }
    if (e.key === 'Escape') close();
  });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  input.addEventListener('input', () => render(input.value));
  async function render(q) {
    const students = await studentsLoader();
    const needle = q.toLowerCase();
    list.innerHTML = '';
    students.filter((s) => s.name.toLowerCase().includes(needle) || String(s.roll).includes(needle) || (s.email || '').includes(needle))
      .slice(0, 8)
      .forEach((s) => {
        const li = document.createElement('li');
        li.innerHTML = `<strong>${s.name}</strong> <span style="color:var(--muted)">roll ${s.roll} • grade ${s.grade}</span>`;
        li.addEventListener('click', () => { close(); window.dispatchEvent(new CustomEvent('select-student', { detail: s })); });
        list.appendChild(li);
      });
    if (!list.children.length) list.innerHTML = '<li style="color:var(--muted)">No match</li>';
  }
}
