/**
 * SmartSchool — Architect Edition E2E suite (zero dependencies)
 * Boots the real server, tests all five portal hosts + full API contract.
 * Run: node test/e2e.js
 */
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const TEST_DB = path.join(os.tmpdir(), `smartschool-e2e-${process.pid}.json`);
const DEMO_DB = path.join(os.tmpdir(), `smartschool-demo-e2e-${process.pid}.json`);
const TEST_SETUP_TOKEN = crypto.randomBytes(32).toString('hex');
const roleTokens = {};
const roleUsers = {};
let port, server;
let passed = 0, failed = 0;
const failures = [];

function log(ok, name, extra) {
  if (ok) { passed++; console.log(`  ✔ ${name}`); }
  else { failed++; failures.push(name); console.log(`  ✘ ${name}${extra ? ' — ' + extra : ''}`); }
}

function req(method, p, body, headers = {}, targetPort = port) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: targetPort, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => {
        let json = null; try { json = JSON.parse(out); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text: out, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const auth = (role) => ({ Authorization: `Bearer ${roleTokens[role]}` });
const randomPassword = () => crypto.randomBytes(24).toString('base64url');
const randomUsername = () => `test-${crypto.randomBytes(6).toString('hex')}`;
const hasThirtyDaySession = (response) => {
  const remaining = Date.parse(response.json && response.json.expires_at) - Date.now();
  const thirtyDays = 30 * 24 * 60 * 60 * 1000;
  return Number.isFinite(remaining) && remaining > 29 * 24 * 60 * 60 * 1000 && remaining <= thirtyDays + 60 * 1000;
};

function waitForServer(timeoutMs = 6000, targetPort = port) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      try { await req('GET', '/api/health', null, {}, targetPort); return resolve(); }
      catch { if (Date.now() - t0 > timeoutMs) return reject(new Error('server did not start')); setTimeout(tick, 150); }
    };
    tick();
  });
}

async function testDemoProvisioning() {
  console.log('\nOpt-in local demo accounts:');
  let demoPort;
  let output = '';
  const demoServer = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DB_FILE: DEMO_DB, PORT: '0', NODE_ENV: 'test', SMARTSCHOOL_DEMO_LOGINS: 'true', SMARTSCHOOL_BOOTSTRAP_TOKEN: '' }
  });
  demoServer.stdout.on('data', (data) => {
    output += String(data);
    const match = output.match(/http:\/\/localhost:(\d+)/);
    if (match) demoPort = Number(match[1]);
  });
  demoServer.stderr.on('data', (data) => process.stderr.write(data));
  try {
    const startedAt = Date.now();
    while (!demoPort && Date.now() - startedAt < 6000) await new Promise((resolve) => setTimeout(resolve, 50));
    if (!demoPort) throw new Error('demo server did not announce a port');
    await waitForServer(6000, demoPort);
    const status = await req('GET', '/api/setup/status', null, {}, demoPort);
    log(status.json.setup_required === false && status.json.demo_login_enabled === true && status.json.demo_login_roles.length === 5, 'demo mode provisions accounts and exposes local seed sign-in');
    const externalStatus = await req('GET', '/api/setup/status', null, { Host: 'school.example' }, demoPort);
    const externalDemoLogin = await req('POST', '/api/demo/login', { role: 'admin' }, { Host: 'school.example' }, demoPort);
    log(externalStatus.json.demo_login_enabled === false && externalStatus.json.demo_login_roles.length === 0 && externalDemoLogin.status === 404, 'seed sign-in stays disabled for non-local hosts');
    for (const role of ['admin', 'accountant', 'teacher', 'parent', 'student']) {
      const match = output.match(new RegExp(`\\[demo\\] role=${role} username=([^ ]+) password=([^\\r\\n]+)`));
      if (!match) { log(false, `${role} demo password generated and printed once`); continue; }
      const login = await req('POST', '/api/auth', { username: match[1], password: match[2] }, {}, demoPort);
      log(login.status === 200 && login.json.user.role === role && hasThirtyDaySession(login), `${role} random demo credentials sign in for 30 days`);
      const seedLogin = await req('POST', '/api/demo/login', { role }, {}, demoPort);
      log(seedLogin.status === 200 && seedLogin.json.user.role === role && hasThirtyDaySession(seedLogin), `${role} local seed-login button works`);
    }
    const database = JSON.parse(fs.readFileSync(DEMO_DB, 'utf8'));
    log(database.users.length === 5 && database.users.every((user) => user.password_hash && !user.password && user.demo_account), 'demo database stores password hashes and marks local demo accounts');
  } catch (error) {
    log(false, 'demo provisioning', error.message);
  } finally {
    demoServer.kill();
    await new Promise((resolve) => demoServer.once('exit', resolve));
    try { fs.unlinkSync(DEMO_DB); } catch {}
  }
}

async function testPortals() {
  console.log('\nPortal topology (host-based routing):');
  const www = await req('GET', '/');
  log(www.status === 200 && www.text.includes('Admissions') && www.text.includes('data-portal="portal"'), 'www host → school homepage with working role portal links');
  const publicPages = await Promise.all([
    req('GET', '/about.html'),
    req('GET', '/learning.html'),
    req('GET', '/notices.html'),
    req('GET', '/admissions.html')
  ]);
  log(publicPages.every((page) => page.status === 200) && publicPages[0].text.includes('More than lessons.') && publicPages[1].text.includes('Learning, support, and services') && publicPages[2].text.includes('Notices &amp;') && publicPages[3].text.includes('Send an enquiry'), 'public school information sections have dedicated local pages');
  const siteAssets = await Promise.all([req('GET', '/site.css'), req('GET', '/site.js')]);
  log(siteAssets.every((asset) => asset.status === 200), 'public pages share local styles and page navigation scripts');
  log(!siteAssets[0].text.includes(':hover'), 'public-site styles have no hover-only effects');
  const sharedAssets = await Promise.all([
    req('GET', '/_shared/smartschool-mark.svg'),
    req('GET', '/_shared/default-avatar.svg'),
    req('GET', '/_shared/design.css'),
    req('GET', '/_shared/engine.js')
  ]);
  log(sharedAssets[0].status === 200 && sharedAssets[1].status === 200 && sharedAssets[0].headers['content-type'].startsWith('image/svg+xml') && sharedAssets[1].headers['content-type'].startsWith('image/svg+xml'), 'shared SVG logo and default profile avatar are served');
  log(sharedAssets[2].status === 200 && sharedAssets[3].status === 200 && sharedAssets[3].text.includes('auth-screen') && sharedAssets[3].text.includes('/demo/login'), 'portal sign-in uses a full-screen form and local seed-login actions');
  log(!sharedAssets[2].text.includes(':hover'), 'shared portal styles have no hover-only effects');
  const office = await req('GET', '/', null, { Host: 'office.localhost' });
  log(office.status === 200 && office.text.includes('Fee Counter'), 'office host → Accounts PWA with split-pane fee counter');
  log(office.text.includes('mountSyncPill'), 'office PWA mounts 3-state sync pill');
  log(office.text.includes('Ctrl+K'), 'office PWA has Ctrl+K command bar');
  const staff = await req('GET', '/', null, { Host: 'staff.localhost' });
  log(staff.status === 200 && staff.text.includes('Roll Call'), 'staff host → Teacher PWA with roll call');
  log(staff.text.includes('p-absent') && staff.text.includes('p-present'), 'teacher roll call has 48px present/absent targets');
  log(staff.text.includes('workspace-sidebar') && staff.text.includes('data-workspace-page="learning"'), 'staff portal uses a sidebar and distinct workspace pages');
  log(staff.text.includes('data-workspace-page="profile"') && staff.text.includes('<svg class="workspace-nav-icon"'), 'staff portal includes a profile page and SVG navigation icons');
  log(staff.text.includes('default-avatar.svg') && staff.text.includes('smartschool-mark.svg'), 'staff profile keeps a default avatar and shared school logo');
  const portal = await req('GET', '/', null, { Host: 'portal.localhost' });
  log(portal.status === 200 && portal.text.includes('Fee Balance'), 'portal host → student/parent priority cards');
  log(portal.text.includes('workspace-sidebar') && portal.text.includes('data-workspace-page="results"'), 'student portal uses matching sidebar pages');
  log(portal.text.includes('data-workspace-page="profile"') && portal.text.includes('dashboard-stats'), 'student portal includes a profile page and dashboard metrics');
  log(portal.text.includes('default-avatar.svg') && portal.text.includes('smartschool-mark.svg'), 'student profile keeps a default avatar and shared school logo');
  const studentManifest = await req('GET', '/manifest.json', null, { Host: 'portal.localhost' });
  const staffManifest = await req('GET', '/manifest.json', null, { Host: 'staff.localhost' });
  log(studentManifest.json && studentManifest.json.theme_color === '#12342b' && staffManifest.json && staffManifest.json.theme_color === '#12342b', 'student and staff app themes match the school homepage');
  const man = await req('GET', '/manifest.json', null, { Host: 'office.localhost' });
  log(man.json && man.json.name.includes('Office'), 'office manifest.json is portal-tailored');
  const preflight = await req('OPTIONS', '/api/auth', null, { Origin: 'http://office.localhost:4000' });
  log(preflight.status === 204 && preflight.headers['access-control-allow-origin'] === 'http://office.localhost:4000' && preflight.headers['access-control-allow-headers'].includes('Authorization'), 'portal sign-in preflight is allowed');
  const launcher = await req('GET', '/standalone.html');
  log(launcher.status === 200 && launcher.text.includes('Choose your secure portal') && !launcher.text.includes('data-role='), 'standalone page routes users to protected portals');
}

async function testRbac() {
  console.log('\nRBAC & auth:');
  const setupStatus = await req('GET', '/api/setup/status');
  log(setupStatus.json.setup_required === true && setupStatus.json.demo_login_enabled === false && setupStatus.json.demo_login_roles.length === 0, 'fresh install requires setup and hides local demo sign-in');
  log((await req('POST', '/api/demo/login', { role: 'admin' })).status === 404, 'seed login is unavailable when demo mode is off');
  log((await req('POST', '/api/setup/initial-admin', { setup_token: 'invalid' })).status === 401, 'initial setup rejects an invalid bootstrap token');
  const credentials = {
    admin: { username: randomUsername(), password: randomPassword() },
    accountant: { username: randomUsername(), password: randomPassword() },
    teacher: { username: randomUsername(), password: randomPassword() },
    parent: { username: randomUsername(), password: randomPassword() },
    student: { username: randomUsername(), password: randomPassword() }
  };
  const firstAdmin = await req('POST', '/api/setup/initial-admin', {
    ...credentials.admin,
    name: 'E2E Administrator',
    setup_token: TEST_SETUP_TOKEN
  });
  roleUsers.admin = firstAdmin.json.user;
  roleTokens.admin = firstAdmin.json.token;
  log(firstAdmin.status === 201 && roleUsers.admin.role === 'admin' && hasThirtyDaySession(firstAdmin), 'one-time bootstrap creates the first administrator with a 30-day session');
  log((await req('GET', '/api/setup/status')).json.setup_required === false, 'setup closes after the first administrator is created');
  log((await req('POST', '/api/setup/initial-admin', { setup_token: TEST_SETUP_TOKEN })).status === 409, 'bootstrap cannot create a second administrator');
  log((await req('GET', '/api/students', null, { 'x-user': credentials.admin.username, 'x-pin': credentials.admin.password })).status === 401, 'legacy identity headers are not accepted');

  for (const role of ['accountant', 'teacher', 'parent', 'student']) {
    const user = await req('POST', '/api/users', {
      ...credentials[role],
      name: `E2E ${role}`,
      role,
      ...(['parent', 'student'].includes(role) ? { student_id: 's_amina' } : {})
    }, auth('admin'));
    roleUsers[role] = user.json;
    log(user.status === 201, `administrator creates ${role} account`);
  }
  for (const role of ['admin', 'accountant', 'teacher', 'parent', 'student']) {
    const login = await req('POST', '/api/auth', credentials[role]);
    roleTokens[role] = login.json.token;
    log(login.status === 200 && login.json.user.role === role && !!login.json.token && hasThirtyDaySession(login), `${role} account signs in for 30 days`);
  }
  log((await req('GET', '/api/students')).status === 401, 'students read without auth → 401');
  log((await req('POST', '/api/auth', { username: credentials.admin.username, password: randomPassword() })).status === 401, 'bad password → 401');
  log((await req('GET', '/api/students', null, auth('parent'))).status === 403, "parent reading all students → 403 (no students.read)");
  const parentFees = await req('GET', '/api/fees', null, auth('parent'));
  log(parentFees.status === 200 && parentFees.json.every((entry) => entry.student_id === 's_amina'), 'parent fee access is limited to linked student');
  const studentFees = await req('GET', '/api/fees', null, auth('student'));
  log(studentFees.status === 200 && studentFees.json.every((entry) => entry.student_id === 's_amina'), 'student fee access is limited to linked student');
  const studentCard = await req('GET', '/api/students/s_amina/id-card', null, auth('student'));
  log(studentCard.status === 200 && studentCard.json.id === 's_amina' && (await req('GET', '/api/students/s_carlos/id-card', null, auth('student'))).status === 403, 'student ID card is available only for linked student');
  log((await req('GET', '/api/students', null, auth('student'))).status === 403, 'student role cannot list the whole school roster');
  log((await req('GET', '/api/students', null, auth('accountant'))).status === 200, "accountant reading students → 200");
  log((await req('POST', '/api/fees', { student_id: 's_amina', fee_head: 'Tuition', amount_npr: 500, discount_npr: 0, method: 'cash', collected_at: new Date().toISOString(), receipt_no: 'RCPT-TEST1' }, auth('teacher'))).status === 403, "teacher writing fees → 403");
  log((await req('GET', '/api/biometric', null, auth('accountant'))).status === 200, "accountant reading biometric → 200");
  const teacherSync = await req('GET', '/api/sync/pull', null, auth('teacher'));
  log(teacherSync.status === 200 && teacherSync.json.fee_ledger.length === 0, 'teacher sync does not include fee ledger records');
  log((await req('GET', '/api/users', null, auth('admin'))).status === 200, 'admin can list managed accounts');
  log((await req('GET', '/api/users', null, auth('teacher'))).status === 403, 'teacher cannot list managed accounts');
  const createdCredentials = { username: randomUsername(), password: randomPassword() };
  const created = await req('POST', '/api/users', { ...createdCredentials, username: createdCredentials.username.toUpperCase(), name: 'E2E Teacher', role: 'teacher' }, auth('admin'));
  log(created.status === 201 && created.json.role === 'teacher' && !created.json.password_hash, 'admin creates account without exposing password hash');
  const createdLogin = await req('POST', '/api/auth', createdCredentials);
  log(createdLogin.status === 200 && createdLogin.json.user.id === created.json.id, 'new account can sign in with its username');
  const parentCredentials = { username: randomUsername(), password: randomPassword() };
  const parent = await req('POST', '/api/users', { ...parentCredentials, name: 'E2E Parent', role: 'parent', student_id: 's_carlos' }, auth('admin'));
  const parentLogin = await req('POST', '/api/auth', parentCredentials);
  roleTokens.parentCarlos = parentLogin.json.token;
  const parentProfile = await req('GET', '/api/me', null, { Authorization: `Bearer ${parentLogin.json.token}` });
  log(parent.status === 201 && parentProfile.json.students.length === 1 && parentProfile.json.students[0].id === 's_carlos', 'parent account is linked only to its assigned student');
  const studentProfile = await req('GET', '/api/me', null, auth('student'));
  log(studentProfile.status === 200 && studentProfile.json.students.length === 1 && studentProfile.json.students[0].id === 's_amina', 'student portal profile is scoped to the linked learner');
  log((await req('POST', '/api/users', { ...createdCredentials, name: 'Duplicate User', role: 'teacher' }, auth('admin'))).status === 409, 'duplicate usernames are rejected');
  log((await req('POST', '/api/users', { username: randomUsername(), password: randomPassword(), name: 'Invalid Role', role: 'superuser' }, auth('admin'))).status === 400, 'unsupported account roles are rejected');
  log((await req('POST', '/api/users', { username: randomUsername(), password: randomPassword(), name: 'Unlinked Parent', role: 'parent' }, auth('admin'))).status === 400, 'parent accounts must be linked to a student');
  log((await req('POST', '/api/users', { username: randomUsername(), password: randomPassword(), name: 'Unlinked Student', role: 'student' }, auth('admin'))).status === 400, 'student accounts must be linked to a student record');
  log((await req('POST', '/api/users', { username: randomUsername(), password: 'short', name: 'Weak Password', role: 'teacher' }, auth('admin'))).status === 400, 'weak account passwords are rejected');
  log((await req('POST', '/api/sync/push', { device_id: 'dev_test', pushed_at: new Date().toISOString(), entries: [{ type: 'fee_ledger', payload: {} }] }, auth('teacher'))).status === 403, 'teacher cannot sync accountant fee entries');
  const logoutLogin = await req('POST', '/api/auth', credentials.admin);
  const logoutHeaders = { Authorization: `Bearer ${logoutLogin.json.token}` };
  log((await req('POST', '/api/auth/logout', {}, logoutHeaders)).status === 204, 'logout revokes the bearer session');
  log((await req('GET', '/api/users', null, logoutHeaders)).status === 401, 'revoked token cannot access protected routes');
}

async function testErpWorkflows() {
  console.log('\nERP workflows (admissions, LMS, finance, transport):');
  log((await req('GET', '/api/admissions', null, auth('teacher'))).status === 403, 'teachers cannot read private admission enquiries');
  log((await req('POST', '/api/admissions', {
    student_name: 'Applicant Example', guardian_name: 'Guardian Example', guardian_phone: '+977 9800000000',
    grade: '9', email: 'guardian@example.test'
  })).status === 400, 'admission enquiry requires contact consent');
  const enquiry = await req('POST', '/api/admissions', {
    student_name: 'Applicant Example', guardian_name: 'Guardian Example', guardian_phone: '+977 9800000000',
    grade: '9', email: 'guardian@example.test', date_of_birth: '2012-01-10', address: 'Kathmandu', contact_consent: true
  });
  const admissionList = await req('GET', '/api/admissions', null, auth('admin'));
  log(enquiry.status === 201 && admissionList.json.some((record) => record.id === enquiry.json.id), 'public admission enquiry is stored and visible to admin');
  log((await req('POST', '/api/admissions/review', { id: enquiry.json.id, status: 'accepted' }, auth('admin'))).status === 200, 'admin accepts admission enquiry');
  const enrolled = await req('POST', `/api/admissions/${enquiry.json.id}/enroll`, {}, auth('admin'));
  log(enrolled.status === 201 && enrolled.json.admission_id === enquiry.json.id && enrolled.json.guardian_phone === '+977 9800000000', 'accepted enquiry creates a linked student record with profile history');
  log((await req('POST', `/api/admissions/${enquiry.json.id}/enroll`, {}, auth('admin'))).status === 409, 'an admission can only be enrolled once');

  const lesson = await req('POST', '/api/lessons', {
    title: 'Fractions and ratios', course: 'Mathematics', content: 'Review equivalent fractions.', resource_url: ''
  }, auth('teacher'));
  const assignment = await req('POST', '/api/assignments', {
    title: 'Practice set 1', course: 'Mathematics', description: 'Solve the first five questions.', due_at: '2026-12-01'
  }, auth('teacher'));
  const quiz = await req('POST', '/api/quizzes', {
    title: 'Fractions check', course: 'Mathematics',
    questions: [{ prompt: 'Which fraction equals one half?', options: ['1/3', '2/4'], answer: 1 }]
  }, auth('teacher'));
  const publicQuiz = await req('GET', '/api/quizzes', null, auth('student'));
  log(lesson.status === 201 && assignment.status === 201 && quiz.status === 201, 'teacher publishes lesson, assignment, and quiz');
  log(publicQuiz.status === 200 && publicQuiz.json.some((item) => item.id === quiz.json.id && !('answer' in item.questions[0])), 'students see quiz choices but not answer keys');
  const submission = await req('POST', '/api/submissions', {
    assignment_id: assignment.json.id, content: '2/4 = 1/2'
  }, auth('student'));
  log(submission.status === 201, 'linked student submits assignment work');
  log((await req('POST', '/api/submissions', { assignment_id: assignment.json.id, content: 'Changed answer' }, auth('student'))).status === 409, 'student cannot overwrite an existing submission');
  const submissions = await req('GET', `/api/submissions?assignment_id=${assignment.json.id}`, null, auth('teacher'));
  log(submissions.status === 200 && submissions.json.length === 1, 'assignment teacher can review linked submissions');
  log((await req('POST', '/api/submissions/grade', { id: submission.json.id, grade: 82, feedback: 'Good work' }, auth('teacher'))).status === 200, 'teacher grades student submission');
  log((await req('POST', '/api/submissions/grade', { id: submission.json.id, grade: 90 }, auth('teacher'))).status === 409, 'submission grades cannot be overwritten');
  const quizAttempt = await req('POST', `/api/quizzes/${quiz.json.id}/attempts`, { answers: [1] }, auth('student'));
  log(quizAttempt.status === 201 && quizAttempt.json.score === 1, 'student completes quiz and receives a score');
  log((await req('POST', `/api/quizzes/${quiz.json.id}/attempts`, { answers: [0] }, auth('student'))).status === 409, 'quiz attempt cannot be replayed or overwritten');

  const scholarship = await req('POST', '/api/scholarships', {
    student_id: 's_amina', amount_npr: 2500, reason: 'Merit award'
  }, auth('accountant'));
  const financeProfile = await req('GET', '/api/me', null, auth('student'));
  log(scholarship.status === 201 && financeProfile.json.students[0].balance.scholarship === 2500, 'scholarship is recorded and applied to linked fee balance');
  log((await req('GET', '/api/scholarships', null, auth('teacher'))).status === 403, 'teachers cannot view the scholarship ledger');

  const payroll = await req('POST', '/api/payroll', {
    user_id: roleUsers.teacher.id, period: '2026-11', amount_npr: 45000, method: 'bank'
  }, auth('admin'));
  const teacherPayroll = await req('GET', '/api/payroll', null, auth('teacher'));
  log(payroll.status === 201 && teacherPayroll.status === 200 && teacherPayroll.json.length === 1 && teacherPayroll.json[0].id === payroll.json.id, 'payroll history is private to the staff member and finance administrators');
  log((await req('POST', '/api/payroll', {
    user_id: roleUsers.teacher.id, period: '2026-11', amount_npr: 45000, method: 'bank'
  }, auth('admin'))).status === 409, 'duplicate staff payroll period is rejected');
  const leave = await req('POST', '/api/leave', {
    from: '2026-12-01', to: '2026-12-02', reason: 'Personal leave'
  }, auth('teacher'));
  log(leave.status === 201 && leave.json.status === 'pending', 'teacher can submit a leave request');
  log((await req('POST', '/api/leave/review', { id: leave.json.id, status: 'approved' }, auth('admin'))).status === 200, 'administrator can review a leave request');
  log((await req('POST', '/api/leave/review', { id: leave.json.id, status: 'rejected' }, auth('admin'))).status === 409, 'reviewed leave request cannot be overwritten');

  const routine = await req('POST', '/api/routines', {
    teacher_id: roleUsers.teacher.id, title: 'Grade 10 Mathematics', course: 'Mathematics',
    class_id: 'cls_g10', grade: '10', weekday: 1, starts_at: '10:00', ends_at: '10:45'
  }, auth('admin'));
  const teacherRoutines = await req('GET', '/api/routines', null, auth('teacher'));
  const studentRoutine = await req('GET', '/api/routines', null, auth('student'));
  log(routine.status === 201 && teacherRoutines.json.some((item) => item.id === routine.json.id), 'office publishes a routine and assigned teacher sees it');
  log(studentRoutine.status === 200 && studentRoutine.json.some((item) => item.id === routine.json.id), 'student sees routine for linked grade');
  log((await req('POST', '/api/routines', {
    teacher_id: roleUsers.teacher.id, title: 'Unauthorized', course: 'Math',
    class_id: 'cls_g10', grade: '10', weekday: 1, starts_at: '10:00', ends_at: '10:45'
  }, auth('teacher'))).status === 403, 'teachers cannot change the office-managed timetable');

  const route = await req('POST', '/api/transport/routes', { name: 'North Route', bus: 'Bus 02' }, auth('admin'));
  const assigned = await req('POST', '/api/students/s_amina/transport', { route_id: route.json.id }, auth('admin'));
  const location = await req('POST', '/api/transport/location', {
    route_id: route.json.id, latitude: 27.7172, longitude: 85.324
  }, auth('accountant'));
  const studentTransport = await req('GET', '/api/transport', null, auth('student'));
  const parentTransport = await req('GET', '/api/transport', null, auth('parentCarlos'));
  log(route.status === 201 && assigned.status === 200 && location.status === 201, 'office creates route, assigns student, and publishes a bus location');
  log(studentTransport.status === 200 && studentTransport.json.routes.length === 1 && studentTransport.json.locations.length === 1, 'student sees only its assigned bus route and location');
  log(parentTransport.status === 200 && parentTransport.json.routes.length === 0, 'parent cannot see a bus route assigned to another student');
}

async function testSyncContract() {
  console.log('\nSync contract (shared package):');
  log((await req('POST', '/api/sync/push', { device_id: 'dev_x', pushed_at: new Date().toISOString(), entries: [] }, auth('accountant'))).status === 400, 'empty batch → 400');
  log((await req('POST', '/api/sync/push', { device_id: 'dev_x', pushed_at: new Date().toISOString(), entries: [{ type: 'bogus', payload: {} }] }, auth('accountant'))).status === 200, 'unknown entry type returns 200 with per-entry results');
  const badFee = await req('POST', '/api/sync/push', { device_id: 'dev_x', pushed_at: new Date().toISOString(), entries: [{ type: 'fee_ledger', payload: { client_uuid: 'bad1', student_id: 's', fee_head: 'T', amount_npr: -5, discount_npr: 0, method: 'paypal', collected_at: 'nope', receipt_no: 'R' } }] }, auth('accountant'));
  log(badFee.json.results[0].ok === false && badFee.json.results[0].errors.length > 0, 'invalid fee entry rejected with field errors');

  const uuid = 'e2e_' + Date.now();
  const batch = { device_id: 'dev_e2e', pushed_at: new Date().toISOString(), entries: [{ type: 'fee_ledger', payload: { client_uuid: uuid, student_id: 's_carlos', fee_head: 'Tuition', amount_npr: 1000, discount_npr: 0, method: 'cash', collected_at: new Date().toISOString(), receipt_no: 'RCPT-E2E1' } }] };
  const r1 = await req('POST', '/api/sync/push', batch, auth('accountant'));
  log(r1.json.results[0].ok === true && !r1.json.results[0].deduplicated, 'first push of a client_uuid is accepted');
  const audit = await req('GET', '/api/sync/pull', null, auth('admin'));
  log(audit.json.fee_ledger.find((entry) => entry.client_uuid === uuid).collected_by === roleUsers.accountant.id, 'synced fee audit actor comes from signed-in account');
  const r2 = await req('POST', '/api/sync/push', batch, auth('accountant'));
  log(r2.json.results[0].ok === true && r2.json.results[0].deduplicated === true, 're-push of the same batch deduplicates (idempotent)');

  // duplicate entry inside a single batch
  const r3 = await req('POST', '/api/sync/push', { ...batch, entries: [batch.entries[0], batch.entries[0]] }, auth('accountant'));
  const dups = r3.json.results.filter((r) => r.client_uuid === uuid);
  log(dups.length === 2 && dups[1].deduplicated === true, 'duplicate inside one batch deduplicates');
}

async function testOfflineFeatures() {
  console.log('\nOffline-first data (attendance default-present, marks):');
  const date = '2026-11-26';
  const recs = ['s_amina', 's_carlos', 's_liwei'].map((sid, i) => ({ client_uuid: 'att_' + Date.now() + i, class_id: 'cls_g10', date, student_id: sid, status: i === 0 ? 'absent' : 'present' }));
  const att = await req('POST', '/api/attendance', recs, auth('teacher'));
  log(att.status === 201 && att.json.saved === 3, 'teacher submits 3 attendance records (2 present, 1 absent)');
  const att2 = await req('POST', '/api/attendance', recs, auth('teacher'));
  const pull = await req('GET', '/api/sync/pull', null, auth('admin'));
  const g10 = pull.json.attendance.filter((a) => a.date === date);
  log(g10.length === 3, 're-submitting same class/date idempotent (no duplicates)');
  log(att2.status === 201 && att2.json.saved === 0, 'same attendance values are treated as retry, not overwritten');
  const changedAttendance = await req('POST', '/api/attendance', [{ ...recs[0], status: 'present' }], auth('teacher'));
  log(changedAttendance.status === 409, 'conflicting attendance edit is rejected');
  const studentDashboard = await req('GET', '/api/me', null, auth('student'));
  log(studentDashboard.status === 200 && studentDashboard.json.alerts.some((alert) => alert.student_id === 's_amina' && alert.message.includes(date)), 'student dashboard receives an in-app alert for linked absence');
  const mark = { client_uuid: 'mk_' + Date.now(), class_id: 'cls_g10', exam_term: 'First Terminal', student_id: 's_amina', subject: 'Mathematics', marks: 88, full_marks: 100 };
  log((await req('POST', '/api/marks', [mark], auth('teacher'))).status === 201, 'teacher saves marks');
  const report = await req('GET', '/api/me', null, auth('student'));
  log(report.json.academic_summary.average_percent === 88 && report.json.academic_summary.gpa_4 === 3.52, 'student report calculates the disclosed linear 4.0 GPA estimate');
  log((await req('POST', '/api/marks', [{ ...mark, client_uuid: 'mk_conflict_' + Date.now(), marks: 72 }], auth('teacher'))).status === 409, 'conflicting marks edit is rejected');
}

async function testBiometric() {
  console.log('\nBiometric bridge pipeline:');
  const punch = { device_punch_id: 'e2e_punch_' + Date.now(), user_code: '1001', punched_at: new Date().toISOString(), gate: 'Gate 1' };
  log((await req('POST', '/api/biometric', punch)).status === 201, 'bridge POST punch → 201');
  log((await req('POST', '/api/biometric', punch)).status === 201, 'bridge re-POST same punch deduplicated (still 201)');
  const pull = await req('GET', '/api/sync/pull', null, auth('admin'));
  log(pull.json.punches.filter((p) => p.device_punch_id === punch.device_punch_id).length === 1, 'exactly one copy of the punch stored');
  log((await req('GET', '/api/biometric', null, auth('teacher'))).status === 403, 'teacher cannot read biometric log → 403');
}

async function main() {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { stdio: 'pipe', env: { ...process.env, DB_FILE: TEST_DB, PORT: '0', SMARTSCHOOL_BOOTSTRAP_TOKEN: TEST_SETUP_TOKEN, SMARTSCHOOL_DEMO_LOGINS: 'false' } });
  server.stdout.on('data', (d) => { const m = String(d).match(/:(\d+)/); if (m && !port) port = m[1]; });
  server.stderr.on('data', (d) => process.stderr.write(d));
  try {
    await waitForServer();
    console.log(`Server up on ${port} — running Architect E2E\n`);
    await testPortals();
    await testRbac();
    await testErpWorkflows();
    await testSyncContract();
    await testOfflineFeatures();
    await testBiometric();
    await testDemoProvisioning();
  } catch (e) {
    failed++; failures.push('startup: ' + e.message);
  }
  console.log(`\n════════════════════════════`);
  console.log(` E2E Results: ${passed} passed, ${failed} failed`);
  if (failures.length) console.log(' Failures: ' + failures.join(' | '));
  console.log(`════════════════════════════`);
  const exitCode = failed ? 1 : 0;
  server.once('exit', () => {
    try { fs.unlinkSync(TEST_DB); } catch {}
    process.exit(exitCode);
  });
  server.kill();
}
main();
