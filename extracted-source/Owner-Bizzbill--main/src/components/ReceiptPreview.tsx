import React, { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import {
  AlertTriangle,
  CheckCircle2,
  FileDown,
  MessageCircle,
  Printer,
  Settings2,
} from 'lucide-react';
import { useThermalPrinter } from '../context/ThermalPrinterContext';
import { createReceiptLayoutModel, getReceiptColumnWidths } from '../engines/receiptLayout';
import {
  buildWhatsAppInvoiceUrl,
  exportInvoicePdf,
  generateUpiQrDataUrl,
} from '../engines/receiptPdf';
import {
  SAMPLE_SHOP_LOGO_URL,
  type Invoice,
  type ReceiptConfig,
  type ReceiptPaperSize,
  type Tenant,
  type ThermalPaperWidth,
} from '../types';

interface ReceiptPreviewProps {
  isActive?: boolean;
  invoice: Invoice;
  tenant: Tenant;
  configOverride?: ReceiptConfig;
  paperSizeOverride?: ReceiptPaperSize;
  showActions?: boolean;
  onPaperSizeChange?: (size: ReceiptPaperSize) => void;
  onOpenPrinterSettings?: () => void;
}

const formatThermalRs = (amount: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `Rs.${safe.toFixed(2)}`;
};

export const ReceiptPreview: React.FC<ReceiptPreviewProps> = ({
  isActive = true,
  invoice,
  tenant,
  configOverride,
  paperSizeOverride,
  showActions = true,
  onPaperSizeChange,
  onOpenPrinterSettings,
}) => {
  const { info: printerInfo, config: printerConfig, updateConfig, saveConfig, printInvoice, hasInvoiceBeenPrinted } = useThermalPrinter();
  const cfg = configOverride || tenant.receiptConfig;
  const [paperSize, setPaperSize] = useState<ReceiptPaperSize>(() =>
    paperSizeOverride === '58mm' || paperSizeOverride === '80mm'
      ? paperSizeOverride
      : printerConfig.paperWidth
  );
  // A4/A5/custom are document-preview sizes, not ESC/POS widths. Use the configured
  // thermal width for shared receipt geometry and physical printer output.
  const thermalPaperWidth: ThermalPaperWidth = paperSize === '58mm' || paperSize === '80mm'
    ? paperSize
    : printerConfig.paperWidth;
  const layout = createReceiptLayoutModel(invoice, tenant, cfg, thermalPaperWidth);
  const [upiQrUrl, setUpiQrUrl] = useState<string>('');
  const [invoiceBarcodeUrl, setInvoiceBarcodeUrl] = useState<string>('');
  const [invoiceBarcodeSize, setInvoiceBarcodeSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [printing, setPrinting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [printingDocument, setPrintingDocument] = useState(false);
  const [documentPaperSize, setDocumentPaperSize] = useState<'A4' | 'A5'>('A4');
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [confirmingReprint, setConfirmingReprint] = useState(false);
  const [printStatus, setPrintStatus] = useState<{
    kind: 'transmitted' | 'error';
    message: string;
  } | null>(null);
  const receiptRef = useRef<HTMLDivElement | null>(null);
  const previousPrintRecord = hasInvoiceBeenPrinted(invoice.id);

  useEffect(() => {
    setPaperSize(
      paperSizeOverride === '58mm' || paperSizeOverride === '80mm'
        ? paperSizeOverride
        : printerConfig.paperWidth
    );
  }, [paperSizeOverride, printerConfig.paperWidth]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const bridgeWindow = window as typeof window & {
      __bizbillNativePrintError?: (message: string) => void;
    };
    const handleNativePrintError = (message: string) => {
      setPrinting(false);
      setPrintStatus({
        kind: 'error',
        message: message || 'Android could not start the system print job.',
      });
    };
    bridgeWindow.__bizbillNativePrintError = handleNativePrintError;
    return () => {
      if (bridgeWindow.__bizbillNativePrintError === handleNativePrintError) {
        delete bridgeWindow.__bizbillNativePrintError;
      }
    };
  }, []);

  useEffect(() => {
    if (!invoice.invoiceNumber?.trim()) {
      setInvoiceBarcodeUrl('');
      setInvoiceBarcodeSize({ width: 0, height: 0 });
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      JsBarcode(canvas, invoice.invoiceNumber.trim(), {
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
      const maxDots = thermalPaperWidth === '58mm' ? 384 : 576;
      const targetWidth = Math.min(maxDots - 24, canvas.width);
      const targetHeight = Math.max(1, Math.round(canvas.height * (targetWidth / canvas.width)));
      setInvoiceBarcodeSize({ width: targetWidth, height: targetHeight });
      setInvoiceBarcodeUrl(canvas.toDataURL('image/png'));
    } catch {
      setInvoiceBarcodeUrl('');
      setInvoiceBarcodeSize({ width: 0, height: 0 });
    }
  }, [invoice.invoiceNumber, paperSize]);

  useEffect(() => {
    let active = true;
    if (layout.upi.visible) {
      generateUpiQrDataUrl(
        layout.upi.id,
        layout.upi.merchantName,
        layout.upi.amount,
        invoice.invoiceNumber
      )
        .then((url) => {
          if (active) setUpiQrUrl(url);
        })
        .catch(() => {
          if (active) setUpiQrUrl('');
        });
    } else {
      setUpiQrUrl('');
    }
    return () => {
      active = false;
    };
  }, [layout.upi.visible, layout.upi.id, layout.upi.merchantName, layout.upi.amount, invoice.invoiceNumber]);

  const handleSizeSelect = (sz: '58mm' | '80mm') => {
    setPaperSize(sz);
    updateConfig({ paperWidth: sz });
    void saveConfig({ ...printerConfig, paperWidth: sz }).catch((err) => {
      setPrintStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Could not save printer paper width.' });
    });
    setPrintStatus(null);
    setConfirmingReprint(false);
    onPaperSizeChange?.(sz);
  };

  const handlePrintInvoice = async (allowReprint = false) => {
    setPrintStatus(null);
    if (printerInfo.status !== 'connected') {
      setPrintStatus({
        kind: 'error',
        message:
          'Thermal printer is disconnected. Connect a real 58mm/80mm Bluetooth, USB, Serial, Wi-Fi/LAN, or Android Bridge printer in Printer Settings before printing.',
      });
      return;
    }

    if (previousPrintRecord && !allowReprint) {
      setConfirmingReprint(true);
      return;
    }

    setConfirmingReprint(false);
    setPrinting(true);
    try {
      const res = await printInvoice(
        invoice,
        cfg,
        allowReprint,
        { ...printerConfig, paperWidth: thermalPaperWidth }
      );
      if (res.ok) {
        setPrintStatus({
          kind: 'transmitted',
          message: res.message,
        });
      } else {
        setPrintStatus({
          kind: 'error',
          message: res.message,
        });
      }
    } catch (err) {
      setPrintStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Thermal print job failed.',
      });
    } finally {
      setPrinting(false);
    }
  };

  const handleDownloadPdf = async () => {
    setPdfError(null);
    setExportingPdf(true);
    try {
      await exportInvoicePdf(
        invoice,
        { ...tenant, receiptConfig: cfg },
        paperSize,
        'download'
      );
    } catch (error) {
      setPdfError(error instanceof Error ? error.message : 'Unable to create the PDF receipt.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handlePrintDocument = async () => {
    setPdfError(null);
    setPrintingDocument(true);
    try {
      await exportInvoicePdf(
        invoice,
        { ...tenant, receiptConfig: cfg },
        documentPaperSize,
        'print'
      );
    } catch (error) {
      setPdfError(error instanceof Error ? error.message : 'Unable to open the A4/A5 print dialog.');
    } finally {
      setPrintingDocument(false);
    }
  };

  // Receipt shortcuts: F6 thermal print, F7 download PDF.
  useEffect(() => {
    if (!isActive) return;
    const onReceiptShortcut = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'F6') {
        event.preventDefault();
        void handlePrintInvoice();
      } else if (event.key === 'F7') {
        event.preventDefault();
        void handleDownloadPdf();
      }
    };
    window.addEventListener('keydown', onReceiptShortcut);
    return () => window.removeEventListener('keydown', onReceiptShortcut);
  });

  const widthPx = thermalPaperWidth === '58mm' ? (340 * 384) / 576 : 340;
  const isCompactPaper = thermalPaperWidth === '58mm';
  // Both renderers use the same character-cell column geometry.
  const receiptColumns = getReceiptColumnWidths(thermalPaperWidth, printerConfig.characterSize);
  // Column content widths exclude the five divider character-cells. Normalize
  // against content cells so the six columns occupy the entire printable width.
  const contentCells = receiptColumns.total - (thermalPaperWidth === '80mm' ? receiptColumns.separator : 0);
  const previewColumns = {
    item: `${(receiptColumns.item / contentCells) * 100}%`,
    serial: `${(receiptColumns.serial / contentCells) * 100}%`,
    qty: `${(receiptColumns.qty / contentCells) * 100}%`,
    mrp: `${(receiptColumns.mrp / contentCells) * 100}%`,
    rate: `${(receiptColumns.rate / contentCells) * 100}%`,
    amount: `${(receiptColumns.amount / contentCells) * 100}%`,
    separator: `${(receiptColumns.separator / receiptColumns.total) * 100}%`,
  };
  const baseFontPx = printerConfig.characterSize === 'compact' ? 9 : 11.5;
  const minimumNativeLineSpacingDots = printerConfig.characterSize === 'large' ? 48 : printerConfig.characterSize === 'compact' ? 20 : 26;
  const effectiveNativeLineSpacingDots = Math.max(minimumNativeLineSpacingDots, Math.min(80, Math.round(printerConfig.lineSpacingDots || 30)));
  const safeRasterLineHeight = Math.max(1.1, Math.min(1.8, Number(printerConfig.rasterLineHeight) || 1.15));
  const showItemHorizontalLines = cfg.showItemHorizontalLines !== false;
  const showItemVerticalLines = cfg.showItemVerticalLines !== false;
  const previewFontFamily = printerConfig.printFontMode === 'raster_font'
    ? '"' + (printerConfig.rasterFontFamily || 'DejaVu Sans Mono') + '", sans-serif'
    : '"DejaVu Sans Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
  const previewColumnCount =
    thermalPaperWidth === '58mm'
      ? printerConfig.characterSize === 'compact' ? 42 : 32
      : printerConfig.characterSize === 'compact' ? 64 : 48;
  const shopNameDoubleWidth = layout.header.businessName.length <= Math.floor(previewColumnCount / 2);

  // Preview typography and artwork stay in the printer's plain monochrome text style.
  const accent = '#000000';

  const renderLogo = () => {
    if (!layout.header.showLogo || !printerConfig.printLogoRaster) return null;
    const style: React.CSSProperties = {
      width: `${layout.header.logoWidthPx}px`,
      height: `${layout.header.logoHeightPx}px`,
    };

    if (layout.header.logoMode === 'text_monogram') {
      return (
        <div
          style={{
            ...style,
            backgroundColor: accent,
            color: '#FFFFFF',
          }}
          className="inline-flex items-center justify-center font-bold tracking-wider select-none shrink-0"
        >
          <span style={{ fontSize: `${Math.max(12, Math.round(layout.header.logoHeightPx * 0.4))}px` }}>
            {(layout.header.logoMonogramText || tenant.businessName.slice(0, 2)).toUpperCase()}
          </span>
        </div>
      );
    }

    const src =
      layout.header.logoMode === 'uploaded_png' && layout.header.logoDataUrl
        ? layout.header.logoDataUrl
        : SAMPLE_SHOP_LOGO_URL;

    return (
      <img
        src={src}
        alt={`${layout.header.businessName} logo`}
        referrerPolicy="no-referrer"
        style={{
          ...style,
          objectFit: 'contain',
          filter: 'grayscale(100%) contrast(140%)',
        }}
        className="shrink-0 bg-white"
      />
    );
  };

  const renderBorderArtwork = () => {
    if (layout.artwork.border === 'none') return null;
    const isDouble = layout.artwork.border === 'double-line';
    return (
      <div className={isDouble ? 'my-0 space-y-[3px]' : 'my-0'} style={{ width: '100%' }}>
        <div style={{ width: '100%', height: isDouble ? '2px' : '3px', backgroundColor: '#000000' }} />
        {isDouble && <div style={{ width: '100%', height: '2px', backgroundColor: '#000000' }} />}
      </div>
    );
  };

  const extraArtworkEl =
    layout.artwork.placement !== 'none' && layout.artwork.dataUrl ? (
      <img
        src={layout.artwork.dataUrl}
        alt="Custom receipt artwork"
        referrerPolicy="no-referrer"
        style={{
          width: `${layout.artwork.widthPx}px`,
          objectFit: 'contain',
          filter: 'grayscale(100%) contrast(130%)',
        }}
      />
    ) : null;

  const shouldShowUpiQr = layout.upi.visible;

  return (
    <div className="flex flex-col gap-3">
      {showActions && (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            {(['58mm', '80mm'] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => handleSizeSelect(sz)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition whitespace-nowrap ${
                  paperSize === sz
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {sz}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={printing}
              onClick={() => void handlePrintInvoice(false)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition whitespace-nowrap ${
                printerInfo.status === 'connected'
                  ? 'bg-emerald-600'
                  : 'bg-slate-800 dark:bg-slate-700'
              }`}
              title={
                printerInfo.status === 'connected'
                  ? `Send ESC/POS receipt to ${printerInfo.printerName} (F6)`
                  : 'Thermal printer disconnected — click to view connection error'
              }
            >
              <Printer className="w-3.5 h-3.5" />
              {printing
                ? 'Sending to Printer...'
                : previousPrintRecord
                ? 'Reprint Invoice'
                : 'Print Invoice'}
            </button>
            <div className="inline-flex items-center gap-1">
              <select
                aria-label="Document paper size"
                value={documentPaperSize}
                onChange={(e) => setDocumentPaperSize(e.target.value as 'A4' | 'A5')}
                className="h-8 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs"
              >
                <option value="A4">A4</option>
                <option value="A5">A5</option>
              </select>
              <button
                type="button"
                disabled={printingDocument}
                onClick={() => void handlePrintDocument()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition whitespace-nowrap"
                title="Open Android or system document print dialog"
              >
                <Printer className="w-3.5 h-3.5" />
                {printingDocument ? 'Preparing...' : 'Print A4/A5'}
              </button>
            </div>
            <button
              type="button"
              disabled={exportingPdf}
              title="Download receipt PDF (F7)" onClick={() => void handleDownloadPdf()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition whitespace-nowrap"
            >
              <FileDown className="w-3.5 h-3.5" />
              {exportingPdf ? 'Creating PDF...' : 'Download PDF'}
            </button>
            <a
              href={buildWhatsAppInvoiceUrl(invoice, { ...tenant, receiptConfig: cfg })}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-medium hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition whitespace-nowrap"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              WhatsApp
            </a>
          </div>
        </div>
      )}

      {showActions && pdfError && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-[11px] text-rose-800 dark:text-rose-300">
          PDF / document print failed: {pdfError}
        </div>
      )}

      {/* Real Connected Printer Bar */}
      {showActions && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                printerInfo.status === 'connected' ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
            />
            <span className="text-slate-700 dark:text-slate-300 truncate">
              {printerInfo.status === 'connected' ? (
                <>
                  Thermal Printer: <strong>{printerInfo.printerName}</strong>
                </>
              ) : (
                'Thermal Printer: Disconnected'
              )}
            </span>
            {previousPrintRecord && (
              <span className="text-emerald-700 dark:text-emerald-400 font-medium whitespace-nowrap">
                · Transmitted {previousPrintRecord.printCount}×
              </span>
            )}
          </div>
          {onOpenPrinterSettings && (
            <button
              type="button"
              onClick={onOpenPrinterSettings}
              className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold hover:underline whitespace-nowrap"
            >
              <Settings2 className="w-3 h-3" />
              Printer Settings
            </button>
          )}
        </div>
      )}

      {/* Duplicate Print Prevention Confirmation */}
      {showActions && confirmingReprint && previousPrintRecord && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Duplicate print guard:</strong> Invoice {layout.invoiceMeta.number} was already sent
            to <strong>{previousPrintRecord.printerName}</strong> ({previousPrintRecord.printCount}×).
            Print another copy?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmingReprint(false)}
              className="px-2.5 py-1 rounded-md border border-amber-400 dark:border-amber-700 text-[11px] font-medium"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handlePrintInvoice(true)}
              className="px-2.5 py-1 rounded-md bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700"
            >
              Confirm Reprint
            </button>
          </div>
        </div>
      )}

      {/* Real Print Job Result or Disconnected Error */}
      {showActions && printStatus && (
        <div
          className={`rounded-lg border px-3 py-2.5 text-[11px] flex items-start justify-between gap-2 ${
            printStatus.kind === 'transmitted'
              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
              : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300'
          }`}
        >
          <div className="flex items-start gap-2">
            {printStatus.kind === 'transmitted' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{printStatus.message}</span>
          </div>
          {printStatus.kind === 'error' && onOpenPrinterSettings && (
            <button
              type="button"
              onClick={onOpenPrinterSettings}
              className="shrink-0 px-2.5 py-1 rounded-md bg-rose-600 text-white font-semibold hover:bg-rose-700"
            >
              Connect Printer
            </button>
          )}
        </div>
      )}

      {/* Printable Receipt Surface */}
      <div className="overflow-x-auto flex justify-center py-2">
        <div
          id="bizbill-print-area"
          ref={receiptRef}
          style={{
            width: `${widthPx}px`,
            fontFamily: previewFontFamily,
            fontSize: `${baseFontPx}px`,
            lineHeight: printerConfig.printFontMode === 'raster_font' || printerConfig.printFontMode === 'raster_monospace'
              ? safeRasterLineHeight
              : Math.max(1.15, effectiveNativeLineSpacingDots / 24),
            borderColor: layout.artwork.border === 'classic-frame' ? accent : undefined,
          }}
          className="relative bg-white text-black shrink-0"
        >
          {/* Header Block */}
          <div className="relative z-10">
            {layout.header.logoPlacement === 'header-split' ? (
              <div className="flex flex-col items-center text-center">
                <div
                  className="w-full flex justify-center"
                >
                  {renderLogo()}
                </div>
                {layout.artwork.placement === 'header-right' && extraArtworkEl && (
                  <div className="w-full flex justify-end">{extraArtworkEl}</div>
                )}
                {layout.header.invoiceTitle && (
                  <div className={`text-center font-bold ${cfg.headerUppercase ? 'uppercase' : ''}`}>
                    {layout.header.invoiceTitle}
                  </div>
                )}
                <div className="w-full min-w-0 text-center">
                  <div
                    style={{ fontSize: shopNameDoubleWidth ? '2em' : '1em', lineHeight: shopNameDoubleWidth ? 1 : 2 }}
                    className={`${
                      cfg.headerBold !== false ? 'font-bold' : 'font-normal'
                    } ${cfg.headerUppercase ? 'uppercase' : ''}`}
                  >
                    {layout.header.businessName}
                  </div>
                  {layout.header.tagline && (
                    <div className="text-black">{layout.header.tagline}</div>
                  )}
                  {layout.header.address && (
                    <div className="text-black">{layout.header.address}</div>
                  )}
                </div>
              </div>
            ) : (
              <div
                className="flex flex-col items-center text-center"
              >
                {(layout.header.showLogo || layout.artwork.placement === 'header-right') && (
                  <div className="flex flex-col w-full">
                    <div
                      className={`w-full flex ${
                        layout.header.logoPlacement === 'top-left'
                          ? 'justify-start'
                          : layout.header.logoPlacement === 'top-right'
                          ? 'justify-end'
                          : 'justify-center'
                      }`}
                    >
                      {renderLogo()}
                    </div>
                    {layout.artwork.placement === 'header-right' && extraArtworkEl && (
                      <div className="w-full flex justify-end">{extraArtworkEl}</div>
                    )}
                  </div>
                )}
                {layout.header.invoiceTitle && (
                  <div className={`text-center font-bold ${cfg.headerUppercase ? 'uppercase' : ''}`}>
                    {layout.header.invoiceTitle}
                  </div>
                )}
                <div
                  style={{ fontSize: shopNameDoubleWidth ? '2em' : '1em', lineHeight: shopNameDoubleWidth ? 1 : 2 }}
                  className={`w-full text-center ${
                    cfg.headerBold !== false ? 'font-bold' : 'font-normal'
                  } ${cfg.headerUppercase ? 'uppercase' : ''}`}
                >
                  {layout.header.businessName}
                </div>
                {layout.header.tagline && (
                  <div className="w-full text-black">
                    {layout.header.tagline}
                  </div>
                )}
                {layout.header.address && (
                  <div className="w-full text-black">
                    {layout.header.address}
                  </div>
                )}
              </div>
            )}

            <div className="text-center text-black">
              {layout.header.phone && <div>Ph: {layout.header.phone}</div>}
              {layout.header.gstin && <div>GSTIN: {layout.header.gstin}</div>}
            </div>

            {layout.header.promoBanner && (
              <div className="text-center">
                <div className="h-[2px] w-full bg-black" />
                <div style={{ color: accent }} className="font-bold">
                  {layout.header.promoBanner}
                </div>
              </div>
            )}


            {renderBorderArtwork()}

            {/* Bill date and timestamp stay right-aligned; the timestamp can wrap when needed. */}
            <div className="tabular-nums">
              <div className="flex flex-wrap items-start gap-x-2 font-bold">
                <span className="shrink-0">Bill: {layout.invoiceMeta.number}</span>
                <span className="ml-auto max-w-full text-right whitespace-normal break-words">
                  {[layout.invoiceMeta.date, layout.invoiceMeta.time].filter(Boolean).join(' ')}
                </span>
              </div>
              {layout.invoiceMeta.customerName && (
                <div>Cust: {layout.invoiceMeta.customerName}</div>
              )}
              {layout.invoiceMeta.customerPhone && (
                <div>Phone: {layout.invoiceMeta.customerPhone}</div>
              )}
              {layout.invoiceMeta.customerGstin && (
                <div>Cust GSTIN: {layout.invoiceMeta.customerGstin}</div>
              )}
              {layout.invoiceMeta.cashierName && (
                <div className="flex justify-between"><span>Cashier:</span><span className="text-right">{layout.invoiceMeta.cashierName}</span></div>
              )}
            </div>

            <div aria-hidden="true" className="h-[2px] w-full bg-black" />

            {/* Item table follows the same 58mm / 80mm row structure as ESC/POS. */}
            <table className="w-full table-fixed border-collapse tabular-nums" style={{ tableLayout: 'fixed' }}>
              <colgroup>
                {thermalPaperWidth === '80mm' ? (
                  <>
                    <col style={{ width: previewColumns.serial }} />
                    <col style={{ width: previewColumns.item }} />
                    <col style={{ width: previewColumns.qty }} />
                    <col style={{ width: previewColumns.mrp }} />
                    <col style={{ width: previewColumns.rate }} />
                    <col style={{ width: previewColumns.amount }} />
                  </>
                ) : (
                  <>
                    <col style={{ width: previewColumns.serial }} />
                    <col style={{ width: previewColumns.item }} />
                    <col style={{ width: previewColumns.amount }} />
                  </>
                )}
              </colgroup>
              <thead>
                {thermalPaperWidth === '80mm' ? (
                  <tr>
                    <th className="px-[2px] py-[2px] font-bold text-right" style={{ borderRight: showItemVerticalLines ? '2px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>NO.</th>
                    <th className="px-[3px] py-[2px] font-bold text-left" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>ITEM</th>
                    <th className="px-[2px] py-[2px] font-bold text-right" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>QTY</th>
                    <th className="px-[2px] py-[2px] font-bold text-right" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>MRP</th>
                    <th className="px-[2px] py-[2px] font-bold text-right" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>RATE</th>
                    <th className="px-[2px] py-[2px] font-bold text-right" style={{ borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>AMOUNT</th>
                  </tr>
                ) : (
                  <tr>
                    <th className="text-right py-0 font-bold">NO.</th>
                    <th className="text-left py-0 font-bold">ITEM / QTY x RATE</th>
                    <th className="text-right py-0 font-bold">AMOUNT</th>
                  </tr>
                )}
              </thead>
              <tbody>
                <tr aria-hidden="true">
                  <td colSpan={thermalPaperWidth === '80mm' ? 6 : 3} className="p-0" style={{ height: showItemHorizontalLines ? '2px' : '0px', backgroundColor: showItemHorizontalLines ? '#000000' : 'transparent' }} />
                </tr>
                {layout.items.map((item, index) => (
                  thermalPaperWidth === '80mm' ? (
                    <React.Fragment key={item.id}>
                      <tr className={`align-top ${printerConfig.boldItemDetails !== false ? 'font-black' : 'font-normal'}`} style={{ fontSize: printerConfig.characterSize === 'compact' ? '10px' : '12px', lineHeight: 1.25 }}>
                        <td className="px-[2px] py-[2px] text-right whitespace-nowrap font-black" style={{ borderRight: showItemVerticalLines ? '2px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>{index + 1}</td>
                        <td className="px-[3px] py-[2px] text-left break-words" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>
                          <div>{item.name}</div>
                          {item.metadata.length > 0 && (
                            <div className={`${printerConfig.boldItemDetails !== false ? 'font-bold' : 'font-normal'} whitespace-normal break-words text-[10px] leading-tight`}>
                              {item.metadata.join(' | ')}
                            </div>
                          )}
                        </td>
                        <td className="px-[2px] py-[2px] text-right whitespace-nowrap" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>{item.quantity}</td>
                        <td className="px-[2px] py-[2px] text-right whitespace-nowrap" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>{item.mrp.toFixed(2)}</td>
                        <td className="px-[2px] py-[2px] text-right whitespace-nowrap" style={{ borderRight: showItemVerticalLines ? '1px solid #000' : 'none', borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>{item.rate.toFixed(2)}</td>
                        <td className="px-[2px] py-[2px] text-right whitespace-nowrap" style={{ borderBottom: showItemHorizontalLines ? '1px solid #000' : 'none' }}>{item.amount.toFixed(2)}</td>
                      </tr>
                    </React.Fragment>
                  ) : (
                    <React.Fragment key={item.id}>
                      <tr>
                        <td className="pt-0 text-right font-black text-black align-top">{index + 1}.</td>
                        <td colSpan={2} className={`pt-0 text-left text-black break-words ${printerConfig.boldItemDetails !== false ? 'font-bold' : 'font-normal'}`}>{item.name}</td>
                      </tr>
                      <tr>
                        <td />
                        <td className={`py-0 text-left whitespace-nowrap ${printerConfig.boldItemDetails !== false ? 'font-bold' : 'font-normal'}`}>
                          {item.quantity} x {item.rate.toFixed(2)}/{item.unit}
                        </td>
                        <td className={`py-0 text-right whitespace-nowrap ${printerConfig.boldItemDetails !== false ? 'font-bold' : 'font-normal'}`}>{item.amount.toFixed(2)}</td>
                      </tr>
                      {item.metadata.length > 0 && (
                        <tr>
                          <td />
                          <td colSpan={2} className={`pb-0 text-left ${printerConfig.boldItemDetails !== false ? 'font-bold' : 'font-normal'}`} style={{ paddingLeft: '1ch' }}>{item.metadata.join(' | ')}</td>
                        </tr>
                      )}
                    </React.Fragment>
                  )
                ))}
              </tbody>
            </table>

            {/* Totals Block: the solid rule is also emitted by ESC/POS. */}
            {showItemHorizontalLines && <div aria-hidden="true" className="h-[2px] w-full bg-black" />}
            <div className="tabular-nums">
              {layout.totals.map((line, index) => (
                <div key={index} className={index === 0 ? 'flex justify-between' : 'flex justify-between text-black'}>
                  <span>{line.label}</span>
                  <span>{line.amount < 0 ? '-' : ''}{formatThermalRs(Math.abs(line.amount))}</span>
                </div>
              ))}

              <div className="font-bold" style={{ lineHeight: 2 }}>
                <div aria-hidden="true" className="flex flex-col gap-[3px] w-full">
                  <div className="h-[2px] w-full bg-black" />
                  <div className="h-[2px] w-full bg-black" />
                </div>
                <div className="flex w-full items-center justify-end gap-2 text-right text-[13px] font-black">
                  <span className="shrink-0">GRAND TOTAL</span>
                  <span className="shrink-0 text-right tabular-nums whitespace-nowrap" style={{ color: accent }}>{formatThermalRs(layout.grandTotal)}</span>
                </div>
                {layout.artwork.placement === 'beside-total' && extraArtworkEl && (
                  <div className="w-full flex justify-end">{extraArtworkEl}</div>
                )}
                <div aria-hidden="true" className="flex flex-col gap-[3px] w-full">
                  <div className="h-[2px] w-full bg-black" />
                  <div className="h-[2px] w-full bg-black" />
                </div>
              </div>

              {layout.payments.map((line, index) => (
                <div key={index} className={line.emphasized ? 'flex justify-between text-black font-semibold' : 'flex justify-between '}>
                  <span>{line.label}</span>
                  <span>{line.amount < 0 ? '-' : ''}{formatThermalRs(Math.abs(line.amount))}</span>
                </div>
              ))}

              {layout.savings > 0 && (
                <div className="text-center font-semibold">
                  You Saved {formatThermalRs(layout.savings)} on MRP!
                </div>
              )}
            </div>

            {/* UPI heading, QR and ID follow the same order as ESC/POS output. */}
            {shouldShowUpiQr && (
              <div className="flex flex-col items-center">
                <div aria-hidden="true" className="h-[2px] w-full bg-black" />
                <div className="font-bold">Scan UPI QR - {formatThermalRs(layout.upi.amount)}</div>
                {upiQrUrl && (
                  <img
                    src={upiQrUrl}
                    alt="Dynamic UPI Payment QR"
                    style={{
                      width: `${(thermalPaperWidth === '58mm' ? 200 : 240) * widthPx / (thermalPaperWidth === '58mm' ? 384 : 576)}px`,
                      height: `${(thermalPaperWidth === '58mm' ? 200 : 240) * widthPx / (thermalPaperWidth === '58mm' ? 384 : 576)}px`,
                      objectFit: 'contain',
                      imageRendering: 'pixelated',
                    }}
                  />
                )}
                <div className="w-full self-start text-left">{layout.upi.id}</div>
              </div>
            )}

            {/* Signature appears before the invoice note, matching ESC/POS output. */}
            {layout.signature.visible && (
              <div className="flex justify-end" style={{ paddingTop: '2.5em' }}>
                <div className="text-center">
                  <div className="border-b border-black" style={{ width: '20ch' }} />
                  <div>{layout.signature.label}</div>
                </div>
              </div>
            )}

            {/* Invoice note follows the signature, matching ESC/POS output. */}
            {layout.note && (
              <div>
                <div aria-hidden="true" className="h-[2px] w-full bg-black" />
                <span className="font-semibold">Note: </span>{layout.note}
              </div>
            )}

            {/* Footer artwork and separator precede the final barcode. */}
            {layout.artwork.placement === 'footer' && (
              <div className="flex justify-center">{extraArtworkEl}</div>
            )}

            {renderBorderArtwork()}

            {/* Barcode is the final bill element immediately before footer text. */}
            {invoiceBarcodeUrl && (
              <div className="flex justify-center">
                <img
                  src={invoiceBarcodeUrl}
                  alt={`Invoice barcode ${invoice.invoiceNumber}`}
                  className="block h-auto max-w-full"
                  style={{
                    width: `${invoiceBarcodeSize.width * widthPx / (thermalPaperWidth === '58mm' ? 384 : 576)}px`,
                    height: `${invoiceBarcodeSize.height * widthPx / (thermalPaperWidth === '58mm' ? 384 : 576)}px`,
                    imageRendering: 'pixelated',
                  }}
                />
              </div>
            )}

            {/* Footer */}
            <div className="text-center">
              {layout.footer.thankYou && (
                <div className="font-semibold ">{layout.footer.thankYou}</div>
              )}
              {layout.footer.terms && (
                <div className="text-black">{layout.footer.terms}</div>
              )}
              {layout.footer.note && (
                <div className="">{layout.footer.note}</div>
              )}
            </div>

            {layout.stampLabel && (
              <div className="flex justify-center pt-2">
                <div className="border-[3px] border-black px-5 py-1.5 font-black text-[18px] tracking-[0.2em] uppercase">
                  {layout.stampLabel}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
