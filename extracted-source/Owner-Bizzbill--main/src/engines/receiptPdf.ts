import { jsPDF } from 'jspdf';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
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

function generateInvoiceBarcodeDataUrl(invoiceNumber: string): string {
  if (typeof document === 'undefined' || !invoiceNumber) return '';
  try {
    const canvas = document.createElement('canvas');
    JsBarcode(canvas, invoiceNumber, {
      format: 'CODE128', displayValue: false, margin: 0, height: 48, width: 2,
      lineColor: '#111827', background: '#ffffff',
    });
    return canvas.toDataURL('image/png');
  } catch {
    return '';
  }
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
    // Respect the shop-name visibility setting on every PDF page, not only page one.
    const continuationTitle = cfg.showBusinessName !== false
      ? `${tenant.businessName || 'BizBill Pro Store'} — Continued`
      : 'Invoice — Continued';
    doc.text(continuationTitle, widthMm / 2, y, { align: 'center' });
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

  // Optional shop name
  if (cfg.showBusinessName !== false) {
    doc.setFontSize(baseFs * 1.45);
    doc.text(tenant.businessName || 'BizBill Pro Store', widthMm / 2, y, { align: 'center' });
    y += isThermal ? 4.5 : 6;
  }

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

  // Invoice Meta
  doc.setFontSize(baseFs * 0.9);
  const invoiceCreatedAt = invoice.createdAt ? new Date(invoice.createdAt) : null;
  const formattedTime = invoiceCreatedAt && Number.isFinite(invoiceCreatedAt.getTime())
    ? invoiceCreatedAt.toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
      })
    : '—';
  doc.text(`Bill: ${invoice.invoiceNumber}`, margin, y);
  doc.text(formatDateDisplay(invoice.date, tenant.regionalConfig?.dateFormat), widthMm - margin, y, { align: 'right' });
  y += 4;
  doc.text(`Time: ${formattedTime}`, margin, y);
  y += 4;

  if (cfg.showCustomerDetails) {
    doc.text(`Cust: ${invoice.customerName || 'Walk-in'}`, margin, y);
    if (cfg.showCashierName && invoice.cashierName) {
      doc.text(`Cashier: ${invoice.cashierName}`, widthMm - margin, y, { align: 'right' });
    }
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
  if (cfg.showCashierName && invoice.cashierName && !cfg.showCustomerDetails) {
    doc.text(`Cashier: ${invoice.cashierName}`, widthMm - margin, y, { align: 'right' });
    y += 4;
  }

  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  // Item table grid controls affect only the line-item table.
  const itemGridHorizontal = cfg.itemGridHorizontalLines === true;
  const itemGridVertical = cfg.itemGridVerticalLines === true;
  const serialColumnWidth = contentWidth * (isThermal ? 0.11 : 0.08);
  const itemNameWidth = contentWidth * (isThermal ? 0.44 : 0.47);
  const itemNameX = margin + serialColumnWidth + (itemGridVertical ? 1 : 0);
  const qtyRateX = widthMm - margin - (isThermal ? 16 : 32);
  const amountX = widthMm - margin - (itemGridVertical ? 1 : 0);
  const itemColumnLines = [
    margin,
    margin + serialColumnWidth,
    margin + serialColumnWidth + itemNameWidth,
    qtyRateX,
    widthMm - margin,
  ];
  const drawItemVerticals = (top: number, bottom: number) => {
    if (!itemGridVertical) return;
    doc.setDrawColor(190, 190, 190);
    for (const x of itemColumnLines) doc.line(x, top, x, bottom);
  };

  // Items Header
  const itemHeaderTop = y - 1.5;
  doc.setFont(pdfFont, 'bold');
  doc.text('No.', margin + 1, y);
  doc.text('Item', itemNameX, y);
  doc.text('Qty x Rate', qtyRateX, y, { align: 'right' });
  doc.text('Amt', amountX, y, { align: 'right' });
  y += 3.5;
  if (itemGridHorizontal) {
    doc.setDrawColor(190, 190, 190);
    doc.line(margin, y, widthMm - margin, y);
  }
  drawItemVerticals(itemHeaderTop, y + 1.5);
  y += 3.5;

  // Fixed serial numbers follow the invoice item order and do not change during printing.
  doc.setFont(pdfFont, 'normal');
  for (const [index, item] of invoice.items.entries()) {
    const title = cfg.showHsn && item.hsn ? `${item.productName} [${item.hsn}]` : item.productName;
    const wrapped = doc.splitTextToSize(title, itemNameWidth - 2);
    ensureSpace(wrapped.length * 3.8 + 4);
    const itemRowTop = y - 2;
    for (let lineIndex = 0; lineIndex < wrapped.length; lineIndex += 1) {
      if (lineIndex === 0) {
        doc.text(String(index + 1), margin + 1, y);
      }
      doc.text(wrapped[lineIndex], itemNameX, y);
      if (lineIndex === 0) {
        doc.text(
          `${formatQty(item.enteredQty, item.enteredUnit)} x ${item.unitPrice.toFixed(2)}`,
          qtyRateX,
          y,
          { align: 'right' }
        );
        doc.text(item.lineTotal.toFixed(2), amountX, y, { align: 'right' });
      }
      y += 3.8;
    }
    if (itemGridHorizontal) {
      doc.setDrawColor(205, 205, 205);
      doc.line(margin, y - 1.2, widthMm - margin, y - 1.2);
    }
    drawItemVerticals(itemRowTop, y - 1.2);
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

  // Optional UPI QR
  if (cfg.showUpiQr && tenant.upiId && invoice.grandTotal > 0) {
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

  // Invoice Code 128 barcode is placed immediately before the footer, without a caption.
  const invoiceBarcode = generateInvoiceBarcodeDataUrl(invoice.invoiceNumber);
  if (invoiceBarcode) {
    const barcodeWidth = Math.min(contentWidth * 0.68, isThermal ? 44 : 86);
    const barcodeHeight = isThermal ? 13 : 18;
    ensureSpace(barcodeHeight + 4);
    doc.addImage(invoiceBarcode, 'PNG', (widthMm - barcodeWidth) / 2, y, barcodeWidth, barcodeHeight);
    y += barcodeHeight + 3;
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

  if (delivery === 'download' && isAndroidDevice()) {
    const bridge = getAndroidNativeBridge();
    if (!bridge?.savePdfBase64) {
      throw new Error('Native PDF download is unavailable in this APK. Install the latest BizBill Pro version.');
    }
    const bytes = new Uint8Array(doc.output('arraybuffer') as ArrayBuffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    let response: { ok?: boolean; fileName?: string; location?: string; error?: string };
    try {
      response = JSON.parse(bridge.savePdfBase64(btoa(binary), `${invoice.invoiceNumber}_${paper}.pdf`));
    } catch {
      throw new Error('Android returned an invalid response while saving the PDF.');
    }
    if (!response.ok) throw new Error(response.error || 'Android could not save the PDF.');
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
