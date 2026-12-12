/**
 * Real ESC/POS Binary Thermal Receipt Builder for 58mm & 80mm Printers.
 *
 * Generates standard ESC/POS command buffers (Uint8Array) supporting:
 *  - Exact 58mm (32/42 cols, 384 dots) and 80mm (48/64 cols, 576 dots) layouts
 *  - Word wrapping for long item names, addresses, multilingual text and terms without clipping
 *  - Native ESC/POS text plus monochrome raster fallback for unsupported scripts
 *  - Bold, center/left/right alignment, character sizes, print density and line spacing
 *  - Real raster monochrome logo printing (GS v 0) with Floyd-Steinberg dithering
 *  - Real QR code printing (both native ESC/POS GS ( k AND raster bitmap fallback)
 *  - Paper feed and optional auto-cut (GS V 66 0)
 *  - Preserves BizBill Pro's Premium Custom Receipt configuration & GST calculations
 */

import QRCode from 'qrcode';
import JsBarcode from 'jsbarcode';
import { formatDateDisplay, formatQty } from './financial';
import { createReceiptLayoutModel, getReceiptColumnWidths } from './receiptLayout';
import { buildUpiUri } from './receiptPdf';
import {
  SAMPLE_SHOP_LOGO_URL,
  type Invoice,
  type ReceiptConfig,
  type Tenant,
  type ThermalCharSize,
  type ThermalPaperWidth,
  type ThermalPrintDensity,
  type ThermalPrinterConfig,
} from '../types';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export function getPaperColumnWidth(
  paperWidth: ThermalPaperWidth,
  charSize: ThermalCharSize
): number {
  if (paperWidth === '58mm') {
    if (charSize === 'compact') return 42;
    return 32;
  }
  // 80mm
  if (charSize === 'compact') return 64;
  return 48;
}

export function getPaperMaxDots(paperWidth: ThermalPaperWidth): number {
  return paperWidth === '58mm' ? 384 : 576;
}

/**
 * Normalizes text for thermal output while preserving Unicode. Unsupported printer
 * glyphs are raster-rendered by EscPosEncoder.line() instead of being silently dropped.
 */
function toThermalAscii(input: string): string {
  // Preserve Unicode text. ESC/POS native fonts handle supported code pages;
  // unsupported glyphs are rendered as monochrome raster text in line().
  return (input || '')
    .normalize('NFC')
    .replace(/₹/g, 'Rs.')
    .replace(/[·•✦◆◇]/g, '-')
    .replace(/[×]/g, 'x')
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function thermalCharWidth(char: string): number {
  if (/\p{Mark}/u.test(char)) return 0;
  const code = char.codePointAt(0) || 0;
  if (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x1f300 && code <= 0x1faff)
  ) return 2;
  return 1;
}

function thermalTextWidth(text: string): number {
  return Array.from(text).reduce((sum, char) => sum + thermalCharWidth(char), 0);
}

function fitThermalText(text: string, columns: number, align: 'left' | 'right' = 'left'): string {
  const chars = Array.from(toThermalAscii(text));
  let result = '';
  let width = 0;
  if (align === 'left') {
    for (const char of chars) {
      const charWidth = thermalCharWidth(char);
      if (width + charWidth > columns) break;
      result += char;
      width += charWidth;
    }
    return result + ' '.repeat(Math.max(0, columns - width));
  }
  for (let i = chars.length - 1; i >= 0; i--) {
    const charWidth = thermalCharWidth(chars[i]);
    if (width + charWidth > columns) break;
    result = chars[i] + result;
    width += charWidth;
  }
  return ' '.repeat(Math.max(0, columns - width)) + result;
}

function formatRs(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `Rs.${safe.toFixed(2)}`;
}

function formatNum(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return safe.toFixed(2);
}

/**
 * Word-wraps text cleanly to fit within `maxCols` without losing characters or overlapping.
 */
export function wrapText(text: string, maxCols: number): string[] {
  const clean = toThermalAscii(text);
  if (!clean) return [];
  const lines: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const word of clean.split(' ')) {
    const wordWidth = thermalTextWidth(word);
    if (current && currentWidth + 1 + wordWidth > maxCols) {
      lines.push(current);
      current = '';
      currentWidth = 0;
    }
    if (wordWidth <= maxCols) {
      if (current) {
        current += ' ';
        currentWidth += 1;
      }
      current += word;
      currentWidth += wordWidth;
      continue;
    }
    for (const char of Array.from(word)) {
      const charWidth = thermalCharWidth(char);
      if (currentWidth + charWidth > maxCols && current) {
        lines.push(current);
        current = '';
        currentWidth = 0;
      }
      if (charWidth <= maxCols) {
        current += char;
        currentWidth += charWidth;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Formats a left/right justified single line cleanly within `cols`,
 * never overflowing onto a wrapped second line.
 */
export function formatLeftRight(left: string, right: string, cols: number): string {
  const r = toThermalAscii(right);
  const rightWidth = thermalTextWidth(r);
  if (rightWidth >= cols) return fitThermalText(r, cols, 'right');
  const maxLeft = Math.max(1, cols - rightWidth - 1);
  const l = fitThermalText(left, maxLeft, 'left').trimEnd();
  const gap = Math.max(1, cols - thermalTextWidth(l) - rightWidth);
  return `${l}${' '.repeat(gap)}${r}`;
}

export class EscPosEncoder {
  private chunks: number[] = [];
  public readonly cols: number;
  public readonly maxDots: number;
  private activeDensity: ThermalPrintDensity = 'normal';
  private activeBold = false;
  private activeAlign: 'left' | 'center' | 'right' = 'left';
  private activeScaleWidth: 1 | 2 = 1;
  private activeScaleHeight: 1 | 2 = 1;

  constructor(
    public readonly paperWidth: ThermalPaperWidth,
    public readonly charSize: ThermalCharSize,
    private readonly fontMode: 'native_escpos' | 'raster_font' | 'raster_monospace' = 'native_escpos',
    private readonly rasterFontFamily: string = 'DejaVu Sans Mono',
    private readonly rasterLineHeight: number = 1.25
  ) {
    this.cols = getPaperColumnWidth(paperWidth, charSize);
    this.maxDots = getPaperMaxDots(paperWidth);
  }

  raw(...bytes: number[]): this {
    for (const b of bytes) this.chunks.push(b & 0xff);
    return this;
  }

  rawArray(arr: Uint8Array): this {
    for (let i = 0; i < arr.length; i++) this.chunks.push(arr[i]);
    return this;
  }

  initialize(): this {
    // ESC @ (Initialize) + ESC t 0 (PC437 standard codepage)
    return this.raw(ESC, 0x40, ESC, 0x74, 0x00);
  }

  applyDensity(density: ThermalPrintDensity): this {
    this.activeDensity = density;
    // Standard Epson GS ( K density setting (fn 49 / m = 250..255 or 0..6)
    const epsonDensityByte =
      density === 'light'
        ? 0xfd // -3
        : density === 'dark'
        ? 0x02 // +2
        : density === 'extra_dark'
        ? 0x04 // +4
        : 0x00; // normal

    // Generic Chinese/Indian thermal ESC 7 n1 n2 n3 (max heating dots, heating time, heating interval)
    const heatTime =
      density === 'light'
        ? 55
        : density === 'dark'
        ? 110
        : density === 'extra_dark'
        ? 140
        : 80;

    return this.raw(
      GS, 0x28, 0x4b, 0x02, 0x00, 0x31, epsonDensityByte,
      ESC, 0x37, 0x07, heatTime, 0x02
    );
  }

  applyBaseFont(): this {
    this.activeScaleWidth = 1;
    this.activeScaleHeight = 1;
    if (this.charSize === 'compact') {
      // ESC M 1 (Font B - narrow), GS ! 0x00 (normal scale)
      return this.raw(ESC, 0x4d, 0x01, GS, 0x21, 0x00);
    }
    if (this.charSize === 'large') {
      // ESC M 0 (Font A), GS ! 0x01 (double height)
      return this.raw(ESC, 0x4d, 0x00, GS, 0x21, 0x01);
    }
    // Normal: ESC M 0 (Font A), GS ! 0x00 (1x1)
    return this.raw(ESC, 0x4d, 0x00, GS, 0x21, 0x00);
  }

  lineSpacing(dots: number): this {
    const requestedDots = Number.isFinite(dots) ? Math.round(dots) : 30;
    if (this.fontMode !== 'native_escpos') {
      // Raster bitmap rows already advance by their own pixel height. Do not
      // add another full text line after every bitmap's LF.
      return this.raw(ESC, 0x33, Math.max(0, Math.min(120, requestedDots)));
    }
    // Native text needs enough feed for the selected printer font's glyph height.
    const minimumDots = this.charSize === 'large' ? 48 : this.charSize === 'compact' ? 20 : 26;
    const safeDots = Math.max(minimumDots, Math.min(120, requestedDots || 30));
    return this.raw(ESC, 0x33, safeDots);
  }

  align(mode: 'left' | 'center' | 'right'): this {
    this.activeAlign = mode;
    const n = mode === 'center' ? 1 : mode === 'right' ? 2 : 0;
    return this.raw(ESC, 0x61, n);
  }

  bold(on: boolean): this {
    this.activeBold = on;
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }

  scale(widthMult: 1 | 2, heightMult: 1 | 2): this {
    this.activeScaleWidth = widthMult;
    this.activeScaleHeight = heightMult;
    const n = ((widthMult - 1) << 4) | (heightMult - 1);
    return this.raw(GS, 0x21, n);
  }

  private rasterTextLine(text: string): this {
    if (typeof document === 'undefined') return this;
    const baseSize = this.charSize === 'compact' ? 17 : this.charSize === 'large' ? 22 : 19;
    const fontSize = baseSize * this.activeScaleHeight;
    const canvas = document.createElement('canvas');
    canvas.width = this.maxDots;
    const ctx = canvas.getContext('2d');
    if (!ctx) return this;
    const family = this.fontMode === 'raster_monospace'
      ? '"DejaVu Sans Mono", "Noto Sans Kannada", monospace'
      : '"' + this.rasterFontFamily + '", "Noto Sans Kannada", sans-serif';
    ctx.font = (this.activeBold ? '700 ' : '400 ') + fontSize + 'px ' + family;
    const metrics = ctx.measureText(text || ' ');
    const ascent = metrics.actualBoundingBoxAscent || fontSize * 0.8;
    const descent = metrics.actualBoundingBoxDescent || fontSize * 0.2;
    const glyphHeight = ascent + descent;
    const safeLineHeight = Math.max(1, Math.min(1.8, Number(this.rasterLineHeight) || 1.15));
    const verticalPadding = 2;
    const height = Math.max(1, Math.ceil(glyphHeight + verticalPadding * 2), Math.ceil(fontSize * safeLineHeight));
    canvas.height = height;
    // Setting canvas height resets its 2D context, so restore the selected font.
    ctx.font = (this.activeBold ? '700 ' : '400 ') + fontSize + 'px ' + family;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.textAlign = this.activeAlign;
    ctx.textBaseline = 'alphabetic';
    const widthScale = this.activeScaleWidth;
    const x = (this.activeAlign === 'left' ? 4 : this.activeAlign === 'right' ? this.maxDots - 4 : this.maxDots / 2) / widthScale;
    const baselineY = Math.ceil((height - glyphHeight) / 2 + ascent);
    ctx.scale(widthScale, 1);
    ctx.fillText(text, x, baselineY, (this.maxDots - 8) / widthScale);
    return this.rasterImageData(ctx.getImageData(0, 0, canvas.width, canvas.height), this.activeDensity);
  }

  line(text = ''): this {
    const clean = toThermalAscii(text);
    if (!clean) {
      this.raw(LF);
      return this;
    }

    // Raster modes bitmap every printable line, including headers, metadata,
    // totals, payments and footer—not just the item table.
    if (this.fontMode !== 'native_escpos' && typeof document !== 'undefined') {
      return this.rasterTextLine(clean);
    }

    if (/[^\x00-\x7f]/.test(clean)) {
      if (typeof document !== 'undefined') {
        const fontSize = this.charSize === 'compact' ? 18 : this.charSize === 'large' ? 28 : 22;
        const measureCanvas = document.createElement('canvas');
        const measureContext = measureCanvas.getContext('2d');
        if (measureContext) {
          measureContext.font = fontSize + 'px "Noto Sans Kannada", "Noto Sans", monospace';
          const measuredWidth = Math.ceil(measureContext.measureText(clean).width) + 6;
          const scale = Math.min(1, this.maxDots / Math.max(1, measuredWidth));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(8, Math.min(this.maxDots, Math.ceil(measuredWidth * scale)));
          canvas.height = fontSize + 8;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#000000';
            ctx.font = fontSize + 'px "Noto Sans Kannada", "Noto Sans", monospace';
            ctx.textBaseline = 'alphabetic';
            ctx.scale(scale, 1);
            ctx.fillText(clean, 3, fontSize + 1);
            const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
            return this.rasterImageData(image, this.activeDensity);
          }
        }
      }
      const fallback = clean.replace(/[^\\x20-\\x7e]/g, '?');
      for (let i = 0; i < fallback.length; i++) this.chunks.push(fallback.charCodeAt(i) & 0x7f);
      this.chunks.push(LF);
      return this;
    }
    for (let i = 0; i < clean.length; i++) this.chunks.push(clean.charCodeAt(i) & 0x7f);
    this.chunks.push(LF);
    return this;
  }


  wrapped(text: string, maxColsOverride?: number): this {
    const lines = wrapText(text, maxColsOverride || this.cols);
    for (const l of lines) this.line(l);
    return this;
  }

  leftRight(left: string, right: string): this {
    return this.line(formatLeftRight(left, right, this.cols));
  }

  rule(style: ReceiptConfig['borderArtwork'] | 'single' | 'double' = 'dashed'): this {
    if (style === 'none') return this;

    // Encode a solid separator directly as ESC/POS raster bytes. This avoids
    // browser ImageData dependencies and prevents character-based broken lines.
    const widthBytes = Math.ceil(this.maxDots / 8);
    const isDouble = style === 'double-line' || style === 'double';
    const height = isDouble ? 7 : 3;
    const raster = new Uint8Array(widthBytes * height);
    const solidRows = isDouble ? [0, 1, 5, 6] : [0, 1, 2];

    for (const y of solidRows) {
      raster.fill(0xff, y * widthBytes, (y + 1) * widthBytes);
    }

    // GS v 0, normal-density raster bit image. Both supported paper widths
    // are multiples of 8 dots (384 / 576), so no partial trailing byte exists.
    this.raw(
      GS,
      0x76,
      0x30,
      0x00,
      widthBytes & 0xff,
      (widthBytes >> 8) & 0xff,
      height & 0xff,
      (height >> 8) & 0xff
    );
    this.rawArray(raster);
    this.raw(LF);
    return this;
  }

  /**
   * Encodes an RGBA ImageData into ESC/POS GS v 0 monochrome raster bitmap with Floyd-Steinberg dithering.
   */
  rasterImageData(imageData: ImageData, density: ThermalPrintDensity): this {
    const { width, height, data } = imageData;
    const widthBytes = Math.ceil(width / 8);

    // Grayscale luminance buffer (white background compositing for transparent PNG logos)
    const lum = new Float32Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const a = data[i * 4 + 3] / 255;
      const compR = r * a + 255 * (1 - a);
      const compG = g * a + 255 * (1 - a);
      const compB = b * a + 255 * (1 - a);
      lum[i] = 0.299 * compR + 0.587 * compG + 0.114 * compB;
    }

    const threshold =
      density === 'light' ? 115 : density === 'dark' ? 160 : density === 'extra_dark' ? 185 : 140;

    // Floyd-Steinberg error diffusion for clean logo halftone on thermal paper
    const raster = new Uint8Array(widthBytes * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const oldPixel = lum[idx];
        const isBlack = oldPixel < threshold;
        const newPixel = isBlack ? 0 : 255;
        const err = oldPixel - newPixel;

        if (isBlack) {
          const byteIdx = y * widthBytes + (x >> 3);
          raster[byteIdx] |= 0x80 >> (x & 7);
        }

        if (x + 1 < width) lum[idx + 1] += (err * 7) / 16;
        if (y + 1 < height) {
          if (x > 0) lum[idx + width - 1] += (err * 3) / 16;
          lum[idx + width] += (err * 5) / 16;
          if (x + 1 < width) lum[idx + width + 1] += (err * 1) / 16;
        }
      }
    }

    // GS v 0 m xL xH yL yH d1...dk
    this.raw(
      GS,
      0x76,
      0x30,
      0x00,
      widthBytes & 0xff,
      (widthBytes >> 8) & 0xff,
      height & 0xff,
      (height >> 8) & 0xff
    );
    this.rawArray(raster);
    this.raw(LF);
    return this;
  }

  /**
   * Native ESC/POS QR Code (GS ( k, Model 2, EC Level M).
   */
  qrCodeNative(content: string): this {
    const payload = new TextEncoder().encode(content);
    const storeLen = payload.length + 3;
    const pL = storeLen & 0xff;
    const pH = (storeLen >> 8) & 0xff;
    const moduleSize = this.paperWidth === '58mm' ? 5 : 6;

    this.align('center');
    // Select QR Model 2
    this.raw(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
    // Set module size
    this.raw(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, moduleSize);
    // Set error correction level M (49)
    this.raw(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);
    // Store data in symbol storage area
    this.raw(GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30);
    this.rawArray(payload);
    // Print QR symbol
    this.raw(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
    this.raw(LF);
    return this;
  }

  feed(lines = 4): this {
    const safe = Math.max(1, Math.min(12, Math.floor(lines)));
    return this.raw(ESC, 0x64, safe);
  }

  cut(partial = true): this {
    // GS V 66 0 (Feed and partial cut — safest universal cut command)
    return this.raw(GS, 0x56, partial ? 66 : 65, 0x00);
  }

  toBytes(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

async function loadImageToMonochromeImageData(
  src: string,
  targetWidthPx: number,
  maxDots: number,
  targetHeightPx?: number
): Promise<ImageData | null> {
  if (typeof document === 'undefined' || !src) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timeout = setTimeout(() => resolve(null), 2500);
    img.onload = () => {
      clearTimeout(timeout);
      try {
        const clampedW = Math.max(8, Math.min(maxDots, Math.floor(targetWidthPx / 8) * 8));
        const naturalRatio = img.height / Math.max(1, img.width);
        const targetH = targetHeightPx
          ? Math.max(8, Math.min(480, Math.round(targetHeightPx)))
          : Math.max(24, Math.min(240, Math.round(clampedW * naturalRatio)));
        const canvas = document.createElement('canvas');
        canvas.width = clampedW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, clampedW, targetH);
        // Match CSS object-fit: contain used by the receipt preview.
        const fitScale = Math.min(clampedW / img.width, targetH / img.height);
        const drawW = Math.max(1, Math.round(img.width * fitScale));
        const drawH = Math.max(1, Math.round(img.height * fitScale));
        ctx.drawImage(img, Math.floor((clampedW - drawW) / 2), Math.floor((targetH - drawH) / 2), drawW, drawH);
        resolve(ctx.getImageData(0, 0, clampedW, targetH));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timeout);
      resolve(null);
    };
    img.src = src;
  });
}

function renderMonogramLogoImageData(text: string, widthPx: number, heightPx: number, maxDots: number): ImageData | null {
  if (typeof document === 'undefined') return null;
  const width = Math.max(8, Math.min(maxDots, Math.floor(widthPx / 8) * 8));
  const height = Math.max(8, Math.min(480, Math.round(heightPx)));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000000';
  const inset = Math.max(2, Math.round(Math.min(width, height) * 0.04));
  ctx.beginPath();
  ctx.roundRect(inset, inset, width - inset * 2, height - inset * 2, Math.min(12, height * 0.12));
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold ${Math.max(8, Math.round(height * 0.4))}px monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText((text || 'BP').slice(0, 4).toUpperCase(), width / 2, height / 2 + 1, width - inset * 4);
  return ctx.getImageData(0, 0, width, height);
}

async function renderInvoiceBarcodeImageData(
  invoiceNumber: string,
  maxDots: number
): Promise<ImageData | null> {
  if (typeof document === 'undefined' || !invoiceNumber.trim()) return null;
  try {
    const source = document.createElement('canvas');
    JsBarcode(source, invoiceNumber.trim(), {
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
    const targetWidth = Math.min(maxDots - 24, source.width);
    if (targetWidth < 80) return null;
    const targetHeight = Math.max(1, Math.round(source.height * (targetWidth / source.width)));
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
    return ctx.getImageData(0, 0, targetWidth, targetHeight);
  } catch {
    // An invalid/unsupported invoice number must never prevent bill printing.
    return null;
  }
}

async function renderQrRasterImageData(
  content: string,
  paperWidth: ThermalPaperWidth
): Promise<ImageData | null> {
  if (typeof document === 'undefined') return null;
  try {
    const qrSize = paperWidth === '58mm' ? 200 : 240; // multiple of 8
    const canvas = document.createElement('canvas');
    await QRCode.toCanvas(canvas, content, {
      width: qrSize,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' },
    });
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
}

/**
 * Render the complete 80mm item table as one monochrome bitmap.
 * A single raster block keeps every vertical rule physically continuous
 * across row boundaries (text '|' glyphs were broken by line-feed spacing).
 */
function render80mmItemTableImageData(
  items: Array<{ name: string; quantity: string; mrp: number; rate: number; amount: number; metadata: string[] }>,
  columns: ReturnType<typeof getReceiptColumnWidths>,
  charSize: ThermalCharSize,
  maxDots: number,
  boldItemDetails: boolean,
  rasterFontFamily: string = 'DejaVu Sans Mono',
  showHorizontalLines: boolean = true,
  showVerticalLines: boolean = true
): ImageData | null {
  if (typeof document === 'undefined') return null;
  const cell = maxDots / columns.total;
  const fontPx = charSize === 'compact' ? 18 : 22;
  const rowH = charSize === 'compact' ? 26 : 32;
  const nameRows = items.map((item) => wrapText(item.name, columns.item));
  // GST/HSN/discount metadata belongs under the item name, never in the serial-number column.
  const metadataRows = items.map((item) => item.metadata.length
    ? wrapText(item.metadata.join(' | '), columns.item)
    : []);
  const contentRows = items.reduce((sum, item, i) =>
    sum + Math.max(1, nameRows[i].length) + metadataRows[i].length, 0);
  const height = 4 + rowH * (1 + contentRows) + 4;
  const canvas = document.createElement('canvas');
  canvas.width = maxDots;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, maxDots, height);
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'middle';

  const widths = [columns.serial, columns.item, columns.qty, columns.mrp, columns.rate, columns.amount];
  const starts: number[] = [];
  let cursor = 0;
  widths.forEach((width, i) => {
    starts.push(cursor * cell);
    cursor += width + (i < widths.length - 1 ? 1 : 0);
  });
  const drawCell = (value: string, col: number, y: number, align: 'left' | 'right' = 'left', bold = false, size = fontPx) => {
    const x = starts[col];
    const w = widths[col] * cell;
    ctx.font = (bold ? '900 ' : '400 ') + size + 'px "' + rasterFontFamily + '", monospace';
    ctx.textAlign = align;
    ctx.fillText(value, align === 'right' ? x + w - 3 : x + 3, y, Math.max(1, w - 6));
  };

  const line = (y: number, thickness: number) => {
    ctx.fillRect(0, y, maxDots, thickness);
  };
  if (showHorizontalLines) line(0, 3);
  const headers = ['NO.', 'ITEM', 'QTY', 'MRP', 'RATE', 'AMOUNT'];
  headers.forEach((value, i) => drawCell(value, i, 3 + rowH / 2, i === 1 ? 'left' : 'right', true));
  if (showHorizontalLines) line(3 + rowH, 3);

  let y = 3 + rowH;
  items.forEach((item, index) => {
    const lines = nameRows[index].length ? nameRows[index] : [''];
    lines.forEach((nameLine, lineIndex) => {
      const mid = y + rowH / 2;
      if (lineIndex === 0) {
        drawCell(String(index + 1), 0, mid, 'right', true);
        drawCell(nameLine, 1, mid, 'left', boldItemDetails);
        drawCell(item.quantity, 2, mid, 'right', boldItemDetails);
        drawCell(formatNum(item.mrp), 3, mid, 'right', boldItemDetails);
        drawCell(formatNum(item.rate), 4, mid, 'right', boldItemDetails);
        drawCell(formatNum(item.amount), 5, mid, 'right', boldItemDetails);
      } else {
        drawCell(nameLine, 1, mid, 'left');
      }
      y += rowH;
    });
    metadataRows[index].forEach((metadataLine) => {
      drawCell(metadataLine, 1, y + rowH / 2, 'left', boldItemDetails, fontPx - 2);
      y += rowH;
    });
    if (showHorizontalLines) line(y, 2);
  });

  // Draw heavier rules last so the approved full-width grid remains continuous.
  let boundaryCells = columns.serial;
  const boundaries = [(boundaryCells + 0.5) * cell];
  for (const width of [columns.item, columns.qty, columns.mrp, columns.rate]) {
    boundaryCells += 1 + width;
    boundaries.push((boundaryCells + 0.5) * cell);
  }
  if (showVerticalLines) boundaries.forEach((x, i) => {
    const thickness = i === 0 ? 4 : 2;
    ctx.fillRect(Math.round(x) - Math.floor(thickness / 2), 0, thickness, y + 3);
  });
  if (showHorizontalLines) line(y + 3, 3);
  return ctx.getImageData(0, 0, maxDots, y + 6);
}


/**
 * Full-width 80mm GRAND TOTAL row. Raster text gives the amount a true
 * right edge independent of printer character-width/scale quirks.
 */
function render80mmGrandTotalImageData(label: string, amount: string, maxDots: number, rasterFontFamily: string = 'DejaVu Sans Mono'): ImageData | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = maxDots;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, maxDots, canvas.height);
  ctx.fillStyle = '#000000';
  ctx.font = '900 30px "' + rasterFontFamily + '", monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  // Keep the label and amount together as one right-aligned total block.
  ctx.fillText(`${label}  ${amount}`, maxDots - 5, 24, maxDots - 10);
  return ctx.getImageData(0, 0, maxDots, canvas.height);
}

/**
 * Render a monochrome receipt stamp as bitmap artwork so it prints consistently
 * across native ESC/POS fonts and printer code pages.
 */
function renderReceiptStampImageData(label: string, maxDots: number): ImageData | null {
  if (typeof document === 'undefined' || !label) return null;
  const canvas = document.createElement('canvas');
  canvas.width = maxDots;
  canvas.height = 62;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, maxDots, canvas.height);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 5, maxDots - 16, 52);
  const text = label.toUpperCase();
  const fontSize = Math.max(14, Math.min(34, Math.floor((maxDots - 36) / Math.max(3, text.length) * 1.45)));
  ctx.fillStyle = '#000000';
  ctx.font = `900 ${fontSize}px "DejaVu Sans Mono", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, maxDots / 2, 31, maxDots - 30);
  return ctx.getImageData(0, 0, maxDots, canvas.height);
}

/**
 * Builds the complete ESC/POS binary buffer for an actual BizBill Pro Invoice.
 */
export async function buildInvoiceEscPosBytes(
  invoice: Invoice,
  tenant: Tenant,
  printerCfg: ThermalPrinterConfig,
  receiptCfgOverride?: ReceiptConfig
): Promise<Uint8Array> {
  const cfg = receiptCfgOverride || tenant.receiptConfig;
  const layout = createReceiptLayoutModel(invoice, tenant, cfg, printerCfg.paperWidth);
  const rasterFontFamily = printerCfg.printFontMode === 'raster_font'
    ? printerCfg.rasterFontFamily || 'DejaVu Sans Mono'
    : 'DejaVu Sans Mono';
  const enc = new EscPosEncoder(
    printerCfg.paperWidth,
    printerCfg.characterSize,
    printerCfg.printFontMode || 'native_escpos',
    rasterFontFamily,
    Math.max(1.15, Math.min(1.8, Number(printerCfg.rasterLineHeight) || 1.25))
  );
  const is58 = printerCfg.paperWidth === '58mm';

  enc.initialize().applyDensity(printerCfg.printDensity).applyBaseFont().lineSpacing(
    printerCfg.printFontMode === 'native_escpos' ? (printerCfg.lineSpacingDots || 30) : 0
  );

  // 1. Optional Shop Logo Raster Bitmap
  if (layout.header.showLogo && printerCfg.printLogoRaster) {
    let logoImg: ImageData | null = null;
    // ReceiptPreview uses the same 3:2 printable-dot ratio for both paper widths.
    // Convert its configured artwork width to the printer's actual dot width.
    const previewWidthPx = is58 ? (340 * 384) / 576 : 340;
    const targetPx = Math.min(
      enc.maxDots - 32,
      Math.max(48, Math.round(layout.header.logoWidthPx * (enc.maxDots / previewWidthPx)))
    );
    if (layout.header.logoMode === 'text_monogram') {
      const previewWidthPx = is58 ? (340 * 384) / 576 : 340;
      const dotScale = enc.maxDots / previewWidthPx;
      logoImg = renderMonogramLogoImageData(
        layout.header.logoMonogramText || tenant.businessName.slice(0, 2),
        layout.header.logoWidthPx * dotScale,
        layout.header.logoHeightPx * dotScale,
        enc.maxDots
      );
    } else {
      const src =
        layout.header.logoMode === 'uploaded_png' && layout.header.logoDataUrl
          ? layout.header.logoDataUrl
          : SAMPLE_SHOP_LOGO_URL;
      logoImg = await loadImageToMonochromeImageData(
        src,
        targetPx,
        enc.maxDots,
        layout.header.logoHeightPx * (enc.maxDots / previewWidthPx)
      );
    }
    if (logoImg) {
      enc.align(
        layout.header.logoPlacement === 'top-left'
          ? 'left'
          : layout.header.logoPlacement === 'top-right'
          ? 'right'
          : 'center'
      );
      enc.rasterImageData(logoImg, printerCfg.printDensity);
    }
  }

  const extraArtwork = async () => {
    if (!layout.artwork.dataUrl) return null;
    const previewWidthPx = is58 ? (340 * 384) / 576 : 340;
    const targetWidth = Math.min(
      enc.maxDots - 24,
      Math.max(40, Math.round((layout.artwork.widthPx || 56) * (enc.maxDots / previewWidthPx)))
    );
    return loadImageToMonochromeImageData(layout.artwork.dataUrl, targetWidth, enc.maxDots);
  };

  if (layout.artwork.placement === 'header-right') {
    const artwork = await extraArtwork();
    if (artwork) enc.align('right').rasterImageData(artwork, printerCfg.printDensity);
  }

  // 2. Header Block (Invoice Title, Business Name, Tagline, Address, Phone, GSTIN)
  // Re-assert ESC/POS center alignment for every shop-detail line. Some printer
  // firmware resets alignment after raster/logo and font-size commands.
  const centeredLines = (text: string) => {
    for (const wrappedLine of wrapText(text, enc.cols)) {
      enc.align('center').line(wrappedLine);
    }
  };
  if (layout.header.invoiceTitle) {
    enc.align('center').bold(true).line(cfg.headerUppercase ? layout.header.invoiceTitle.toUpperCase() : layout.header.invoiceTitle).bold(false);
  }

  const shopName = cfg.headerUppercase
    ? layout.header.businessName.toUpperCase()
    : layout.header.businessName;
  enc.align('center').bold(cfg.headerBold !== false);
  // Keep the shop name centered while allowing a long name to wrap safely.
  if (shopName.length <= Math.floor(enc.cols / 2)) {
    enc.align('center').scale(2, 2).line(shopName);
  } else {
    enc.align('center').scale(1, 2);
    centeredLines(shopName);
  }
  enc.applyBaseFont().bold(false);

  if (layout.header.tagline) centeredLines(layout.header.tagline);
  if (layout.header.address) centeredLines(layout.header.address);
  if (layout.header.phone) centeredLines(`Ph: ${layout.header.phone}`);
  if (layout.header.gstin) {
    enc.align('center').bold(true);
    centeredLines(`GSTIN: ${layout.header.gstin}`);
    enc.bold(false);
  }
  if (layout.header.promoBanner) {
    enc.rule('single').bold(true).wrapped(layout.header.promoBanner).bold(false);
  }

  enc.align('left').rule(layout.artwork.border);

  // 3. Invoice Meta & Customer Details
  const billLabel = `Bill: ${layout.invoiceMeta.number}`;
  const billDate = layout.invoiceMeta.date || '';
  const billTime = layout.invoiceMeta.time || '';
  const billDateTime = [billDate, billTime].filter(Boolean).join(' ');
  // Keep the date/time on the right. If the bill label leaves insufficient room,
  // place the date and time on separate right-aligned lines instead of squeezing them.
  if (thermalTextWidth(billLabel) + thermalTextWidth(billDateTime) + 1 <= enc.cols) {
    enc.bold(true).leftRight(billLabel, billDateTime).bold(false);
  } else {
    enc.bold(true).line(billLabel).bold(false);
    if (billDate) enc.align('right').line(billDate);
    if (billTime) enc.align('right').line(billTime);
    enc.align('left');
  }
  if (layout.invoiceMeta.customerName) enc.wrapped(`Cust: ${layout.invoiceMeta.customerName}`);
  if (layout.invoiceMeta.customerPhone) enc.line(`Phone: ${layout.invoiceMeta.customerPhone}`);
  if (layout.invoiceMeta.customerGstin) enc.line(`Cust GSTIN: ${layout.invoiceMeta.customerGstin}`);
  if (layout.invoiceMeta.cashierName) enc.leftRight('Cashier:', layout.invoiceMeta.cashierName);

  enc.rule('single');

  // 4. Itemized Table (Tailored cleanly for 58mm vs 80mm so zero clipping/overlapping ever happens)
  if (is58) {
    enc.bold(true).leftRight('ITEM / QTY x RATE', 'AMOUNT').bold(false);
    enc.rule('single');
    for (const [index, item] of layout.items.entries()) {
      // 58mm keeps the compact two-line row, with the serial number prefixed
      // to the item name so the narrow paper remains readable.
      enc.bold(true).wrapped(`${index + 1}. ${item.name}`).bold(false);
      const qtyRate = `${item.quantity} x ${formatNum(item.rate)}/${item.unit}`;
      enc.bold(printerCfg.boldItemDetails !== false).leftRight(` ${qtyRate}`, formatNum(item.amount)).bold(false);
      if (item.metadata.length > 0) enc.bold(printerCfg.boldItemDetails !== false).wrapped(` ${item.metadata.join(' | ')}`).bold(false);
    }
  } else {
    // 80mm wide format (48 or 64 cols)
    const tableCols = getReceiptColumnWidths(printerCfg.paperWidth, printerCfg.characterSize);
    const serialCol = tableCols.serial;
    const amtCol = tableCols.amount;
    const rateCol = tableCols.rate;
    const mrpCol = tableCols.mrp;
    const qtyCol = tableCols.qty;
    const nameCol = tableCols.item;

    const tableImage = render80mmItemTableImageData(
      layout.items,
      tableCols,
      printerCfg.characterSize,
      enc.maxDots,
      printerCfg.boldItemDetails !== false,
      rasterFontFamily,
      cfg.showItemHorizontalLines !== false,
      cfg.showItemVerticalLines !== false
    );
    if (tableImage) {
      enc.align('left').rasterImageData(tableImage, printerCfg.printDensity);
    } else {
      // Safe fallback: retain a readable text table if canvas rendering is unavailable.
      const showHorizontalLines = cfg.showItemHorizontalLines !== false;
      const showVerticalLines = cfg.showItemVerticalLines !== false;
      const row = (serial: string, name: string, qty: string, mrp: string, rate: string, amount: string) => {
        const values = [fitThermalText(serial, serialCol, 'right'), fitThermalText(name, nameCol), fitThermalText(qty, qtyCol, 'right'), fitThermalText(mrp, mrpCol, 'right'), fitThermalText(rate, rateCol, 'right'), fitThermalText(amount, amtCol, 'right')];
        return values.join(showVerticalLines ? '|' : ' ');
      };
      enc.bold(true).line(row('NO.', 'ITEM', 'QTY', 'MRP', 'RATE', 'AMOUNT')).bold(false);
      if (showHorizontalLines) enc.rule('single');
      for (const [index, item] of layout.items.entries()) {
        enc.line(row(String(index + 1), item.name, item.quantity, formatNum(item.mrp), formatNum(item.rate), formatNum(item.amount)));
        if (showHorizontalLines) enc.rule('single');
      }
    }
  }
  if (cfg.showItemHorizontalLines !== false) enc.rule('single');

  // 5. Totals, Discounts & GST Breakup
  for (const total of layout.totals) {
    const amount = total.amount < 0 ? `-${formatRs(Math.abs(total.amount))}` : formatRs(total.amount);
    enc.leftRight(total.label, amount);
  }

  enc.rule('double');
  const grandTotalText = formatRs(layout.grandTotal);
  if (!is58) {
    const grandTotalImage = render80mmGrandTotalImageData('GRAND TOTAL', grandTotalText, enc.maxDots, rasterFontFamily);
    if (grandTotalImage) {
      enc.align('left').rasterImageData(grandTotalImage, printerCfg.printDensity);
    } else {
      enc.bold(true).leftRight('GRAND TOTAL', grandTotalText).bold(false);
    }
  } else {
    enc.bold(true).scale(1, 2).leftRight('GRAND TOTAL', grandTotalText);
    enc.applyBaseFont().bold(false);
  }
  if (layout.artwork.placement === 'beside-total') {
    const artwork = await extraArtwork();
    if (artwork) enc.align('right').rasterImageData(artwork, printerCfg.printDensity).align('left');
  }
  enc.rule('double');

  // 6. Payment Method & Split Breakdown
  for (const payment of layout.payments) {
    const line = payment.amount < 0 ? `-${formatRs(Math.abs(payment.amount))}` : formatRs(payment.amount);
    if (payment.emphasized) enc.bold(true).leftRight(payment.label, line).bold(false);
    else enc.leftRight(payment.label, line);
  }

  if (layout.savings > 0) {
    enc.align('center').bold(true).line(`You Saved ${formatRs(layout.savings)} on MRP!`).bold(false).align('left');
  }

  // 7. UPI QR Code (when UPI is selected or UPI split/balance QR is enabled)
  if (layout.upi.visible) {
    const upiUri = buildUpiUri(
      layout.upi.id,
      layout.upi.merchantName,
      layout.upi.amount,
      layout.invoiceMeta.number
    );
    enc.rule('single').align('center').bold(true).line(`Scan UPI QR - ${formatRs(layout.upi.amount)}`).bold(false);

    if (printerCfg.qrMode === 'raster_bitmap') {
      const qrImg = await renderQrRasterImageData(upiUri, printerCfg.paperWidth);
      if (qrImg) {
        enc.rasterImageData(qrImg, printerCfg.printDensity);
      } else {
        enc.qrCodeNative(upiUri);
      }
    } else {
      enc.qrCodeNative(upiUri);
    }
    enc.line(layout.upi.id).align('left');
  }

  // 8. Signature Box
  if (layout.signature.visible) {
    enc.line('').line('').align('right').line('____________________').line(layout.signature.label).align('left');
  }

  if (layout.note) enc.rule('single').align('left').wrapped(`Note: ${layout.note}`);

  // 9. Footer artwork and separator are emitted before the final barcode.
  if (layout.artwork.placement === 'footer') {
    const artwork = await extraArtwork();
    if (artwork) enc.align('center').rasterImageData(artwork, printerCfg.printDensity).align('left');
  }
  enc.rule(layout.artwork.border);

  // Barcode is the final bill element immediately before footer text.
  const invoiceBarcode = await renderInvoiceBarcodeImageData(invoice.invoiceNumber, enc.maxDots);
  if (invoiceBarcode) enc.align('center').rasterImageData(invoiceBarcode, printerCfg.printDensity).align('left');

  // 10. Footer (Thank you, Exchange/Terms, Footer Note)
  enc.align('center');
  if (layout.footer.thankYou) enc.bold(true).wrapped(layout.footer.thankYou).bold(false);
  if (layout.footer.terms) enc.wrapped(layout.footer.terms);
  if (layout.footer.note) enc.line(layout.footer.note);

  // PAID/custom stamp is the final receipt artwork, after barcode and footer.
  if (layout.stampLabel) {
    const stamp = renderReceiptStampImageData(layout.stampLabel, enc.maxDots);
    if (stamp) enc.feed(1).align('center').rasterImageData(stamp, printerCfg.printDensity).align('left');
    else enc.align('center').bold(true).line(`[ ${layout.stampLabel.toUpperCase()} ]`).bold(false).align('left');
  }

  enc.raw(ESC, 0x32);
  enc.feed(printerCfg.feedLinesAfter || 4);
  const cutMode = printerCfg.cutMode || (printerCfg.autoCut ? 'partial' : 'none');
  if (cutMode !== 'none' && printerCfg.autoCut !== false) {
    enc.cut(cutMode === 'partial');
  }

  return enc.toBytes();
}

/**
 * Builds a comprehensive physical Test Receipt with sample items, totals, alignment checks, and a real QR code.
 */
export async function buildTestReceiptEscPosBytes(
  tenant: Tenant,
  printerCfg: ThermalPrinterConfig,
  connectedPrinterName: string
): Promise<Uint8Array> {
  const rasterFontFamily = printerCfg.printFontMode === 'raster_font'
    ? printerCfg.rasterFontFamily || 'DejaVu Sans Mono'
    : 'DejaVu Sans Mono';
  const enc = new EscPosEncoder(
    printerCfg.paperWidth,
    printerCfg.characterSize,
    printerCfg.printFontMode || 'native_escpos',
    rasterFontFamily
  );
  const nowStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  enc.initialize().applyDensity(printerCfg.printDensity).applyBaseFont().lineSpacing(
    printerCfg.printFontMode === 'native_escpos' ? (printerCfg.lineSpacingDots || 30) : 0
  );
  enc.align('center').bold(true).scale(1, 2).line('BIZBILL PRO TEST PRINT').applyBaseFont().bold(false);
  enc.wrapped(tenant.businessName || 'BizBill Pro Store');
  enc.rule('double').align('left');

  enc.leftRight('Printer:', connectedPrinterName || 'Thermal Printer');
  enc.leftRight('Paper Width:', `${printerCfg.paperWidth} (${enc.cols} cols)`);
  enc.leftRight('Density:', printerCfg.printDensity.toUpperCase());
  enc.leftRight('Char Size:', printerCfg.characterSize.toUpperCase());
  enc.leftRight('Line Spacing:', `${printerCfg.lineSpacingDots || 30} dots`);
  enc.leftRight('Auto-Cut:', printerCfg.autoCut ? (printerCfg.cutMode || 'partial').toUpperCase() : 'DISABLED');
  enc.leftRight('Timestamp:', nowStr);
  enc.rule('single');

  // Alignment check
  enc.align('left').line('LEFT ALIGN CHECK');
  enc.line('Kannada text check: ಕನ್ನಡ ಮುದ್ರಣ');
  enc.align('center').bold(true).line('CENTER BOLD CHECK').bold(false);
  enc.align('right').line('RIGHT ALIGN CHECK');
  enc.align('left').rule('single');

  // Sample items & totals check
  enc.bold(true).leftRight('SAMPLE ITEM', 'AMOUNT').bold(false);
  enc.wrapped('Sona Masoori Premium Aged Rice (1.250 KG x 60.00)');
  enc.leftRight('  1.250 KG x Rs.60.00', 'Rs.75.00');
  enc.wrapped('Organic Unpolished Toor Dal 500g');
  enc.leftRight('  0.500 KG x Rs.148.00', 'Rs.74.00');
  enc.rule('single');
  enc.leftRight('Taxable Value', 'Rs.141.90');
  enc.leftRight('CGST + SGST (5%)', 'Rs.7.10');
  enc.rule('double');
  enc.bold(true).scale(1, 2).leftRight('TEST TOTAL', 'Rs.149.00').applyBaseFont().bold(false);
  enc.rule('double');

  // Real QR test
  const qrPayload = tenant.upiId
    ? buildUpiUri(tenant.upiId, tenant.upiMerchantName || tenant.businessName, 1, 'BIZBILL-TEST')
    : `BIZBILL-PRO-TEST|${tenant.businessName}|${printerCfg.paperWidth}|${Date.now()}`;

  enc.align('center').line('QR Code Hardware Verification:');
  if (printerCfg.qrMode === 'raster_bitmap') {
    const img = await renderQrRasterImageData(qrPayload, printerCfg.paperWidth);
    if (img) enc.rasterImageData(img, printerCfg.printDensity);
    else enc.qrCodeNative(qrPayload);
  } else {
    enc.qrCodeNative(qrPayload);
  }

  enc.bold(true).line('Thermal Printer Hardware OK').bold(false);
  enc.wrapped('If text, alignment, totals, and QR above are crisp, your printer is ready for live billing.');
  enc.raw(ESC, 0x32);
  enc.feed(printerCfg.feedLinesAfter || 4);
  const testCutMode = printerCfg.cutMode || (printerCfg.autoCut ? 'partial' : 'none');
  if (printerCfg.autoCut && testCutMode !== 'none') {
    enc.cut(testCutMode === 'partial');
  }

  return enc.toBytes();
}

/**
 * Generates an exact column-width plain-text preview of how the 58mm or 80mm ESC/POS layout
 * wraps lines and aligns columns (useful for inspecting 58mm vs 80mm wrapping before printing).
 */
export function buildEscPosLayoutPreviewText(
  invoice: Invoice,
  tenant: Tenant,
  printerCfg: ThermalPrinterConfig,
  receiptCfgOverride?: ReceiptConfig
): string {
  const cfg = receiptCfgOverride || tenant.receiptConfig;
  const cols = getPaperColumnWidth(printerCfg.paperWidth, printerCfg.characterSize);
  const is58 = printerCfg.paperWidth === '58mm';
  const lines: string[] = [];

  const center = (s: string) => {
    const clean = fitThermalText(s, cols, 'left').trimEnd();
    const leftPad = Math.max(0, Math.floor((cols - thermalTextWidth(clean)) / 2));
    return `${' '.repeat(leftPad)}${clean}`;
  };

  if (cfg.invoiceTitle) lines.push(center(cfg.invoiceTitle.toUpperCase()));
  lines.push(center(tenant.businessName.toUpperCase()));
  if (tenant.address) wrapText(tenant.address, cols).forEach((l) => lines.push(center(l)));
  if (cfg.showGstin && tenant.gstin) lines.push(center(`GSTIN: ${tenant.gstin}`));
  lines.push('-'.repeat(cols));
  lines.push(
    formatLeftRight(
      `Bill: ${invoice.invoiceNumber}`,
      formatDateDisplay(invoice.date, tenant.regionalConfig?.dateFormat),
      cols
    )
  );
  if (cfg.showCustomerDetails) {
    lines.push(...wrapText(`Cust: ${invoice.customerName || 'Walk-in Customer'}`, cols));
    if (invoice.customerPhone) lines.push(`Phone: ${invoice.customerPhone}`);
  }
  lines.push('-'.repeat(cols));

  for (const item of invoice.items) {
    if (is58) {
      lines.push(...wrapText(item.productName, cols));
      lines.push(
        formatLeftRight(
          ` ${formatQty(item.enteredQty, item.enteredUnit)} x ${formatNum(item.unitPrice)}`,
          formatNum(item.lineTotal),
          cols
        )
      );
    } else {
      const amtCol = 10;
      const rateCol = 10;
      const qtyCol = 9;
      const nameCol = Math.max(15, cols - amtCol - rateCol - qtyCol - 3);
      const wrapped = wrapText(item.productName, nameCol);
      lines.push(
        `${fitThermalText(wrapped[0] || '', nameCol)} ${formatQty(item.enteredQty, item.enteredUnit).padStart(qtyCol, ' ')} ${formatNum(item.unitPrice).padStart(rateCol, ' ')} ${formatNum(item.lineTotal).padStart(amtCol, ' ')}`
      );
      wrapped.slice(1).forEach((l) => lines.push(l));
    }
  }

  lines.push('-'.repeat(cols));
  lines.push(formatLeftRight('Subtotal', formatRs(invoice.subtotal), cols));
  if (cfg.showGstBreakup && invoice.taxTotal > 0) {
    lines.push(formatLeftRight('Taxable Value', formatRs(invoice.taxableTotal), cols));
    if (invoice.isInterState) {
      lines.push(formatLeftRight('IGST', formatRs(invoice.igstTotal), cols));
    } else {
      lines.push(formatLeftRight('CGST', formatRs(invoice.cgstTotal), cols));
      lines.push(formatLeftRight('SGST', formatRs(invoice.sgstTotal), cols));
    }
  }
  lines.push('='.repeat(cols));
  lines.push(formatLeftRight('GRAND TOTAL', formatRs(invoice.grandTotal), cols));
  lines.push('='.repeat(cols));
  lines.push(formatLeftRight(`Paid (${invoice.paymentMethod.toUpperCase()})`, formatRs(invoice.amountPaid), cols));
  if (cfg.showUpiQr && tenant.upiId && (invoice.paymentMethod === 'upi' || invoice.balanceDue > 0)) {
    lines.push(center('[ UPI QR CODE ]'));
    lines.push(center(tenant.upiId));
  }
  if (cfg.thankYouMessage) wrapText(cfg.thankYouMessage, cols).forEach((l) => lines.push(center(l)));
  if (cfg.termsText) wrapText(cfg.termsText, cols).forEach((l) => lines.push(center(l)));

  return lines.join('\n');
}
