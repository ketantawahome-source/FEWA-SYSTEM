/* ---------- Manage Finance > Payments (the staff screens) ----------
   Drawn into <div id="financeApp"> of StudentAdmissions.html; financeOpen() is called each time the Payments link is
   pressed. Every number comes from the server (finance.mjs): this file only shows it and asks for changes. The server
   checks the rights again, so hiding a button here is a convenience, never the protection.
   Uses: api() from db.js, showToast() from notify.js, can() from auth.js. */
(function () {
    // Tabs as the owner's example (2026-12-01): Dashboard, Receipt, Report (the receipts register), Student Fee (statement),
    // Structure (fee structure), Balances
    const TABS = [['dashboard', 'Dashboard'], ['receipt', 'Receipt'], ['allocate', 'Allocate'], ['payments', 'Report'], ['send', 'Send'],
        ['statement', 'Student Fee'], ['fees', 'Structure'], ['invoice', 'Invoice']];
    // Balances is a module of its own (owner, 2026-12-02): Manage Finance > Balances, no Payments tab row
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
    // the Payments tabs' own rights (auth.js ROLE_OPERATIONS; roles set up before have them through Edit Fees / Record Fee Payments)
    const mayAllocate = () => can('finance', 'allocate'), mayStructure = () => can('finance', 'structure'), mayBill = () => can('finance', 'bill'),
        mayWaiver = () => can('finance', 'waiver'), mayProspect = () => can('finance', 'prospect'),
        mayDebit = () => can('finance', 'debit'), mayCredit = () => can('finance', 'credit'), mayNotes = () => mayDebit() || mayCredit(),
        mayRemind = () => can('finance', 'remind');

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
        // how many years each course has (3 semesters a year), for Structure > Replicate for
        state.courseYears = new Map(courseItems.map(c => [c.labelSuffix ? `${c.name} (${c.labelSuffix})` : c.name, Math.max(1, Math.ceil(semestersOf(c) / 3))]));
        state.terms = Array.from({ length: most }, (_, i) => `SEMESTER ${i + 1}`);
        // Global Settings for Manage Finance (FINANCE_...): what is switched on, how far back a receipt may be dated
        state.controls = await api('GET', '/finance/controls').catch(() => ({})) || {};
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
        if (state.tab === 'balances') { app().innerHTML = '<div id="finBody"></div>'; return; }
        app().innerHTML = `<div class="fin-tabs" role="tablist">${TABS.map(([key, name]) =>
            `<button type="button" role="tab" class="fin-tab${key === state.tab ? ' active' : ''}" data-act="tab" data-tab="${key}">${name}</button>`).join('')}</div>
            <div id="finBody"></div>`;
    }

    async function show(tab) {
        // leaving the Balances module for a Payments screen (e.g. a Statement button): the side menu follows
        if (tab && tab !== 'balances' && state.tab === 'balances') {
            const payments = document.querySelector('#sidebar [data-open="finance"]');
            if (payments && typeof switchTab === 'function') switchTab('financeTab', payments);
        }
        if (tab && tab !== state.tab) state.gridSaved = '';   // the "Fee structure saved" box is for the save just made
        state.tab = tab || state.tab;
        const mine = ++state.token; // a slow answer for a tab already left is dropped
        frame();
        const body = document.getElementById('finBody');
        body.innerHTML = '<p class="fin-note">Loading...</p>';
        try {
            const html = await ({ dashboard, receipt, allocate, payments, send: sendTab, statement, fees, invoice: invoiceTab, balances }[state.tab] || dashboard)();
            if (mine !== state.token) return;
            body.innerHTML = html.html;
            if (html.after) html.after();
        } catch (err) {
            if (mine === state.token) body.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`;
        }
    }

    // tab: 'balances' from the Manage Finance > Balances link; the Payments link leaves Balances for the Dashboard
    window.financeOpen = async function (tab) {
        if (!app()) return;
        if (!app().dataset.ready) { app().dataset.ready = '1'; wire(); }
        try { await loadSettings(); } catch (err) { fail(err); }
        if (tab) state.tab = tab; else if (state.tab === 'balances') state.tab = 'dashboard';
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
        state.family = await call('GET', '/family/' + encodeURIComponent(id)).catch(() => null);        // brothers and sisters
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
        const [next, deposits, mine, feeTypes] = await Promise.all([call('GET', '/next-receipt').catch(() => ({ receiptNo: '' })),
            call('GET', '/deposit-accounts').catch(() => []), call('GET', '/payments?mine=1&limit=5&voided=yes').catch(() => []),
            call('GET', '/fee-types').catch(() => [])]);
        state.feeTypes = feeTypes;
        state.deposits = deposits;
        state.lastReceipts = mine;
        const row = (label, html, required, id) => `<div class="fin-rc-row"><label${id ? ` for="${id}"` : ''}>${label}${required ? ' <span class="req">*</span>' : ''}</label><div>${html}</div></div>`;
        // more than the cash office: Deposit to is required (unless Global Settings FINANCE_DEPOSIT_ACCOUNT_REQUIRED is NO)
        const banks = deposits.length > 1 && state.controls.depositRequired !== false;
        if (state.controls.prospectReceipting === false || !mayProspect()) state.payer = 'student';
        const oldest = state.controls.receiptBackdateDays ? (() => { const d = new Date(today() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - state.controls.receiptBackdateDays); return d.toISOString().slice(0, 10); })() : '';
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
                    ${state.controls.prospectReceipting === false || !mayProspect() ? '' : `<button type="button" data-act="payer" data-payer="prospect" class="${isProspect() ? 'on' : ''}">Prospect Receipting</button>`}</div>`)}
                ${row(isProspect() ? 'Prospect' : 'Student', `<div class="fin-find"><input id="finPayFind" type="search" autocomplete="off"
                        placeholder="${isProspect() ? 'Prospect no. (e.g. PRP-00012) or name' : 'AdmNo or name, e.g. HD01/001 or Amina'}">
                    <div id="finPayFindList" class="fin-found"></div></div><div id="finPicked">${payerChosen() ? pickedCard() : ''}</div>`, true, 'finPayFind')}
                <div class="fin-rc-section">PAYMENT</div>
                ${row('Amount Paid', `<div class="fin-money"><span>KES</span><input name="amount" type="number" min="1" step="0.01" required inputmode="decimal"></div>`, true)}
                ${row('Payment Date', `<input name="paidOn" type="date" value="${today()}" max="${today()}"${oldest ? ` min="${oldest}"` : ''} required>`, true)}
                ${row('Payment Method', `<div class="fin-with-btn"><select name="method" required><option value="">-- select one --</option>
                    ${METHODS.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')}</select>
                    ${can('finance', 'setup') ? '<button type="button" class="btn-secondary btn-small" data-act="add-method" title="Add a payment method (Fee Setup > Payment Methods)">+</button>' : ''}</div>`, true)}
                ${row('Transaction Code / Ref No.', `<input name="reference" maxlength="60" placeholder="e.g. QX7892KL (M-Pesa code, bank slip or cheque no.)">`, false)}
                ${row('Deposit to (bank account)', `<select name="depositTo"${banks ? ' required' : ''}><option value="">-- select one --</option>
                    ${deposits.map(d => `<option value="${esc(d.label)}">${esc(d.label)}</option>`).join('')}</select>
                    ${banks ? '' : '<small class="fin-note">No bank accounts yet: add them in Manage Finance &gt; Fee Setup &gt; Bank Accounts.</small>'}`, banks)}
                <div id="finTermRow">${row('Semester', termSelect())}</div>
                ${row('Narration', `<input name="note" maxlength="300" placeholder="Optional, e.g. Being payment of school fees for Semester 1">`)}
                ${row('', `<button type="button" class="fin-link fin-more-link" data-act="more-options">&#9776; <span id="finMoreText">More options</span></button>
                    <small class="fin-note fin-more-hint">Fee paid by, receipting model, bank charges</small>`)}
                <div id="finMore" hidden>
                    ${row('Fee Paid By', `<select name="paidByPick" id="finPaidBy">${paidByOptions()}</select>
                        <input name="paidByOther" id="finPaidByOther" maxlength="100" placeholder="Type the name of who paid" hidden>`)}
                    ${row('Receipting Model', `<select name="receiptingModel" id="finModel"><option value="ACCRUAL">Accrual Basis</option>${state.controls.cashBasis === false ? '' : '<option value="CASH">Cash Basis</option>'}</select>
                        <small class="fin-note fin-hint">Accrual: the payment clears the student's invoices. Cash: it is booked as income for the fee chosen below.</small>`)}
                    <div id="finIncomeRow" hidden>${row('Fee', `<select name="incomeFee" id="finIncomeFee"><option value="">-- select one --</option>${(state.feeTypes || []).map(f => `<option value="${esc(f.name)}">${esc(f.name)}</option>`).join('')}</select>
                        ${(state.feeTypes || []).length ? '' : '<small class="fin-note">No Fee Types yet: add them in Fee Setup &gt; Fee Types.</small>'}`, true)}</div>
                    ${row('Bank Charges', `<input name="bankCharges" type="number" min="0" step="0.01" value="0">`)}
                </div>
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
                        document.getElementById('finPaidBy').innerHTML = paidByOptions();
                        document.getElementById('finPaidByOther').hidden = true;
                    } catch (err) { fail(err); }
                }, () => isProspect() ? '/find-prospect' : '/find');
                earlierSearch();
                wireMoreOptions();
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

    // Fee Paid By: the student, the people on their record (father, mother, guardian, emergency contact), a sponsor, or another name
    function paidByOptions() {
        const who = isProspect() ? state.prospect : state.statement;
        const me = isProspect() ? (state.prospect && state.prospect.prospect.name) : (state.student && state.student.name);
        return `<option value="">-- select one --</option>` +
            (me ? `<option value="${esc(me)} (self)">${esc(me)} (${isProspect() ? 'the prospect' : 'the student'})</option>` : '') +
            ((who && who.payers) || []).map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('') +
            `<option value="Sponsor / bursary">Sponsor / bursary</option><option value="__other">Other (type the name)</option>`;
    }

    // The More options boxes: the other name box, and the Fee box for Cash Basis
    function wireMoreOptions() {
        const pick = document.getElementById('finPaidBy'), other = document.getElementById('finPaidByOther');
        const model = document.getElementById('finModel'), income = document.getElementById('finIncomeRow');
        pick.addEventListener('change', () => { other.hidden = pick.value !== '__other'; if (!other.hidden) other.focus(); });
        model.addEventListener('change', () => {
            income.hidden = model.value !== 'CASH';
            document.getElementById('finIncomeFee').required = model.value === 'CASH';
        });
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
        return studentCard();
    }
    // The chosen student's card (Receipt and Student Fee): charged, paid, balance
    function studentCard() {
        const st = state.statement;
        if (!st) return '';
        return `<div class="fin-card"><div><b>${esc(st.student.admNo)}</b> - ${esc(st.student.name)}<br><small>${esc(st.student.course || '')}</small></div>
            <div>Charged ${kes(st.charged)} &middot; Paid ${kes(st.paid)}<br>${balanceText(st.balance)}</div>
            <button type="button" class="btn-secondary btn-small" data-act="open-statement" data-id="${esc(st.student.id)}">Statement</button>
            ${state.family && state.family.members.some(m => m.id === st.student.id) ? `<div class="fin-family"><b>Family:</b> child ${state.family.childNo} of ${state.family.size}
                <small>(linked by a shared parent or guardian phone or email)</small> &middot; ${state.family.members.filter(m => m.id !== st.student.id)
                .map(m => `${esc(m.name)} (${esc(m.admNo)}, child ${m.childNo})`).join(', ')}</div>` : ''}</div>`;
    }

    async function submitPayment(form) {
        const who = payerChosen();
        if (!who) return showToast(isProspect() ? 'Choose the prospect first.' : 'Choose the student first.', 'warning');
        const button = document.getElementById('finPaySave');
        const { paidByPick, paidByOther, ...data } = Object.fromEntries(new FormData(form));
        data.paidBy = paidByPick === '__other' ? String(paidByOther || '').trim() : paidByPick || '';
        if (paidByPick === '__other' && !data.paidBy) return showToast('Fee Paid By: type the name of who paid.', 'warning');
        if (data.receiptingModel !== 'CASH') delete data.incomeFee;
        else if (!data.incomeFee) return showToast('Cash Basis: choose the fee the money is income for.', 'warning');
        if (!data.method) return showToast('Choose the payment method.', 'warning');
        if (NEEDS_REF[data.method] !== false && !String(data.reference).trim()) return showToast('Enter the transaction code / reference number.', 'warning');
        const person = isProspect() ? who.prospect : who;   // a prospect's details, or state.student
        const sure = `Save receipt: ${kes(data.amount)} ${METHOD_NAME[data.method] || data.method} from ${person.name} (${person.admNo})${data.paidBy ? ', paid by ' + data.paidBy : ''}?\n\n` +
            (data.receiptingModel === 'CASH' ? `Cash Basis: booked as income for ${data.incomeFee}; it does not reduce the student's fee balance.\n` : '') +
            `${data.depositTo ? 'Deposited to ' + data.depositTo + '. ' : ''}A receipt number is given and the payment cannot be deleted, only reversed.`;
        if (!await fewaConfirm(sure)) return;
        button.disabled = true;
        try {
            const payment = await call('POST', '/payment', isProspect() ? { ...data, payerType: 'prospect', applicationId: person.id }
                : { ...data, payerType: 'student', studentId: person.id });
            showToast(`Receipt ${payment.receiptNo} saved.`);
            showReceipt(payment);   // the receipt pops up at once (print or download it); the form reloads behind it
            if (isProspect()) state.prospect = await call('GET', '/prospect/' + encodeURIComponent(person.id));
            else await loadStudent(person.id);
            await show('receipt');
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

    /* ---------- Allocate (owner's example, 2026-12-01): share a receipt between the student's fees ----------
       Overrides the automatic allocation (oldest fees first) for that receipt; "Back to automatic" undoes it. */
    const frow = (label, html, hint, id) => `<div class="fin-rc-row"><label${id ? ` for="${id}"` : ''}>${label}</label><div>${html}${hint ? `<small class="fin-note fin-hint">${hint}</small>` : ''}</div></div>`;

    async function allocate() {
        const a = state.alloc;
        return {
            html: `<div class="fin-rc-title">Allocate a receipt</div>
            <p class="fin-info">Type a receipt number and press List fees, then share the receipt amount between the student's fees. This overrides the automatic allocation (oldest fees first).</p>
            <form data-form="alloc-find" data-no-save-question class="fin-rc-form fin-narrow" autocomplete="off">
                ${frow('Receipt no.', `<div class="fin-with-btn"><input name="receipt" id="finAllocNo" placeholder="e.g. REC-00012" value="${esc(a ? a.receipt.receiptNo : '')}">
                    <button type="submit" class="btn-secondary">List fees</button></div>`, 'For another student, use their own receipt number.', 'finAllocNo')}
                ${frow('Student', `<input readonly value="${esc(a ? `${a.student.name} (${a.student.admNo})` : '')}">`)}
                ${frow('Receipt amount', `<input readonly value="${esc(a ? kes(a.receipt.amount) + ' · ' + date(a.receipt.paidOn) : '')}">`)}
                ${frow(a ? batchLabel(a.student.course) : 'Batch', `<select id="finAllocBatch" ${a ? '' : 'disabled'}>${a ? (a.batches.length ? a.batches : ['']).map(b => `<option>${esc(b || '- none -')}</option>`).join('') : ''}</select>`, a && isShort(a.student.course) ? 'A short course has no batch: this is the academic year of the student.' : 'The batches the student has fees in.')}
                ${frow('Period', `<select id="finAllocPeriod" data-act="alloc-period" ${a ? '' : 'disabled'}>${a ? `<option value="">All periods</option>` + a.periods.map(p => `<option value="${esc(p)}"${p === state.allocPeriod ? ' selected' : ''}>${esc(isShort(a.student.course) && p === 'SEMESTER 1' ? state.shortCourses.get(a.student.course) + ' - whole course' : p)}</option>`).join('') : ''}</select>`)}
            </form>
            <div id="finAllocBody">${a ? allocTable() : '<p class="fin-note"><i>Type a receipt number and press List fees.</i></p>'}</div>`
        };
    }

    function allocTable() {
        const a = state.alloc;
        const fees = a.fees.filter(f => !state.allocPeriod || f.term === state.allocPeriod);
        if (!a.fees.length) return '<p class="fin-note">The student has no fees (charges) yet: post the fees first (Structure tab).</p>';
        return `<p class="fin-note">${a.receipt.manual ? `<b>Shared by hand</b>${a.receipt.allocatedBy ? ' by ' + esc(a.receipt.allocatedBy) : ''}.` : '<b>Automatic</b> (oldest fees first) at the moment.'}</p>
            <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Fee</th><th>Period</th><th class="fin-num">Amount</th><th class="fin-num">Paid by other receipts</th><th class="fin-num">This receipt</th></tr></thead><tbody>
            ${fees.map(f => `<tr><td>${esc(f.description)}</td><td>${esc(f.term)}</td><td class="fin-num">${kes(f.amount)}</td><td class="fin-num">${kes(f.byOthers)}</td>
                <td class="fin-num"><input type="number" class="fin-alloc-in" data-charge="${esc(f.id)}" min="0" max="${f.most}" step="0.01" value="${f.here || ''}" placeholder="0"${mayAllocate() ? '' : ' disabled'}></td></tr>`).join('')}
            </tbody></table></div>
            <div class="fin-totals" id="finAllocTotal"></div>
            ${state.controls.manualAllocation === false ? '<p class="fin-note">Allocating receipts by hand is switched off (Global Settings FINANCE_MANUAL_ALLOCATION_ENABLED): every receipt pays the oldest fees first.</p>' : ''}
            ${mayAllocate() && state.controls.manualAllocation !== false ? `<div class="fin-actions"><button type="button" class="btn-secondary" data-act="alloc-fill">Fill oldest first</button>
                <button type="button" class="btn-submit fin-save" data-act="alloc-save">Save allocation</button>
                ${a.receipt.manual ? '<button type="button" class="btn-secondary" data-act="alloc-auto">Back to automatic</button>' : ''}</div>`
                : '<p class="fin-note">You can look but not change it (your role needs Edit Fee Payments).</p>'}`;
    }

    // Keeps the typed shares (also of fees hidden by the Period box) and shows the total
    function allocShares() {
        const shares = state.allocShares || new Map(state.alloc.fees.map(f => [f.id, f.here || 0]));
        document.querySelectorAll('.fin-alloc-in').forEach(i => shares.set(i.dataset.charge, Number(i.value) || 0));
        state.allocShares = shares;
        return shares;
    }
    function allocTotals() {
        const box = document.getElementById('finAllocTotal');
        if (!box || !state.alloc) return;
        const total = [...allocShares().values()].reduce((s, v) => s + v, 0), amount = state.alloc.receipt.amount;
        box.innerHTML = `<b>Shared ${kes(total)} of ${kes(amount)}</b><span class="${total > amount ? 'fin-bad' : ''}">${total > amount ? 'More than the receipt!' : 'Left (goes to the oldest unpaid fees automatically): ' + kes(amount - total)}</span>`;
    }
    async function allocList(receiptNo) {
        try {
            state.alloc = await call('GET', '/allocation?receipt=' + encodeURIComponent(receiptNo));
            state.allocShares = null; state.allocPeriod = '';
            await show('allocate');
            allocTotals();
        } catch (err) { fail(err); }
    }

    /* ---------- Report (owner's example): one student, find a document, year and course reports, periodic balances ----------
       Each report shows on the page and opens as a PDF, or downloads as Excel (Format box). */
    async function reportForm() {
        await loadScopeLists();
        if (!state.choices) state.choices = await call('GET', '/report-choices').catch(() => ({ intakes: [], batches: [], lists: [], years: [1, 2, 3] }));
        if (!state.feeTypes) state.feeTypes = await call('GET', '/fee-types').catch(() => []);
        const c = state.choices;
        const opt = (list, blank = '-- select one --') => `<option value="">${blank}</option>` + list.map(v => Array.isArray(v) ? `<option value="${esc(v[0])}">${esc(v[1])}</option>` : `<option value="${esc(v)}">${esc(v)}</option>`).join('');
        const tickRow = (key, label, html, locked) => `<div class="fin-rc-row"><label class="fin-tick"><input type="checkbox" name="use_${key}"${locked === true ? ' checked disabled' : locked ? ' checked' : ''}> ${label}</label><div>${html}</div></div>`;
        return `<p class="fin-info">Pick a student for their statement, find a receipt or invoice by number, or choose the filters for a year or course report.</p>
            <div class="fin-rep-grid">
              <div>
                <form data-form="rep-student" data-no-save-question class="fin-rc-form" autocomplete="off">
                  <div class="fin-rep-head">One student</div>
                  ${frow('Student', `<div class="fin-find"><input id="finRepFind" type="search" placeholder="name or registration number"><div id="finRepFindList" class="fin-found"></div></div>`, state.repStudent ? `Chosen: <b>${esc(state.repStudent.name)} (${esc(state.repStudent.admNo)})</b>` : 'Choose the student from the list.', 'finRepFind')}
                  ${frow('Date from', '<input type="date" name="from">')}
                  ${frow('Date to', '<input type="date" name="to">', 'Optional: the statement covers only these dates.')}
                  ${frow('', `<div class="fin-actions"><button type="button" class="btn-submit fin-save" data-act="rep-statement">Fee Statement</button>
                      <button type="button" class="btn-secondary" data-act="rep-explain">Explain this balance</button>
                      ${mayAllocate() ? '<button type="button" class="btn-secondary" data-act="rep-reprocess">Reprocess Receipts</button>' : ''}</div>`)}
                </form>
                <form data-form="rep-doc" data-no-save-question class="fin-rc-form" autocomplete="off">
                  <div class="fin-rep-head">Find a document</div>
                  ${frow('Receipt no.', `<div class="fin-with-btn"><input name="receipt" placeholder="receipt number, e.g. REC-00012"><button type="button" class="btn-secondary" data-act="rep-receipt">View Receipt</button></div>`)}
                  ${frow('Invoice no.', `<div class="fin-with-btn"><input name="invoice" placeholder="e.g. INV-HD01/001/2026-S1"><button type="button" class="btn-secondary" data-act="rep-invoice">View Invoice</button></div>`, 'An invoice is a student\'s fees for one semester: INV-AdmNo-S(semester).')}
                </form>
              </div>
              <div>
                <form id="finRepFilters" data-form="rep-year" data-no-save-question class="fin-rc-form" autocomplete="off">
                  <div class="fin-rep-head">Year and course reports</div>
                  <small class="fin-note">Tick a filter to use it. Batch and period always apply (empty = all); the line under the buttons says which filters each report uses.</small>
                  ${tickRow('course', 'Course', `<select name="course" data-act="rep-course">${opt(state.courses)}</select>`)}
                  ${tickRow('year', 'Year', `<select name="year">${opt(c.years.map(y => [y, 'YEAR ' + y]))}</select>`)}
                  ${tickRow('intake', 'Intake', `<select name="intake">${opt(state.scopeLists.intakes)}</select>`)}
                  ${tickRow('batch', 'Batch', `<select name="batch">${batchChoices('', '')}</select>`, true)}
                  ${tickRow('period', 'Period', `<select name="period">${state.terms.map(t => `<option${t === state.term ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`, 'ticked')}
                  ${tickRow('feeType', 'Fee type', `<select name="feeType">${opt((state.feeTypes || []).map(f => f.name))}</select>`)}
                  ${frow('Students', `<select name="students"><option value="active">Active students</option><option value="all">-- all students --</option><option value="inactive">Inactive students</option></select>`)}
                  ${frow('Format', `<select name="format"><option value="pdf">PDF</option><option value="excel">Excel</option><option value="screen">On the page only</option></select>`)}
                  ${frow('', `<div class="fin-actions"><button type="button" class="btn-submit fin-save" data-act="rep-run" data-kind="year-balances">Year Balances</button>
                      <button type="button" class="btn-secondary" data-act="rep-run" data-kind="student-invoices">Student Invoices</button>
                      <button type="button" class="btn-secondary" data-act="rep-run" data-kind="year-invoices">Year Invoices</button>
                      <button type="button" class="btn-secondary" data-act="rep-run" data-kind="vote-summary">Vote Summary</button></div>
                      <ul class="fin-help"><li><b>Year Balances</b>: course, year, intake, batch, period, fee type, students; the One student box.</li>
                      <li><b>Student Invoices</b>: one invoice per student and semester (course or year, intake, the One student box).</li>
                      <li><b>Year Invoices</b>: the list of invoices (course, year, intake, students, the One student box).</li>
                      <li><b>Vote Summary</b>: each fee charged, paid and owing (course, year, fee type, students).</li></ul>`)}
                  <div class="fin-rep-head">Periodic balances</div>
                  ${frow('% balance', '<input type="number" name="percent" min="0" max="100" placeholder="0 = all students">', 'Lists students owing at least this share of their fees. Uses the filters above and the One student box too.')}
                  ${frow('', '<label class="fin-tick"><input type="checkbox" name="balanceOnly"> Students with a balance only</label>')}
                  ${frow('', '<button type="button" class="btn-submit fin-save" data-act="rep-run" data-kind="periodic-balances">Periodic Balances</button>')}
                  <p class="fin-links"><button type="button" class="fin-link" data-act="more-reports"><b>More finance reports</b></button></p>
                </form>
              </div>
            </div>
            <div id="finRepOut"></div>`;
    }

    // The ticked filters (batch and period always) as a query string
    function reportQuery() {
        const form = document.getElementById('finRepFilters');
        const q = new URLSearchParams();
        for (const k of ['course', 'year', 'intake', 'feeType']) if (form.elements['use_' + k].checked && form.elements[k].value) q.set(k, form.elements[k].value);
        for (const k of ['batch', 'students', 'percent']) if (form.elements[k].value) q.set(k, form.elements[k].value);
        if (form.elements.use_period.checked && form.elements.period.value) q.set('period', form.elements.period.value);
        if (form.elements.balanceOnly.checked) q.set('balanceOnly', '1');
        if (state.repStudent) q.set('studentId', state.repStudent.id);
        return q;
    }
    function filterText() {
        const form = document.getElementById('finRepFilters'), parts = [];
        if (state.repStudent) parts.push(`Student: ${state.repStudent.name} (${state.repStudent.admNo})`);
        for (const [k, n] of [['course', 'Course'], ['year', 'Year'], ['intake', 'Intake'], ['feeType', 'Fee type']]) {
            if (form.elements['use_' + k].checked && form.elements[k].value) parts.push(`${n}: ${k === 'year' ? 'YEAR ' : ''}${form.elements[k].value}`);
        }
        parts.push('Batch: ' + (form.elements.batch.value || 'all'), 'Period: ' + (form.elements.use_period.checked && form.elements.period.value || 'all'),
            'Students: ' + form.elements.students.selectedOptions[0].text.replace(/-/g, '').trim());
        return parts.join(' · ');
    }

    const REPORTS = {
        'year-balances': { title: 'Year Balances', head: ['AdmNo', 'Student', 'Course', 'Batch / Academic Year', 'Charged', 'Paid', 'Balance', '% paid'],
            row: r => [r.admNo, r.name, r.course, r.batch, r.charged, r.paid, r.balance, r.percentPaid + '%'], money: [4, 5, 6], total: [4, 5, 6] },
        'year-invoices': { title: 'Year Invoices', head: ['Invoice no.', 'Date', 'AdmNo', 'Student', 'Period', 'Total', 'Paid', 'Balance'],
            row: r => [r.invoiceNo, date(r.date), r.admNo, r.name, r.term, r.total, r.paid, r.balance], money: [5, 6, 7], total: [5, 6, 7] },
        'vote-summary': { title: 'Vote Summary', head: ['Fee (vote)', 'Students', 'Charged', 'Paid', 'Balance', '% paid', 'Cash basis income'],
            row: r => [r.fee, r.students, r.charged, r.paid, r.balance, r.percentPaid + '%', r.cashIncome], money: [2, 3, 4, 6], total: [2, 3, 4, 6] },
        'periodic-balances': { title: 'Periodic Balances', head: ['AdmNo', 'Student', 'Course', 'Charged', 'Paid', 'Balance', '% owing'],
            row: r => [r.admNo, r.name, r.course, r.charged, r.paid, r.balance, r.percentOwing + '%'], money: [3, 4, 5], total: [3, 4, 5] }
    };

    async function runReport(kind) {
        const out = document.getElementById('finRepOut');
        const format = document.getElementById('finRepFilters').elements.format.value;
        out.innerHTML = '<p class="fin-note">Working...</p>';
        try {
            const rows = await call('GET', `/fee-report/${kind}?${reportQuery()}`);
            const sub = filterText();
            if (kind === 'student-invoices') {
                out.innerHTML = rows.length ? `<p class="fin-note"><b>${rows.length} invoice${rows.length === 1 ? '' : 's'}</b> (${esc(sub)})</p>` + rows.slice(0, 30).map(invoiceHtml).join('')
                    + (rows.length > 30 ? '<p class="fin-note">The first 30 are shown here; the PDF / Excel has all of them.</p>' : '') : '<p class="fin-note">No invoices for these filters.</p>';
                if (!rows.length || format === 'screen') return;
                if (format === 'excel') return excelOut('Student Invoices', [['Invoice no.', 'Date', 'AdmNo', 'Student', 'Course', 'Period', 'Fee', 'Amount', 'Paid', 'Balance'],
                    ...rows.flatMap(r => r.lines.map(l => [r.invoiceNo, date(r.date), r.admNo, r.name, r.course, r.term, l.description, l.amount, l.paid, l.balance]))]);
                return pdfOut('Student Invoices', rows.map(r => ({ heading: `INVOICE ${r.invoiceNo}`, text: [`${r.name} (${r.admNo}) · ${r.course}`, `Period: ${r.term} · Date: ${date(r.date)}`],
                    head: ['Fee', 'Amount', 'Paid', 'Balance'], body: r.lines.map(l => [l.description, kes(l.amount), kes(l.paid), kes(l.balance)]),
                    foot: ['Total', kes(r.total), kes(r.paid), kes(r.balance)], newPage: true })), sub);
            }
            const def = REPORTS[kind];
            const totals = def.head.map((_, i) => def.total.includes(i) ? rows.reduce((s, r) => s + (Number(def.row(r)[i]) || 0), 0) : null);
            const cell = (v, i) => def.money.includes(i) ? kes(v) : v;
            out.innerHTML = `<div class="fin-rep-head">${esc(def.title)}</div><p class="fin-note">${esc(sub)}</p>` + (rows.length ? `<div class="table-wrap"><table class="data-table fin-table">
                <thead><tr>${def.head.map((h, i) => `<th${def.money.includes(i) ? ' class="fin-num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead>
                <tbody>${rows.map(r => `<tr>${def.row(r).map((v, i) => `<td${def.money.includes(i) ? ' class="fin-num"' : ''}>${esc(cell(v, i))}</td>`).join('')}</tr>`).join('')}</tbody>
                <tfoot><tr>${totals.map((t, i) => `<th${def.money.includes(i) ? ' class="fin-num"' : ''}>${i === 0 ? 'Total (' + rows.length + ')' : t === null ? '' : esc(cell(t, i))}</th>`).join('')}</tr></tfoot></table></div>`
                : '<p class="fin-note">Nothing for these filters.</p>');
            if (!rows.length || format === 'screen') return;
            if (format === 'excel') return excelOut(def.title, [def.head, ...rows.map(def.row), totals.map((t, i) => i === 0 ? 'Total' : t ?? '')]);
            pdfOut(def.title, [{ head: def.head, body: rows.map(r => def.row(r).map(cell)), foot: totals.map((t, i) => i === 0 ? `Total (${rows.length})` : t === null ? '' : cell(t, i)) }], sub);
        } catch (err) { out.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`; }
    }

    const invoiceHtml = r => `<div class="fin-dash-card"><div class="fin-dash-head">Invoice ${esc(r.invoiceNo)} &middot; ${esc(r.name)} (${esc(r.admNo)}) &middot; ${esc(r.term)}</div>
        <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Fee</th><th class="fin-num">Amount</th><th class="fin-num">Paid</th><th class="fin-num">Balance</th></tr></thead><tbody>
        ${(r.lines || r.fees || []).map(l => `<tr><td>${esc(l.description)}</td><td class="fin-num">${kes(l.amount)}</td><td class="fin-num">${kes(l.paid)}</td><td class="fin-num">${kes(l.balance)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><th>Total</th><th class="fin-num">${kes(r.total ?? r.charged)}</th><th class="fin-num">${kes(r.paid)}</th><th class="fin-num">${kes(r.balance)}</th></tr></tfoot></table></div></div>`;

    /* PDF: the college letterhead, the title and filters, then each section (optional heading / lines of text, a table) */
    function pdfOut(title, sections, subtitle) {
        if (!window.jspdf || !window.jspdf.jsPDF) return showToast('The PDF maker is still loading. Try again in a moment.', 'warning');
        const { jsPDF } = window.jspdf;
        const wide = sections.some(s => (s.head || []).length > 7);
        const doc = new jsPDF({ orientation: wide ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
        const o = state.org || {}, W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 14;
        const top = () => {
            doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(49, 24, 77);
            doc.text(o.collegeName || 'FEWA Beauty & Fashion College', M, 16);
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(90, 90, 90);
            doc.text([o.postalAddress, o.phone, o.email].filter(Boolean).join('  ·  ').slice(0, 140), M, 21);
            doc.setDrawColor(223, 177, 91); doc.setLineWidth(0.8); doc.line(M, 24, W - M, 24);
            doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.setTextColor(128, 0, 32); doc.text(title.toUpperCase(), M, 32);
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 60, 60);
            if (subtitle) doc.text(doc.splitTextToSize(subtitle, W - 2 * M), M, 37);
            return subtitle ? 43 : 38;
        };
        let y = top();
        sections.forEach((s, i) => {
            if (s.newPage && i > 0) { doc.addPage(); y = top(); }
            doc.setTextColor(36, 16, 58);
            if (s.heading) { doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text(s.heading, M, y); y += 5; }
            if (s.text) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); s.text.forEach(t => { doc.text(String(t), M, y); y += 4.6; }); y += 1; }
            if (s.head) {
                doc.autoTable({ startY: y, head: [s.head], body: s.body, foot: s.foot ? [s.foot] : undefined, margin: { left: M, right: M },
                    styles: { fontSize: 8.5, cellPadding: 1.8 }, headStyles: { fillColor: [49, 24, 77] }, footStyles: { fillColor: [244, 240, 248], textColor: [36, 16, 58] },
                    columnStyles: Object.fromEntries(s.head.map((h, c) => [c, /amount|charged|paid|balance|total|debit|credit|students/i.test(h) ? { halign: 'right' } : {}])) });
                y = doc.lastAutoTable.finalY + 8;
            }
        });
        const pages = doc.getNumberOfPages();
        for (let p = 1; p <= pages; p++) {
            doc.setPage(p); doc.setFontSize(8); doc.setTextColor(120, 120, 120);
            doc.text(`Page ${p} of ${pages}`, M, H - 8);
            doc.text(`Printed ${new Date().toLocaleString('en-GB')}`, W - M, H - 8, { align: 'right' });
        }
        showReportPdf(title, doc);
    }
    function excelOut(title, rows) {
        FewaExcel.writeWorkbook(`FEWA ${title} ${today()}.xlsx`, [{ name: title.slice(0, 30), freeze: true, rows }]).catch(fail);
    }

    // One student: the fee statement (optionally between two dates) as PDF
    async function studentStatementPdf() {
        if (!state.repStudent) return showToast('Choose the student first.', 'warning');
        const form = document.querySelector('[data-form="rep-student"]');
        const from = form.elements.from.value, to = form.elements.to.value;
        if (from && to && from > to) return showToast('Date from is after Date to.', 'warning');
        try {
            const st = await call('GET', '/student/' + encodeURIComponent(state.repStudent.id));
            const lines = [...st.charges.filter(c => !c.voided).map(c => ({ at: String(c.createdAt).slice(0, 10), text: `${c.description}${c.term ? ' (' + c.term + ')' : ''}`, debit: c.amount > 0 ? c.amount : 0, credit: c.amount < 0 ? -c.amount : 0 })),
                ...st.payments.filter(p => !p.voided && p.receiptingModel !== 'CASH').map(p => ({ at: String(p.paidOn).slice(0, 10), text: `Payment ${p.receiptNo} - ${METHOD_NAME[p.method] || p.method}${p.reference ? ' ' + p.reference : ''}`, debit: 0, credit: p.amount }))]
                .sort((a, b) => a.at.localeCompare(b.at));
            let running = 0, opening = 0;
            lines.filter(l => from && l.at < from).forEach(l => { opening += l.debit - l.credit; });
            running = opening;
            const shown = lines.filter(l => (!from || l.at >= from) && (!to || l.at <= to));
            const body = [...(from ? [['', 'Balance brought forward', '', '', kes(opening)]] : []),
                ...shown.map(l => { running = Math.round((running + l.debit - l.credit) * 100) / 100; return [date(l.at), l.text, l.debit ? kes(l.debit) : '', l.credit ? kes(l.credit) : '', kes(running)]; })];
            pdfOut('Fee Statement', [{ text: [`${st.student.name} (${st.student.admNo})`, st.student.course || ''], head: ['Date', 'Details', 'Charged', 'Paid', 'Balance'], body,
                foot: ['', from || to ? 'Balance at the end of these dates' : 'Balance', '', '', kes(running)] }],
                from || to ? `From ${from ? date(from) : 'the start'} to ${to ? date(to) : 'today'}` : 'All dates');
        } catch (err) { fail(err); }
    }

    function explainHtml(e, fixed) {
        return `<div class="fin-rep-head">Why ${esc(e.student.name)} (${esc(e.student.admNo)}) ${e.owing > 0 ? 'owes ' + kes(e.owing) : 'owes nothing'}</div>
            ${fixed !== undefined ? `<p class="fin-note"><b>Receipts reprocessed.</b> ${fixed ? fixed + ' receipt(s) had a share on a fee that was reversed; that share went back to automatic.' : 'Nothing needed fixing: every receipt is allocated correctly.'}</p>` : ''}
            <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Period</th><th>Invoice</th><th class="fin-num">Fees</th><th class="fin-num">Waivers</th><th class="fin-num">Paid</th><th class="fin-num">Owing</th></tr></thead><tbody>
            ${e.terms.map(t => `<tr><td>${esc(t.term)}</td><td>${esc(t.invoiceNo)}</td><td class="fin-num">${kes(t.charged)}</td><td class="fin-num">${kes(t.waivers)}</td><td class="fin-num">${kes(t.paid)}</td><td class="fin-num ${t.balance > 0 ? 'fin-bad' : 'fin-good'}">${kes(t.balance)}</td></tr>`).join('')}
            </tbody></table></div>
            <p class="fin-note">Waivers and receipts pay the oldest fees first; a receipt shared by hand (Allocate tab) keeps its shares and the rest of it pays the oldest fees.</p>
            ${e.receipts.length ? `<div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Receipt</th><th>Date</th><th class="fin-num">Amount</th><th>Went to</th></tr></thead><tbody>
                ${e.receipts.map(r => `<tr><td>${esc(r.receiptNo)}${r.manual ? ' <small>(by hand)</small>' : ''}</td><td>${esc(date(r.paidOn))}</td><td class="fin-num">${kes(r.amount)}</td>
                    <td>${r.lines.map(l => `${esc(l.fee)}: ${kes(l.amount)}`).join('<br>') || '-'}${r.unallocated ? `<br><small>${kes(r.unallocated)} not needed yet (credit)</small>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="fin-note">No receipts yet.</p>'}
            ${e.credit ? `<p class="fin-note fin-good">Paid in advance (credit): <b>${kes(e.credit)}</b>.</p>` : ''}
            ${e.cashBasis.length ? `<p class="fin-note">Cash Basis receipts (income for one fee, not counted against the fees): ${e.cashBasis.map(c => `${esc(c.receiptNo)} ${kes(c.amount)} for ${esc(c.incomeFee)}`).join('; ')}.</p>` : ''}`;
    }

    /* ---------- Send (owner's example): fee reminders by email; SMS prepared only ---------- */
    const TEMPLATES = [
        ['balance', 'Fee balance reminder', 'Fee balance reminder', 'Dear {name} ({admno}), your fee balance at {college} is {balance} (charged {charged}, paid {paid}). Please pay {pay_by}. Quote your AdmNo {admno} when paying. Thank you.'],
        ['statement', 'Fee statement', 'Your fee statement', 'Dear {name}, your fees at {college}: charged {charged}, paid {paid}, balance {balance}. For details log in to the Student Portal. Thank you.'],
        ['fee', 'Reminder for one fee', 'Reminder: {fee}', 'Dear {name} ({admno}), please pay your {fee} balance of {balance} {pay_by}. Thank you, {college}.']];

    async function sendTab() {
        await loadScopeLists();
        if (!state.choices) state.choices = await call('GET', '/report-choices').catch(() => ({ intakes: [], batches: [], lists: [], years: [1, 2, 3] }));
        if (!state.feeTypes) state.feeTypes = await call('GET', '/fee-types').catch(() => []);
        const c = state.choices;
        const opt = (list, blank = '-- select one --') => `<option value="">${blank}</option>` + list.map(v => Array.isArray(v) ? `<option value="${esc(v[0])}">${esc(v[1])}</option>` : `<option value="${esc(v)}">${esc(v)}</option>`).join('');
        return {
            html: `<div class="fin-rc-title">Fee reminders and statements</div>
            <form id="finSendForm" data-form="send-prepare" data-no-save-question class="fin-rc-form" autocomplete="off">
              <div class="fin-rep-grid">
                <div>
                  ${frow('Send', '<select name="channel" id="finSendChannel"><option value="email">Send Email</option><option value="sms">Send SMS</option></select>')}
                  ${frow('Course', `<select name="course">${opt(state.courses)}</select>`)}
                  ${frow('Year', `<select name="year">${opt(c.years.map(y => [y, 'YEAR ' + y]))}</select>`)}
                  ${frow('Intake', `<select name="intake">${opt(state.scopeLists.intakes)}</select>`)}
                  ${frow('Group', `<select name="studentType">${opt(state.scopeLists.groups)}</select>`)}
                  ${frow('List Name', `<select name="list">${opt(c.lists, '')}</select>`)}
                  ${frow('Student', `<div class="fin-find"><input id="finSendFind" type="search" placeholder="name or registration number"><div id="finSendFindList" class="fin-found"></div></div>`, state.sendStudent ? `Only <b>${esc(state.sendStudent.name)}</b> <button type="button" class="fin-link" data-act="send-clear-student">(clear)</button>` : '', 'finSendFind')}
                  ${frow('Status', '<select name="students"><option value="active">Active Students</option><option value="inactive">Inactive Students</option><option value="all">All Students</option></select>')}
                </div>
                <div>
                  ${frow('Min Balance', '<input type="number" name="minBalance" value="0" min="0">')}
                  ${frow('Max Balance', '<input type="number" name="maxBalance" min="0" placeholder="No limit">')}
                  ${frow('Min Percent Paid', '<input type="number" name="minPercent" value="0" min="0" max="100">')}
                  ${frow('Max Percent Paid', '<input type="number" name="maxPercent" value="100" min="0" max="100">')}
                  ${frow('Due Date', '<input type="date" name="dueDate">')}
                  ${frow('SMS Template', `<select id="finSendTemplate" data-act="send-template"><option value="">-- select SMS template, optional --</option>${TEMPLATES.map(t => `<option value="${t[0]}">${esc(t[1])}</option>`).join('')}</select>`)}
                  ${frow('Fee Name', `<select name="feeType">${opt((state.feeTypes || []).map(f => f.name))}</select>`)}
                </div>
              </div>
              <div class="fin-send-msg">
                <label for="finSendSubject"><b>Subject</b></label><input name="subject" id="finSendSubject" maxlength="150">
                <label for="finSendMessage"><b>Message</b></label><textarea name="message" id="finSendMessage" rows="4" maxlength="1000"></textarea>
                <small class="fin-note">Fee Name: only that fee's balance (empty = all fees). In the message you can use {name}, {first_name}, {admno}, {course}, {charged}, {paid}, {balance}, {fee}, {due_date}, {pay_by} (by the due date, or as soon as possible), {college}: each student gets their own figures.</small>
              </div>
              <div class="fin-actions"><button type="submit" class="btn-submit fin-save">Prepare Reminders</button></div>
            </form>
            <div id="finSendOut"></div>`,
            after() {
                finder('finSendFind', async id => { try { const st = await call('GET', '/student/' + encodeURIComponent(id)); state.sendStudent = st.student; keepSendForm(() => show('send')); } catch (err) { fail(err); } });
                const ch = document.getElementById('finSendChannel'), subj = document.getElementById('finSendSubject');
                const sms = () => { subj.disabled = ch.value === 'sms'; };
                ch.addEventListener('change', sms); sms();
                if (state.sendForm) { const f = document.getElementById('finSendForm'); for (const [k, v] of Object.entries(state.sendForm)) if (f.elements[k]) f.elements[k].value = v; sms(); }
            }
        };
    }
    // Keeps what was typed in the Send form when the tab is drawn again
    async function keepSendForm(redraw) {
        const f = document.getElementById('finSendForm');
        if (f) state.sendForm = Object.fromEntries(new FormData(f));
        await redraw();
    }

    async function prepareReminders(form) {
        const data = Object.fromEntries(new FormData(form));
        const out = document.getElementById('finSendOut');
        const filters = { course: data.course, year: data.year, intake: data.intake, studentType: data.studentType, list: data.list, students: data.students,
            feeType: data.feeType, studentId: state.sendStudent ? state.sendStudent.id : '' };
        out.innerHTML = '<p class="fin-note">Preparing...</p>';
        try {
            const list = await call('POST', '/reminders/prepare', { filters, minBalance: data.minBalance, maxBalance: data.maxBalance, minPercent: data.minPercent,
                maxPercent: data.maxPercent, dueDate: data.dueDate, subject: data.channel === 'sms' ? '' : data.subject, message: data.message, feeType: data.feeType });
            state.reminders = { list, channel: data.channel };
            const reach = r => data.channel === 'sms' ? r.phone : r.email;
            out.innerHTML = list.length ? `<div class="fin-totals"><b>${list.length} reminder${list.length === 1 ? '' : 's'} prepared</b>
                    <span>${list.filter(reach).length} with ${data.channel === 'sms' ? 'a phone number' : 'an email address'}</span></div>
                ${data.channel === 'sms' ? '<p class="fin-note fin-bad">No SMS provider is connected yet, so SMS cannot be sent from the system. The messages below are ready; an SMS account (e.g. Africa\'s Talking) can be connected later.</p>' : ''}
                <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th><input type="checkbox" id="finSendAll" checked title="Tick all"></th><th>Student</th><th>${data.channel === 'sms' ? 'Phone' : 'Email'}</th><th class="fin-num">Balance</th><th class="fin-num">% paid</th><th>Message</th></tr></thead><tbody>
                ${list.map((r, i) => `<tr><td><input type="checkbox" class="fin-send-tick" data-i="${i}"${reach(r) ? ' checked' : ' disabled'}></td><td>${esc(r.name)}<br><small>${esc(r.admNo)}</small></td>
                    <td>${esc(reach(r) || 'none on the record')}</td><td class="fin-num">${kes(r.balance)}</td><td class="fin-num">${r.percentPaid}%</td><td><small>${r.subject ? '<b>' + esc(r.subject) + '</b><br>' : ''}${esc(r.text)}</small></td></tr>`).join('')}
                </tbody></table></div>
                ${data.channel === 'email' && state.controls.feeReminders === false ? '<p class="fin-note fin-bad">Sending fee reminders is switched off (Global Settings FINANCE_FEE_REMINDERS_ENABLED).</p>' : ''}
                ${data.channel === 'email' && mayRemind() && state.controls.feeReminders !== false ? '<div class="fin-actions"><button type="button" class="btn-submit fin-save" data-act="send-now">Send the ticked emails</button></div><div id="finSendResult"></div>' : ''}`
                : '<p class="fin-note">No student matches these filters (with a balance in the range).</p>';
            const all = document.getElementById('finSendAll');
            if (all) all.addEventListener('change', () => document.querySelectorAll('.fin-send-tick:not(:disabled)').forEach(t => { t.checked = all.checked; }));
        } catch (err) { out.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`; }
    }

    async function sendNow() {
        const picked = [...document.querySelectorAll('.fin-send-tick:checked')].map(t => state.reminders.list[Number(t.dataset.i)]);
        if (!picked.length) return showToast('Tick the reminders to send.', 'warning');
        if (picked.length > 100) return showToast('Send at most 100 at a time: untick some.', 'warning');
        if (!await fewaConfirm(`Send ${picked.length} fee reminder email${picked.length === 1 ? '' : 's'} now?`)) return;
        const box = document.getElementById('finSendResult');
        box.innerHTML = '<p class="fin-note">Sending...</p>';
        try {
            const r = await call('POST', '/reminders/send', { items: picked.map(p => ({ studentId: p.studentId, subject: p.subject, text: p.text })) });
            const byId = new Map(picked.map(p => [p.studentId, p]));
            box.innerHTML = `<p class="fin-note"><b>${r.sent} of ${r.results.length} sent.</b></p><ul class="fin-help">${r.results.filter(x => !x.ok).map(x => `<li>${esc((byId.get(x.studentId) || {}).name || '')}: ${esc(x.text)}</li>`).join('')}</ul>`;
        } catch (err) { box.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`; }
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
            html: `${await reportForm()}
            <details class="fin-rc-upload fin-register-title"><summary><span><b>Receipts register</b><br><small>Every receipt between two dates, by method; export to Excel</small></span></summary>
            <div class="fin-rc-upload-body"><form id="finFilter" data-form="payments" class="fin-filter">
                <div class="form-group"><label>From</label><input type="date" name="from" value="${today().slice(0, 8)}01"></div>
                <div class="form-group"><label>To</label><input type="date" name="to" value="${today()}"></div>
                <div class="form-group"><label>Method</label><select name="method"><option value="">All</option>${METHODS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select></div>
                <div class="form-group"><label>Search</label><input name="q" placeholder="Name, AdmNo, receipt, reference"></div>
                <label class="fin-check"><input type="checkbox" name="voided" value="yes"> Include reversed</label>
                <button type="submit" class="btn-submit">Show</button>
                <button type="button" class="btn-secondary" data-act="export-payments">Export to Excel (CSV)</button>
            </form>
            <div id="finRegister"></div></div></details>`,
            after: () => {
                finder('finRepFind', async id => {
                    try {
                        const st = await call('GET', '/student/' + encodeURIComponent(id));
                        state.repStudent = st.student;
                        const hint = document.querySelector('#finRepFind').closest('.fin-rc-row').querySelector('.fin-hint');
                        if (hint) hint.innerHTML = `Chosen: <b>${esc(st.student.name)} (${esc(st.student.admNo)})</b> <button type="button" class="fin-link" data-act="rep-clear-student" style="display:inline">(clear)</button>`;
                    } catch (err) { fail(err); }
                });
                runRegister();
            }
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
    /* Student Fee (owner's example, 2026-12-01): "Fees charged to a student" - Student, Batch and Period, Search; then the fee
       charges and the credit notes (waivers, bursaries, discounts) of that batch and period, the payments, and adding a charge */
    const studentLabel = s => `${s.name} (${s.admNo})${s.batch ? ' - ' + s.batch : ''} - ${s.active === false ? 'Inactive' : 'Active'}`;
    const inPeriod = c => !state.sfPeriod || c.term === state.sfPeriod;
    const inBatch = () => !state.sfBatch || !state.statement || state.sfBatch === (state.statement.student.batch || '');

    async function statement() {
        await loadScopeLists();
        const st = state.statement;
        // a short course has no semesters: one period, the whole course (kept as SEMESTER 1)
        const shortSt = st && isShort(st.student.course);
        const periods = shortSt ? ['SEMESTER 1'] : st ? [...new Set([...state.terms, ...st.charges.map(c => c.term).filter(Boolean)])] : state.terms;
        const periodName = p => shortSt && p === 'SEMESTER 1' ? `${state.shortCourses.get(st.student.course)} - whole course` : p;
        const none = st && !st.charges.some(c => !c.voided && inPeriod(c) && inBatch());
        return {
            html: `<div class="fin-rc-title">Fees charged to a student</div>
            <p class="fin-info">${st ? (none ? `No fees are charged to ${esc(studentLabel(st.student))} for the batch and period chosen. Choose another batch or period above.`
                : `Fees of ${esc(studentLabel(st.student))}${state.sfPeriod ? ' in ' + esc(state.sfPeriod) : ' in every period'}.`)
                : 'Choose the student, the batch and the period, then press Search.'}</p>
            ${st ? `<small class="fin-note">Fees for: ${esc(studentLabel(st.student))}</small>` : ''}
            <form data-form="sf-search" data-no-save-question class="fin-rc-form" autocomplete="off">
                <div class="fin-rep-grid">
                    <div>${frow('Student', `<div class="fin-find"><input id="finStFind" type="search" placeholder="name or registration number" value="${esc(st ? studentLabel(st.student) : '')}">
                        <div id="finStFindList" class="fin-found"></div></div>`, '', 'finStFind')}
                        ${frow(st ? batchLabel(st.student.course) : 'Batch', `<select name="batch"><option value="">${st && isShort(st.student.course) ? 'All academic years' : 'All batches'}</option>${[...new Set([...(st && st.student.batch ? [st.student.batch] : []), ...(st && isShort(st.student.course) ? state.years : state.scopeLists.batches)])]
                            .map(b => `<option${(state.sfBatch ?? '') === b ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select>`)}
                        ${frow('', '<button type="submit" class="btn-secondary">Search</button>')}</div>
                    <div>${frow('Period', `<select name="period"><option value="">All periods</option>${periods.map(p => `<option value="${esc(p)}"${p === state.sfPeriod ? ' selected' : ''}>${esc(periodName(p))}</option>`).join('')}</select>`)}</div>
                </div>
            </form>
            <div id="finStatement">${st ? statementHtml() : ''}</div>`,
            after() {
                finder('finStFind', async id => {
                    try { await loadStudent(id); state.sfBatch = state.statement.student.batch || ''; show('statement'); } catch (err) { fail(err); }
                });
            }
        };
    }

    function chargeRows(list, credit) {
        return list.length ? `<div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Date</th><th>Period</th><th>${credit ? 'Credit note' : 'Fee'}</th><th class="fin-num">Amount</th><th></th></tr></thead>
            <tbody>${list.map(c => `<tr class="${c.voided ? 'fin-void' : ''}"><td>${esc(date(c.createdAt))}</td><td>${esc(c.term)}</td><td>${esc(c.description)}</td>
                <td class="fin-num">${kes(Math.abs(c.amount))}</td><td class="fin-row-actions">${c.voided ? `<small title="${esc(c.voidReason)}">Reversed</small>` :
                    (mayVoid() ? `<button type="button" class="btn-small btn-delete" data-act="void-charge" data-id="${esc(c.id)}">Reverse</button>` : '')}</td></tr>`).join('')}</tbody>
            <tfoot><tr><th colspan="3">Total</th><th class="fin-num">${kes(list.filter(c => !c.voided).reduce((s, c) => s + Math.abs(c.amount), 0))}</th><th></th></tr></tfoot></table></div>`
            : `<p class="fin-note"><i>${credit ? 'No credit notes for this student in the batch and period chosen.' : 'No fees are charged to this student for the batch and period chosen. Choose another batch or period above.'}</i></p>`;
    }

    function statementHtml() {
        const st = state.statement;
        const shown = inBatch() ? st.charges.filter(inPeriod) : [];
        const charges = `<div class="fin-rep-head">Fee charges</div>${chargeRows(shown.filter(c => c.amount > 0), false)}
            <div class="fin-rep-head">Credit notes</div>${chargeRows(shown.filter(c => c.amount < 0), true)}`;
        const rows = st.payments.length ? `<div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th>Reference</th><th class="fin-num">Amount</th><th></th></tr></thead>
            <tbody>${st.payments.map(p => `<tr class="${p.voided ? 'fin-void' : ''}"><td>${esc(p.receiptNo)}</td><td>${esc(date(p.paidOn))}</td><td>${esc(METHOD_NAME[p.method] || p.method)}${p.receiptingModel === 'CASH' ? `<br><small>Cash basis: income for ${esc(p.incomeFee)} (not against fees)</small>` : ''}</td><td>${esc(p.reference)}</td>
                <td class="fin-num">${kes(p.amount)}</td><td class="fin-row-actions"><button type="button" class="btn-small" data-act="receipt" data-id="${esc(p.id)}">Receipt</button>
                ${p.voided ? `<small title="${esc(p.voidReason)}">Reversed</small>` : (mayVoid() ? `<button type="button" class="btn-small btn-delete" data-act="void-payment" data-id="${esc(p.id)}">Reverse</button>` : '')}</td></tr>`).join('')}</tbody></table></div>`
            : '<p class="fin-note">No payments yet.</p>';
        return `${studentCard()}
            <div class="fin-actions"><button type="button" class="btn-secondary" data-act="print-statement">Print Statement</button>
                ${mayAdd() ? '<button type="button" class="btn-secondary" data-act="tab" data-tab="receipt">Receipt a Payment</button>' : ''}</div>
            ${charges}
            <div class="fin-rep-head">Payments</div>${rows}
            ${mayAdd() ? `<div class="report-subtitle">Add a Charge${mayWaiver() ? ' or Waiver' : ''}</div>
            <form data-form="charge" class="fin-form"><div class="grid-3">
                <div class="form-group"><label>Description *</label><input name="description" required maxlength="200" placeholder="e.g. Uniform, Exam fee"></div>
                ${termField()}
                <div class="form-group"><label>Amount (KES) *</label><input name="amount" type="number" min="0.01" step="0.01" required></div>
                ${mayWaiver() ? `<div class="form-group"><label>Type</label><select name="kind"><option value="charge">Charge (student owes more)</option><option value="waiver">Waiver / bursary (student owes less)</option></select></div>` : ''}
            </div><div class="action-bar"><button type="submit" class="btn-submit">Add</button></div></form>` : ''}
            ${discountsHtml()}`;
    }

    // Discounts of Fee Setup that fit this student: staff give them one by one (it becomes a waiver on the statement)
    function discountsHtml() {
        const list = state.discounts || [];
        if (!list.length) return '';
        // (Fee Setup > Discount Amounts and Discounts & Surcharges: what this student can be given, or charged for paying late)
        return `<div class="report-subtitle">Discounts and Surcharges Available (from Fee Setup)</div>
            <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Discount / surcharge</th><th>Fee</th><th>Semester</th><th class="fin-num">Charged</th><th class="fin-num">Amount</th><th></th></tr></thead><tbody>
            ${list.map(d => `<tr><td>${d.kind === 'surcharge' ? '<b>Surcharge:</b> ' : ''}${esc(d.discountType)} <small>(${d.calculatedAs === 'PERCENT' ? d.value + '%' : kes(d.value)}${d.note ? ', ' + esc(d.note) : ''})</small></td><td>${esc(d.feeType || 'All fees')}</td><td>${esc(d.term)}</td>
                <td class="fin-num">${kes(d.base)}</td><td class="fin-num">${d.kind === 'surcharge' ? '+' : '-'}${kes(d.amount)}</td><td class="fin-row-actions">${d.given ? `<small>${d.kind === 'surcharge' ? 'Applied' : 'Given'}</small>`
                : (d.kind === 'surcharge' ? mayAdd() : mayWaiver()) ? `<button type="button" class="btn-small" data-act="give-discount" data-id="${esc(d.id)}">${d.kind === 'surcharge' ? 'Apply' : 'Give'}</button>` : ''}</td></tr>`).join('')}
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
        await loadScopeLists();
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
            html: `${feeGridHtml()}
            <details class="fin-rc-upload" id="finFeeList"${state.feeListOpen ? ' open' : ''}><summary><span><b>View Fee Structure</b><br><small>Every fee item by semester, posting the fees to students</small></span></summary><div class="fin-rc-upload-body">
            <div class="section-title">FEE STRUCTURE</div>
            ${!state.terms.length ? '<p class="fin-note fin-bad">No semesters yet. Add the courses in Settings > Program Setup > Courses and their periods in Academic Management > Semester Schedule first, then come back here.</p>'
                : `<div class="fin-filter"><div class="form-group"><label>Semester</label><select id="finTerm" data-act="pick-term">${termOptions(state.term)}</select></div></div>`}
            ${byCourse.size ? [...byCourse].map(([course, list]) => `<div class="report-subtitle">${esc(course)} - ${kes(list.filter(f => !scopeText(f)).reduce((s, f) => s + f.amount, 0))} per student${list.some(f => scopeText(f)) ? " <small>(general amounts; some fees differ for a batch, group or cohort)</small>" : ""}</div>
                <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>Fee item</th><th class="fin-num">Amount</th><th></th></tr></thead><tbody>
                ${list.map(f => `<tr><td>${esc(f.item)}${scopeText(f) ? ` <small>(${esc(scopeText(f))})</small>` : ''}</td><td class="fin-num">${kes(f.amount)}</td><td class="fin-row-actions">${mayStructure() ?
                    `<button type="button" class="btn-small" data-act="edit-fee" data-id="${esc(f.id)}" data-item="${esc(f.item)}" data-amount="${f.amount}">Edit</button>
                     <button type="button" class="btn-small btn-delete" data-act="delete-fee" data-id="${esc(f.id)}" data-item="${esc(f.item)}">Remove</button>` : ''}</td></tr>`).join('')}
                </tbody></table></div>`).join('') : `<p class="fin-note">No fee items for ${esc(state.term || 'this semester')} yet.</p>`}
            ${mayStructure() && state.term ? `<div class="report-subtitle">Add a Fee Item to ${esc(state.term)}</div>
            <form data-form="fee" class="fin-form"><div class="grid-3">
                <div class="form-group"><label>Course *</label><select name="course" required>${courseOptions('', '- choose -')}</select></div>
                <div class="form-group"><label>Fee item *</label>${state.feeTypes.length
                    ? `<select name="item" required>${feeItemOptions('')}</select>`
                    : `<input name="item" required maxlength="100" placeholder="e.g. Tuition"><small>No Fee Types yet: add them in Fee Setup > Fee Types.</small>`}</div>
                <div class="form-group"><label>Amount (KES) *</label><input name="amount" type="number" min="0" step="0.01" required></div>
            </div><div class="action-bar"><button type="submit" class="btn-submit">Add Fee Item</button></div></form>
            ${others.length && !shown.length ? `<form data-form="copy" class="fin-form fin-filter"><div class="form-group"><label>Copy all fee items from</label><select name="fromTerm">${others.map(t => `<option>${esc(t)}</option>`).join('')}</select></div><button type="submit" class="btn-secondary">Copy to ${esc(state.term)}</button></form>` : ''}` : ''}
            ${mayBill() && state.term && shown.length ? `<div class="report-subtitle">Post ${esc(state.term)} Fees to Students</div>
            <p class="fin-note">Charges each active student the fee items of their course for this term. A fee item is never charged twice to the same student, so pressing this again is safe.</p>
            <form data-form="post" class="fin-form fin-filter"><div class="form-group"><label>Course</label><select name="course">${courseOptions('', 'All courses with fees')}</select></div>
                <button type="submit" class="btn-secondary">Preview</button></form>
            <div id="finPostResult"></div>` : ''}</div></details>
            ${feeUploadHtml()}`,
            after() {
                document.getElementById('finFeeList').addEventListener('toggle', e => { state.feeListOpen = e.target.open; });
                gridTotals();
                if (!mayStructure()) return;
                const file = document.getElementById('finFsFile'), drop = document.getElementById('finFsDrop');
                file.addEventListener('change', () => { state.fsFile = file.files[0] || null; document.getElementById('finFsName').textContent = state.fsFile ? state.fsFile.name : ''; });
                drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
                drop.addEventListener('dragleave', () => drop.classList.remove('over'));
                drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); state.fsFile = e.dataTransfer.files[0] || null; document.getElementById('finFsName').textContent = state.fsFile ? state.fsFile.name : ''; });
            }
        };
    }

    /* ---------- Fee structure per class (owner's example, 2026-12-01): every Fee Type x Period 1-3 of a year ---------- */
    function feeGridHtml() {
        const g = state.grid, years = Math.max(1, Math.ceil(state.terms.length / 3));
        const short = g && state.shortCourses && state.shortCourses.has(g.course);
        const sc = state.gridScope || {};
        // after a save (owner, 2026-12-02): a green box saying what was saved, with View fee structure (PDF)
        const saved = state.gridSaved ? `<div class="fin-saved-box" role="status"><p>${esc(state.gridSaved)}</p>
            <button type="button" class="fin-saved-view" data-act="grid-view">&#128196; View fee structure</button></div>` : '';
        return `${saved}<div class="fin-rc-title">Fee structure per course</div>
            <p class="fin-info">Choose the course, year and batch, type the amount of each fee per period, then Save Fee Structure. An empty box means that fee is not charged in that period.
                Leave Batch, Group and Cohort empty for amounts that apply to everyone; a batch, group or cohort amount takes the place of the general one for those students.</p>
            <p class="fin-links">Fee types and voteheads are set up under <button type="button" class="fin-link" data-act="go-fee-setup">Fee Setups</button>.
                <button type="button" class="fin-link" data-act="tab" data-tab="invoice"><b>Manage Invoices</b></button></p>
            <form id="finGridForm" data-form="grid-save" data-no-save-question class="fin-rc-form" autocomplete="off">
              <div class="fin-rep-grid fin-tight">
                <div>${frow('Course', `<select name="course" data-act="grid-load">${courseOptions(g ? g.course : '', '-- select one --')}</select>`)}
                    ${frow(batchLabel(g && g.course), `<select name="batch" data-act="grid-load">${batchChoices(g && g.course, sc.batch, '-- select one --')}</select>`)}
                    ${frow('Group', `<select name="studentType" data-act="grid-load">${scopeOptions(state.scopeLists.groups, sc.studentType, '-- select one --')}</select>`)}
                    ${frow('Cohort Name', `<select name="cohort" data-act="grid-load">${scopeOptions(state.scopeLists.cohorts, sc.cohort, '-- all cohorts --')}</select>`)}</div>
                <div>${frow('Year', short ? '<input readonly value="WHOLE COURSE (short course)">' : `<select name="year" data-act="grid-load">${!g ? '<option value="1">-- select one --</option>'
                        : Array.from({ length: (state.courseYears && state.courseYears.get(g.course)) || years }, (_, i) =>
                        `<option value="${i + 1}"${Number(state.gridYear) === i + 1 ? ' selected' : ''}>YEAR ${i + 1} - ${esc(g.course)}</option>`).join('')}</select>`)}
                    ${frow('Period', `<div class="fin-with-btn"><input readonly value="${short ? 'One period (SEMESTER 1, the whole course)' : '-- three periods structure --' + (g ? ' (' + g.terms.join(', ') + ')' : '')}">
                        <a class="btn-secondary btn-small fin-cal" href="Academics.html?page=schedule" title="Semester Schedule: the dates of each period">&#128197;</a></div>`)}
                    ${frow('Replicate for', replicateBox(g))}
                    ${frow('Cohort Filter', `<select name="cohortFilter" data-act="grid-load" title="New students = not yet billed in an earlier period">${['ALL STUDENTS', 'NEW STUDENTS', 'CONTINUING STUDENTS'].map(v =>
                        `<option value="${v === 'ALL STUDENTS' ? '' : v}"${(sc.cohortFilter || '') === (v === 'ALL STUDENTS' ? '' : v) ? ' selected' : ''}>${v}</option>`).join('')}</select>`)}</div>
              </div>
              ${g ? `<div class="table-wrap"><table class="data-table fin-table fin-grid"><thead><tr><th>Fee</th>${g.terms.map((t, i) => `<th class="fin-num">Period ${i + 1}<br><small>${esc(t)}</small></th>`).join('')}<th>Income Class</th></tr></thead><tbody>
                ${g.fees.map((f, r) => `<tr data-fee="${esc(f.name)}"><td>${esc(f.name)}${f.old ? ' <small>(not a Fee Type)</small>' : ''}</td>
                    ${g.terms.map(t => { const v = g.amounts[f.name] && g.amounts[f.name][t] != null ? g.amounts[f.name][t] : '';
                        // saved amounts are green; an amount typed but not saved yet turns amber; right after a save the empty
                        // boxes (not charged) turn light grey-green to show they were saved empty too (owner, 2026-12-02)
                        const blank = v === '' && !!state.gridSaved;
                        return `<td><input type="number" min="0" step="0.01" data-term="${esc(t)}" data-saved="${esc(v)}"${blank ? ' data-blank="1"' : ''} class="fin-amt${v !== '' ? ' fin-amt-saved' : blank ? ' fin-amt-blank' : ''}" value="${v}"${mayStructure() ? '' : ' disabled'}></td>`; }).join('')}
                    <td><select data-class${can('finance', 'setup') && !f.old ? '' : ' disabled'}>${g.incomeClasses.map(c => `<option${(f.incomeClass || 'DEFAULT').toUpperCase() === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></td></tr>`).join('')
                    || `<tr><td colspan="${g.terms.length + 2}">No Fee Types yet: add them in Fee Setup &gt; Fee Types.</td></tr>`}
                </tbody><tfoot><tr><th>Total</th>${g.terms.map(t => `<th class="fin-num" data-total="${esc(t)}"></th>`).join('')}<th></th></tr></tfoot></table></div>
                ${mayStructure() ? `<div class="fin-actions"><button type="submit" class="btn-submit fin-save">Save Fee Structure</button>
                    <button type="button" class="btn-secondary" data-act="grid-view">View Fee Structure</button></div>` : ''}`
                : '<p class="fin-note"><i>Choose the course to see its fee structure.</i></p>'}
            </form>`;
    }

    const scopeOptions = (list, chosen, blank) => `<option value="">${blank}</option>` +
        [...new Set([...(list || []), ...(chosen ? [chosen] : [])])].map(v => `<option value="${esc(v)}"${v === chosen ? ' selected' : ''}>${esc(v)}</option>`).join('');
    const scopeQuery = sc => ['batch', 'studentType', 'cohort', 'cohortFilter'].filter(k => sc[k]).map(k => `&${k}=${encodeURIComponent(sc[k])}`).join('');
    const scopeText = f => [f.batch && 'batch ' + f.batch, f.studentType && 'group ' + f.studentType, f.cohort && 'cohort ' + f.cohort,
        f.cohortFilter && f.cohortFilter.toLowerCase()].filter(Boolean).join(', ');
    // The batches (Settings > Batches, and those students have), groups (Student Types) and cohorts (student lists)
    async function loadScopeLists() {
        if (state.scopeLists && state.scopeLists.loaded) return;
        const items = key => api('GET', '/stores/settings/' + key).then(r => (r && r.items) || []).catch(() => []);
        const read = key => items(key).then(list => list.map(i => i.name || i.label || i.title).filter(Boolean));
        const batchItems = await items('batches');
        // Academic years (a short course has no batch: its "batch" is the academic year, as everywhere in the system):
        // those of Settings > Batches, and 2026 up to next year
        state.years = [...new Set([...batchItems.map(b => String(b.academicYear || '')).filter(y => /^\d{4}$/.test(y)),
            ...Array.from({ length: Math.max(2, new Date().getFullYear() + 2 - 2026) }, (_, i) => String(2026 + i))])].sort((a, b) => b.localeCompare(a));
        const batches = batchItems.filter(b => b.name).sort((a, b) => String(b.dateFrom || '').localeCompare(String(a.dateFrom || ''))).map(b => b.name);
        const [groups, intakes, choices] = await Promise.all([read('studentTypes'), read('enrollmentTypes'),
            state.choices ? state.choices : call('GET', '/report-choices').catch(() => ({ batches: [], lists: [] }))]);
        state.choices = state.choices || choices;
        // as set up in the system: Settings > Batches, Student Types and Enrollment (plus any value students already have)
        state.scopeLists = { loaded: true, batches: [...new Set([...batches, ...(choices.batches || [])])].filter(b => !isYear(b)), groups,
            intakes: [...new Set([...intakes, ...(choices.intakes || [])])], cohorts: choices.lists || [] };
    }

    /* A short course has no batch: wherever a Course box sits beside a Batch box, choosing a short course turns the Batch box
       into "Academic Year" (the years of Settings > Batches), as in the rest of the system; another course turns it back. */
    const isShort = course => !!(course && state.shortCourses && state.shortCourses.has(course));
    const isYear = v => /^\d{4}$/.test(String(v || ''));
    const batchLabel = course => isShort(course) ? 'Academic Year' : 'Batch';
    const batchChoices = (course, chosen, blank) => {
        const short = isShort(course);
        const keep = chosen && isYear(chosen) === short ? chosen : '';   // a batch name is not a year, and the other way round
        return scopeOptions(short ? state.years : (state.scopeLists || {}).batches, keep, blank || (short ? '-- all academic years --' : '-- all batches --'));
    };
    // Turns an existing Batch box (and its label) to follow the course chosen
    function followCourse(select, course, blank) {
        if (!select) return;
        select.innerHTML = batchChoices(course, select.value, blank);
        const label = select.closest('.fin-rc-row') && select.closest('.fin-rc-row').querySelector('label');
        if (label) {
            const tick = label.querySelector('input');
            label.textContent = ' ' + batchLabel(course);
            if (tick) label.prepend(tick);
        }
    }

    /* Replicate for: a "Select" drop-down of tick boxes, one per course and year ("YEAR 1 - course"; a short course: the whole
       course), the class being edited left out. Value "course|year". */
    function replicateBox(g) {
        const items = [];
        for (const c of state.courses) {
            if (isShort(c)) { if (!g || c !== g.course) items.push([c + '|1|S', 'WHOLE COURSE - ' + c]); continue; }
            for (let y = 1; y <= ((state.courseYears && state.courseYears.get(c)) || 1); y++) {
                if (g && c === g.course && y === Number(state.gridYear)) continue;
                items.push([c + '|' + y, 'YEAR ' + y + ' - ' + c]);
            }
        }
        return `<details class="fin-dd" id="finReplicate"><summary><span id="finReplicateText">Select</span></summary><div class="fin-dd-list">
            ${items.map(([v, t]) => `<label><input type="checkbox" data-replicate value="${esc(v)}"> ${esc(t)}</label>`).join('') || '<small class="fin-note">No other course.</small>'}</div></details>`;
    }

    function gridTotals() {
        const g = state.grid;
        if (!g) return;
        for (const t of g.terms) {
            const sum = [...document.querySelectorAll(`#finGridForm input[data-term="${CSS.escape(t)}"]`)].reduce((s, i) => s + (Number(i.value) || 0), 0);
            const cell = document.querySelector(`#finGridForm [data-total="${CSS.escape(t)}"]`);
            if (cell) cell.textContent = kes(sum);
        }
    }

    async function loadGrid(keepSaved) {
        if (!keepSaved) state.gridSaved = '';
        const form = document.getElementById('finGridForm');
        const course = form.elements.course.value;
        if (!course) { state.grid = null; return show('fees'); }
        const short = state.shortCourses && state.shortCourses.has(course);
        state.gridYear = short ? 1 : (form.elements.year ? form.elements.year.value : 1) || 1;
        state.gridScope = Object.fromEntries(['batch', 'studentType', 'cohort', 'cohortFilter'].map(k => [k, form.elements[k] ? form.elements[k].value : '']));
        // a short course takes an academic year, another course a batch: a value of the other kind is dropped
        if (state.gridScope.batch && isYear(state.gridScope.batch) !== short) state.gridScope.batch = '';
        try {
            state.grid = await call('GET', `/fee-grid?course=${encodeURIComponent(course)}&year=${state.gridYear}${short ? '&short=1' : ''}${scopeQuery(state.gridScope)}`);
            await show('fees');
            gridTotals();
        } catch (err) { fail(err); }
    }

    async function saveGrid(form) {
        const g = state.grid;
        if (!g) return;
        const rows = [...form.querySelectorAll('tr[data-fee]')].map(tr => ({ item: tr.dataset.fee,
            incomeClass: (tr.querySelector('select[data-class]') || {}).value || '',
            amounts: Object.fromEntries([...tr.querySelectorAll('input[data-term]')].map(i => [i.dataset.term, i.value.trim()])) }));
        if (rows.some(r => Object.values(r.amounts).some(v => v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0)))) return showToast('Amounts must be numbers (0 or more).', 'warning');
        const replicateFor = [...form.querySelectorAll('[data-replicate]:checked')].map(i => i.value);
        const filled = rows.filter(r => Object.values(r.amounts).some(v => v !== '')).length;
        const sc = state.gridScope || {};
        if (!await fewaConfirm(`Save the fee structure of ${g.course} (${g.terms.join(', ')})${scopeText(sc) ? ' for ' + scopeText(sc) : ' for everyone'}: ${filled} fee${filled === 1 ? '' : 's'} with amounts?` +
            (replicateFor.length ? `\n\nThe same amounts are also saved for: ${replicateFor.map(v => { const [c, y] = v.split('|'); return isShort(c) ? c : 'YEAR ' + y + ' - ' + c; }).join(', ')}.` : '') + '\n\nAmounts replace the current structure; empty boxes are taken off. Students already billed for these periods are updated to the new amounts (the old charge is reversed and the new one posted).')) return;
        try {
            const r = await call('PUT', '/fee-grid', { course: g.course, year: state.gridYear, short: g.terms.length === 1, rows, replicateFor, ...sc });
            const short = g.terms.length === 1;
            const periods = short ? 'the whole course (short course)' : 'period' + (g.terms.length === 1 ? ' 1' : 's ' + g.terms.map((t, i) => i + 1).join(', ').replace(/, (\d+)$/, ' and $1'));
            const who = [sc.batch && (isYear(sc.batch) ? 'academic year ' : 'batch ') + sc.batch, sc.studentType && 'group ' + sc.studentType,
                sc.cohort && 'cohort ' + sc.cohort, sc.cohortFilter && sc.cohortFilter.toLowerCase()].filter(Boolean).join(', ') || 'everyone';
            state.gridSaved = `Fee structure saved: ${filled} fee${filled === 1 ? '' : 's'} with an amount for ${short ? g.course : 'YEAR ' + state.gridYear + ' - ' + g.course}, ${who}, ${periods}.` +
                (replicateFor.length ? ` Also saved for ${replicateFor.length} other class${replicateFor.length === 1 ? '' : 'es'}.` : '') +
                (r.removed ? ` ${r.removed} amount${r.removed === 1 ? '' : 's'} taken off.` : '') +
                (r.rebilled ? ` ${r.rebilled} student${r.rebilled === 1 ? '' : 's'} already billed now owe${r.rebilled === 1 ? 's' : ''} the new amounts.` : '');
            await loadGrid(true);
            const box = document.querySelector('.fin-saved-box');
            if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (err) { fail(err); }
    }

    /* View fee structure: the course's fee structure as shown (year, batch / group / cohort) in a PDF pop-up */
    function gridPdf() {
        const g = state.grid;
        if (!g) return showToast('Choose the course first.', 'warning');
        const sc = state.gridScope || {}, short = g.terms.length === 1;
        const lines = g.fees.map(f => [f.name, ...g.terms.map(t => g.amounts[f.name] && g.amounts[f.name][t] != null && g.amounts[f.name][t] !== '' ? Number(g.amounts[f.name][t]) : null)])
            .filter(r => r.slice(1).some(v => v != null));
        if (!lines.length) return showToast('This fee structure has no amounts yet.', 'warning');
        const money = v => v == null ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const sums = g.terms.map((t, i) => lines.reduce((s, r) => s + (r[i + 1] || 0), 0));
        const head = ['Fee', ...g.terms.map((t, i) => short ? 'Whole course (KES)' : `Period ${i + 1} - ${t} (KES)`), ...(short ? [] : ['Total (KES)'])];
        const body = lines.map(r => [r[0], ...r.slice(1).map(money), ...(short ? [] : [money(r.slice(1).reduce((s, v) => s + (v || 0), 0))])]);
        const foot = ['Total', ...sums.map(money), ...(short ? [] : [money(sums.reduce((s, v) => s + v, 0))])];
        const subtitle = [`Course: ${g.course}`, short ? 'Whole course (short course)' : `YEAR ${state.gridYear}`,
            sc.batch ? (isYear(sc.batch) ? 'Academic Year: ' : 'Batch: ') + sc.batch : 'All batches', sc.studentType ? 'Group: ' + sc.studentType : '',
            sc.cohort ? 'Cohort: ' + sc.cohort : '', sc.cohortFilter ? sc.cohortFilter : ''].filter(Boolean).join('   |   ');
        pdfOut('Fee Structure', [{ head, body, foot }], subtitle);
    }

    /* Upload fee structures from Excel: one fee per row (course, fee, period, amount) */
    const FS_TEMPLATE = 'fee-structure-template.xlsx';
    const fsColumns = () => [
        { field: 'course', title: 'Course', required: true, choices: state.courses },
        { field: 'fee', title: 'Fee', required: true, choices: (state.feeTypes || []).map(f => f.name) },
        { field: 'period', title: 'Period', required: true, choices: state.terms, help: 'e.g. SEMESTER 1 (a short course: SEMESTER 1 = the whole course)' },
        { field: 'amount', title: 'Amount (KES)', required: true },
        { field: 'batch', title: 'Batch / Academic Year', choices: [...((state.scopeLists || {}).batches || []), ...(state.years || [])], help: 'Optional: only for this batch; a short course: its academic year, e.g. 2026 (empty = all)' },
        { field: 'studentType', title: 'Group', choices: (state.scopeLists || {}).groups || [], help: 'Optional: the Student Type (empty = every group)' },
        { field: 'cohort', title: 'Cohort', choices: (state.scopeLists || {}).cohorts || [], help: 'Optional: a student list of Fee Setup > Lists' },
        { field: 'cohortFilter', title: 'Cohort Filter', choices: ['NEW STUDENTS', 'CONTINUING STUDENTS'], help: 'Optional: empty = all students' }];
    const feeUploadHtml = () => mayStructure() ? `<div class="fin-rep-head">Upload fee structures from Excel</div>
        <p class="fin-info">Fill in the fee structure template, one fee per row, then upload it.</p>
        <div class="fin-fs-upload">
            <div class="fin-fs-card"><span class="fin-xl">X</span><div><b>Fee structure template</b><br><small>Course, fee, period and amount per row; batch, group, cohort and cohort filter if needed.</small></div>
                <button type="button" class="btn-secondary" data-act="fs-template">Download</button></div>
            <label class="fin-fs-drop" id="finFsDrop">&#9729;&#8593;<br><u>Choose the filled-in fee structure file</u><input type="file" id="finFsFile" accept=".xlsx,.xls" hidden><br><small id="finFsName"></small></label>
            <div class="fin-fs-notes"><small>Excel (.xlsx or .xls), up to 10 MB</small><small>Amounts replace the class's current structure</small></div>
            <button type="button" class="btn-submit fin-save" data-act="fs-upload">Upload fee structures</button>
            <div id="finFsResult"></div>
        </div>` : '';

    async function uploadFeeFile() {
        const file = state.fsFile, out = document.getElementById('finFsResult');
        if (!file) return showToast('Choose the filled-in fee structure file first.', 'warning');
        if (file.size > 10 * 1024 * 1024) return showToast('The file is larger than 10 MB.', 'warning');
        let rows;
        try { rows = await FewaExcel.read(file, FS_TEMPLATE); }
        catch (err) { out.innerHTML = `<p class="fin-note fin-bad">${esc(err.template ? err.message : 'The file could not be read. Save it as .xlsx from Excel and try again.')}</p>`; return; }
        const { missingColumns, people } = FewaExcel.check(rows, fsColumns());
        if (missingColumns.length) { out.innerHTML = `<p class="fin-note fin-bad">Nothing was uploaded: these columns are missing: ${esc(missingColumns.join(', '))}.</p>`; return; }
        const good = people.filter(p => !p.problems.length);
        if (!good.length) { out.innerHTML = '<p class="fin-note fin-bad">No row can be uploaded:</p><ul class="fin-help">' + people.map(p => `<li>Row ${p.line}: ${esc(p.problems.join('; '))}</li>`).join('') + '</ul>'; return; }
        if (!await fewaConfirm(`Upload ${good.length} fee structure row${good.length === 1 ? '' : 's'} from ${file.name}? The amounts replace the current ones for those fees and periods.` +
            (good.length < people.length ? `\n\n${people.length - good.length} row(s) with problems will be skipped.` : ''))) return;
        out.innerHTML = '<p class="fin-note">Uploading...</p>';
        try {
            const r = await call('POST', '/fee-structure-upload', { rows: good.map(p => ({ line: p.line, ...p.values })) });
            const all = [...people.filter(p => p.problems.length).map(p => ({ line: p.line, ok: false, text: p.problems.join('; ') })), ...r.results].sort((a, b) => a.line - b.line);
            out.innerHTML = `<p class="fin-note"><b class="${r.saved ? 'fin-good' : 'fin-bad'}">${r.saved} of ${all.length} row(s) saved.</b></p><ul class="fin-help">${all.map(x => `<li class="${x.ok ? 'fin-good' : 'fin-bad'}">Row ${x.line}: ${esc(x.text)}</li>`).join('')}</ul>`;
            if (state.grid) { const g = await call('GET', `/fee-grid?course=${encodeURIComponent(state.grid.course)}&year=${state.gridYear}${state.grid.terms.length === 1 ? '&short=1' : ''}${scopeQuery(state.gridScope || {})}`); state.grid = g; }
        } catch (err) { out.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`; }
    }

    /* ---------- Invoice (owner's example, 2026-12-01): billing, reversals, debit and credit notes ----------
       Bill students (post the fee structure), reverse a receipt or an invoice, debit / credit notes, import journals from
       Excel, reverse many receipts from Excel. (No QuickBooks: the system is not connected to QuickBooks.) */
    const JOURNAL_TEMPLATE = 'journals-template.xlsx', REVERSAL_TEMPLATE = 'bulk-reversal-template.xlsx';
    const journalColumns = () => [
        { field: 'admNo', title: 'Registration number', required: true },
        { field: 'term', title: 'Period', required: true, choices: state.terms },
        { field: 'amount', title: 'Amount', required: true },
        { field: 'feeType', title: 'Fee type', required: true, choices: (state.feeTypes || []).map(f => f.name) },
        { field: 'type', title: 'Dr/Cr', required: true, choices: ['Dr', 'Cr'], help: 'Dr = debit note (adds to the balance), Cr = credit note (reduces it)' },
        { field: 'reason', title: 'Reason', required: true },
        { field: 'date', title: 'Effective date', kind: 'date', help: 'Optional, day/month/year (empty = today)' }];
    const reversalColumns = () => [{ field: 'receiptNo', title: 'Receipt number', required: true }, { field: 'reason', title: 'Reason', required: true }];
    const uploadBox = (key, title, sub, chooseText, note) => `<div class="fin-fs-upload">
            <div class="fin-fs-card"><span class="fin-xl">X</span><div><b>${title}</b><br><small>${sub}</small></div>
                <button type="button" class="btn-secondary" data-act="inv-template" data-key="${key}">Download</button></div>
            <label class="fin-fs-drop" data-drop="${key}">&#9729;&#8593;<br><u>${chooseText}</u><input type="file" data-file="${key}" accept=".xlsx,.xls" hidden><br><small data-name="${key}"></small></label>
            <div class="fin-fs-notes"><small>Excel (.xlsx or .xls), up to 10 MB</small><small>${note}</small></div></div>`;

    async function invoiceTab() {
        await loadScopeLists();
        if (!state.feeTypes) state.feeTypes = await call('GET', '/fee-types').catch(() => []);
        state.voteHeads = await call('GET', '/vote-heads').catch(() => []);
        const years = Math.max(1, Math.ceil(state.terms.length / 3));
        const opt = (list, blank) => `<option value="">${blank}</option>` + list.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
        return {
            html: `<div class="fin-rc-title">Billing, reversals and credit notes</div>
            <div class="fin-rep-grid">
              <div>
                <div class="fin-rep-head">Bill students</div>
                <p class="fin-info">Choose the course, batch and period, then Preview to see who will be billed before you post.</p>
                <form id="finBillForm" data-form="bill" data-no-save-question class="fin-rc-form" autocomplete="off">
                  ${frow('Course', `<select name="course" data-act="bill-course">${courseOptions('', '-- include all --')}</select>`)}
                  ${frow('Year', `<select name="year" data-act="bill-year"><option value="">-- all classes --</option>${Array.from({ length: years }, (_, i) => `<option value="${i + 1}">YEAR ${i + 1}</option>`).join('')}</select>`,
                      'Choose a year to see only its periods; leave "-- all classes --" for every period.')}
                  ${frow('Batch', `<select name="batch">${batchChoices('', '')}</select>`)}
                  ${frow('Period', `<select name="term" required>${termOptions(state.term)}</select>`)}
                  ${frow('Student', `<div class="fin-find"><input id="finBillFind" type="search" placeholder="name or admission number (optional)"><div id="finBillFindList" class="fin-found"></div></div>`,
                      state.billStudent ? `Only <b>${esc(state.billStudent.name)}</b> <button type="button" class="fin-link" data-act="bill-clear" style="display:inline">(clear)</button>` : 'Optional: to bill one student, pick them from the list as you type.', 'finBillFind')}
                  ${frow('', `<div class="fin-actions">${mayBill() ? '<button type="button" class="btn-submit fin-save" data-act="bill-post">Post pending fees</button>' : ''}
                      <button type="submit" class="btn-secondary">Preview</button></div>
                      <small class="fin-note"><button type="button" class="fin-link" data-act="tab" data-tab="fees" style="display:inline">Fee structures</button> &middot;
                      <button type="button" class="fin-link" data-act="tab" data-tab="payments" style="display:inline">Statements and reports</button></small>`)}
                </form>
                <div id="finBillOut"></div>
                ${mayVoid() ? `<div class="fin-rep-head">Reverse a receipt or invoice</div>
                <p class="fin-info">Type the number of the receipt or invoice to reverse. It is checked and shown to you before anything is reversed.</p>
                <form data-form="rev" data-no-save-question class="fin-rc-form" autocomplete="off">
                  ${frow('Receipt no.', `<div class="fin-with-btn"><input name="receipt" placeholder="receipt number"><button type="button" class="btn-delete fin-red" data-act="rev-receipt">Reverse receipt</button></div>`)}
                  ${frow('Invoice no.', `<div class="fin-with-btn"><input name="invoice" placeholder="invoice number, e.g. INV-HD01/001/2026-S1"><button type="button" class="btn-delete fin-red" data-act="rev-invoice">Reverse invoice</button></div>`)}
                </form><div id="finRevOut"></div>` : ''}
              </div>
              <div>
                ${mayNotes() ? `<div class="fin-rep-head">Debit and credit notes</div>
                <p class="fin-info">Choose debit (adds to the balance) or credit (reduces it), the student, the fee and the amount.</p>
                <form id="finNoteForm" data-form="note" data-no-save-question class="fin-rc-form" autocomplete="off">
                  ${frow('Type', `<select name="type">${mayDebit() ? '<option value="debit">Debit note - adds to the balance of the student</option>' : ''}${mayCredit() ? '<option value="credit">Credit note - reduces the balance of the student</option>' : ''}</select>`)}
                  ${frow('Student', `<div class="fin-find"><input id="finNoteFind" type="search" placeholder="name or admission number"><div id="finNoteFindList" class="fin-found"></div></div>`,
                      state.noteStudent ? `Chosen: <b>${esc(state.noteStudent.name)} (${esc(state.noteStudent.admNo)})</b>` : '', 'finNoteFind')}
                  ${frow('Fee type', `<div class="fin-with-btn"><select name="feeType" data-act="note-fee">${opt((state.feeTypes || []).map(f => f.name), '-- select one --')}</select>
                      ${can('finance', 'setup') ? '<button type="button" class="btn-secondary btn-small" data-act="note-add-fee" title="Add a fee type (Fee Setup > Fee Types)">+</button>' : ''}</div>`)}
                  ${frow('Sub fee type', '<select name="subFee" id="finNoteSub"><option value=""></option></select>', 'Optional: only for a fee under the fee type above (its vote heads).')}
                  ${frow('Amount', '<input name="amount" type="number" min="0.01" step="0.01">')}
                  ${frow(state.noteStudent && isShort(state.noteStudent.course) ? 'Period and academic year' : 'Period and batch', `<div class="fin-two"><select name="term">${state.noteStudent && isShort(state.noteStudent.course)
                      ? `<option value="SEMESTER 1">${esc(state.shortCourses.get(state.noteStudent.course))} - whole course</option>` : termOptions(state.term)}</select><select name="batch" disabled title="The student's batch"><option>${esc(state.noteStudent ? state.noteStudent.batch || '- no batch -' : '-- select one --')}</option></select></div>`)}
                  ${frow('Reason', '<input name="reason" maxlength="300" placeholder="why this note is posted">')}
                  ${frow('', '<button type="submit" class="btn-submit fin-save">Post note</button>')}
                </form>
                <div class="fin-rep-head">Import journals and credit notes</div>
                <p class="fin-info">Post many debit notes, credit notes or journals at once from the template.</p>
                ${uploadBox('journals', 'Journals template', 'Registration number, period, amount, fee type, Dr/Cr, reason and effective date per row.', 'Choose the filled-in journals file', 'A row without a registration number is skipped')}
                <div class="fin-actions"><button type="button" class="btn-submit fin-save" data-act="inv-upload" data-key="journals">Upload journals</button></div>
                <div data-out="journals"></div>` : ''}
                ${mayVoid() ? `<div class="fin-rep-head">Reverse many receipts</div>
                <p class="fin-info">Reverse a list of receipts at once: one receipt number and reason per row. Check the file first; nothing is reversed until you confirm.</p>
                ${uploadBox('reversals', 'Bulk reversal template', 'Receipt number and reason per row.', 'Choose the filled-in reversals file', 'A row without a receipt number is skipped')}
                <div class="fin-actions"><button type="button" class="btn-secondary" data-act="inv-upload" data-key="reversals">Check file</button></div>
                <div data-out="reversals"></div>` : ''}
              </div>
            </div>`,
            after() {
                finder('finBillFind', async id => { try { const st = await call('GET', '/student/' + encodeURIComponent(id)); state.billStudent = st.student; show('invoice'); } catch (err) { fail(err); } });
                if (document.getElementById('finNoteFind')) finder('finNoteFind', async id => { try { const st = await call('GET', '/student/' + encodeURIComponent(id)); state.noteStudent = st.student; show('invoice'); } catch (err) { fail(err); } });
                state.invFiles = {};
                document.querySelectorAll('[data-file]').forEach(input => {
                    const key = input.dataset.file, drop = document.querySelector(`[data-drop="${key}"]`);
                    const take = f => { state.invFiles[key] = f || null; document.querySelector(`[data-name="${key}"]`).textContent = f ? f.name : ''; };
                    input.addEventListener('change', () => take(input.files[0]));
                    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
                    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
                    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); take(e.dataTransfer.files[0]); });
                });
            }
        };
    }

    // Bill students: preview (who gets what) or post
    async function billStudents(post) {
        const f = document.getElementById('finBillForm'), out = document.getElementById('finBillOut');
        const body = { term: f.elements.term.value, course: f.elements.course.value, batch: f.elements.batch.value, studentId: state.billStudent ? state.billStudent.id : '' };
        if (!body.term) return showToast('Choose the period.', 'warning');
        try {
            const p = await call('POST', '/post-fees', { ...body, preview: true });
            if (!post) {
                out.innerHTML = p.charges ? `<div class="fin-totals"><b>${p.charges} fee${p.charges === 1 ? '' : 's'} for ${p.students} student${p.students === 1 ? '' : 's'}: ${kes(p.total)}</b></div>
                    <div class="table-wrap"><table class="data-table fin-table"><thead><tr><th>AdmNo</th><th>Fee</th><th class="fin-num">Amount</th></tr></thead><tbody>
                    ${p.lines.map(l => `<tr><td>${esc(l.admNo)}</td><td>${esc(l.fee)}</td><td class="fin-num">${kes(l.amount)}</td></tr>`).join('')}</tbody></table></div>`
                    : '<p class="fin-note">Nothing pending: everyone chosen is already billed for this period, or the course has no fee structure for it.</p>';
                return;
            }
            if (!p.charges) return showToast('Nothing pending to post for these choices.', 'warning');
            if (!await fewaConfirm(`Post ${p.charges} fee${p.charges === 1 ? '' : 's'} (${kes(p.total)}) to ${p.students} student${p.students === 1 ? '' : 's'} for ${body.term}?\n\nA fee is never billed twice to the same student in the same period.`)) return;
            const r = await call('POST', '/post-fees', body);
            showToast(`${r.charges} fee${r.charges === 1 ? '' : 's'} posted to ${r.students} student${r.students === 1 ? '' : 's'} (${kes(r.total)}).`);
            postedBox(out, r, { ...body, batchLabel: f.elements.batch.selectedOptions[0] && f.elements.batch.value ? f.elements.batch.value : '',
                student: state.billStudent ? state.billStudent.name : '' });
        } catch (err) { fail(err); }
    }

    /* After billing (owner, 2026-12-02): a green box with what was posted, and the posting report as a PDF pop-up (download
       from it): totals, each fee, then each student with the fees billed */
    function postedBox(out, r, choice) {
        state.lastPosting = { r, choice, at: new Date() };
        if (out) out.innerHTML = `<div class="fin-saved-box" role="status"><p>Invoices posted: ${r.charges} fee${r.charges === 1 ? '' : 's'} billed to ${r.students} student${r.students === 1 ? '' : 's'}, ${kes(r.total)} in all, for ${esc(choice.term)}${choice.course ? ' - ' + esc(choice.course) : ''}.</p>
            <button type="button" class="fin-saved-view" data-act="posting-pdf">&#128196; View posted invoices (PDF)</button></div>`;
        postingPdf();
    }
    function postingPdf() {
        const p = state.lastPosting;
        if (!p) return;
        const { r, choice } = p, lines = r.lines || [];
        const money = v => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const byFee = new Map(), byStudent = new Map();
        for (const l of lines) {
            const f = byFee.get(l.fee) || { students: 0, amount: 0 }; f.students++; f.amount += l.amount; byFee.set(l.fee, f);
            const s = byStudent.get(l.admNo) || { name: l.name, course: l.course, fees: [], amount: 0 }; s.fees.push(l.fee); s.amount += l.amount; byStudent.set(l.admNo, s);
        }
        const subtitle = [`Period: ${choice.term}`, choice.course ? 'Course: ' + choice.course : 'All courses', choice.batchLabel ? (isYear(choice.batchLabel) ? 'Academic Year: ' : 'Batch: ') + choice.batchLabel : '',
            choice.student ? 'Student: ' + choice.student : '', 'Posted by: ' + ((typeof fewaSession !== 'undefined' && fewaSession && fewaSession.username) || ''),
            'On: ' + p.at.toLocaleString('en-GB')].filter(Boolean).join('   |   ');
        pdfOut('Invoices Posted', [
            { heading: 'Summary', text: [`Fees billed: ${r.charges}`, `Students billed: ${r.students}`, `Total billed: KES ${money(r.total)}`] },
            { heading: 'By fee', head: ['Fee', 'Students', 'Amount (KES)'], body: [...byFee].map(([fee, f]) => [fee, f.students, money(f.amount)]),
                foot: ['Total', r.students, money(r.total)] },
            { heading: 'By student', head: ['AdmNo', 'Student', 'Course', 'Fees billed', 'Amount (KES)'],
                body: [...byStudent].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).map(([adm, s]) => [adm, s.name, s.course, s.fees.join(', '), money(s.amount)]),
                foot: ['', '', '', 'Total', money(r.total)] }
        ], subtitle);
    }

    async function invUpload(key) {
        const file = (state.invFiles || {})[key], out = document.querySelector(`[data-out="${key}"]`);
        if (!file) return showToast('Choose the filled-in file first.', 'warning');
        if (file.size > 10 * 1024 * 1024) return showToast('The file is larger than 10 MB.', 'warning');
        const tpl = key === 'journals' ? JOURNAL_TEMPLATE : REVERSAL_TEMPLATE;
        let rows;
        try { rows = await FewaExcel.read(file, tpl); }
        catch (err) { out.innerHTML = `<p class="fin-note fin-bad">${esc(err.template ? err.message : 'The file could not be read. Save it as .xlsx from Excel and try again.')}</p>`; return; }
        const { missingColumns, people } = FewaExcel.check(rows, key === 'journals' ? journalColumns() : reversalColumns());
        if (missingColumns.length) { out.innerHTML = `<p class="fin-note fin-bad">Nothing was uploaded: these columns are missing: ${esc(missingColumns.join(', '))}.</p>`; return; }
        const good = people.filter(p => !p.problems.length);
        const list = items => `<ul class="fin-help">${items.sort((a, b) => a.line - b.line).map(x => `<li class="${x.ok ? 'fin-good' : 'fin-bad'}">Row ${x.line}: ${esc(x.text)}</li>`).join('')}</ul>`;
        const bad = people.filter(p => p.problems.length).map(p => ({ line: p.line, ok: false, text: p.problems.join('; ') }));
        if (!good.length) { out.innerHTML = '<p class="fin-note fin-bad">No row can be used.</p>' + list(bad); return; }
        try {
            if (key === 'journals') {
                if (!await fewaConfirm(`Post ${good.length} journal${good.length === 1 ? '' : 's'} from ${file.name}?${bad.length ? `\n\n${bad.length} row(s) with problems will be skipped.` : ''}`)) return;
                const r = await call('POST', '/journals-upload', { rows: good.map(p => ({ line: p.line, ...p.values, type: /^c/i.test(p.values.type) ? 'credit' : 'debit' })) });
                out.innerHTML = `<p class="fin-note"><b>${r.posted} of ${people.length} posted.</b></p>` + list([...bad, ...r.results]);
                return;
            }
            const rowsOut = good.map(p => ({ line: p.line, ...p.values }));
            const check = await call('POST', '/receipts-reverse', { rows: rowsOut, check: true });
            state.pendingReversal = check.ok ? rowsOut.filter(r => check.results.find(x => x.line === r.line && x.ok)) : [];
            out.innerHTML = `<p class="fin-note"><b>${check.ok} of ${people.length} can be reversed.</b></p>` + list([...bad, ...check.results]) +
                (check.ok ? `<div class="fin-actions"><button type="button" class="btn-delete fin-red" data-act="rev-many">Reverse ${check.ok} receipt${check.ok === 1 ? '' : 's'}</button></div>` : '');
        } catch (err) { out.innerHTML = `<p class="fin-note fin-bad">${esc(err.message)}</p>`; }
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
            const choice = { term: state.preview.term, course: state.preview.course || '' };
            const result = await call('POST', '/post-fees', state.preview);
            showToast(`${result.charges} charge${result.charges === 1 ? '' : 's'} posted to ${result.students} student${result.students === 1 ? '' : 's'} (${kes(result.total)}).`);
            state.preview = null;
            postedBox(document.getElementById('finPostResult'), result, choice);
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
    // opts: { slip: true } a small receipt slip; { download: fn } adds Download PDF
    function overlay(html, stamp, opts = {}) {
        closeOverlay();
        const box = document.createElement('div');
        box.id = 'finOverlay';
        box.innerHTML = `<div class="fin-paper${opts.slip ? ' fin-slip' : ''}"><div class="fin-paper-bar no-print">
            <button type="button" class="btn-submit" data-act="print">Print</button>${opts.download ? '<button type="button" class="btn-secondary" data-act="download-overlay">Download PDF</button>' : ''}
            <button type="button" class="btn-secondary" data-act="close-overlay">Close</button></div>${html}</div>`;
        if (opts.download) box.addEventListener('click', event => { if (event.target.closest('[data-act="download-overlay"]')) opts.download(); });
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

    /* The receipt (owner, 2026-12-02): a small slip that pops up after saving (and from Open an earlier receipt), with Print,
       Download PDF (a small A6 page) and Close */
    function receiptLines(payment, balance) {
        return [
            ['Received from', `${payment.studentName} (${payment.admNo})${payment.payerType === 'prospect' ? ' - prospect' : ''}`],
            payment.paidBy ? ['Paid by', payment.paidBy] : null,
            ['Payment method', METHOD_NAME[payment.method] || payment.method],
            ['Reference', payment.reference || '-'],
            payment.depositTo ? ['Deposited to', payment.depositTo] : null,
            payment.term ? ['Semester', payment.term] : null,
            payment.receiptingModel === 'CASH' ? ['Receipting', 'Cash basis: income for ' + payment.incomeFee] : null,
            payment.bankCharges ? ['Bank charges', kes(payment.bankCharges)] : null,
            payment.note ? ['Narration', payment.note] : null,
            balance === null ? null : ['Fee balance now', balance > 0 ? kes(balance) + ' due' : balance < 0 ? kes(-balance) + ' paid in advance' : 'Fully paid'],
            ['Received by', payment.createdBy || '']
        ].filter(Boolean);
    }
    async function showReceipt(payment) {
        // The balance now, with the rest of the receipt as it was recorded
        let balance = null;
        if (payment.payerType !== 'prospect') try { balance = (await call('GET', '/student/' + encodeURIComponent(payment.studentId))).balance; } catch { }
        const o = state.org || {};
        overlay(`<div class="fin-slip-head">${o.logo ? `<img src="${esc(o.logo)}" alt="">` : ''}<b>${esc(o.collegeName || 'FEWA Beauty & Fashion College')}</b>
                <small>${[o.postalAddress, o.phone].filter(Boolean).map(esc).join(' &middot; ')}</small></div>
            <div class="fin-slip-title">OFFICIAL RECEIPT</div>${payment.voided ? '<div class="fin-stamp">REVERSED</div>' : ''}
            <div class="fin-slip-no"><span>No. <b>${esc(payment.receiptNo)}</b></span><span>${esc(date(payment.paidOn))}</span></div>
            <div class="fin-slip-amount">${kes(payment.amount)}</div>
            <dl class="fin-slip-lines">${receiptLines(payment, balance).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
            <p class="fin-slip-foot">Thank you. This receipt is a record of the college system.</p>`,
            { doc: 'receipt', docDate: String(payment.paidOn || '').slice(0, 10), final: !payment.voided },
            { slip: true, download: () => receiptPdf(payment, balance) });
    }
    function receiptPdf(payment, balance) {
        if (!window.jspdf || !window.jspdf.jsPDF) return showToast('The PDF maker is still loading. Try again in a moment.', 'warning');
        const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a6' });
        const o = state.org || {}, W = doc.internal.pageSize.getWidth(), M = 8;
        let y = 11;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(49, 24, 77);
        doc.text(doc.splitTextToSize(o.collegeName || 'FEWA Beauty & Fashion College', W - 2 * M), W / 2, y, { align: 'center' }); y += 5;
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(90, 90, 90);
        const contact = [o.postalAddress, o.phone].filter(Boolean).join('  ·  ');
        if (contact) { doc.text(doc.splitTextToSize(contact, W - 2 * M), W / 2, y, { align: 'center' }); y += 4; }
        doc.setDrawColor(223, 177, 91); doc.setLineWidth(0.6); doc.line(M, y, W - M, y); y += 6;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(128, 0, 32); doc.text(payment.voided ? 'OFFICIAL RECEIPT (REVERSED)' : 'OFFICIAL RECEIPT', W / 2, y, { align: 'center' }); y += 6;
        doc.setFontSize(8.5); doc.setTextColor(30, 30, 30);
        doc.text('No. ' + payment.receiptNo, M, y); doc.text(date(payment.paidOn), W - M, y, { align: 'right' }); y += 7;
        doc.setFontSize(15); doc.setTextColor(30, 110, 50); doc.text(kes(payment.amount), W / 2, y, { align: 'center' }); y += 7;
        doc.setFontSize(8);
        for (const [k, v] of receiptLines(payment, balance)) {
            const lines = doc.splitTextToSize(String(v), W - 2 * M - 30);
            doc.setFont('helvetica', 'bold'); doc.setTextColor(80, 80, 80); doc.text(k, M, y);
            doc.setFont('helvetica', 'normal'); doc.setTextColor(20, 20, 20); doc.text(lines, M + 30, y);
            y += 4.2 * lines.length + 1;
        }
        y += 3; doc.setFontSize(7); doc.setTextColor(120, 120, 120);
        doc.text('Thank you. This receipt is a record of the college system.', W / 2, y, { align: 'center' });
        doc.text('Printed ' + new Date().toLocaleString('en-GB'), W / 2, y + 4, { align: 'center' });
        doc.save(`Receipt-${String(payment.receiptNo).replace(/[^A-Za-z0-9-]/g, '-')}.pdf`);
    }

    function printStatement() {
        const st = state.statement;
        if (!st) return;
        const lines = [...st.charges.filter(c => !c.voided).map(c => ({ at: c.createdAt, text: `${c.description}${c.term ? ' (' + c.term + ')' : ''}`, debit: c.amount > 0 ? c.amount : 0, credit: c.amount < 0 ? -c.amount : 0 })),
            ...st.payments.filter(p => !p.voided && p.receiptingModel !== 'CASH').map(p => ({ at: p.paidOn, text: `Payment ${p.receiptNo} - ${METHOD_NAME[p.method] || p.method}${p.reference ? ' ' + p.reference : ''}`, debit: 0, credit: p.amount }))]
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
            const surcharge = d && d.kind === 'surcharge';
            if (!d || !await fewaConfirm(surcharge
                ? `Apply the surcharge "${d.discountType}" on ${d.feeType || 'all fees'} (${d.term}) to ${state.student.name}?\n\nIt adds ${kes(d.amount)} to what the student owes. It can be reversed later.`
                : `Give ${state.student.name} the discount "${d.discountType}" on ${d.feeType || 'all fees'} (${d.term})?\n\nIt takes ${kes(d.amount)} off what the student owes. It can be reversed later.`)) return;
            try {
                await call('POST', '/charge', { studentId: state.student.id, description: d.description, term: d.term, amount: surcharge ? d.amount : -d.amount });
                showToast(surcharge ? 'Surcharge applied.' : 'Discount given.');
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
        // A short course: Batch becomes Academic Year (and the whole course is one period)
        'rep-course': el => followCourse(document.querySelector('#finRepFilters select[name=batch]'), el.value),
        'bill-course': el => {
            const f = document.getElementById('finBillForm'), short = isShort(el.value);
            followCourse(f.elements.batch, el.value);
            f.elements.year.disabled = short;
            if (short) { f.elements.year.value = ''; f.elements.term.innerHTML = `<option value="SEMESTER 1">${esc(state.shortCourses.get(el.value))} - whole course</option>`; }
            else actions['bill-year'](f.elements.year);
        },
        // Invoice tab
        'bill-year': el => {
            const y = Number(el.value), box = document.querySelector('#finBillForm select[name=term]');
            const list = y ? state.terms.filter(t => Math.ceil((Number((t.match(/\d+/) || [])[0]) || 0) / 3) === y) : state.terms;
            box.innerHTML = list.map(t => `<option>${esc(t)}</option>`).join('');
        },
        'bill-clear': () => { state.billStudent = null; show('invoice'); },
        'bill-post': () => billStudents(true),
        'rev-receipt': async () => {
            const no = document.querySelector('[data-form="rev"]').elements.receipt.value.trim(), out = document.getElementById('finRevOut');
            if (!no) return showToast('Type the receipt number.', 'warning');
            try {
                const p = (await call('GET', `/payments?q=${encodeURIComponent(no)}&voided=yes&limit=20`)).find(x => x.receiptNo.toUpperCase() === no.toUpperCase());
                if (!p) return showToast(`No receipt ${no} was found.`, 'warning');
                out.innerHTML = `<div class="fin-card"><div><b>${esc(p.receiptNo)}</b> ${esc(p.studentName)} (${esc(p.admNo)})<br><small>${esc(date(p.paidOn))} &middot; ${esc(METHOD_NAME[p.method] || p.method)} ${esc(p.reference || '')}</small></div><div><b>${kes(p.amount)}</b>${p.voided ? '<br><small class="fin-bad">already reversed</small>' : ''}</div></div>`;
                if (p.voided) return;
                const reason = prompt(`Reverse receipt ${p.receiptNo} (${kes(p.amount)} from ${p.studentName})?\n\nIt stays on record as reversed. Reason:`);
                if (reason === null) return;
                await call('POST', `/payment/${encodeURIComponent(p.id)}/void`, { reason });
                showToast(`Receipt ${p.receiptNo} reversed.`);
                out.innerHTML = `<p class="fin-note fin-good">Receipt ${esc(p.receiptNo)} reversed.</p>`;
            } catch (err) { fail(err); }
        },
        'rev-invoice': async () => {
            const no = document.querySelector('[data-form="rev"]').elements.invoice.value.trim(), out = document.getElementById('finRevOut');
            if (!no) return showToast('Type the invoice number.', 'warning');
            try {
                const inv = await call('GET', '/invoice?no=' + encodeURIComponent(no));
                out.innerHTML = invoiceHtml({ ...inv, name: inv.student.name, admNo: inv.student.admNo, total: inv.charged, lines: inv.fees });
                const reason = prompt(`Reverse invoice ${inv.invoiceNo} (${inv.student.name}, ${inv.term}): all its fees, ${kes(inv.charged)}?\n\nThey stay on record as reversed. Reason:`);
                if (reason === null) return;
                const r = await call('POST', '/invoice-reverse', { no: inv.invoiceNo, reason });
                showToast(`Invoice ${inv.invoiceNo} reversed: ${r.reversed} fee${r.reversed === 1 ? '' : 's'}, ${kes(r.total)}.`);
                out.innerHTML = `<p class="fin-note fin-good">Invoice ${esc(inv.invoiceNo)} reversed (${r.reversed} fees, ${kes(r.total)}).</p>`;
            } catch (err) { fail(err); }
        },
        'note-fee': el => {
            const subs = (state.voteHeads || []).filter(v => v.feeType && v.feeType.toLowerCase() === String(el.value).toLowerCase());
            document.getElementById('finNoteSub').innerHTML = '<option value=""></option>' + subs.map(v => `<option>${esc(v.name)}</option>`).join('');
        },
        'note-add-fee': () => { const link = document.querySelector('#sidebar [data-open="finance-setup"]'); if (link) link.click(); },
        'inv-template': async el => {
            try {
                if (el.dataset.key === 'journals') await FewaExcel.template(JOURNAL_TEMPLATE, journalColumns(), 'Journals');
                else await FewaExcel.template(REVERSAL_TEMPLATE, reversalColumns(), 'Reversals');
            } catch (err) { fail(err); }
        },
        'inv-upload': el => invUpload(el.dataset.key),
        'rev-many': async () => {
            const rows = state.pendingReversal || [];
            if (!rows.length) return;
            if (!await fewaConfirm(`Reverse ${rows.length} receipt${rows.length === 1 ? '' : 's'} now? They stay on record as reversed.`)) return;
            try {
                const r = await call('POST', '/receipts-reverse', { rows });
                document.querySelector('[data-out="reversals"]').innerHTML = `<p class="fin-note fin-good"><b>${r.ok} receipt${r.ok === 1 ? '' : 's'} reversed.</b></p>`;
                state.pendingReversal = [];
            } catch (err) { fail(err); }
        },
        // Fee structure per class
        'grid-load': () => loadGrid(),
        'go-fee-setup': () => { const link = document.querySelector('#sidebar [data-open="finance-setup"]'); if (link) link.click(); },
        'grid-view': gridPdf,
        'posting-pdf': postingPdf,
        'fs-template': async () => { try { await FewaExcel.template(FS_TEMPLATE, fsColumns(), 'Fee structure'); } catch (err) { fail(err); } },
        'fs-upload': uploadFeeFile,
        // Allocate
        'alloc-period': el => { allocShares(); state.allocPeriod = el.value; document.getElementById('finAllocBody').innerHTML = allocTable(); allocTotals(); },
        'alloc-fill': () => {
            // the receipt over the fees shown, oldest first, after what other receipts paid
            let left = state.alloc.receipt.amount;
            const shares = allocShares();
            for (const f of state.alloc.fees) shares.set(f.id, 0);
            for (const f of state.alloc.fees.filter(x => !state.allocPeriod || x.term === state.allocPeriod)) {
                const room = Math.max(0, Math.min(f.most, f.amount - f.byOthers));
                const give = Math.round(Math.min(left, room) * 100) / 100;
                shares.set(f.id, give); left -= give;
            }
            document.querySelectorAll('.fin-alloc-in').forEach(i => { i.value = shares.get(i.dataset.charge) || ''; });
            allocTotals();
        },
        'alloc-save': async () => {
            const shares = allocShares();
            const lines = [...shares].filter(([, v]) => v > 0).map(([chargeId, amount]) => ({ chargeId, amount }));
            const total = lines.reduce((s, l) => s + l.amount, 0);
            if (total > state.alloc.receipt.amount) return showToast('The shares add up to more than the receipt.', 'warning');
            if (!lines.length) return showToast('Type at least one share, or press Back to automatic.', 'warning');
            if (!await fewaConfirm(`Save the allocation of ${state.alloc.receipt.receiptNo}: ${kes(total)} shared between ${lines.length} fee${lines.length === 1 ? '' : 's'}?`)) return;
            try { await call('PUT', '/allocation/' + encodeURIComponent(state.alloc.receipt.id), { lines }); showToast('Allocation saved.'); allocList(state.alloc.receipt.receiptNo); }
            catch (err) { fail(err); }
        },
        'alloc-auto': async () => {
            if (!await fewaConfirm(`Put ${state.alloc.receipt.receiptNo} back to automatic (oldest fees first)?`)) return;
            try { await call('PUT', '/allocation/' + encodeURIComponent(state.alloc.receipt.id), { lines: [] }); showToast('Back to automatic.'); allocList(state.alloc.receipt.receiptNo); }
            catch (err) { fail(err); }
        },
        // Report
        'more-reports': () => { const link = document.querySelector('#sidebar [data-open="reports-finance"]'); if (link) link.click(); },
        'rep-clear-student': () => { state.repStudent = null; show('payments'); },
        'rep-statement': studentStatementPdf,
        'rep-explain': async () => {
            if (!state.repStudent) return showToast('Choose the student first.', 'warning');
            try { document.getElementById('finRepOut').innerHTML = explainHtml(await call('GET', '/explain/' + encodeURIComponent(state.repStudent.id))); } catch (err) { fail(err); }
        },
        'rep-reprocess': async () => {
            if (!state.repStudent) return showToast('Choose the student first.', 'warning');
            if (!await fewaConfirm(`Reprocess the receipts of ${state.repStudent.name}? Shares on fees that were reversed go back to automatic.`)) return;
            try { const r = await call('POST', '/reprocess/' + encodeURIComponent(state.repStudent.id)); document.getElementById('finRepOut').innerHTML = explainHtml(r, r.fixed); } catch (err) { fail(err); }
        },
        'rep-receipt': async () => {
            const no = document.querySelector('[data-form="rep-doc"]').elements.receipt.value.trim();
            if (!no) return showToast('Type the receipt number.', 'warning');
            try {
                const found = (await call('GET', `/payments?q=${encodeURIComponent(no)}&voided=yes&limit=20`)).find(p => p.receiptNo.toUpperCase() === no.toUpperCase());
                if (!found) return showToast(`No receipt ${no} was found.`, 'warning');
                state.register = [found, ...state.register.filter(p => p.id !== found.id)];
                showReceipt(found);
            } catch (err) { fail(err); }
        },
        'rep-invoice': async () => {
            const no = document.querySelector('[data-form="rep-doc"]').elements.invoice.value.trim();
            if (!no) return showToast('Type the invoice number.', 'warning');
            try {
                const inv = await call('GET', '/invoice?no=' + encodeURIComponent(no));
                const r = { ...inv, name: inv.student.name, admNo: inv.student.admNo, total: inv.charged, lines: inv.fees };
                document.getElementById('finRepOut').innerHTML = invoiceHtml(r);
                pdfOut('Invoice', [{ heading: `INVOICE ${inv.invoiceNo}`, text: [`${inv.student.name} (${inv.student.admNo}) · ${inv.student.course}`, `Period: ${inv.term}`],
                    head: ['Fee', 'Amount', 'Paid', 'Balance'], body: inv.fees.map(l => [l.description, kes(l.amount), kes(l.paid), kes(l.balance)]),
                    foot: ['Total', kes(inv.charged), kes(inv.paid), kes(inv.balance)] }]);
            } catch (err) { fail(err); }
        },
        'rep-run': el => runReport(el.dataset.kind),
        // Send
        'send-template': el => {
            const t = TEMPLATES.find(x => x[0] === el.value);
            if (!t) return;
            document.getElementById('finSendSubject').value = t[2];
            document.getElementById('finSendMessage').value = t[3];
        },
        'send-clear-student': () => { state.sendStudent = null; keepSendForm(() => show('send')); },
        'send-now': sendNow,
        // Dashboard dates
        'dash-range': el => { state.dash = rangeOf(el.dataset.range); show('dashboard'); },
        // Receipt tab
        payer: el => {
            if (state.payer === el.dataset.payer) return;
            state.payer = el.dataset.payer;
            show('receipt');
        },
        'earlier-receipt': () => { const box = document.getElementById('finEarlier'); box.hidden = !box.hidden; if (!box.hidden) document.getElementById('finEarlierBox').focus(); },
        'more-options': () => {
            const box = document.getElementById('finMore');
            box.hidden = !box.hidden;
            document.getElementById('finMoreText').textContent = box.hidden ? 'More options' : 'Fewer options';
        },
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
        'alloc-find': form => { const no = form.elements.receipt.value.trim(); if (!no) return showToast('Type a receipt number.', 'warning'); allocList(no); },
        'send-prepare': prepareReminders,
        'grid-save': saveGrid,
        bill: () => billStudents(false),
        rev: () => { },
        note: async form => {
            if (!state.noteStudent) return showToast('Choose the student first.', 'warning');
            const d = Object.fromEntries(new FormData(form));
            if (!d.feeType) return showToast('Choose the fee type.', 'warning');
            if (!(Number(d.amount) > 0)) return showToast('Type the amount.', 'warning');
            if (String(d.reason || '').trim().length < 3) return showToast('Say why this note is posted (the reason).', 'warning');
            if (!await fewaConfirm(`Post a ${d.type} note of ${kes(d.amount)} for ${state.noteStudent.name} (${d.feeType}${d.subFee ? ' - ' + d.subFee : ''}, ${d.term})?\n\n` +
                `It ${d.type === 'credit' ? 'reduces' : 'adds to'} the student's balance. It can be reversed later.`)) return;
            try {
                await call('POST', '/note', { ...d, studentId: state.noteStudent.id });
                showToast(`${d.type === 'credit' ? 'Credit' : 'Debit'} note posted.`);
                form.reset();
            } catch (err) { fail(err); }
        },
        'sf-search': form => {
            if (!state.statement) return showToast('Choose the student first.', 'warning');
            state.sfBatch = form.elements.batch.value; state.sfPeriod = form.elements.period.value;
            show('statement');
        },
        'rep-student': () => { }, 'rep-doc': () => { }, 'rep-year': () => { },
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
        // Replicate for: the drop-down says how many are ticked, and closes when clicking elsewhere
        document.addEventListener('click', event => {
            const dd = document.getElementById('finReplicate');
            if (dd && dd.open && !dd.contains(event.target)) dd.open = false;
        });
        app().addEventListener('change', event => {
            if (event.target.matches('[data-replicate]')) {
                const n = document.querySelectorAll('[data-replicate]:checked').length;
                document.getElementById('finReplicateText').textContent = n ? `${n} chosen` : 'Select';
            }
            // Fee structure: the fee items follow the chosen course
            const pick = event.target.closest('form[data-form="fee"] select[name="course"]');
            if (pick) {
                const box = pick.form.querySelector('select[name="item"]');
                if (box) box.innerHTML = feeItemOptions(pick.value);
            }
            const el = event.target.closest('select[data-act]');
            if (el && actions[el.dataset.act]) actions[el.dataset.act](el);
        });
        // Allocate: the total follows the shares being typed
        app().addEventListener('input', event => {
            if (event.target.classList.contains('fin-alloc-in')) allocTotals();
            const amount = event.target.closest('#finGridForm input[data-term]');
            if (amount) {
                gridTotals();
                const now = amount.value.trim(), was = amount.dataset.saved || '';
                const same = now === was || (now !== '' && was !== '' && Number(now) === Number(was));
                amount.classList.toggle('fin-amt-saved', same && now !== '');
                amount.classList.toggle('fin-amt-changed', !same);
                amount.classList.toggle('fin-amt-blank', same && now === '' && !!amount.dataset.blank);
            }
        });
        app().addEventListener('submit', event => {
            const form = event.target.closest('form[data-form]');
            if (!form) return;
            event.preventDefault();
            forms[form.dataset.form](form);
        });
    }
})();