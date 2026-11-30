/* ---------- Manage Finance > Payments (the staff screens) ----------
   Drawn into <div id="financeApp"> of StudentAdmissions.html; financeOpen() is called each time the Payments link is
   pressed. Every number comes from the server (finance.mjs): this file only shows it and asks for changes. The server
   checks the rights again, so hiding a button here is a convenience, never the protection.
   Uses: api() from db.js, showToast() from notify.js, can() from auth.js. */
(function () {
    // Tabs as the owner's example (2026-12-01): Dashboard, Receipt, Report (the receipts register), Student Fee (statement),
    // Structure (fee structure), Balances
    const TABS = [['dashboard', 'Dashboard'], ['receipt', 'Receipt'], ['payments', 'Report'],
        ['statement', 'Student Fee'], ['fees', 'Structure'], ['balances', 'Balances']];
    // How fees can be paid: the Payment Methods of Fee Setup (loaded when the page opens); these four until then.
    // METHOD_NAME also keeps the names of older payments, and NEEDS_REF says which methods need a code / slip number.
    let METHODS = [['MPESA', 'M-Pesa'], ['BANK', 'Bank Deposit / EFT'], ['CASH', 'Cash'], ['CHEQUE', 'Cheque']];
    let METHOD_NAME = Object.fromEntries(METHODS);
    let NEEDS_REF = { MPESA: true, BANK: true, CASH: false, CHEQUE: true };

    const state = { tab: 'dashboard', terms: [], courses: [], org: null, paymentDetails: null, student: null, statement: null,
        term: '', register: [], balances: [], preview: null, ready: false, token: 0,
        // Receipt tab: Student or Prospect Receipting, the prospect chosen, deposit accounts, last receipts, dashboard dates
        payer: 'student', prospect: null, deposits: [], lastReceipts: [], dash: null };

    const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const kes = n => 'KES ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
    const date = iso => iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '';
    const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
    const call = (method, path, body) => api(method, '/finance' + path, body);
    const fail = err => showToast((err && err.message) || 'Something went wrong. Try again.', 'warning');
    const app = () => document.getElementById('financeApp');
    const mayAdd = () => can('finance', 'add');
    const mayEdit = () => can('finance', 'edit');
    const mayVoid = () => can('finance', 'void');

    /* ---------- Settings lists (semesters, courses, the college's details), read once per opening ----------
       The semesters (SEMESTER 1, 2...) are those of Academic Management > Semester Schedule (Academic Terms is no
       longer used): as many as the longest course has, 3 a year (4 months each). The "term" fields hold them. */
    async function loadSettings() {
        const read = key => api('GET', '/stores/settings/' + key).catch(() => null);
        const [schedules, courses, org, details] = await Promise.all([api('GET', '/stores/period_schedules').catch(() => []),
            read('courses'), read('organization'), read('paymentDetails')]);
        const courseItems = ((courses && courses.items) || []).filter(c => c.enabled !== 'NO' && c.name);
        state.courses = courseItems.map(c => c.labelSuffix ? `${c.name} (${c.labelSuffix})` : c.name);
        // Short courses (Has Short Courses YES, or 6 months or less) have no semesters: their fees and payments go under
        // SEMESTER 1, the whole course (user's wish)
        const isShort = c => String(c.hasShortCourses || '').toUpperCase() === 'YES' || (() => {
            const n = Number(c.duration) || 0, t = String(c.durationType || '').toUpperCase().replace(/S$/, '');
            return n > 0 && ((t === 'MONTH' && n <= 6) || t === 'WEEK' || t === 'DAY'); })();
        state.shortCourses = new Map(courseItems.filter(isShort).map(c => {
            const n = Number(c.duration) || 3, t = String(c.durationType || 'MONTHS').toUpperCase().replace(/S$/, '');
            return [c.labelSuffix ? `${c.name} (${c.labelSuffix})` : c.name, `${n} ${n === 1 ? t : t + 'S'}`];
        }));
        const semestersOf = c => {
            const n = Number(c.duration) || 0, type = String(c.durationType || '').toUpperCase().replace(/^(YEAR|MONTH|WEEK|DAY)$/, '$1S');
            return type === 'YEARS' ? n * 3 : type === 'MONTHS' ? Math.ceil(n / 4) : 1;
        };
        const periods = Array.isArray(schedules) ? schedules : [];
        const most = Math.max(1, ...courseItems.map(semestersOf), ...periods.map(p => Number(p.periodNumber) || 0));
        state.terms = Array.from({ length: most }, (_, i) => `SEMESTER ${i + 1}`);
        // Payment Methods of Fee Setup
        const methods = await api('GET', '/finance/payment-methods').catch(() => null);
        if (Array.isArray(methods) && methods.length) {
            METHODS = methods.map(m => [m.code, m.name]);
            METHOD_NAME = { ...METHOD_NAME, ...Object.fromEntries(METHODS) };
            NEEDS_REF = Object.fromEntries(methods.map(m => [m.code, m.needsReference]));
        }
        state.org = org || {};
        state.paymentDetails = details || {};
        // The semester running today in the Semester Schedule, else the first one
        const now = today();
        const running = periods.find(p => p.startDate && p.endDate && String(p.startDate).slice(0, 10) <= now && now <= String(p.endDate).slice(0, 10));
        if (!state.term || !state.terms.includes(state.term)) state.term = (running && running.period) || state.terms[0] || '';
    }

    // The Semester box of a form for the chosen student: a short course student has none (the whole course, SEMESTER 1)
    const termField = () => {
        const length = state.student && state.shortCourses && state.shortCourses.get(state.student.course);
        return length
            ? `<div class="form-group"><label>Duration</label><input type="hidden" name="term" value="SEMESTER 1">
                <div class="fin-short-note"><span class="fin-short-badge">Short course</span> <b>${esc(length)}</b> &middot; the whole course, no semesters</div></div>`
            : `<div class="form-group"><label>Semester</label><select name="term">${termOptions(state.term, '- none -')}</select></div>`;
    };
    const termOptions = (selected, blank) => (blank ? `<option value="">${esc(blank)}</option>` : '') +
        state.terms.map(t => `<option value="${esc(t)}"${t === selected ? ' selected' : ''}>${esc(t)}</option>`).join('');
    const courseOptions = (selected, blank) => (blank ? `<option value="">${esc(blank)}</option>` : '') +
        state.courses.map(c => `<option value="${esc(c)}"${c === selected ? ' selected' : ''}>${esc(c)}</option>`).join('');

    /* ---------- The frame: tabs ---------- */
    function frame() {
        app().innerHTML = `<div class="fin-tabs" role="tablist">${TABS.map(([key, name]) =>
            `<button type="button" role="tab" class="fin-tab${key === state.tab ? ' active' : ''}" data-act="tab" data-tab="${key}">${name}</button>`).join('')}</div>
            <div id="finBody"></div>`;
    }

    async function show(tab) {
        state.tab = tab || state.tab;
        const mine = ++state.token; // a slow answer for a tab already left is dropped
        frame();
        const body = document.getElementById('finBody');
        body.innerHTML = '<p class="fin-note">Loading...</p>';
        try {
            const html = await ({ dashboard, receipt, payments, statement, fees, balances }[state.tab] || dashboard)();
            if (mine !== state.token) return;
            body.innerHTML = html.html;
            if (html.after) html.after();
        } catch (err) {
            if (mine === state.token) body.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`;
        }
    }

    window.financeOpen = async function () {
        if (!app()) return;
        if (!app().dataset.ready) { app().dataset.ready = '1'; wire(); }
        try { await loadSettings(); } catch (err) { fail(err); }
        show(state.tab);
    };

    /* ---------- Dashboard: what came in between two dates (default: this month) ---------- */
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    // Quick date ranges in Kenya time
    function rangeOf(kind) {
        const now = today(), d = new Date(now + 'T12:00:00Z');
        if (kind === 'today') return [now, now];
        if (kind === 'week') { const w = new Date(d); w.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return [w.toISOString().slice(0, 10), now]; }
        if (kind === 'year') return [now.slice(0, 4) + '-01-01', now];
        return [now.slice(0, 8) + '01', now];
    }

    async function dashboard() {
        const [from, to] = state.dash || rangeOf('month');
        const [d, recent] = await Promise.all([call('GET', `/dashboard?from=${from}&to=${to}`),
            call('GET', `/payments?from=${from}&to=${to}&limit=10`)]);
        const tile = (cls, value, label) => `<div class="fin-tile ${cls}"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
        // A list of totals with a bar for each (the longest bar = the biggest total)
        const bars = (title, list, name = k => k) => {
            const top = Math.max(1, ...list.map(x => x.total));
            return `<div class="fin-dash-card"><div class="fin-dash-head">${esc(title)}</div>${list.length ? list.map(x => `<div class="fin-bar-row">
                <div class="fin-bar-label"><span title="${esc(name(x.key))}">${esc(name(x.key))}</span><small>${plural(x.n, 'receipt')}</small></div>
                <div class="fin-bar"><i style="width:${Math.max(2, Math.round(x.total / top * 100))}%"></i></div><b class="fin-num">${kes(x.total)}</b></div>`).join('')
                : '<p class="fin-note">Nothing in these dates.</p>'}</div>`;
        };
        // Money in per day (columns), the dates of the range that had payments
        const top = Math.max(1, ...d.byDay.map(x => x.total));
        const days = d.byDay.length ? `<div class="fin-days">${d.byDay.map(x => `<div class="fin-day" title="${esc(date(x.key))}: ${esc(kes(x.total))} (${plural(x.n, 'receipt')})">
                <i style="height:${Math.max(3, Math.round(x.total / top * 100))}%"></i><small>${esc(x.key.slice(8, 10))}/${esc(x.key.slice(5, 7))}</small></div>`).join('')}</div>`
            : '<p class="fin-note">No payments in these dates.</p>';
        const quick = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['year', 'This year']];
        return {
            html: `<div class="fin-dash-bar">
                <form data-form="dash" data-no-save-question class="fin-filter">
                    <div class="form-group"><label>From</label><input type="date" name="from" value="${esc(d.from)}" max="${today()}"></div>
                    <div class="form-group"><label>To</label><input type="date" name="to" value="${esc(d.to)}" max="${today()}"></div>
                    <button type="submit" class="btn-submit">Show</button>
                    ${quick.map(([k, n]) => `<button type="button" class="btn-secondary btn-small" data-act="dash-range" data-range="${k}">${n}</button>`).join('')}
                </form>
                ${mayAdd() ? '<button type="button" class="btn-submit" data-act="tab" data-tab="receipt">Receipt a Payment</button>' : ''}
            </div>
            <div class="fin-tiles">
                ${tile('green', kes(d.collected), `Collected ${date(d.from)} - ${date(d.to)} (${plural(d.receipts, 'receipt')})`)}
                ${tile('blue', kes(d.today), `Collected today (${plural(d.receiptsToday, 'receipt')})`)}
                ${tile('purple', kes(d.month), 'Collected this month')}
                ${tile('orange', kes(d.prospects), `From prospects (${plural(d.prospectReceipts, 'receipt')})`)}
                ${tile('red', kes(d.outstanding), `Outstanding (${plural(d.owing, 'student')} owing)`)}
            </div>
            <div class="fin-totals"><span>${plural(d.payers, 'payer')} in these dates</span><span>Charged to students in total ${kes(d.charged)}</span>
                <span>Collected in total ${kes(d.collectedAll)}</span>${d.bankCharges ? `<span>Bank charges ${kes(d.bankCharges)}</span>` : ''}</div>
            <div class="fin-dash-card"><div class="fin-dash-head">Money in per day</div>${days}</div>
            <div class="fin-dash-grid">
                ${bars('By payment method', d.byMethod, k => METHOD_NAME[k] || k)}
                ${bars('By bank account (Deposit to)', d.byDeposit)}
                ${bars('By course', d.byCourse)}
                ${bars('Received by', d.byStaff, k => k || '-')}
            </div>
            <div class="fin-dash-grid">
                <div class="fin-dash-card"><div class="fin-dash-head">Students owing the most</div>${d.topOwing.length ? `<div class="table-wrap"><table class="data-table fin-table">
                    <thead><tr><th>AdmNo</th><th>Student</th><th class="fin-num">Balance</th><th></th></tr></thead><tbody>
                    ${d.topOwing.map(b => `<tr><td>${esc(b.admNo)}</td><td>${esc(b.name)}<br><small>${esc(b.course || '')}</small></td><td class="fin-num fin-bad">${kes(b.balance)}</td>
                        <td><button type="button" class="btn-small" data-act="open-statement" data-id="${esc(b.id)}">Statement</button></td></tr>`).join('')}</tbody></table></div>`
                    : '<p class="fin-note">No student owes anything.</p>'}</div>
                <div class="fin-dash-card"><div class="fin-dash-head">Latest receipts in these dates</div>${registerTable(recent, false)}</div>
            </div>`
        };
    }

    /* ---------- Finding a student: type an AdmNo or name ---------- */
    // where(): '/find' (students) or '/find-prospect' (online applicants not yet admitted), asked at each search
    function finder(inputId, onPick, where = () => '/find') {
        const input = document.getElementById(inputId);
        const list = document.getElementById(inputId + 'List');
        let timer = null;
        input.addEventListener('input', () => {
            clearTimeout(timer);
            const q = input.value.trim();
            if (q.length < 2) { list.innerHTML = ''; return; }
            timer = setTimeout(async () => {
                try {
                    const path = where();
                    const found = await call('GET', path + '?q=' + encodeURIComponent(q));
                    if (input.value.trim() !== q) return;
                    list.innerHTML = found.length ? found.map(s => `<button type="button" class="fin-found-item" data-id="${esc(s.id)}">
                            <b>${esc(s.admNo)}</b> ${esc(s.name)} <small>${esc(s.course || '')}${s.activeStudent === 'no' ? ' - inactive' : ''}${s.status ? ' - ' + esc(s.status) : ''}</small></button>`).join('')
                        : `<div class="fin-note">${path === '/find' ? 'No student found.' : 'No prospect found (admitted or rejected ones are not listed).'}</div>`;
                } catch (err) { fail(err); }
            }, 250);
        });
        list.addEventListener('click', event => {
            const item = event.target.closest('[data-id]');
            if (!item) return;
            list.innerHTML = '';
            input.value = item.textContent.trim().replace(/\s+/g, ' ');
            onPick(item.dataset.id);
        });
    }

    async function loadStudent(id) {
        state.statement = await call('GET', '/student/' + encodeURIComponent(id));
        state.student = state.statement.student;
        state.discounts = await call('GET', '/discounts/' + encodeURIComponent(id)).catch(() => []);   // Fee Setup > Discount Amounts
        return state.statement;
    }

    const balanceText = balance => balance > 0 ? `<b class="fin-bad">owes ${kes(balance)}</b>`
        : balance < 0 ? `<b class="fin-good">paid ${kes(-balance)} in advance</b>` : '<b class="fin-good">fully paid</b>';

    /* ---------- Receipt (as the owner's example, 2026-12-01): receipt a payment ----------
       Next receipt no. (+ open an earlier receipt), Receipt Type (Student / Prospect Receipting), Student, Amount Paid,
       Payment Date, Payment Method (+ adds one), Transaction code, Deposit to (bank account), Semester, Narration,
       More options (Fee paid by, Bank charges), Save receipt / Clear; Your last receipts beside it; Upload receipts from Excel. */
    const isProspect = () => state.payer === 'prospect';
    const payerChosen = () => isProspect() ? state.prospect : state.student;

    async function receipt() {
        if (!mayAdd()) return { html: '<p class="fin-note">You do not have the right to record fee payments. Ask an administrator to give your role <b>Record Fee Payments</b>.</p>' };
        const [next, deposits, mine] = await Promise.all([call('GET', '/next-receipt').catch(() => ({ receiptNo: '' })),
            call('GET', '/deposit-accounts').catch(() => []), call('GET', '/payments?mine=1&limit=5&voided=yes').catch(() => [])]);
        state.deposits = deposits;
        state.lastReceipts = mine;
        const row = (label, html, required, id) => `<div class="fin-rc-row"><label${id ? ` for="${id}"` : ''}>${label}${required ? ' <span class="req">*</span>' : ''}</label><div>${html}</div></div>`;
        const banks = deposits.length > 1; // more than the cash office: Deposit to is required
        return {
            html: `<div class="fin-rc-title">Receipt a payment</div>
            <p class="fin-info">Type the student's name or registration number, and choose them from the list.</p>
            <div class="fin-rc-layout">
              <form id="finPayForm" data-form="pay" class="fin-rc-form" autocomplete="off">
                ${row('Next Receipt No.', `<b class="fin-rc-next" id="finNextNo">${esc(next.receiptNo || '-')}</b>
                    <button type="button" class="fin-link" data-act="earlier-receipt">&#128194; Open an earlier receipt</button>
                    <div id="finEarlier" class="fin-find" hidden><input id="finEarlierBox" type="search" placeholder="Receipt no., AdmNo, name or transaction code">
                        <div id="finEarlierList" class="fin-found"></div></div>`)}
                <div class="fin-rc-section">STUDENT</div>
                ${row('Receipt Type', `<div class="fin-seg" role="group">
                    <button type="button" data-act="payer" data-payer="student" class="${isProspect() ? '' : 'on'}">Student Receipting</button>
                    <button type="button" data-act="payer" data-payer="prospect" class="${isProspect() ? 'on' : ''}">Prospect Receipting</button></div>`)}
                ${row(isProspect() ? 'Prospect' : 'Student', `<div class="fin-find"><input id="finPayFind" type="search" autocomplete="off"
                        placeholder="${isProspect() ? 'Prospect no. (e.g. PRP-00012) or name' : 'AdmNo or name, e.g. HD01/001 or Amina'}">
                    <div id="finPayFindList" class="fin-found"></div></div><div id="finPicked">${payerChosen() ? pickedCard() : ''}</div>`, true, 'finPayFind')}
                <div class="fin-rc-section">PAYMENT</div>
                ${row('Amount Paid', `<div class="fin-money"><span>KES</span><input name="amount" type="number" min="1" step="0.01" required inputmode="decimal"></div>`, true)}
                ${row('Payment Date', `<input name="paidOn" type="date" value="${today()}" max="${today()}" required>`, true)}
                ${row('Payment Method', `<div class="fin-with-btn"><select name="method" required><option value="">-- select one --</option>
                    ${METHODS.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')}</select>
                    ${can('finance', 'setup') ? '<button type="button" class="btn-secondary btn-small" data-act="add-method" title="Add a payment method (Fee Setup > Payment Methods)">+</button>' : ''}</div>`, true)}
                ${row('Transaction Code / Ref No.', `<input name="reference" maxlength="60" placeholder="e.g. QX7892KL (M-Pesa code, bank slip or cheque no.)">`, false)}
                ${row('Deposit to (bank account)', `<select name="depositTo"${banks ? ' required' : ''}><option value="">-- select one --</option>
                    ${deposits.map(d => `<option value="${esc(d.label)}">${esc(d.label)}</option>`).join('')}</select>
                    ${banks ? '' : '<small class="fin-note">No bank accounts yet: add them in Manage Finance &gt; Fee Setup &gt; Bank Accounts.</small>'}`, banks)}
                <div id="finTermRow">${row('Semester', termSelect())}</div>
                ${row('Narration', `<input name="note" maxlength="300" placeholder="Optional, e.g. Being payment of school fees for Semester 1">`)}
                ${row('', `<button type="button" class="fin-link" data-act="more-options">&#9776; More options</button><br><small class="fin-note">Fee paid by, bank charges</small>
                    <div id="finMore" hidden>
                        <div class="fin-rc-row"><label>Fee paid by</label><div><input name="paidBy" maxlength="100" placeholder="e.g. the parent's name (blank = the student)"></div></div>
                        <div class="fin-rc-row"><label>Bank charges</label><div><div class="fin-money"><span>KES</span><input name="bankCharges" type="number" min="0" step="0.01" placeholder="0"></div>
                            <small class="fin-note">Charged by the bank on this deposit. Kept for the records; it is not taken off the student's fees.</small></div></div>
                    </div>`)}
                ${row('<small>* Required</small>', `<button type="submit" class="btn-submit fin-save" id="finPaySave">Save receipt</button>
                    <button type="button" class="btn-secondary" data-act="clear-receipt">Clear</button>`)}
              </form>
              <aside class="fin-rc-side"><div class="fin-dash-head">Your last receipts</div><div id="finMine">${lastReceiptsHtml()}</div></aside>
            </div>
            <details class="fin-rc-upload"><summary><span class="fin-xl">X</span><span><b>Upload receipts from Excel</b><br><small>Receipt many payments at once from the template</small></span></summary>
                <div class="fin-rc-upload-body">
                    <p class="fin-note">1. Download the template. 2. Fill in one payment per row (red columns must be filled in). 3. Upload it: each row gets its own receipt number, rows with a problem are skipped and listed below.</p>
                    <div class="fin-actions"><button type="button" class="btn-secondary" data-act="receipts-template">Download Template</button>
                        <label class="btn-submit fin-upload-btn">Upload Excel File<input type="file" id="finUploadFile" accept=".xlsx,.xls" hidden></label></div>
                    <div id="finUploadResult"></div>
                </div></details>`,
            after() {
                finder('finPayFind', async id => {
                    try {
                        if (isProspect()) state.prospect = await call('GET', '/prospect/' + encodeURIComponent(id));
                        else await loadStudent(id);
                        document.getElementById('finPicked').innerHTML = pickedCard();
                        document.getElementById('finTermRow').innerHTML = row('Semester', termSelect());
                    } catch (err) { fail(err); }
                }, () => isProspect() ? '/find-prospect' : '/find');
                earlierSearch();
                const form = document.getElementById('finPayForm');
                const ref = form.reference;
                const needRef = () => {
                    const need = form.method.value && NEEDS_REF[form.method.value] !== false;
                    ref.required = !!need;
                    ref.closest('.fin-rc-row').querySelector('label').innerHTML = 'Transaction Code / Ref No.' + (need ? ' <span class="req">*</span>' : '');
                    // Cash goes to the cash office unless a bank is chosen
                    if (form.method.value === 'CASH' && !form.depositTo.value) form.depositTo.value = [...form.depositTo.options].find(o => /^CASH OFFICE/.test(o.value))?.value || '';
                };
                form.method.addEventListener('change', needRef);
                needRef();
                document.getElementById('finUploadFile').addEventListener('change', event => uploadReceipts(event.target));
            }
        };
    }

    // Open an earlier receipt: search by receipt no., AdmNo, name or transaction code (reversed ones too), click to see it
    function earlierSearch() {
        const input = document.getElementById('finEarlierBox'), list = document.getElementById('finEarlierList');
        let timer = null;
        input.addEventListener('input', () => {
            clearTimeout(timer);
            const q = input.value.trim();
            if (q.length < 2) { list.innerHTML = ''; return; }
            timer = setTimeout(async () => {
                try {
                    const found = await call('GET', `/payments?q=${encodeURIComponent(q)}&voided=yes&limit=10`);
                    if (input.value.trim() !== q) return;
                    state.earlier = found;
                    list.innerHTML = found.length ? found.map(p => `<button type="button" class="fin-found-item" data-pay="${esc(p.id)}"><b>${esc(p.receiptNo)}</b> ${esc(p.studentName)}
                        <small>${esc(kes(p.amount))} &middot; ${esc(date(p.paidOn))}${p.voided ? ' &middot; reversed' : ''}</small></button>`).join('')
                        : '<div class="fin-note">No receipt found.</div>';
                } catch (err) { fail(err); }
            }, 250);
        });
        list.addEventListener('click', event => {
            const item = event.target.closest('[data-pay]');
            const p = item && (state.earlier || []).find(x => x.id === item.dataset.pay);
            if (p) { list.innerHTML = ''; showReceipt(p); }
        });
    }

    // The Semester box of the receipt: a short course student pays for the whole course
    function termSelect() {
        const length = !isProspect() && state.student && state.shortCourses && state.shortCourses.get(state.student.course);
        return length ? `<input type="hidden" name="term" value="SEMESTER 1"><span class="fin-short-badge">Short course</span> <b>${esc(length)}</b> &middot; the whole course, no semesters`
            : `<select name="term">${termOptions(state.term, '- none -')}</select>`;
    }

    function lastReceiptsHtml() {
        const list = state.lastReceipts || [];
        return list.length ? list.map(p => `<button type="button" class="fin-last${p.voided ? ' fin-void' : ''}" data-act="receipt" data-id="${esc(p.id)}">
                <b>${esc(p.receiptNo)}</b> <span class="fin-num">${kes(p.amount)}</span><br><small>${esc(p.studentName)} (${esc(p.admNo)}) &middot; ${esc(date(p.paidOn))}${p.voided ? ' &middot; reversed' : ''}</small></button>`).join('')
            : '<p class="fin-note">You have not taken any receipts yet. Your last five show here.</p>';
    }

    function pickedCard() {
        if (isProspect()) {
            const p = state.prospect;
            if (!p) return '';
            return `<div class="fin-card"><div><b>${esc(p.prospect.admNo)}</b> - ${esc(p.prospect.name)} <span class="fin-short-badge">Prospect</span><br><small>${esc(p.prospect.course || '')}${p.prospect.status ? ' &middot; ' + esc(p.prospect.status) : ''}</small></div>
                <div>Paid before admission ${kes(p.paid)}<br><small>Moves to the student's fees when they are admitted.</small></div></div>`;
        }
        const st = state.statement;
        if (!st) return '';
        return `<div class="fin-card"><div><b>${esc(st.student.admNo)}</b> - ${esc(st.student.name)}<br><small>${esc(st.student.course || '')}</small></div>
            <div>Charged ${kes(st.charged)} &middot; Paid ${kes(st.paid)}<br>${balanceText(st.balance)}</div>
            <button type="button" class="btn-secondary btn-small" data-act="open-statement" data-id="${esc(st.student.id)}">Statement</button></div>`;
    }

    async function submitPayment(form) {
        const who = payerChosen();
        if (!who) return showToast(isProspect() ? 'Choose the prospect first.' : 'Choose the student first.', 'warning');
        const button = document.getElementById('finPaySave');
        const data = Object.fromEntries(new FormData(form));
        if (!data.method) return showToast('Choose the payment method.', 'warning');
        if (NEEDS_REF[data.method] !== false && !String(data.reference).trim()) return showToast('Enter the transaction code / reference number.', 'warning');
        const person = isProspect() ? who.prospect : who;   // a prospect's details, or state.student
        const sure = `Save receipt: ${kes(data.amount)} ${METHOD_NAME[data.method] || data.method} from ${person.name} (${person.admNo})${data.paidBy ? ', paid by ' + data.paidBy : ''}?\n\n` +
            `${data.depositTo ? 'Deposited to ' + data.depositTo + '. ' : ''}A receipt number is given and the payment cannot be deleted, only reversed.`;
        if (!await fewaConfirm(sure)) return;
        button.disabled = true;
        try {
            const payment = await call('POST', '/payment', isProspect() ? { ...data, payerType: 'prospect', applicationId: person.id }
                : { ...data, payerType: 'student', studentId: person.id });
            showToast(`Receipt ${payment.receiptNo} saved.`);
            if (isProspect()) state.prospect = await call('GET', '/prospect/' + encodeURIComponent(person.id));
            else await loadStudent(person.id);
            await show('receipt');
            showReceipt(payment);
        } catch (err) { fail(err); }
        button.disabled = false;
    }

    /* ---------- Upload receipts from Excel ---------- */
    const RECEIPT_TEMPLATE = 'receipts-upload-template.xlsx';
    const receiptColumns = () => [
        { field: 'admNo', title: 'AdmNo', required: true },
        { field: 'amount', title: 'Amount Paid (KES)', required: true },
        { field: 'paidOn', title: 'Payment Date', required: true, kind: 'date', help: 'day/month/year, e.g. 30/11/2026 (not in the future)' },
        { field: 'method', title: 'Payment Method', required: true, choices: METHODS.map(([, n]) => n) },
        { field: 'reference', title: 'Transaction Code / Ref No.', help: 'M-Pesa code, bank slip or cheque number (not needed for cash)' },
        { field: 'depositTo', title: 'Deposit To', required: state.deposits.length > 1, choices: state.deposits.map(d => d.label) },
        { field: 'term', title: 'Semester', choices: state.terms },
        { field: 'note', title: 'Narration' },
        { field: 'paidBy', title: 'Fee Paid By' },
        { field: 'bankCharges', title: 'Bank Charges (KES)' }];

    async function uploadReceipts(input) {
        const file = input.files[0];
        input.value = '';
        if (!file) return;
        const holder = document.getElementById('finUploadResult');
        let rows;
        try { rows = await FewaExcel.read(file, RECEIPT_TEMPLATE); }
        catch (err) { holder.innerHTML = `<p class="fin-note fin-bad">${esc(err.template ? err.message : 'The file could not be read. Save it as .xlsx from Excel and try again.')}</p>`; return; }
        const { missingColumns, people } = FewaExcel.check(rows, receiptColumns());
        if (missingColumns.length) { holder.innerHTML = `<p class="fin-note fin-bad">Nothing was uploaded: these columns are missing: ${esc(missingColumns.join(', '))}.</p>`; return; }
        if (!people.length) { holder.innerHTML = '<p class="fin-note fin-bad">The file has no rows.</p>'; return; }
        const good = people.filter(p => !p.problems.length);
        const total = good.reduce((s, p) => s + (Number(p.values.amount) || 0), 0);
        if (!good.length) return showUploadResult(people.map(p => ({ line: p.line, ok: false, text: p.problems.join('; ') })), rows, file.name);
        if (!await fewaConfirm(`Record ${good.length} receipt${good.length === 1 ? '' : 's'} totalling ${kes(total)} from ${file.name}?` +
            `${good.length < people.length ? `\n\n${people.length - good.length} row(s) with problems will be skipped.` : ''}`)) return;
        holder.innerHTML = '<p class="fin-note">Recording the receipts...</p>';
        try {
            const result = good.length ? await call('POST', '/payments-upload', { rows: good.map(p => ({ line: p.line, ...p.values })) }) : { results: [] };
            const byLine = new Map(result.results.map(r => [r.line, r]));
            const all = people.map(p => p.problems.length ? { line: p.line, ok: false, text: p.problems.join('; ') } : byLine.get(p.line) || { line: p.line, ok: false, text: 'Not recorded' });
            showUploadResult(all, rows, file.name);
            state.lastReceipts = await call('GET', '/payments?mine=1&limit=5&voided=yes').catch(() => state.lastReceipts);
            document.getElementById('finMine').innerHTML = lastReceiptsHtml();
            const next = await call('GET', '/next-receipt').catch(() => null);
            if (next) document.getElementById('finNextNo').textContent = next.receiptNo;
        } catch (err) { holder.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`; }
    }

    function showUploadResult(results, rows, fileName) {
        const ok = results.filter(r => r.ok).length;
        state.uploadFeedback = { results, rows, fileName };
        document.getElementById('finUploadResult').innerHTML = `<div class="fin-totals"><b class="${ok ? 'fin-good' : 'fin-bad'}">${ok} of ${results.length} row${results.length === 1 ? '' : 's'} recorded.</b>
            ${ok < results.length ? '<button type="button" class="btn-secondary btn-small" data-act="upload-feedback">Download the rows with feedback</button>' : ''}</div>
            <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Row</th><th>Result</th></tr></thead><tbody>
            ${results.map(r => `<tr><td>${r.line}</td><td class="${r.ok ? 'fin-good' : 'fin-bad'}">${esc(r.text)}</td></tr>`).join('')}</tbody></table></div>`;
    }

    /* ---------- Payments register ---------- */
    function registerTable(rows, actions = true) {
        if (!rows.length) return '<p class="fin-note">No payments found.</p>';
        return `<div class="table-wrap"><table class="data-table fin-table">
            <thead><tr><th>Receipt</th><th>Date</th><th>AdmNo</th><th>Student</th><th>Method</th><th>Reference</th>${actions ? '<th>Deposit to</th>' : ''}<th class="fin-num">Amount</th><th>By</th>${actions ? '<th></th>' : ''}</tr></thead>
            <tbody>${rows.map(p => `<tr class="${p.voided ? 'fin-void' : ''}"><td>${esc(p.receiptNo)}</td><td>${esc(date(p.paidOn))}</td><td>${esc(p.admNo)}</td>
                <td>${esc(p.studentName)}${p.payerType === 'prospect' ? ' <small>(prospect)</small>' : ''}${p.paidBy ? `<br><small>paid by ${esc(p.paidBy)}</small>` : ''}</td><td>${esc(METHOD_NAME[p.method] || p.method)}</td><td>${esc(p.reference)}</td>
                ${actions ? `<td>${esc(p.depositTo || '')}</td>` : ''}<td class="fin-num">${kes(p.amount)}</td>
                <td>${esc(p.createdBy)}</td>
                ${actions ? `<td class="fin-row-actions"><button type="button" class="btn-small" data-act="receipt" data-id="${esc(p.id)}">Receipt</button>
                    ${!p.voided && mayVoid() ? `<button type="button" class="btn-small btn-delete" data-act="void-payment" data-id="${esc(p.id)}">Reverse</button>` : ''}
                    ${p.voided ? `<small title="${esc(p.voidReason)}">Reversed</small>` : ''}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
    }

    async function payments() {
        return {
            html: `<div class="section-title">PAYMENTS REGISTER</div>
            <form id="finFilter" data-form="payments" class="fin-filter">
                <div class="form-group"><label>From</label><input type="date" name="from" value="${today().slice(0, 8)}01"></div>
                <div class="form-group"><label>To</label><input type="date" name="to" value="${today()}"></div>
                <div class="form-group"><label>Method</label><select name="method"><option value="">All</option>${METHODS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select></div>
                <div class="form-group"><label>Search</label><input name="q" placeholder="Name, AdmNo, receipt, reference"></div>
                <label class="fin-check"><input type="checkbox" name="voided" value="yes"> Include reversed</label>
                <button type="submit" class="btn-submit">Show</button>
                <button type="button" class="btn-secondary" data-act="export-payments">Export to Excel (CSV)</button>
            </form>
            <div id="finRegister"></div>`,
            after: () => runRegister()
        };
    }

    async function runRegister() {
        const form = document.getElementById('finFilter');
        const params = new URLSearchParams(Object.fromEntries([...new FormData(form)].filter(([, v]) => v)));
        const holder = document.getElementById('finRegister');
        holder.innerHTML = '<p class="fin-note">Loading...</p>';
        try {
            state.register = await call('GET', '/payments?' + params);
            const live = state.register.filter(p => !p.voided);
            const byMethod = Object.entries(METHOD_NAME).map(([v, n]) => [n, live.filter(p => p.method === v).reduce((s, p) => s + p.amount, 0)]).filter(([, total]) => total);
            holder.innerHTML = `<div class="fin-totals"><b>${live.length} payment${live.length === 1 ? '' : 's'}: ${kes(live.reduce((s, p) => s + p.amount, 0))}</b>
                ${byMethod.map(([n, total]) => `<span>${esc(n)} ${kes(total)}</span>`).join('')}</div>
                ${state.register.length >= 1000 ? '<p class="fin-note fin-bad">Only the newest 1,000 are shown. Narrow the dates.</p>' : ''}
                ${registerTable(state.register)}`;
        } catch (err) { holder.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`; }
    }

    /* ---------- Student statement ---------- */
    async function statement() {
        return {
            html: `<div class="section-title">STUDENT STATEMENT</div>
            <div class="fin-find"><label for="finStFind">Student (AdmNo or name)</label>
                <input id="finStFind" type="search" autocomplete="off" placeholder="Start typing, e.g. HD01/001 or Amina">
                <div id="finStFindList" class="fin-found"></div></div>
            <div id="finStatement">${state.statement ? statementHtml() : '<p class="fin-note">Choose a student to see what they were charged and have paid.</p>'}</div>`,
            after() {
                finder('finStFind', async id => {
                    try { await loadStudent(id); document.getElementById('finStatement').innerHTML = statementHtml(); } catch (err) { fail(err); }
                });
            }
        };
    }

    function statementHtml() {
        const st = state.statement;
        const charges = st.charges.length ? `<div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Date</th><th>Semester</th><th>Description</th><th class="fin-num">Amount</th><th></th></tr></thead>
            <tbody>${st.charges.map(c => `<tr class="${c.voided ? 'fin-void' : ''}"><td>${esc(date(c.createdAt))}</td><td>${esc(c.term)}</td><td>${esc(c.description)}${c.amount < 0 ? ' <small>(waiver)</small>' : ''}</td>
                <td class="fin-num">${kes(c.amount)}</td><td class="fin-row-actions">${c.voided ? `<small title="${esc(c.voidReason)}">Reversed</small>` :
                    (mayVoid() ? `<button type="button" class="btn-small btn-delete" data-act="void-charge" data-id="${esc(c.id)}">Reverse</button>` : '')}</td></tr>`).join('')}</tbody></table></div>`
            : '<p class="fin-note">No charges yet.</p>';
        const rows = st.payments.length ? `<div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th>Reference</th><th class="fin-num">Amount</th><th></th></tr></thead>
            <tbody>${st.payments.map(p => `<tr class="${p.voided ? 'fin-void' : ''}"><td>${esc(p.receiptNo)}</td><td>${esc(date(p.paidOn))}</td><td>${esc(METHOD_NAME[p.method] || p.method)}</td><td>${esc(p.reference)}</td>
                <td class="fin-num">${kes(p.amount)}</td><td class="fin-row-actions"><button type="button" class="btn-small" data-act="receipt" data-id="${esc(p.id)}">Receipt</button>
                ${p.voided ? `<small title="${esc(p.voidReason)}">Reversed</small>` : (mayVoid() ? `<button type="button" class="btn-small btn-delete" data-act="void-payment" data-id="${esc(p.id)}">Reverse</button>` : '')}</td></tr>`).join('')}</tbody></table></div>`
            : '<p class="fin-note">No payments yet.</p>';
        return `${pickedCard()}
            <div class="fin-actions"><button type="button" class="btn-secondary" data-act="print-statement">Print Statement</button>
                ${mayAdd() ? '<button type="button" class="btn-secondary" data-act="tab" data-tab="receipt">Receipt a Payment</button>' : ''}</div>
            <div class="report-subtitle">Charges</div>${charges}
            <div class="report-subtitle">Payments</div>${rows}
            ${mayAdd() ? `<div class="report-subtitle">Add a Charge${mayEdit() ? ' or Waiver' : ''}</div>
            <form data-form="charge" class="fin-form"><div class="grid-3">
                <div class="form-group"><label>Description *</label><input name="description" required maxlength="200" placeholder="e.g. Uniform, Exam fee"></div>
                ${termField()}
                <div class="form-group"><label>Amount (KES) *</label><input name="amount" type="number" min="0.01" step="0.01" required></div>
                ${mayEdit() ? `<div class="form-group"><label>Type</label><select name="kind"><option value="charge">Charge (student owes more)</option><option value="waiver">Waiver / bursary (student owes less)</option></select></div>` : ''}
            </div><div class="action-bar"><button type="submit" class="btn-submit">Add</button></div></form>` : ''}
            ${discountsHtml()}`;
    }

    // Discounts of Fee Setup that fit this student: staff give them one by one (it becomes a waiver on the statement)
    function discountsHtml() {
        const list = state.discounts || [];
        if (!list.length) return '';
        return `<div class="report-subtitle">Discounts Available (from Fee Setup)</div>
            <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Discount</th><th>Fee</th><th>Semester</th><th class="fin-num">Charged</th><th class="fin-num">Takes off</th><th></th></tr></thead><tbody>
            ${list.map(d => `<tr><td>${esc(d.discountType)} <small>(${d.calculatedAs === 'PERCENT' ? d.value + '%' : kes(d.value)})</small></td><td>${esc(d.feeType || 'All fees')}</td><td>${esc(d.term)}</td>
                <td class="fin-num">${kes(d.base)}</td><td class="fin-num">${kes(d.amount)}</td><td class="fin-row-actions">${d.given ? '<small>Given</small>'
                : mayEdit() ? `<button type="button" class="btn-small" data-act="give-discount" data-id="${esc(d.id)}">Give</button>` : ''}</td></tr>`).join('')}
            </tbody></table></div>`;
    }

    async function submitCharge(form) {
        const data = Object.fromEntries(new FormData(form));
        const amount = Number(data.amount) * (data.kind === 'waiver' ? -1 : 1);
        try {
            await call('POST', '/charge', { studentId: state.student.id, description: data.description, term: data.term, amount });
            showToast(amount < 0 ? 'Waiver added.' : 'Charge added.');
            await loadStudent(state.student.id);
            document.getElementById('finStatement').innerHTML = statementHtml();
        } catch (err) { fail(err); }
    }

    /* ---------- Fee structure ---------- */
    async function fees() {
        const items = await call('GET', '/fee-structure');
        state.feeTypes = await call('GET', '/fee-types').catch(() => []);   // Fee Setup > Fee Types
        state.preview = null;
        // Terms that have fee items but are no longer (or not yet) in Settings still show, so nothing is hidden
        items.forEach(f => { if (!state.terms.includes(f.term)) state.terms.push(f.term); });
        if (!state.term) state.term = state.terms[0] || '';
        const shown = items.filter(f => f.term === state.term);
        const byCourse = new Map();
        shown.forEach(f => byCourse.set(f.course, [...(byCourse.get(f.course) || []), f]));
        const others = [...new Set(items.map(f => f.term))].filter(t => t !== state.term);
        return {
            html: `<div class="section-title">FEE STRUCTURE</div>
            ${!state.terms.length ? '<p class="fin-note fin-bad">No semesters yet. Add the courses in Settings > Program Setup > Courses and their periods in Academic Management > Semester Schedule first, then come back here.</p>'
                : `<div class="fin-filter"><div class="form-group"><label>Semester</label><select id="finTerm" data-act="pick-term">${termOptions(state.term)}</select></div></div>`}
            ${byCourse.size ? [...byCourse].map(([course, list]) => `<div class="report-subtitle">${esc(course)} - ${kes(list.reduce((s, f) => s + f.amount, 0))} per student</div>
                <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Fee item</th><th class="fin-num">Amount</th><th></th></tr></thead><tbody>
                ${list.map(f => `<tr><td>${esc(f.item)}</td><td class="fin-num">${kes(f.amount)}</td><td class="fin-row-actions">${mayEdit() ?
                    `<button type="button" class="btn-small" data-act="edit-fee" data-id="${esc(f.id)}" data-item="${esc(f.item)}" data-amount="${f.amount}">Edit</button>
                     <button type="button" class="btn-small btn-delete" data-act="delete-fee" data-id="${esc(f.id)}" data-item="${esc(f.item)}">Remove</button>` : ''}</td></tr>`).join('')}
                </tbody></table></div>`).join('') : `<p class="fin-note">No fee items for ${esc(state.term || 'this semester')} yet.</p>`}
            ${mayEdit() && state.term ? `<div class="report-subtitle">Add a Fee Item to ${esc(state.term)}</div>
            <form data-form="fee" class="fin-form"><div class="grid-3">
                <div class="form-group"><label>Course *</label><select name="course" required>${courseOptions('', '- choose -')}</select></div>
                <div class="form-group"><label>Fee item *</label>${state.feeTypes.length
                    ? `<select name="item" required>${feeItemOptions('')}</select>`
                    : `<input name="item" required maxlength="100" placeholder="e.g. Tuition"><small>No Fee Types yet: add them in Fee Setup > Fee Types.</small>`}</div>
                <div class="form-group"><label>Amount (KES) *</label><input name="amount" type="number" min="0" step="0.01" required></div>
            </div><div class="action-bar"><button type="submit" class="btn-submit">Add Fee Item</button></div></form>
            ${others.length && !shown.length ? `<form data-form="copy" class="fin-form fin-filter"><div class="form-group"><label>Copy all fee items from</label><select name="fromTerm">${others.map(t => `<option>${esc(t)}</option>`).join('')}</select></div><button type="submit" class="btn-secondary">Copy to ${esc(state.term)}</button></form>` : ''}` : ''}
            ${mayAdd() && state.term && shown.length ? `<div class="report-subtitle">Post ${esc(state.term)} Fees to Students</div>
            <p class="fin-note">Charges each active student the fee items of their course for this term. A fee item is never charged twice to the same student, so pressing this again is safe.</p>
            <form data-form="post" class="fin-form fin-filter"><div class="form-group"><label>Course</label><select name="course">${courseOptions('', 'All courses with fees')}</select></div>
                <button type="submit" class="btn-secondary">Preview</button></form>
            <div id="finPostResult"></div>` : ''}`
        };
    }

    // The fee items offered for a course: the active Fee Types of Fee Setup that apply to it (none chosen yet: all)
    const feeItemOptions = course => {
        const mine = String(course || '').trim().toLowerCase();
        const list = (state.feeTypes || []).filter(f => !f.appliesTo || !mine || f.appliesTo.toLowerCase() === mine);
        return `<option value="">- choose -</option>` + list.map(f => `<option value="${esc(f.name)}">${esc(f.name)}</option>`).join('');
    };

    async function submitFee(form) {
        const data = Object.fromEntries(new FormData(form));
        try {
            // A short course's fees are for the whole course: always SEMESTER 1
            const short = state.shortCourses && state.shortCourses.has(data.course);
            await call('POST', '/fee-structure', { ...data, term: short ? 'SEMESTER 1' : state.term });
            showToast(short ? `Fee item added for the whole short course (${state.shortCourses.get(data.course)}, kept under SEMESTER 1).` : 'Fee item added.');
            show('fees');
        } catch (err) { fail(err); }
    }

    async function previewPost(form) {
        const course = new FormData(form).get('course');
        const holder = document.getElementById('finPostResult');
        try {
            const result = await call('POST', '/post-fees', { term: state.term, course, preview: true });
            state.preview = { term: state.term, course };
            holder.innerHTML = result.charges
                ? `<div class="fin-card"><div>This will add <b>${result.charges}</b> charge${result.charges === 1 ? '' : 's'} to <b>${result.students}</b> student${result.students === 1 ? '' : 's'}, totalling <b>${kes(result.total)}</b>.</div>
                    <button type="button" class="btn-submit" data-act="post-confirm">Post Fees Now</button></div>`
                : '<p class="fin-note">Nothing to post: every active student of these courses has already been charged for this term, or no active student has a course with fees.</p>';
        } catch (err) { fail(err); }
    }

    async function confirmPost() {
        if (!state.preview) return;
        try {
            const result = await call('POST', '/post-fees', state.preview);
            showToast(`${result.charges} charge${result.charges === 1 ? '' : 's'} posted to ${result.students} student${result.students === 1 ? '' : 's'} (${kes(result.total)}).`);
            state.preview = null;
            document.getElementById('finPostResult').innerHTML = '';
        } catch (err) { fail(err); }
    }

    /* ---------- Balances ---------- */
    async function balances() {
        const rows = await call('GET', '/balances');
        state.balances = rows;
        return {
            html: `<div class="section-title">STUDENT BALANCES</div>
            <div class="fin-filter">
                <div class="form-group"><label>Course</label><select id="finBalCourse" data-act="filter-balances">${courseOptions('', 'All courses')}</select></div>
                <div class="form-group"><label>Show</label><select id="finBalShow" data-act="filter-balances"><option value="owing">Students who owe</option><option value="all">Everyone</option><option value="credit">Paid in advance</option></select></div>
                <button type="button" class="btn-secondary" data-act="export-balances">Export to Excel (CSV)</button></div>
            <div id="finBalances"></div>`,
            after: drawBalances
        };
    }

    function balanceRows() {
        const course = document.getElementById('finBalCourse').value.toLowerCase();
        const show = document.getElementById('finBalShow').value;
        return state.balances.filter(b => (!course || (b.course || '').toLowerCase() === course) &&
            (show === 'all' || (show === 'owing' ? b.balance > 0 : b.balance < 0)));
    }

    function drawBalances() {
        const rows = balanceRows();
        document.getElementById('finBalances').innerHTML = rows.length ? `<div class="fin-totals"><b>${rows.length} student${rows.length === 1 ? '' : 's'}</b>
            <span>Charged ${kes(rows.reduce((s, b) => s + b.charged, 0))}</span><span>Paid ${kes(rows.reduce((s, b) => s + b.paid, 0))}</span>
            <span>Balance ${kes(rows.reduce((s, b) => s + b.balance, 0))}</span></div>
            <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>AdmNo</th><th>Student</th><th>Course</th><th class="fin-num">Charged</th><th class="fin-num">Paid</th><th class="fin-num">Balance</th><th></th></tr></thead>
            <tbody>${rows.map(b => `<tr><td>${esc(b.admNo)}</td><td>${esc(b.name)}${b.activeStudent === 'no' ? ' <small>(inactive)</small>' : ''}</td><td>${esc(b.course)}</td>
                <td class="fin-num">${kes(b.charged)}</td><td class="fin-num">${kes(b.paid)}</td><td class="fin-num ${b.balance > 0 ? 'fin-bad' : 'fin-good'}">${kes(b.balance)}</td>
                <td><button type="button" class="btn-small" data-act="open-statement" data-id="${esc(b.id)}">Statement</button></td></tr>`).join('')}</tbody></table></div>`
            : '<p class="fin-note">No students to show.</p>';
    }

    /* ---------- Receipt and statement printing ---------- */
    // stamp: { doc: 'receipt' | 'statement', docDate, final } adds the signature and school stamp (Settings > Stamp and Signatures)
    function overlay(html, stamp) {
        closeOverlay();
        const box = document.createElement('div');
        box.id = 'finOverlay';
        box.innerHTML = `<div class="fin-paper"><div class="fin-paper-bar no-print">
            <button type="button" class="btn-submit" data-act="print">Print</button><button type="button" class="btn-secondary" data-act="close-overlay">Close</button></div>${html}</div>`;
        document.body.appendChild(box);
        document.body.classList.add('fin-printing');
        if (stamp && typeof addStampTo === 'function') addStampTo(stamp.doc, box.querySelector('.fin-paper'), stamp);
        box.addEventListener('click', event => {
            const act = event.target.closest('[data-act]');
            if (act && act.dataset.act === 'print') window.print();
            else if (act && act.dataset.act === 'close-overlay' || event.target === box) closeOverlay();
        });
    }

    function closeOverlay() {
        const old = document.getElementById('finOverlay');
        if (old) old.remove();
        document.body.classList.remove('fin-printing');
    }

    function letterhead(title) {
        const o = state.org || {};
        return `<div class="fin-head">${o.logo ? `<img src="${esc(o.logo)}" alt="">` : ''}<div><h2>${esc(o.collegeName || 'FEWA Beauty & Fashion College')}</h2>
            <small>${[o.postalAddress, o.phone, o.email].filter(Boolean).map(esc).join(' &middot; ')}</small></div></div><h3 class="fin-title">${esc(title)}</h3>`;
    }

    async function showReceipt(payment) {
        // The balance now, with the rest of the receipt as it was recorded
        let balance = null;
        if (payment.payerType !== 'prospect') try { balance = (await call('GET', '/student/' + encodeURIComponent(payment.studentId))).balance; } catch { }
        overlay(`${letterhead('OFFICIAL RECEIPT')}${payment.voided ? '<div class="fin-stamp">REVERSED</div>' : ''}
            <table class="fin-receipt">
                <tr><th>Receipt No.</th><td>${esc(payment.receiptNo)}</td><th>Date</th><td>${esc(date(payment.paidOn))}</td></tr>
                <tr><th>Received from</th><td colspan="3">${esc(payment.studentName)} (${esc(payment.admNo)})${payment.payerType === 'prospect' ? ' - prospect (before admission)' : ''}</td></tr>
                ${payment.paidBy ? `<tr><th>Fee paid by</th><td colspan="3">${esc(payment.paidBy)}</td></tr>` : ''}
                <tr><th>Amount</th><td colspan="3"><b>${kes(payment.amount)}</b></td></tr>
                <tr><th>Payment method</th><td>${esc(METHOD_NAME[payment.method] || payment.method)}</td><th>Reference</th><td>${esc(payment.reference) || '-'}</td></tr>
                ${payment.depositTo ? `<tr><th>Deposited to</th><td colspan="3">${esc(payment.depositTo)}</td></tr>` : ''}
                ${payment.term ? `<tr><th>Semester</th><td colspan="3">${esc(payment.term)}</td></tr>` : ''}
                ${payment.note ? `<tr><th>Narration</th><td colspan="3">${esc(payment.note)}</td></tr>` : ''}
                ${balance === null ? '' : `<tr><th>Fee balance now</th><td colspan="3">${balance > 0 ? kes(balance) + ' due' : balance < 0 ? kes(-balance) + ' paid in advance' : 'Fully paid'}</td></tr>`}
                <tr><th>Received by</th><td colspan="3">${esc(payment.createdBy)}</td></tr>
            </table><p class="fin-foot">This receipt is a computer record of the college system. Thank you.</p>`,
            { doc: 'receipt', docDate: String(payment.paidOn || '').slice(0, 10), final: !payment.voided });
    }

    function printStatement() {
        const st = state.statement;
        if (!st) return;
        const lines = [...st.charges.filter(c => !c.voided).map(c => ({ at: c.createdAt, text: `${c.description}${c.term ? ' (' + c.term + ')' : ''}`, debit: c.amount > 0 ? c.amount : 0, credit: c.amount < 0 ? -c.amount : 0 })),
            ...st.payments.filter(p => !p.voided).map(p => ({ at: p.paidOn, text: `Payment ${p.receiptNo} - ${METHOD_NAME[p.method] || p.method}${p.reference ? ' ' + p.reference : ''}`, debit: 0, credit: p.amount }))]
            .sort((a, b) => String(a.at).localeCompare(String(b.at)));
        let running = 0;
        overlay(`${letterhead('FEE STATEMENT')}<p><b>${esc(st.student.name)}</b> (${esc(st.student.admNo)})<br>${esc(st.student.course || '')}<br><small>Printed ${esc(date(today()))}</small></p>
            <table class="data-table fin-table"><thead><tr><th>Date</th><th>Details</th><th class="fin-num">Charged</th><th class="fin-num">Paid</th><th class="fin-num">Balance</th></tr></thead><tbody>
            ${lines.map(l => { running = Math.round((running + l.debit - l.credit) * 100) / 100; return `<tr><td>${esc(date(l.at))}</td><td>${esc(l.text)}</td>
                <td class="fin-num">${l.debit ? kes(l.debit) : ''}</td><td class="fin-num">${l.credit ? kes(l.credit) : ''}</td><td class="fin-num">${kes(running)}</td></tr>`; }).join('')}
            <tr><th colspan="2">Total</th><th class="fin-num">${kes(st.charged)}</th><th class="fin-num">${kes(st.paid)}</th><th class="fin-num">${kes(st.balance)}</th></tr></tbody></table>
            <p><b>${st.balance > 0 ? 'Balance due: ' + kes(st.balance) : st.balance < 0 ? 'Paid in advance: ' + kes(-st.balance) : 'Fully paid'}</b></p>`,
            { doc: 'statement', docDate: today() });
    }

    /* ---------- Export (CSV opens in Excel) ---------- */
    function download(name, rows) {
        // A cell that starts with = + - @ would run as a formula in Excel: a ' in front keeps it text
        const cell = v => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
        const blob = new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `${name}-${today()}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }

    /* ---------- Clicks and forms ---------- */
    const actions = {
        tab: el => show(el.dataset.tab),
        'open-statement': async el => {
            try { await loadStudent(el.dataset.id); show('statement'); } catch (err) { fail(err); }
        },
        receipt: async el => {
            const known = [...state.register, ...(state.lastReceipts || []), ...(state.statement ? state.statement.payments.map(p => ({ ...p, studentId: state.student.id, admNo: state.student.admNo, studentName: state.student.name })) : [])]
                .find(p => p.id === el.dataset.id);
            if (known) showReceipt(known);
        },
        'void-payment': async el => {
            const reason = prompt('Reverse this payment?\n\nIt stays on record as reversed (it is never deleted). Reason:');
            if (reason === null) return;
            try {
                await call('POST', `/payment/${encodeURIComponent(el.dataset.id)}/void`, { reason });
                showToast('Payment reversed.');
                if (state.tab === 'payments') runRegister();
                else if (state.tab === 'statement' && state.student) { await loadStudent(state.student.id); document.getElementById('finStatement').innerHTML = statementHtml(); }
                else show(state.tab);
            } catch (err) { fail(err); }
        },
        'void-charge': async el => {
            const reason = prompt('Reverse this charge?\n\nIt stays on record as reversed (it is never deleted). Reason:');
            if (reason === null) return;
            try {
                await call('POST', `/charge/${encodeURIComponent(el.dataset.id)}/void`, { reason });
                showToast('Charge reversed.');
                await loadStudent(state.student.id);
                document.getElementById('finStatement').innerHTML = statementHtml();
            } catch (err) { fail(err); }
        },
        'print-statement': printStatement,
        'give-discount': async el => {
            const d = (state.discounts || []).find(x => x.id === el.dataset.id);
            if (!d || !await fewaConfirm(`Give ${state.student.name} the discount "${d.discountType}" on ${d.feeType || 'all fees'} (${d.term})?\n\nIt takes ${kes(d.amount)} off what the student owes. It can be reversed later.`)) return;
            try {
                await call('POST', '/charge', { studentId: state.student.id, description: d.description, term: d.term, amount: -d.amount });
                showToast('Discount given.');
                await loadStudent(state.student.id);
                document.getElementById('finStatement').innerHTML = statementHtml();
            } catch (err) { fail(err); }
        },
        'export-payments': () => download('FEWA-payments', [['Receipt', 'Date', 'AdmNo', 'Student', 'Prospect', 'Fee paid by', 'Method', 'Reference', 'Deposit to', 'Amount', 'Bank charges', 'Narration', 'Received by', 'Reversed'],
            ...state.register.map(p => [p.receiptNo, p.paidOn, p.admNo, p.studentName, p.payerType === 'prospect' ? 'YES' : '', p.paidBy, METHOD_NAME[p.method] || p.method,
                p.reference, p.depositTo, p.amount, p.bankCharges, p.note, p.createdBy, p.voided ? 'YES' : ''])]),
        'export-balances': () => download('FEWA-balances', [['AdmNo', 'Student', 'Course', 'Charged', 'Paid', 'Balance'],
            ...balanceRows().map(b => [b.admNo, b.name, b.course, b.charged, b.paid, b.balance])]),
        'filter-balances': drawBalances,
        'pick-term': el => { state.term = el.value; show('fees'); },
        'edit-fee': async el => {
            const item = prompt('Fee item name:', el.dataset.item);
            if (item === null) return;
            const amount = prompt('Amount (KES):', el.dataset.amount);
            if (amount === null) return;
            try { await call('PUT', '/fee-structure/' + encodeURIComponent(el.dataset.id), { item, amount }); showToast('Fee item changed. Charges already posted stay as they are.'); show('fees'); } catch (err) { fail(err); }
        },
        'delete-fee': async el => {
            if (!await fewaConfirm(`Remove "${el.dataset.item}" from the fee structure?\n\nCharges already posted to students stay.`)) return;
            try { await call('DELETE', '/fee-structure/' + encodeURIComponent(el.dataset.id)); show('fees'); } catch (err) { fail(err); }
        },
        'post-confirm': confirmPost,
        // Dashboard dates
        'dash-range': el => { state.dash = rangeOf(el.dataset.range); show('dashboard'); },
        // Receipt tab
        payer: el => {
            if (state.payer === el.dataset.payer) return;
            state.payer = el.dataset.payer;
            show('receipt');
        },
        'earlier-receipt': () => { const box = document.getElementById('finEarlier'); box.hidden = !box.hidden; if (!box.hidden) document.getElementById('finEarlierBox').focus(); },
        'more-options': () => { const box = document.getElementById('finMore'); box.hidden = !box.hidden; },
        'clear-receipt': () => {
            if (isProspect()) state.prospect = null; else { state.student = null; state.statement = null; }
            show('receipt');
        },
        'add-method': async () => {
            const name = (prompt('New payment method (e.g. AIRTEL MONEY). It is added to Fee Setup > Payment Methods:') || '').trim().replace(/\s+/g, ' ').toUpperCase();
            if (!name) return;
            if (METHODS.some(([, n]) => n.toUpperCase() === name)) return showToast(`${name} is already in the list.`, 'warning');
            if (!await fewaConfirm(`Add the payment method ${name}?`)) return;
            try {
                await fewaDB.put('payment_methods', { id: 'pm-' + Date.now().toString(36), name, status: 'ACTIVE', updatedAt: new Date().toISOString() });
                await loadSettings();
                showToast(`${name} added. Tick it for each school in Fee Setup > School Payment Methods.`);
                const keep = Object.fromEntries(new FormData(document.getElementById('finPayForm')));
                await show('receipt');
                const form = document.getElementById('finPayForm');
                for (const [k, v] of Object.entries(keep)) if (form.elements[k] && v) form.elements[k].value = v;
                const added = METHODS.find(([, n]) => n.toUpperCase() === name);
                if (added) { form.method.value = added[0]; form.method.dispatchEvent(new Event('change')); }
            } catch (err) { fail(err); }
        },
        'receipts-template': async () => {
            try { await FewaExcel.template(RECEIPT_TEMPLATE, receiptColumns(), 'Receipts'); } catch (err) { fail(err); }
        },
        'upload-feedback': () => {
            const f = state.uploadFeedback;
            if (f) FewaExcel.feedback(f.fileName, f.rows[0] || [], f.rows.slice(1).filter(r => r.some(c => FewaExcel.shown(c).trim() !== '')),
                f.results, RECEIPT_TEMPLATE);
        }
    };

    const forms = {
        pay: submitPayment, charge: submitCharge, fee: submitFee, post: previewPost,
        payments: runRegister,
        dash: form => {
            const data = Object.fromEntries(new FormData(form));
            if (!data.from || !data.to) return showToast('Choose both dates.', 'warning');
            if (data.from > data.to) return showToast('The From date is after the To date.', 'warning');
            state.dash = [data.from, data.to];
            show('dashboard');
        },
        copy: async form => {
            try { const r = await call('POST', '/fee-structure-copy', { fromTerm: new FormData(form).get('fromTerm'), toTerm: state.term }); showToast(`${r.copied} fee item(s) copied.`); show('fees'); } catch (err) { fail(err); }
        }
    };

    function wire() {
        app().addEventListener('click', event => {
            const el = event.target.closest('[data-act]');
            if (el && el.tagName !== 'SELECT' && actions[el.dataset.act]) actions[el.dataset.act](el);
        });
        app().addEventListener('change', event => {
            // Fee structure: the fee items follow the chosen course
            const pick = event.target.closest('form[data-form="fee"] select[name="course"]');
            if (pick) {
                const box = pick.form.querySelector('select[name="item"]');
                if (box) box.innerHTML = feeItemOptions(pick.value);
            }
            const el = event.target.closest('select[data-act]');
            if (el && actions[el.dataset.act]) actions[el.dataset.act](el);
        });
        app().addEventListener('submit', event => {
            const form = event.target.closest('form[data-form]');
            if (!form) return;
            event.preventDefault();
            forms[form.dataset.form](form);
        });
    }
})();