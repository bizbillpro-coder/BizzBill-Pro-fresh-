import React, { useEffect, useMemo, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import {
  Barcode,
  Cable,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  Layers,
  Plus,
  Printer,
  Trash2,
  X,
} from 'lucide-react';
import { formatINR } from '../engines/financial';
import {
  DEFAULT_LABEL_PRINT_CONFIG,
  downloadBatchBarcodeLabelsPDF,
  downloadRawLabelFile,
  generateThermalLabelCommands,
  LABEL_PRESETS,
  printBatchBarcodeLabelsViaDriver,
  sendRawCommandsToSerialLabelPrinter,
  type LabelPresetId,
  type LabelPrintConfig,
  type LabelQueueItem,
} from '../engines/labelPrinter';
import type { Product, Tenant } from '../types';

interface BarcodeLabelPrinterModalProps {
  tenant: Tenant;
  products: Product[];
  initialProduct?: Product | null;
  onClose: () => void;
}

const SingleLabelPreview: React.FC<{
  product: Product;
  tenant: Tenant;
  cfg: LabelPrintConfig;
}> = ({ product, tenant, cfg }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!svgRef.current) return;
    const raw = (product.barcode || product.sku || '8901010001011').trim();
    try {
      JsBarcode(svgRef.current, raw, {
        format: cfg.barcodeFormat,
        lineColor: '#0F172A',
        background: '#FFFFFF',
        width: 1.7,
        height: 40,
        displayValue: true,
        fontSize: 11,
        margin: 2,
      });
    } catch {
      JsBarcode(svgRef.current, raw || '890000000000', {
        format: 'CODE128',
        lineColor: '#0F172A',
        background: '#FFFFFF',
        width: 1.7,
        height: 40,
        displayValue: true,
        fontSize: 11,
        margin: 2,
      });
    }
  }, [product.barcode, product.sku, cfg.barcodeFormat]);

  return (
    <div
      className="bg-white text-slate-900 border border-dashed border-slate-300 rounded-md p-2.5 text-center shadow-xs mx-auto"
      style={{
        width: `${Math.max(155, Math.min(280, Math.round(cfg.labelWidthMm * 3.4)))}px`,
      }}
    >
      {cfg.showShopName && (
        <div className="text-[10px] font-bold tracking-wide uppercase truncate text-slate-700">
          {tenant.businessName}
        </div>
      )}
      {cfg.showProductName && (
        <div className="text-xs font-bold truncate text-slate-900 mt-0.5">{product.name}</div>
      )}
      <div className="flex justify-center my-1 overflow-hidden">
        <svg ref={svgRef} className="max-w-full h-auto" />
      </div>
      {(cfg.showMrp || cfg.showSellingPrice) && (
        <div className="text-[11px] font-mono font-bold text-slate-900 flex items-center justify-center gap-2 flex-wrap">
          {cfg.showMrp && (product.mrp || product.sellingPrice) > 0 && (
            <span>MRP {formatINR(product.mrp || product.sellingPrice)}</span>
          )}
          {cfg.showSellingPrice && (
            <span>
              {formatINR(product.sellingPrice)}/{product.unit.toUpperCase()}
            </span>
          )}
        </div>
      )}
      {(cfg.showSku || cfg.showExpiry || cfg.showGstInclTag) && (
        <div className="text-[9px] text-slate-500 mt-0.5 truncate">
          {[
            cfg.showSku && product.sku ? `SKU: ${product.sku}` : '',
            cfg.showExpiry && product.expiryDate ? `EXP: ${product.expiryDate}` : '',
            cfg.showGstInclTag ? (product.gstInclusive ? 'Incl. of all taxes' : '+GST') : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      )}
    </div>
  );
};

export const BarcodeLabelPrinterModal: React.FC<BarcodeLabelPrinterModalProps> = ({
  tenant,
  products,
  initialProduct,
  onClose,
}) => {
  const [cfg, setCfg] = useState<LabelPrintConfig>(DEFAULT_LABEL_PRINT_CONFIG);
  const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>({});
  const setNumericDraft = (key: string, raw: string) => {
    setNumericDrafts((prev) => ({ ...prev, [key]: raw }));
    if (raw.trim() === '' || !Number.isFinite(Number(raw))) return;

    const value = Number(raw);
    if (key.startsWith('cfg:')) {
      const field = key.slice(4) as 'labelWidthMm' | 'labelHeightMm' | 'columns' | 'horizontalGapMm' | 'darkness';
      const limits: Record<typeof field, { min: number; max: number; integer?: boolean }> = {
        labelWidthMm: { min: 20, max: 150 },
        labelHeightMm: { min: 12, max: 120 },
        columns: { min: 1, max: 5, integer: true },
        horizontalGapMm: { min: 0, max: 15 },
        darkness: { min: 1, max: 15, integer: true },
      };
      const limit = limits[field];
      if (value >= limit.min && value <= limit.max && (!limit.integer || Number.isInteger(value))) {
        setCfg((prev) => ({ ...prev, preset: 'custom', [field]: value }));
      }
    } else if (key.startsWith('copies:')) {
      if (Number.isInteger(value) && value >= 0 && value <= 2000) {
        const productId = key.slice(7);
        setQueue((prev) => prev.map((item) => item.product.id === productId ? { ...item, copies: value } : item));
      }
    }
  };
  const hasInvalidNumericDrafts = () => Object.entries(numericDrafts).some(([key, raw]) => {
    if (raw.trim() === '' || !Number.isFinite(Number(raw))) return true;
    const value = Number(raw);
    if (key.startsWith('copies:')) return !Number.isInteger(value) || value < 0 || value > 2000;
    if (key.startsWith('cfg:')) {
      const field = key.slice(4);
      const limits: Record<string, { min: number; max: number; integer?: boolean }> = {
        labelWidthMm: { min: 20, max: 150 },
        labelHeightMm: { min: 12, max: 120 },
        columns: { min: 1, max: 5, integer: true },
        horizontalGapMm: { min: 0, max: 15 },
        darkness: { min: 1, max: 15, integer: true },
      };
      const limit = limits[field];
      return !limit || value < limit.min || value > limit.max || Boolean(limit.integer && !Number.isInteger(value));
    }
    return true;
  });
  const [queue, setQueue] = useState<LabelQueueItem[]>(() => {
    if (initialProduct) return [{ product: initialProduct, copies: 10 }];
    if (products.length > 0) return [{ product: products[0], copies: 10 }];
    return [];
  });
  const [pickerProductId, setPickerProductId] = useState<string>(
    products.find((p) => p.id !== initialProduct?.id)?.id || products[0]?.id || ''
  );
  const [pickerCopies, setPickerCopies] = useState<string>('10');
  const [showRawPreview, setShowRawPreview] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [sendingSerial, setSendingSerial] = useState(false);
  const [printingDriver, setPrintingDriver] = useState(false);

  const totalLabels = useMemo(
    () => queue.reduce((sum, item) => sum + Math.max(0, Math.floor(item.copies || 0)), 0),
    [queue]
  );

  const rawCommands = useMemo(() => {
    if (!showRawPreview && queue.length === 0) return '';
    return generateThermalLabelCommands(queue, tenant, cfg);
  }, [queue, tenant, cfg, showRawPreview]);

  const applyPreset = (presetId: LabelPresetId) => {
    if (presetId === 'custom') {
      setCfg((prev) => ({ ...prev, preset: 'custom' }));
      return;
    }
    setCfg((prev) => ({
      ...prev,
      preset: presetId,
      ...LABEL_PRESETS[presetId],
    }));
  };

  const addProductToQueue = (productId: string, copies: number) => {
    const prod = products.find((p) => p.id === productId);
    if (!prod) return;
    const safeCopies = Math.max(1, Math.min(2000, Math.floor(copies || 1)));
    setQueue((prev) => {
      const idx = prev.findIndex((q) => q.product.id === prod.id);
      if (idx >= 0) {
        return prev.map((q, i) =>
          i === idx ? { ...q, copies: Math.min(2000, q.copies + safeCopies) } : q
        );
      }
      return [...prev, { product: prod, copies: safeCopies }];
    });
  };

  const updateCopies = (productId: string, copies: number) => {
    const safe = Math.max(0, Math.min(2000, Math.floor(copies || 0)));
    setQueue((prev) => prev.map((q) => (q.product.id === productId ? { ...q, copies: safe } : q)));
    setNumericDrafts((prev) => {
      const next = { ...prev };
      delete next[`copies:${productId}`];
      return next;
    });
  };

  const removeFromQueue = (productId: string) => {
    setQueue((prev) => prev.filter((q) => q.product.id !== productId));
    setNumericDrafts((prev) => { const next = { ...prev }; delete next[`copies:${productId}`]; return next; });
  };

  const setAllCopies = (n: number) => {
    setQueue((prev) => prev.map((q) => ({ ...q, copies: n })));
    setNumericDrafts((prev) => { const next = { ...prev }; Object.keys(next).filter((key) => key.startsWith('copies:')).forEach((key) => delete next[key]); return next; });
  };

  const validateNumericDrafts = () => {
    if (hasInvalidNumericDrafts()) {
      setStatusMsg({ type: 'err', text: 'Complete every numeric field before printing or exporting.' });
      return false;
    }
    return true;
  };

  const handlePrintDriver = async () => {
    if (!validateNumericDrafts()) return;
    if (totalLabels <= 0) {
      setStatusMsg({ type: 'err', text: 'Add at least 1 label copy to print.' });
      return;
    }
    setPrintingDriver(true);
    setStatusMsg(null);
    try {
      const res = await printBatchBarcodeLabelsViaDriver(queue, tenant, cfg);
      if (!res.triggered) {
        downloadBatchBarcodeLabelsPDF(queue, tenant, cfg);
        setStatusMsg({
          type: 'ok',
          text: `Browser print dialog was blocked here, so an exact-mm PDF (${totalLabels} label${totalLabels > 1 ? 's' : ''}) was downloaded instead. Open and print at 100% / Actual Size.`,
        });
      } else if (res.inEmbeddedFrame) {
        setStatusMsg({
          type: 'ok',
          text: `Sent ${totalLabels} barcode label${totalLabels > 1 ? 's' : ''} to the printer dialog (select your label printer at 100% / Actual Size). If this embedded preview suppresses print popups, click "Save Exact-mm PDF" or open the app in a full browser tab.`,
        });
      } else {
        setStatusMsg({
          type: 'ok',
          text: `Sent ${totalLabels} barcode label${totalLabels > 1 ? 's' : ''} to system label printer dialog. Select your dedicated barcode printer & choose "Actual Size / 100%".`,
        });
      }
    } finally {
      setPrintingDriver(false);
    }
  };

  const handleDownloadPdf = () => {
    if (!validateNumericDrafts()) return;
    if (totalLabels <= 0) {
      setStatusMsg({ type: 'err', text: 'Add at least 1 label copy to export PDF.' });
      return;
    }
    downloadBatchBarcodeLabelsPDF(queue, tenant, cfg);
    setStatusMsg({
      type: 'ok',
      text: `Downloaded exact-mm PDF with ${totalLabels} barcode label${totalLabels > 1 ? 's' : ''}.`,
    });
  };

  const handleDirectUsbThermalSend = async () => {
    if (!validateNumericDrafts()) return;
    if (totalLabels <= 0) {
      setStatusMsg({ type: 'err', text: 'Add at least 1 label copy to print.' });
      return;
    }
    setSendingSerial(true);
    setStatusMsg(null);
    try {
      const cmds = generateThermalLabelCommands(queue, tenant, cfg);
      const res = await sendRawCommandsToSerialLabelPrinter(cmds, 9600);
      setStatusMsg({ type: res.ok ? 'ok' : 'err', text: res.message });
    } finally {
      setSendingSerial(false);
    }
  };

  const handleDownloadRaw = () => {
    if (!validateNumericDrafts() || totalLabels <= 0) return;
    const cmds = generateThermalLabelCommands(queue, tenant, cfg);
    downloadRawLabelFile(cmds, cfg.printerLanguage, tenant.businessName);
    setStatusMsg({
      type: 'ok',
      text: `Downloaded raw ${cfg.printerLanguage} command file for ${totalLabels} label(s).`,
    });
  };

  const previewProduct = queue[0]?.product || initialProduct || products[0] || null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-4">
      <div className="w-full max-w-5xl max-h-[94vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-600/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Barcode className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                Barcode Label Printing Machine & Batch Studio
              </h3>
              <p className="text-[11px] text-slate-500">
                Dedicated thermal label printers (TSC, TVS, Zebra, Rugtek, Xprinter) & A4 sticker sheets · Print any quantity at once
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Column: Multi-Product Print Queue (7 cols) */}
          <div className="lg:col-span-7 space-y-4">
            {/* Add Product to Batch Queue */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-emerald-600" />
                  1. Build Batch Label Queue
                </span>
                <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  Total: {totalLabels} label{totalLabels === 1 ? '' : 's'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={pickerProductId}
                  onChange={(e) => setPickerProductId(e.target.value)}
                  className="flex-1 min-w-[180px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {p.barcode || p.sku} ({formatINR(p.sellingPrice)}/{p.unit})
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-500">Qty:</span>
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    value={pickerCopies}
                    onChange={(e) => setPickerCopies(e.target.value)}
                    className="w-20 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs font-mono font-semibold text-center"
                  />
                </div>
                <button
                  type="button"
                  disabled={!pickerCopies.trim() || !Number.isFinite(Number(pickerCopies)) || Number(pickerCopies) < 1 || Number(pickerCopies) > 2000}
                  onClick={() => addProductToQueue(pickerProductId, Number(pickerCopies))}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-xs font-semibold hover:opacity-90"
                >
                  <Plus className="w-3.5 h-3.5" /> Add to Queue
                </button>
              </div>
              {queue.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                  <span className="text-slate-500">Quick set all:</span>
                  {[5, 10, 20, 50, 100, 250].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setAllCopies(n)}
                      className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-emerald-500 font-mono"
                    >
                      {n}×
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setQueue((prev) =>
                        prev.map((q) => ({
                          ...q,
                          copies: Math.max(1, Math.min(2000, Math.round(q.product.currentStock || 1))),
                        }))
                      )
                    }
                    className="px-2 py-0.5 rounded border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30 font-medium"
                  >
                    Match Stock Qty
                  </button>
                </div>
              )}
            </div>

            {/* Queued Items Table */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {queue.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    Queue is empty. Pick a product above and enter the number of labels to print.
                  </div>
                ) : (
                  queue.map((item) => (
                    <div
                      key={item.product.id}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-slate-900 dark:text-white truncate">
                          {item.product.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          {item.product.barcode || item.product.sku} · {formatINR(item.product.sellingPrice)}/{item.product.unit.toUpperCase()}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateCopies(item.product.id, item.copies - 1)}
                          className="w-6 h-7 rounded border border-slate-300 dark:border-slate-700 font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min={0}
                          max={2000}
                          value={numericDrafts[`copies:${item.product.id}`] ?? String(item.copies)}
                          onChange={(e) => setNumericDraft(`copies:${item.product.id}`, e.target.value)}
                          className="w-16 text-center rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 py-1 font-mono font-bold"
                        />
                        <button
                          type="button"
                          onClick={() => updateCopies(item.product.id, item.copies + 1)}
                          className="w-6 h-7 rounded border border-slate-300 dark:border-slate-700 font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={() => updateCopies(item.product.id, item.copies + 10)}
                          className="px-1.5 h-7 rounded border border-slate-300 dark:border-slate-700 text-[10px] font-mono hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          +10
                        </button>
                        <button
                          type="button"
                          onClick={() => removeFromQueue(item.product.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600"
                          title="Remove from queue"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Label Roll / Printer Machine Configuration */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                2. Label Roll Size & Dedicated Printer Setup
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 font-medium">
                  Label Roll / Sheet Preset
                  <select
                    value={cfg.preset}
                    onChange={(e) => applyPreset(e.target.value as LabelPresetId)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                  >
                    {(Object.entries(LABEL_PRESETS) as [Exclude<LabelPresetId, 'custom'>, (typeof LABEL_PRESETS)[Exclude<LabelPresetId, 'custom'>]][]).map(
                      ([id, meta]) => (
                        <option key={id} value={id}>
                          {meta.name}
                        </option>
                      )
                    )}
                    <option value="custom">Custom Label Dimensions (mm)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1 font-medium">
                  Barcode Format
                  <select
                    value={cfg.barcodeFormat}
                    onChange={(e) =>
                      setCfg({ ...cfg, barcodeFormat: e.target.value as LabelPrintConfig['barcodeFormat'] })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                  >
                    <option value="CODE128">CODE 128 (Universal Retail)</option>
                    <option value="EAN13">EAN-13 (13-Digit Supermarket)</option>
                    <option value="CODE39">CODE 39 (Hardware / Industrial)</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <label className="flex flex-col gap-1 text-[11px]">
                  Width (mm)
                  <input
                    type="number"
                    step="0.5"
                    min="20"
                    max="150"
                    value={numericDrafts['cfg:labelWidthMm'] ?? String(cfg.labelWidthMm)}
                    onChange={(e) => setNumericDraft('cfg:labelWidthMm', e.target.value)}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px]">
                  Height (mm)
                  <input
                    type="number"
                    step="0.5"
                    min="12"
                    max="120"
                    value={numericDrafts['cfg:labelHeightMm'] ?? String(cfg.labelHeightMm)}
                    onChange={(e) => setNumericDraft('cfg:labelHeightMm', e.target.value)}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px]">
                  Columns Across
                  <input
                    type="number"
                    min="1"
                    max="5"
                    value={numericDrafts['cfg:columns'] ?? String(cfg.columns)}
                    onChange={(e) => setNumericDraft('cfg:columns', e.target.value)}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px]">
                  Gap (mm)
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="15"
                    value={numericDrafts['cfg:horizontalGapMm'] ?? String(cfg.horizontalGapMm)}
                    onChange={(e) => setNumericDraft('cfg:horizontalGapMm', e.target.value)}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono"
                  />
                </label>
              </div>

              {/* Fields on Label */}
              <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
                {(
                  [
                    ['showShopName', 'Shop Name'],
                    ['showProductName', 'Product Name'],
                    ['showSellingPrice', 'Selling Rate'],
                    ['showMrp', 'MRP'],
                    ['showSku', 'SKU Code'],
                    ['showExpiry', 'Expiry Date'],
                    ['showGstInclTag', 'GST Note'],
                  ] as [keyof LabelPrintConfig, string][]
                ).map(([key, label]) => (
                  <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(cfg[key])}
                      onChange={(e) => setCfg({ ...cfg, [key]: e.target.checked })}
                      className="rounded text-emerald-600"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              {/* Dedicated Thermal Machine Protocol */}
              <div className="grid grid-cols-3 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <label className="flex flex-col gap-1 text-[11px]">
                  Label Machine Language
                  <select
                    value={cfg.printerLanguage}
                    onChange={(e) =>
                      setCfg({ ...cfg, printerLanguage: e.target.value as LabelPrintConfig['printerLanguage'] })
                    }
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5"
                  >
                    <option value="TSPL2">TSPL2 (TSC / TVS / Rugtek / Xprinter)</option>
                    <option value="ZPL2">ZPL II (Zebra Label Printers)</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-[11px]">
                  Printhead DPI
                  <select
                    value={cfg.dpi}
                    onChange={(e) => setCfg({ ...cfg, dpi: parseInt(e.target.value, 10) as 203 | 300 })}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono"
                  >
                    <option value={203}>203 DPI (Standard)</option>
                    <option value={300}>300 DPI (High Res)</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-[11px]">
                  Darkness (1–15)
                  <input
                    type="number"
                    min={1}
                    max={15}
                    value={numericDrafts['cfg:darkness'] ?? String(cfg.darkness)}
                    onChange={(e) => setNumericDraft('cfg:darkness', e.target.value)}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Right Column: Live Sticker Preview & Machine Print Actions (5 cols) */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Live Sticker Preview
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {cfg.labelWidthMm}×{cfg.labelHeightMm}mm · {cfg.columns}-Up
                </span>
              </div>

              {previewProduct ? (
                <div className="py-3">
                  <SingleLabelPreview product={previewProduct} tenant={tenant} cfg={cfg} />
                  {cfg.columns > 1 && (
                    <p className="text-[11px] text-center text-slate-500 mt-2.5">
                      Roll prints {cfg.columns} stickers side-by-side per row ({Math.ceil(totalLabels / Math.max(1, cfg.columns))} row{Math.ceil(totalLabels / Math.max(1, cfg.columns)) === 1 ? '' : 's'} for {totalLabels} labels)
                    </p>
                  )}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-slate-500">
                  Select a product to preview its barcode sticker.
                </div>
              )}

              {/* Optional Raw TSPL2/ZPL2 Command Inspector */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowRawPreview((v) => !v)}
                  className="text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-emerald-600 inline-flex items-center gap-1"
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  {showRawPreview ? 'Hide' : 'Inspect'} Raw {cfg.printerLanguage} Machine Commands
                </button>
                {showRawPreview && (
                  <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-slate-900 text-emerald-300 p-2.5 text-[10px] font-mono leading-relaxed">
                    {rawCommands || '// Add items to queue to generate printer commands'}
                  </pre>
                )}
              </div>
            </div>

            {statusMsg && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-xs border flex items-start gap-2 ${
                  statusMsg.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                }`}
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{statusMsg.text}</span>
              </div>
            )}

            {/* Output & Separate Label Machine Actions */}
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={totalLabels <= 0 || printingDriver}
                onClick={() => void handlePrintDriver()}
                className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-40 inline-flex items-center justify-center gap-2"
              >
                <Printer className="w-4 h-4" />
                {printingDriver
                  ? 'Preparing Barcode Labels...'
                  : `Print ${totalLabels} Label${totalLabels === 1 ? '' : 's'} via Label Printer Driver`}
              </button>

              <button
                type="button"
                disabled={totalLabels <= 0 || sendingSerial}
                onClick={() => void handleDirectUsbThermalSend()}
                className="w-full py-2.5 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-semibold hover:opacity-90 disabled:opacity-40 inline-flex items-center justify-center gap-2"
              >
                <Cable className="w-4 h-4 text-emerald-400" />
                {sendingSerial
                  ? 'Sending to USB Label Printer...'
                  : `Direct USB Serial Send (${cfg.printerLanguage} · ${totalLabels}×)`}
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={totalLabels <= 0}
                  onClick={handleDownloadPdf}
                  className="py-2 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Save Exact-mm PDF
                </button>
                <button
                  type="button"
                  disabled={totalLabels <= 0}
                  onClick={handleDownloadRaw}
                  className="py-2 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Export .{cfg.printerLanguage === 'ZPL2' ? 'zpl' : 'tspl'} File
                </button>
              </div>
              <p className="text-[10px] text-slate-500 leading-relaxed">
                Tip: In the system print dialog, choose your separate thermal barcode label printer (e.g. TSC TTP-244, TVS LP-46, Zebra ZD220) and set scale to 100% / Actual Size.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
