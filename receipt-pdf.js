/* ---------- The official receipt as a PDF (owner's example, 2026-12-02: "make it exactly like this") ----------
   One layout for the staff (Manage Finance > Payments) and the Student Portal (Financials > Receipts): the postal address
   and email on the left, the logo in the middle, the phone on the right; the college name and OFFICIAL RECEIPT between two
   lines; Date / Receipt No., Received From / Student No., Being Payment of Fees, The Sum of Kenya Shillings, Amount In
   Words, Pay Mode / Transaction No, Payment By, Fees Balance, Served By, and when it was printed. Needs jsPDF (vendor).
   buildReceiptPdf(r) -> a jsPDF document; r = { org, receiptNo, paidOn, studentName, admNo, amount, method, reference,
   paidBy, balance, servedBy, note, voided }. */
(function () {
    const ONES = ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE', 'THIRTEEN',
        'FOURTEEN', 'FIFTEEN', 'SIXTEEN', 'SEVENTEEN', 'EIGHTEEN', 'NINETEEN'];
    const TENS = ['', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY'];
    function below1000(n) {
        const h = Math.floor(n / 100), r = n % 100;
        const rest = r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? ' ' + ONES[r % 10] : '');
        return [h ? ONES[h] + ' HUNDRED' : '', rest].filter(Boolean).join(' ');
    }
    // 2050.5 -> "TWO THOUSAND FIFTY AND 50/100"
    function amountInWords(amount) {
        const value = Math.round(Math.abs(Number(amount) || 0) * 100);
        let whole = Math.floor(value / 100);
        const cents = value % 100;
        if (!whole) return `ZERO AND ${cents}/100`;
        const parts = [];
        for (const [size, name] of [[1e9, 'BILLION'], [1e6, 'MILLION'], [1e3, 'THOUSAND'], [1, '']]) {
            const chunk = Math.floor(whole / size);
            if (chunk) { parts.push(below1000(chunk) + (name ? ' ' + name : '')); whole -= chunk * size; }
        }
        return `${parts.join(' ')} AND ${cents}/100`;
    }
    window.amountInWords = amountInWords;

    // The logo as a JPEG the PDF can hold (Settings > Organisation logo, else the FEWA logo); null when it cannot be read
    function loadLogo(src) {
        return new Promise(done => {
            if (!src) return done(null);
            const img = new Image();
            const timer = setTimeout(() => done(null), 3000);
            img.onload = () => {
                clearTimeout(timer);
                try {
                    const c = document.createElement('canvas');
                    c.width = img.naturalWidth; c.height = img.naturalHeight;
                    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0);
                    done({ data: c.toDataURL('image/jpeg', 0.9), ratio: img.naturalWidth / img.naturalHeight });
                } catch { done(null); }
            };
            img.onerror = () => { clearTimeout(timer); done(null); };
            img.src = src;
        });
    }
    const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const longDate = iso => {
        const [y, m, d] = String(iso || '').slice(0, 10).split('-').map(Number);
        return y ? new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }) : '';
    };

    window.buildReceiptPdf = async function (r) {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ unit: 'mm', format: 'a4' });
        const o = r.org || {}, W = doc.internal.pageSize.getWidth(), M = 22, R = W - M;
        const black = () => doc.setTextColor(0, 0, 0), blue = () => doc.setTextColor(0, 32, 96);
        // top: address and email | logo | phone
        const logo = await loadLogo(o.logo || 'fewa-logo.jpg');
        if (logo) { const h = 16, w = Math.min(40, h * logo.ratio); doc.addImage(logo.data, 'JPEG', W / 2 - w / 2, 10, w, h); }
        doc.setFont('times', 'bold'); doc.setFontSize(8.5); black();
        doc.text('P.o Box: ' + String(o.postalAddress || '').replace(/^p\.?\s*o\.?\s*box\s*:?\s*/i, ''), M, 18);
        doc.text('Email: ' + (o.email || ''), M, 24);
        doc.setFont('times', 'normal');
        doc.text('Tel: ' + (o.phone || ''), R - 40, 20);
        doc.text('Fax: ' + (o.fax || ''), R - 40, 24);
        doc.setLineWidth(0.4); doc.line(M, 31, R, 31);
        doc.setFont('times', 'bold'); doc.setFontSize(13.5); doc.text((o.collegeName || 'FEWA Beauty & Fashion College').toUpperCase(), W / 2, 37.5, { align: 'center' });
        doc.setFontSize(11); doc.text(r.voided ? 'OFFICIAL RECEIPT (REVERSED)' : 'OFFICIAL RECEIPT', W / 2, 43.5, { align: 'center' });
        doc.line(M, 46, R, 46);
        // the receipt
        const label = (text, x, y) => { doc.setFont('times', 'bold'); doc.setFontSize(9); black(); doc.text(text, x, y); };
        const value = (text, x, y, bold) => { doc.setFont('times', bold ? 'bold' : 'normal'); doc.setFontSize(9); blue(); doc.text(String(text || ''), x, y); };
        let y = 51;
        label('Date:', M, y); value(longDate(r.paidOn), M + 34, y); label('Receipt No.', R - 64, y); value(r.receiptNo, R - 36, y, true); y += 7;
        label('Received From:', M, y); value(String(r.studentName || '').toUpperCase(), M + 34, y); label('Student No.:', R - 64, y); value(r.admNo, R - 36, y); y += 7;
        label('Being Payment of Fees', M, y); if (r.note) value(r.note, M + 40, y); y += 8;
        label('The Sum of Kenya Shillings:', M, y); value(money(r.amount), M + 50, y); y += 8;
        label('Amount In Words:', M, y); doc.setFont('times', 'bold'); doc.setFontSize(9); black();
        doc.text(doc.splitTextToSize('**** ' + amountInWords(r.amount), R - M - 30), M + 30, y); y += 8;
        label('Pay Mode:', M, y); value(r.method, M + 17, y);
        const tx = M + 17 + doc.getTextWidth(String(r.method || '')) + 4;
        label('Transaction No:', tx, y); value(r.reference || '-', tx + 25, y); y += 8;
        doc.setFont('times', 'bold'); doc.setFontSize(10); black(); doc.text('Payment By:' + (r.paidBy || r.studentName || ''), M, y); y += 10;
        label('Fees Balance Kshs.', M, y); value(r.balance === null || r.balance === undefined ? '-' : money(r.balance), M + 32, y); y += 7;
        label('Served By:', M, y); doc.setFont('times', 'bold'); black(); doc.text(String(r.servedBy || 'Accounts Office'), M + 18, y); y += 6;
        doc.setFont('times', 'normal'); doc.setFontSize(7.5); doc.setTextColor(130, 130, 130);
        doc.text(new Date().toLocaleString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }), M, y); y += 4;
        doc.setLineWidth(0.4); doc.setDrawColor(0); doc.line(M, y, R, y);
        return doc;
    };
})();
