/**
 * Shared Sync Contract — the single source of truth.
 * Both the backend API and every offline PWA (Dexie/IndexedDB outbox)
 * validate against these exact rules. Zero-dependency Zod-like validators.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})?$/;

function str(v, { min = 1, max = 200 } = {}) {
  return typeof v === 'string' && v.trim().length >= min && v.length <= max ? null : `string(${min}-${max}) required`;
}
function num(v, { min = -Infinity, max = Infinity, int = false } = {}) {
  const ok = typeof v === 'number' && isFinite(v) && v >= min && v <= max && (!int || Number.isInteger(v));
  return ok ? null : `number [${min}..${max}]${int ? ' integer' : ''} required`;
}
function bool(v) { return typeof v === 'boolean' ? null : 'boolean required'; }
function isoDate(v) { return typeof v === 'string' && ISO_RE.test(v) ? null : 'ISO timestamp required'; }
function id(v) { return str(v, { min: 3, max: 64 }); }
function uuidish(v) { return typeof v === 'string' && v.length >= 8 ? null : 'client uuid required'; }

function collect(spec, data) {
  const errors = [];
  for (const [k, fn] of Object.entries(spec)) {
    if (data[k] === undefined) { errors.push(`${k} is required`); continue; }
    const e = fn(data[k]);
    if (e) errors.push(`${k}: ${e}`);
  }
  return errors;
}

/* ---------------- schemas ---------------- */

const FeeLedgerEntry = {
  validate: (d) => collect({
    client_uuid: uuidish,
    student_id: id,
    fee_head: (v) => str(v, { min: 2, max: 60 }),
    amount_npr: (v) => num(v, { min: 0, max: 10000000 }),
    discount_npr: (v) => num(v, { min: 0, max: 10000000 }),
    method: (v) => ['cash', 'esewa', 'khalti', 'bank', 'cheque'].includes(v) ? null : 'method must be cash|esewa|khalti|bank|cheque',
    collected_by: id,
    collected_at: isoDate,
    receipt_no: (v) => str(v, { min: 4, max: 24 })
  }, d)
};

const BiometricPunch = {
  validate: (d) => collect({
    device_punch_id: (v) => str(v, { min: 4, max: 64 }),
    user_code: (v) => str(v, { min: 1, max: 32 }),
    punched_at: isoDate,
    gate: (v) => str(v, { min: 1, max: 32 })
  }, d)
};

const AttendanceRecord = {
  validate: (d) => collect({
    client_uuid: uuidish,
    class_id: id,
    date: (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'YYYY-MM-DD required',
    student_id: id,
    status: (v) => ['present', 'absent', 'late'].includes(v) ? null : 'status must be present|absent|late',
    marked_by: id
  }, d)
};

const MarkSheetEntry = {
  validate: (d) => collect({
    client_uuid: uuidish,
    class_id: id,
    exam_term: (v) => str(v, { min: 2, max: 24 }),
    student_id: id,
    subject: (v) => str(v, { min: 2, max: 48 }),
    marks: (v) => num(v, { min: 0, max: 100 }),
    full_marks: (v) => num(v, { min: 1, max: 100 }),
    entered_by: id
  }, d)
};

const HolidayEvent = {
  validate: (d) => collect({
    title: (v) => str(v, { min: 3, max: 80 }),
    date: (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'YYYY-MM-DD required',
    kind: (v) => ['holiday', 'notice', 'exam'].includes(v) ? null : 'kind must be holiday|notice|exam'
  }, d)
};

const SyncBatch = {
  validate: (d) => collect({
    device_id: (v) => str(v, { min: 3, max: 64 }),
    pushed_at: isoDate,
    entries: (v) => Array.isArray(v) && v.length > 0 && v.length <= 500 ? null : 'entries must be a non-empty array (max 500)'
  }, d)
};

const SyncEntry = {
  validate: (e) => {
    const errs = [];
    if (!e || typeof e !== 'object') return ['entry must be an object'];
    if (!e.type) errs.push('type is required');
    const map = {
      fee_ledger: FeeLedgerEntry,
      biometric_punch: BiometricPunch,
      attendance: AttendanceRecord,
      marks: MarkSheetEntry,
      holiday_event: HolidayEvent
    };
    const schema = map[e.type];
    if (!schema) return [`unknown entry type: ${e.type}`];
    errs.push(...schema.validate(e.payload || {}));
    return errs;
  }
};

module.exports = {
  FeeLedgerEntry, BiometricPunch, AttendanceRecord, MarkSheetEntry,
  HolidayEvent, SyncBatch, SyncEntry
};
