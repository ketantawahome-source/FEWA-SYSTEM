/* Security: a role never set up can only open and read; two students cannot share an AdmNo */
import { client, mk, login, ok, finish, sql, sha } from './helpers.mjs';

// the admin from 01-finance.test.mjs adds a staff member whose job title has no rights set up in Role Operations
const admin = await login('admin@t.com', 'Admin#12345');
let r = await admin('GET', '/values');
const accounts = JSON.parse(r.data.fewaAccounts);
accounts.push(mk('a9', 'new@t.com', 'Staff', 'Brand New Role', 'New#123456'));
r = await admin('PUT', '/values/fewaAccounts', { value: JSON.stringify(accounts) });
ok(r.status === 200, 'staff member with an unset-up role added', JSON.stringify(r));
// (the server ignores a password hash sent this way, so it is put in the table directly, as a Reset Password would)
await sql(`UPDATE staff.staff SET salt = 'sa9', hash = $1, must_change_password = false WHERE id = 'a9'`, [sha('sa9:New#123456')]);
const rookie = await login('new@t.com', 'New#123456');

// open and read: allowed
r = await rookie('GET', '/finance/summary'); ok(r.status === 200, 'unset role can open Manage Finance (view)', JSON.stringify(r));
r = await rookie('GET', '/stores/students'); ok(r.status === 200, 'unset role can read students', r.status);
// change: refused
r = await rookie('POST', '/finance/payment', { studentId: 's1', amount: 100, method: 'CASH', paidOn: '2026-11-10', term: 'Term 1 2027' });
ok(r.status === 403, 'unset role cannot record a payment', JSON.stringify(r));
r = await rookie('PUT', '/stores/students/s1', { id: 's1', admNo: 'HD01/001/2026', firstName: 'Hacked', lastName: 'Test', admissionCourse: 'Hair & Beauty' });
ok(r.status === 403, 'unset role cannot change a student', JSON.stringify(r));
r = await rookie('POST', '/finance/fee-structure', { course: 'Hair & Beauty', term: 'Term 1 2027', item: 'Tuition', amount: 1 });
ok(r.status === 403, 'unset role cannot change the fee structure', JSON.stringify(r));
const name = (await sql(`SELECT first_name FROM students.students WHERE id = 's1'`)).rows[0].first_name;
ok(name === 'Amina', 'the student was not changed', name);

// once an administrator sets the role up, its rights work
r = await admin('GET', '/values');
const ops = JSON.parse(r.data.fewaRoleOperations);
ops['Brand New Role'] = { assigned: ['students.view', 'finance.view', 'finance.add'], limits: {}, known: ['students.view', 'finance.view', 'finance.add'] };
r = await admin('PUT', '/values/fewaRoleOperations', { value: JSON.stringify(ops) });
r = await rookie('POST', '/finance/payment', { studentId: 's1', amount: 100, method: 'CASH', paidOn: '2026-11-10', term: 'Term 1 2027' });
ok(r.status !== 403, 'after set-up the role is no longer refused for its rights (a payment can still be refused for other reasons)', JSON.stringify(r));

// AdmNo: one per student (capitals and spaces ignored)
r = await admin('PUT', '/stores/students/s90', { id: 's90', admNo: ' hd01/001/2026 ', firstName: 'Copy', lastName: 'Cat', admissionCourse: 'Hair & Beauty' });
ok(r.status === 409 && /already has this AdmNo/.test(r.data.error), 'a repeated AdmNo is refused with a clear message', JSON.stringify(r));
r = await admin('PUT', '/stores/students/s91', { id: 's91', admNo: 'HD01/091/2026', firstName: 'New', lastName: 'Student', admissionCourse: 'Hair & Beauty' });
ok(r.status === 200, 'a new AdmNo is accepted', JSON.stringify(r));
r = await admin('PUT', '/stores/students/s91', { id: 's91', admNo: 'HD01/091/2026', firstName: 'Renamed', lastName: 'Student', admissionCourse: 'Hair & Beauty' });
ok(r.status === 200, 'saving the same student again is fine', JSON.stringify(r));
r = await admin('PUT', '/stores/students/s92', { id: 's92', admNo: '', firstName: 'No', lastName: 'Number', admissionCourse: 'Hair & Beauty' });
ok(r.status === 200, 'a student with no AdmNo yet is allowed', JSON.stringify(r));
r = await admin('PUT', '/stores/students/s93', { id: 's93', admNo: '', firstName: 'No2', lastName: 'Number', admissionCourse: 'Hair & Beauty' });
ok(r.status === 200, 'several students with no AdmNo yet are allowed', JSON.stringify(r));
await finish();