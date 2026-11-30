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

let getPool, T, send, readBody, staffCan, mirrorChanged, SMALL_BODY_BYTES;

export function initFinance(from) {
    ({ getPool, T, send, readBody, staffCan, mirrorChanged, SMALL_BODY_BYTES } = from);
}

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
const READ = ['finance.view', 'finance.add', 'finance.edit'];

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
    const { rows } = await db.query(`SELECT id, adm_no, first_name, middle_name, last_name, admission_course, active_student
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
                voided, void_reason AS "voidReason", created_at AS "createdAt", created_by AS "createdBy"
            FROM ${T('payments')} WHERE student_id = $1${hide} ORDER BY paid_on, created_at, id`, [student.id])]);
    const sum = list => round2(list.filter(r => !r.voided).reduce((total, r) => total + r.amount, 0));
    const charged = sum(charges.rows);
    const paid = sum(payments.rows);
    const strip = rows => forStudent ? rows.map(({ createdBy, voidReason, ...rest }) => rest) : rows;
    return {
        student: { id: student.id, admNo: student.adm_no, name: nameOf(student), course: student.admission_course },
        charges: strip(charges.rows), payments: strip(payments.rows),
        charged, paid, balance: round2(charged - paid) // positive: the student owes; negative: paid in advance
    };
}

// Every student who has a charge or a payment, with what they owe (most owing first)
async function balances(db, course) {
    const { rows } = await db.query(`SELECT s.id, s.adm_no AS "admNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) AS name,
            s.admission_course AS course, s.active_student AS "activeStudent",
            coalesce(c.charged, 0)::float8 AS charged, coalesce(p.paid, 0)::float8 AS paid,
            (coalesce(c.charged, 0) - coalesce(p.paid, 0))::float8 AS balance
        FROM ${T('students')} s
        LEFT JOIN (SELECT student_id, sum(amount) AS charged FROM ${T('charges')} WHERE NOT voided GROUP BY student_id) c ON c.student_id = s.id
        LEFT JOIN (SELECT student_id, sum(amount) AS paid FROM ${T('payments')} WHERE NOT voided GROUP BY student_id) p ON p.student_id = s.id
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

async function nextReceiptNo(db) {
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
    if (!depositTo && deposits.length > 1) throw problem('Choose the bank account the money was deposited to (Deposit to).');
    // Student Receipting or Prospect Receipting (an applicant who pays before admission)
    const prospect = body.payerType === 'prospect';
    let payer;
    if (prospect) {
        const a = await prospectOf(db, body.applicationId);
        payer = { id: a.id, admNo: a.reference || '', name: applicationName(a), type: 'prospect', applicationId: a.id };
    } else {
        const student = await studentOf(db, body.studentId);
        payer = { id: student.id, admNo: student.adm_no, name: nameOf(student), type: 'student', applicationId: null };
    }

    for (let attempt = 0; ; attempt++) {
        // The next receipt number; two payments at the same moment collide on the unique number, and the second tries again
        const receiptNo = await nextReceiptNo(db);
        try {
            const { rows } = await db.query(`INSERT INTO ${T('payments')} (id, receipt_no, student_id, adm_no, student_name, amount, method,
                    reference, paid_on, term, note, created_by, deposit_to, paid_by, bank_charges, payer_type, application_id)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
                RETURNING ${PAYMENT_COLUMNS}`,
                [newId('pay'), receiptNo, payer.id, payer.admNo, payer.name, amount, method, reference || null, paidOn,
                    term || null, note || null, session.account.username, depositTo ? depositTo.label : null, paidBy || null, bankCharges,
                    payer.type, payer.applicationId]);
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
    const { rowCount } = await getPool().query(`UPDATE ${T(table)} SET voided = true, void_reason = $2, voided_at = now(), voided_by = $3
        WHERE id = $1 AND NOT voided`, [id, reason, session.account.username]);
    if (!rowCount) throw problem('It was not found, or it was already reversed.', 404);
}

/* ---------- Charges and the fee structure ---------- */
async function addCharge(session, body) {
    const amount = money(body.amount);
    if (amount === 0) throw problem('The amount cannot be zero.');
    if (Math.abs(amount) > MAX_AMOUNT) throw problem('That amount is too large. Check it and try again.');
    // A waiver or bursary (a negative charge) is a decision for those who manage the fees
    if (amount < 0) await need(session, 'finance.edit');
    const student = await studentOf(getPool(), body.studentId);
    const description = text(body.description, 'The description', { required: true });
    const term = text(body.term, 'The semester', { max: 100 });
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

async function discountsFor(db, studentId) {
    const student = await studentOf(db, studentId);
    const [{ rows: defs }, { rows: charges }, { rows: types }, info] = await Promise.all([
        db.query(`SELECT id, discount_type AS "discountType", coalesce(course, '') AS course, coalesce(fee_type, '') AS "feeType", coalesce(period, '') AS period,
                coalesce(school, '') AS school, calculated_as AS "calculatedAs", value::float8 AS value FROM ${T('discount_amounts')} ORDER BY discount_type`),
        db.query(`SELECT term, description, amount::float8 AS amount FROM ${T('charges')} WHERE student_id = $1 AND NOT voided`, [student.id]),
        db.query(`SELECT lower(trim(fee_name)) AS name, upper(coalesce(discount_eligible, '')) AS eligible FROM ${T('fee_types')}`),
        schoolOf(db, student.admission_course)
    ]);
    const same = (a, b) => String(a || '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const noDiscount = new Set(types.filter(t => t.eligible.startsWith('N')).map(t => t.name));
    const out = [];
    for (const d of defs) {
        if (d.course && !same(d.course, student.admission_course)) continue;
        if (d.school && info.school && !same(d.school, info.school)) continue;
        if (d.feeType && noDiscount.has(d.feeType.trim().toLowerCase())) continue;
        const terms = d.period ? [d.period] : [...new Set(charges.map(c => c.term || ''))];
        for (const term of terms) {
            const base = round2(charges.filter(c => c.amount > 0 && same(c.term, term) && !noDiscount.has(String(c.description).trim().toLowerCase())
                && (!d.feeType || same(c.description, d.feeType))).reduce((s, c) => s + c.amount, 0));
            if (base <= 0) continue;
            const amount = Math.min(base, round2(d.calculatedAs === 'PERCENT' ? base * d.value / 100 : d.value));
            if (amount <= 0) continue;
            const description = `Discount: ${d.discountType} (${d.feeType || 'all fees'})`;
            out.push({ id: d.id + '|' + term, discountType: d.discountType, feeType: d.feeType, term, calculatedAs: d.calculatedAs, value: d.value, base, amount, description,
                given: charges.some(c => c.amount < 0 && same(c.term, term) && same(c.description, description)) });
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
        db.query(`SELECT bank_name AS "bankName", branch, account_name AS "accountName", account_number AS "accountNumber" FROM ${T('bank_accounts')}`)
    ]);
    // Names compared ignoring case and extra spaces ("School of  Cosmetology")
    const key = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const mine = key(st && st.school);
    const isMpesa = name => /M-?\s?PESA|PAYBILL|TILL/i.test(String(name || ''));
    /* One line per M-Pesa paybill / till, and one line per bank account with the methods that pay into it
       (School Payment Methods keeps one row per method, so the same bank would otherwise be listed again and again).
       An M-Pesa row without a paybill number says nothing to the student, so it is left out. */
    const out = [], seen = new Map();
    for (const m of methods.filter(m => !key(m.school) || !mine || key(m.school) === mine)) {
        if (isMpesa(m.method)) {
            if (!m.payNumber) continue;
            const id = 'mpesa|' + m.payNumber + '|' + key(m.accountFormat);
            if (!seen.has(id)) { seen.set(id, true); out.push({ kind: 'mpesa', method: m.method, payNumber: m.payNumber, accountFormat: m.accountFormat || '' }); }
            continue;
        }
        const bank = banks.find(b => key([b.bankName, b.accountNumber].filter(Boolean).join(' - ')) === key(m.bankAccount));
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
    const { rowCount } = await getPool().query(`INSERT INTO ${T('fee_structure')} (id, course, term, item, amount, created_by)
        SELECT 'fee-' || gen_random_uuid()::text, course, $2, item, amount, $3 FROM ${T('fee_structure')} WHERE lower(term) = lower($1)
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
        const { rows } = await client.query(`INSERT INTO ${T('charges')} (id, student_id, adm_no, term, description, amount, source, created_by)
            SELECT 'chg-' || gen_random_uuid()::text, s.id, s.adm_no, f.term, f.item, f.amount, 'structure', $3
            FROM ${T('students')} s
            JOIN ${T('fee_structure')} f ON lower(f.course) = lower(s.admission_course) AND lower(f.term) = lower($1)
            LEFT JOIN ${T('fee_types')} ft ON lower(trim(ft.fee_name)) = lower(trim(f.item))
                AND (coalesce(trim(ft.applies_to), '') = '' OR lower(trim(ft.applies_to)) = lower(trim(s.admission_course)))
            WHERE coalesce(s.active_student, 'yes') <> 'no' AND ($2 = '' OR lower(s.admission_course) = lower($2))
              AND (ft.id IS NULL OR (
                    upper(coalesce(ft.status, 'ACTIVE')) <> 'INACTIVE'                      -- an inactive Fee Type is not charged
                    AND upper(coalesce(ft.optional_fee, 'N')) NOT LIKE 'Y%'                 -- an optional fee is added by hand
                    AND NOT (upper(coalesce(ft.charge_once, 'N')) LIKE 'Y%' AND EXISTS (    -- charged once: not again in another semester
                        SELECT 1 FROM ${T('charges')} c WHERE c.student_id = s.id AND NOT c.voided
                            AND lower(c.description) = lower(f.item) AND lower(coalesce(c.term, '')) <> lower(f.term)))))
            ON CONFLICT DO NOTHING
            RETURNING student_id, amount::float8 AS amount`, [term, course, session.account.username]);
        await client.query(body.preview ? 'ROLLBACK' : 'COMMIT');
        return {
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
        const { rows } = await db.query(`SELECT item, amount::float8 AS amount FROM ${T('fee_structure')}
            WHERE course = $1 AND upper(term) = upper($2) ORDER BY item`, [st.course || '', term]);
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
                paid: round2(rows.filter(r => !r.voided).reduce((s, r) => s + r.amount, 0)), payments: rows });
        }
        if (a === 'balances') return send(res, 200, await balances(db, String(query.get('course') || '').trim()));
        if (a === 'student' && b) return send(res, 200, await statement(db, b));
        if (a === 'discounts' && b) return send(res, 200, await discountsFor(db, b));
        if (a === 'payment-methods') return send(res, 200, await paymentMethods(db));
        if (a === 'fee-types') return send(res, 200, await feeTypeNames(db, ''));
        if (a === 'fee-structure') {
            const { rows } = await db.query(`SELECT id, course, term, item, amount::float8 AS amount FROM ${T('fee_structure')}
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
        await need(session, 'finance.add');
        const input = await body();
        const result = await postFees(session, input);
        if (!input.preview) changed(['charges']);
        return send(res, 200, result);
    }
    if (a === 'fee-structure' || a === 'fee-structure-copy') {
        await need(session, 'finance.edit');
        if (method === 'POST' && a === 'fee-structure') await addFeeItem(session, await body());
        else if (method === 'POST' && a === 'fee-structure-copy') {
            const result = await copyTerm(session, await body());
            changed(['fee_structure']);
            return send(res, 200, result);
        } else if (method === 'PUT' && a === 'fee-structure' && b) {
            const fields = await feeItemFields(await body());
            const { rows: [row] } = await db.query(`SELECT course, item FROM ${T('fee_structure')} WHERE id = $1`, [b]);
            if (!row) throw problem('That fee item was not found.', 404);
            const amount = fields.amount;
            // Renaming must still give a Fee Type; changing only the amount of an older free-typed item is allowed
            const item = fields.item.toLowerCase() === row.item.toLowerCase() ? row.item : await asFeeType(row.course, fields.item);
            try {
                const { rowCount } = await db.query(`UPDATE ${T('fee_structure')} SET item = $2, amount = $3 WHERE id = $1`, [b, item, amount]);
                if (!rowCount) throw problem('That fee item was not found.', 404);
            } catch (err) {
                if (err.code === '23505') throw problem(`${item} is already in this course and term.`, 409);
                throw err;
            }
        } else if (method === 'DELETE' && a === 'fee-structure' && b) {
            await db.query(`DELETE FROM ${T('fee_structure')} WHERE id = $1`, [b]);
        } else {
            return send(res, 404, { error: 'Unknown request' });
        }
        changed(['fee_structure']);
        return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'Unknown request' });
}