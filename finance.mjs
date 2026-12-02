/* ---------- FEWA system: Manage Finance ----------
   Fee structure, charges, payments, receipts, statements and balances. Everything is checked and calculated here on
   the server; the pages only ask. Money rows are never deleted: a mistake is reversed ("voided") with a reason, and
   every row records who made it and when. Receipt numbers (REC-00001, ...) are given by the server.

   API (all under /api/finance, staff unless noted; rights are the Role Operations rights, checked here too)
     GET    summary                          totals for the overview                      finance.view
     GET    find?q=                          students by AdmNo or name                    finance.view
     GET    payments?from&to&method&q        the payments register                        finance.view
     GET    balances?course=                 what each student owes / has paid            finance.view
     GET    student/:id                      one student's statement                      finance.view
     GET    my-statement                     the logged-in student's own statement        student
     POST   payment                          record a payment (receipt number given)      finance.add (up to the role's Auth Limit)
     POST   payment/:id/void                 reverse a payment, with a reason             finance.void
     POST   charge                           charge a student (negative = waiver)         finance.add (waiver: finance.edit)
     POST   charge/:id/void                  reverse a charge, with a reason              finance.void
     GET    fee-structure                    the fee items of every course and term       finance.view
     POST   fee-structure                    add a fee item                               finance.edit
     PUT    fee-structure/:id                change a fee item's name or amount           finance.edit
     DELETE fee-structure/:id                remove a fee item (charges already posted stay)  finance.edit
     POST   fee-structure-copy               copy a term's fee items to another term      finance.edit
     POST   post-fees                        charge the fee structure to the students     finance.add (preview: true only counts) */
import { randomBytes } from 'node:crypto';
import { DEFAULT_CONTROLS, globalControls } from './server/global-settings/global-settings.mjs';
import { allocate, allocationOfReceipt, explainBalance, feeReport, invoiceByNo, prepareReminders, reportChoices, reprocessReceipts,
    saveAllocation, sendReminders, structureForStudents } from './server/finance/fee-reports.mjs';

let getPool, T, send, readBody, staffCan, mirrorChanged, SMALL_BODY_BYTES;

export function initFinance(from) {
    ({ getPool, T, send, readBody, staffCan, mirrorChanged, SMALL_BODY_BYTES } = from);
}

/* Automatic billing (Global Settings FINANCE_AUTO_BILLING_ENABLED): every hour, each Semester Schedule period that has started
   (accounts start date, else start date), has not ended and is not CLOSED is billed to its course (and batch) by postFees,
   which never bills a fee twice. Off by default. */
export function startAutoBilling(reportError = () => { }) {
    const run = async () => {
        if (!getPool() || !(await financeControls()).autoBilling) return;
        const now = today();
        const { rows } = await getPool().query(`SELECT DISTINCT course, coalesce(batch, '') AS batch, period FROM academics.period_schedules
            WHERE coalesce(trim(course), '') <> '' AND coalesce(trim(period), '') <> '' AND upper(coalesce(accounts_status, 'OPEN')) <> 'CLOSED'
              AND coalesce(accounts_start_date, start_date) <= $1::date AND coalesce(accounts_end_date, end_date, $1::date) >= $1::date`, [now]);
        const system = { kind: 'staff', admin: true, account: { username: 'System (automatic billing)' } };
        let charges = 0;
        for (const r of rows) charges += (await postFees(system, { term: r.period, course: r.course, batch: r.batch })).charges;
        if (charges) { mirrorChanged(['charges']); console.log(new Date().toLocaleString(), `Automatic billing: ${charges} fee(s) billed.`); }
    };
    const safe = () => run().catch(err => { console.log(new Date().toLocaleString(), 'Automatic billing failed:', err.message); reportError(err); });
    setTimeout(safe, 90 * 1000).unref();
    setInterval(safe, 60 * 60 * 1000).unref();
}

// The filters of the year / course reports and of the reminders (Payments > Report, Send)
const reportFilters = q => ({
    course: String(q.get('course') || '').trim(), year: Number(q.get('year')) || 0, intake: String(q.get('intake') || '').trim(),
    batch: String(q.get('batch') || '').trim(), studentType: String(q.get('studentType') || '').trim(), period: String(q.get('period') || '').trim(), feeType: String(q.get('feeType') || '').trim(),
    students: ['active', 'inactive', 'all'].includes(q.get('students')) ? q.get('students') : 'active',
    studentId: String(q.get('studentId') || '').trim(), list: String(q.get('list') || '').trim(),
    percent: Number(q.get('percent')) || 0, balanceOnly: q.get('balanceOnly') === '1'
});

// Global Settings for Manage Finance (owner, 2026-12-01): FINANCE_RECEIPT_BACKDATE_DAYS, FINANCE_MAX_RECEIPT_AMOUNT,
// FINANCE_DEPOSIT_ACCOUNT_REQUIRED, FINANCE_PROSPECT_RECEIPTING_ENABLED, FINANCE_CASH_BASIS_ENABLED,
// FINANCE_MANUAL_ALLOCATION_ENABLED, FINANCE_FEE_REMINDERS_ENABLED (the page reads them from GET /finance/controls)
async function financeControls() {
    const c = await globalControls().catch(() => DEFAULT_CONTROLS);
    const on = key => c[key] !== false;
    return { receiptBackdateDays: Number(c.receiptBackdateDays) || 0, maxReceiptAmount: Number(c.maxReceiptAmount) || 0,
        depositRequired: on('depositRequired'), prospectReceipting: on('prospectReceipting'), cashBasis: on('cashBasis'),
        manualAllocation: on('manualAllocation'), feeReminders: on('feeReminders'),
        lockBefore: /^\d{4}-\d{2}-\d{2}$/.test(String(c.lockBefore || '')) ? c.lockBefore : '', reversalDays: Number(c.reversalDays) || 0,
        creditNoteLimit: Number(c.creditNoteLimit) || 0, autoBilling: c.autoBilling === true, yearlyReceiptNo: c.yearlyReceiptNo === true,
        overpayment: on('overpayment') };
}
// Closed books: before FINANCE_LOCK_BEFORE_DATE, or a period whose accounts status is CLOSED in the Semester Schedule
async function closedProblem(db, { date = '', term = '', course = '', batch = '' } = {}) {
    const c = await financeControls();
    if (c.lockBefore && date && String(date).slice(0, 10) < c.lockBefore) {
        return `The books are closed before ${c.lockBefore.split('-').reverse().join('/')} (Global Settings FINANCE_LOCK_BEFORE_DATE).`;
    }
    if (term && course) {
        const { rows } = await db.query(`SELECT 1 FROM academics.period_schedules WHERE upper(coalesce(accounts_status, 'OPEN')) = 'CLOSED'
            AND lower(trim(period)) = lower(trim($1)) AND lower(trim(course)) = lower(trim($2))
            AND (coalesce(batch, '') = '' OR lower(trim(batch)) = lower(trim($3))) LIMIT 1`, [term, course, batch || '']).catch(() => ({ rows: [] }));
        if (rows.length) return `${term} of ${course} is closed for accounts (Semester Schedule, accounts status CLOSED).`;
    }
    return '';
}
// A credit (credit note, waiver, bursary, discount) above FINANCE_CREDIT_NOTE_LIMIT needs an administrator
async function creditLimitProblem(session, amount) {
    const limit = (await financeControls()).creditNoteLimit;
    return limit && Math.abs(amount) > limit && !(await staffCan(session, 'finance.bigcredit'))
        ? `A credit of more than KES ${limit.toLocaleString('en-US')} needs the right Give Credits Above the Limit (Global Settings FINANCE_CREDIT_NOTE_LIMIT).` : '';
}
const daysBefore = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

const DEFAULT_METHODS = [{ code: 'MPESA', name: 'M-Pesa', needsReference: true }, { code: 'BANK', name: 'Bank Deposit / EFT', needsReference: true },
    { code: 'CASH', name: 'Cash', needsReference: false }, { code: 'CHEQUE', name: 'Cheque', needsReference: true }];

/* How fees can be paid: the active Payment Methods of Fee Setup (finance.payment_methods); the four usual ones until
   Fee Setup has any. The code kept on a payment is the code of the method (letters and digits only), so the older
   payments (MPESA, BANK, CASH, CHEQUE) keep working. */
async function paymentMethods(db) {
    const { rows } = await db.query(`SELECT name, code, needs_reference AS "needsReference" FROM ${T('payment_methods')}
        WHERE coalesce(trim(name), '') <> '' AND upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE' ORDER BY name`);
    if (!rows.length) return DEFAULT_METHODS;
    const alias = { BANKDEPOSIT: 'BANK', BANKDEPOSITEFT: 'BANK', MPESAPAYBILL: 'MPESA' };
    return rows.map(r => {
        let code = String(r.code || r.name).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30);
        code = alias[code] || code;
        const need = String(r.needsReference || '').toUpperCase();
        return { code, name: r.name.trim(), needsReference: need ? need.startsWith('Y') : code !== 'CASH' };
    });
}
const MAX_AMOUNT = 10000000;
// (View Finance Reports may read too: Reports > Finance Reports are made from these figures)
const READ = ['finance.view', 'finance.add', 'finance.edit', 'reports.finance'];

const problem = (message, status = 400) => Object.assign(new Error(message), { status });
const forbidden = () => problem('You are not allowed to do this. Please log in again.', 403);
const newId = prefix => prefix + '-' + Date.now().toString(36) + randomBytes(4).toString('hex');
const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isDate = text => /^\d{4}-\d{2}-\d{2}$/.test(text) && !isNaN(new Date(text));
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' }); // YYYY-MM-DD in Kenya
const nameOf = s => [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' ');

function money(value) {
    const n = Number(value);
    if (value === '' || value == null || !Number.isFinite(n)) throw problem('Enter a valid amount.');
    return round2(n);
}

function text(value, label, { max = 200, required = false } = {}) {
    const s = String(value ?? '').trim();
    if (required && !s) throw problem(`${label} is required.`);
    if (s.length > max) throw problem(`${label} is too long.`);
    return s;
}

async function need(session, ...rights) {
    if (session.kind !== 'staff' || !await staffCan(session, ...rights)) throw forbidden();
}

// The most one payment may be for, by this person's role (Role Operations > "Record Fee Payments" Auth Limit); null = no limit
async function authLimit(session) {
    if (session.admin) return null;
    const { rows } = await getPool().query(`SELECT rights FROM ${T('role_operations')} WHERE role = $1`, [session.account.jobTitle || '']);
    const limit = Number(rows[0] && rows[0].rights && rows[0].rights.limits && rows[0].rights.limits['finance.add']);
    return limit > 0 ? limit : null;
}

async function studentOf(db, id) {
    const { rows } = await db.query(`SELECT id, adm_no, first_name, middle_name, last_name, admission_course, active_student, "group"
        FROM ${T('students')} WHERE id = $1`, [String(id || '')]);
    if (!rows.length) throw problem('That student was not found.', 404);
    return rows[0];
}

/* ---------- Statements and balances ---------- */
async function statement(db, studentId, forStudent = false) {
    const student = await studentOf(db, studentId);
    // A student sees only what stands; staff also see what was reversed, and by whom
    const hide = forStudent ? ' AND NOT voided' : '';
    const [charges, payments] = await Promise.all([
        db.query(`SELECT id, term, description, amount::float8 AS amount, source, voided, void_reason AS "voidReason",
                created_at AS "createdAt", created_by AS "createdBy"
            FROM ${T('charges')} WHERE student_id = $1${hide} ORDER BY created_at, id`, [student.id]),
        db.query(`SELECT id, receipt_no AS "receiptNo", amount::float8 AS amount, method, reference, paid_on AS "paidOn", term, note,
                deposit_to AS "depositTo", paid_by AS "paidBy", bank_charges::float8 AS "bankCharges",
                coalesce(receipting_model, 'ACCRUAL') AS "receiptingModel", income_fee AS "incomeFee",
                voided, void_reason AS "voidReason", created_at AS "createdAt", created_by AS "createdBy"
            FROM ${T('payments')} WHERE student_id = $1${hide} ORDER BY paid_on, created_at, id`, [student.id])]);
    const sum = list => round2(list.filter(r => !r.voided).reduce((total, r) => total + r.amount, 0));
    const charged = sum(charges.rows);
    // Cash Basis receipts are income for one fee, not against the fees: listed, but not taken off the balance
    const paid = sum(payments.rows.filter(p => p.receiptingModel !== 'CASH'));
    const cashBasis = sum(payments.rows.filter(p => p.receiptingModel === 'CASH'));
    // (the receipts printed by a student say who served them: the staff member's name, not their login)
    if (forStudent && payments.rows.length) {
        const users = [...new Set(payments.rows.map(p => p.createdBy).filter(Boolean))];
        const { rows: staffRows } = await db.query(`SELECT username, concat_ws(' ', first_name, last_name) AS name FROM ${T('staff')} WHERE username = ANY($1::text[])`, [users]);
        const names = new Map(staffRows.map(s => [s.username, s.name.trim()]));
        payments.rows.forEach(p => { p.servedBy = names.get(p.createdBy) || 'Accounts Office'; });
    }
    const strip = rows => forStudent ? rows.map(({ createdBy, voidReason, ...rest }) => rest) : rows;
    return {
        student: { id: student.id, admNo: student.adm_no, name: nameOf(student), course: student.admission_course,
            batch: student.group || '', active: student.active_student !== 'no' },
        // Who may pay for the student (Receipt > More options > Fee Paid By): the parents / guardian / emergency contact
        ...(forStudent ? {} : { payers: await payersOf(db, 'students', student.id) }),
        charges: strip(charges.rows), payments: strip(payments.rows),
        charged, paid, cashBasis, balance: round2(charged - paid) // positive: the student owes; negative: paid in advance
    };
}

// The people on a student's (or an applicant's) record who may pay their fees, as "Name (Relationship)"
async function payersOf(db, table, id) {
    const cols = table === 'students'
        ? `father_first_name, father_last_name, mother_first_name, mother_last_name, guardian_first_name, guardian_last_name,
           emergency_name, emergency_relationship`
        : `father_first_name, father_middle_name, father_last_name, mother_first_name, mother_middle_name, mother_last_name`;
    const { rows: [r] } = await db.query(`SELECT ${cols} FROM ${T(table)} WHERE id = $1`, [id]);
    if (!r) return [];
    const name = (...parts) => parts.filter(Boolean).join(' ').trim();
    const list = table === 'students'
        ? [[name(r.father_first_name, r.father_last_name), 'Father'], [name(r.mother_first_name, r.mother_last_name), 'Mother'],
            [name(r.guardian_first_name, r.guardian_last_name), 'Guardian'], [String(r.emergency_name || '').trim(), r.emergency_relationship || 'Emergency contact']]
        // an application's two contacts (their relationship is in the record's extra fields; shown simply as contacts)
        : [[name(r.father_first_name, r.father_middle_name, r.father_last_name), 'First contact'],
            [name(r.mother_first_name, r.mother_middle_name, r.mother_last_name), 'Second contact']];
    const seen = new Set();
    return list.filter(([n]) => n).map(([n, rel]) => `${n} (${String(rel).trim()})`)
        .filter(v => { const k = v.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Every student who has a charge or a payment, with what they owe (most owing first)
async function balances(db, course) {
    const { rows } = await db.query(`SELECT s.id, s.adm_no AS "admNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) AS name,
            s.admission_course AS course, s.active_student AS "activeStudent",
            coalesce(c.charged, 0)::float8 AS charged, coalesce(p.paid, 0)::float8 AS paid,
            (coalesce(c.charged, 0) - coalesce(p.paid, 0))::float8 AS balance
        FROM ${T('students')} s
        LEFT JOIN (SELECT student_id, sum(amount) AS charged FROM ${T('charges')} WHERE NOT voided GROUP BY student_id) c ON c.student_id = s.id
        LEFT JOIN (SELECT student_id, sum(amount) AS paid FROM ${T('payments')} WHERE NOT voided
            AND coalesce(receipting_model, 'ACCRUAL') <> 'CASH' GROUP BY student_id) p ON p.student_id = s.id
        WHERE (c.student_id IS NOT NULL OR p.student_id IS NOT NULL) AND ($1 = '' OR lower(s.admission_course) = lower($1))
        ORDER BY balance DESC, name LIMIT 5000`, [course]);
    return rows.map(r => ({ ...r, charged: round2(r.charged), paid: round2(r.paid), balance: round2(r.balance) }));
}

async function summary(db) {
    const now = today();
    const [totals, owing] = await Promise.all([
        db.query(`SELECT
                (SELECT coalesce(sum(amount), 0)::float8 FROM ${T('payments')} WHERE NOT voided) AS collected,
                (SELECT coalesce(sum(amount), 0)::float8 FROM ${T('charges')} WHERE NOT voided) AS charged,
                (SELECT coalesce(sum(amount), 0)::float8 FROM ${T('payments')} WHERE NOT voided AND paid_on = $1) AS today,
                (SELECT coalesce(sum(amount), 0)::float8 FROM ${T('payments')} WHERE NOT voided AND paid_on >= $2) AS month,
                (SELECT count(*)::int FROM ${T('payments')} WHERE NOT voided AND paid_on = $1) AS "receiptsToday"`, [now, now.slice(0, 8) + '01']),
        balances(db, '')]);
    const t = totals.rows[0];
    return {
        collected: round2(t.collected), charged: round2(t.charged), today: round2(t.today), month: round2(t.month),
        receiptsToday: t.receiptsToday,
        // What students owe: only the ones who owe (a student who paid in advance does not reduce it)
        outstanding: round2(owing.filter(b => b.balance > 0).reduce((total, b) => total + b.balance, 0)),
        owing: owing.filter(b => b.balance > 0).length
    };
}

/* ---------- Payments dashboard (Manage Finance > Payments > Dashboard): what came in between two dates ---------- */
async function dashboard(db, query) {
    const now = today();
    const from = isDate(String(query.get('from'))) ? query.get('from') : now.slice(0, 8) + '01';
    const to = isDate(String(query.get('to'))) ? query.get('to') : now;
    if (from > to) throw problem('The From date is after the To date.');
    const range = `NOT voided AND paid_on BETWEEN $1 AND $2`;
    const p = T('payments');
    const [totals, byMethod, byDeposit, byCourse, byDay, byStaff, s] = await Promise.all([
        db.query(`SELECT coalesce(sum(amount), 0)::float8 AS collected, count(*)::int AS receipts,
                coalesce(sum(bank_charges), 0)::float8 AS "bankCharges",
                coalesce(sum(amount) FILTER (WHERE payer_type = 'prospect'), 0)::float8 AS prospects,
                count(*) FILTER (WHERE payer_type = 'prospect')::int AS "prospectReceipts",
                count(DISTINCT student_id)::int AS payers
            FROM ${p} WHERE ${range}`, [from, to]),
        db.query(`SELECT method AS key, sum(amount)::float8 AS total, count(*)::int AS n FROM ${p} WHERE ${range} GROUP BY method ORDER BY total DESC`, [from, to]),
        db.query(`SELECT coalesce(nullif(deposit_to, ''), 'Not given') AS key, sum(amount)::float8 AS total, count(*)::int AS n FROM ${p} WHERE ${range}
            GROUP BY 1 ORDER BY total DESC`, [from, to]),
        db.query(`SELECT CASE WHEN x.payer_type = 'prospect' THEN 'Prospects (not yet admitted)' ELSE coalesce(nullif(s.admission_course, ''), 'No course') END AS key,
                sum(x.amount)::float8 AS total, count(*)::int AS n
            FROM ${p} x LEFT JOIN ${T('students')} s ON s.id = x.student_id WHERE NOT x.voided AND x.paid_on BETWEEN $1 AND $2
            GROUP BY 1 ORDER BY total DESC`, [from, to]),
        db.query(`SELECT paid_on::text AS key, sum(amount)::float8 AS total, count(*)::int AS n FROM ${p} WHERE ${range} GROUP BY paid_on ORDER BY paid_on`, [from, to]),
        db.query(`SELECT coalesce(created_by, '') AS key, sum(amount)::float8 AS total, count(*)::int AS n FROM ${p} WHERE ${range}
            GROUP BY 1 ORDER BY total DESC LIMIT 10`, [from, to]),
        summary(db)]);
    const owing = (await balances(db, '')).filter(b => b.balance > 0).slice(0, 10);
    const list = r => r.rows.map(x => ({ key: x.key, total: round2(x.total), n: x.n }));
    const t = totals.rows[0];
    return {
        from, to, collected: round2(t.collected), receipts: t.receipts, bankCharges: round2(t.bankCharges), payers: t.payers,
        prospects: round2(t.prospects), prospectReceipts: t.prospectReceipts,
        today: s.today, receiptsToday: s.receiptsToday, month: s.month, outstanding: s.outstanding, owing: s.owing, charged: s.charged, collectedAll: s.collected,
        byMethod: list(byMethod), byDeposit: list(byDeposit), byCourse: list(byCourse), byDay: list(byDay), byStaff: list(byStaff),
        topOwing: owing.map(b => ({ id: b.id, admNo: b.admNo, name: b.name, course: b.course, balance: b.balance }))
    };
}

/* ---------- Upload receipts from Excel: each row is recorded as one payment (as if typed on the Receipt tab) ----------
   rows: [{ line, admNo, amount, paidOn, method (name or code), reference, depositTo, term, note, paidBy, bankCharges }]
   Returns one result per row: { line, ok, text }. A row with a problem is skipped; the others are recorded. */
async function uploadPayments(session, body) {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) throw problem('The file has no rows to upload.');
    if (rows.length > 500) throw problem('Upload at most 500 receipts at a time.');
    const db = getPool();
    const methods = await paymentMethods(db);
    const results = [];
    for (const r of rows) {
        const line = Number(r.line) || 0;
        try {
            const admNo = text(r.admNo, 'AdmNo', { required: true, max: 60 });
            const { rows: found } = await db.query(`SELECT id FROM ${T('students')} WHERE lower(trim(adm_no)) = lower(trim($1)) LIMIT 2`, [admNo]);
            if (found.length !== 1) throw problem(`No student with AdmNo ${admNo}.`);
            const name = String(r.method || '').trim().replace(/\s+/g, ' ').toLowerCase();
            const how = methods.find(m => m.name.toLowerCase() === name || m.code.toLowerCase() === name.replace(/[^a-z0-9]/g, ''));
            if (!how) throw problem(`Payment method "${r.method}" is not one of: ${methods.map(m => m.name).join(', ')}.`);
            const payment = await recordPayment(session, { ...r, studentId: found[0].id, method: how.code, payerType: 'student' });
            results.push({ line, ok: true, text: `Recorded: receipt ${payment.receiptNo}`, receiptNo: payment.receiptNo });
        } catch (err) {
            if (!err.status) throw err;
            results.push({ line, ok: false, text: err.message });
        }
    }
    return { results, recorded: results.filter(r => r.ok).length };
}

/* ---------- Receipting: prospects, deposit accounts ---------- */
const CASH_OFFICE = 'CASH OFFICE (not banked)';
const PAYMENT_COLUMNS = `id, receipt_no AS "receiptNo", student_id AS "studentId", adm_no AS "admNo", student_name AS "studentName",
    amount::float8 AS amount, method, reference, paid_on AS "paidOn", term, note, deposit_to AS "depositTo", paid_by AS "paidBy",
    coalesce(receipting_model, 'ACCRUAL') AS "receiptingModel", income_fee AS "incomeFee",
    bank_charges::float8 AS "bankCharges", coalesce(payer_type, 'student') AS "payerType", application_id AS "applicationId",
    voided, void_reason AS "voidReason", created_at AS "createdAt", created_by AS "createdBy"`;

// Where money can be deposited: the active Bank Accounts of Fee Setup ("KCB - 1234567", as Fee Setup names them) and the cash office
async function depositChoices(db) {
    const { rows } = await db.query(`SELECT bank_name AS "bankName", account_number AS "accountNumber", coalesce(school, '') AS school
        FROM ${T('bank_accounts')} WHERE upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE' AND coalesce(trim(bank_name), '') <> '' ORDER BY bank_name`);
    return [...rows.map(r => ({ label: [r.bankName, r.accountNumber].filter(Boolean).join(' - '), school: r.school })), { label: CASH_OFFICE, school: '' }];
}

const applicationName = a => [a.first_name, a.middle_name, a.last_name].filter(Boolean).join(' ');

// A prospect (an online applicant not yet admitted or rejected) who can pay before admission
async function prospectOf(db, id) {
    const { rows } = await db.query(`SELECT id, reference, first_name, middle_name, last_name, status, student_id,
            coalesce(admission_course, class_applied) AS course FROM ${T('applications')} WHERE id = $1`, [String(id || '')]);
    if (!rows.length) throw problem('That prospect was not found.', 404);
    const a = rows[0];
    if (/^rejected$/i.test(a.status || '')) throw problem('That application was rejected: no payment can be received for it.');
    if (a.student_id) throw problem('That prospect has been admitted already: choose Student Receipting and find the student.');
    return a;
}

/* A prospect's payment is kept under the application until they are admitted; then it moves to the student (checked now and
   then, so it does not matter how or where the admission was done). */
let lastLink = 0;
async function linkAdmittedProspects(db) {
    if (Date.now() - lastLink < 10000) return;
    lastLink = Date.now();
    const { rowCount } = await db.query(`UPDATE ${T('payments')} p SET student_id = s.id, adm_no = s.adm_no, payer_type = 'student'
        FROM ${T('applications')} a JOIN ${T('students')} s ON s.id = a.student_id
        WHERE p.application_id = a.id AND p.student_id IS DISTINCT FROM s.id`);
    if (rowCount) mirrorChanged(['payments']);
}

// REC-00001, REC-00002 ...; with Global Settings FINANCE_RECEIPT_NUMBER_YEARLY: REC/2026/00001, starting again each year
async function nextReceiptNo(db) {
    if ((await financeControls()).yearlyReceiptNo) {
        const year = today().slice(0, 4);
        const { rows: [{ n }] } = await db.query(`SELECT coalesce(max(substring(receipt_no FROM '^REC/' || $1 || '/([0-9]+)$')::int), 0) + 1 AS n FROM ${T('payments')}`, [year]);
        return `REC/${year}/` + String(n).padStart(5, '0');
    }
    const { rows: [{ n }] } = await db.query(`SELECT coalesce(max(substring(receipt_no FROM '^REC-([0-9]+)$')::int), 0) + 1 AS n FROM ${T('payments')}`);
    return 'REC-' + String(n).padStart(5, '0');
}

/* ---------- Payments ---------- */
async function recordPayment(session, body) {
    const db = getPool();
    const amount = money(body.amount);
    if (amount <= 0) throw problem('The amount must be more than zero.');
    if (amount > MAX_AMOUNT) throw problem('That amount is too large. Check it and try again.');
    const limit = await authLimit(session);
    if (limit && amount > limit) {
        throw problem(`This amount is above your limit of KES ${limit.toLocaleString('en-US')}. Ask an administrator to record it.`, 403);
    }
    const method = text(body.method, 'The payment method').toUpperCase();
    const how = (await paymentMethods(getPool())).find(m => m.code === method);
    if (!how) throw problem('Choose how the payment was made.');
    const reference = text(body.reference, 'The reference', { max: 60 }).toUpperCase();
    if (how.needsReference && !reference) throw problem('Enter the transaction code / reference number.');
    const paidOn = String(body.paidOn || today());
    if (!isDate(paidOn)) throw problem('The payment date is not valid.');
    if (paidOn > today()) throw problem('The payment date cannot be in the future.');
    const controls = await financeControls();
    if (controls.receiptBackdateDays && paidOn < daysBefore(today(), controls.receiptBackdateDays) && !(await staffCan(session, 'finance.backdate'))) {
        throw problem(`The payment date can be at most ${controls.receiptBackdateDays} day${controls.receiptBackdateDays === 1 ? '' : 's'} back without the right Backdate Receipts Beyond the Limit (Global Settings FINANCE_RECEIPT_BACKDATE_DAYS).`);
    }
    if (controls.maxReceiptAmount && amount > controls.maxReceiptAmount) {
        throw problem(`One receipt can be at most KES ${controls.maxReceiptAmount.toLocaleString('en-US')} (Global Settings FINANCE_MAX_RECEIPT_AMOUNT).`);
    }
    const term = text(body.term, 'The semester', { max: 100 });
    const note = text(body.note, 'The narration', { max: 300 });
    const paidBy = text(body.paidBy, 'Fee paid by', { max: 100 });
    const bankCharges = body.bankCharges === '' || body.bankCharges == null ? null : money(body.bankCharges);
    if (bankCharges !== null && (bankCharges < 0 || bankCharges > amount)) throw problem('Bank charges must be from 0 up to the amount paid.');
    // Deposit to: one of the bank accounts of Fee Setup or the cash office (required once Fee Setup has bank accounts)
    const deposits = await depositChoices(db);
    const depositText = text(body.depositTo, 'Deposit to', { max: 200 });
    const depositTo = depositText && deposits.find(d => d.label.replace(/\s+/g, ' ').toLowerCase() === depositText.replace(/\s+/g, ' ').toLowerCase());
    if (depositText && !depositTo) throw problem(`Deposit to "${depositText}" is not one of the bank accounts in Fee Setup > Bank Accounts.`);
    if (!depositTo && deposits.length > 1 && controls.depositRequired) throw problem('Choose the bank account the money was deposited to (Deposit to).');
    // Receipting model: Accrual (clears the student's fees) or Cash (income for one Fee Type, not against the fees)
    const model = String(body.receiptingModel || 'ACCRUAL').toUpperCase() === 'CASH' ? 'CASH' : 'ACCRUAL';
    if (model === 'CASH' && !controls.cashBasis) throw problem('Cash Basis receipting is switched off (Global Settings FINANCE_CASH_BASIS_ENABLED).');
    let incomeFee = '';
    if (model === 'CASH') {
        const wanted = text(body.incomeFee, 'The fee', { max: 100 });
        if (!wanted) throw problem('Cash Basis: choose the fee the money is income for.');
        const types = await feeTypeNames(db, '');
        incomeFee = types.length ? (types.find(f => f.name.trim().toLowerCase() === wanted.toLowerCase()) || {}).name || '' : wanted;
        if (!incomeFee) throw problem(`"${wanted}" is not an active Fee Type (Manage Finance > Fee Setup > Fee Types).`);
        incomeFee = incomeFee.trim();
    }
    // Student Receipting or Prospect Receipting (an applicant who pays before admission)
    const prospect = body.payerType === 'prospect';
    if (prospect && !controls.prospectReceipting) throw problem('Prospect Receipting is switched off (Global Settings FINANCE_PROSPECT_RECEIPTING_ENABLED).');
    if (prospect) await need(session, 'finance.prospect');
    let payer;
    if (prospect) {
        const a = await prospectOf(db, body.applicationId);
        payer = { id: a.id, admNo: a.reference || '', name: applicationName(a), type: 'prospect', applicationId: a.id };
    } else {
        const student = await studentOf(db, body.studentId);
        payer = { id: student.id, admNo: student.adm_no, name: nameOf(student), type: 'student', applicationId: null };
        // Global Settings FINANCE_OVERPAYMENT_ALLOWED NO: no more than the student owes (Cash Basis is not a fee payment)
        if (!controls.overpayment && model !== 'CASH') {
            const owed = Math.max(0, (await statement(db, student.id)).balance);
            if (amount > owed) throw problem(`${nameOf(student)} owes KES ${owed.toLocaleString('en-US')}: a larger receipt is not allowed (Global Settings FINANCE_OVERPAYMENT_ALLOWED).`);
        }
        const closed = await closedProblem(db, { date: paidOn, term, course: student.admission_course, batch: student.group });
        if (closed) throw problem(closed);
    }
    if (prospect) { const closed = await closedProblem(db, { date: paidOn }); if (closed) throw problem(closed); }

    for (let attempt = 0; ; attempt++) {
        // The next receipt number; two payments at the same moment collide on the unique number, and the second tries again
        const receiptNo = await nextReceiptNo(db);
        try {
            const { rows } = await db.query(`INSERT INTO ${T('payments')} (id, receipt_no, student_id, adm_no, student_name, amount, method,
                    reference, paid_on, term, note, created_by, deposit_to, paid_by, bank_charges, payer_type, application_id,
                    receipting_model, income_fee)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
                RETURNING ${PAYMENT_COLUMNS}`,
                [newId('pay'), receiptNo, payer.id, payer.admNo, payer.name, amount, method, reference || null, paidOn,
                    term || null, note || null, session.account.username, depositTo ? depositTo.label : null, paidBy || null, bankCharges,
                    payer.type, payer.applicationId, model, incomeFee || null]);
            return rows[0];
        } catch (err) {
            if (err.code !== '23505') throw err;
            if (err.constraint === 'payments_reference') throw problem(`A payment with the reference ${reference} was already recorded.`, 409);
            if (attempt >= 4) throw err;
        }
    }
}

async function paymentsRegister(query, session) {
    const where = ['true'];
    const params = [];
    const add = (sql, value) => { params.push(value); where.push(sql.replace('?', '$' + params.length)); };
    if (query.get('from')) {
        if (!isDate(query.get('from'))) throw problem('The From date is not valid.');
        add('paid_on >= ?', query.get('from'));
    }
    if (query.get('to')) {
        if (!isDate(query.get('to'))) throw problem('The To date is not valid.');
        add('paid_on <= ?', query.get('to'));
    }
    if (/^[A-Z0-9]{1,30}$/.test(String(query.get('method')))) add('method = ?', query.get('method'));
    const q = String(query.get('q') || '').trim().toLowerCase();
    if (q) add(`position(? in lower(concat_ws(' ', adm_no, student_name, reference, receipt_no))) > 0`, q);
    if (query.get('voided') !== 'yes') where.push('NOT voided');
    // Your last receipts (Receipt tab): the ones recorded by the person asking
    if (query.get('mine') === '1') add('created_by = ?', session.account.username);
    if (query.get('payer') === 'prospect') where.push(`payer_type = 'prospect'`);
    const limit = Math.min(1000, Math.max(1, Number(query.get('limit')) || 1000));
    const order = query.get('mine') === '1' ? 'created_at DESC' : 'paid_on DESC, created_at DESC';
    const { rows } = await getPool().query(`SELECT ${PAYMENT_COLUMNS}
        FROM ${T('payments')} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limit}`, params);
    return rows;
}

// Reverses a payment or a charge (kept, marked, with who and why)
async function voidRow(session, table, id, reason) {
    reason = text(reason, 'The reason', { max: 300, required: true });
    if (reason.length < 3) throw problem('Give a reason for reversing it.');
    const { rows: [row] } = await getPool().query(table === 'payments'
        ? `SELECT p.paid_on::text AS date, p.term, s.admission_course AS course, s."group" AS batch, extract(epoch FROM now() - p.created_at) / 86400 AS age
            FROM ${T('payments')} p LEFT JOIN ${T('students')} s ON s.id = p.student_id WHERE p.id = $1`
        : `SELECT to_char(c.created_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD') AS date, c.term, s.admission_course AS course, s."group" AS batch, 0 AS age
            FROM ${T('charges')} c LEFT JOIN ${T('students')} s ON s.id = c.student_id WHERE c.id = $1`, [id]);
    if (row) {
        const closed = await closedProblem(getPool(), row);
        if (closed) throw problem(closed);
        const days = (await financeControls()).reversalDays;
        if (table === 'payments' && days && Number(row.age) > days && !(await staffCan(session, 'finance.oldreversal'))) {
            throw problem(`A receipt can only be reversed within ${days} day${days === 1 ? '' : 's'} of being issued; it needs the right Reverse Old Receipts (Global Settings FINANCE_REVERSAL_DAYS).`);
        }
    }
    const { rowCount } = await getPool().query(`UPDATE ${T(table)} SET voided = true, void_reason = $2, voided_at = now(), voided_by = $3
        WHERE id = $1 AND NOT voided`, [id, reason, session.account.username]);
    if (!rowCount) throw problem('It was not found, or it was already reversed.', 404);
}

/* ---------- Invoice tab (owner's example, 2026-12-01): debit / credit notes, journals, reversing invoices and receipts ----------
   A debit note adds to a student's balance, a credit note reduces it; both are charges (source debit-note / credit-note) with
   the fee (Fee Type, and optionally one of its vote heads), the period, the reason and, from a journal, the effective date. */
async function postNote(session, body) {
    const db = getPool();
    const type = String(body.type || '').toLowerCase().startsWith('c') ? 'credit' : 'debit';
    // separate rights (owner, 2026-12-01): Post Debit Notes / Post Credit Notes
    await need(session, type === 'credit' ? 'finance.credit' : 'finance.debit');
    let student;
    if (body.studentId) student = await studentOf(db, body.studentId);
    else {
        const admNo = text(body.admNo, 'The registration number', { required: true, max: 60 });
        const { rows } = await db.query(`SELECT id FROM ${T('students')} WHERE lower(trim(adm_no)) = lower(trim($1)) LIMIT 2`, [admNo]);
        if (rows.length !== 1) throw problem(`No student with AdmNo ${admNo}.`);
        student = await studentOf(db, rows[0].id);
    }
    const wanted = text(body.feeType, 'The fee type', { required: true, max: 100 });
    const types = await feeTypeNames(db, '');
    const fee = types.length ? (types.find(t => t.name.trim().toLowerCase() === wanted.toLowerCase()) || {}).name : wanted;
    if (!fee) throw problem(`"${wanted}" is not an active Fee Type (Fee Setup > Fee Types).`);
    const sub = text(body.subFee, 'The sub fee type', { max: 100 });
    if (sub) {
        const { rows } = await db.query(`SELECT 1 FROM ${T('vote_heads')} WHERE lower(trim(name)) = lower(trim($1)) AND lower(trim(coalesce(fee_type, ''))) = lower(trim($2))`, [sub, fee]);
        if (!rows.length) throw problem(`"${sub}" is not a vote head of ${fee} (Fee Setup > VoteHeads).`);
    }
    const amount = money(body.amount);
    if (amount <= 0 || amount > MAX_AMOUNT) throw problem('Enter an amount more than zero.');
    const term = text(body.term, 'The period', { max: 100 });
    const reason = text(body.reason, 'The reason', { required: true, max: 300 });
    if (reason.length < 3) throw problem('Say why this note is posted (the reason).');
    const when = String(body.date || '').trim();
    if (when && (!isDate(when) || when > today())) throw problem('The effective date is not valid (it cannot be in the future).');
    if (type === 'credit') { const over = await creditLimitProblem(session, amount); if (over) throw problem(over); }
    const closed = await closedProblem(db, { date: when || today(), term, course: student.admission_course, batch: student.group });
    if (closed) throw problem(closed);
    const { rows } = await db.query(`INSERT INTO ${T('charges')} (id, student_id, adm_no, term, description, amount, source, reason, created_by, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::date::timestamptz, now())) RETURNING id`,
        [newId('chg'), student.id, student.adm_no, term || null, fee.trim() + (sub ? ' - ' + sub : ''), type === 'credit' ? -amount : amount,
            type + '-note', reason, session.account.username, when || null]);
    return { id: rows[0].id, type, amount, student: nameOf(student), admNo: student.adm_no };
}

// An invoice (INV-<AdmNo>-S<n>) reversed: every fee (positive charge) of that student in that semester is reversed
async function reverseInvoice(session, body) {
    const m = String(body.no || '').trim().match(/^INV-(.+)-S(\d{1,2})$/i);
    if (!m) throw problem('An invoice number looks like INV-<AdmNo>-S<semester>, e.g. INV-HD01/001/2026-S1.');
    const reason = text(body.reason, 'The reason', { required: true, max: 300 });
    if (reason.length < 3) throw problem('Give a reason for reversing it.');
    const { rows: [s] } = await getPool().query(`SELECT id FROM ${T('students')} WHERE upper(trim(adm_no)) = upper(trim($1)) LIMIT 1`, [m[1]]);
    if (!s) throw problem(`No student with AdmNo ${m[1]}.`, 404);
    const { rows: [st] } = await getPool().query(`SELECT admission_course AS course, "group" AS batch FROM ${T('students')} WHERE id = $1`, [s.id]);
    const { rows: [first] } = await getPool().query(`SELECT min(to_char(created_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD')) AS date FROM ${T('charges')}
        WHERE student_id = $1 AND upper(coalesce(term, '')) = $2 AND amount > 0 AND NOT voided`, [s.id, 'SEMESTER ' + Number(m[2])]);
    const closed = await closedProblem(getPool(), { date: first && first.date, term: 'SEMESTER ' + Number(m[2]), course: st && st.course, batch: st && st.batch });
    if (closed) throw problem(closed);
    const { rows } = await getPool().query(`UPDATE ${T('charges')} SET voided = true, void_reason = $3, voided_at = now(), voided_by = $4
        WHERE student_id = $1 AND upper(coalesce(term, '')) = $2 AND amount > 0 AND NOT voided RETURNING amount::float8 AS amount`,
        [s.id, 'SEMESTER ' + Number(m[2]), reason, session.account.username]);
    if (!rows.length) throw problem('That invoice has no fees left to reverse (already reversed, or none).', 404);
    return { reversed: rows.length, total: round2(rows.reduce((t, r) => t + r.amount, 0)) };
}

// Reverse many receipts: rows [{ line, receiptNo, reason }]; check = only say what would happen
async function reverseReceipts(session, body) {
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];
    if (!rows.length) throw problem('The file has no rows.');
    const results = [];
    for (const r of rows) {
        const no = String(r.receiptNo || '').trim(), reason = String(r.reason || '').trim();
        const { rows: [p] } = await getPool().query(`SELECT id, receipt_no, student_name, amount::float8 AS amount, voided FROM ${T('payments')} WHERE upper(receipt_no) = upper($1)`, [no]);
        if (!p) { results.push({ line: r.line, ok: false, text: `No receipt ${no}` }); continue; }
        if (p.voided) { results.push({ line: r.line, ok: false, text: `${p.receipt_no} was already reversed` }); continue; }
        if (reason.length < 3) { results.push({ line: r.line, ok: false, text: 'The reason is missing' }); continue; }
        if (!body.check) await voidRow(session, 'payments', p.id, reason);
        results.push({ line: r.line, ok: true, text: `${p.receipt_no} ${p.student_name} KES ${p.amount.toLocaleString('en-US')}: ${body.check ? 'will be reversed' : 'reversed'}` });
    }
    return { results, ok: results.filter(x => x.ok).length, checked: !!body.check };
}

/* ---------- Charges and the fee structure ---------- */
async function addCharge(session, body) {
    const amount = money(body.amount);
    if (amount === 0) throw problem('The amount cannot be zero.');
    if (Math.abs(amount) > MAX_AMOUNT) throw problem('That amount is too large. Check it and try again.');
    // A waiver or bursary (a negative charge) is a decision for those who manage the fees
    if (amount < 0) await need(session, 'finance.waiver');
    const student = await studentOf(getPool(), body.studentId);
    const description = text(body.description, 'The description', { required: true });
    const term = text(body.term, 'The semester', { max: 100 });
    if (amount < 0) { const over = await creditLimitProblem(session, amount); if (over) throw problem(over); }
    const closed = await closedProblem(getPool(), { date: today(), term, course: student.admission_course, batch: student.group });
    if (closed) throw problem(closed);
    const { rows } = await getPool().query(`INSERT INTO ${T('charges')} (id, student_id, adm_no, term, description, amount, source, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7) RETURNING id`,
        [newId('chg'), student.id, student.adm_no, term || null, description, amount, session.account.username]);
    return { id: rows[0].id };
}

async function feeItemFields(body) {
    const amount = money(body.amount);
    if (amount < 0 || amount > MAX_AMOUNT) throw problem('Enter an amount between 0 and 10,000,000.');
    return { item: text(body.item, 'The fee item', { required: true, max: 100 }), amount };
}

/* The Fee Types of Fee Setup (finance.fee_types) are the list fee items are taken from: the active ones of a course
   (a Fee Type with no course applies to all courses), in the order of their priority. */
async function feeTypeNames(db, course) {
    const { rows } = await db.query(`SELECT fee_name AS name, coalesce(trim(applies_to), '') AS "appliesTo" FROM ${T('fee_types')}
        WHERE coalesce(trim(fee_name), '') <> '' AND upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE'
        ORDER BY priority NULLS LAST, fee_name`);
    const mine = String(course || '').trim().toLowerCase();
    return rows.filter(r => !r.appliesTo || !mine || r.appliesTo.toLowerCase() === mine);
}

// Once Fee Types exist, a fee item must be one of them (so Fee Setup and the fee structure are one list); returns its name
async function asFeeType(course, item) {
    const { rows: [any] } = await getPool().query(`SELECT count(*)::int AS n FROM ${T('fee_types')} WHERE coalesce(trim(fee_name), '') <> ''`);
    if (!any.n) return item;
    const match = (await feeTypeNames(getPool(), course)).find(f => f.name.trim().toLowerCase() === item.toLowerCase());
    if (!match) throw problem(`"${item}" is not an active Fee Type for ${course}. Add it in Manage Finance > Fee Setup > Fee Types first.`);
    return match.name.trim();
}

/* Discounts of Fee Setup (Discount Amounts: a discount type, for a course / fee / semester, as a percent or an amount) that
   can be given to one student. Staff choose which to give: nothing is taken off by itself. The percent is of what the student
   was charged for that fee in that semester (all fees when the discount has no fee); a Fee Type marked not Discount Eligible
   is left out. A given discount is a waiver (a negative charge) named "Discount: <type> (<fee>)", so it is on the statement,
   can be reversed, and is shown as Given here. */
// The school of a course (Settings > Program Setup > Courses > School); a student has no school of their own
async function schoolOf(db, course) {
    const { rows } = await db.query(`SELECT coalesce(institute, '') AS school FROM ${T('courses')}
        WHERE lower(trim(name)) = lower(trim($1)) OR lower(trim(concat_ws(' ', name, '(' || (extra->>'labelSuffix') || ')'))) = lower(trim($1)) LIMIT 1`, [course || '']);
    return { school: rows[0] ? rows[0].school : '' };
}

/* ---------- Families: brothers and sisters ----------
   Students who share a parent's or guardian's phone number (the last 9 digits) or email address are one family (also
   through each other: A shares a phone with B, B an email with C). The family's active students are numbered by when
   they were admitted (1 = the eldest in the college). Used by family discounts (Fee Setup > Discounts & Surcharges, From /
   To child no.) and by Fee Types "Charge Once Per Family" (only the first child is billed it).
   Returns a Map: student id -> { childNo, size, members: [{ id, admNo, name, childNo }] } for students in a family of 2 or more. */
async function familiesOf(db) {
    const { rows } = await db.query(`SELECT id, adm_no AS "admNo", concat_ws(' ', first_name, middle_name, last_name) AS name, created_at,
            coalesce(active_student, 'yes') <> 'no' AS active, father_phone, mother_phone, guardian_phone, father_email, mother_email, guardian_email
        FROM ${T('students')}`);
    const up = new Map(rows.map(s => [s.id, s.id]));
    const find = x => { while (up.get(x) !== x) { up.set(x, up.get(up.get(x))); x = up.get(x); } return x; };
    const owner = new Map();
    for (const s of rows) {
        const contacts = [s.father_phone, s.mother_phone, s.guardian_phone].map(p => String(p || '').replace(/\D/g, '')).filter(p => p.length >= 9).map(p => 'p' + p.slice(-9))
            .concat([s.father_email, s.mother_email, s.guardian_email].map(e => String(e || '').trim().toLowerCase()).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).map(e => 'e' + e));
        for (const c of new Set(contacts)) {
            if (!owner.has(c)) { owner.set(c, s.id); continue; }
            const a = find(owner.get(c)), b = find(s.id);
            if (a !== b) up.set(b, a);
        }
    }
    const groups = new Map();
    for (const s of rows.filter(r => r.active)) { const k = find(s.id); groups.set(k, [...(groups.get(k) || []), s]); }
    const out = new Map();
    for (const list of groups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.admNo).localeCompare(String(b.admNo)));
        const members = list.map((s, i) => ({ id: s.id, admNo: s.admNo, name: s.name, childNo: i + 1 }));
        for (const m of members) out.set(m.id, { childNo: m.childNo, size: members.length, members });
    }
    return out;
}

async function discountsFor(db, studentId) {
    /* What Fee Setup offers this student, for staff to give one by one on Student Fee:
       - Discount Amounts (a discount type for a school, course, batch / academic year, fee and semester);
       - Discounts & Surcharges: discounts (early payment: until the cut-off date) and surcharges (late payment: after the
         cut-off date, while the student still owes for that semester). Family discounts need brothers and sisters to be
         linked, which the system does not do yet, so they are not offered.
       A Fee Type marked not Discount Eligible gets no discount. A given discount is a waiver (a negative charge)
       "Discount: <name> (<fee>)"; an applied surcharge is a charge "Surcharge: <name> (<fee>)". */
    const student = await studentOf(db, studentId);
    const [{ rows: defs }, { rows: setups }, { rows: charges }, { rows: payments }, { rows: types }, info] = await Promise.all([
        db.query(`SELECT id, discount_type AS "discountType", coalesce(course, '') AS course, coalesce(fee_type, '') AS "feeType", coalesce(period, '') AS period,
                coalesce(school, '') AS school, coalesce(batch, '') AS batch, calculated_as AS "calculatedAs", value::float8 AS value FROM ${T('discount_amounts')} ORDER BY discount_type`),
        db.query(`SELECT id, coalesce(setup_type, kind, '') AS "setupType", upper(coalesce(kind, '')) AS kind, coalesce(name, '') AS name, coalesce(course, '') AS course,
                coalesce(nullif(applies_to, 'ALL FEES'), fee_type, '') AS "feeType", coalesce(period, '') AS period, coalesce(batch, '') AS batch,
                calculated_as AS "calculatedAs", coalesce(value, 0)::float8 AS value, cut_off_date::text AS "cutOff", from_child::int AS "fromChild", to_child::int AS "toChild"
            FROM ${T('discounts_surcharges')} WHERE upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE' ORDER BY name`),
        db.query(`SELECT id, term, description, amount::float8 AS amount, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS "createdAt" FROM ${T('charges')} WHERE student_id = $1 AND NOT voided`, [student.id]),
        db.query(`SELECT id, receipt_no AS "receiptNo", amount::float8 AS amount, paid_on::text AS "paidOn", allocation, coalesce(receipting_model, 'ACCRUAL') AS model
            FROM ${T('payments')} WHERE student_id = $1 AND NOT voided`, [student.id]),
        db.query(`SELECT lower(trim(fee_name)) AS name, upper(coalesce(discount_eligible, '')) AS eligible FROM ${T('fee_types')}`),
        schoolOf(db, student.admission_course)
    ]);
    const same = (a, b) => String(a || '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const noDiscount = new Set(types.filter(t => t.eligible.startsWith('N')).map(t => t.name));
    const now = today();
    // what is still owed in each semester (the allocation of the receipts: oldest fees first, or as shared by hand)
    const owedIn = new Map();
    for (const f of allocate({ charges, payments }).fees) owedIn.set(String(f.term || '').toLowerCase(), round2((owedIn.get(String(f.term || '').toLowerCase()) || 0) + f.balance));
    const fits = d => (!d.course || same(d.course, student.admission_course)) && (!d.batch || same(d.batch, student.group));
    const baseOf = (term, feeType, forDiscount) => round2(charges.filter(c => c.amount > 0 && same(c.term, term) && (!forDiscount || !noDiscount.has(String(c.description).trim().toLowerCase()))
        && (!feeType || same(c.description, feeType))).reduce((s, c) => s + c.amount, 0));
    const termsOf = period => period ? [period] : [...new Set(charges.filter(c => c.amount > 0).map(c => c.term || ''))];
    const out = [];
    let families = null;
    const offer = (key, kind, name, feeType, term, calculatedAs, value, base, note) => {
        const amount = Math.min(kind === 'discount' ? base : Infinity, round2(calculatedAs === 'PERCENT' ? base * value / 100 : value));
        if (!(amount > 0)) return;
        const description = `${kind === 'discount' ? 'Discount' : 'Surcharge'}: ${name} (${feeType || 'all fees'})`;
        out.push({ id: key + '|' + term, kind, discountType: name, feeType, term, calculatedAs, value, base, amount, description, note: note || '',
            given: charges.some(c => (kind === 'discount' ? c.amount < 0 : c.amount > 0) && same(c.term, term) && same(c.description, description)) });
    };
    for (const d of defs) {
        if (!fits(d) || (d.school && info.school && !same(d.school, info.school))) continue;
        if (d.feeType && noDiscount.has(d.feeType.trim().toLowerCase())) continue;
        for (const term of termsOf(d.period)) {
            const base = baseOf(term, d.feeType, true);
            if (base > 0) offer(d.id, 'discount', d.discountType, d.feeType, term, d.calculatedAs, d.value, base);
        }
    }
    for (const d of setups) {
        if (!fits(d)) continue;
        // a family discount: only for the children of a family within From / To child no. (1 = the eldest in the college)
        const family = d.fromChild || /family/i.test(d.setupType);
        let familyNote = '';
        if (family) {
            const fam = (families || (families = await familiesOf(db))).get(student.id);
            if (!fam || fam.childNo < (d.fromChild || 1) || (d.toChild && fam.childNo > d.toChild)) continue;
            familyNote = `child ${fam.childNo} of ${fam.size} in the family`;
        }
        const surcharge = d.kind === 'SURCHARGE' || /surcharge/i.test(d.setupType);
        if (!surcharge && d.feeType && noDiscount.has(d.feeType.trim().toLowerCase())) continue;
        // early payment discount: until the cut-off date; late payment surcharge: after it
        if (d.cutOff && (surcharge ? now <= d.cutOff : now > d.cutOff)) continue;
        for (const term of termsOf(d.period)) {
            if (surcharge && !((owedIn.get(String(term).toLowerCase()) || 0) > 0)) continue;   // nothing owed: no surcharge
            const base = baseOf(term, d.feeType, !surcharge);
            if (base > 0) offer(d.id, surcharge ? 'surcharge' : 'discount', d.name || d.setupType, d.feeType, term, d.calculatedAs, d.value, base,
                [familyNote, d.cutOff ? (surcharge ? 'after ' : 'until ') + d.cutOff.split('-').reverse().join('/') : ''].filter(Boolean).join(', '));
        }
    }
    return out;
}

/* How a student pays: the School Payment Methods of their school (Fee Setup) with the paybill / till or the bank account
   (Bank Accounts), as the student's portal shows them. */
async function payDetailsFor(db, studentId) {
    const student = await studentOf(db, studentId);
    const st = await schoolOf(db, student.admission_course);
    const [{ rows: methods }, { rows: banks }] = await Promise.all([
        db.query(`SELECT school, payment_method AS "method", bank_account AS "bankAccount", pay_number AS "payNumber", account_format AS "accountFormat"
            FROM ${T('school_payment_methods')} WHERE upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE' ORDER BY payment_method`),
        db.query(`SELECT bank_name AS "bankName", branch, account_name AS "accountName", account_number AS "accountNumber", coalesce(school, '') AS school,
                coalesce(pay_number, '') AS "payNumber", coalesce(account_format, '') AS "accountFormat"
            FROM ${T('bank_accounts')} WHERE upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE'`)
    ]);
    // Names compared ignoring case and extra spaces ("School of  Cosmetology")
    const key = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const mine = key(st && st.school);
    const isMpesa = name => /M-?\s?PESA|PAYBILL|TILL/i.test(String(name || ''));
    /* One line per M-Pesa paybill / till, and one line per bank account with the methods that pay into it
       (School Payment Methods keeps one row per method, so the same bank would otherwise be listed again and again).
       An M-Pesa row without a paybill number says nothing to the student, so it is left out. */
    const out = [], seen = new Map();
    const mpesaLine = (payNumber, accountFormat, method) => {
        const id = 'mpesa|' + payNumber + '|' + key(accountFormat);
        if (!seen.has(id)) { seen.set(id, true); out.push({ kind: 'mpesa', method: method || 'M-Pesa', payNumber, accountFormat: accountFormat || '' }); }
    };
    // The Paybill / Till set on a bank account of the student's school (Fee Setup > Bank Accounts)
    for (const b of banks.filter(b => b.payNumber && (!key(b.school) || !mine || key(b.school) === mine))) mpesaLine(b.payNumber, b.accountFormat);
    const bankOf = label => banks.find(b => key([b.bankName, b.accountNumber].filter(Boolean).join(' - ')) === key(label));
    for (const m of methods.filter(m => !key(m.school) || !mine || key(m.school) === mine)) {
        if (isMpesa(m.method)) {
            // (older rows kept the paybill on the School Payment Method itself)
            const b = bankOf(m.bankAccount) || {};
            if (m.payNumber || b.payNumber) mpesaLine(m.payNumber || b.payNumber, m.payNumber ? m.accountFormat : b.accountFormat, m.method);
            continue;
        }
        const bank = bankOf(m.bankAccount);
        if (!bank || !bank.accountNumber) continue;
        const id = 'bank|' + key(bank.accountNumber);
        if (!seen.has(id)) {
            const line = { kind: 'bank', methods: [], bankName: bank.bankName || '', branch: bank.branch || '', accountName: bank.accountName || '',
                accountNumber: bank.accountNumber };
            seen.set(id, line); out.push(line);
        }
        seen.get(id).methods.push(m.method);
    }
    return out;
}

/* ---------- Fee structure per class (owner's example, 2026-12-01): a grid of every Fee Type x the periods of one year ----------
   YEAR n = SEMESTER 3n-2, 3n-1, 3n (Period 1, 2, 3); a short course has one period (SEMESTER 1, the whole course).
   An empty box = that fee is not in that period (its row is removed). Amounts replace the class's current structure. */
const yearTerms = (year, short) => short ? ['SEMESTER 1'] : [1, 2, 3].map(i => `SEMESTER ${(Math.max(1, Number(year) || 1) - 1) * 3 + i}`);

// scope: { batch, studentType, cohort, cohortFilter } ('' = everyone): the grid shows and saves the amounts of exactly that scope
const SCOPE_SQL = `lower(batch) = lower($2) AND lower(student_type) = lower($3) AND lower(cohort) = lower($4) AND lower(cohort_filter) = lower($5)`;
const scopeOf = b => ({ batch: String(b.batch || '').trim(), studentType: String(b.studentType || '').trim(), cohort: String(b.cohort || '').trim(),
    cohortFilter: ['NEW STUDENTS', 'CONTINUING STUDENTS'].includes(String(b.cohortFilter || '').toUpperCase()) ? String(b.cohortFilter).toUpperCase() : '' });

async function feeGrid(db, course, year, short, scope = scopeOf({})) {
    if (!course) throw problem('Choose the course.');
    const terms = yearTerms(year, short);
    const [types, rows, classes] = await Promise.all([
        db.query(`SELECT fee_name AS name, coalesce(income_class, '') AS "incomeClass", coalesce(trim(applies_to), '') AS "appliesTo" FROM ${T('fee_types')}
            WHERE coalesce(trim(fee_name), '') <> '' AND upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE' ORDER BY priority NULLS LAST, fee_name`),
        db.query(`SELECT item, term, amount::float8 AS amount FROM ${T('fee_structure')} WHERE lower(course) = lower($1) AND ${SCOPE_SQL}`,
            [course, scope.batch, scope.studentType, scope.cohort, scope.cohortFilter]),
        db.query(`SELECT DISTINCT upper(trim(item)) AS v FROM ${T('finance_lists')} WHERE upper(coalesce(list_name, '')) = 'INCOME CLASS' AND coalesce(trim(item), '') <> ''`).catch(() => ({ rows: [] }))]);
    const mine = String(course).trim().toLowerCase();
    const fees = types.rows.filter(t => !t.appliesTo || t.appliesTo.toLowerCase() === mine);
    const amounts = {};
    for (const r of rows.rows) {
        if (!terms.some(t => t.toLowerCase() === String(r.term).toLowerCase())) continue;
        const fee = fees.find(f => f.name.trim().toLowerCase() === String(r.item).trim().toLowerCase());
        const key = fee ? fee.name : r.item;   // an older free-typed item still shows (as its own row)
        (amounts[key] = amounts[key] || {})[terms.find(t => t.toLowerCase() === String(r.term).toLowerCase())] = r.amount;
    }
    const extra = Object.keys(amounts).filter(k => !fees.some(f => f.name === k)).map(name => ({ name, incomeClass: '', old: true }));
    return { course, terms, fees: [...fees.map(f => ({ name: f.name, incomeClass: f.incomeClass })), ...extra], amounts,
        incomeClasses: [...new Set(['DEFAULT', ...classes.rows.map(r => r.v), ...types.rows.map(t => t.incomeClass.toUpperCase()).filter(Boolean)])] };
}

// Saves one class's grid (and the same amounts for each course in "Replicate for"); returns what changed
/* Students already billed follow the fee structure (owner, 2026-12-02: the Student Portal still showed the old amount after the
   fee structure was changed, and Bill students said "nothing pending"). For one course and period (and one student when given):
   each charge posted from the fee structure (source structure, not reversed) whose amount is no longer the student's fee
   structure amount (their most specific line: structureForStudents) is reversed with the reason, and the new amount posted in
   its place; a fee taken off the structure is reversed. Charges are never edited in place, so Edited Transactions shows every
   change. Hand-typed charges, debit / credit notes and list charges are not touched.
   Returns the lines changed: { studentId, admNo, fee, amount (new, 0 = taken off), old }. */
async function rebillStructure(client, session, course, term, studentId = '') {
    const { rows } = await client.query(`SELECT c.id, c.student_id, c.adm_no, c.term, c.description, c.amount::float8 AS amount, w.amount::float8 AS "newAmount"
        FROM ${T('charges')} c JOIN ${T('students')} s ON s.id = c.student_id
        LEFT JOIN (${structureForStudents('$2', 'lower(s.admission_course) = lower($1)')}) w ON w.student_id = c.student_id AND lower(w.item) = lower(c.description)
        WHERE c.source = 'structure' AND NOT c.voided AND lower(coalesce(c.term, '')) = lower($2) AND lower(s.admission_course) = lower($1)
          AND ($3 = '' OR c.student_id = $3) AND (w.amount IS NULL OR w.amount <> c.amount)`, [course, term, studentId || '']);
    const who = session.account.username;
    for (const c of rows) {
        const reason = c.newAmount == null ? 'Fee taken off the fee structure' : `Fee structure changed from KES ${c.amount} to KES ${c.newAmount}`;
        await client.query(`UPDATE ${T('charges')} SET voided = true, void_reason = $2, voided_at = now(), voided_by = $3 WHERE id = $1`, [c.id, reason, who]);
        if (c.newAmount > 0) await client.query(`INSERT INTO ${T('charges')} (id, student_id, adm_no, term, description, amount, source, created_by, reason)
            VALUES ('chg-' || gen_random_uuid()::text, $1, $2, $3, $4, $5, 'structure', $6, $7)`, [c.student_id, c.adm_no, c.term, c.description, c.newAmount, who, reason]);
    }
    return rows.map(c => ({ studentId: c.student_id, admNo: c.adm_no, fee: c.description, amount: c.newAmount || 0, old: c.amount }));
}

// rebillStructure in a transaction of its own (one fee item changed or removed on the View Fee Structure list)
async function rebillOne(session, course, term) {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');
        await rebillStructure(client, session, course, term);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        throw err;
    } finally {
        client.release();
    }
}

async function saveFeeGrid(session, body) {
    const db = getPool();
    const course = text(body.course, 'The course', { required: true, max: 200 });
    const terms = yearTerms(body.year, body.short === true);
    const scope = scopeOf(body);
    /* The class saved, and each "Replicate for" choice ("course|year", "course|1|S" for a short course; an older plain course name
       = the same year): its periods take the amounts of Period 1, 2, 3 in the same order */
    const targets = [{ course, terms }, ...(Array.isArray(body.replicateFor) ? body.replicateFor : []).map(v => {
        const [c, y, short] = String(v || '').split('|').map(x => x.trim());
        return c ? { course: c, terms: y ? yearTerms(y, short === 'S') : terms } : null;
    }).filter(Boolean)]
        .filter((t, i, all) => all.findIndex(x => x.course.toLowerCase() === t.course.toLowerCase() && x.terms[0] === t.terms[0]) === i).slice(0, 60);
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 300) : [];
    const types = await feeTypeNames(db, '');
    const mayClass = await staffCan(session, 'finance.setup');
    let added = 0, changedCount = 0, removed = 0, classes = 0;
    const rebilled = new Set();
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        for (const r of rows) {
            const wanted = text(r.item, 'The fee', { required: true, max: 100 });
            const fee = types.find(t => t.name.trim().toLowerCase() === wanted.toLowerCase());
            for (const target of targets) {
                // only the periods sent are touched (an upload row names one period; the grid sends all of its periods)
                for (const source of terms.filter(t => r.amounts && Object.prototype.hasOwnProperty.call(r.amounts, t))) {
                    const raw = r.amounts[source];
                    const term = target.terms[terms.indexOf(source)];   // the same period of the target's year
                    if (!term) continue;
                    if (raw === '' || raw == null) {
                        removed += (await client.query(`DELETE FROM ${T('fee_structure')} WHERE lower(course) = lower($1) AND lower(term) = lower($6) AND lower(item) = lower($7) AND ${SCOPE_SQL}`,
                            [target.course, scope.batch, scope.studentType, scope.cohort, scope.cohortFilter, term, wanted])).rowCount;
                        continue;
                    }
                    if (!fee) throw problem(`"${wanted}" is not an active Fee Type (Fee Setup > Fee Types).`);
                    const amount = money(raw);
                    if (amount < 0 || amount > MAX_AMOUNT) throw problem(`${fee.name} (${term}): the amount is not valid.`);
                    const { rows: [res] } = await client.query(`INSERT INTO ${T('fee_structure')} (id, course, term, item, amount, created_by, batch, student_type, cohort, cohort_filter)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                        ON CONFLICT (lower(course), lower(term), lower(item), lower(batch), lower(student_type), lower(cohort), lower(cohort_filter)) DO UPDATE SET amount = EXCLUDED.amount
                        WHERE ${T('fee_structure')}.amount IS DISTINCT FROM EXCLUDED.amount
                        RETURNING (xmax = 0) AS inserted`, [newId('fee'), target.course, term, fee.name.trim(), amount, session.account.username,
                            scope.batch, scope.studentType, scope.cohort, scope.cohortFilter]);
                    if (res) { if (res.inserted) added++; else changedCount++; }
                }
            }
            // Income Class belongs to the Fee Type (Fee Setup): changed here only with the Edit Fee Setup right
            const cls = String(r.incomeClass || '').trim().toUpperCase();
            if (fee && mayClass && cls && cls !== 'DEFAULT') {
                classes += (await client.query(`UPDATE ${T('fee_types')} SET income_class = $2, updated_at = now(), updated_by = $3
                    WHERE lower(trim(fee_name)) = lower(trim($1)) AND upper(coalesce(income_class, '')) IS DISTINCT FROM $2`, [fee.name, cls, session.account.username])).rowCount;
            }
        }
        // students already billed for these periods now owe the new amounts
        if (added || changedCount || removed) {
            for (const target of targets) for (const term of target.terms) (await rebillStructure(client, session, target.course, term)).forEach(l => rebilled.add(l.studentId));
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        throw err;
    } finally {
        client.release();
    }
    return { added, changed: changedCount, removed, classes, rebilled: rebilled.size, courses: targets.map(t => `${t.course} (${t.terms.join(', ')})`) };
}

/* Upload fee structures from Excel: one fee per row { line, course, fee, period, amount }; the amounts replace the class's
   current amounts for those fees and periods (rows with a problem are skipped and listed) */
async function uploadFeeStructure(session, body) {
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 2000) : [];
    if (!rows.length) throw problem('The file has no rows.');
    const db = getPool();
    const { rows: courses } = await db.query(`SELECT name, extra->>'labelSuffix' AS suffix FROM ${T('courses')}`);
    const courseNames = courses.map(c => c.suffix ? `${c.name} (${c.suffix})` : c.name);
    const results = [];
    for (const r of rows) {
        try {
            const course = courseNames.find(c => c.toLowerCase().replace(/\s+/g, ' ') === String(r.course || '').trim().toLowerCase().replace(/\s+/g, ' '));
            if (!course) throw problem(`Course "${r.course}" is not in Settings > Courses.`);
            const term = String(r.period || '').trim().toUpperCase().replace(/^(\d+)$/, 'SEMESTER $1');
            if (!/^SEMESTER \d{1,2}$/.test(term)) throw problem(`Period "${r.period}" should look like SEMESTER 1.`);
            if (r.amount === '' || r.amount == null) throw problem('The amount is empty.');
            await saveFeeGrid(session, { course, year: Math.ceil(Number(term.slice(9)) / 3), rows: [{ item: r.fee, amounts: { [term]: r.amount } }],
                batch: r.batch, studentType: r.studentType, cohort: r.cohort, cohortFilter: r.cohortFilter });
            results.push({ line: r.line, ok: true, text: `${course}: ${r.fee} ${term} saved` });
        } catch (err) {
            if (!err.status) throw err;
            results.push({ line: r.line, ok: false, text: err.message });
        }
    }
    return { results, saved: results.filter(r => r.ok).length };
}

async function addFeeItem(session, body) {
    const course = text(body.course, 'The course', { required: true, max: 200 });
    const term = text(body.term, 'The semester', { required: true, max: 100 });
    const fields = await feeItemFields(body);
    const item = await asFeeType(course, fields.item), amount = fields.amount;
    try {
        await getPool().query(`INSERT INTO ${T('fee_structure')} (id, course, term, item, amount, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
            [newId('fee'), course, term, item, amount, session.account.username]);
    } catch (err) {
        if (err.code === '23505') throw problem(`${item} is already in the fee structure of ${course} for ${term}. Change its amount instead.`, 409);
        throw err;
    }
}

async function copyTerm(session, body) {
    const from = text(body.fromTerm, 'The semester to copy from', { required: true, max: 100 });
    const to = text(body.toTerm, 'The semester to copy to', { required: true, max: 100 });
    if (from.toLowerCase() === to.toLowerCase()) throw problem('Choose two different semesters.');
    const { rowCount } = await getPool().query(`INSERT INTO ${T('fee_structure')} (id, course, term, item, amount, created_by, batch, student_type, cohort, cohort_filter)
        SELECT 'fee-' || gen_random_uuid()::text, course, $2, item, amount, $3, batch, student_type, cohort, cohort_filter FROM ${T('fee_structure')} WHERE lower(term) = lower($1)
        ON CONFLICT DO NOTHING`, [from, to, session.account.username]);
    return { copied: rowCount };
}

// Charges the fee structure of a term to the active students of the courses (once each: pressing it again adds nothing).
// preview: true only counts, and changes nothing.
async function postFees(session, body) {
    const term = text(body.term, 'The semester', { required: true, max: 100 });
    const course = text(body.course, 'The course', { max: 200 });
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');
        // each student's child number in their family (Fee Types "Charge Once Per Family": only child 1 is billed it)
        const fams = [...(await familiesOf(client))];
        await client.query(`CREATE TEMP TABLE fewa_family_child (student_id text PRIMARY KEY, child_no int) ON COMMIT DROP`);
        if (fams.length) await client.query(`INSERT INTO fewa_family_child SELECT * FROM unnest($1::text[], $2::int[])`, [fams.map(f => f[0]), fams.map(f => f[1].childNo)]);
        /* students already billed whose fee structure changed since: the old charge is reversed and the new amount posted
           (rebillStructure), so billing again after changing the fee structure invoices the change */
        const { rows: courseRows } = await client.query(`SELECT DISTINCT course FROM ${T('fee_structure')} WHERE lower(term) = lower($1) AND ($2 = '' OR lower(course) = lower($2))`, [term, course]);
        const rebilled = [];
        for (const c of courseRows) rebilled.push(...await rebillStructure(client, session, c.course, term, text(body.studentId, 'The student', { max: 100 })));
        // the most specific fee structure line of each fee for each student (batch, group, cohort: structureForStudents)
        const { rows } = await client.query(`INSERT INTO ${T('charges')} (id, student_id, adm_no, term, description, amount, source, created_by)
            SELECT 'chg-' || gen_random_uuid()::text, s.id, s.adm_no, f.term, f.item, f.amount, 'structure', $3
            FROM (${structureForStudents('$1', `coalesce(s.active_student, 'yes') <> 'no' AND ($2 = '' OR lower(s.admission_course) = lower($2))
                AND ($4 = '' OR lower(trim(s."group")) = lower(trim($4))) AND ($5 = '' OR s.id = $5)`)}) f
            JOIN ${T('students')} s ON s.id = f.student_id
            LEFT JOIN ${T('fee_types')} ft ON lower(trim(ft.fee_name)) = lower(trim(f.item))
                AND (coalesce(trim(ft.applies_to), '') = '' OR lower(trim(ft.applies_to)) = lower(trim(s.admission_course)))
            WHERE true
              AND (ft.id IS NULL OR (
                    upper(coalesce(ft.status, 'ACTIVE')) <> 'INACTIVE'                      -- an inactive Fee Type is not charged
                    AND upper(coalesce(ft.optional_fee, 'N')) NOT LIKE 'Y%'                 -- an optional fee is added by hand
                    AND NOT (upper(coalesce(ft.charge_once, 'N')) LIKE 'Y%' AND EXISTS (    -- charged once: not again in another semester
                        SELECT 1 FROM ${T('charges')} c WHERE c.student_id = s.id AND NOT c.voided
                            AND lower(c.description) = lower(f.item) AND lower(coalesce(c.term, '')) <> lower(f.term)))
                    -- Fee Setup > Fee Types "Charge Once Every Year": not again in another semester of the same year (YEAR n = SEMESTER 3n-2..3n)
                    AND NOT (upper(coalesce(ft.charge_once_year, 'N')) LIKE 'Y%' AND EXISTS (
                        SELECT 1 FROM ${T('charges')} c WHERE c.student_id = s.id AND NOT c.voided AND lower(c.description) = lower(f.item)
                            AND lower(coalesce(c.term, '')) <> lower(f.term)
                            AND ceil(coalesce(substring(c.term FROM '[0-9]+')::int, 0) / 3.0) = ceil(coalesce(substring(f.term FROM '[0-9]+')::int, 0) / 3.0)))
                    -- "Charge Once Per Family": only the first child of a family (brothers and sisters: familiesOf) is billed it
                    AND NOT (upper(coalesce(ft.charge_once_per_family, 'N')) LIKE 'Y%'
                        AND coalesce((SELECT fc.child_no FROM fewa_family_child fc WHERE fc.student_id = s.id), 1) > 1)
                    -- "Continuing Students Only": not for a new student (one not yet billed by the fee structure in another semester)
                    AND NOT (upper(coalesce(ft.continuing_only, 'N')) LIKE 'Y%' AND NOT EXISTS (
                        SELECT 1 FROM ${T('charges')} c WHERE c.student_id = s.id AND NOT c.voided AND c.source = 'structure'
                            AND lower(coalesce(c.term, '')) <> lower(f.term)))))
            ON CONFLICT DO NOTHING
            RETURNING student_id, adm_no, description, amount::float8 AS amount`,
            [term, course, session.account.username, text(body.batch, 'The batch', { max: 200 }), text(body.studentId, 'The student', { max: 100 })]);
        /* Fee Setup > Lists with a List charge: their members are billed it too ("<title> (list)", source list), by its Charge
           Type: ONCE (once ever), EVERY TERM (each semester), EVERY YEAR (once in each YEAR n); only while the list is published
           and not expired, and only for its period when it has one */
        const { rows: listRows } = await client.query(`INSERT INTO ${T('charges')} (id, student_id, adm_no, term, description, amount, source, created_by)
            SELECT DISTINCT ON (s.id, l.id) 'chg-' || gen_random_uuid()::text, s.id, s.adm_no, $1, trim(l.title) || ' (list)', l.charge, 'list', $3
            FROM ${T('list_members')} m JOIN ${T('student_lists')} l ON l.id = m.list_id JOIN ${T('students')} s ON s.id = m.student_id
            WHERE coalesce(l.charge, 0) > 0 AND coalesce(s.active_student, 'yes') <> 'no'
              AND ($2 = '' OR lower(s.admission_course) = lower($2)) AND ($4 = '' OR lower(trim(s."group")) = lower(trim($4))) AND ($5 = '' OR s.id = $5)
              AND (coalesce(trim(l.period), '') = '' OR lower(trim(l.period)) = lower($1))
              AND (l.publish_date IS NULL OR l.publish_date <= (now() AT TIME ZONE 'Africa/Nairobi')::date)
              AND (l.expiry_date IS NULL OR l.expiry_date >= (now() AT TIME ZONE 'Africa/Nairobi')::date)
              AND NOT EXISTS (SELECT 1 FROM ${T('charges')} c WHERE c.student_id = s.id AND NOT c.voided AND c.source = 'list'
                  AND lower(c.description) = lower(trim(l.title) || ' (list)')
                  AND (upper(coalesce(l.charge_type, 'ONCE')) NOT IN ('EVERY TERM', 'EVERY YEAR')
                       OR (upper(l.charge_type) = 'EVERY TERM' AND lower(coalesce(c.term, '')) = lower($1))
                       OR (upper(l.charge_type) = 'EVERY YEAR' AND ceil(coalesce(substring(c.term FROM '[0-9]+')::int, 0) / 3.0)
                            = ceil(coalesce(substring($1 FROM '[0-9]+')::int, 0) / 3.0))))
            ORDER BY s.id, l.id
            RETURNING student_id, adm_no, description, amount::float8 AS amount`,
            [term, course, session.account.username, text(body.batch, 'The batch', { max: 200 }), text(body.studentId, 'The student', { max: 100 })]);
        rows.push(...listRows);
        // the changed fees count as billed: the difference is what the student now owes more (or less)
        rows.push(...rebilled.map(l => ({ student_id: l.studentId, adm_no: l.admNo, description: l.amount ? `${l.fee} (changed from KES ${l.old})` : `${l.fee} (taken off, was KES ${l.old})`,
            amount: round2(l.amount - l.old) })));
        // names and courses for the lines (the posting report PDF after billing, owner 2026-12-02)
        const ids = [...new Set(rows.map(r => r.student_id))];
        const names = new Map(ids.length ? (await client.query(`SELECT id, concat_ws(' ', first_name, middle_name, last_name) AS name, admission_course AS course
            FROM ${T('students')} WHERE id = ANY($1::text[])`, [ids])).rows.map(s => [s.id, s]) : []);
        await client.query(body.preview ? 'ROLLBACK' : 'COMMIT');
        return {
            // who is (or would be) billed what: the preview list and the posting report
            lines: rows.slice(0, body.preview ? 500 : 20000).map(r => ({ admNo: r.adm_no, name: (names.get(r.student_id) || {}).name || '',
                course: (names.get(r.student_id) || {}).course || '', fee: r.description, amount: round2(r.amount) })),
            preview: !!body.preview, charges: rows.length, students: new Set(rows.map(r => r.student_id)).size,
            total: round2(rows.reduce((sum, r) => sum + r.amount, 0))
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => { });
        throw err;
    } finally {
        client.release();
    }
}

/* ---------- The routes ---------- */
export async function handleFinanceRequest(req, res, session, [a, b, c]) {
    const method = req.method;
    const db = getPool();
    const query = new URL('http://x' + req.url).searchParams;
    const body = () => readBody(req, SMALL_BODY_BYTES).then(v => (v && typeof v === 'object' ? v : {}));
    const changed = tables => mirrorChanged(tables);
    // Payments of prospects admitted since: moved to their student record (see linkAdmittedProspects)
    if (method === 'GET') await linkAdmittedProspects(db).catch(() => { });

    // A student's own statement
    if (a === 'my-statement' && method === 'GET') {
        if (session.kind !== 'student') throw forbidden();
        return send(res, 200, await statement(db, session.studentId, true));
    }
    if (a === 'my-pay-details' && method === 'GET') {
        if (session.kind !== 'student') throw forbidden();
        return send(res, 200, await payDetailsFor(db, session.studentId));
    }
    // A student's proforma invoice: the fee items of their course for a period (Student Portal > Unit Registration)
    if (a === 'my-proforma' && method === 'GET') {
        if (session.kind !== 'student') throw forbidden();
        const term = String(query.get('term') || '').trim();
        const { rows: [st] } = await db.query(`SELECT admission_course AS course FROM ${T('students')} WHERE id = $1`, [session.studentId]);
        if (!st) throw forbidden();
        // the student's own lines (their batch, group, cohort: structureForStudents)
        const { rows } = await db.query(`SELECT item, amount::float8 AS amount FROM (${structureForStudents('$2', 's.id = $1')}) x ORDER BY item`,
            [session.studentId, term]);
        return send(res, 200, { course: st.course || '', term, items: rows, total: round2(rows.reduce((t, r) => t + Number(r.amount || 0), 0)) });
    }
    if (session.kind !== 'staff') throw forbidden();

    if (method === 'GET') {
        await need(session, ...READ);
        if (a === 'summary') return send(res, 200, await summary(db));
        if (a === 'find') {
            const q = String(query.get('q') || '').trim().toLowerCase();
            if (q.length < 2) return send(res, 200, []);
            const { rows } = await db.query(`SELECT id, adm_no AS "admNo", concat_ws(' ', first_name, middle_name, last_name) AS name,
                    admission_course AS course, active_student AS "activeStudent"
                FROM ${T('students')}
                WHERE position($1 in lower(concat_ws(' ', adm_no, first_name, middle_name, last_name))) > 0
                ORDER BY adm_no LIMIT 10`, [q]);
            return send(res, 200, rows);
        }
        if (a === 'payments') return send(res, 200, await paymentsRegister(query, session));
        // Allocate / Report / Send (server/finance/fee-reports.mjs)
        if (a === 'allocation') return send(res, 200, await allocationOfReceipt(db, query.get('receipt')));
        if (a === 'explain' && b) return send(res, 200, await explainBalance(db, b));
        if (a === 'invoice') return send(res, 200, await invoiceByNo(db, query.get('no')));
        if (a === 'report-choices') return send(res, 200, await reportChoices(db));
        if (a === 'controls') return send(res, 200, await financeControls());
        if (a === 'family' && b) return send(res, 200, (await familiesOf(db)).get(b) || null);
        /* Reports > Finance Reports (finance-reports.js) */
        // Debtor Listing As At: each student's charged, paid and balance counting only what happened up to that date
        if (a === 'debtors') {
            const asAt = isDate(String(query.get('asAt'))) ? query.get('asAt') : today();
            const { rows } = await db.query(`SELECT s.id, s.adm_no AS "admNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) AS name,
                    s.admission_course AS course, coalesce(s."group", '') AS batch, s.active_student AS "activeStudent",
                    coalesce(c.charged, 0)::float8 AS charged, coalesce(p.paid, 0)::float8 AS paid
                FROM ${T('students')} s
                LEFT JOIN (SELECT student_id, sum(amount) AS charged FROM ${T('charges')} WHERE NOT voided AND (created_at AT TIME ZONE 'Africa/Nairobi')::date <= $1
                    GROUP BY student_id) c ON c.student_id = s.id
                LEFT JOIN (SELECT student_id, sum(amount) AS paid FROM ${T('payments')} WHERE NOT voided AND paid_on <= $1
                    AND coalesce(receipting_model, 'ACCRUAL') <> 'CASH' GROUP BY student_id) p ON p.student_id = s.id
                WHERE c.student_id IS NOT NULL OR p.student_id IS NOT NULL ORDER BY (coalesce(c.charged, 0) - coalesce(p.paid, 0)) DESC LIMIT 5000`, [asAt]);
            return send(res, 200, { asAt, rows: rows.map(r => ({ ...r, charged: round2(r.charged), paid: round2(r.paid), balance: round2(r.charged - r.paid) })) });
        }
        // Discounts Posted: waivers, bursaries, discounts and credit notes (charges below zero) posted between two dates
        if (a === 'credits') {
            const from = isDate(String(query.get('from'))) ? query.get('from') : '1900-01-01', to = isDate(String(query.get('to'))) ? query.get('to') : today();
            const { rows } = await db.query(`SELECT c.id, c.adm_no AS "admNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) AS name, s.admission_course AS course,
                    c.term, c.description, (-c.amount)::float8 AS amount, c.source, coalesce(c.reason, '') AS reason, c.created_by AS "createdBy",
                    to_char(c.created_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD') AS date
                FROM ${T('charges')} c LEFT JOIN ${T('students')} s ON s.id = c.student_id
                WHERE c.amount < 0 AND NOT c.voided AND (c.created_at AT TIME ZONE 'Africa/Nairobi')::date BETWEEN $1 AND $2 ORDER BY c.created_at`, [from, to]);
            return send(res, 200, rows);
        }
        // Edited Transactions: reversed receipts and charges, and receipts shared by hand, between two dates
        if (a === 'edited') {
            const from = isDate(String(query.get('from'))) ? query.get('from') : '1900-01-01', to = isDate(String(query.get('to'))) ? query.get('to') : today();
            const day = col => `(${col} AT TIME ZONE 'Africa/Nairobi')::date BETWEEN $1 AND $2`;
            const [rev, chg, alloc] = await Promise.all([
                db.query(`SELECT 'Receipt reversed' AS what, receipt_no AS ref, adm_no AS "admNo", student_name AS name, amount::float8 AS amount,
                        void_reason AS reason, voided_by AS "by", to_char(voided_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD HH24:MI') AS "when"
                    FROM ${T('payments')} WHERE voided AND ${day('voided_at')}`, [from, to]),
                db.query(`SELECT CASE WHEN c.amount < 0 THEN 'Credit reversed' ELSE 'Charge reversed' END AS what, c.description || coalesce(' (' || c.term || ')', '') AS ref,
                        c.adm_no AS "admNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) AS name, abs(c.amount)::float8 AS amount,
                        c.void_reason AS reason, c.voided_by AS "by", to_char(c.voided_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD HH24:MI') AS "when"
                    FROM ${T('charges')} c LEFT JOIN ${T('students')} s ON s.id = c.student_id WHERE c.voided AND ${day('c.voided_at')}`, [from, to]),
                db.query(`SELECT CASE WHEN allocation IS NULL THEN 'Allocation back to automatic' ELSE 'Receipt allocated by hand' END AS what, receipt_no AS ref,
                        adm_no AS "admNo", student_name AS name, amount::float8 AS amount, '' AS reason, allocated_by AS "by",
                        to_char(allocated_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD HH24:MI') AS "when"
                    FROM ${T('payments')} WHERE allocated_at IS NOT NULL AND ${day('allocated_at')}`, [from, to])]);
            return send(res, 200, [...rev.rows, ...chg.rows, ...alloc.rows].sort((x, y) => String(x.when).localeCompare(String(y.when))));
        }
        // Invoice > Debit and credit notes: the vote heads of each fee type (the Sub fee type box)
        if (a === 'vote-heads') {
            const { rows } = await db.query(`SELECT trim(name) AS name, trim(coalesce(fee_type, '')) AS "feeType" FROM ${T('vote_heads')}
                WHERE coalesce(trim(name), '') <> '' AND upper(coalesce(status, 'ACTIVE')) <> 'INACTIVE' ORDER BY priority NULLS LAST, name`);
            return send(res, 200, rows);
        }
        if (a === 'fee-grid') return send(res, 200, await feeGrid(db, String(query.get('course') || '').trim(), query.get('year'), query.get('short') === '1',
            scopeOf(Object.fromEntries(query))));
        if (a === 'fee-report' && b) return send(res, 200, await feeReport(db, b, reportFilters(query)));
        if (a === 'dashboard') return send(res, 200, await dashboard(db, query));
        if (a === 'next-receipt') return send(res, 200, { receiptNo: await nextReceiptNo(db) });
        if (a === 'deposit-accounts') return send(res, 200, await depositChoices(db));
        // Prospect Receipting: online applicants not yet admitted or rejected
        if (a === 'find-prospect') {
            const q = String(query.get('q') || '').trim().toLowerCase();
            if (q.length < 2) return send(res, 200, []);
            const { rows } = await db.query(`SELECT id, reference AS "admNo", concat_ws(' ', first_name, middle_name, last_name) AS name,
                    coalesce(admission_course, class_applied) AS course, status
                FROM ${T('applications')}
                WHERE student_id IS NULL AND coalesce(lower(status), '') NOT IN ('rejected', 'admitted')
                  AND position($1 in lower(concat_ws(' ', reference, first_name, middle_name, last_name))) > 0
                ORDER BY reference LIMIT 10`, [q]);
            return send(res, 200, rows);
        }
        if (a === 'prospect' && b) {
            const p = await prospectOf(db, b);
            const { rows } = await db.query(`SELECT ${PAYMENT_COLUMNS} FROM ${T('payments')} WHERE application_id = $1 ORDER BY paid_on, created_at`, [p.id]);
            return send(res, 200, { prospect: { id: p.id, admNo: p.reference, name: applicationName(p), course: p.course, status: p.status },
                payers: await payersOf(db, 'applications', p.id),
                paid: round2(rows.filter(r => !r.voided).reduce((s, r) => s + r.amount, 0)), payments: rows });
        }
        if (a === 'balances') return send(res, 200, await balances(db, String(query.get('course') || '').trim()));
        if (a === 'student' && b) return send(res, 200, await statement(db, b));
        if (a === 'discounts' && b) return send(res, 200, await discountsFor(db, b));
        if (a === 'payment-methods') return send(res, 200, await paymentMethods(db));
        if (a === 'fee-types') return send(res, 200, await feeTypeNames(db, ''));
        if (a === 'fee-structure') {
            const { rows } = await db.query(`SELECT id, course, term, item, amount::float8 AS amount, batch, student_type AS "studentType", cohort, cohort_filter AS "cohortFilter" FROM ${T('fee_structure')}
                ORDER BY course, term, created_at, id`);
            return send(res, 200, rows);
        }
    }

    if (method === 'POST' && a === 'payment' && !b) {
        await need(session, 'finance.add');
        const payment = await recordPayment(session, await body());
        changed(['payments']);
        return send(res, 200, payment);
    }
    if (method === 'POST' && a === 'note') {
        const result = await postNote(session, await body());   // (postNote checks the right: debit = add, credit = edit)
        changed(['charges']);
        return send(res, 200, result);
    }
    if (method === 'POST' && a === 'journals-upload') {
        await need(session, 'finance.debit', 'finance.credit');   // (each row is checked again: a debit or a credit)
        const input = await readBody(req).then(v => (v && typeof v === 'object' ? v : {}));
        const rows = Array.isArray(input.rows) ? input.rows.slice(0, 2000) : [];
        if (!rows.length) throw problem('The file has no rows.');
        const results = [];
        for (const r of rows) {
            try { const n = await postNote(session, r); results.push({ line: r.line, ok: true, text: `${n.type === 'credit' ? 'Credit' : 'Debit'} note posted for ${n.admNo}` }); }
            catch (err) { if (!err.status) throw err; results.push({ line: r.line, ok: false, text: err.message }); }
        }
        if (results.some(r => r.ok)) changed(['charges']);
        return send(res, 200, { results, posted: results.filter(r => r.ok).length });
    }
    if (method === 'POST' && a === 'invoice-reverse') {
        await need(session, 'finance.void');
        const result = await reverseInvoice(session, await body());
        changed(['charges']);
        return send(res, 200, result);
    }
    if (method === 'POST' && a === 'receipts-reverse') {
        await need(session, 'finance.void');
        const result = await reverseReceipts(session, await readBody(req).then(v => (v && typeof v === 'object' ? v : {})));
        if (!result.checked && result.ok) changed(['payments']);
        return send(res, 200, result);
    }
    if (method === 'PUT' && a === 'fee-grid') {
        await need(session, 'finance.structure');
        const result = await saveFeeGrid(session, await readBody(req).then(v => (v && typeof v === 'object' ? v : {})));
        changed(['fee_structure', 'fee_types', 'charges']);
        return send(res, 200, result);
    }
    if (method === 'POST' && a === 'fee-structure-upload') {
        await need(session, 'finance.structure');
        const result = await uploadFeeStructure(session, await readBody(req).then(v => (v && typeof v === 'object' ? v : {})));
        if (result.saved) changed(['fee_structure']);
        return send(res, 200, result);
    }
    if (method === 'PUT' && a === 'allocation' && b) {
        await need(session, 'finance.allocate');
        const input = await body();
        // (going back to automatic is always allowed)
        if (Array.isArray(input.lines) && input.lines.some(l => Number(l.amount) > 0) && !(await financeControls()).manualAllocation) {
            throw problem('Allocating receipts by hand is switched off (Global Settings FINANCE_MANUAL_ALLOCATION_ENABLED).');
        }
        const result = await saveAllocation(db, session, b, input);
        changed(['payments']);
        return send(res, 200, result);
    }
    if (method === 'POST' && a === 'reprocess' && b) {
        await need(session, 'finance.allocate');
        const result = await reprocessReceipts(db, session, b);
        if (result.fixed) changed(['payments']);
        return send(res, 200, result);
    }
    if (method === 'POST' && a === 'reminders' && b === 'prepare') {
        await need(session, ...READ);
        const input = await body();
        const { rows: [org] } = await db.query(`SELECT data FROM ${T('settings')} WHERE key = 'organization'`).catch(() => ({ rows: [] }));
        return send(res, 200, await prepareReminders(db, { ...reportFilters(new URLSearchParams(input.filters || {})), ...input },
            (org && org.data && org.data.collegeName) || 'FEWA Beauty & Fashion College'));
    }
    if (method === 'POST' && a === 'reminders' && b === 'send') {
        await need(session, 'finance.remind');
        if (!(await financeControls()).feeReminders) throw problem('Sending fee reminders is switched off (Global Settings FINANCE_FEE_REMINDERS_ENABLED).');
        const input = await readBody(req).then(v => (v && typeof v === 'object' ? v : {}));
        return send(res, 200, await sendReminders(db, input.items));
    }
    if (method === 'POST' && a === 'payments-upload') {
        await need(session, 'finance.add');
        const result = await uploadPayments(session, await readBody(req).then(v => (v && typeof v === 'object' ? v : {})));
        if (result.recorded) changed(['payments']);
        return send(res, 200, result);
    }
    if (method === 'POST' && a === 'payment' && b && c === 'void') {
        await need(session, 'finance.void');
        await voidRow(session, 'payments', b, (await body()).reason);
        changed(['payments']);
        return send(res, 200, { ok: true });
    }
    if (method === 'POST' && a === 'charge' && !b) {
        await need(session, 'finance.add');
        const result = await addCharge(session, await body());
        changed(['charges']);
        return send(res, 200, result);
    }
    if (method === 'POST' && a === 'charge' && b && c === 'void') {
        await need(session, 'finance.void');
        await voidRow(session, 'charges', b, (await body()).reason);
        changed(['charges']);
        return send(res, 200, { ok: true });
    }
    if (method === 'POST' && a === 'post-fees') {
        // a preview only counts: anyone who may open Manage Finance; posting needs Bill Students
        const input = await body();
        await need(session, ...(input.preview ? READ : ['finance.bill']));
        const result = await postFees(session, input);
        if (!input.preview) changed(['charges']);
        return send(res, 200, result);
    }
    if (a === 'fee-structure' || a === 'fee-structure-copy') {
        await need(session, 'finance.structure');
        if (method === 'POST' && a === 'fee-structure') await addFeeItem(session, await body());
        else if (method === 'POST' && a === 'fee-structure-copy') {
            const result = await copyTerm(session, await body());
            changed(['fee_structure']);
            return send(res, 200, result);
        } else if (method === 'PUT' && a === 'fee-structure' && b) {
            const fields = await feeItemFields(await body());
            const { rows: [row] } = await db.query(`SELECT course, term, item FROM ${T('fee_structure')} WHERE id = $1`, [b]);
            if (!row) throw problem('That fee item was not found.', 404);
            const amount = fields.amount;
            // Renaming must still give a Fee Type; changing only the amount of an older free-typed item is allowed
            const item = fields.item.toLowerCase() === row.item.toLowerCase() ? row.item : await asFeeType(row.course, fields.item);
            try {
                const { rowCount } = await db.query(`UPDATE ${T('fee_structure')} SET item = $2, amount = $3 WHERE id = $1`, [b, item, amount]);
                if (!rowCount) throw problem('That fee item was not found.', 404);
                await rebillOne(session, row.course, row.term);
            } catch (err) {
                if (err.code === '23505') throw problem(`${item} is already in this course and term.`, 409);
                throw err;
            }
        } else if (method === 'DELETE' && a === 'fee-structure' && b) {
            const { rows: [row] } = await db.query(`DELETE FROM ${T('fee_structure')} WHERE id = $1 RETURNING course, term`, [b]);
            if (row) await rebillOne(session, row.course, row.term);
        } else {
            return send(res, 404, { error: 'Unknown request' });
        }
        changed(['fee_structure', 'charges']);
        return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'Unknown request' });
}