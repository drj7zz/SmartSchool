/**
 * SmartSchool — Senior Architect Edition
 *
 * Host-based routing mirrors the production topology:
 *   www.*    → public website      (static SSR-ish)
 *   office.* → Accounts/Admin PWA  (fee counter, sync outbox)
 *   staff.*  → Teacher PWA         (roll call, marks)
 *   portal.* → Student/Parent PWA  (fee/result cards)
 *   api.*    → Core REST + Sync API
 *
 * Internal services bind per the port map:
 *   API default 4000 (cloud, loopback/docker behind reverse proxy)
 *   5432/6379/4370/9100/9120 are handled by deploy/ configs, never exposed here.
 *
 * For local dev, all five hosts fall back to localhost:<port>.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const contract = require('./packages/shared/contract');

const PORT = Number(process.env.PORT || 4000);
const ROOT = __dirname;
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data', 'db.json');
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ALLOWED_ORIGINS = new Set((process.env.CORS_ORIGINS || 'http://localhost:4000,http://127.0.0.1:4000,http://office.localhost:4000,http://staff.localhost:4000,http://portal.localhost:4000')
  .split(',').map((origin) => origin.trim()).filter(Boolean));

/* ================= persistence ================= */
let db;
let bootstrapToken = null;
const loginAttempts = new Map();
const admissionAttempts = new Map();
function seed() {
  return {
    students: [
      { id: 's_amina', name: 'Amina Yusuf', grade: '10', roll: '1', email: 'amina@school.edu', user_code: '1001', enrolled: true },
      { id: 's_carlos', name: 'Carlos Mendez', grade: '11', roll: '2', email: 'carlos@school.edu', user_code: '1002', enrolled: true },
      { id: 's_liwei', name: 'Li Wei', grade: '12', roll: '3', email: 'liwei@school.edu', user_code: '1003', enrolled: true }
    ],
    fee_ledger: [
      { client_uuid: 'seed_fee_1', student_id: 's_amina', fee_head: 'Tuition (Baishakh)', amount_npr: 8500, discount_npr: 0, method: 'esewa', collected_by: 'system_seed', collected_at: new Date(Date.now() - 86400000 * 30).toISOString(), receipt_no: 'RCPT-000101' }
    ],
    punches: [
      { device_punch_id: 'pk_seed_1', user_code: '1001', punched_at: new Date().toISOString().slice(0, 10) + 'T08:54:00.000Z', gate: 'Gate 1' }
    ],
    attendance: [],
    marks: [],
    admissions: [],
    lessons: [],
    routines: [],
    assignments: [],
    submissions: [],
    quizzes: [],
    quiz_attempts: [],
    scholarships: [],
    payroll: [],
    leave_requests: [],
    transport_routes: [],
    transport_locations: [],
    alerts: [],
    notices: [
      { id: 'n_1', title: 'Annual Sports Meet', date: '2026-12-05', kind: 'notice' },
      { id: 'n_2', title: 'Dashain Holiday', date: '2026-12-20', kind: 'holiday' }
    ],
    users: [],
    processed_uuids: []
  };
}
function loadDb() {
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { db = null; }
  // v2 schema check: must have every collection; otherwise reseed
  const need = ['students', 'fee_ledger', 'punches', 'attendance', 'marks', 'notices', 'users', 'processed_uuids'];
  if (!db || need.some((k) => !db[k])) {
    db = seed();
    saveDb();
  } else {
    let migrated = false;
    for (const collection of ['admissions', 'lessons', 'routines', 'assignments', 'submissions', 'quizzes', 'quiz_attempts', 'scholarships', 'payroll', 'leave_requests', 'transport_routes', 'transport_locations', 'alerts']) {
      if (!Array.isArray(db[collection])) {
        db[collection] = [];
        migrated = true;
      }
    }
    const previousCount = db.users.length;
    db.users = db.users.filter((user) => !/^u_[a-z]+$/i.test(user.id));
    if (db.users.length !== previousCount) migrated = true;
    for (const user of db.users) {
      if (user.pin !== undefined) {
        user.password_hash = hashPassword(String(user.pin));
        delete user.pin;
        migrated = true;
      }
      if (!user.username) {
        user.username = user.id;
        migrated = true;
      }
    }
    if (migrated) saveDb();
  }
  if (process.env.SMARTSCHOOL_DEMO_LOGINS === 'true' && process.env.NODE_ENV === 'production') {
    throw new Error('Demo accounts cannot be provisioned in production');
  }
  if (process.env.SMARTSCHOOL_DEMO_LOGINS === 'true') {
    const student = db.students[0];
    if (!student) throw new Error('Cannot provision demo student without a student record');
    const seedUsers = [
      { name: 'Demo Administrator', username: 'admin.demo', role: 'admin' },
      { name: 'Demo Accountant', username: 'accountant.demo', role: 'accountant' },
      { name: 'Demo Teacher', username: 'teacher.demo', role: 'teacher' },
      { name: 'Demo Parent', username: 'parent.demo', role: 'parent', student_ids: [student.id] },
      { name: student.name, username: 'student.demo', role: 'student', student_ids: [student.id] }
    ];
    let markedDemoAccount = false;
    for (const details of seedUsers) {
      const existing = db.users.find((user) => user.username === details.username && user.role === details.role && user.name === details.name);
      if (existing && existing.demo_account !== true) {
        existing.demo_account = true;
        markedDemoAccount = true;
      }
    }
    const demoUsers = seedUsers
      .filter((details) => !db.users.some((user) => user.username === details.username))
      .map((details) => ({ ...details, password: crypto.randomBytes(24).toString('base64url') }));
    if (demoUsers.length) {
      db.users.push(...demoUsers.map((details) => createUserRecord({ id: uid('usr'), ...details, demo_account: true })));
      markedDemoAccount = true;
    }
    if (markedDemoAccount) {
      saveDb();
    }
    if (demoUsers.length && require.main === module) {
      console.log('[demo] Random local-only sign-ins (passwords are generated for this database):');
      demoUsers.forEach((user) => console.log(`[demo] role=${user.role} username=${user.username} password=${user.password}`));
    }
  }
  const configuredBootstrapToken = process.env.SMARTSCHOOL_BOOTSTRAP_TOKEN;
  bootstrapToken = db.users.length === 0
    ? (configuredBootstrapToken || crypto.randomBytes(32).toString('hex'))
    : null;
  if (bootstrapToken && require.main === module) {
    console.log(configuredBootstrapToken
      ? '[setup] No accounts exist. Use the configured SMARTSCHOOL_BOOTSTRAP_TOKEN once.'
      : `[setup] No accounts exist. One-time bootstrap token: ${bootstrapToken}`);
  }
}
function saveDb() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

/* ================= helpers ================= */
const sessions = new Map();
const ROLES = ['admin', 'accountant', 'teacher', 'parent', 'student'];
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, encoded) {
  if (typeof encoded !== 'string') return false;
  const [salt, expected] = encoded.split(':');
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expectedBuffer = Buffer.from(expected, 'hex');
  return actual.length === expectedBuffer.length && crypto.timingSafeEqual(actual, expectedBuffer);
}
function createUserRecord({ id, name, username, role, password, student_ids, demo_account }) {
  return {
    id, name, username, role, password_hash: hashPassword(password),
    ...(student_ids ? { student_ids } : {}),
    ...(demo_account ? { demo_account: true } : {})
  };
}
function publicQuiz(quiz) {
  return {
    id: quiz.id,
    title: quiz.title,
    course: quiz.course,
    created_at: quiz.created_at,
    questions: quiz.questions.map(({ id, prompt, options }) => ({ id, prompt, options }))
  };
}
const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(32).toString('hex'));
function publicUser(user) {
  return { id: user.id, name: user.name, username: user.username, role: user.role, ...(user.student_ids ? { student_ids: user.student_ids } : {}) };
}
function recordKey(type, record) {
  if (type === 'attendance') return [record.class_id, record.date, record.student_id].join('|');
  if (type === 'marks') return [record.class_id, record.exam_term.toLowerCase(), record.student_id, record.subject.toLowerCase()].join('|');
  return null;
}
function sameRecordValue(type, left, right) {
  if (type === 'attendance') return left.status === right.status;
  if (type === 'marks') return left.marks === right.marks && left.full_marks === right.full_marks;
  return false;
}
function findRecord(type, candidate) {
  const collection = type === 'attendance' ? db.attendance : db.marks;
  const key = recordKey(type, candidate);
  return collection.find((record) => recordKey(type, record) === key);
}

function sendJson(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(json);
}
function isLocalDemoRequest(req) {
  if (process.env.SMARTSCHOOL_DEMO_LOGINS !== 'true' || process.env.NODE_ENV === 'production') return false;
  const hostHeader = String(req.headers.host || '').toLowerCase();
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(1, hostHeader.indexOf(']'))
    : hostHeader.split(':')[0];
  const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost') || hostname === '::1';
  const address = req.socket.remoteAddress || '';
  const isLoopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  return isLocalHost && isLoopback;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 5e6) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { reject(new Error('Invalid JSON body')); } });
    req.on('error', reject);
  });
}
function uid(prefix) { return prefix + '_' + crypto.randomBytes(6).toString('hex'); }

/* ================= RBAC ================= */
const PERMISSIONS = {
  admin: ['*'],
  accountant: ['fees.write', 'scholarships.read', 'scholarships.write', 'payroll.read', 'payroll.write', 'biometric.read', 'transport.read', 'transport.write', 'sync.push', 'students.read', 'notices.read'],
  teacher: ['attendance.write', 'marks.write', 'lessons.read', 'lessons.write', 'routines.read', 'assignments.read', 'assignments.write', 'submissions.read', 'quizzes.read', 'quizzes.write', 'payroll.read', 'leave.read', 'leave.write', 'sync.push', 'students.read'],
  parent: ['fees.read', 'attendance.read', 'marks.read', 'notices.read', 'lessons.read', 'routines.read', 'assignments.read', 'submissions.write', 'quizzes.read', 'transport.read', 'alerts.read'],
  student: ['fees.read', 'attendance.read', 'marks.read', 'notices.read', 'lessons.read', 'routines.read', 'assignments.read', 'submissions.write', 'quizzes.read', 'transport.read', 'alerts.read']
};

function authenticate(req) {
  const authorization = req.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!token || !sessions.has(token)) return null;
  const session = sessions.get(token);
  const user = session.expiresAt > Date.now() ? db.users.find((u) => u.id === session.userId) : null;
  if (user) return { user, token };
  sessions.delete(token);
  return null;
}

function newSession(user) {
  const token = 'tok_' + crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(token, { userId: user.id, expiresAt });
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function can(user, perm) {
  const perms = PERMISSIONS[user.role] || [];
  return perms.includes('*') || perms.includes(perm);
}

function rbac(perm, ctx, res) {
  if (!ctx) { sendJson(res, 401, { error: 'Authentication required (Bearer token)' }); return false; }
  if (!can(ctx.user, perm)) { sendJson(res, 403, { error: `Role '${ctx.user.role}' lacks permission '${perm}'` }); return false; }
  return true;
}

/* ================= domain logic ================= */
function studentBalance(studentId) {
  const paid = db.fee_ledger.filter((f) => f.student_id === studentId)
    .reduce((sum, f) => sum + (f.amount_npr - (f.discount_npr || 0)), 0);
  const scholarship = db.scholarships.filter((award) => award.student_id === studentId)
    .reduce((sum, award) => sum + award.amount_npr, 0);
  const billed = 17000;
  return { billed, paid, scholarship, due: Math.max(0, billed - paid - scholarship), cleared: paid + scholarship >= billed };
}

function pushSync(batch, actorId) {
  const results = [];
  const seen = new Set();
  for (const entry of batch.entries) {
    const p = entry && entry.payload && typeof entry.payload === 'object' ? { ...entry.payload } : {};
    if (entry && entry.type === 'fee_ledger') p.collected_by = actorId || p.collected_by;
    if (entry && entry.type === 'attendance') p.marked_by = actorId || p.marked_by;
    if (entry && entry.type === 'marks') p.entered_by = actorId || p.entered_by;
    const normalizedEntry = entry && typeof entry === 'object' ? { ...entry, payload: p } : entry;
    const errs = contract.SyncEntry.validate(normalizedEntry);
    if (errs.length) { results.push({ client_uuid: p.client_uuid, ok: false, errors: errs }); continue; }
    const dupe = db.processed_uuids.includes(p.client_uuid) || seen.has(p.client_uuid);
    if (dupe) { results.push({ client_uuid: p.client_uuid, ok: true, deduplicated: true }); continue; }
    if (entry.type === 'attendance' || entry.type === 'marks') {
      const existing = findRecord(entry.type, p);
      if (existing && !sameRecordValue(entry.type, existing, p)) {
        results.push({ client_uuid: p.client_uuid, ok: false, errors: ['Record already exists and cannot be overwritten'] });
        continue;
      }
      if (existing) {
        db.processed_uuids.push(p.client_uuid);
        results.push({ client_uuid: p.client_uuid, ok: true, deduplicated: true });
        continue;
      }
    }
    seen.add(p.client_uuid);
    if (entry.type === 'fee_ledger') db.fee_ledger.push(p);
    else if (entry.type === 'biometric_punch') db.punches.push(p);
    else if (entry.type === 'attendance') {
      db.attendance.push(p);
      if (p.status === 'absent') {
        const key = recordKey('attendance', p);
        if (!db.alerts.some((alert) => alert.source_key === key)) {
          db.alerts.push({ id: uid('alert'), student_id: p.student_id, source_key: key, message: `Absent on ${p.date}`, created_at: new Date().toISOString() });
        }
      }
    }
    else if (entry.type === 'marks') db.marks.push(p);
    else if (entry.type === 'holiday_event') db.notices.push({ id: uid('n'), ...p });
    db.processed_uuids.push(p.client_uuid);
    results.push({ client_uuid: p.client_uuid, ok: true });
  }
  saveDb();
  return results;
}

/* ================= API router ================= */
async function handleApi(req, res, url) {
  const seg = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const [_, a, b, c] = seg;

  if (req.method === 'OPTIONS') return res.writeHead(204).end();

  if (a === 'health') return sendJson(res, 200, { ok: true, uptime: process.uptime(), version: '2.0.0-architect' });

  if (a === 'setup' && b === 'status' && req.method === 'GET') {
    const localDemoAccess = isLocalDemoRequest(req);
    const demoRoles = localDemoAccess
      ? [...new Set(db.users.filter((user) => user.demo_account === true).map((user) => user.role))]
      : [];
    return sendJson(res, 200, {
      setup_required: db.users.length === 0,
      demo_login_enabled: localDemoAccess,
      demo_login_roles: demoRoles
    });
  }

  if (a === 'demo' && b === 'login' && req.method === 'POST') {
    if (!isLocalDemoRequest(req)) return sendJson(res, 404, { error: 'Demo sign-in is unavailable' });
    const body = await readBody(req);
    const demoUser = db.users.find((user) => user.demo_account === true && user.role === body.role);
    if (!demoUser) return sendJson(res, 404, { error: 'No demo account is available for that role' });
    const session = newSession(demoUser);
    return sendJson(res, 200, { token: session.token, expires_at: session.expiresAt, user: publicUser(demoUser) });
  }

  if (a === 'setup' && b === 'initial-admin' && req.method === 'POST') {
    const body = await readBody(req);
    if (db.users.length !== 0 || !bootstrapToken) return sendJson(res, 409, { error: 'Initial setup is already complete' });
    if (!safeEqual(body.setup_token, bootstrapToken)) return sendJson(res, 401, { error: 'Invalid setup token' });
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' && body.password.length <= 128 ? body.password : '';
    if (name.length < 2 || name.length > 100) return sendJson(res, 400, { error: 'Name must be 2–100 characters' });
    if (!USERNAME_RE.test(username)) return sendJson(res, 400, { error: 'Username must be 3–32 letters, numbers, dots, underscores, or hyphens' });
    if (password.length < 12 || password.length > 128) return sendJson(res, 400, { error: 'Password must be 12–128 characters' });
    const user = createUserRecord({ id: uid('usr'), name, username, role: 'admin', password });
    db.users.push(user);
    saveDb();
    bootstrapToken = null;
    loginAttempts.clear();
    const session = newSession(user);
    return sendJson(res, 201, { token: session.token, expires_at: session.expiresAt, user: publicUser(user) });
  }

  if (a === 'auth' && b === 'logout' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!ctx) return sendJson(res, 401, { error: 'Authentication required' });
    sessions.delete(ctx.token);
    return sendJson(res, 204, {});
  }

  if (a === 'auth' && !b && req.method === 'POST') {
    const body = await readBody(req);
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' && body.password.length <= 128 ? body.password : '';
    const address = req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const windowMs = 15 * 60 * 1000;
    const attempts = (loginAttempts.get(address) || []).filter((time) => now - time < windowMs);
    if (attempts.length >= 10) {
      loginAttempts.set(address, attempts);
      res.setHeader('Retry-After', String(Math.ceil((windowMs - (now - attempts[0])) / 1000)));
      return sendJson(res, 429, { error: 'Too many sign-in attempts. Try again later.' });
    }
    const user = db.users.find((record) => record.username === username);
    const validPassword = verifyPassword(password, user ? user.password_hash : DUMMY_PASSWORD_HASH);
    if (!user || !validPassword) {
      attempts.push(now);
      loginAttempts.set(address, attempts);
      return sendJson(res, 401, { error: 'Invalid username or password' });
    }
    loginAttempts.delete(address);
    const session = newSession(user);
    return sendJson(res, 200, { token: session.token, expires_at: session.expiresAt, user: publicUser(user) });
  }

  if (a === 'me' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!ctx) return sendJson(res, 401, { error: 'Authentication required' });
    const linkedStudents = ['parent', 'student'].includes(ctx.user.role)
      ? db.students.filter((student) => (ctx.user.student_ids || []).includes(student.id))
      : [];
    const codes = new Set(linkedStudents.map((student) => student.user_code));
    const linkedIds = new Set(linkedStudents.map((student) => student.id));
    const routeIds = new Set(linkedStudents.map((student) => student.bus_route_id).filter(Boolean));
    const linkedQuizzes = db.quizzes.map(publicQuiz);
    const marks = db.marks.filter((record) => linkedIds.has(record.student_id));
    const average = marks.length
      ? marks.reduce((sum, record) => sum + record.marks / record.full_marks * 100, 0) / marks.length
      : null;
    return sendJson(res, 200, {
      user: publicUser(ctx.user),
      students: linkedStudents.map((student) => ({ ...student, balance: studentBalance(student.id) })),
      punches: linkedStudents.length ? db.punches.filter((punch) => codes.has(punch.user_code)) : [],
      attendance: db.attendance.filter((record) => linkedIds.has(record.student_id)),
      marks,
      academic_summary: {
        average_percent: average === null ? null : Number(average.toFixed(2)),
        gpa_4: average === null ? null : Number((average / 25).toFixed(2)),
        gpa_method: 'unweighted linear 4.0 scale',
        mark_count: marks.length
      },
      lessons: db.lessons,
      routines: linkedStudents.length
        ? db.routines.filter((routine) => linkedStudents.some((student) => student.grade === routine.grade))
        : ctx.user.role === 'teacher' ? db.routines.filter((routine) => routine.teacher_id === ctx.user.id) : [],
      assignments: db.assignments,
      submissions: db.submissions.filter((submission) => linkedIds.has(submission.student_id)),
      quizzes: linkedQuizzes,
      quiz_attempts: db.quiz_attempts.filter((attempt) => linkedIds.has(attempt.student_id)),
      alerts: db.alerts.filter((alert) => linkedIds.has(alert.student_id)),
      transport: {
        routes: db.transport_routes.filter((route) => routeIds.has(route.id)),
        locations: db.transport_locations.filter((location) => routeIds.has(location.route_id))
      }
    });
  }

  if (a === 'users' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('users.manage', ctx, res)) return;
    return sendJson(res, 200, db.users.map(publicUser));
  }

  if (a === 'users' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('users.manage', ctx, res)) return;
    const body = await readBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const role = body.role;
    const password = typeof body.password === 'string' ? body.password : '';
    if (name.length < 2 || name.length > 100) return sendJson(res, 400, { error: 'Name must be 2–100 characters' });
    if (!USERNAME_RE.test(username)) return sendJson(res, 400, { error: 'Username must be 3–32 letters, numbers, dots, underscores, or hyphens' });
    if (db.users.some((record) => record.username === username)) return sendJson(res, 409, { error: 'Username is already taken' });
    if (!ROLES.includes(role)) return sendJson(res, 400, { error: `Role must be one of: ${ROLES.join(', ')}` });
    if (password.length < 12 || password.length > 128) return sendJson(res, 400, { error: 'Password must be 12–128 characters' });
    const needsStudentLink = role === 'parent' || role === 'student';
    const student = needsStudentLink ? db.students.find((record) => record.id === body.student_id) : null;
    if (needsStudentLink && !student) return sendJson(res, 400, { error: 'Choose a valid student for this account' });
    const user = createUserRecord({ id: uid('usr'), name, username, role, password, ...(student ? { student_ids: [student.id] } : {}) });
    db.users.push(user);
    saveDb();
    return sendJson(res, 201, publicUser(user));
  }

  if (a === 'students' && !b && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('students.read', ctx, res)) return;
    return sendJson(res, 200, db.students.map((s) => ({ ...s, balance: studentBalance(s.id) })));
  }

  if (a === 'students' && b && c === 'id-card' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!ctx) return sendJson(res, 401, { error: 'Authentication required' });
    const student = db.students.find((record) => record.id === b);
    if (!student) return sendJson(res, 404, { error: 'Student not found' });
    const linked = ['parent', 'student'].includes(ctx.user.role) && (ctx.user.student_ids || []).includes(student.id);
    if (!can(ctx.user, 'students.read') && !linked) return sendJson(res, 403, { error: 'Not allowed to view this student ID card' });
    return sendJson(res, 200, {
      id: student.id, name: student.name, grade: student.grade, roll: student.roll,
      user_code: student.user_code, email: student.email || '', enrolled: student.enrolled !== false
    });
  }

  if (a === 'students' && b && c === 'transport' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('transport.write', ctx, res)) return;
    const body = await readBody(req);
    const student = db.students.find((record) => record.id === b);
    if (!student) return sendJson(res, 404, { error: 'Student not found' });
    if (body.route_id && !db.transport_routes.some((route) => route.id === body.route_id)) return sendJson(res, 400, { error: 'Transport route not found' });
    student.bus_route_id = body.route_id || null;
    saveDb();
    return sendJson(res, 200, { student_id: student.id, bus_route_id: student.bus_route_id });
  }

  if (a === 'admissions' && req.method === 'POST' && !b) {
    const body = await readBody(req);
    const name = typeof body.student_name === 'string' ? body.student_name.trim() : '';
    const guardian = typeof body.guardian_name === 'string' ? body.guardian_name.trim() : '';
    const phone = typeof body.guardian_phone === 'string' ? body.guardian_phone.trim() : '';
    const grade = String(body.grade || '');
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const dateOfBirth = typeof body.date_of_birth === 'string' ? body.date_of_birth.trim() : '';
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    if (name.length < 2 || name.length > 100 || guardian.length < 2 || guardian.length > 100 ||
      phone.length < 7 || phone.length > 24 || !['9', '10', '11', '12'].includes(grade) ||
      (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ||
      (dateOfBirth && !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) || address.length > 300 || body.contact_consent !== true) {
      return sendJson(res, 400, { error: 'Provide valid student and guardian details, grade (9–12), optional email/date of birth/address, and consent to be contacted' });
    }
    const ipAddress = req.socket.remoteAddress || 'unknown';
    const recent = (admissionAttempts.get(ipAddress) || []).filter((time) => Date.now() - time < 60 * 60 * 1000);
    if (recent.length >= 5) return sendJson(res, 429, { error: 'Too many admission enquiries. Try again later.' });
    recent.push(Date.now());
    admissionAttempts.set(ipAddress, recent);
    const admission = {
      id: uid('adm'), student_name: name, guardian_name: guardian, guardian_phone: phone,
      email, date_of_birth: dateOfBirth, address, contact_consent: true,
      grade, status: 'submitted', submitted_at: new Date().toISOString()
    };
    db.admissions.push(admission);
    saveDb();
    return sendJson(res, 201, { id: admission.id, status: admission.status, submitted_at: admission.submitted_at });
  }

  if (a === 'admissions' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('admissions.read', ctx, res)) return;
    return sendJson(res, 200, db.admissions);
  }

  if (a === 'admissions' && b === 'review' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('admissions.write', ctx, res)) return;
    const body = await readBody(req);
    const admission = db.admissions.find((record) => record.id === body.id);
    if (!admission) return sendJson(res, 404, { error: 'Admission enquiry not found' });
    if (!['review', 'accepted', 'rejected'].includes(body.status)) return sendJson(res, 400, { error: 'Status must be review, accepted, or rejected' });
    if (admission.status === 'enrolled') return sendJson(res, 409, { error: 'Enrolled admissions cannot be changed' });
    admission.status = body.status;
    admission.reviewed_by = ctx.user.id;
    admission.reviewed_at = new Date().toISOString();
    saveDb();
    return sendJson(res, 200, admission);
  }

  if (a === 'admissions' && b && c === 'enroll' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('admissions.write', ctx, res)) return;
    const admission = db.admissions.find((record) => record.id === b);
    if (!admission) return sendJson(res, 404, { error: 'Admission enquiry not found' });
    if (admission.status !== 'accepted') return sendJson(res, 409, { error: 'Accept the admission before enrolling the student' });
    if (admission.student_id) return sendJson(res, 409, { error: 'This admission is already enrolled' });
    const student = {
      id: uid('stu'), name: admission.student_name, grade: admission.grade,
      roll: String(db.students.filter((record) => record.grade === admission.grade).length + 1),
      email: admission.email, user_code: String(crypto.randomInt(100000, 999999)),
      date_of_birth: admission.date_of_birth, address: admission.address,
      guardian_name: admission.guardian_name, guardian_phone: admission.guardian_phone,
      enrolled: true, admission_id: admission.id
    };
    db.students.push(student);
    admission.student_id = student.id;
    admission.status = 'enrolled';
    admission.enrolled_at = new Date().toISOString();
    saveDb();
    return sendJson(res, 201, student);
  }

  if (a === 'lessons' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('lessons.read', ctx, res)) return;
    return sendJson(res, 200, db.lessons);
  }

  if (a === 'lessons' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('lessons.write', ctx, res)) return;
    const body = await readBody(req);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const course = typeof body.course === 'string' ? body.course.trim() : '';
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const resourceUrl = typeof body.resource_url === 'string' ? body.resource_url.trim() : '';
    if (title.length < 3 || title.length > 120 || course.length < 2 || course.length > 80 || content.length > 5000 ||
      (resourceUrl && !/^https?:\/\/\S+$/i.test(resourceUrl))) {
      return sendJson(res, 400, { error: 'Provide a title, course, lesson text (max 5000 characters), and a valid optional http(s) resource URL' });
    }
    const lesson = { id: uid('les'), title, course, content, resource_url: resourceUrl, created_by: ctx.user.id, created_at: new Date().toISOString() };
    db.lessons.push(lesson);
    saveDb();
    return sendJson(res, 201, lesson);
  }

  if (a === 'routines' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('routines.read', ctx, res)) return;
    let routines;
    if (ctx.user.role === 'admin') routines = db.routines;
    else if (ctx.user.role === 'teacher') routines = db.routines.filter((routine) => routine.teacher_id === ctx.user.id);
    else {
      const grades = new Set(db.students
        .filter((student) => (ctx.user.student_ids || []).includes(student.id))
        .map((student) => student.grade));
      routines = db.routines.filter((routine) => grades.has(routine.grade));
    }
    return sendJson(res, 200, routines);
  }

  if (a === 'routines' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('routines.write', ctx, res)) return;
    const body = await readBody(req);
    const teacher = db.users.find((user) => user.id === body.teacher_id && user.role === 'teacher');
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const course = typeof body.course === 'string' ? body.course.trim() : '';
    const classId = typeof body.class_id === 'string' ? body.class_id.trim() : '';
    const weekday = Number(body.weekday);
    if (!teacher || title.length < 2 || title.length > 100 || course.length < 2 || course.length > 80 ||
      classId.length < 3 || classId.length > 64 || !['9', '10', '11', '12'].includes(String(body.grade)) ||
      !Number.isInteger(weekday) || weekday < 0 || weekday > 6 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.starts_at) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.ends_at) ||
      body.starts_at >= body.ends_at) {
      return sendJson(res, 400, { error: 'Provide a teacher, title, course, class ID, grade 9–12, weekday, and valid start/end times' });
    }
    const routine = {
      id: uid('routine'), teacher_id: teacher.id, title, course, class_id: classId,
      grade: String(body.grade), weekday, starts_at: body.starts_at, ends_at: body.ends_at,
      created_by: ctx.user.id
    };
    db.routines.push(routine);
    saveDb();
    return sendJson(res, 201, routine);
  }

  if (a === 'assignments' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('assignments.read', ctx, res)) return;
    return sendJson(res, 200, db.assignments);
  }

  if (a === 'assignments' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('assignments.write', ctx, res)) return;
    const body = await readBody(req);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const course = typeof body.course === 'string' ? body.course.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (title.length < 3 || title.length > 120 || course.length < 2 || course.length > 80 || description.length > 5000 ||
      (body.due_at && !/^\d{4}-\d{2}-\d{2}$/.test(body.due_at))) {
      return sendJson(res, 400, { error: 'Provide a title, course, description (max 5000 characters), and optional YYYY-MM-DD due date' });
    }
    const assignment = { id: uid('asn'), title, course, description, due_at: body.due_at || '', created_by: ctx.user.id, created_at: new Date().toISOString() };
    db.assignments.push(assignment);
    saveDb();
    return sendJson(res, 201, assignment);
  }

  if (a === 'submissions' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('submissions.read', ctx, res)) return;
    const assignmentId = url.searchParams.get('assignment_id');
    const assignment = assignmentId ? db.assignments.find((record) => record.id === assignmentId) : null;
    if (assignmentId && !assignment) return sendJson(res, 404, { error: 'Assignment not found' });
    if (ctx.user.role !== 'admin' && assignment && assignment.created_by !== ctx.user.id) return sendJson(res, 403, { error: 'You can only review your own assignments' });
    if (ctx.user.role !== 'admin' && !assignment) return sendJson(res, 400, { error: 'Choose an assignment to review' });
    return sendJson(res, 200, db.submissions.filter((submission) => !assignment || submission.assignment_id === assignment.id));
  }

  if (a === 'submissions' && req.method === 'POST' && b === 'grade') {
    const ctx = authenticate(req);
    if (!rbac('submissions.read', ctx, res)) return;
    const body = await readBody(req);
    const submission = db.submissions.find((record) => record.id === body.id);
    if (!submission) return sendJson(res, 404, { error: 'Submission not found' });
    const assignment = db.assignments.find((record) => record.id === submission.assignment_id);
    if (ctx.user.role !== 'admin' && (!assignment || assignment.created_by !== ctx.user.id)) return sendJson(res, 403, { error: 'You can only grade submissions for your own assignments' });
    if (submission.grade !== undefined) return sendJson(res, 409, { error: 'This submission has already been graded and cannot be overwritten' });
    if (!Number.isInteger(body.grade) || body.grade < 0 || body.grade > 100 || (typeof body.feedback === 'string' && body.feedback.length > 1000)) {
      return sendJson(res, 400, { error: 'Grade must be an integer from 0 to 100 and feedback must be under 1000 characters' });
    }
    submission.grade = body.grade;
    submission.feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
    submission.graded_by = ctx.user.id;
    submission.graded_at = new Date().toISOString();
    saveDb();
    return sendJson(res, 200, submission);
  }

  if (a === 'submissions' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('submissions.write', ctx, res)) return;
    const body = await readBody(req);
    const assignment = db.assignments.find((record) => record.id === body.assignment_id);
    if (!assignment) return sendJson(res, 404, { error: 'Assignment not found' });
    const student = db.students.find((record) => (ctx.user.student_ids || []).includes(record.id));
    if (!student) return sendJson(res, 403, { error: 'This account has no linked student' });
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const resourceUrl = typeof body.resource_url === 'string' ? body.resource_url.trim() : '';
    if ((!content && !resourceUrl) || content.length > 5000 || (resourceUrl && !/^https?:\/\/\S+$/i.test(resourceUrl))) {
      return sendJson(res, 400, { error: 'Provide submission text (max 5000 characters) or a valid http(s) resource URL' });
    }
    if (db.submissions.some((record) => record.assignment_id === assignment.id && record.student_id === student.id)) {
      return sendJson(res, 409, { error: 'A submission already exists for this assignment; it cannot be overwritten' });
    }
    const submission = { id: uid('sub'), assignment_id: assignment.id, student_id: student.id, content, resource_url: resourceUrl, submitted_at: new Date().toISOString() };
    db.submissions.push(submission);
    saveDb();
    return sendJson(res, 201, submission);
  }

  if (a === 'quizzes' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('quizzes.read', ctx, res)) return;
    return sendJson(res, 200, db.quizzes.map(publicQuiz));
  }

  if (a === 'quizzes' && req.method === 'POST' && !b) {
    const ctx = authenticate(req);
    if (!rbac('quizzes.write', ctx, res)) return;
    const body = await readBody(req);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const course = typeof body.course === 'string' ? body.course.trim() : '';
    if (title.length < 3 || title.length > 120 || course.length < 2 || course.length > 80 ||
      !Array.isArray(body.questions) || body.questions.length < 1 || body.questions.length > 30) {
      return sendJson(res, 400, { error: 'Quiz requires a title, course, and 1–30 questions' });
    }
    const questions = [];
    for (const question of body.questions) {
      if (!question || typeof question.prompt !== 'string' || question.prompt.trim().length < 3 ||
        !Array.isArray(question.options) || question.options.length < 2 || question.options.length > 6 ||
        question.options.some((option) => typeof option !== 'string' || option.trim().length > 160) ||
        !Number.isInteger(question.answer) || question.answer < 0 || question.answer >= question.options.length) {
        return sendJson(res, 400, { error: 'Each quiz question needs a prompt, 2–6 options, and a valid answer index' });
      }
      questions.push({ id: uid('q'), prompt: question.prompt.trim(), options: question.options.map((option) => option.trim()), answer: question.answer });
    }
    const quiz = { id: uid('quiz'), title, course, questions, created_by: ctx.user.id, created_at: new Date().toISOString() };
    db.quizzes.push(quiz);
    saveDb();
    return sendJson(res, 201, publicQuiz(quiz));
  }

  if (a === 'quizzes' && b && c === 'attempts' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('quizzes.read', ctx, res)) return;
    const body = await readBody(req);
    const quiz = db.quizzes.find((record) => record.id === b);
    const student = db.students.find((record) => (ctx.user.student_ids || []).includes(record.id));
    if (!quiz) return sendJson(res, 404, { error: 'Quiz not found' });
    if (!student || !can(ctx.user, 'submissions.write')) return sendJson(res, 403, { error: 'A linked student account is required to take a quiz' });
    if (!Array.isArray(body.answers) || body.answers.length !== quiz.questions.length ||
      body.answers.some((answer, index) => !Number.isInteger(answer) || answer < 0 || answer >= quiz.questions[index].options.length)) {
      return sendJson(res, 400, { error: 'Submit one valid selected option for every question' });
    }
    if (db.quiz_attempts.some((attempt) => attempt.quiz_id === quiz.id && attempt.student_id === student.id)) {
      return sendJson(res, 409, { error: 'This quiz has already been submitted and cannot be retaken' });
    }
    const score = body.answers.reduce((sum, answer, index) => sum + (answer === quiz.questions[index].answer ? 1 : 0), 0);
    const attempt = { id: uid('attmpt'), quiz_id: quiz.id, student_id: student.id, score, total: quiz.questions.length, submitted_at: new Date().toISOString() };
    db.quiz_attempts.push(attempt);
    saveDb();
    return sendJson(res, 201, attempt);
  }

  if (a === 'scholarships' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('scholarships.read', ctx, res)) return;
    return sendJson(res, 200, db.scholarships);
  }

  if (a === 'scholarships' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('scholarships.write', ctx, res)) return;
    const body = await readBody(req);
    if (!db.students.some((student) => student.id === body.student_id) || !Number.isFinite(body.amount_npr) ||
      body.amount_npr <= 0 || body.amount_npr > 10000000 || typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 500) {
      return sendJson(res, 400, { error: 'Provide a student, scholarship amount, and reason (3–500 characters)' });
    }
    const award = { id: uid('sch'), student_id: body.student_id, amount_npr: body.amount_npr, reason: body.reason.trim(), awarded_by: ctx.user.id, awarded_at: new Date().toISOString() };
    db.scholarships.push(award);
    saveDb();
    return sendJson(res, 201, award);
  }

  if (a === 'payroll' && b === 'staff' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('payroll.write', ctx, res)) return;
    return sendJson(res, 200, db.users.filter((user) => ['teacher', 'accountant'].includes(user.role)).map(publicUser));
  }

  if (a === 'payroll' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('payroll.read', ctx, res)) return;
    const records = ctx.user.role === 'admin' || ctx.user.role === 'accountant'
      ? db.payroll
      : db.payroll.filter((record) => record.user_id === ctx.user.id);
    return sendJson(res, 200, records);
  }

  if (a === 'payroll' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('payroll.write', ctx, res)) return;
    const body = await readBody(req);
    const user = db.users.find((record) => record.id === body.user_id && ['teacher', 'accountant'].includes(record.role));
    if (!user || !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.period) || !Number.isFinite(body.amount_npr) ||
      body.amount_npr <= 0 || body.amount_npr > 10000000 || !['cash', 'bank', 'esewa', 'khalti'].includes(body.method)) {
      return sendJson(res, 400, { error: 'Provide a staff account, YYYY-MM pay period, positive amount, and supported payment method' });
    }
    if (db.payroll.some((record) => record.user_id === user.id && record.period === body.period)) return sendJson(res, 409, { error: 'Payroll for this staff member and period already exists' });
    const record = { id: uid('pay'), user_id: user.id, period: body.period, amount_npr: body.amount_npr, method: body.method, paid_by: ctx.user.id, paid_at: new Date().toISOString() };
    db.payroll.push(record);
    saveDb();
    return sendJson(res, 201, record);
  }

  if (a === 'leave' && !b && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('leave.read', ctx, res)) return;
    return sendJson(res, 200, ctx.user.role === 'admin'
      ? db.leave_requests
      : db.leave_requests.filter((request) => request.user_id === ctx.user.id));
  }

  if (a === 'leave' && !b && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('leave.write', ctx, res)) return;
    const body = await readBody(req);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.from) || !/^\d{4}-\d{2}-\d{2}$/.test(body.to) ||
      body.from > body.to || typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 500) {
      return sendJson(res, 400, { error: 'Provide a valid date range and reason (3–500 characters)' });
    }
    const request = { id: uid('leave'), user_id: ctx.user.id, from: body.from, to: body.to, reason: body.reason.trim(), status: 'pending', requested_at: new Date().toISOString() };
    db.leave_requests.push(request);
    saveDb();
    return sendJson(res, 201, request);
  }

  if (a === 'leave' && b === 'review' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('leave.review', ctx, res)) return;
    const body = await readBody(req);
    const request = db.leave_requests.find((record) => record.id === body.id);
    if (!request) return sendJson(res, 404, { error: 'Leave request not found' });
    if (request.status !== 'pending') return sendJson(res, 409, { error: 'This leave request has already been reviewed' });
    if (!['approved', 'rejected'].includes(body.status)) return sendJson(res, 400, { error: 'Status must be approved or rejected' });
    request.status = body.status;
    request.reviewed_by = ctx.user.id;
    request.reviewed_at = new Date().toISOString();
    saveDb();
    return sendJson(res, 200, request);
  }

  if (a === 'transport' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('transport.read', ctx, res)) return;
    const linkedStudents = ['parent', 'student'].includes(ctx.user.role)
      ? db.students.filter((student) => (ctx.user.student_ids || []).includes(student.id))
      : [];
    const routeIds = new Set(linkedStudents.map((student) => student.bus_route_id).filter(Boolean));
    const routes = ['admin', 'accountant'].includes(ctx.user.role)
      ? db.transport_routes
      : db.transport_routes.filter((route) => routeIds.has(route.id));
    const allowedRoutes = new Set(routes.map((route) => route.id));
    return sendJson(res, 200, {
      routes,
      locations: db.transport_locations.filter((location) => allowedRoutes.has(location.route_id))
    });
  }

  if (a === 'transport' && b === 'routes' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('transport.write', ctx, res)) return;
    const body = await readBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const bus = typeof body.bus === 'string' ? body.bus.trim() : '';
    if (name.length < 2 || name.length > 80 || bus.length < 2 || bus.length > 40) return sendJson(res, 400, { error: 'Route name and bus identifier are required' });
    const route = { id: uid('route'), name, bus, created_by: ctx.user.id };
    db.transport_routes.push(route);
    saveDb();
    return sendJson(res, 201, route);
  }

  if (a === 'transport' && b === 'location' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('transport.write', ctx, res)) return;
    const body = await readBody(req);
    if (!db.transport_routes.some((route) => route.id === body.route_id) || !Number.isFinite(body.latitude) ||
      body.latitude < -90 || body.latitude > 90 || !Number.isFinite(body.longitude) || body.longitude < -180 || body.longitude > 180) {
      return sendJson(res, 400, { error: 'Provide an existing route and valid latitude/longitude coordinates' });
    }
    const location = { id: uid('loc'), route_id: body.route_id, latitude: body.latitude, longitude: body.longitude, recorded_at: new Date().toISOString(), recorded_by: ctx.user.id };
    db.transport_locations.push(location);
    saveDb();
    return sendJson(res, 201, location);
  }

  if (a === 'fees' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('fees.read', ctx, res)) return;
    const ledger = ['parent', 'student'].includes(ctx.user.role)
      ? db.fee_ledger.filter((entry) => (ctx.user.student_ids || []).includes(entry.student_id))
      : db.fee_ledger;
    return sendJson(res, 200, ledger);
  }

  if (a === 'fees' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('fees.write', ctx, res)) return;
    const body = await readBody(req);
    const entry = { ...body, collected_by: ctx.user.id, client_uuid: body.client_uuid || uid('fee') };
    const errs = contract.FeeLedgerEntry.validate(entry);
    if (errs.length) return sendJson(res, 400, { errors: errs });
    if (db.processed_uuids.includes(entry.client_uuid)) return sendJson(res, 200, { deduplicated: true, client_uuid: entry.client_uuid });
    db.fee_ledger.push(entry);
    db.processed_uuids.push(entry.client_uuid);
    saveDb();
    return sendJson(res, 201, entry);
  }

  if (a === 'attendance' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('attendance.write', ctx, res)) return;
    const body = await readBody(req);
    const recs = (Array.isArray(body) ? body : [body]).map((r) => ({ ...r, client_uuid: r.client_uuid || uid('att'), marked_by: ctx.user.id }));
    for (const r of recs) {
      const errs = contract.AttendanceRecord.validate(r);
      if (errs.length) return sendJson(res, 400, { errors: errs });
    }
    const batchKeys = new Map();
    for (const r of recs) {
      const key = recordKey('attendance', r);
      const priorInBatch = batchKeys.get(key);
      const existing = findRecord('attendance', r) || priorInBatch;
      if (existing && !sameRecordValue('attendance', existing, r)) {
        return sendJson(res, 409, { error: 'Attendance already exists for this class, date, and student; records cannot be overwritten' });
      }
      batchKeys.set(key, existing || r);
    }
    let saved = 0;
    for (const r of recs) {
      if (findRecord('attendance', r)) continue;
      db.attendance.push(r);
      saved++;
      if (r.status === 'absent') {
        const key = recordKey('attendance', r);
        if (!db.alerts.some((alert) => alert.source_key === key)) {
          db.alerts.push({ id: uid('alert'), student_id: r.student_id, source_key: key, message: `Absent on ${r.date}`, created_at: new Date().toISOString() });
        }
      }
    }
    saveDb();
    return sendJson(res, 201, { saved, deduplicated: recs.length - saved });
  }

  if (a === 'marks' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('marks.write', ctx, res)) return;
    const body = await readBody(req);
    const recs = (Array.isArray(body) ? body : [body]).map((r) => ({ ...r, client_uuid: r.client_uuid || uid('mk'), entered_by: ctx.user.id }));
    for (const r of recs) {
      const errs = contract.MarkSheetEntry.validate(r);
      if (errs.length) return sendJson(res, 400, { errors: errs });
    }
    const batchKeys = new Map();
    for (const r of recs) {
      const key = recordKey('marks', r);
      const priorInBatch = batchKeys.get(key);
      const existing = findRecord('marks', r) || priorInBatch;
      if (existing && !sameRecordValue('marks', existing, r)) {
        return sendJson(res, 409, { error: 'Marks already exist for this class, term, student, and subject; records cannot be overwritten' });
      }
      batchKeys.set(key, existing || r);
    }
    let saved = 0;
    for (const r of recs) {
      if (findRecord('marks', r)) continue;
      db.marks.push(r);
      saved++;
    }
    saveDb();
    return sendJson(res, 201, { saved, deduplicated: recs.length - saved });
  }

  if (a === 'notices' && req.method === 'GET') {
    return sendJson(res, 200, db.notices); // public, SWR-cached
  }

  if (a === 'biometric' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('biometric.read', ctx, res)) return;
    return sendJson(res, 200, db.punches);
  }

  if (a === 'biometric' && req.method === 'POST') {
    // Local bridge (port 9120) posts deduped punches here
    const body = await readBody(req);
    const recs = Array.isArray(body) ? body : [body];
    for (const p of recs) {
      const errs = contract.BiometricPunch.validate(p);
      if (errs.length) return sendJson(res, 400, { errors: errs });
    }
    for (const p of recs) {
      if (!db.punches.some((x) => x.device_punch_id === p.device_punch_id)) db.punches.push(p);
    }
    saveDb();
    return sendJson(res, 201, { accepted: recs.length });
  }

  if (a === 'sync' && b === 'pull' && req.method === 'GET') {
    const ctx = authenticate(req);
    if (!rbac('sync.push', ctx, res)) return;
    return sendJson(res, 200, {
      server_time: new Date().toISOString(),
      fee_ledger: can(ctx.user, 'fees.read') || can(ctx.user, 'fees.write') ? db.fee_ledger : [],
      punches: can(ctx.user, 'biometric.read') ? db.punches : [],
      attendance: can(ctx.user, 'attendance.read') || can(ctx.user, 'attendance.write') ? db.attendance : [],
      marks: can(ctx.user, 'marks.read') || can(ctx.user, 'marks.write') ? db.marks : [],
      notices: can(ctx.user, 'notices.read') || can(ctx.user, 'notices.write') ? db.notices : [],
      processed_uuids: db.processed_uuids.slice(-2000)
    });
  }

  if (a === 'sync' && b === 'push' && req.method === 'POST') {
    const ctx = authenticate(req);
    if (!rbac('sync.push', ctx, res)) return;
    const body = await readBody(req);
    const errs = contract.SyncBatch.validate(body);
    if (errs.length) return sendJson(res, 400, { errors: errs });
    const permissionByType = {
      fee_ledger: 'fees.write',
      biometric_punch: 'biometric.read',
      attendance: 'attendance.write',
      marks: 'marks.write',
      holiday_event: 'notices.write'
    };
    const denied = body.entries.find((entry) => entry && permissionByType[entry.type] && !can(ctx.user, permissionByType[entry.type]));
    if (denied) return sendJson(res, 403, { error: `Role '${ctx.user.role}' cannot sync '${denied.type}' entries` });
    return sendJson(res, 200, { results: pushSync(body, ctx.user.id) });
  }

  return sendJson(res, 404, { error: 'Unknown API route' });
}

/* ================= static serving per portal ================= */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function servePortal(res, portal, rel) {
  const full = path.normalize(path.join(ROOT, 'portals', portal, rel));
  if (!full.startsWith(path.join(ROOT, 'portals', portal))) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(full, (err, buf) => {
    if (err) {
      fs.readFile(path.join(ROOT, 'portals', portal, 'index.html'), (e2, buf2) => {
        if (e2) { res.writeHead(404); return res.end('Portal not found: ' + portal); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buf2);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(buf);
  });
}

function portalFromHost(host) {
  const h = (host || '').split(':')[0].toLowerCase();
  if (h.startsWith('office.')) return 'office';
  if (h.startsWith('staff.')) return 'staff';
  if (h.startsWith('portal.')) return 'portal';
  if (h.startsWith('api.')) return 'api';
  return 'www';
}

/* ================= server ================= */
loadDb();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const portal = portalFromHost(req.headers.host);

  if (portal === 'api' || url.pathname.startsWith('/api/')) {
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    handleApi(req, res, url).catch((e) => sendJson(res, 500, { error: e.message }));
  } else {
    if (url.pathname.startsWith('/_shared/')) {
      return servePortal(res, '_shared', url.pathname.slice('/_shared/'.length));
    }
    if (url.pathname === '/standalone.html') {
      return fs.readFile(path.join(ROOT, 'standalone.html'), (err, content) => {
        if (err) { res.writeHead(404); return res.end('Standalone launcher not found'); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end(content);
      });
    }
    if (url.pathname === '/manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json' });
      return res.end(JSON.stringify({
        name: `SmartSchool — ${portal[0].toUpperCase() + portal.slice(1)}`,
        short_name: portal,
        start_url: '/',
        display: 'standalone',
        theme_color: ['portal', 'staff'].includes(portal) ? '#12342b' : '#1E3A8A',
        scope: '/'
      }));
    }
    servePortal(res, portal, url.pathname === '/' ? '/index.html' : url.pathname);
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`SmartSchool arch topology on http://localhost:${server.address().port} (www|office|staff|portal|api)`));
}

module.exports = { server, loadDb, saveDb, portalFromHost, DB_FILE, pushSync, studentBalance, authenticate, can };
