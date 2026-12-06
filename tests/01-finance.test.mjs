/* Finance: access rights, fee structure, posting fees, payments, reversals, statements, the student's own statement */
import { client, mk, login, ok, finish, sql } from './helpers.mjs';

// first-time setup from this computer: three staff accounts
const setup = client('staff');
let r = await setup('PUT', '/values/fewaAccounts', { value: JSON.stringify([
    mk('a1', 'admin@t.com', 'Administrator', 'System Administrator', 'Admin#12345'),
    mk('a2', 'acc@t.com', 'Staff', 'Accountant', 'Acc#123456'),
    mk('a3', 'clerk@t.com', 'Staff', 'Clerk', 'Clerk#12345')]) });
ok(r.status === 200, 'first-time setup of accounts', JSON.stringify(r));

const admin = await login('admin@t.com', 'Admin#12345');
const acc = await login('acc@t.com', 'Acc#123456');
const clerk = await login('clerk@t.com', 'Clerk#12345');
const anon = client('staff');

const known = ['students.view', 'finance.view', 'finance.add', 'finance.edit', 'finance.void'].filter(k => k !== 'finance.void');
r = await admin('PUT', '/values/fewaRoleOperations', { value: JSON.stringify({
    Accountant: { assigned: ['students.view', 'finance.view', 'finance.add'], limits: { 'finance.add': 50000 }, known },
    Clerk: { assigned: ['students.view'], limits: {}, known } }) });
ok(r.status === 200, 'role rights saved');

for (const [id, adm, first] of [['s1', 'HD01/001/2026', 'Amina'], ['s2', 'HD01/002/2026', 'Brian'], ['s3', 'HD01/003/2026', 'Cate']]) {
    r = await admin('PUT', '/stores/students/' + id, { id, admNo: adm, firstName: first, lastName: 'Test', admissionCourse: 'Hair & Beauty', activeStudent: id === 's3' ? 'no' : 'yes' });
    if (r.status !== 200) throw new Error(JSON.stringify(r));
}

// access
r = await anon('GET', '/finance/summary'); ok(r.status === 403, 'logged-out cannot read finance', r.status);
r = await clerk('GET', '/finance/summary'); ok(r.status === 403, 'role without finance rights cannot read finance', r.status);
r = await acc('GET', '/finance/summary'); ok(r.status === 200, 'accountant can read finance', JSON.stringify(r));

// fee structure
r = await acc('POST', '/finance/fee-structure', { course: 'Hair & Beauty', term: 'Term 1 2027', item: 'Tuition', amount: 30000 });
ok(r.status === 403, 'accountant cannot edit the fee structure (needs finance.edit)', r.status);
for (const [item, amount] of [['Tuition', 30000], ['Registration', 5000]]) {
    r = await admin('POST', '/finance/fee-structure', { course: 'Hair & Beauty', term: 'Term 1 2027', item, amount }); ok(r.status === 200, 'admin adds fee item ' + item, JSON.stringify(r));
}
r = await admin('POST', '/finance/fee-structure', { course: 'hair & beauty', term: 'term 1 2027', item: 'TUITION', amount: 1 }); ok(r.status === 409, 'duplicate fee item refused (any capitals)', r.status);
r = await admin('POST', '/finance/fee-structure', { course: 'Hair & Beauty', term: 'Term 1 2027', item: 'Bad', amount: -5 }); ok(r.status === 400, 'negative fee amount refused', r.status);
r = await admin('GET', '/finance/fee-structure'); ok(r.data.length === 2 && r.data[0].amount === 30000, 'fee structure listed', JSON.stringify(r.data));
const tuitionId = r.data.find(f => f.item === 'Tuition').id;
r = await admin('PUT', '/finance/fee-structure/' + tuitionId, { item: 'Tuition', amount: 32000 }); ok(r.status === 200, 'fee amount changed');

// post fees
r = await acc('POST', '/finance/post-fees', { term: 'Term 1 2027', preview: true });
ok(r.status === 200 && r.data.charges === 4 && r.data.students === 2 && r.data.total === 74000, 'preview: 2 active students x 2 items (inactive skipped)', JSON.stringify(r.data));
r = await acc('GET', '/finance/balances'); ok(r.data.length === 0, 'preview changed nothing', JSON.stringify(r.data));
r = await acc('POST', '/finance/post-fees', { term: 'Term 1 2027' }); ok(r.data.charges === 4, 'fees posted', JSON.stringify(r.data));
r = await acc('POST', '/finance/post-fees', { term: 'Term 1 2027' }); ok(r.data.charges === 0, 'posting again adds nothing', JSON.stringify(r.data));

// payments
const pay = (c, b) => c('POST', '/finance/payment', { studentId: 's1', amount: 10000, method: 'MPESA', reference: 'qx7892kl', paidOn: '2026-11-10', term: 'Term 1 2027', ...b });
r = await pay(acc, {}); ok(r.status === 200 && r.data.receiptNo === 'REC-00001' && r.data.reference === 'QX7892KL', 'payment recorded, receipt REC-00001, reference capitalised', JSON.stringify(r));
const firstPayment = r.data.id;
r = await pay(acc, {}); ok(r.status === 409, 'same M-Pesa code refused', JSON.stringify(r));
r = await pay(acc, { reference: 'QX7892kl ' }); ok(r.status === 409, 'same code with different capitals/space refused', r.status);
r = await pay(acc, { reference: '' }); ok(r.status === 400, 'M-Pesa without a code refused', r.status);
r = await pay(acc, { reference: 'BIG1', amount: 60000 }); ok(r.status === 403, 'above the role limit refused', JSON.stringify(r));
r = await pay(admin, { reference: 'BIG1', amount: 60000 }); ok(r.status === 200, 'administrator has no limit', JSON.stringify(r));
const bigId = r.data.id;
r = await pay(acc, { reference: 'F1', paidOn: '2999-01-01' }); ok(r.status === 400, 'future date refused', r.status);
r = await pay(acc, { reference: 'F2', amount: -5 }); ok(r.status === 400, 'negative payment refused', r.status);
r = await pay(acc, { reference: 'F3', amount: 'abc' }); ok(r.status === 400, 'non-number refused', r.status);
r = await pay(acc, { reference: 'F4', method: 'BITCOIN' }); ok(r.status === 400, 'unknown method refused', r.status);
r = await pay(acc, { studentId: 'nobody', reference: 'F5' }); ok(r.status === 404, 'unknown student refused', r.status);
r = await pay(acc, { method: 'CASH', reference: '', amount: 2000 }); ok(r.status === 200 && r.data.receiptNo === 'REC-00003', 'cash needs no code', JSON.stringify(r));
r = await pay(clerk, { reference: 'C1' }); ok(r.status === 403, 'role without finance.add cannot record', r.status);

// statement and balance
r = await admin('GET', '/finance/student/s1');
ok(r.data.charged === 37000 && r.data.paid === 72000 && r.data.balance === -35000, 'statement: charged 37000, paid 72000, balance -35000', JSON.stringify([r.data.charged, r.data.paid, r.data.balance]));
// void
r = await acc('POST', `/finance/payment/${bigId}/void`, { reason: 'typed too much' }); ok(r.status === 403, 'accountant cannot void', r.status);
r = await admin('POST', `/finance/payment/${bigId}/void`, { reason: '' }); ok(r.status === 400, 'void needs a reason', r.status);
r = await admin('POST', `/finance/payment/${bigId}/void`, { reason: 'typed too much' }); ok(r.status === 200, 'administrator voids a payment');
r = await admin('POST', `/finance/payment/${bigId}/void`, { reason: 'again' }); ok(r.status === 404, 'cannot void twice', r.status);
r = await admin('GET', '/finance/student/s1'); ok(r.data.paid === 12000 && r.data.balance === 25000 && r.data.payments.some(p => p.voided && p.voidReason), 'voided payment leaves the balance, stays on the statement', JSON.stringify(r.data));
r = await pay(admin, { reference: 'BIG1', amount: 5000 }); ok(r.status === 200 && r.data.receiptNo === 'REC-00004', 'a voided reference can be used again; receipt numbers never reused', JSON.stringify(r));
// charges
r = await acc('POST', '/finance/charge', { studentId: 's2', description: 'Bursary', amount: -3000 }); ok(r.status === 403, 'accountant cannot give a waiver', r.status);
r = await admin('POST', '/finance/charge', { studentId: 's2', description: 'Bursary', amount: -3000, term: 'Term 1 2027' }); ok(r.status === 200, 'administrator gives a waiver');
r = await acc('POST', '/finance/charge', { studentId: 's2', description: 'Uniform', amount: 2500 }); ok(r.status === 200, 'accountant adds a charge');
r = await admin('GET', '/finance/student/s2'); ok(r.data.charged === 36500 && r.data.balance === 36500, 'balance after waiver and charge', JSON.stringify([r.data.charged, r.data.balance]));
// concurrency
const many = await Promise.all(Array.from({ length: 8 }, (_, i) => pay(acc, { reference: 'PAR' + i, amount: 100 })));
const receipts = many.map(m => m.data && m.data.receiptNo);
ok(many.every(m => m.status === 200) && new Set(receipts).size === 8, '8 simultaneous payments: all saved, 8 different receipts', JSON.stringify(receipts));
// reports
r = await admin('GET', '/finance/summary'); ok(r.data.collected > 0 && r.data.outstanding > 0 && r.data.owing === 2 && r.data.outstanding === 55700, 'summary', JSON.stringify(r.data));
r = await admin('GET', '/finance/payments?method=CASH'); ok(r.data.length === 1 && r.data[0].amount === 2000, 'register filter by method', JSON.stringify(r.data));
r = await admin('GET', '/finance/payments?q=amina'); ok(r.data.length >= 3, 'register search by name', r.data.length);
r = await admin('GET', '/finance/payments?from=2026-11-10&to=2026-11-10'); ok(r.data.length >= 2, 'register filter by date', r.data.length);
r = await admin('GET', '/finance/payments?from=bad'); ok(r.status === 400, 'bad date filter refused', r.status);
r = await admin('GET', '/finance/payments?voided=yes'); ok(r.data.some(p => p.voided), 'register can include reversed payments');
r = await admin('GET', '/finance/find?q=brian'); ok(r.data.length === 1 && r.data[0].admNo === 'HD01/002/2026', 'find student by name', JSON.stringify(r.data));
r = await admin('GET', '/finance/find?q=%25'); ok(r.data.length === 0, 'wildcard characters are plain text', JSON.stringify(r.data));
r = await admin('GET', '/finance/balances?course=hair%20%26%20beauty'); ok(r.data.length === 2 && r.data[0].balance >= r.data[1].balance, 'balances, most owing first', JSON.stringify(r.data));
// copy term
r = await admin('POST', '/finance/fee-structure-copy', { fromTerm: 'Term 1 2027', toTerm: 'Term 2 2027' }); ok(r.data.copied === 2, 'term copied', JSON.stringify(r));
r = await admin('POST', '/finance/fee-structure-copy', { fromTerm: 'Term 1 2027', toTerm: 'Term 2 2027' }); ok(r.data.copied === 0, 'copying twice adds nothing', JSON.stringify(r));
// injection attempts
r = await admin('GET', "/finance/find?q=' OR 1=1 --"); ok(r.status === 200 && r.data.length === 0, 'SQL text is plain text');
r = await admin('POST', '/finance/payment', { studentId: "s1'; DROP TABLE finance.payments;--", amount: 5, method: 'CASH' }); ok(r.status === 404, 'SQL in studentId refused', r.status);

// student portal
const tmp = await admin('POST', '/student-password', { studentId: 's1' });
const stu = await login('HD01/001/2026', tmp.data.password, 'student');
r = await stu('GET', '/finance/my-statement'); ok(r.status === 200 && r.data.student.id === 's1' && r.data.balance === 19200, 'student sees own statement', JSON.stringify(r.data && [r.data.balance]));
ok(r.data.payments.every(p => !p.voided && !('createdBy' in p)) && r.data.charges.every(c => !('createdBy' in c)), 'student sees no reversed rows and no staff names');
r = await stu('GET', '/finance/student/s2'); ok(r.status === 403, "student cannot open another student's statement", r.status);
r = await stu('GET', '/finance/summary'); ok(r.status === 403, 'student cannot read the summary', r.status);
r = await stu('POST', '/finance/payment', { studentId: 's1', amount: 1, method: 'CASH' }); ok(r.status === 403, 'student cannot record a payment', r.status);
r = await stu('GET', '/stores/payments'); ok(r.status !== 200 || r.data === null || r.data.error, 'money tables are not reachable as plain stores', r.status);
r = await admin('PUT', '/stores/payments/x', { id: 'x' }); ok(r.status >= 400, 'money rows cannot be written through the records API', r.status);
await finish();