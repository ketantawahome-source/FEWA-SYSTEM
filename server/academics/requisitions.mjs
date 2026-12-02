/* ---------- Academic Requisitions (owner's example, 2026-12-02) ----------
   A student asks the college for something about their studies from the Student Portal (Academics > Academic Requisition):
   an exemption from units, adding or dropping units, a special exam, a deferment, a change of course, moving to the next
   course level, or something else, with the reason. Staff see them in Academic Management > Academic Requisitions, verify
   them (right academics.verify "Verify Academic Requisitions") and approve or reject them (academics.approve "Approve
   Academic Requisitions"); for units, each unit asked for is approved or not. The student sees the status, the units
   approved and the comment. Table academics.requisitions (8-academics.sql, end); code SREQ-000001, SREQ-000002 ...
     GET    /api/my-requisitions          the student's own, the types, their course units and the courses
     POST   /api/my-requisitions          { type, units, toCourse, reason }  a new requisition (status Pending)
     DELETE /api/my-requisitions/:id      the student withdraws a Pending one (status Withdrawn)
     GET    /api/requisitions             staff: all of them (newest first)
     POST   /api/requisitions/:id/verify  { comment }                                  Pending -> Verified
     POST   /api/requisitions/:id/decide  { decision: approve|reject, approvedUnits, comment }  -> Approved / Rejected */
import { randomBytes } from 'node:crypto';
import { getAllRecords, getRecord, putRecord } from '../stores/stores.mjs';
import { mirrorChanged } from '../sync/mirror.mjs';
import { staffCan } from '../messaging/email.mjs';
import { registrationState } from './online-registration.mjs';

export const REQUISITION_TYPES = [
    { name: 'Exemption', units: true, hint: 'Units you have already done elsewhere (credit transfer)' },
    { name: 'Add Units', units: true, hint: 'Units you want to add to this semester' },
    { name: 'Drop Units', units: true, hint: 'Units you want to drop this semester' },
    { name: 'Special Exam / Retake', units: true, hint: 'Units you want to sit again or sit later' },
    { name: 'Deferment of Studies', units: false, hint: 'A break from your studies; say for how long and why' },
    { name: 'Change of Course', units: false, course: true, hint: 'The course you want to move to' },
    { name: 'Transit To Next Course Level', units: false, course: true, hint: 'The next course level you want to join' },
    { name: 'Other', units: false, hint: 'Anything else: explain it in the reason' }
];
const problem = (message, status = 400) => Object.assign(new Error(message), { status });
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const clean = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const courseLabel = c => c.labelSuffix && c.name ? `${c.name} (${c.labelSuffix})` : c.name;
const fullName = s => [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');

// The units of the student's course (Manage Units > Course units), with their titles and credit hours
async function courseUnitsOf(student) {
    const [mapped, units] = await Promise.all([getAllRecords('programme_units'), getAllRecords('units')]);
    const codes = [...new Set(mapped.filter(p => p.course === student.admissionCourse).map(p => String(p.unitCode || '').toUpperCase()).filter(Boolean))];
    return codes.map(code => { const u = units.find(x => same(x.code, code)) || {}; return { code, title: u.title || '', creditHours: u.creditHours ?? '' }; })
        .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}
async function nextCode() {
    const all = await getAllRecords('requisitions');
    const n = Math.max(0, ...all.map(r => Number((String(r.code || '').match(/^SREQ-(\d+)$/) || [])[1]) || 0)) + 1;
    return 'SREQ-' + String(n).padStart(6, '0');
}
const newest = list => list.sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));

/* ---------- The student ---------- */
async function myRequisitions(studentId) {
    const student = await getRecord('students', studentId);
    if (!student) throw problem('Your student record was not found. Please log in again.', 403);
    const courses = (((await getRecord('settings', 'courses')) || {}).items || []).filter(c => c.enabled !== 'NO' && c.name).map(courseLabel);
    return { types: REQUISITION_TYPES, units: await courseUnitsOf(student), courses: courses.filter(c => c !== student.admissionCourse),
        list: newest((await getAllRecords('requisitions')).filter(r => r.studentId === studentId)) };
}
async function newRequisition(studentId, body) {
    const student = await getRecord('students', studentId);
    if (!student) throw problem('Your student record was not found. Please log in again.', 403);
    if (student.activeStudent === 'no') throw problem('Your student account is not active. Please contact the college office.');
    const type = REQUISITION_TYPES.find(t => same(t.name, body.type));
    if (!type) throw problem('Choose the requisition type.');
    const reason = String(body.reason || '').trim().slice(0, 1500);
    if (reason.length < 5) throw problem('Write the reason for your requisition.');
    let units = [];
    if (type.units) {
        const mine = await courseUnitsOf(student);
        units = [...new Set((Array.isArray(body.units) ? body.units : []).map(c => String(c || '').trim().toUpperCase()).filter(Boolean))].slice(0, 30);
        if (!units.length) throw problem('Tick the units this requisition is for.');
        const wrong = units.filter(code => !mine.some(u => same(u.code, code)));
        if (wrong.length) throw problem(`Not a unit of your course: ${wrong.join(', ')}.`);
    }
    let toCourse = '';
    if (type.course) {
        toCourse = clean(body.toCourse, 200);
        if (!toCourse) throw problem('Choose the course.');
    }
    // the semester open now (Semester Schedule), when there is one
    let term = '';
    try { const st = await registrationState(studentId); term = st.termLabel || st.term || ''; } catch { }
    const id = Date.now().toString(36) + randomBytes(4).toString('hex');
    const record = { id, code: await nextCode(), studentId, admNo: student.admNo || '', studentName: fullName(student), course: student.admissionCourse || '',
        term, type: type.name, units, toCourse, reason, status: 'Pending', submittedAt: new Date().toISOString() };
    await putRecord('requisitions', id, record);
    mirrorChanged(['requisitions']);
    return record;
}
async function withdraw(studentId, id) {
    const r = await getRecord('requisitions', id);
    if (!r || r.studentId !== studentId) throw problem('That requisition was not found.', 404);
    if (r.status !== 'Pending') throw problem('Only a requisition still Pending can be withdrawn.');
    await putRecord('requisitions', id, { ...r, status: 'Withdrawn', decidedAt: new Date().toISOString(), decidedBy: 'Student (online)' });
    mirrorChanged(['requisitions']);
    return { ok: true };
}

/* ---------- Staff ---------- */
async function verify(session, id, body) {
    const r = await getRecord('requisitions', id);
    if (!r) throw problem('That requisition was not found.', 404);
    if (r.status !== 'Pending') throw problem(`It is ${r.status} already.`);
    const saved = { ...r, status: 'Verified', verifiedBy: session.account.username, verifiedAt: new Date().toISOString(), verifyComment: clean(body.comment, 1000) };
    await putRecord('requisitions', id, saved);
    mirrorChanged(['requisitions']);
    return saved;
}
async function decide(session, id, body) {
    const r = await getRecord('requisitions', id);
    if (!r) throw problem('That requisition was not found.', 404);
    if (!['Pending', 'Verified'].includes(r.status)) throw problem(`It is ${r.status} already.`);
    // not verified yet: the approver must also be allowed to verify (both done now)
    if (r.status === 'Pending' && !await staffCan(session, 'academics.verify')) throw problem('It must be verified first (Verify Academic Requisitions).', 403);
    const approve = body.decision === 'approve';
    const comment = clean(body.comment, 1000);
    if (!approve && !comment) throw problem('Write why it is rejected: the student sees this comment.');
    const asked = Array.isArray(r.units) ? r.units : [];
    const approvedUnits = approve ? [...new Set((Array.isArray(body.approvedUnits) ? body.approvedUnits : []).map(c => String(c).toUpperCase()))].filter(c => asked.includes(c)) : [];
    if (approve && asked.length && !approvedUnits.length) throw problem('Tick the units approved (or reject it).');
    const now = new Date().toISOString(), who = session.account.username;
    const saved = { ...r, status: approve ? 'Approved' : 'Rejected', approvedUnits, comment, decidedBy: who, decidedAt: now,
        ...(r.status === 'Pending' ? { verifiedBy: who, verifiedAt: now } : {}) };
    await putRecord('requisitions', id, saved);
    mirrorChanged(['requisitions']);
    return saved;
}

export async function handleRequisitions(method, parts, session, readBody, send, res) {
    const [area, id, action] = parts;
    if (area === 'my-requisitions') {
        if (!session || session.kind !== 'student') throw problem('Log in to the Student Portal first.', 403);
        if (method === 'GET') return send(res, 200, await myRequisitions(session.studentId));
        if (method === 'POST' && !id) return send(res, 200, await newRequisition(session.studentId, await readBody() || {}));
        if (method === 'DELETE' && id) return send(res, 200, await withdraw(session.studentId, id));
    }
    if (area === 'requisitions') {
        if (!session || session.kind !== 'staff') throw problem('Not allowed.', 403);
        if (method === 'GET' && !id) {
            if (!await staffCan(session, 'academics.verify', 'academics.approve')) throw problem('Your role needs Verify or Approve Academic Requisitions.', 403);
            return send(res, 200, { types: REQUISITION_TYPES, list: newest(await getAllRecords('requisitions')),
                mayVerify: await staffCan(session, 'academics.verify'), mayApprove: await staffCan(session, 'academics.approve') });
        }
        if (method === 'POST' && id && action === 'verify') {
            if (!await staffCan(session, 'academics.verify')) throw problem('Your role needs Verify Academic Requisitions.', 403);
            return send(res, 200, await verify(session, id, await readBody() || {}));
        }
        if (method === 'POST' && id && action === 'decide') {
            if (!await staffCan(session, 'academics.approve')) throw problem('Your role needs Approve Academic Requisitions.', 403);
            return send(res, 200, await decide(session, id, await readBody() || {}));
        }
    }
    return send(res, 404, { error: 'Unknown request' });
}
