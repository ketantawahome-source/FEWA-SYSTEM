/* Discounts of Fee Setup given on a statement; the student's How to Pay from School Payment Methods */
import { client, mk, login, ok, finish, sql } from './helpers.mjs';

await sql(`TRUNCATE finance.fee_types, finance.discount_amounts, finance.bank_accounts, finance.school_payment_methods, settings.courses`);
await sql(`INSERT INTO settings.courses (id, name, institute, enabled) VALUES ('c1','Hair & Beauty','Hair School','YES'),('c2','Fashion Design','Other School','YES');
INSERT INTO finance.fee_types (id, fee_name, applies_to, priority, status, discount_eligible) VALUES ('f1','Tuition','',1,'ACTIVE','Y'),('f2','Registration','',2,'ACTIVE','N');
INSERT INTO finance.discount_amounts (id, discount_type, course, fee_type, period, calculated_as, value, school) VALUES
 ('d1','Sibling discount','Hair & Beauty','Tuition','','PERCENT',10,''),
 ('d2','Bursary','','','Term 1 2027','AMOUNT',1000,''),
 ('d3','Fashion only','Fashion Design','Tuition','','PERCENT',50,''),
 ('d4','Reg discount','','Registration','','PERCENT',50,''),
 ('d5','Other school bursary','','','','AMOUNT',500,'Other School');
INSERT INTO finance.bank_accounts (id, bank_name, branch, account_name, account_number, status) VALUES ('b1','KCB','Nairobi','FEWA College','1234567890','ACTIVE');
INSERT INTO finance.school_payment_methods (id, school, payment_method, bank_account, pay_number, account_format, status) VALUES
 ('m1','Hair School','M-PESA','','400200','Student AdmNo','ACTIVE'),('m2','Hair School','BANK DEPOSIT','KCB - 1234567890','','','ACTIVE'),('m3','Other School','M-PESA','','999999','','ACTIVE');
`);

const admin = await login('admin@t.com', 'Admin#12345');
let r = await admin('GET', '/finance/discounts/s1');
console.log(JSON.stringify(r.data), r.status); console.log(JSON.stringify(r.data.map(d => [d.discountType, d.feeType, d.term, d.base, d.amount, d.given])));
const names = r.data.map(d => d.discountType);
ok(names.includes('Sibling discount') && names.includes('Bursary') && !names.includes('Fashion only') && !names.includes('Reg discount'), 'right discounts offered (course, eligibility)');
const sib = r.data.find(d => d.discountType === 'Sibling discount' && d.term === 'Term 1 2027');
ok(sib && sib.base === 32000 && sib.amount === 3200, '10% of Tuition = 3200', JSON.stringify(sib));
const bur = r.data.find(d => d.discountType === 'Bursary');
ok(bur && bur.amount === 1000, 'fixed bursary 1000', JSON.stringify(bur));
const before = (await admin('GET', '/finance/student/s1')).data.balance;
r = await admin('POST', '/finance/charge', { studentId: 's1', description: sib.description, term: sib.term, amount: -sib.amount });
ok(r.status === 200, 'discount given as a waiver', JSON.stringify(r));
const after = (await admin('GET', '/finance/student/s1')).data.balance;
ok(Math.round((before - after) * 100) === 320000, 'balance down by 3200', before + ' ' + after);
r = await admin('GET', '/finance/discounts/s1');
ok(r.data.find(d => d.id === sib.id).given === true, 'shown as Given afterwards');
const tmp = await admin('POST', '/student-password', { studentId: 's1' });
const stu = await login('HD01/001/2026', tmp.data.password, 'student');
r = await stu('GET', '/finance/my-pay-details');
console.log(JSON.stringify(r.data));
ok(r.status === 200 && r.data.length === 2 && r.data.some(m => m.payNumber === '400200') && r.data.some(m => m.accountNumber === '1234567890' && m.bankName === 'KCB'), 'student sees own school payment details only', JSON.stringify(r.data));
r = await stu('GET', '/finance/discounts/s1'); ok(r.status === 403, 'student cannot see discounts', r.status);
r = await admin('GET', '/finance/my-pay-details'); ok(r.status === 403, 'staff not allowed on student route', r.status);
await finish();