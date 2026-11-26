/* SmartSchool SPA frontend */
const $ = (sel) => document.querySelector(sel);

const api = {
  async req(path, opts = {}) {
    const res = await fetch('/api/' + path, {
      headers: { 'Content-Type': 'application/json' },
      ...opts
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || 'Request failed'), { status: res.status, body });
    return body;
  },
  students: {
    list: () => api.req('students'),
    get: (id) => api.req('students/' + id),
    create: (d) => api.req('students', { method: 'POST', body: JSON.stringify(d) }),
    update: (id, d) => api.req('students/' + id, { method: 'PUT', body: JSON.stringify(d) }),
    remove: (id) => api.req('students/' + id, { method: 'DELETE' })
  },
  courses: {
    list: () => api.req('courses'),
    create: (d) => api.req('courses', { method: 'POST', body: JSON.stringify(d) })
  }
};

/* ---------- router ---------- */
const routes = ['home', 'students', 'courses', 'about'];

function navigate() {
  const hash = location.hash.replace('#/', '') || 'home';
  const view = routes.includes(hash) ? hash : 'home';
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $('#view-' + view).classList.add('active');
  document.querySelectorAll('nav a').forEach((a) =>
    a.classList.toggle('active', a.getAttribute('href') === '#/' + view));
  if (view === 'students') renderStudents();
  if (view === 'courses') renderCourses();
  if (view === 'home') renderStats();
}
window.addEventListener('hashchange', navigate);

/* ---------- home ---------- */
async function renderStats() {
  try {
    const [students, courses] = await Promise.all([api.students.list(), api.courses.list()]);
    $('#stat-students').textContent = students.length;
    $('#stat-courses').textContent = courses.length;
  } catch { /* server unreachable */ }
}

/* ---------- students ---------- */
async function renderStudents() {
  const tbody = $('#students-table tbody');
  try {
    const students = await api.students.list();
    tbody.innerHTML = '';
    $('#students-empty').classList.toggle('hidden', students.length > 0);
    for (const s of students) {
      const tr = document.createElement('tr');
      tr.dataset.id = s.id;
      tr.innerHTML = `
        <td class="c-name">${esc(s.name)}</td>
        <td class="c-email">${esc(s.email)}</td>
        <td class="c-grade">${esc(s.grade)}</td>
        <td><span class="pill ${s.enrolled ? 'on' : 'off'}">${s.enrolled ? 'Enrolled' : 'Not enrolled'}</span></td>
        <td>
          <button class="btn ghost" data-edit="${s.id}">Edit</button>
          <button class="btn danger" data-del="${s.id}">Delete</button>
        </td>`;
      tbody.appendChild(tr);
    }
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="5" class="error">Failed to load students: ${esc(e.message)}</td></tr>`;
  }
}

function esc(s) { const d = document.createElement('div'); d.textContent = String(s ?? ''); return d.innerHTML; }

function openForm(student) {
  $('#student-form').classList.remove('hidden');
  $('#form-error').classList.add('hidden');
  $('#f-id').value = student ? student.id : '';
  $('#f-name').value = student ? student.name : '';
  $('#f-email').value = student ? student.email : '';
  $('#f-grade').value = student ? student.grade : '';
  $('#f-enrolled').checked = student ? student.enrolled : true;
  $('#f-name').focus();
}

function closeForm() {
  $('#student-form').classList.add('hidden');
  $('#student-form').reset();
}

$('#btn-new-student').addEventListener('click', () => openForm(null));
$('#btn-cancel').addEventListener('click', closeForm);

$('#student-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#form-error');
  errEl.classList.add('hidden');
  const data = {
    name: $('#f-name').value.trim(),
    email: $('#f-email').value.trim(),
    grade: $('#f-grade').value,
    enrolled: $('#f-enrolled').checked
  };
  const id = $('#f-id').value;
  try {
    if (id) await api.students.update(id, data);
    else await api.students.create(data);
    closeForm();
    renderStudents();
  } catch (err) {
    const msgs = err.body && err.body.errors ? err.body.errors.join('; ') : err.message;
    errEl.textContent = msgs;
    errEl.classList.remove('hidden');
  }
});

$('#students-table').addEventListener('click', async (e) => {
  const editBtn = e.target.closest('[data-edit]');
  const delBtn = e.target.closest('[data-del]');
  if (editBtn) {
    try { openForm(await api.students.get(editBtn.dataset.edit)); } catch (err) { alert(err.message); }
  }
  if (delBtn) {
    if (!confirm('Delete this student?')) return;
    try { await api.students.remove(delBtn.dataset.del); renderStudents(); }
    catch (err) { alert(err.message); }
  }
});

/* ---------- courses ---------- */
async function renderCourses() {
  try {
    const courses = await api.courses.list();
    const grid = $('#courses-grid');
    grid.innerHTML = '';
    $('#courses-empty').classList.toggle('hidden', courses.length > 0);
    for (const c of courses) {
      const div = document.createElement('div');
      div.className = 'course';
      div.innerHTML = `<h3>${esc(c.title)}</h3><p>Teacher: ${esc(c.teacher)}</p><p>${c.seats} seats</p>`;
      grid.appendChild(div);
    }
  } catch (e) {
    $('#courses-empty').textContent = 'Failed to load courses: ' + e.message;
    $('#courses-empty').classList.remove('hidden');
  }
}

navigate();
