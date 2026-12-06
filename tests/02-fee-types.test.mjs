/* Fee Setup > Fee Types: the fee structure takes its items from them; Inactive / Optional / Charge Once when posting fees */
import { client, mk, login, ok, finish, sql } from './helpers.mjs';

await sql(`TRUNCATE finance.fee_types`);
await sql(`INSERT INTO finance.fee_types (id, fee_name, applies_to, fee_type, priority, optional_fee, charge_once, status) VALUES
 ('ft1','Tuition','', 'NORMAL FEES',1,'N','N','ACTIVE'),
 ('ft2','Registration','Hair & Beauty','NORMAL FEES',2,'N','Y','ACTIVE'),
 ('ft3','Lab Fee','','OTHER CHARGES',3,'Y','N','ACTIVE'),
 ('ft4','Old Fee','','NORMAL FEES',4,'N','N','INACTIVE'),
 ('ft5','Salon Kit','Fashion Design','NORMAL FEES',5,'N','N','ACTIVE');
`);

const admin = await login('admin@t.com', 'Admin#12345');
let r = await admin('GET', '/finance/fee-types');
const names = (r.data || []).map(f => f.name);
ok(r.status === 200 && names.includes('Tuition') && names.includes('Lab Fee') && !names.includes('Old Fee'), 'fee types listed, inactive hidden', JSON.stringify(r.data));
const T4 = 'Term 4 2027', HB = 'Hair & Beauty';
r = await admin('POST', '/finance/fee-structure', { course: HB, term: T4, item: 'Uniform', amount: 1000 });
ok(r.status === 400 && /not an active Fee Type/.test(r.data.error), 'free-typed item refused', JSON.stringify(r));
r = await admin('POST', '/finance/fee-structure', { course: HB, term: T4, item: 'Old Fee', amount: 1000 });
ok(r.status === 400, 'inactive fee type refused', JSON.stringify(r));
r = await admin('POST', '/finance/fee-structure', { course: HB, term: T4, item: 'Salon Kit', amount: 1000 });
ok(r.status === 400, 'fee type of another course refused', JSON.stringify(r));
r = await admin('POST', '/finance/fee-structure', { course: HB, term: T4, item: 'tuition', amount: 30000 });
ok(r.status === 200, 'item saved with the Fee Type name (case ignored)', JSON.stringify(r));
for (const item of ['Registration', 'Lab Fee']) { r = await admin('POST', '/finance/fee-structure', { course: HB, term: T4, item, amount: item === 'Lab Fee' ? 2000 : 5000 }); ok(r.status === 200, 'add ' + item, JSON.stringify(r)); }
r = await admin('GET', '/finance/fee-structure');
ok(r.data.some(f => f.term === T4 && f.item === 'Tuition'), 'stored as Tuition');
r = await admin('POST', '/finance/post-fees', { term: T4, course: HB });
// Hair & Beauty has 2 active students: only Tuition (Registration charged once already, Lab Fee optional)
ok(r.status === 200 && r.data.charges === 2 && r.data.total === 60000, 'post: Tuition only (charge-once + optional skipped)', JSON.stringify(r));
const fee = (await admin('GET', '/finance/fee-structure')).data.find(f => f.term === T4 && f.item === 'Lab Fee');
r = await admin('PUT', '/finance/fee-structure/' + fee.id, { item: 'Random', amount: 5 });
ok(r.status === 400, 'rename to a non Fee Type refused', JSON.stringify(r));
r = await admin('PUT', '/finance/fee-structure/' + fee.id, { item: 'Lab Fee', amount: 2500 });
ok(r.status === 200, 'amount change allowed', JSON.stringify(r));
await finish();