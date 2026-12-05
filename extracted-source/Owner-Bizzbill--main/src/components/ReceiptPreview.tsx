import React, { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  MessageCircle,
  Printer,
  Settings2,
} from 'lucide-react';
import { useThermalPrinter } from '../context/ThermalPrinterContext';
import { formatDateDisplay, formatINR, formatQty } from '../engines/financial';
import { isAndroidDevice } from '../engines/hardwarePermissions';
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
} from '../types';

interface ReceiptPreviewProps {
  invoice: Invoice;
  tenant: Tenant;
  configOverride?: ReceiptConfig;
  paperSizeOverride?: ReceiptPaperSize;
  showActions?: boolean;
  onPaperSizeChange?: (size: ReceiptPaperSize) => void;
  onOpenPrinterSettings?: () => void;
}

const FONT_CSS_MAP: Record<ReceiptConfig['fontFamily'], string> = {
  'JetBrains Mono': "'JetBrains Mono', monospace",
  'IBM Plex Mono': "'IBM Plex Mono', monospace",
  'Plus Jakarta Sans': "'Plus Jakarta Sans', 'Noto Sans Kannada', sans-serif",
  'DM Sans': "'DM Sans', 'Noto Sans Kannada', sans-serif",
  Manrope: "'Manrope', 'Noto Sans Kannada', sans-serif",
  'Playfair Display': "'Playfair Display', Georgia, serif",
  'Noto Sans Kannada': "'Noto Sans Kannada', 'DM Sans', sans-serif",
};

const MEASUREMENT_LABELS: Record<string, string> = {
  manual_weight: 'Manual Wt',
  direct_scale: 'Live Scale',
  barcode_weight_label: 'Scale Barcode (Wt)',
  barcode_price_label: 'Scale Barcode (Price)',
};

function readSavedPaperSize(tenantId: string, fallback: ReceiptPaperSize): ReceiptPaperSize {
  if (typeof window === 'undefined') return fallback;
  try {
    const saved = window.localStorage.getItem(`bizbill:receipt-paper-size:${tenantId}`);
    if (saved && ['58mm', '80mm', 'A4', 'A5', 'custom'].includes(saved)) {
      return saved as ReceiptPaperSize;
    }
  } catch {
    // Storage may be unavailable in private browsing or restricted WebViews.
  }
  return fallback;
}

export const ReceiptPreview: React.FC<ReceiptPreviewProps> = ({
  invoice,
  tenant,
  configOverride,
  paperSizeOverride,
  showActions = true,
  onPaperSizeChange,
  onOpenPrinterSettings,
}) => {
  const { info: printerInfo, printInvoice, hasInvoiceBeenPrinted } = useThermalPrinter();
  const cfg = configOverride || tenant.receiptConfig;
  const [paperSize, setPaperSize] = useState<ReceiptPaperSize>(() =>
    paperSizeOverride || readSavedPaperSize(tenant.id, cfg.defaultPaperSize || '80mm')
  );
  const [upiQrUrl, setUpiQrUrl] = useState<string>('');
  const [printing, setPrinting] = useState(false);
  const [confirmingReprint, setConfirmingReprint] = useState(false);
  const [pdfActionStatus, setPdfActionStatus] = useState('');
  const [printStatus, setPrintStatus] = useState<{
    kind: 'transmitted' | 'error';
    message: string;
  } | null>(null);
  const receiptRef = useRef<HTMLDivElement | null>(null);
  const invoiceBarcodeRef = useRef<SVGSVGElement | null>(null);
  const [invoiceBarcodeReady, setInvoiceBarcodeReady] = useState(false);
  const previousPrintRecord = hasInvoiceBeenPrinted(invoice.id);
  const invoiceCreatedAt = invoice.createdAt ? new Date(invoice.createdAt) : null;
  const invoiceTime = invoiceCreatedAt && Number.isFinite(invoiceCreatedAt.getTime())
    ? invoiceCreatedAt.toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
      })
    : '—';

  const handleDownloadPdf = async () => {
    setPdfActionStatus('');
    try {
      await exportInvoicePdf(invoice, { ...tenant, receiptConfig: cfg }, paperSize);
      setPdfActionStatus(isAndroidDevice() ? 'PDF saved to Downloads/BizBill Pro.' : 'PDF download started.');
    } catch (error) {
      setPdfActionStatus(error instanceof Error ? error.message : 'Unable to download PDF.');
    }
  };

  const handleDocumentPrint = async () => {
    setPdfActionStatus('');
    try {
      await exportInvoicePdf(
        invoice,
        { ...tenant, receiptConfig: cfg },
        cfg.defaultPaperSize === 'A5' ? 'A5' : 'A4',
        'print'
      );
      setPdfActionStatus('Android document print dialog opened. Choose your A4/A5 printer.');
    } catch (error) {
      setPdfActionStatus(error instanceof Error ? error.message : 'Unable to open document printing.');
    }
  };

  useEffect(() => {
    if (paperSizeOverride) setPaperSize(paperSizeOverride);
  }, [paperSizeOverride]);

  useEffect(() => {
    const svg = invoiceBarcodeRef.current;
    if (!svg) return;
    try {
      JsBarcode(svg, invoice.invoiceNumber, {
        format: 'CODE128',
        displayValue: false,
        margin: 0,
        height: 42,
        width: 1.35,
        lineColor: '#111827',
        background: '#ffffff',
      });
      setInvoiceBarcodeReady(true);
    } catch {
      svg.replaceChildren();
      setInvoiceBarcodeReady(false);
    }
  }, [invoice.invoiceNumber]);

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
    let active = true;
    const qrAmount = invoice.balanceDue > 0 ? invoice.balanceDue : invoice.grandTotal;
    if (cfg.showUpiQr && tenant.upiId && qrAmount > 0) {
      generateUpiQrDataUrl(
        tenant.upiId,
        tenant.upiMerchantName || tenant.businessName,
        qrAmount,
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
  }, [cfg.showUpiQr, tenant.upiId, tenant.upiMerchantName, tenant.businessName, invoice.balanceDue, invoice.grandTotal, invoice.invoiceNumber]);

  const handleSizeSelect = (sz: ReceiptPaperSize) => {
    setPaperSize(sz);
    setPrintStatus(null);
    setConfirmingReprint(false);
    if (!paperSizeOverride && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(`bizbill:receipt-paper-size:${tenant.id}`, sz);
      } catch {
        // Keep the current selection for this session if storage is unavailable.
      }
    }
    onPaperSizeChange?.(sz);
  };

  const handlePrintInvoice = async (allowReprint = false) => {
    setPrintStatus(null);
    const isDocumentPaper = paperSize === 'A4' || paperSize === 'A5';

    if (isDocumentPaper) {
      setConfirmingReprint(false);
      setPrinting(true);
      try {
        await exportInvoicePdf(
          invoice,
          { ...tenant, receiptConfig: cfg },
          paperSize,
          'print'
        );
        setPrintStatus({
          kind: 'transmitted',
          message: isAndroidDevice()
            ? 'Android system print dialog opened. Select your Canon G3012 (or another configured printer) and confirm.'
            : 'Browser print dialog requested for the document invoice.',
        });
      } catch (err) {
        setPrintStatus({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Document print job failed.',
        });
      } finally {
        setPrinting(false);
      }
      return;
    }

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
      const res = await printInvoice(invoice, cfg, allowReprint);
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

  const widthPx =
    paperSize === '58mm'
      ? 264
      : paperSize === '80mm'
      ? 340
      : paperSize === 'A5'
      ? 480
      : paperSize === 'A4'
      ? 620
      : Math.max(240, Math.min(640, Math.round((cfg.customWidthMm || 80) * 4.2)));

  const isCompactPaper = paperSize === '58mm';
  const isDocumentPaper = paperSize === 'A4' || paperSize === 'A5';
  const baseFontPx =
    (isCompactPaper ? 10 : paperSize === '80mm' ? 11.5 : 12.5) *
    (cfg.fontSizeScale === 'compact' ? 0.9 : cfg.fontSizeScale === 'large' ? 1.12 : 1);

  const accent = cfg.monochromeThermal ? '#0F172A' : cfg.accentColor || '#059669';

  const renderLogo = () => {
    if (!cfg.showLogo) return null;
    const style: React.CSSProperties = {
      width: `${cfg.logoWidthPx}px`,
      height: `${cfg.logoHeightPx}px`,
      borderRadius: `${cfg.logoBorderRadiusPx}px`,
    };

    if (cfg.logoMode === 'text_monogram') {
      return (
        <div
          style={{
            ...style,
            backgroundColor: accent,
            color: '#FFFFFF',
          }}
          className="inline-flex items-center justify-center font-bold tracking-wider select-none shrink-0"
        >
          <span style={{ fontSize: `${Math.max(12, Math.round(cfg.logoHeightPx * 0.4))}px` }}>
            {(cfg.logoMonogramText || tenant.businessName.slice(0, 2)).toUpperCase()}
          </span>
        </div>
      );
    }

    const src =
      cfg.logoMode === 'uploaded_png' && cfg.logoDataUrl
        ? cfg.logoDataUrl
        : SAMPLE_SHOP_LOGO_URL;

    return (
      <img
        src={src}
        alt={`${tenant.businessName} logo`}
        referrerPolicy="no-referrer"
        style={{
          ...style,
          objectFit: 'contain',
          filter: cfg.monochromeThermal ? 'grayscale(100%) contrast(140%)' : undefined,
        }}
        className="shrink-0 bg-white"
      />
    );
  };

  const renderBorderArtwork = () => {
    if (cfg.borderArtwork === 'none') return null;
    if (cfg.borderArtwork === 'double-line') {
      return <div className="my-2 border-y-[3px] border-double" style={{ borderColor: accent }} />;
    }
    if (cfg.borderArtwork === 'geometric') {
      return (
        <div
          className="my-2 text-center tracking-[0.25em] text-[9px] select-none overflow-hidden whitespace-nowrap"
          style={{ color: accent }}
        >
          ◆ ◇ ◆ ◇ ◆ ◇ ◆ ◇ ◆ ◇ ◆ ◇ ◆ ◇ ◆ ◇
        </div>
      );
    }
    if (cfg.borderArtwork === 'scalloped') {
      return (
        <div
          className="my-2 text-center tracking-[0.15em] text-[10px] select-none overflow-hidden whitespace-nowrap"
          style={{ color: accent }}
        >
          • ✦ • ✦ • ✦ • ✦ • ✦ • ✦ • ✦ • ✦ •
        </div>
      );
    }
    if (cfg.borderArtwork === 'classic-frame') {
      return <div className="my-2 h-[2px] w-full" style={{ backgroundColor: accent }} />;
    }
    return <div className="my-2 border-t border-dashed border-slate-400" />;
  };

  const stampLabel =
    cfg.stampPreset === 'none'
      ? ''
      : cfg.stampPreset === 'CUSTOM'
      ? cfg.customStampText
      : cfg.stampPreset;

  const extraArtworkEl =
    cfg.extraArtworkPlacement !== 'none' && cfg.extraArtworkDataUrl ? (
      <img
        src={cfg.extraArtworkDataUrl}
        alt="Custom receipt artwork"
        referrerPolicy="no-referrer"
        style={{
          width: `${cfg.extraArtworkWidthPx}px`,
          objectFit: 'contain',
          filter: cfg.monochromeThermal ? 'grayscale(100%) contrast(130%)' : undefined,
        }}
      />
    ) : null;

  const mrpSavings = invoice.items.reduce(
    (acc, it) => acc + Math.max(0, (it.mrp - it.unitPrice) * it.baseQty),
    0
  );

  return (
    <div className="flex flex-col gap-3">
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
            <strong>Duplicate print guard:</strong> Invoice {invoice.invoiceNumber} was already sent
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
            fontFamily: FONT_CSS_MAP[cfg.fontFamily] || FONT_CSS_MAP['JetBrains Mono'],
            fontSize: `${baseFontPx}px`,
            lineHeight: cfg.lineHeight || 1.4,
            borderColor: cfg.borderArtwork === 'classic-frame' ? accent : undefined,
          }}
          className={`relative bg-white text-slate-900 shadow-sm p-4 shrink-0 ${
            cfg.borderArtwork === 'classic-frame'
              ? 'border-2 rounded-sm'
              : 'border border-slate-200 rounded-md'
          }`}
        >
          {/* Optional Center Watermark Logo */}
          {cfg.showLogo && cfg.logoPlacement === 'watermark-center' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-[0.08] overflow-hidden">
              {renderLogo()}
            </div>
          )}

          {/* Header Block */}
          <div className="relative z-10">
            {cfg.invoiceTitle && (
              <div
                style={{ color: accent }}
                className={`text-center tracking-wider mb-1 ${
                  cfg.headerBold ? 'font-bold' : 'font-medium'
                } ${cfg.headerUppercase ? 'uppercase' : ''}`}
              >
                {cfg.invoiceTitle}
              </div>
            )}

            {cfg.logoPlacement === 'header-split' ? (
              <div className="flex items-center gap-3 mb-2">
                {renderLogo()}
                <div className="flex-1 min-w-0">
                  <div
                    className={`text-[1.25em] leading-tight ${
                      cfg.headerBold ? 'font-bold' : 'font-semibold'
                    } ${cfg.headerUppercase ? 'uppercase' : ''}`}
                  >
                    {cfg.showBusinessName && tenant.businessName}
                  </div>
                  {cfg.businessTagline && (
                    <div className="text-[0.85em] text-slate-600">{cfg.businessTagline}</div>
                  )}
                  {tenant.address && (
                    <div className="text-[0.82em] text-slate-600">{tenant.address}</div>
                  )}
                </div>
                {cfg.extraArtworkPlacement === 'header-right' && extraArtworkEl}
              </div>
            ) : (
              <div
                className={`flex flex-col mb-1.5 ${
                  cfg.logoPlacement === 'top-left'
                    ? 'items-start text-left'
                    : cfg.logoPlacement === 'top-right'
                    ? 'items-end text-right'
                    : 'items-center text-center'
                }`}
              >
                {cfg.showLogo && cfg.logoPlacement !== 'watermark-center' && (
                  <div className="mb-2 flex items-center justify-between w-full">
                    <div
                      className={`w-full flex ${
                        cfg.logoPlacement === 'top-left'
                          ? 'justify-start'
                          : cfg.logoPlacement === 'top-right'
                          ? 'justify-end'
                          : 'justify-center'
                      }`}
                    >
                      {renderLogo()}
                    </div>
                    {cfg.extraArtworkPlacement === 'header-right' && extraArtworkEl}
                  </div>
                )}
                <div
                  className={`w-full text-[1.3em] leading-tight ${
                    cfg.headerBold ? 'font-bold' : 'font-semibold'
                  } ${cfg.headerUppercase ? 'uppercase' : ''} ${
                    cfg.logoPlacement === 'top-left'
                      ? 'text-left'
                      : cfg.logoPlacement === 'top-right'
                      ? 'text-right'
                      : 'text-center'
                  }`}
                >
                  {cfg.showBusinessName && tenant.businessName}
                </div>
                {cfg.businessTagline && (
                  <div className="w-full text-[0.85em] text-slate-600 mt-0.5">
                    {cfg.businessTagline}
                  </div>
                )}
                {tenant.address && (
                  <div className="w-full text-[0.82em] text-slate-600 mt-0.5">
                    {tenant.address}
                  </div>
                )}
              </div>
            )}

            <div className="text-center text-[0.82em] text-slate-700 space-x-2">
              {tenant.phone && <span>Ph: {tenant.phone}</span>}
              {cfg.showGstin && tenant.gstin && <span>GSTIN: {tenant.gstin}</span>}
            </div>

            {cfg.promoBannerText && (
              <div
                style={{
                  borderColor: accent,
                  color: accent,
                }}
                className="mt-2 py-1 px-2 text-center text-[0.85em] font-semibold border border-dashed rounded"
              >
                {cfg.promoBannerText}
              </div>
            )}

            {renderBorderArtwork()}

            {/* Invoice Meta */}
            <div className="grid grid-cols-2 gap-1 text-[0.86em] tabular-nums">
              <div>
                <span className="text-slate-500">Bill: </span>
                <span className="font-semibold">{invoice.invoiceNumber}</span>
              </div>
              <div className="text-right">
                <span className="text-slate-500">Date: </span>
                <span>{formatDateDisplay(invoice.date, tenant.regionalConfig?.dateFormat)}</span>
              </div>
              <div className="col-span-2 text-right text-[0.82em]">
                <span className="text-slate-500">Time: </span>
                <span>{invoiceTime}</span>
              </div>
              {cfg.showCustomerDetails && (
                <div className="truncate">
                  <span className="text-slate-500">Cust: </span>
                  <span className="font-medium">{invoice.customerName || 'Walk-in'}</span>
                </div>
              )}
              {cfg.showCashierName && (
                <div className="text-right truncate">
                  <span className="text-slate-500">Cashier: </span>
                  <span>{invoice.cashierName || 'Staff'}</span>
                </div>
              )}
              {cfg.showCustomerDetails && invoice.customerPhone && (
                <div className="col-span-2 text-[0.85em]">
                  <span className="text-slate-500">Phone: </span>
                  <span>{invoice.customerPhone}</span>
                </div>
              )}
              {cfg.showCustomerDetails && invoice.customerGstin && (
                <div className="col-span-2 text-[0.85em]">
                  <span className="text-slate-500">Cust GSTIN: </span>
                  <span>{invoice.customerGstin}</span>
                </div>
              )}
            </div>

            <div className="my-2 border-t border-dashed border-slate-400" />

            {/* Line Items Table — grid settings are scoped to this table only */}
            <table className="w-full border-collapse tabular-nums">
              <thead>
                <tr className="text-[0.82em] text-slate-600">
                  <th className="text-center py-1 font-semibold" style={{
                    borderBottom: cfg.itemGridHorizontalLines ? '1px solid #cbd5e1' : 'none',
                    borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                  }}>No.</th>
                  <th className="text-left py-1 font-semibold" style={{
                    borderBottom: cfg.itemGridHorizontalLines ? '1px solid #cbd5e1' : 'none',
                    borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                  }}>Item</th>
                  <th className="text-right py-1 font-semibold" style={{
                    borderBottom: cfg.itemGridHorizontalLines ? '1px solid #cbd5e1' : 'none',
                    borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                  }}>Qty × Rate</th>
                  <th className="text-right py-1 font-semibold" style={{
                    borderBottom: cfg.itemGridHorizontalLines ? '1px solid #cbd5e1' : 'none',
                    borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                    borderRight: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                  }}>Total</th>
                </tr>
              </thead>
              <tbody>
                {invoice.items.map((item, index) => (
                  <tr key={item.id} className="align-top" style={{
                    borderBottom: cfg.itemGridHorizontalLines ? '1px solid #d1d5db' : 'none',
                  }}>
                    <td className="py-1.5 text-center text-[0.82em] font-mono tabular-nums" style={{
                      borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                    }}>{index + 1}</td>
                    <td className="py-1.5 pr-2" style={{
                      borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                    }}>
                      <div className="font-medium text-slate-900 leading-snug">{item.productName}</div>
                      <div className="text-[0.78em] text-slate-500 flex flex-wrap gap-x-2">
                        {cfg.showHsn && item.hsn && <span>HSN {item.hsn}</span>}
                        {item.gstRate > 0 && <span>GST {item.gstRate}%</span>}
                        {cfg.showWeightMethodTag && item.measurementMethod !== 'standard' && (
                          <span>· {MEASUREMENT_LABELS[item.measurementMethod] || item.measurementMethod}</span>
                        )}
                      </div>
                    </td>
                    <td className="py-1.5 text-right whitespace-nowrap text-[0.88em]" style={{
                      borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                    }}>
                      <div>{formatQty(item.enteredQty, item.enteredUnit)}</div>
                      <div className="text-[0.82em] text-slate-500">× ₹{item.unitPrice.toFixed(2)}/{item.baseUnit.toUpperCase()}</div>
                    </td>
                    <td className="py-1.5 text-right font-semibold whitespace-nowrap" style={{
                      borderLeft: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                      borderRight: cfg.itemGridVerticalLines ? '1px solid #cbd5e1' : 'none',
                    }}>₹{item.lineTotal.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Totals Block */}
            <div className="mt-2 pt-1.5 border-t border-slate-300 space-y-1 text-[0.9em] tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-600">Subtotal</span>
                <span>{formatINR(invoice.subtotal)}</span>
              </div>
              {invoice.itemDiscountTotal + invoice.billDiscount > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>Total Discount</span>
                  <span>-{formatINR(invoice.itemDiscountTotal + invoice.billDiscount)}</span>
                </div>
              )}
              {cfg.showGstBreakup && invoice.taxTotal > 0 && (
                <>
                  <div className="flex justify-between text-[0.85em] text-slate-600">
                    <span>Taxable Value</span>
                    <span>{formatINR(invoice.taxableTotal)}</span>
                  </div>
                  {invoice.isInterState ? (
                    <div className="flex justify-between text-[0.85em] text-slate-600">
                      <span>IGST</span>
                      <span>{formatINR(invoice.igstTotal)}</span>
                    </div>
                  ) : (
                    <>
                      <div className="flex justify-between text-[0.85em] text-slate-600">
                        <span>CGST</span>
                        <span>{formatINR(invoice.cgstTotal)}</span>
                      </div>
                      <div className="flex justify-between text-[0.85em] text-slate-600">
                        <span>SGST</span>
                        <span>{formatINR(invoice.sgstTotal)}</span>
                      </div>
                    </>
                  )}
                </>
              )}

              <div className="flex items-center justify-between pt-1.5 mt-1 border-t border-slate-900 font-bold text-[1.2em]">
                <span>GRAND TOTAL</span>
                <span style={{ color: accent }}>{formatINR(invoice.grandTotal)}</span>
              </div>

              <div className="flex justify-between text-[0.88em]">
                <span className="text-slate-600">
                  Paid ({invoice.paymentMethod.replace('_', ' ').toUpperCase()})
                </span>
                <span className="font-medium">{formatINR(invoice.amountPaid)}</span>
              </div>

              {invoice.paymentSplits && invoice.paymentSplits.length > 1 && (
                <div className="text-[0.78em] text-slate-500 pl-2 space-y-0.5">
                  {invoice.paymentSplits.map((sp, i) => (
                    <div key={i} className="flex justify-between">
                      <span>· {sp.method.replace('_', ' ').toUpperCase()}</span>
                      <span>{formatINR(sp.amount)}</span>
                    </div>
                  ))}
                </div>
              )}

              {invoice.balanceDue > 0 && (
                <div className="flex justify-between text-rose-700 font-semibold">
                  <span>Balance Due</span>
                  <span>{formatINR(invoice.balanceDue)}</span>
                </div>
              )}

              {cfg.showSavingsSummary && mrpSavings > 0.5 && (
                <div className="mt-1.5 py-1 text-center text-[0.84em] font-semibold bg-slate-100 rounded">
                  You Saved {formatINR(mrpSavings)} on MRP!
                </div>
              )}
            </div>

            {/* Extra Artwork Beside Total or Decorative Stamp */}
            {(stampLabel || (cfg.extraArtworkPlacement === 'beside-total' && extraArtworkEl)) && (
              <div className="mt-2.5 flex items-center justify-center gap-3">
                {stampLabel && (
                  <div
                    style={{ borderColor: accent, color: accent }}
                    className="px-2.5 py-0.5 border-2 rounded text-[0.78em] font-bold tracking-widest uppercase -rotate-2"
                  >
                    {stampLabel}
                  </div>
                )}
                {cfg.extraArtworkPlacement === 'beside-total' && extraArtworkEl}
              </div>
            )}

            {/* Dynamic UPI QR */}
            {cfg.showUpiQr && upiQrUrl && (
              <div className="mt-3 pt-2 border-t border-dashed border-slate-300 flex flex-col items-center">
                <img src={upiQrUrl} alt="Dynamic UPI Payment QR" className="w-28 h-28" />
                <div className="text-[0.78em] font-medium text-slate-700 mt-1">
                  Scan to Pay {formatINR(invoice.balanceDue > 0 ? invoice.balanceDue : invoice.grandTotal)}
                </div>
                <div className="text-[0.74em] text-slate-500">{tenant.upiId}</div>
              </div>
            )}

            {/* Signature Line */}
            {cfg.showSignatureBox && (
              <div className="mt-5 pt-2 flex justify-end">
                <div className="text-center">
                  <div className="w-32 border-b border-slate-500 mb-1" />
                  <div className="text-[0.78em] text-slate-600">{cfg.signatureLabel}</div>
                </div>
              </div>
            )}

            {renderBorderArtwork()}

            {/* Invoice Code 128 barcode — no caption, immediately before the footer */}
            <div className={`mt-2 mb-1 flex justify-center overflow-hidden ${invoiceBarcodeReady ? '' : 'hidden'}`}>
              <svg ref={invoiceBarcodeRef} className="max-w-full h-auto" aria-label={`Invoice barcode ${invoice.invoiceNumber}`} />
            </div>

            {/* Footer */}
            <div className="text-center space-y-1">
              {cfg.extraArtworkPlacement === 'footer' && (
                <div className="flex justify-center mb-1.5">{extraArtworkEl}</div>
              )}
              {cfg.thankYouMessage && (
                <div className="font-semibold text-[0.9em]">{cfg.thankYouMessage}</div>
              )}
              {cfg.termsText && (
                <div className="text-[0.75em] text-slate-500 leading-tight">{cfg.termsText}</div>
              )}
              {cfg.footerNote && (
                <div className="text-[0.72em] text-slate-400 pt-0.5">{cfg.footerNote}</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {showActions && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            {(['58mm', '80mm', 'A5', 'A4'] as ReceiptPaperSize[]).map((sz) => (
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
                isDocumentPaper || printerInfo.status === 'connected'
                  ? 'bg-emerald-600'
                  : 'bg-slate-800 dark:bg-slate-700'
              }`}
              title={
                isDocumentPaper
                  ? isAndroidDevice()
                    ? `Open Android system print dialog for ${paperSize}`
                    : `Open browser print dialog for ${paperSize}`
                  : printerInfo.status === 'connected'
                  ? `Send ESC/POS receipt to ${printerInfo.printerName}`
                  : 'Thermal printer disconnected — click to view connection error'
              }
            >
              <Printer className="w-3.5 h-3.5" />
              {printing
                ? 'Sending to Printer...'
                : isDocumentPaper
                ? `Print ${paperSize}`
                : previousPrintRecord
                ? 'Reprint Invoice'
                : 'Print Invoice'}
            </button>
            <button
              type="button"
              onClick={() => void handleDocumentPrint()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-200 text-xs font-medium hover:bg-blue-100 dark:hover:bg-blue-900/40 transition whitespace-nowrap"
              title="Open the Android document print dialog for A4/A5 printers, including supported Wi-Fi Direct print services"
            >
              <Printer className="w-3.5 h-3.5" />
              Print A4/A5
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadPdf()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download PDF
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
          {pdfActionStatus && (
            <p className="text-[11px] text-slate-600 dark:text-slate-300" role="status">{pdfActionStatus}</p>
          )}
        </div>
      )}

    </div>
  );
};
