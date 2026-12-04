import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import JsBarcode from 'jsbarcode';
import { formatDateDisplay, formatINR, formatQty } from './financial';
import { getAndroidNativeBridge, isAndroidDevice } from './hardwarePermissions';
import type { Invoice, ReceiptConfig, ReceiptPaperSize, Tenant } from '../types';
import { createReceiptLayoutModel } from './receiptLayout';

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
  const layout = createReceiptLayoutModel(
    invoice,
    tenant,
    cfg,
    paper === '58mm' || (paper === 'custom' && widthMm <= 60) ? '58mm' : '80mm'
  );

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
  const addExtraArtwork = (placement: 'header-right' | 'beside-total' | 'footer') => {
    if (layout.artwork.placement !== placement || !layout.artwork.dataUrl.startsWith('data:image/')) return;
    try {
      const image = doc.getImageProperties(layout.artwork.dataUrl);
      if (!image.width || !image.height) return;
      const imageWidth = Math.min(contentWidth * 0.42, Math.max(8, layout.artwork.widthPx * 0.26));
      const imageHeight = imageWidth * image.height / image.width;
      ensureSpace(imageHeight + 2);
      const imageX = placement === 'footer'
        ? (widthMm - imageWidth) / 2
        : widthMm - margin - imageWidth;
      const format = layout.artwork.dataUrl.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
      doc.addImage(layout.artwork.dataUrl, format, imageX, y, imageWidth, imageHeight);
      y += imageHeight + 2;
    } catch {
      // Invalid or unsupported optional artwork must not break receipt export.
    }
  };

  doc.setFont(pdfFont, 'bold');
  doc.setTextColor(15, 23, 42);

  // Header uses the same shared receipt model as preview and ESC/POS.
  if (layout.header.showLogo && layout.header.logoMode === 'uploaded_png' && layout.header.logoDataUrl.startsWith('data:image/')) {
    try {
      const logoW = Math.min(contentWidth * 0.45, Math.max(8, layout.header.logoWidthPx * 0.26));
      const logoH = Math.min(28, Math.max(8, layout.header.logoHeightPx * 0.26));
      let logoX = margin + (contentWidth - logoW) / 2;
      if (layout.header.logoPlacement === 'top-left' || layout.header.logoPlacement === 'header-split') logoX = margin;
      if (layout.header.logoPlacement === 'top-right') logoX = widthMm - margin - logoW;
      doc.addImage(layout.header.logoDataUrl, 'PNG', logoX, y, logoW, logoH);
      y += logoH + 3;
    } catch {
      // Skip invalid image data safely.
    }
  } else if (layout.header.showLogo && layout.header.logoMode !== 'uploaded_png') {
    const monogram = (layout.header.logoMonogramText || 'BP').slice(0, 4).toUpperCase();
    doc.setDrawColor(0, 0, 0);
    doc.circle(widthMm / 2, y + 4, 4, 'S');
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(baseFs * 0.8);
    doc.text(monogram, widthMm / 2, y + 5, { align: 'center' });
    y += 11;
  }

  if (layout.header.invoiceTitle) {
    doc.setFont(pdfFont, cfg.headerBold ? 'bold' : 'normal');
    doc.setFontSize(baseFs);
    doc.text(cfg.headerUppercase ? layout.header.invoiceTitle.toUpperCase() : layout.header.invoiceTitle, widthMm / 2, y, { align: 'center' });
    y += 4;
  }

  if (layout.header.businessName) {
    doc.setFont(pdfFont, cfg.headerBold ? 'bold' : 'normal');
    doc.setFontSize(baseFs * 1.45);
    doc.text(layout.header.businessName, widthMm / 2, y, { align: 'center' });
    y += isThermal ? 4.5 : 6;
  }

  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(baseFs * 0.9);
  if (layout.header.tagline) {
    doc.text(layout.header.tagline, widthMm / 2, y, { align: 'center' });
    y += 3.5;
  }
  if (layout.header.address) {
    const addrLines = doc.splitTextToSize(layout.header.address, contentWidth);
    doc.text(addrLines, widthMm / 2, y, { align: 'center' });
    y += addrLines.length * 3.5;
  }
  const contactLine = [
    layout.header.phone ? `Ph: ${layout.header.phone}` : '',
    layout.header.gstin ? `GSTIN: ${layout.header.gstin}` : '',
  ].filter(Boolean).join(' | ');
  if (contactLine) {
    doc.text(contactLine, widthMm / 2, y, { align: 'center' });
    y += 4;
  }
  if (layout.header.promoBanner) {
    ensureSpace(6);
    doc.setDrawColor(0, 0, 0);
    doc.line(margin, y, widthMm - margin, y);
    y += 3;
    doc.setFont(pdfFont, 'bold');
    doc.text(layout.header.promoBanner, widthMm / 2, y, { align: 'center' });
    y += 4;
  }
  addExtraArtwork('header-right');

  doc.setDrawColor(180, 180, 180);
  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  // Invoice metadata and cashier fields are shared with the thermal receipt.
  doc.setFontSize(baseFs * 0.9);
  doc.text(`Bill: ${layout.invoiceMeta.number}`, margin, y);
  doc.text(
    [layout.invoiceMeta.date, layout.invoiceMeta.time].filter(Boolean).join(' '),
    widthMm - margin,
    y,
    { align: 'right' }
  );
  y += 4;
  if (layout.invoiceMeta.customerName) {
    doc.text(`Cust: ${layout.invoiceMeta.customerName}`, margin, y);
    y += 4;
  }
  if (layout.invoiceMeta.customerPhone) {
    doc.text(`Phone: ${layout.invoiceMeta.customerPhone}`, margin, y);
    y += 3.8;
  }
  if (layout.invoiceMeta.customerGstin) {
    doc.text(`Cust GSTIN: ${layout.invoiceMeta.customerGstin}`, margin, y);
    y += 3.8;
  }
  if (layout.invoiceMeta.cashierName) {
    ensureSpace(4);
    doc.text(`Cashier: ${layout.invoiceMeta.cashierName}`, widthMm - margin, y, { align: 'right' });
    y += 4;
  }

  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  // PDF rows are rendered from the same normalized item model as preview and ESC/POS.
  doc.setFont(pdfFont, 'bold');
  const thermalSixColumns = layout.paperWidth === '80mm' && paper === '80mm';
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

  doc.setFont(pdfFont, 'normal');
  for (let index = 0; index < layout.items.length; index += 1) {
    const item = layout.items[index];
    const titleWidth = thermalSixColumns ? contentWidth * 0.43 : contentWidth * 0.55;
    const wrapped = doc.splitTextToSize(item.name, titleWidth);
    for (let lineIndex = 0; lineIndex < wrapped.length; lineIndex += 1) {
      ensureSpace(4);
      if (lineIndex === 0 && thermalSixColumns) {
        doc.text(String(index + 1), serialX, y, { align: 'right' });
      }
      doc.text(wrapped[lineIndex], thermalSixColumns ? itemX : margin, y);
      if (lineIndex === 0) {
        if (thermalSixColumns) {
          doc.text(item.quantity, qtyX, y, { align: 'right' });
          doc.text(item.mrp.toFixed(2), mrpX, y, { align: 'right' });
          doc.text(item.rate.toFixed(2), rateX, y, { align: 'right' });
        } else {
          doc.text(`${item.quantity} x ${item.rate.toFixed(2)}`, widthMm - margin - (isThermal ? 16 : 32), y, { align: 'right' });
        }
        doc.text(item.amount.toFixed(2), amountX, y, { align: 'right' });
      }
      y += 3.8;
    }
    if (item.metadata.length) {
      ensureSpace(3.5);
      doc.setFontSize(baseFs * 0.78);
      doc.text(item.metadata.join(' | '), thermalSixColumns ? itemX : margin + 2, y);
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

  // Totals and split payments come from the shared receipt content model.
  const row = (label: string, value: string, bold = false) => {
    ensureSpace(bold ? 5 : 4);
    doc.setFont(pdfFont, bold ? 'bold' : 'normal');
    doc.text(label, margin, y);
    doc.text(value, widthMm - margin, y, { align: 'right' });
    y += bold ? 5 : 4;
  };

  for (const total of layout.totals) {
    const value = total.amount < 0
      ? `-Rs. ${Math.abs(total.amount).toFixed(2)}`
      : `Rs. ${total.amount.toFixed(2)}`;
    row(total.label, value);
  }
  doc.line(margin, y - 1, widthMm - margin, y - 1);
  y += 2;
  doc.setFontSize(baseFs * 1.2);
  row('GRAND TOTAL', `Rs. ${layout.grandTotal.toFixed(2)}`, true);
  doc.setFontSize(baseFs * 0.9);
  addExtraArtwork('beside-total');
  for (const payment of layout.payments) {
    row(payment.label, `${payment.amount < 0 ? '-' : ''}Rs. ${Math.abs(payment.amount).toFixed(2)}`, Boolean(payment.emphasized));
  }

  if (layout.savings > 0) {
    ensureSpace(5);
    doc.setFont(pdfFont, 'bold');
    doc.text(`You Saved Rs. ${layout.savings.toFixed(2)} on MRP!`, widthMm / 2, y, { align: 'center' });
    doc.setFont(pdfFont, 'normal');
    y += 5;
  }
  // UPI QR visibility, amount and merchant details are shared with preview/ESC-POS.
  if (layout.upi.visible) {
    const qrDataUrl = await generateUpiQrDataUrl(
      layout.upi.id,
      layout.upi.merchantName,
      layout.upi.amount,
      invoice.invoiceNumber
    );
    const qrSize = isThermal ? 22 : 28;
    if (qrDataUrl) {
      ensureSpace(qrSize + 10);
      y += 2;
      doc.addImage(qrDataUrl, 'PNG', (widthMm - qrSize) / 2, y, qrSize, qrSize);
      y += qrSize + 4;
      doc.setFont(pdfFont, 'normal');
      doc.text(`Scan UPI QR: ${layout.upi.id}`, widthMm / 2, y, { align: 'center' });
      y += 4;
    }
  }

  // Footer artwork precedes the invoice barcode, matching preview/ESC-POS.
  addExtraArtwork('footer');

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

  if (layout.signature.visible) {
    ensureSpace(16);
    y += 7;
    doc.line(widthMm - margin - 30, y, widthMm - margin, y);
    y += 4;
    doc.setFont(pdfFont, 'normal');
    doc.text(layout.signature.label, widthMm - margin - 15, y, { align: 'center' });
    y += 4;
  }
  if (layout.note) {
    ensureSpace(6);
    doc.setFont(pdfFont, 'bold');
    doc.text('Note:', margin, y);
    doc.setFont(pdfFont, 'normal');
    const noteLines = doc.splitTextToSize(layout.note, contentWidth - 10);
    doc.text(noteLines, margin + 10, y);
    y += Math.max(4, noteLines.length * 3.5);
  }

  if (layout.footer.thankYou) {
    ensureSpace(7);
    y += 2;
    doc.setFont(pdfFont, 'bold');
    doc.text(layout.footer.thankYou, widthMm / 2, y, { align: 'center' });
    y += 4;
  }
  if (layout.footer.terms) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(baseFs * 0.78);
    const termsLines = doc.splitTextToSize(layout.footer.terms, contentWidth);
    for (const line of termsLines) {
      ensureSpace(4);
      doc.text(line, widthMm / 2, y, { align: 'center' });
      y += 3.5;
    }
  }
  if (layout.footer.note) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(baseFs * 0.78);
    const footerLines = doc.splitTextToSize(layout.footer.note, contentWidth);
    for (const line of footerLines) {
      ensureSpace(4);
      doc.text(line, widthMm / 2, y, { align: 'center' });
      y += 3.5;
    }
  }

  if (layout.stampLabel) {
    ensureSpace(14);
    const stampWidth = Math.min(contentWidth * 0.72, Math.max(30, layout.stampLabel.length * 4.4));
    const stampHeight = 10;
    const stampX = (widthMm - stampWidth) / 2;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.7);
    doc.rect(stampX, y - 7, stampWidth, stampHeight);
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(Math.max(8, Math.min(15, 150 / Math.max(4, layout.stampLabel.length))));
    doc.text(layout.stampLabel.toUpperCase(), widthMm / 2, y, { align: 'center' });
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
