# 🏫 SmartSchool — Senior Architect Edition

Offline-first school ERP with **role portals on subdomains**, secure role-scoped accounts,
student and family records, admissions, classroom learning workflows, attendance and exams,
fee and scholarship records, payroll and leave, routines, transport updates, and notices.
The application has **zero external dependencies**.

## 1. Portal & Subdomain Topology

| Portal | URL (prod) | Users | SW strategy |
|---|---|---|---|
| Public site | `www.schoolname.edu.np` | Families/applicants | School information, notices, admission enquiries |
| Accounts/Admin PWA | `office.schoolname.edu.np` | Accountant, Admin | Admissions, accounts, fees, routines, payroll, transport |
| Teacher PWA | `staff.schoolname.edu.np` | Teachers | Routines, attendance, marks, lessons, assignments, quizzes, leave |
| Student/Parent PWA | `portal.schoolname.edu.np` | Students & parents | Linked profile, ID card, results, learning, fees, alerts, transport |
| Core Sync API | `api.schoolname.edu.np` | Backend | Network-only, never cached |

The server routes by **Host header** (`office.` → `portals/office/`, etc.) and serves
tailored `manifest.json` per portal. All hosts fall back to `www` locally.
Locally, the public school site is available at `http://www.localhost:4000/`, with dedicated
pages at `/about.html`, `/learning.html`, `/notices.html`, and `/admissions.html`.

## 2. Network Port Map (honored by deploy/Caddyfile)

| Service | Port | Exposure |
|---|---|---|
| Reverse proxy (TLS 1.3) | 80/443 | Public — `deploy/Caddyfile` |
| Node API | 4000 (config `PORT`) | Loopback/Docker behind proxy |
| PostgreSQL / Redis | 5432 / 6379 | Private VPC only (not in this repo) |
| ZKTeco biometric device | 4370 | Office LAN VLAN only |
| Biometric bridge | 9120 | `127.0.0.1` on Accounts PC only |
| Thermal printer ESC/POS | 9100 | Office LAN only |

## 3. Shared Sync Contract (`packages/shared/contract.js`)
Single source of truth validating `FeeLedgerEntry`, `BiometricPunch`, `AttendanceRecord`,
`MarkSheetEntry`, `HolidayEvent`, `SyncBatch` — used by both the API and every PWA outbox.

## 4. Local-First Engine (`portals/_shared/engine.js`)
- Writes go **local-first** into IndexedDB (`outbox`), then drain to `POST /api/sync/push`.
- **Idempotent**: every entry has a `client_uuid`; re-pushes are deduplicated server-side.
- **3-State Sync Pill** (all PWAs): 🟢 Synced · 🟠 Offline • N queued (click = drawer with exact items) · 🔴 Sync conflict.
- `Ctrl+K` command bar on Office PWA searches students in <15ms.

## 5. Multi-user sign-in & RBAC
There are no built-in default passwords. On a new install, the server prints a random one-time bootstrap token when the account database is empty. Enter that token on the first portal sign-in screen to create the first administrator. Keep the token private; it changes on restart until setup is completed. You can instead set `SMARTSCHOOL_BOOTSTRAP_TOKEN` to a strong secret before starting the server.

Users sign in with their own username and password. Passwords are stored as salted scrypt hashes; passwords must be at least 12 characters. Sessions use bearer tokens that expire after 30 days and are revoked when the user signs out; sign-in attempts are rate-limited. Admins create individual `admin`, `accountant`, `teacher`, `parent`, and `student` accounts from **Office → Accounts**. Student and parent accounts must be linked to a student; their APIs return only linked student records. API requests accept bearer tokens only. For production cross-subdomain requests, configure `CORS_ORIGINS` as a comma-separated list of exact portal origins (for example `https://office.schoolname.edu.np,https://staff.schoolname.edu.np,https://portal.schoolname.edu.np`).

### Optional local demo accounts

Opt in to three demo sign-ins with passwords generated randomly at startup. Existing accounts are not modified; missing demo usernames are added to the local database:

```powershell
$env:SMARTSCHOOL_DEMO_LOGINS = 'true'
node server.js
```

Copy the newly created `admin.demo`, `accountant.demo`, `teacher.demo`, `parent.demo`, and `student.demo` credentials from the server console. Local portal sign-in screens also show role-specific quick-login buttons while this mode is enabled. Those password-free buttons are restricted to loopback requests and are disabled in production. The parent and student demo accounts are linked to the first student record. Passwords are never embedded in the code and only their hashes are persisted. This mode is opt-in and the server refuses to run it with `NODE_ENV=production`. Unset the variable to use the normal first-admin setup instead.

### ERP/LMS workflows

- The public admissions form stores consented enquiries. Administrators can review and accept them, then enroll an accepted enquiry as a student record and create that student's sign-in.
- Office administrators publish weekly routines, manage user accounts, scholarships, staff payroll, and bus routes. Accountants can record fees, scholarships, payroll, and authorized bus location updates.
- Teachers publish lesson notes/resource links, assignments, one-question multiple-choice quizzes, attendance, marks, and leave requests. Assignment submissions are graded once and cannot be overwritten.
- Students and parents see only linked learner information, including attendance alerts, assessment history, assignments, quiz results, fee balances, and assigned transport routes.
- The displayed GPA is an **indicative unweighted linear 4.0 estimate** (`average percentage / 25`); configure a school-approved grading policy before using it as an official transcript score.
- Fee methods include cash, bank, eSewa, and Khalti for recording transactions. **Live payment-gateway processing is not configured.** Bus coordinates can be posted by an authorized operator/device, but **a GPS hardware feed is not configured**. Learning materials are shared as text or links rather than uploaded files.

Attendance is immutable per class/date/student, and marks are immutable per class/term/student/subject. Replaying the same value is idempotent; attempting to change an existing value returns HTTP `409`. Sync enforces the same role-specific write permissions as the online API.

## 6. Biometric Bridge (`services/biometric-bridge.js`)
Runs on the Accounts PC at `127.0.0.1:9120`, polls the LAN device (port 4370), dedupes punches, pushes to the API. Simulated device included — swap the poller for the real ZKTeco SDK.

## Run
```bash
node server.js            # API + all portals; prints a one-time setup token if needed
node services/biometric-bridge.js   # optional bridge daemon
node test/e2e.js          # end-to-end test suite
```

## API (all under /api)
`GET health` · `GET setup/status` · `POST setup/initial-admin` (one time) · `POST auth` · `POST auth/logout` · `GET me` · `GET|POST users` (admin only)
`GET students` · `GET students/:id/id-card` · `POST students/:id/transport` · `GET|POST fees` · `POST attendance` · `POST marks`
`GET|POST admissions` · `POST admissions/review` · `POST admissions/:id/enroll` · `GET|POST routines` · `GET|POST lessons` · `GET|POST assignments` · `GET|POST submissions` · `POST submissions/grade`
`GET|POST quizzes` · `POST quizzes/:id/attempts` · `GET|POST scholarships` · `GET|POST payroll` · `GET payroll/staff` · `GET|POST leave` · `POST leave/review`
`GET|POST transport` routes/location · `GET notices` · `GET|POST biometric` · `GET sync/pull` · `POST sync/push` (batch, idempotent)
