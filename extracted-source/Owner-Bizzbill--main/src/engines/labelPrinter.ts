import JsBarcode from 'jsbarcode';
import { jsPDF } from 'jspdf';
import {
  classifyHardwareError,
  probeBrowserHardwareFeature,
} from './hardwarePermissions';
import { escapeHtml, printHtmlDocument, type PrintHtmlResult } from './printBridge';
import type { Product, Tenant } from '../types';

export type LabelPresetId =
  | 'roll_50x25_2up'
  | 'roll_50x30_1up'
  | 'roll_38x25_2up'
  | 'roll_40x20_2up'
  | 'roll_100x50_1up'
  | 'a4_40_4x10'
  | 'a4_24_3x8'
  | 'custom';

export type LabelPrinterLanguage = 'TSPL2' | 'ZPL2';

export interface LabelQueueItem {
  product: Product;
  copies: number;
  packedDate?: string;
}

export interface LabelPrintConfig {
  preset: LabelPresetId;
  labelWidthMm: number;
  labelHeightMm: number;
  columns: number;
  rowsPerPage: number; // 1 for thermal roll strip; >1 for A4 sticker sheets
  horizontalGapMm: number;
  verticalGapMm: number;
  marginLeftMm: number;
  marginTopMm: number;
  isSheetMode: boolean; // true for A4 sheets, false for continuous thermal label rolls
  barcodeFormat: 'CODE128' | 'EAN13' | 'CODE39';
  showShopName: boolean;
  showProductName: boolean;
  showSellingPrice: boolean;
  showMrp: boolean;
  showSku: boolean;
  showExpiry: boolean;
  showGstInclTag: boolean;
  printerLanguage: LabelPrinterLanguage;
  dpi: 203 | 300;
  darkness: number; // 1-15
}

export const LABEL_PRESETS: Record<
  Exclude<LabelPresetId, 'custom'>,
  {
    name: string;
    subtitle: string;
    labelWidthMm: number;
    labelHeightMm: number;
    columns: number;
    rowsPerPage: number;
    horizontalGapMm: number;
    verticalGapMm: number;
    marginLeftMm: number;
    marginTopMm: number;
    isSheetMode: boolean;
  }
> = {
  roll_50x25_2up: {
    name: '50 × 25 mm (2-Up Thermal Roll)',
    subtitle: 'TSC / TVS / Rugtek / Xprinter standard Indian retail roll',
    labelWidthMm: 50,
    labelHeightMm: 25,
    columns: 2,
    rowsPerPage: 1,
    horizontalGapMm: 2.5,
    verticalGapMm: 3,
    marginLeftMm: 1.5,
    marginTopMm: 0,
    isSheetMode: false,
  },
  roll_50x30_1up: {
    name: '50 × 30 mm (1-Up Thermal Roll)',
    subtitle: 'Single-column barcode sticker printer roll',
    labelWidthMm: 50,
    labelHeightMm: 30,
    columns: 1,
    rowsPerPage: 1,
    horizontalGapMm: 0,
    verticalGapMm: 3,
    marginLeftMm: 1,
    marginTopMm: 0,
    isSheetMode: false,
  },
  roll_38x25_2up: {
    name: '38 × 25 mm (2-Up Compact Roll)',
    subtitle: 'Kirana, pharmacy & small-pack thermal labels',
    labelWidthMm: 38,
    labelHeightMm: 25,
    columns: 2,
    rowsPerPage: 1,
    horizontalGapMm: 2,
    verticalGapMm: 2.5,
    marginLeftMm: 1.5,
    marginTopMm: 0,
    isSheetMode: false,
  },
  roll_40x20_2up: {
    name: '40 × 20 mm (Mini Sticker Roll)',
    subtitle: 'Cosmetics, spices & hardware mini labels',
    labelWidthMm: 40,
    labelHeightMm: 20,
    columns: 2,
    rowsPerPage: 1,
    horizontalGapMm: 2,
    verticalGapMm: 2,
    marginLeftMm: 1,
    marginTopMm: 0,
    isSheetMode: false,
  },
  roll_100x50_1up: {
    name: '100 × 50 mm (4" × 2" Carton Roll)',
    subtitle: 'Wholesale box, garment & shipping barcode labels',
    labelWidthMm: 100,
    labelHeightMm: 50,
    columns: 1,
    rowsPerPage: 1,
    horizontalGapMm: 0,
    verticalGapMm: 3,
    marginLeftMm: 2,
    marginTopMm: 0,
    isSheetMode: false,
  },
  a4_40_4x10: {
    name: 'A4 Sticker Sheet (40 Labels · 4×10)',
    subtitle: '48.5 × 25.4 mm standard pre-cut A4 sticker sheet',
    labelWidthMm: 48.5,
    labelHeightMm: 25.4,
    columns: 4,
    rowsPerPage: 10,
    horizontalGapMm: 2,
    verticalGapMm: 2,
    marginLeftMm: 5,
    marginTopMm: 12,
    isSheetMode: true,
  },
  a4_24_3x8: {
    name: 'A4 Sticker Sheet (24 Labels · 3×8)',
    subtitle: '64 × 33.9 mm large A4 pre-cut sticker sheet',
    labelWidthMm: 64,
    labelHeightMm: 33.9,
    columns: 3,
    rowsPerPage: 8,
    horizontalGapMm: 3,
    verticalGapMm: 2,
    marginLeftMm: 6,
    marginTopMm: 6,
    isSheetMode: true,
  },
};

export const DEFAULT_LABEL_PRINT_CONFIG: LabelPrintConfig = {
  preset: 'roll_50x25_2up',
  ...LABEL_PRESETS.roll_50x25_2up,
  barcodeFormat: 'CODE128',
  showShopName: true,
  showProductName: true,
  showSellingPrice: true,
  showMrp: true,
  showSku: true,
  showExpiry: false,
  showGstInclTag: true,
  printerLanguage: 'TSPL2',
  dpi: 203,
  darkness: 10,
};

function sanitizeBarcodeText(raw: string, format: LabelPrintConfig['barcodeFormat']): string {
  const cleaned = (raw || '').trim();
  if (format === 'EAN13') {
    const digits = cleaned.replace(/\D/g, '');
    if (digits.length >= 12) return digits.slice(0, 13);
  }
  return cleaned || '8901010001011';
}

function renderBarcodeToDataUrl(
  code: string,
  format: LabelPrintConfig['barcodeFormat']
): string {
  const canvas = document.createElement('canvas');
  const value = sanitizeBarcodeText(code, format);
  try {
    JsBarcode(canvas, value, {
      format,
      lineColor: '#000000',
      background: '#FFFFFF',
      width: 2,
      height: 52,
      displayValue: true,
      fontSize: 13,
      margin: 4,
      font: 'monospace',
    });
  } catch {
    JsBarcode(canvas, value || '000000', {
      format: 'CODE128',
      lineColor: '#000000',
      background: '#FFFFFF',
      width: 2,
      height: 52,
      displayValue: true,
      fontSize: 13,
      margin: 4,
      font: 'monospace',
    });
  }
  return canvas.toDataURL('image/png');
}

function escapePrinterString(val: string): string {
  return (val || '').replace(/["\\^~]/g, ' ').replace(/[^\x20-\x7E]/g, '').trim();
}

/**
 * Generates raw TSPL2 (TSC / TVS / Rugtek / Xprinter / Godex) or ZPL II (Zebra)
 * printer commands for dedicated thermal barcode label printing machines.
 */
export function generateThermalLabelCommands(
  queue: LabelQueueItem[],
  tenant: Tenant,
  cfg: LabelPrintConfig
): string {
  const dotsPerMm = cfg.dpi === 300 ? 12 : 8;
  const cols = Math.max(1, Math.min(4, cfg.columns));
  const totalRollWidthMm =
    cols * cfg.labelWidthMm + Math.max(0, cols - 1) * cfg.horizontalGapMm + cfg.marginLeftMm * 2;

  // Expand queue into individual stickers so 2-up / 3-up rows pack seamlessly across columns
  const expanded: { product: Product; packedDate?: string }[] = [];
  for (const item of queue) {
    const count = Math.max(0, Math.min(2000, Math.floor(item.copies || 0)));
    for (let i = 0; i < count; i++) {
      expanded.push({ product: item.product, packedDate: item.packedDate });
    }
  }

  if (expanded.length === 0) return '';

  if (cfg.printerLanguage === 'TSPL2') {
    const lines: string[] = [
      `SIZE ${totalRollWidthMm.toFixed(1)} mm, ${cfg.labelHeightMm.toFixed(1)} mm`,
      `GAP ${cfg.verticalGapMm.toFixed(1)} mm, 0 mm`,
      `DENSITY ${Math.max(1, Math.min(15, cfg.darkness))}`,
      'DIRECTION 1',
      'REFERENCE 0,0',
    ];

    for (let rowIdx = 0; rowIdx < expanded.length; rowIdx += cols) {
      lines.push('CLS');
      for (let c = 0; c < cols; c++) {
        const entry = expanded[rowIdx + c];
        if (!entry) break;
        const p = entry.product;
        const xBaseMm = cfg.marginLeftMm + c * (cfg.labelWidthMm + cfg.horizontalGapMm);
        const xDots = Math.round((xBaseMm + 2) * dotsPerMm);
        let yMm = 1.6;

        if (cfg.showShopName) {
          const shop = escapePrinterString(tenant.businessName).slice(0, 22);
          lines.push(`TEXT ${xDots},${Math.round(yMm * dotsPerMm)},"1",0,1,1,"${shop}"`);
          yMm += 3.0;
        }
        if (cfg.showProductName) {
          const pname = escapePrinterString(p.name).slice(0, 24);
          lines.push(`TEXT ${xDots},${Math.round(yMm * dotsPerMm)},"2",0,1,1,"${pname}"`);
          yMm += 3.6;
        }

        const code = escapePrinterString(sanitizeBarcodeText(p.barcode || p.sku, cfg.barcodeFormat));
        const bcType = cfg.barcodeFormat === 'EAN13' ? 'EAN13' : cfg.barcodeFormat === 'CODE39' ? '39' : '128';
        const bcHeightDots = Math.max(28, Math.round(Math.min(11, cfg.labelHeightMm * 0.42) * dotsPerMm));
        lines.push(`BARCODE ${xDots},${Math.round(yMm * dotsPerMm)},"${bcType}",${bcHeightDots},1,0,2,2,"${code}"`);
        yMm += bcHeightDots / dotsPerMm + 3.2;

        const priceParts: string[] = [];
        if (cfg.showMrp && (p.mrp || p.sellingPrice)) {
          priceParts.push(`MRP Rs.${(p.mrp || p.sellingPrice).toFixed(2)}`);
        }
        if (cfg.showSellingPrice) {
          priceParts.push(`Rs.${p.sellingPrice.toFixed(2)}/${p.unit.toUpperCase()}`);
        }
        if (priceParts.length > 0) {
          lines.push(
            `TEXT ${xDots},${Math.round(Math.min(cfg.labelHeightMm - 3.5, yMm) * dotsPerMm)},"2",0,1,1,"${escapePrinterString(priceParts.join(' | '))}"`
          );
        }
      }
      lines.push('PRINT 1,1');
    }

    return lines.join('\r\n') + '\r\n';
  }

  // ZPL II (Zebra ZD220 / GC420 / GK420 / Industrial Label Printers)
  const labelWidthDots = Math.round(totalRollWidthMm * dotsPerMm);
  const labelHeightDots = Math.round(cfg.labelHeightMm * dotsPerMm);
  const blocks: string[] = [];

  for (let rowIdx = 0; rowIdx < expanded.length; rowIdx += cols) {
    const z: string[] = ['^XA', `^PW${labelWidthDots}`, `^LL${labelHeightDots}`, '^LH0,0'];
    for (let c = 0; c < cols; c++) {
      const entry = expanded[rowIdx + c];
      if (!entry) break;
      const p = entry.product;
      const xDots = Math.round((cfg.marginLeftMm + c * (cfg.labelWidthMm + cfg.horizontalGapMm) + 2) * dotsPerMm);
      let yDots = Math.round(1.6 * dotsPerMm);

      if (cfg.showShopName) {
        z.push(`^FO${xDots},${yDots}^A0N,18,18^FD${escapePrinterString(tenant.businessName).slice(0, 24)}^FS`);
        yDots += 22;
      }
      if (cfg.showProductName) {
        z.push(`^FO${xDots},${yDots}^A0N,22,22^FD${escapePrinterString(p.name).slice(0, 24)}^FS`);
        yDots += 26;
      }
      const code = escapePrinterString(sanitizeBarcodeText(p.barcode || p.sku, cfg.barcodeFormat));
      const bcH = Math.max(36, Math.round(cfg.labelHeightMm * 0.36 * dotsPerMm));
      z.push(`^FO${xDots},${yDots}^BY2,2,${bcH}^BCN,${bcH},Y,N,N^FD${code}^FS`);
      yDots += bcH + 24;

      const footerBits: string[] = [];
      if (cfg.showMrp && p.mrp > 0) footerBits.push(`MRP Rs.${p.mrp.toFixed(2)}`);
      if (cfg.showSellingPrice) footerBits.push(`Rate Rs.${p.sellingPrice.toFixed(2)}/${p.unit.toUpperCase()}`);
      if (footerBits.length > 0) {
        z.push(`^FO${xDots},${Math.min(labelHeightDots - 26, yDots)}^A0N,20,20^FD${escapePrinterString(footerBits.join(' '))}^FS`);
      }
    }
    z.push('^PQ1');
    z.push('^XZ');
    blocks.push(z.join('\n'));
  }

  return blocks.join('\n') + '\n';
}

/**
 * Sends raw TSPL2 or ZPL II command bytes directly to a connected USB/Serial dedicated
 * thermal barcode label printing machine via Web Serial API.
 */
export async function sendRawCommandsToSerialLabelPrinter(
  rawCommands: string,
  baudRate = 9600
): Promise<{ ok: boolean; message: string }> {
  const probe = probeBrowserHardwareFeature('serial');
  if (!probe.usable) {
    return {
      ok: false,
      message: `${probe.reason} ${probe.recommendedAlternative || 'You can still use "Print via Label Printer Driver" or "Download PDF / Raw File" below.'}`,
    };
  }
  let port: any = null;
  try {
    port = await (navigator as any).serial.requestPort();
    await port.open({ baudRate });
    const writer = port.writable.getWriter();
    const bytes = new TextEncoder().encode(rawCommands);
    await writer.write(bytes);
    writer.releaseLock();
    await port.close();
    return { ok: true, message: 'Barcode labels sent directly to thermal label printer!' };
  } catch (err) {
    try {
      await port?.close();
    } catch {
      // ignore close error
    }
    const classified = classifyHardwareError('serial', err);
    return {
      ok: false,
      message: `${classified.message}${classified.recommendedAlternative ? ` ${classified.recommendedAlternative}` : ''}`,
    };
  }
}

export function downloadRawLabelFile(commands: string, language: LabelPrinterLanguage, shopName: string) {
  const ext = language === 'ZPL2' ? 'zpl' : 'tspl';
  const blob = new Blob([commands], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bizbill_labels_${shopName.replace(/\s+/g, '_')}.${ext}`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Builds an exact-millimeter PDF sized either to a dedicated thermal label roll (1-up / 2-up / 3-up)
 * OR an A4 sticker sheet, containing all requested copies across all queued products.
 */
export function buildBatchBarcodeLabelsPDF(
  queue: LabelQueueItem[],
  tenant: Tenant,
  cfg: LabelPrintConfig
): jsPDF {
  const expanded: { product: Product; packedDate?: string }[] = [];
  for (const item of queue) {
    const count = Math.max(0, Math.min(2000, Math.floor(item.copies || 0)));
    for (let i = 0; i < count; i++) {
      expanded.push({ product: item.product, packedDate: item.packedDate });
    }
  }

  const cols = Math.max(1, Math.min(6, cfg.columns));
  const rows = cfg.isSheetMode ? Math.max(1, cfg.rowsPerPage) : 1;
  const pageWidthMm = cfg.isSheetMode
    ? 210
    : cols * cfg.labelWidthMm + Math.max(0, cols - 1) * cfg.horizontalGapMm + cfg.marginLeftMm * 2;
  const pageHeightMm = cfg.isSheetMode ? 297 : cfg.labelHeightMm + cfg.marginTopMm * 2;

  const doc = new jsPDF({
    unit: 'mm',
    format: [pageWidthMm, pageHeightMm],
    orientation: pageWidthMm >= pageHeightMm ? 'landscape' : 'portrait',
  });

  // Pre-render each unique product's barcode canvas once for fast batch PDF generation
  const barcodeCache = new Map<string, string>();
  for (const item of queue) {
    if (!barcodeCache.has(item.product.id)) {
      barcodeCache.set(
        item.product.id,
        renderBarcodeToDataUrl(item.product.barcode || item.product.sku, cfg.barcodeFormat)
      );
    }
  }

  const labelsPerPage = cols * rows;
  const compact = cfg.labelHeightMm <= 26;

  expanded.forEach((entry, idx) => {
    const pageIndex = Math.floor(idx / labelsPerPage);
    const slotInPage = idx % labelsPerPage;
    if (idx > 0 && slotInPage === 0) {
      doc.addPage([pageWidthMm, pageHeightMm], pageWidthMm >= pageHeightMm ? 'landscape' : 'portrait');
    }

    const col = slotInPage % cols;
    const row = Math.floor(slotInPage / cols);
    const x = cfg.marginLeftMm + col * (cfg.labelWidthMm + cfg.horizontalGapMm);
    const y = cfg.marginTopMm + row * (cfg.labelHeightMm + cfg.verticalGapMm);
    const w = cfg.labelWidthMm;
    const h = cfg.labelHeightMm;
    const p = entry.product;

    // Subtle cut guide on A4 sheets
    if (cfg.isSheetMode) {
      doc.setDrawColor(225, 228, 232);
      doc.setLineWidth(0.15);
      doc.roundedRect(x, y, w, h, 1, 1);
    }

    let cursorY = y + (compact ? 2.8 : 3.6);
    const centerX = x + w / 2;

    if (cfg.showShopName) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(compact ? 6.2 : 7.5);
      doc.setTextColor(30, 41, 59);
      doc.text(tenant.businessName.slice(0, 26), centerX, cursorY, { align: 'center' });
      cursorY += compact ? 2.4 : 3.2;
    }

    if (cfg.showProductName) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(compact ? 6.8 : 8.5);
      doc.setTextColor(15, 23, 42);
      const maxChars = Math.max(14, Math.floor(w * 0.52));
      doc.text(p.name.slice(0, maxChars), centerX, cursorY, { align: 'center' });
      cursorY += compact ? 1.0 : 1.6;
    }

    // Barcode graphic
    const barcodeUrl = barcodeCache.get(p.id);
    const bottomReserve = (cfg.showSellingPrice || cfg.showMrp ? (compact ? 4.2 : 5.4) : 1.5) +
      (cfg.showSku || cfg.showExpiry ? 2.4 : 0);
    const availH = Math.max(7, y + h - cursorY - bottomReserve);
    const bcW = Math.max(20, w - 4);
    if (barcodeUrl) {
      doc.addImage(barcodeUrl, 'PNG', x + (w - bcW) / 2, cursorY, bcW, availH);
    }

    let footerY = y + h - (cfg.showSku || cfg.showExpiry ? 3.8 : 1.6);

    if (cfg.showSellingPrice || cfg.showMrp) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(compact ? 6.6 : 8.2);
      doc.setTextColor(15, 23, 42);
      const parts: string[] = [];
      if (cfg.showMrp && (p.mrp || p.sellingPrice)) {
        parts.push(`MRP Rs.${(p.mrp || p.sellingPrice).toFixed(2)}`);
      }
      if (cfg.showSellingPrice) {
        parts.push(`Rate Rs.${p.sellingPrice.toFixed(2)}/${p.unit.toUpperCase()}`);
      }
      doc.text(parts.join('  '), centerX, footerY, { align: 'center' });
    }

    if (cfg.showSku || cfg.showExpiry || cfg.showGstInclTag) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(compact ? 5.0 : 6.0);
      doc.setTextColor(100, 116, 139);
      const meta: string[] = [];
      if (cfg.showSku && p.sku) meta.push(`SKU:${p.sku}`);
      if (cfg.showExpiry && p.expiryDate) meta.push(`EXP:${p.expiryDate}`);
      if (cfg.showGstInclTag) meta.push(p.gstInclusive ? 'Incl. of all taxes' : '+GST');
      doc.text(meta.join(' · ').slice(0, 42), centerX, y + h - 1.2, { align: 'center' });
    }

    void pageIndex;
  });

  return doc;
}

export function downloadBatchBarcodeLabelsPDF(
  queue: LabelQueueItem[],
  tenant: Tenant,
  cfg: LabelPrintConfig
) {
  const doc = buildBatchBarcodeLabelsPDF(queue, tenant, cfg);
  const totalCount = queue.reduce((s, q) => s + Math.max(0, Math.floor(q.copies || 0)), 0);
  doc.save(`bizbill_barcode_labels_${totalCount}x.pdf`);
}

export async function printBatchBarcodeLabelsViaDriver(
  queue: LabelQueueItem[],
  tenant: Tenant,
  cfg: LabelPrintConfig
): Promise<PrintHtmlResult> {
  const expanded: { product: Product; packedDate?: string }[] = [];
  for (const item of queue) {
    const count = Math.max(0, Math.min(2000, Math.floor(item.copies || 0)));
    for (let i = 0; i < count; i++) {
      expanded.push({ product: item.product, packedDate: item.packedDate });
    }
  }

  if (expanded.length === 0) {
    return { triggered: false, inEmbeddedFrame: false, error: 'No labels queued to print' };
  }

  const cols = Math.max(1, Math.min(6, cfg.columns));
  const rowsPerPage = cfg.isSheetMode ? Math.max(1, cfg.rowsPerPage) : 1;
  const labelsPerPage = cols * rowsPerPage;

  const pageWidthMm = cfg.isSheetMode
    ? 210
    : cols * cfg.labelWidthMm + Math.max(0, cols - 1) * cfg.horizontalGapMm + cfg.marginLeftMm * 2;
  const pageHeightMm = cfg.isSheetMode ? 297 : cfg.labelHeightMm + cfg.marginTopMm * 2;

  // Render each unique barcode PNG data URL once for crisp vector-sharp multi-label printing
  const barcodeCache = new Map<string, string>();
  for (const item of queue) {
    if (!barcodeCache.has(item.product.id)) {
      barcodeCache.set(
        item.product.id,
        renderBarcodeToDataUrl(item.product.barcode || item.product.sku, cfg.barcodeFormat)
      );
    }
  }

  const compact = cfg.labelHeightMm <= 26;
  const pagesHtml: string[] = [];

  for (let pStart = 0; pStart < expanded.length; pStart += labelsPerPage) {
    const slice = expanded.slice(pStart, pStart + labelsPerPage);
    const stickersHtml = slice
      .map(({ product: p }) => {
        const bcUrl = barcodeCache.get(p.id) || '';
        const priceParts: string[] = [];
        if (cfg.showMrp && (p.mrp || p.sellingPrice)) {
          priceParts.push(`MRP ₹${(p.mrp || p.sellingPrice).toFixed(2)}`);
        }
        if (cfg.showSellingPrice) {
          priceParts.push(`₹${p.sellingPrice.toFixed(2)}/${p.unit.toUpperCase()}`);
        }
        const metaParts: string[] = [];
        if (cfg.showSku && p.sku) metaParts.push(`SKU:${p.sku}`);
        if (cfg.showExpiry && p.expiryDate) metaParts.push(`EXP:${p.expiryDate}`);
        if (cfg.showGstInclTag) metaParts.push(p.gstInclusive ? 'Incl. of all taxes' : '+GST');

        return `
          <div class="sticker">
            ${cfg.showShopName ? `<div class="shop">${escapeHtml(tenant.businessName.slice(0, 28))}</div>` : ''}
            ${cfg.showProductName ? `<div class="pname">${escapeHtml(p.name.slice(0, 32))}</div>` : ''}
            <div class="bc-wrap"><img src="${bcUrl}" alt="${escapeHtml(p.barcode || p.sku)}" /></div>
            ${priceParts.length > 0 ? `<div class="price">${escapeHtml(priceParts.join(' · '))}</div>` : ''}
            ${metaParts.length > 0 ? `<div class="meta">${escapeHtml(metaParts.join(' · '))}</div>` : ''}
          </div>
        `;
      })
      .join('');

    pagesHtml.push(`<div class="label-page">${stickersHtml}</div>`);
  }

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>BizBill Pro Barcode Labels (${expanded.length})</title>
<style>
  @page {
    size: ${pageWidthMm.toFixed(1)}mm ${pageHeightMm.toFixed(1)}mm;
    margin: 0;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${pageWidthMm.toFixed(1)}mm;
    background: #ffffff;
    color: #000000;
    font-family: 'Helvetica Neue', Arial, sans-serif;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .label-page {
    width: ${pageWidthMm.toFixed(1)}mm;
    height: ${pageHeightMm.toFixed(1)}mm;
    padding-left: ${cfg.marginLeftMm.toFixed(1)}mm;
    padding-top: ${cfg.marginTopMm.toFixed(1)}mm;
    display: grid;
    grid-template-columns: repeat(${cols}, ${cfg.labelWidthMm.toFixed(1)}mm);
    grid-auto-rows: ${cfg.labelHeightMm.toFixed(1)}mm;
    column-gap: ${cfg.horizontalGapMm.toFixed(1)}mm;
    row-gap: ${cfg.verticalGapMm.toFixed(1)}mm;
    page-break-after: always;
    break-after: page;
    overflow: hidden;
  }
  .label-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  .sticker {
    width: ${cfg.labelWidthMm.toFixed(1)}mm;
    height: ${cfg.labelHeightMm.toFixed(1)}mm;
    padding: ${compact ? '0.8mm 1.2mm' : '1.4mm 1.8mm'};
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    text-align: center;
    overflow: hidden;
    ${cfg.isSheetMode ? 'border: 0.15mm dashed #cbd5e1; border-radius: 0.8mm;' : ''}
  }
  .shop {
    font-size: ${compact ? '5.8pt' : '7pt'};
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
    line-height: 1.1;
  }
  .pname {
    font-size: ${compact ? '6.6pt' : '8pt'};
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
    line-height: 1.15;
  }
  .bc-wrap {
    flex: 1;
    width: 100%;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .bc-wrap img {
    max-width: 96%;
    max-height: 100%;
    object-fit: contain;
  }
  .price {
    font-size: ${compact ? '6.5pt' : '8pt'};
    font-weight: 700;
    font-family: monospace;
    white-space: nowrap;
    line-height: 1.1;
  }
  .meta {
    font-size: ${compact ? '4.8pt' : '5.8pt'};
    color: #334155;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
    line-height: 1.05;
  }
</style>
</head>
<body>
${pagesHtml.join('\n')}
</body>
</html>`;

  return printHtmlDocument(html);
}
