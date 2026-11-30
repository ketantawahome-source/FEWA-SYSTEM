/* ---------- Reports > Finance Reports (owner's example, 2026-12-01) ----------
   Each report is a Student-Reports-style report (STUDENT_LIST_REPORTS in StudentAdmissions.html: the same filters, the
   same page, PDF and Excel): StudentAdmissions.html adds FINANCE_LIST_REPORTS to STUDENT_LIST_REPORTS and shows the
   tiles of FINANCE_REPORT_TILES under Finance Reports. Every figure comes from the server (finance.mjs /api/finance/...).
   Not here (the system has no such records): student remarks, inventory, orders, purchases, transport, boarding. */
(function () {
    const kes = n => 'KES ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
    const esc = v => escapeHtml(String(v ?? ''));
    const day = iso => iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '';
    const fin = path => api('GET', '/finance' + path);
    const num = v => `<span class="num">${esc(kes(v))}</span>`;
    const sum = (list, key) => Math.round(list.reduce((t, r) => t + (Number(r[key]) || 0), 0) * 100) / 100;
    const METHOD = { MPESA: 'M-Pesa', BANK: 'Bank Deposit / EFT', CASH: 'Cash', CHEQUE: 'Cheque' };
    // The students of the filters (course, batch, status, student...), by id
    async function chosenStudents(f) {
        const all = await getAll('students');
        return new Map(all.filter(s => studentMatch(f, s) && (!f.batch || s.group === f.batch)
            && (!f.status || (f.status === 'Inactive' ? s.activeStudent === 'no' : s.activeStudent !== 'no'))).map(s => [s.id, s]));
    }
    const inDates = (f, iso) => (!f.dateFrom || String(iso).slice(0, 10) >= f.dateFrom) && (!f.dateTo || String(iso).slice(0, 10) <= f.dateTo);
    const datesQuery = f => `from=${encodeURIComponent(f.dateFrom || '1900-01-01')}&to=${encodeURIComponent(f.dateTo || new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' }))}`;
    const box = (title, rows) => ({ title, rows });

    window.FINANCE_LIST_REPORTS = {
        FIN_STATEMENT: {
            title: 'Fee Statement', filters: ['student', 'dates'],
            build: async f => {
                const all = await getAll('students');
                const s = f.student && findStudent(all, f.student);
                if (!s) return { error: 'Type the student (name or AdmNo) and pick them from the list.' };
                const st = await fin('/student/' + encodeURIComponent(s.id));
                const lines = [...st.charges.filter(c => !c.voided).map(c => ({ at: String(c.createdAt).slice(0, 10), text: `${c.description}${c.term ? ' (' + c.term + ')' : ''}`, dr: c.amount > 0 ? c.amount : 0, cr: c.amount < 0 ? -c.amount : 0 })),
                    ...st.payments.filter(p => !p.voided && p.receiptingModel !== 'CASH').map(p => ({ at: String(p.paidOn).slice(0, 10), text: `Receipt ${p.receiptNo} - ${METHOD[p.method] || p.method}${p.reference ? ' ' + p.reference : ''}`, dr: 0, cr: p.amount }))]
                    .sort((a, b) => a.at.localeCompare(b.at));
                let running = 0;
                lines.filter(l => f.dateFrom && l.at < f.dateFrom).forEach(l => { running += l.dr - l.cr; });
                const opening = Math.round(running * 100) / 100;
                const shown = lines.filter(l => inDates(f, l.at));
                const rows = [...(f.dateFrom ? [['', 'Balance brought forward', '', '', num(opening)]] : []),
                    ...shown.map(l => { running = Math.round((running + l.dr - l.cr) * 100) / 100; return [esc(day(l.at)), esc(l.text), l.dr ? num(l.dr) : '', l.cr ? num(l.cr) : '', num(running)]; })];
                return { totalLabel: 'Balance', total: kes(running), note: `${st.student.name} (${st.student.admNo}) - ${st.student.course || ''}`,
                    boxes: [box('Totals', [['Charged', kes(st.charged)], ['Paid', kes(st.paid)], ['Balance now', kes(st.balance)]])],
                    sections: [{ title: 'Statement', headers: ['Date', 'Details', 'Charged', 'Paid', 'Balance'], rows, empty: 'Nothing in these dates.' }] };
            }
        },
        FIN_BALANCES: {
            title: 'Fee Balances', filters: ['course', 'batch', 'status', 'student'],
            build: async f => {
                const [rows, chosen] = await Promise.all([fin('/balances'), chosenStudents(f)]);
                const list = rows.filter(r => chosen.has(r.id));
                return { totalLabel: 'Total balance', total: kes(sum(list, 'balance')),
                    boxes: [box('Students', [['With fees', list.length], ['Owing', list.filter(r => r.balance > 0).length], ['Paid in advance', list.filter(r => r.balance < 0).length]]),
                        box('Totals', [['Charged', kes(sum(list, 'charged'))], ['Paid', kes(sum(list, 'paid'))]])],
                    sections: [{ title: 'Balances', headers: ['AdmNo', 'Student', 'Course', 'Charged', 'Paid', 'Balance'],
                        rows: list.map(r => [esc(r.admNo), esc(r.name), esc(r.course), num(r.charged), num(r.paid), num(r.balance)]), empty: 'No student with fees for these filters.' }] };
            }
        },
        FIN_INVOICES: {
            title: 'Student Invoices', filters: ['course', 'batch', 'attPeriod', 'status', 'student'],
            build: async f => {
                const q = new URLSearchParams({ students: f.status === 'Inactive' ? 'inactive' : f.status ? 'active' : 'all' });
                if (f.course) q.set('course', f.course); if (f.batch) q.set('batch', f.batch); if (f.attPeriod) q.set('period', f.attPeriod);
                const [rows, chosen] = await Promise.all([fin('/fee-report/student-invoices?' + q), chosenStudents(f)]);
                const ids = new Set([...chosen.values()].map(s => s.admNo));
                const list = rows.filter(r => ids.has(r.admNo));
                return { totalLabel: 'Invoiced', total: kes(sum(list, 'total')), boxes: [box('Invoices', [['Count', list.length], ['Paid', kes(sum(list, 'paid'))], ['Balance', kes(sum(list, 'balance'))]])],
                    sections: list.length ? list.map(r => ({ title: `Invoice ${r.invoiceNo} - ${r.name} (${r.admNo}) - ${r.term} - ${day(r.date)}`, headers: ['Fee', 'Amount', 'Paid', 'Balance'],
                        rows: [...r.lines.map(l => [esc(l.description), num(l.amount), num(l.paid), num(l.balance)]), ['<b>Total</b>', num(r.total), num(r.paid), num(r.balance)]], empty: '' }))
                        : [{ title: 'Invoices', headers: ['Invoice'], rows: [], empty: 'No invoices for these filters.' }] };
            }
        },
        FIN_STRUCTURE: {
            title: 'Fee Structure', filters: ['course', 'attPeriod'],
            build: async f => {
                const rows = (await fin('/fee-structure')).filter(r => (!f.course || r.course === f.course) && (!f.attPeriod || r.term === f.attPeriod));
                const scope = r => [r.batch && (/^\d{4}$/.test(r.batch) ? 'Academic year ' : 'Batch ') + r.batch, r.studentType && 'Group ' + r.studentType,
                    r.cohort && 'Cohort ' + r.cohort, r.cohortFilter && r.cohortFilter.toLowerCase()].filter(Boolean).join(', ') || 'Everyone';
                const groups = new Map();
                rows.forEach(r => { const k = `${r.course} - ${r.term} - ${scope(r)}`; groups.set(k, [...(groups.get(k) || []), r]); });
                return { totalLabel: 'Fee lines', total: rows.length, boxes: [box('Courses', [['With a fee structure', new Set(rows.map(r => r.course)).size]])],
                    sections: groups.size ? [...groups].map(([k, list]) => ({ title: k, headers: ['Fee', 'Amount'],
                        rows: [...list.map(r => [esc(r.item), num(r.amount)]), ['<b>Total</b>', num(sum(list, 'amount'))]], empty: '' }))
                        : [{ title: 'Fee structure', headers: ['Fee', 'Amount'], rows: [], empty: 'No fee structure for these filters.' }] };
            }
        },
        FIN_VOTEHEADS: {
            title: 'Voteheads Summary', filters: ['course', 'batch', 'attPeriod', 'status'],
            build: async f => {
                const q = new URLSearchParams({ students: f.status === 'Inactive' ? 'inactive' : f.status ? 'active' : 'all' });
                if (f.course) q.set('course', f.course); if (f.batch) q.set('batch', f.batch); if (f.attPeriod) q.set('period', f.attPeriod);
                const rows = await fin('/fee-report/vote-summary?' + q);
                return { totalLabel: 'Charged', total: kes(sum(rows, 'charged')), boxes: [box('Totals', [['Paid', kes(sum(rows, 'paid'))], ['Balance', kes(sum(rows, 'balance'))], ['Cash basis income', kes(sum(rows, 'cashIncome'))]])],
                    sections: [{ title: 'Each fee (vote head)', headers: ['Fee', 'Students', 'Charged', 'Paid', 'Balance', '% paid', 'Cash basis income'],
                        rows: rows.map(r => [esc(r.fee), r.students, num(r.charged), num(r.paid), num(r.balance), r.percentPaid + '%', num(r.cashIncome)]), empty: 'No fees for these filters.' }] };
            }
        },
        FIN_DEBTORS: {
            title: 'Debtor Listing As At', filters: ['dates', 'course', 'batch', 'status'], periodLabel: 'As at',
            build: async f => {
                const asAt = f.dateTo || new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
                const [d, chosen] = await Promise.all([fin('/debtors?asAt=' + asAt), chosenStudents(f)]);
                const list = d.rows.filter(r => chosen.has(r.id) && r.balance > 0);
                return { totalLabel: `Owed as at ${day(asAt)}`, total: kes(sum(list, 'balance')), note: 'As at the Date To box (empty = today); Date From is not used.',
                    boxes: [box('Debtors', [['Students owing', list.length]])],
                    sections: [{ title: `Debtors as at ${day(asAt)}`, headers: ['AdmNo', 'Student', 'Course', 'Batch / Academic Year', 'Charged', 'Paid', 'Balance'],
                        rows: list.map(r => [esc(r.admNo), esc(r.name), esc(r.course), esc(r.batch), num(r.charged), num(r.paid), num(r.balance)]), empty: 'No student owed anything on that date.' }] };
            }
        },
        FIN_RECEIPTED: {
            title: 'Receipted Summary', filters: ['dates'],
            build: async f => {
                const [list, all] = await Promise.all([fin('/payments?' + datesQuery(f)), getAll('students')]);
                const courseOf = new Map(all.map(s => [s.id, s.admissionCourse]));
                const group = key => { const m = new Map(); list.forEach(p => { const k = key(p) || '-'; const v = m.get(k) || { n: 0, t: 0 }; v.n++; v.t += p.amount; m.set(k, v); }); return [...m].sort((a, b) => b[1].t - a[1].t); };
                const table = (title, rows) => ({ title, headers: [title.replace(/^By (w)/, (m, c) => c.toUpperCase()), 'Receipts', 'Amount'], rows: rows.map(([k, v]) => [esc(k), v.n, num(v.t)]), empty: 'No receipts in these dates.' });
                return { totalLabel: 'Received', total: kes(sum(list, 'amount')), boxes: [box('Receipts', [['Count', list.length], ['Bank charges', kes(sum(list, 'bankCharges'))]])],
                    sections: [table('By payment method', group(p => METHOD[p.method] || p.method)), table('By bank account', group(p => p.depositTo || 'Not given')),
                        table('By received by', group(p => p.createdBy)), table('By course', group(p => p.payerType === 'prospect' ? 'Prospects (not yet admitted)' : (courseOf.get(p.studentId) || 'No course')))] };
            }
        },
        FIN_FLOWING: {
            title: 'Flowing Receipted Summary', filters: ['dates'],
            build: async f => {
                const list = (await fin('/payments?' + datesQuery(f))).sort((a, b) => String(a.paidOn).localeCompare(String(b.paidOn)));
                const days = new Map(); list.forEach(p => { const k = String(p.paidOn).slice(0, 10); const v = days.get(k) || { n: 0, t: 0 }; v.n++; v.t += p.amount; days.set(k, v); });
                let running = 0;
                return { totalLabel: 'Received', total: kes(sum(list, 'amount')), boxes: [box('Days', [['With receipts', days.size]])],
                    sections: [{ title: 'Each day and the running total', headers: ['Date', 'Receipts', 'Received that day', 'Running total'],
                        rows: [...days].map(([k, v]) => { running += v.t; return [esc(day(k)), v.n, num(v.t), num(running)]; }), empty: 'No receipts in these dates.' }] };
            }
        },
        FIN_REPRINT: {
            title: 'Receipt Reprint', filters: ['dates', 'student'],
            build: async f => {
                const all = await getAll('students');
                const s = f.student && findStudent(all, f.student);
                const list = (await fin('/payments?voided=yes&' + datesQuery(f))).filter(p => !s || p.studentId === s.id);
                return { totalLabel: 'Receipts', total: list.length, note: 'Each receipt as it was issued (reversed ones are marked).', boxes: [],
                    sections: list.length ? list.map(p => ({ title: `RECEIPT ${p.receiptNo}${p.voided ? ' - REVERSED' : ''}`, headers: ['Detail', 'Value'],
                        rows: [['Date', esc(day(p.paidOn))], ['Received from', esc(`${p.studentName} (${p.admNo})`)], ...(p.paidBy ? [['Fee paid by', esc(p.paidBy)]] : []),
                            ['Amount', num(p.amount)], ['Payment method', esc(METHOD[p.method] || p.method)], ['Reference', esc(p.reference || '-')],
                            ...(p.depositTo ? [['Deposited to', esc(p.depositTo)]] : []), ...(p.term ? [['Semester', esc(p.term)]] : []), ...(p.note ? [['Narration', esc(p.note)]] : []),
                            ['Received by', esc(p.createdBy)]], empty: '' }))
                        : [{ title: 'Receipts', headers: ['Receipt'], rows: [], empty: 'No receipts in these dates.' }] };
            }
        },
        FIN_BANK: {
            title: 'Bank Statement', filters: ['dates'],
            build: async f => {
                const list = (await fin('/payments?' + datesQuery(f))).sort((a, b) => String(a.paidOn).localeCompare(String(b.paidOn)) || String(a.receiptNo).localeCompare(String(b.receiptNo)));
                const banks = new Map(); list.forEach(p => { const k = p.depositTo || 'Not given'; banks.set(k, [...(banks.get(k) || []), p]); });
                return { totalLabel: 'Deposited', total: kes(sum(list, 'amount')), boxes: [box('Accounts', [['With deposits', banks.size], ['Bank charges', kes(sum(list, 'bankCharges'))]])],
                    sections: banks.size ? [...banks].map(([bank, rows]) => { let running = 0; return { title: bank, headers: ['Date', 'Receipt', 'From', 'Reference', 'Amount', 'Bank charges', 'Running total'],
                        rows: rows.map(p => { running += p.amount; return [esc(day(p.paidOn)), esc(p.receiptNo), esc(`${p.studentName} (${p.admNo})`), esc(p.reference || ''), num(p.amount), p.bankCharges ? num(p.bankCharges) : '', num(running)]; }), empty: '' }; })
                        : [{ title: 'Deposits', headers: ['Date'], rows: [], empty: 'No receipts in these dates.' }] };
            }
        },
        FIN_DISCOUNTS: {
            title: 'Discounts / Surcharge', filters: [],
            build: async () => {
                const [ds, da] = await Promise.all([fewaDB.getAll('discounts_surcharges').catch(() => []), fewaDB.getAll('discount_amounts').catch(() => [])]);
                const v = r => r.calculatedAs === 'PERCENT' ? `${r.value}%` : kes(r.value);
                return { totalLabel: 'Set up', total: ds.length + da.length, note: 'As set up in Manage Finance > Fee Setup.', boxes: [],
                    sections: [{ title: 'Discounts & Surcharges', headers: ['Type', 'Name', 'Applies to', 'Course', 'Term', 'Batch / Academic Year', 'Value', 'Cut-off'],
                        rows: ds.map(r => [esc(r.setupType || r.kind), esc(r.name), esc(r.appliesTo || 'ALL FEES'), esc(r.course || 'All'), esc(r.period || 'All'), esc(r.batch || 'All'), esc(v(r)), esc(day(r.cutOffDate))]), empty: 'None set up.' },
                        { title: 'Discount Amounts', headers: ['Discount type', 'School', 'Course', 'Fee', 'Term', 'Batch / Academic Year', 'Value', 'Remarks'],
                        rows: da.map(r => [esc(r.discountType), esc(r.school || 'All'), esc(r.course || 'All'), esc(r.feeType || 'All fees'), esc(r.period || 'All'), esc(r.batch || 'All'), esc(v(r)), esc(r.remarks || '')]), empty: 'None set up.' }] };
            }
        },
        FIN_DISCOUNTS_POSTED: {
            title: 'Discounts Posted', filters: ['dates', 'course'],
            build: async f => {
                const list = (await fin('/credits?' + datesQuery(f))).filter(r => !f.course || r.course === f.course);
                const kind = r => r.source === 'credit-note' ? 'Credit note' : /^Discount:/.test(r.description) ? 'Discount' : 'Waiver / bursary';
                return { totalLabel: 'Taken off', total: kes(sum(list, 'amount')), boxes: [box('Posted', [['Count', list.length]])],
                    sections: [{ title: 'Discounts, waivers and credit notes', headers: ['Date', 'AdmNo', 'Student', 'Kind', 'Details', 'Period', 'Amount', 'Reason', 'By'],
                        rows: list.map(r => [esc(day(r.date)), esc(r.admNo), esc(r.name), esc(kind(r)), esc(r.description), esc(r.term || ''), num(r.amount), esc(r.reason), esc(r.createdBy)]), empty: 'Nothing posted in these dates.' }] };
            }
        },
        FIN_SPONSORS: {
            title: 'Sponsorship Allocations', filters: ['dates'],
            build: async f => {
                // receipts whose "Fee paid by" is a sponsor / bursary (Receipt > More options), and who paid for whom
                const list = (await fin('/payments?' + datesQuery(f))).filter(p => p.paidBy && !/\(self\)$/i.test(p.paidBy));
                const by = new Map(); list.forEach(p => by.set(p.paidBy, [...(by.get(p.paidBy) || []), p]));
                return { totalLabel: 'Paid by others', total: kes(sum(list, 'amount')), note: 'Receipts whose Fee Paid By is someone other than the student (sponsors, bursaries, parents).',
                    boxes: [box('Payers', [['Count', by.size]])],
                    sections: [...by].map(([payer, rows]) => ({ title: `${payer} - ${kes(sum(rows, 'amount'))}`, headers: ['Date', 'Receipt', 'Student', 'Amount'],
                        rows: rows.map(p => [esc(day(p.paidOn)), esc(p.receiptNo), esc(`${p.studentName} (${p.admNo})`), num(p.amount)]), empty: '' }))
                        .concat(by.size ? [] : [{ title: 'Payers', headers: ['Payer'], rows: [], empty: 'No receipt paid by someone else in these dates.' }]) };
            }
        },
        FIN_EDITED: {
            title: 'Edited Transactions', filters: ['dates'],
            build: async f => {
                const list = await fin('/edited?' + datesQuery(f));
                return { totalLabel: 'Changes', total: list.length, note: 'Reversed receipts and charges, and receipts shared by hand (nothing is ever deleted).', boxes: [],
                    sections: [{ title: 'Changes', headers: ['When', 'What', 'Reference', 'AdmNo', 'Student', 'Amount', 'Reason', 'By'],
                        rows: list.map(r => [esc(r.when), esc(r.what), esc(r.ref), esc(r.admNo), esc(r.name), num(r.amount), esc(r.reason || ''), esc(r.by || '')]), empty: 'No changes in these dates.' }] };
            }
        },
        FIN_LIST_MEMBERS: {
            title: 'List Members', filters: ['course'],
            build: async f => {
                const [lists, members] = await Promise.all([fewaDB.getAll('student_lists').catch(() => []), fewaDB.getAll('list_members').catch(() => [])]);
                const shown = lists.filter(l => !f.course || !l.course || l.course === f.course);
                return { totalLabel: 'Members', total: members.filter(m => shown.some(l => l.id === m.listId)).length, note: 'Student lists of Manage Finance > Fee Setup > Lists.', boxes: [box('Lists', [['Count', shown.length]])],
                    sections: shown.length ? shown.map(l => ({ title: `${l.title}${l.course ? ' - ' + l.course : ''}`, headers: ['AdmNo', 'Student', 'Class (course)'],
                        rows: members.filter(m => m.listId === l.id && (!f.course || !m.course || m.course === f.course)).map(m => [esc(m.admNo), esc(m.studentName), esc(m.course || '')]), empty: 'No members.' }))
                        : [{ title: 'Lists', headers: ['List'], rows: [], empty: 'No lists set up.' }] };
            }
        }
    };

    // The tiles of Reports > Finance Reports: [report, title, icon, colour] (icons of StudentAdmissions.html ICON_SHAPES)
    window.FINANCE_REPORT_TILES = [
        ['FIN_STATEMENT', 'Fee Statement', 'money', '#27ae60'], ['FIN_BALANCES', 'Fee Balances', 'balance', '#b9770e'],
        ['FIN_INVOICES', 'Student Invoices', 'documents', '#2e86de'], ['FIN_STRUCTURE', 'Fee Structure', 'list', '#7b3fbf'],
        ['FIN_VOTEHEADS', 'Voteheads Summary', 'checklist', '#16a085'], ['FIN_DEBTORS', 'Debtor Listing As At', 'check', '#c0392b'],
        ['FIN_RECEIPTED', 'Receipted Summary', 'receipt', '#27ae60'], ['FIN_FLOWING', 'Flowing Receipted Summary', 'chart', '#2e86de'],
        ['FIN_REPRINT', 'Receipt Reprint', 'receipt', '#7b3fbf'], ['FIN_BANK', 'Bank Statement', 'money', '#b9770e'],
        ['FIN_DISCOUNTS', 'Discounts / Surcharge', 'percent', '#d35400'], ['FIN_DISCOUNTS_POSTED', 'Discounts Posted', 'percent', '#c0392b'],
        ['FIN_SPONSORS', 'Sponsorship Allocations', 'people', '#16a085'], ['FIN_EDITED', 'Edited Transactions', 'calendar', '#7b3fbf'],
        ['FIN_LIST_MEMBERS', 'List Members', 'people', '#2e86de']];
})();
