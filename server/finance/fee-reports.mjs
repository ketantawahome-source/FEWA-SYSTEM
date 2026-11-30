/* ---------- Manage Finance > Payments: Allocate, Report and Send (owner's examples, 2026-12-01) ----------
   - Allocation: which fees (charges) each receipt pays. A receipt shared by hand on the Allocate tab keeps that share
     (payments.allocation); every other receipt (and every waiver) is spread automatically over the oldest unpaid fees
     first (by semester, then by date). Nothing is stored for the automatic part: it is worked out each time, so it is
     always up to date. Cash Basis receipts are income for one fee and are not allocated; prospect receipts are allocated
     once the prospect is admitted.
   - Reports: one student (statement, explain a balance, reprocess), documents (receipt, invoice by number) and the
     year / course reports (year balances, student invoices, year invoices, vote summary, periodic balances).
     The page turns the rows into PDF or Excel.
   - Send: fee reminders by email (EmailJS, as the system's other emails); SMS is prepared only (no SMS provider yet).
   An invoice is the fees of one student in one semester; its number is INV-<AdmNo>-S<semester>, e.g. INV-HD01/001/2026-S1. */
import { T } from '../core/database.mjs';
import { sendSystemEmail } from '../messaging/email.mjs';

const problem = (message, status = 400) => Object.assign(new Error(message), { status });
const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const norm = v => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const same = (a, b) => norm(a) === norm(b);
const semesterNo = term => Number((String(term || '').match(/(\d+)/) || [])[1]) || 0;
// YEAR 1 = SEMESTER 1-3, YEAR 2 = SEMESTER 4-6 ... (3 semesters a year, as the Semester Schedule)
const yearOfTerm = term => Math.ceil(semesterNo(term) / 3) || 0;
const nameOf = s => [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' ');
export const invoiceNo = (admNo, term) => `INV-${admNo}-S${semesterNo(term) || 1}`;

/* ---------- Which fee structure lines apply to which student (billing, proforma, registration fee check) ----------
   A line of the fee structure is for a course and a period, and may be narrowed to a batch, a group (Student Type), a cohort
   (a student list of Fee Setup > Lists) and NEW or CONTINUING students ('' = everyone; NEW = not yet billed by the fee
   structure in another period). For each student and fee the most specific line that fits is taken.
   termParam / where: SQL text for the period ($n) and extra conditions on the student "s". Gives student_id, adm_no, term, item, amount. */
export function structureForStudents(termParam, where = 'true') {
    return `SELECT DISTINCT ON (s.id, lower(f.item)) s.id AS student_id, s.adm_no, s.admission_course, f.term, f.item, f.amount
        FROM ${T('students')} s
        JOIN ${T('fee_structure')} f ON lower(f.course) = lower(s.admission_course) AND lower(f.term) = lower(${termParam})
        WHERE (${where})
          AND (f.batch = '' OR lower(trim(f.batch)) = lower(trim(coalesce(s."group", ''))))
          AND (f.student_type = '' OR lower(trim(f.student_type)) = lower(trim(coalesce(s.student_type, ''))))
          AND (f.cohort = '' OR EXISTS (SELECT 1 FROM ${T('list_members')} m JOIN ${T('student_lists')} l ON l.id = m.list_id
                WHERE m.student_id = s.id AND lower(trim(l.title)) = lower(trim(f.cohort))))
          AND (f.cohort_filter = '' OR (upper(f.cohort_filter) = 'NEW STUDENTS') = NOT EXISTS (SELECT 1 FROM ${T('charges')} c
                WHERE c.student_id = s.id AND NOT c.voided AND c.source = 'structure' AND lower(coalesce(c.term, '')) <> lower(f.term)))
        ORDER BY s.id, lower(f.item), ((f.batch <> '')::int + (f.student_type <> '')::int + (f.cohort <> '')::int + (f.cohort_filter <> '')::int) DESC`;
}

/* ---------- The allocation of one student's receipts ----------
   rows: { charges: [{ id, term, description, amount, createdAt }], payments: [{ id, receiptNo, amount, paidOn, createdAt,
   allocation, model }] } (not voided). Returns { fees, receipts, credit }:
   fees: the charges owed, each with allocated (paid) and balance; receipts: each accrual receipt with its lines
   [{ chargeId, amount }], manual and unallocated; credit: money not used by any fee (paid in advance). */
export function allocate({ charges, payments }) {
    const owed = charges.filter(c => c.amount > 0)
        .sort((a, b) => semesterNo(a.term) - semesterNo(b.term) || String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
    const left = new Map(owed.map(c => [c.id, c.amount]));
    const accrual = payments.filter(p => p.model !== 'CASH');
    const receipts = new Map(accrual.map(p => [p.id, { id: p.id, receiptNo: p.receiptNo, amount: p.amount, paidOn: p.paidOn, manual: false, lines: [] }]));
    const take = (key, chargeId, wanted) => {
        const amount = round2(Math.min(wanted, left.get(chargeId) || 0));
        if (amount <= 0) return 0;
        left.set(chargeId, round2(left.get(chargeId) - amount));
        if (key) receipts.get(key).lines.push({ chargeId, amount });
        return amount;
    };
    // 1. receipts shared by hand
    for (const p of accrual) {
        if (!Array.isArray(p.allocation) || !p.allocation.length) continue;
        receipts.get(p.id).manual = true;
        for (const line of p.allocation) take(p.id, String(line.chargeId), Number(line.amount) || 0);
    }
    // 2. waivers and the other receipts, oldest first, over the oldest unpaid fees
    // (a hand-shared receipt's part that was not shared goes the same way, so no money is left unused while fees are owed)
    const shared = id => receipts.get(id).lines.reduce((s, l) => s + l.amount, 0);
    const credits = [...charges.filter(c => c.amount < 0).map(c => ({ key: null, amount: -c.amount, at: String(c.createdAt).slice(0, 10) })),
        ...accrual.map(p => ({ key: p.id, amount: round2(p.amount - (receipts.get(p.id).manual ? shared(p.id) : 0)), at: String(p.paidOn).slice(0, 10) }))
            .filter(c => c.amount > 0)]
        .sort((a, b) => a.at.localeCompare(b.at));
    let credit = 0;
    for (const c of credits) {
        let rest = c.amount;
        for (const fee of owed) { if (rest <= 0) break; rest = round2(rest - take(c.key, fee.id, rest)); }
        credit = round2(credit + rest);
    }
    const list = [...receipts.values()].map(r => ({ ...r, unallocated: round2(r.amount - r.lines.reduce((s, l) => s + l.amount, 0)) }));
    return {
        fees: owed.map(c => ({ ...c, allocated: round2(c.amount - left.get(c.id)), balance: left.get(c.id) })),
        receipts: list, credit
    };
}

// The charges and payments (not voided) of some students, by student
async function rowsOf(db, ids) {
    const byStudent = new Map(ids.map(id => [id, { charges: [], payments: [] }]));
    if (!ids.length) return byStudent;
    const [c, p] = await Promise.all([
        // dates as text (YYYY-MM-DDTHH:MI:SS, Kenya time) so they sort and show the same everywhere
        db.query(`SELECT id, student_id, term, description, amount::float8 AS amount,
                to_char(created_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:MI:SS') AS "createdAt"
            FROM ${T('charges')} WHERE NOT voided AND student_id = ANY($1)`, [ids]),
        db.query(`SELECT id, student_id, receipt_no AS "receiptNo", amount::float8 AS amount, paid_on::text AS "paidOn",
                to_char(created_at AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:MI:SS') AS "createdAt",
                allocation, coalesce(receipting_model, 'ACCRUAL') AS model, income_fee AS "incomeFee"
            FROM ${T('payments')} WHERE NOT voided AND student_id = ANY($1)`, [ids])]);
    c.rows.forEach(r => byStudent.get(r.student_id)?.charges.push(r));
    p.rows.forEach(r => byStudent.get(r.student_id)?.payments.push(r));
    return byStudent;
}

async function studentRow(db, id) {
    const { rows } = await db.query(`SELECT id, adm_no, first_name, middle_name, last_name, admission_course, "group", enrollment, active_student
        FROM ${T('students')} WHERE id = $1`, [String(id || '')]);
    if (!rows.length) throw problem('That student was not found.', 404);
    return rows[0];
}
const studentInfo = s => ({ id: s.id, admNo: s.adm_no, name: nameOf(s), course: s.admission_course || '', batch: s.group || '', intake: s.enrollment || '' });

/* ---------- Allocate ---------- */
export async function allocationOfReceipt(db, receiptNo) {
    const no = String(receiptNo || '').trim();
    if (!no) throw problem('Type a receipt number.');
    const { rows } = await db.query(`SELECT id, receipt_no AS "receiptNo", student_id, amount::float8 AS amount, paid_on::text AS "paidOn", voided,
            coalesce(payer_type, 'student') AS "payerType", coalesce(receipting_model, 'ACCRUAL') AS model, income_fee AS "incomeFee", term,
            allocated_by AS "allocatedBy", allocated_at AS "allocatedAt"
        FROM ${T('payments')} WHERE upper(receipt_no) = upper($1)`, [no]);
    const p = rows[0];
    if (!p) throw problem(`No receipt ${no} was found.`, 404);
    if (p.voided) throw problem(`Receipt ${p.receiptNo} was reversed: it cannot be allocated.`);
    if (p.payerType === 'prospect') throw problem(`Receipt ${p.receiptNo} is a prospect's: it can be allocated once the prospect is admitted.`);
    if (p.model === 'CASH') throw problem(`Receipt ${p.receiptNo} is Cash Basis (income for ${p.incomeFee}): it is not shared between fees.`);
    const s = await studentRow(db, p.student_id);
    const data = (await rowsOf(db, [s.id])).get(s.id);
    const result = allocate(data);
    const mine = result.receipts.find(r => r.id === p.id) || { lines: [], manual: false, unallocated: p.amount };
    // what OTHER hand-shared receipts hold on each fee (the most this receipt can take is the rest)
    const otherManual = new Map();
    result.receipts.filter(r => r.manual && r.id !== p.id).forEach(r => r.lines.forEach(l => otherManual.set(l.chargeId, round2((otherManual.get(l.chargeId) || 0) + l.amount))));
    const here = new Map(mine.lines.map(l => [l.chargeId, l.amount]));
    return {
        receipt: { id: p.id, receiptNo: p.receiptNo, amount: p.amount, paidOn: p.paidOn, term: p.term || '', manual: mine.manual,
            unallocated: mine.unallocated, allocatedBy: p.allocatedBy, allocatedAt: p.allocatedAt },
        student: studentInfo(s),
        batches: s.group ? [s.group] : [],
        periods: [...new Set(result.fees.map(f => f.term || ''))].sort((a, b) => semesterNo(a) - semesterNo(b)),
        fees: result.fees.map(f => ({ id: f.id, term: f.term || '', description: f.description, amount: f.amount,
            byOthers: round2(f.allocated - (here.get(f.id) || 0)), here: here.get(f.id) || 0,
            most: round2(f.amount - (otherManual.get(f.id) || 0)) }))
    };
}

export async function saveAllocation(db, session, paymentId, body) {
    const { rows: [p] } = await db.query(`SELECT id, receipt_no, student_id, amount::float8 AS amount, voided, coalesce(payer_type, 'student') AS payer,
        coalesce(receipting_model, 'ACCRUAL') AS model FROM ${T('payments')} WHERE id = $1`, [String(paymentId || '')]);
    if (!p || p.voided || p.payer === 'prospect' || p.model === 'CASH') throw problem('That receipt cannot be allocated.', 404);
    const lines = (Array.isArray(body.lines) ? body.lines : []).map(l => ({ chargeId: String(l.chargeId || ''), amount: round2(Number(l.amount) || 0) }))
        .filter(l => l.amount !== 0);
    if (lines.some(l => l.amount < 0 || !Number.isFinite(l.amount))) throw problem('Amounts must be 0 or more.');
    const total = round2(lines.reduce((s, l) => s + l.amount, 0));
    if (total > p.amount) throw problem(`The shares add up to KES ${total.toLocaleString('en-US')}, more than the receipt (KES ${p.amount.toLocaleString('en-US')}).`);
    const data = (await rowsOf(db, [p.student_id])).get(p.student_id);
    for (const l of lines) {
        const fee = data.charges.find(c => c.id === l.chargeId && c.amount > 0);
        if (!fee) throw problem('One of the fees is no longer on the student\'s account. List the fees again.');
        const others = data.payments.filter(x => x.id !== p.id && x.model !== 'CASH' && Array.isArray(x.allocation))
            .flatMap(x => x.allocation).filter(a => String(a.chargeId) === fee.id).reduce((s, a) => s + (Number(a.amount) || 0), 0);
        if (round2(others + l.amount) > fee.amount) {
            throw problem(`${fee.description} (${fee.term}): at most KES ${round2(fee.amount - others).toLocaleString('en-US')} can go to it (other receipts already hold the rest).`);
        }
    }
    await db.query(`UPDATE ${T('payments')} SET allocation = $2, allocated_by = $3, allocated_at = now() WHERE id = $1`,
        [p.id, lines.length ? JSON.stringify(lines) : null, session.account.username]);
    return { receiptNo: p.receipt_no, manual: lines.length > 0, total };
}

/* ---------- One student: explain the balance, reprocess receipts ---------- */
export async function explainBalance(db, studentId) {
    const s = await studentRow(db, studentId);
    const data = (await rowsOf(db, [s.id])).get(s.id);
    const result = allocate(data);
    const terms = [...new Set(data.charges.map(c => c.term || ''))].sort((a, b) => semesterNo(a) - semesterNo(b));
    const byTerm = terms.map(term => {
        const fees = result.fees.filter(f => same(f.term, term));
        const waivers = round2(-data.charges.filter(c => c.amount < 0 && same(c.term, term)).reduce((t, c) => t + c.amount, 0));
        return { term, invoiceNo: invoiceNo(s.adm_no, term), charged: round2(fees.reduce((t, f) => t + f.amount, 0)), waivers,
            paid: round2(fees.reduce((t, f) => t + f.allocated, 0)), balance: round2(fees.reduce((t, f) => t + f.balance, 0)),
            fees: fees.map(f => ({ description: f.description, amount: f.amount, paid: f.allocated, balance: f.balance })) };
    });
    const feeName = new Map(result.fees.map(f => [f.id, `${f.description} (${f.term || '-'})`]));
    const cash = data.payments.filter(p => p.model === 'CASH');
    return {
        student: studentInfo(s), terms: byTerm,
        receipts: result.receipts.sort((a, b) => String(a.paidOn).localeCompare(String(b.paidOn))).map(r => ({ receiptNo: r.receiptNo, paidOn: r.paidOn, amount: r.amount,
            manual: r.manual, unallocated: r.unallocated, lines: r.lines.map(l => ({ fee: feeName.get(l.chargeId) || '', amount: l.amount })) })),
        cashBasis: cash.map(p => ({ receiptNo: p.receiptNo, paidOn: p.paidOn, amount: p.amount, incomeFee: p.incomeFee })),
        owing: round2(result.fees.reduce((t, f) => t + f.balance, 0)), credit: result.credit
    };
}

// Hand-shared receipts whose fee was reversed or removed lose that share (the rest goes back to automatic)
export async function reprocessReceipts(db, session, studentId) {
    const s = await studentRow(db, studentId);
    const data = (await rowsOf(db, [s.id])).get(s.id);
    const live = new Set(data.charges.filter(c => c.amount > 0).map(c => c.id));
    let fixed = 0;
    for (const p of data.payments.filter(x => Array.isArray(x.allocation) && x.allocation.length)) {
        const kept = p.allocation.filter(l => live.has(String(l.chargeId)));
        if (kept.length === p.allocation.length) continue;
        fixed++;
        await db.query(`UPDATE ${T('payments')} SET allocation = $2, allocated_by = $3, allocated_at = now() WHERE id = $1`,
            [p.id, kept.length ? JSON.stringify(kept) : null, session.account.username]);
    }
    return { fixed, ...(await explainBalance(db, s.id)) };
}

/* ---------- Find a document: an invoice by its number ---------- */
export async function invoiceByNo(db, number) {
    const m = String(number || '').trim().match(/^INV-(.+)-S(\d{1,2})$/i);
    if (!m) throw problem('An invoice number looks like INV-<AdmNo>-S<semester>, e.g. INV-HD01/001/2026-S1.');
    const { rows } = await db.query(`SELECT id FROM ${T('students')} WHERE upper(trim(adm_no)) = upper(trim($1)) LIMIT 1`, [m[1]]);
    if (!rows.length) throw problem(`No student with AdmNo ${m[1]}.`, 404);
    const e = await explainBalance(db, rows[0].id);
    const term = e.terms.find(t => semesterNo(t.term) === Number(m[2]));
    if (!term) throw problem(`${e.student.name} has no fees in SEMESTER ${Number(m[2])}.`, 404);
    return { student: e.student, ...term };
}

/* ---------- Year and course reports, periodic balances, reminders: the students and their figures ----------
   f: { course, year (1, 2...), intake, batch, period, feeType, students (active | inactive | all), studentId, list } */
async function studentsFor(db, f) {
    const where = ['true'], params = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replace('?', '$' + params.length)); };
    if (f.studentId) add('s.id = ?', f.studentId);
    if (f.course) add(`lower(trim(s.admission_course)) = lower(trim(?))`, f.course);
    if (f.intake) add(`lower(trim(s.enrollment)) = lower(trim(?))`, f.intake);
    if (f.batch) add(`lower(trim(s."group")) = lower(trim(?))`, f.batch);
    if (f.studentType) add(`lower(trim(s.student_type)) = lower(trim(?))`, f.studentType);
    if ((f.students || 'active') === 'active') where.push(`coalesce(s.active_student, 'yes') <> 'no'`);
    else if (f.students === 'inactive') where.push(`s.active_student = 'no'`);
    if (f.list) add(`s.id IN (SELECT m.student_id FROM ${T('list_members')} m JOIN ${T('student_lists')} l ON l.id = m.list_id
        WHERE lower(trim(l.title)) = lower(trim(?)))`, f.list);
    const { rows } = await db.query(`SELECT s.id, s.adm_no, s.first_name, s.middle_name, s.last_name, s.admission_course, s."group", s.enrollment,
            s.active_student, s.email, s.phone, s.father_email, s.mother_email, s.guardian_email, s.father_phone, s.mother_phone, s.guardian_phone,
            s.father_first_name, s.mother_first_name, s.guardian_first_name
        FROM ${T('students')} s WHERE ${where.join(' AND ')} ORDER BY s.adm_no LIMIT 5000`, params);
    return rows;
}
const termFits = (f, term) => (!f.period || same(term, f.period)) && (!f.year || yearOfTerm(term) === Number(f.year));
const feeFits = (f, description) => !f.feeType || same(description, f.feeType);

// Each student's fees in the chosen period / year / fee type: charged, paid (allocated), balance, and the fee lines
async function figures(db, f) {
    const students = await studentsFor(db, f);
    const data = await rowsOf(db, students.map(s => s.id));
    return students.map(s => {
        const result = allocate(data.get(s.id));
        const fees = result.fees.filter(x => termFits(f, x.term) && feeFits(f, x.description));
        const charged = round2(fees.reduce((t, x) => t + x.amount, 0));
        const paid = round2(fees.reduce((t, x) => t + x.allocated, 0));
        const cash = data.get(s.id).payments.filter(p => p.model === 'CASH' && feeFits(f, p.incomeFee));
        return { s, fees, cash, charged, paid, balance: round2(charged - paid), credit: result.credit,
            percentPaid: charged > 0 ? Math.round(paid / charged * 1000) / 10 : 100 };
    });
}

export async function feeReport(db, kind, f) {
    const rows = await figures(db, f);
    const base = r => ({ admNo: r.s.adm_no, name: nameOf(r.s), course: r.s.admission_course || '', batch: r.s.group || '' });
    if (kind === 'year-balances') {
        return rows.filter(r => r.charged > 0 || r.paid > 0).map(r => ({ ...base(r), charged: r.charged, paid: r.paid, balance: r.balance, percentPaid: r.percentPaid }));
    }
    if (kind === 'student-invoices' || kind === 'year-invoices') {
        const out = [];
        for (const r of rows) {
            const terms = [...new Set(r.fees.map(x => x.term || ''))].sort((a, b) => semesterNo(a) - semesterNo(b));
            for (const term of terms) {
                const lines = r.fees.filter(x => same(x.term, term));
                const total = round2(lines.reduce((t, x) => t + x.amount, 0)), paid = round2(lines.reduce((t, x) => t + x.allocated, 0));
                out.push({ ...base(r), invoiceNo: invoiceNo(r.s.adm_no, term), term, total, paid, balance: round2(total - paid),
                    date: String(lines.map(x => x.createdAt).sort()[0] || '').slice(0, 10),
                    ...(kind === 'student-invoices' ? { lines: lines.map(x => ({ description: x.description, amount: x.amount, paid: x.allocated, balance: x.balance })) } : {}) });
            }
        }
        return out;
    }
    if (kind === 'vote-summary') {
        const votes = new Map();
        const vote = name => { const key = norm(name); if (!votes.has(key)) votes.set(key, { fee: name, students: new Set(), charged: 0, paid: 0, cash: 0 }); return votes.get(key); };
        for (const r of rows) {
            for (const x of r.fees) { const v = vote(x.description); v.students.add(r.s.id); v.charged = round2(v.charged + x.amount); v.paid = round2(v.paid + x.allocated); }
            // Cash Basis receipts are income for their fee (in the period's dates they were paid; not against the fees owed)
            for (const p of r.cash) { const v = vote(p.incomeFee || 'Other income'); v.cash = round2(v.cash + p.amount); }
        }
        return [...votes.values()].sort((a, b) => b.charged - a.charged)
            .map(v => ({ fee: v.fee, students: v.students.size, charged: v.charged, paid: v.paid, balance: round2(v.charged - v.paid),
                percentPaid: v.charged ? Math.round(v.paid / v.charged * 1000) / 10 : 0, cashIncome: v.cash }));
    }
    if (kind === 'periodic-balances') {
        const least = Math.max(0, Math.min(100, Number(f.percent) || 0));
        return rows.filter(r => r.charged > 0 && (!f.balanceOnly || r.balance > 0) && (r.balance / r.charged * 100) >= least - 1e-9)
            .map(r => ({ ...base(r), charged: r.charged, paid: r.paid, balance: r.balance, percentOwing: Math.round(r.balance / r.charged * 1000) / 10 }))
            .sort((a, b) => b.balance - a.balance);
    }
    throw problem('Unknown report.', 404);
}

/* ---------- Send: fee reminders ----------
   The message may use {name}, {first_name}, {admno}, {course}, {charged}, {paid}, {balance}, {fee}, {due_date}, {pay_by}, {college}. */
const contactOf = s => ({
    email: [s.email, s.guardian_email, s.father_email, s.mother_email].map(v => String(v || '').trim()).find(v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) || '',
    phone: [s.phone, s.guardian_phone, s.father_phone, s.mother_phone].map(v => String(v || '').trim()).find(v => v.replace(/\D/g, '').length >= 9) || ''
});
const kes = n => 'KES ' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

export async function prepareReminders(db, f, college) {
    const rows = await figures(db, f);
    const num = (v, d) => v === '' || v == null || !Number.isFinite(Number(v)) ? d : Number(v);
    const minB = num(f.minBalance, 0), maxB = num(f.maxBalance, Infinity), minP = num(f.minPercent, 0), maxP = num(f.maxPercent, 100);
    const message = String(f.message || '').slice(0, 1000), subject = String(f.subject || '').slice(0, 150);
    if (!message.trim()) throw problem('Type the message (or choose a template).');
    const due = /^\d{4}-\d{2}-\d{2}$/.test(String(f.dueDate || '')) ? String(f.dueDate).split('-').reverse().join('/') : '';
    return rows.filter(r => r.charged > 0 && r.balance >= minB && r.balance <= maxB && r.percentPaid >= minP && r.percentPaid <= maxP)
        .map(r => {
            const c = contactOf(r.s);
            const values = { name: nameOf(r.s), first_name: r.s.first_name || '', admno: r.s.adm_no, course: r.s.admission_course || '',
                charged: kes(r.charged), paid: kes(r.paid), balance: kes(r.balance), fee: f.feeType || 'fees', due_date: due || 'the due date',
                pay_by: due ? 'by ' + due : 'as soon as possible', college };
            const fill = text => text.replace(/\{(\w+)\}/g, (all, k) => k in values ? values[k] : all);
            return { studentId: r.s.id, admNo: r.s.adm_no, name: nameOf(r.s), course: r.s.admission_course || '', email: c.email, phone: c.phone,
                charged: r.charged, paid: r.paid, balance: r.balance, percentPaid: r.percentPaid, subject: fill(subject), text: fill(message) };
        });
}

// Sends prepared reminders by email; the address is looked up again here (never taken from the page)
export async function sendReminders(db, items) {
    const list = (Array.isArray(items) ? items : []).slice(0, 101);
    if (!list.length) throw problem('Nothing to send: prepare the reminders first.');
    if (list.length > 100) throw problem('Send at most 100 reminders at a time.');
    const results = [];
    for (const it of list) {
        const { rows: [s] } = await db.query(`SELECT id, adm_no, email, guardian_email, father_email, mother_email FROM ${T('students')} WHERE id = $1`, [String(it.studentId || '')]);
        if (!s) { results.push({ studentId: it.studentId, ok: false, text: 'Student not found' }); continue; }
        const to = contactOf(s).email;
        if (!to) { results.push({ studentId: s.id, ok: false, text: 'No email address on the student record' }); continue; }
        const text = String(it.text || '').slice(0, 1000), subject = String(it.subject || '').slice(0, 150);
        const ok = await sendSystemEmail(to, (subject ? subject + '\n\n' : '') + text);
        results.push({ studentId: s.id, ok, text: ok ? 'Sent to ' + to.replace(/^(.{2}).*@/, '$1•••@') : 'The email could not be sent (check Settings > email, EmailJS)' });
    }
    return { results, sent: results.filter(r => r.ok).length };
}

// The choices of the report / send filters: years of study, intakes, batches, student lists
export async function reportChoices(db) {
    const [intakes, batches, lists, terms] = await Promise.all([
        db.query(`SELECT DISTINCT trim(enrollment) AS v FROM ${T('students')} WHERE coalesce(trim(enrollment), '') <> '' ORDER BY 1`),
        db.query(`SELECT DISTINCT trim("group") AS v FROM ${T('students')} WHERE coalesce(trim("group"), '') <> '' ORDER BY 1 DESC`),
        db.query(`SELECT DISTINCT trim(title) AS v FROM ${T('student_lists')} WHERE coalesce(trim(title), '') <> '' ORDER BY 1`),
        db.query(`SELECT DISTINCT term AS v FROM ${T('charges')} WHERE coalesce(term, '') <> ''`)]);
    const most = Math.max(1, ...terms.rows.map(r => yearOfTerm(r.v)));
    return { intakes: intakes.rows.map(r => r.v), batches: batches.rows.map(r => r.v), lists: lists.rows.map(r => r.v),
        years: Array.from({ length: Math.max(3, most) }, (_, i) => i + 1) };
}
