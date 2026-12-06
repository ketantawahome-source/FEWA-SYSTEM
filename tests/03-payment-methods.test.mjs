/* Fee Setup > Payment Methods: the Record Payment screen uses them */
import { client, mk, login, ok, finish, sql } from './helpers.mjs';

await sql(`TRUNCATE finance.payment_methods`);
await sql(`INSERT INTO finance.payment_methods (id, name, code, needs_reference, status) VALUES
 ('pm1','M-PESA','','Y','ACTIVE'), ('pm2','BANK DEPOSIT','','Y','ACTIVE'), ('pm3','CASH','','N','ACTIVE'),
 ('pm4','CHEQUE','','Y','INACTIVE'), ('pm5','Card','CARD','N','ACTIVE');
`);

const admin = await login('admin@t.com', 'Admin#12345');
let r = await admin('GET', '/finance/payment-methods');
const codes = r.data.map(m => m.code).sort().join(',');
ok(codes === 'BANK,CARD,CASH,MPESA', 'methods from Fee Setup (old codes kept, inactive hidden)', codes);
const pay = (method, reference, n) => admin('POST', '/finance/payment', { studentId: 's2', amount: 100, method, reference, paidOn: '2026-11-10', term: 'SEMESTER 1' });
r = await pay('CHEQUE', 'CHQ1'); ok(r.status === 400, 'inactive method refused', JSON.stringify(r));
r = await pay('MPESA', ''); ok(r.status === 400, 'M-Pesa needs a code', JSON.stringify(r));
r = await pay('MPESA', 'ZZ1'); ok(r.status === 200, 'M-Pesa with code ok', JSON.stringify(r));
r = await pay('CARD', ''); ok(r.status === 200, 'Card needs no reference', JSON.stringify(r));
r = await pay('CASH', ''); ok(r.status === 200, 'Cash needs no reference');
r = await admin('GET', '/finance/payments?method=CARD'); ok(r.data.length === 1, 'register filter by new method', JSON.stringify(r.data.length));
await finish();