import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import JsBarcode from 'jsbarcode';
import { formatDateDisplay, formatINR, formatQty } from './financial';
import { getAndroidNativeBridge, isAndroidDevice } from './hardwarePermissions';
import type { Invoice, ReceiptConfig, ReceiptPaperSize, Tenant } from '../types';

export function buildUpiUri(upiId: string, merchantName: string, amount: number, note: string): string {
  const pa = encodeURIComponent(upiId.trim());
  const pn = encodeURIComponent(merchantName.trim() || 'Merchant');
  const am = amount.toFixed(2);
  const tn = encodeURIComponent(note);
  return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
}

export async function generateUpiQrDataUrl(
  upiId: string,
  merchantName: string,
  amount: number,
  note: string
): Promise<string> {
  if (!upiId || amount <= 0) return '';
  const uri = buildUpiUri(upiId, merchantName, amount, note);
  return QRCode.toDataURL(uri, {
    width: 220,
    margin: 1,
    color: { dark: '#0F172A', light: '#FFFFFF' },
  });
}

export function buildWhatsAppInvoiceUrl(invoice: Invoice, tenant: Tenant): string {
  const lines = [
    `*${tenant.businessName}*`,
    tenant.gstin ? `GSTIN: ${tenant.gstin}` : '',
    `Invoice: ${invoice.invoiceNumber}`,
    `Date: ${formatDateDisplay(invoice.date, tenant.regionalConfig?.dateFormat)}`,
    `Customer: ${invoice.customerName || 'Walk-in Customer'}${invoice.customerPhone ? ` (${invoice.customerPhone})` : ''}`,
    '--------------------------------',
    ...invoice.items.map(
      (item) =>
        `${item.productName} — ${formatQty(item.enteredQty, item.enteredUnit)} × ${formatINR(item.unitPrice)} = ${formatINR(item.lineTotal)}`
    ),
    '--------------------------------',
    `Subtotal: ${formatINR(invoice.subtotal)}`,
    invoice.taxTotal > 0 ? `GST: ${formatINR(invoice.taxTotal)}` : '',
    `*Grand Total: ${formatINR(invoice.grandTotal)}*`,
    `Paid: ${formatINR(invoice.amountPaid)} (${invoice.paymentMethod.toUpperCase()})`,
    invoice.balanceDue > 0 ? `Balance Due: ${formatINR(invoice.balanceDue)}` : '',
    '',
    tenant.receiptConfig?.thankYouMessage || 'Thank you for shopping with us!',
  ].filter(Boolean);

  const phoneDigits = (invoice.customerPhone || '').replace(/\D/g, '');
  const cleanPhone = phoneDigits.length === 10 ? `91${phoneDigits}` : phoneDigits;
  const text = encodeURIComponent(lines.join('\n'));
  return cleanPhone ? `https://wa.me/${cleanPhone}?text=${text}` : `https://wa.me/?text=${text}`;
}

function getPaperDimensionsMm(size: ReceiptPaperSize, customWidthMm: number): [number, number] {
  switch (size) {
    case '58mm':
      return [58, 220];
    case '80mm':
      return [80, 260];
    case 'A5':
      return [148, 210];
    case 'A4':
      return [210, 297];
    case 'custom':
    default:
      return [Math.max(54, Math.min(220, customWidthMm || 80)), 260];
  }
}

export async function exportInvoicePdf(
  invoice: Invoice,
  tenant: Tenant,
  paperSizeOverride?: ReceiptPaperSize,
  delivery: 'download' | 'print' = 'download'
): Promise<void> {
  const cfg: ReceiptConfig = tenant.receiptConfig;
  const paper = paperSizeOverride || cfg.defaultPaperSize || '80mm';
  const [widthMm, heightMm] = getPaperDimensionsMm(paper, cfg.customWidthMm);
  const isThermal = paper === '58mm' || paper === '80mm' || (paper === 'custom' && widthMm <= 95);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [widthMm, heightMm],
  });

  const margin = isThermal ? 4 : 14;
  const contentWidth = widthMm - margin * 2;
  let y = isThermal ? 6 : 14;

  const pdfFont =
    cfg.fontFamily === 'JetBrains Mono' || cfg.fontFamily === 'IBM Plex Mono'
      ? 'courier'
      : cfg.fontFamily === 'Playfair Display'
      ? 'times'
      : 'helvetica';

  const scaleFactor = cfg.fontSizeScale === 'compact' ? 0.88 : cfg.fontSizeScale === 'large' ? 1.12 : 1;
  const baseFs = (isThermal ? 7.5 : 10) * scaleFactor;
  const pageBottom = heightMm - margin;
  const addContinuationPage = () => {
    doc.addPage([widthMm, heightMm], 'portrait');
    y = margin + 5;
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(baseFs);
    doc.text(`${tenant.businessName || 'BizBill Pro Store'} — Continued`, widthMm / 2, y, { align: 'center' });
    y += 5;
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(baseFs * 0.85);
    doc.text(`Bill: ${invoice.invoiceNumber}`, margin, y);
    y += 4;
    doc.setDrawColor(180, 180, 180);
    doc.line(margin, y, widthMm - margin, y);
    y += 4;
  };
  const ensureSpace = (required: number) => {
    if (y + required > pageBottom) addContinuationPage();
  };

  doc.setFont(pdfFont, 'bold');
  doc.setTextColor(15, 23, 42);

  // Optional logo in PDF when uploaded PNG data URL is present
  if (cfg.showLogo && cfg.logoMode === 'uploaded_png' && cfg.logoDataUrl.startsWith('data:image/')) {
    try {
      const logoW = Math.min(contentWidth * 0.45, Math.max(8, cfg.logoWidthPx * 0.26));
      const logoH = Math.min(28, Math.max(8, cfg.logoHeightPx * 0.26));
      let logoX = margin + (contentWidth - logoW) / 2;
      if (cfg.logoPlacement === 'top-left' || cfg.logoPlacement === 'header-split') logoX = margin;
      if (cfg.logoPlacement === 'top-right') logoX = widthMm - margin - logoW;
      doc.addImage(cfg.logoDataUrl, 'PNG', logoX, y, logoW, logoH);
      y += logoH + 3;
    } catch {
      // Skip invalid image data safely
    }
  }

  // Invoice Super Title
  if (cfg.invoiceTitle) {
    doc.setFontSize(baseFs);
    doc.text(cfg.headerUppercase ? cfg.invoiceTitle.toUpperCase() : cfg.invoiceTitle, widthMm / 2, y, {
      align: 'center',
    });
    y += 4;
  }

  // Business Name
  doc.setFontSize(baseFs * 1.45);
  doc.text(tenant.businessName || 'BizBill Pro Store', widthMm / 2, y, { align: 'center' });
  y += isThermal ? 4.5 : 6;

  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(baseFs * 0.9);
  if (cfg.businessTagline) {
    doc.text(cfg.businessTagline, widthMm / 2, y, { align: 'center' });
    y += 3.5;
  }
  if (tenant.address) {
    const addrLines = doc.splitTextToSize(tenant.address, contentWidth);
    doc.text(addrLines, widthMm / 2, y, { align: 'center' });
    y += addrLines.length * 3.5;
  }
  const contactLine = [tenant.phone ? `Ph: ${tenant.phone}` : '', cfg.showGstin && tenant.gstin ? `GSTIN: ${tenant.gstin}` : '']
    .filter(Boolean)
    .join(' | ');
  if (contactLine) {
    doc.text(contactLine, widthMm / 2, y, { align: 'center' });
    y += 4;
  }

  doc.setDrawColor(180, 180, 180);
  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  // Invoice Meta: bill date and creation timestamp use India Standard Time.
  doc.setFontSize(baseFs * 0.9);
  const createdAt = new Date(invoice.createdAt);
  const createdTime = Number.isNaN(createdAt.getTime())
    ? ''
    : createdAt.toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
  doc.text(`Bill: ${invoice.invoiceNumber}`, margin, y);
  doc.text(
    [formatDateDisplay(invoice.date, tenant.regionalConfig?.dateFormat), createdTime].filter(Boolean).join(' '),
    widthMm - margin,
    y,
    { align: 'right' }
  );
  y += 4;

  if (cfg.showCustomerDetails) {
    doc.text(`Cust: ${invoice.customerName || 'Walk-in'}`, margin, y);
    y += 4;
    if (invoice.customerPhone) {
      doc.text(`Ph: ${invoice.customerPhone}`, margin, y);
      y += 3.8;
    }
    if (invoice.customerGstin) {
      doc.text(`Cust GSTIN: ${invoice.customerGstin}`, margin, y);
      y += 3.8;
    }
  }

  if (cfg.showCashierName && invoice.cashierName) {
    ensureSpace(4);
    doc.text(`Cashier: ${invoice.cashierName}`, widthMm - margin, y, { align: 'right' });
    y += 4;
  }

  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  // 80mm PDF follows the six-column thermal receipt: fixed serial, item,
  // quantity, MRP, rate and amount. 58mm/A4/A5 keep a compact layout.
  doc.setFont(pdfFont, 'bold');
  const thermalSixColumns = paper === '80mm';
  const serialX = margin + 5;
  const itemX = margin + 7;
  const qtyX = margin + contentWidth * 0.61;
  const mrpX = margin + contentWidth * 0.72;
  const rateX = margin + contentWidth * 0.85;
  const amountX = widthMm - margin;
  const tableTopY = y - 1;
  if (thermalSixColumns) {
    doc.text('NO.', serialX, y, { align: 'right' });
    doc.text('ITEM', itemX, y);
    doc.text('QTY', qtyX, y, { align: 'right' });
    doc.text('MRP', mrpX, y, { align: 'right' });
    doc.text('RATE', rateX, y, { align: 'right' });
    doc.text('AMOUNT', amountX, y, { align: 'right' });
  } else {
    doc.text('ITEM', margin, y);
    doc.text('QTY x RATE', widthMm - margin - (isThermal ? 16 : 32), y, { align: 'right' });
    doc.text('AMOUNT', amountX, y, { align: 'right' });
  }
  y += 3.5;
  doc.line(margin, y, amountX, y);
  y += 3.5;

  // Line items and tax metadata use the same values as the thermal layout.
  doc.setFont(pdfFont, 'normal');
  for (let index = 0; index < invoice.items.length; index += 1) {
    const item = invoice.items[index];
    const titleWidth = thermalSixColumns ? contentWidth * 0.43 : contentWidth * 0.55;
    const wrapped = doc.splitTextToSize(item.productName || '', titleWidth);
    for (let lineIndex = 0; lineIndex < wrapped.length; lineIndex += 1) {
      ensureSpace(4);
      if (lineIndex === 0 && thermalSixColumns) {
        doc.text(String(index + 1), serialX, y, { align: 'right' });
      }
      doc.text(wrapped[lineIndex], thermalSixColumns ? itemX : margin, y);
      if (lineIndex === 0) {
        if (thermalSixColumns) {
          doc.text(formatQty(item.enteredQty, item.enteredUnit), qtyX, y, { align: 'right' });
          doc.text(item.mrp.toFixed(2), mrpX, y, { align: 'right' });
          doc.text(item.unitPrice.toFixed(2), rateX, y, { align: 'right' });
        } else {
          doc.text(
            `${formatQty(item.enteredQty, item.enteredUnit)} x ${item.unitPrice.toFixed(2)}`,
            widthMm - margin - (isThermal ? 16 : 32),
            y,
            { align: 'right' }
          );
        }
        doc.text(item.lineTotal.toFixed(2), amountX, y, { align: 'right' });
      }
      y += 3.8;
    }
    const metadata = [
      ...(cfg.showHsn && item.hsn ? [`HSN:${item.hsn}`] : []),
      ...(item.gstRate > 0 ? [`GST ${item.gstRate}%`] : []),
      ...(item.discountAmount > 0 ? [`Disc -${item.discountAmount.toFixed(2)}`] : []),
    ];
    if (metadata.length) {
      ensureSpace(3.5);
      doc.setFontSize(baseFs * 0.78);
      doc.text(metadata.join(' | '), thermalSixColumns ? itemX : margin + 2, y);
      doc.setFontSize(baseFs * 0.9);
      y += 3.5;
    }
  }
  if (thermalSixColumns) {
    const tableBottomY = y;
    doc.setDrawColor(0, 0, 0);
    for (const x of [margin + 6, qtyX + 1, mrpX + 1, rateX + 1]) {
      doc.line(x, tableTopY, x, tableBottomY);
    }
  }

  ensureSpace(6);
  y += 1;
  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  // Totals
  const row = (label: string, value: string, bold = false) => {
    ensureSpace(bold ? 5 : 4);
    doc.setFont(pdfFont, bold ? 'bold' : 'normal');
    doc.text(label, margin, y);
    doc.text(value, widthMm - margin, y, { align: 'right' });
    y += bold ? 5 : 4;
  };

  row('Subtotal', `Rs. ${invoice.subtotal.toFixed(2)}`);
  if (invoice.itemDiscountTotal + invoice.billDiscount > 0) {
    row('Total Discount', `-Rs. ${(invoice.itemDiscountTotal + invoice.billDiscount).toFixed(2)}`);
  }
  if (cfg.showGstBreakup && invoice.taxTotal > 0) {
    row('Taxable Value', `Rs. ${invoice.taxableTotal.toFixed(2)}`);
    if (invoice.isInterState) {
      row('IGST', `Rs. ${invoice.igstTotal.toFixed(2)}`);
    } else {
      row('CGST', `Rs. ${invoice.cgstTotal.toFixed(2)}`);
      row('SGST', `Rs. ${invoice.sgstTotal.toFixed(2)}`);
    }
  }
  doc.line(margin, y - 1, widthMm - margin, y - 1);
  y += 2;
  doc.setFontSize(baseFs * 1.2);
  row('GRAND TOTAL', `Rs. ${invoice.grandTotal.toFixed(2)}`, true);
  doc.setFontSize(baseFs * 0.9);
  row(`Paid (${invoice.paymentMethod.toUpperCase()})`, `Rs. ${invoice.amountPaid.toFixed(2)}`);
  if (invoice.balanceDue > 0) {
    row('Balance Due', `Rs. ${invoice.balanceDue.toFixed(2)}`, true);
  }

  const savings = invoice.items.reduce(
    (sum, item) => sum + Math.max(0, (Number(item.mrp) - Number(item.unitPrice)) * Number(item.baseQty)),
    0
  );
  if (cfg.showSavingsSummary && savings > 0.5) {
    ensureSpace(5);
    doc.setFont(pdfFont, 'bold');
    doc.text(`You Saved Rs. ${savings.toFixed(2)} on MRP!`, widthMm / 2, y, { align: 'center' });
    doc.setFont(pdfFont, 'normal');
    y += 5;
  }
  // Match the shared preview and ESC/POS rule: show UPI QR only when
  // UPI is a selected payment method or an outstanding balance remains.
  const usesUpi = invoice.paymentMethod === 'upi' ||
    (invoice.paymentSplits || []).some((split) => split.method === 'upi' && split.amount > 0);
  if (
    cfg.showUpiQr &&
    tenant.upiId &&
    invoice.grandTotal > 0 &&
    (usesUpi || invoice.balanceDue > 0)
  ) {
    const qrAmount = invoice.balanceDue > 0 ? invoice.balanceDue : invoice.grandTotal;
    const qrDataUrl = await generateUpiQrDataUrl(
      tenant.upiId,
      tenant.upiMerchantName || tenant.businessName,
      qrAmount,
      invoice.invoiceNumber
    );
    const qrSize = isThermal ? 22 : 28;
    if (qrDataUrl) {
      ensureSpace(qrSize + 10);
      y += 2;
      doc.addImage(qrDataUrl, 'PNG', (widthMm - qrSize) / 2, y, qrSize, qrSize);
      y += qrSize + 4;
      doc.setFont(pdfFont, 'normal');
      doc.text(`Scan UPI QR: ${tenant.upiId}`, widthMm / 2, y, { align: 'center' });
      y += 4;
    }
  }

  // Invoice barcode is the last bill element immediately before footer text.
  if (invoice.invoiceNumber?.trim()) {
    try {
      const barcodeCanvas = document.createElement('canvas');
      JsBarcode(barcodeCanvas, invoice.invoiceNumber.trim(), {
        format: 'CODE128',
        displayValue: true,
        width: 2,
        height: 44,
        margin: 4,
        font: 'monospace',
        fontSize: 12,
        textMargin: 2,
        background: '#FFFFFF',
        lineColor: '#000000',
      });
      const barcodeWidth = Math.min(contentWidth * 0.88, isThermal ? 54 : 100);
      const barcodeHeight = Math.max(10, barcodeWidth * (barcodeCanvas.height / barcodeCanvas.width));
      ensureSpace(barcodeHeight + 4);
      doc.setDrawColor(0, 0, 0);
      doc.line(margin, y, widthMm - margin, y);
      y += 2;
      doc.addImage(
        barcodeCanvas.toDataURL('image/png'),
        'PNG',
        (widthMm - barcodeWidth) / 2,
        y,
        barcodeWidth,
        barcodeHeight
      );
      y += barcodeHeight + 3;
    } catch {
      // A barcode rendering failure must not prevent receipt download.
    }
  }

  if (cfg.thankYouMessage) {
    ensureSpace(7);
    y += 2;
    doc.setFont(pdfFont, 'bold');
    doc.text(cfg.thankYouMessage, widthMm / 2, y, { align: 'center' });
    y += 4;
  }
  if (cfg.termsText) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(baseFs * 0.78);
    const termsLines = doc.splitTextToSize(cfg.termsText, contentWidth);
    for (const line of termsLines) {
      ensureSpace(4);
      doc.text(line, widthMm / 2, y, { align: 'center' });
      y += 3.5;
    }
  }
  if (cfg.footerNote) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(baseFs * 0.78);
    const footerLines = doc.splitTextToSize(cfg.footerNote, contentWidth);
    for (const line of footerLines) {
      ensureSpace(4);
      doc.text(line, widthMm / 2, y, { align: 'center' });
      y += 3.5;
    }
  }

  const configuredStamp = cfg.stampPreset === 'none'
    ? ''
    : cfg.stampPreset === 'CUSTOM'
      ? cfg.customStampText
      : cfg.stampPreset;
  const stampLabel = configuredStamp === 'PAID' &&
    (invoice.status !== 'paid' || invoice.balanceDue > 0)
      ? ''
      : configuredStamp;
  if (stampLabel) {
    ensureSpace(14);
    const stampWidth = Math.min(contentWidth * 0.72, Math.max(30, stampLabel.length * 4.4));
    const stampHeight = 10;
    const stampX = (widthMm - stampWidth) / 2;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.7);
    doc.rect(stampX, y - 7, stampWidth, stampHeight);
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(Math.max(8, Math.min(15, 150 / Math.max(4, stampLabel.length))));
    doc.text(stampLabel.toUpperCase(), widthMm / 2, y, { align: 'center' });
    doc.setFont(pdfFont, 'normal');
    y += 9;
  }

  if (delivery === 'print') {
    if (paper !== 'A4' && paper !== 'A5') {
      throw new Error('Native document printing is available only for A4 and A5 invoices.');
    }

    if (isAndroidDevice()) {
      const bridge = getAndroidNativeBridge();
      if (!bridge?.printPdfBase64) {
        throw new Error('Android native print bridge is unavailable. Install the latest BizBill Pro APK and try again.');
      }

      const bytes = new Uint8Array(doc.output('arraybuffer') as ArrayBuffer);
      let binary = '';
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
      }

      let response: { ok?: boolean; error?: string; queued?: boolean; pageCount?: number };
      try {
        response = JSON.parse(
          bridge.printPdfBase64(btoa(binary), `${invoice.invoiceNumber}_${paper}`, paper)
        );
      } catch {
        throw new Error('Android returned an invalid response while opening the print dialog.');
      }
      if (!response.ok) {
        throw new Error(response.error || 'Android could not start the print job.');
      }
      return;
    }

    const blob = doc.output('blob') as Blob;
    const url = URL.createObjectURL(blob);
    const frame = document.createElement('iframe');
    frame.setAttribute('title', 'BizBill Pro invoice print');
    frame.style.position = 'fixed';
    frame.style.right = '0';
    frame.style.bottom = '0';
    frame.style.width = '1px';
    frame.style.height = '1px';
    frame.style.opacity = '0';
    frame.style.border = '0';
    frame.onload = () => {
      window.setTimeout(() => {
        try {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
        } catch {
          URL.revokeObjectURL(url);
          frame.remove();
        }
      }, 300);
    };
    frame.onerror = () => {
      URL.revokeObjectURL(url);
      frame.remove();
    };
    frame.src = url;
    document.body.appendChild(frame);
    window.setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
    return;
  }

  doc.save(`${invoice.invoiceNumber}_${paper}.pdf`);
}

/**
 * Exports tabular report data as CSV, Excel (.xls), or PDF respecting active filters.
 */
export function exportTableCSV(filename: string, headers: string[], rows: (string | number)[][]): void {
  const escape = (val: string | number) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportTableExcel(
  filename: string,
  title: string,
  headers: string[],
  rows: (string | number)[][]
): void {
  const escXml = (v: string | number) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const html = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
      <head><meta charset="UTF-8" /></head>
      <body>
        <h3>${escXml(title)}</h3>
        <table border="1">
          <thead><tr>${headers.map((h) => `<th style="background:#0F172A;color:#FFFFFF;font-weight:bold;">${escXml(h)}</th>`).join('')}</tr></thead>
          <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escXml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      </body>
    </html>
  `;
  const blob = new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.xls') ? filename : `${filename}.xls`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportTablePDF(
  filename: string,
  title: string,
  subtitle: string,
  headers: string[],
  rows: (string | number)[][]
): void {
  const doc = new jsPDF({ orientation: headers.length > 6 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12;
  const colWidth = (pageWidth - margin * 2) / Math.max(1, headers.length);

  let y = 14;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(title, margin, y);
  y += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(subtitle, margin, y);
  y += 8;

  const drawHeader = () => {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y - 4, pageWidth - margin * 2, 7, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    headers.forEach((h, idx) => {
      doc.text(String(h).slice(0, 18), margin + idx * colWidth + 1.5, y + 0.5);
    });
    y += 6;
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'normal');
  };

  drawHeader();

  for (const row of rows) {
    if (y > pageHeight - 14) {
      doc.addPage();
      y = 14;
      drawHeader();
    }
    row.forEach((cell, idx) => {
      doc.text(String(cell ?? '').slice(0, 22), margin + idx * colWidth + 1.5, y);
    });
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + 1.8, pageWidth - margin, y + 1.8);
    y += 5.5;
  }

  doc.save(filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
}
