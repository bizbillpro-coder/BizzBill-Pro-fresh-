import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  Barcode,
  Camera,
  CheckCircle2,
  Download,
  Edit2,
  Loader2,
  Plus,
  Printer,
  Scale,
  ScanBarcode,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { lookupProductByBarcode } from '../engines/barcodeLookup';
import { parseProductCsv } from '../engines/productCsvImport';
import { formatDateDisplay, formatINR } from '../engines/financial';
import { exportTableCSV } from '../engines/receiptPdf';
import {
  adjustProductStock,
  deleteProductDoc,
  makeId,
  recordAuditLog,
  saveProduct,
} from '../services/firestoreService';
import { BarcodeLabelPrinterModal } from './BarcodeLabelPrinterModal';
import type {
  Product,
  RolePermissions,
  StockMovement,
  Tenant,
  UnitType,
} from '../types';

interface ProductsInventoryViewProps {
  tenant: Tenant;
  products: Product[];
  stockMovements: StockMovement[];
  actorUid: string;
  actorName: string;
  permissions: RolePermissions;
  onProductStockChanged?: (productId: string, newStock: number) => void;
}

const EMPTY_FORM: Omit<Product, 'id' | 'tenantId' | 'createdAt' | 'updatedAt'> = {
  name: '',
  sku: '',
  barcode: '',
  category: 'Groceries',
  brand: '',
  hsn: '',
  gstRate: 5,
  gstInclusive: true,
  purchasePrice: 0,
  sellingPrice: 0,
  mrp: 0,
  unit: 'pcs',
  isWeightBased: false,
  defaultWeightMethod: 'manual',
  openingStock: 0,
  currentStock: 0,
  minStock: 5,
  expiryDate: '',
  description: '',
};

export const ProductsInventoryView: React.FC<ProductsInventoryViewProps> = ({
  tenant,
  products,
  stockMovements,
  actorUid,
  actorName,
  permissions,
  onProductStockChanged,
}) => {
  const [subTab, setSubTab] = useState<'catalog' | 'movements'>('catalog');
  const subTabHistoryRef = useRef<Array<'catalog' | 'movements'>>([]);
  const navigateSubTab = (next: 'catalog' | 'movements') => {
    if (next === subTab) return;
    subTabHistoryRef.current.push(subTab);
    setSubTab(next);
  };
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out' | 'weight' | 'expiring'>('all');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleteSaving, setDeleteSaving] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  type NumericProductField = 'purchasePrice' | 'sellingPrice' | 'mrp' | 'currentStock' | 'minStock';
  const [numericDrafts, setNumericDrafts] = useState<Partial<Record<NumericProductField, string>>>({});
  const updateNumericDraft = (field: NumericProductField, raw: string) => {
    setNumericDrafts((prev) => ({ ...prev, [field]: raw }));
    const parsed = Number.parseFloat(raw);
    const value = Number.isFinite(parsed) ? parsed : 0;
    setForm((prev) => ({
      ...prev,
      [field]: value,
      ...(field === 'currentStock' && !editingProduct ? { openingStock: value } : {}),
    }));
  };
  const clearNumericDraft = (field: NumericProductField) => {
    setNumericDrafts((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };
  const [saving, setSaving] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [csvImportStatus, setCsvImportStatus] = useState<string | null>(null);

  // Stock Adjustment modal
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('0');
  const [adjustNote, setAdjustNote] = useState('');
  const [adjustError, setAdjustError] = useState('');
  const adjustAttemptRef = useRef<{ fingerprint: string; key: string; reference: string } | null>(null);

  // Dedicated Barcode Label Printing Studio modal (single or multi-product batch)
  const [showLabelStudio, setShowLabelStudio] = useState(false);
  const [labelStudioInitialProduct, setLabelStudioInitialProduct] = useState<Product | null>(null);

  // Barcode Scan Auto-Fill state inside Add/Edit Product modal
  const [scanInput, setScanInput] = useState('');
  const [scanLoading, setScanLoading] = useState(false);
  const [scanStatus, setScanStatus] = useState<{
    tone: 'ok' | 'info' | 'warn';
    title: string;
    detail: string;
    existingProduct?: Product;
  } | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanRafRef = useRef<number | null>(null);

  const stopCamera = () => {
    if (scanRafRef.current !== null) {
      cancelAnimationFrame(scanRafRef.current);
      scanRafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!showForm) {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [showForm]);

  // Android Back closes the topmost product overlay first. Form values remain
   // in component state when the editor is dismissed, avoiding accidental loss.
  useEffect(() => {
    const handleNestedBack = (event: Event) => {
      if (deleteTarget) {
        event.preventDefault();
        if (!deleteSaving) setDeleteTarget(null);
      } else if (showLabelStudio) {
        event.preventDefault();
        setShowLabelStudio(false);
      } else if (adjustTarget) {
        event.preventDefault();
        setAdjustTarget(null);
      } else if (showForm) {
        event.preventDefault();
        stopCamera();
        setShowForm(false);
      } else if (selectedProduct) {
        event.preventDefault();
        setSelectedProduct(null);
      } else if (subTabHistoryRef.current.length) {
        event.preventDefault();
        setSubTab(subTabHistoryRef.current.pop()!);
      }
    };
    window.addEventListener('bizbill:back', handleNestedBack);
    return () => window.removeEventListener('bizbill:back', handleNestedBack);
  }, [deleteTarget, deleteSaving, showLabelStudio, adjustTarget, showForm, selectedProduct]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const soonDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    return products.filter((p) => {
      if (stockFilter === 'low' && !(p.currentStock > 0 && p.currentStock <= p.minStock)) return false;
      if (stockFilter === 'out' && p.currentStock > 0) return false;
      if (stockFilter === 'weight' && !p.isWeightBased) return false;
      if (stockFilter === 'expiring' && (!p.expiryDate || p.expiryDate > soonDate)) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.hsn.toLowerCase().includes(q)
      );
    });
  }, [products, search, stockFilter]);

  const totalValuation = useMemo(
    () => products.reduce((s, p) => s + Math.max(0, p.currentStock) * (p.purchasePrice || p.sellingPrice), 0),
    [products]
  );

  const openNewForm = (focusScanner = false) => {
    stopCamera();
    setEditingProduct(null);
    setNumericDrafts({});
    setScanInput('');
    setScanStatus(null);
    setCameraError(null);
    const nextSku = String(products.length + 101).padStart(5, '0');
    setForm({
      ...EMPTY_FORM,
      sku: nextSku,
      barcode: focusScanner ? '' : `89010100${nextSku}`,
      gstInclusive: tenant.regionalConfig?.defaultGstInclusive ?? true,
    });
    setShowForm(true);
    if (focusScanner) {
      setTimeout(() => scanInputRef.current?.focus(), 60);
    }
  };

  const openEditForm = (p: Product) => {
    stopCamera();
    setEditingProduct(p);
    setNumericDrafts({});
    setScanInput(p.barcode || '');
    setScanStatus(null);
    setCameraError(null);
    setForm({
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      category: p.category,
      brand: p.brand,
      hsn: p.hsn,
      gstRate: p.gstRate,
      gstInclusive: p.gstInclusive,
      purchasePrice: p.purchasePrice,
      sellingPrice: p.sellingPrice,
      mrp: p.mrp,
      unit: p.unit,
      isWeightBased: p.isWeightBased,
      defaultWeightMethod: p.defaultWeightMethod,
      openingStock: p.openingStock,
      currentStock: p.currentStock,
      minStock: p.minStock,
      expiryDate: p.expiryDate,
      description: p.description,
    });
    setShowForm(true);
  };

  const handleBarcodeLookup = async (rawCode: string) => {
    const code = rawCode.trim().replace(/\s+/g, '');
    if (!code) return;
    setScanInput(code);
    setScanLoading(true);
    setScanStatus(null);
    setCameraError(null);

    try {
      // 1. Check if this barcode already exists in shop catalog (avoid duplicates)
      const existing = products.find(
        (p) =>
          p.id !== editingProduct?.id &&
          (p.barcode.trim().toLowerCase() === code.toLowerCase() ||
            p.sku.trim().toLowerCase() === code.toLowerCase())
      );

      if (existing) {
        setScanStatus({
          tone: 'warn',
          title: `Already in inventory: ${existing.name}`,
          detail: `Stock: ${existing.currentStock} ${existing.unit.toUpperCase()} · Rate ${formatINR(existing.sellingPrice)}. Click below to edit or restock instead of duplicating.`,
          existingProduct: existing,
        });
        setForm((prev) => ({ ...prev, barcode: code }));
        return;
      }

      // 2. Look up product details across local Indian FMCG DB + Open Food/Products Facts
      const result = await lookupProductByBarcode(code);
      const derivedSku = code.length >= 5 ? code.slice(-5) : form.sku || code;

      setForm((prev) => ({
        ...prev,
        barcode: result.barcode,
        sku: prev.sku || derivedSku,
        name: result.found && result.name ? result.name : prev.name,
        brand: result.found && result.brand ? result.brand : prev.brand,
        category: result.found && result.category ? result.category : prev.category,
        hsn: result.found && result.hsn ? result.hsn : prev.hsn,
        gstRate: result.found ? result.gstRate : prev.gstRate,
        unit: result.found ? result.unit : prev.unit,
        isWeightBased: result.found ? result.isWeightBased : prev.isWeightBased,
        mrp: result.mrp ?? prev.mrp,
        sellingPrice: result.sellingPrice ?? prev.sellingPrice,
        description: result.description || prev.description,
      }));

      if (result.found) {
        const sourceLabel =
          result.source === 'local_india_db'
            ? 'Indian Retail Barcode DB'
            : result.source === 'open_food_facts'
            ? 'Open Food Facts'
            : 'Open Products Facts';
        setScanStatus({
          tone: 'ok',
          title: `Auto-filled from ${sourceLabel}`,
          detail: `${result.name}${result.brand ? ` (${result.brand})` : ''} · Category: ${result.category} · HSN ${result.hsn || '—'} · GST ${result.gstRate}%. Verify price & stock, then save.`,
        });
      } else {
        setScanStatus({
          tone: 'info',
          title: `Barcode ${code} captured`,
          detail:
            'Not found in public barcode catalogs. Barcode has been filled — enter the product name, selling price, and stock to save it to your store catalog.',
        });
      }
    } finally {
      setScanLoading(false);
    }
  };

  const startCameraScan = async () => {
    setCameraError(null);
    if (cameraActive) {
      stopCamera();
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access is not available in this browser. Use a USB/Bluetooth barcode scanner or type the barcode above.');
      return;
    }
    const BarcodeDetectorCtor = (window as unknown as { BarcodeDetector?: new (opts?: { formats?: string[] }) => { detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>> } }).BarcodeDetector;
    if (!BarcodeDetectorCtor) {
      setCameraError('Live camera barcode decoding is supported in Chrome / Edge / Android Chrome. You can scan anytime with a USB/Bluetooth barcode gun in the box above.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      // Attach video stream once the video element mounts
      setTimeout(() => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        void video.play().catch(() => undefined);

        const detector = new BarcodeDetectorCtor({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'],
        });

        let lastTick = 0;
        const detectFrame = async (ts: number) => {
          if (!streamRef.current || !videoRef.current) return;
          if (ts - lastTick >= 220 && videoRef.current.readyState >= 2) {
            lastTick = ts;
            try {
              const codes = await detector.detect(videoRef.current);
              const hit = codes.find((c) => c.rawValue && c.rawValue.trim().length >= 4);
              if (hit?.rawValue) {
                stopCamera();
                void handleBarcodeLookup(hit.rawValue);
                return;
              }
            } catch {
              // ignore transient decode frame errors
            }
          }
          scanRafRef.current = requestAnimationFrame((nextTs) => {
            void detectFrame(nextTs);
          });
        };

        scanRafRef.current = requestAnimationFrame((ts) => {
          void detectFrame(ts);
        });
      }, 80);
    } catch (err) {
      stopCamera();
      setCameraError(
        err instanceof Error
          ? `Camera could not start (${err.message}). Check camera permission or use a USB barcode scanner.`
          : 'Camera permission denied or unavailable.'
      );
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    try {
      await saveProduct(tenant.id, form, editingProduct?.id);
      await recordAuditLog(
        tenant.id,
        actorUid,
        actorName,
        editingProduct ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED',
        form.name,
        `Rate ₹${form.sellingPrice}/${form.unit} · GST ${form.gstRate}% · Stock ${form.currentStock}`
      );
      setShowForm(false);
      setNumericDrafts({});
      setSelectedProduct(null);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!permissions.deleteProducts || !deleteTarget || deleteSaving) return;
    setDeleteSaving(true);
    setDeleteError('');
    try {
      await deleteProductDoc(tenant.id, deleteTarget.id);
      await recordAuditLog(tenant.id, actorUid, actorName, 'PRODUCT_DELETED', deleteTarget.name, `SKU ${deleteTarget.sku}`);
      setDeleteTarget(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Product could not be deleted. Please try again.');
    } finally {
      setDeleteSaving(false);
    }
  };

  const handleAdjustStock = async () => {
    if (!adjustTarget) return;
    const delta = parseFloat(adjustDelta);
    if (!Number.isFinite(delta) || delta === 0) return;
    const note = adjustNote || 'Manual stock adjustment';
    const fingerprint = JSON.stringify({ tenantId: tenant.id, productId: adjustTarget.id, delta, note });
    const previousAttempt = adjustAttemptRef.current;
    const attempt = previousAttempt?.fingerprint === fingerprint
      ? previousAttempt
      : { fingerprint, key: makeId('stk'), reference: `ADJ-${Date.now().toString(36).toUpperCase()}` };
    adjustAttemptRef.current = attempt;
    setSaving(true);
    setAdjustError('');
    try {
      const nextStock = await adjustProductStock(
        tenant.id,
        adjustTarget,
        delta,
        'adjustment',
        attempt.reference,
        note,
        attempt.key
      );
      onProductStockChanged?.(adjustTarget.id, nextStock);
      await recordAuditLog(
        tenant.id,
        actorUid,
        actorName,
        'STOCK_ADJUSTED',
        adjustTarget.name,
        `Delta ${delta > 0 ? '+' : ''}${delta} ${adjustTarget.unit} (${note})`
      );
      adjustAttemptRef.current = null;
      setAdjustTarget(null);
      setAdjustDelta('0');
      setAdjustNote('');
    } catch (error) {
      setAdjustError(error instanceof Error ? error.message : 'Stock adjustment failed. Retry without closing this form.');
    } finally {
      setSaving(false);
    }
  };

  const handleCsvExport = () => {
    exportTableCSV(
      `bizbill_products_${tenant.businessName.replace(/\s+/g, '_')}.csv`,
      ['Name', 'SKU', 'Barcode', 'Category', 'HSN', 'GST%', 'Purchase', 'Selling', 'MRP', 'Unit', 'WeightBased', 'CurrentStock', 'MinStock', 'Expiry'],
      filtered.map((p) => [
        p.name,
        p.sku,
        p.barcode,
        p.category,
        p.hsn,
        p.gstRate,
        p.purchasePrice,
        p.sellingPrice,
        p.mrp,
        p.unit,
        p.isWeightBased ? 'Yes' : 'No',
        p.currentStock,
        p.minStock,
        p.expiryDate,
      ])
    );
  };

  const handleCsvImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImportingCsv(true);
    setCsvImportStatus(null);
    try {
      const records = parseProductCsv(await file.text());
      if (records.length === 0) {
        setCsvImportStatus('The CSV file has no product rows. Add a header row and at least one product.');
        return;
      }

      const existingSkus = new Set(products.map((p) => p.sku.trim().toLowerCase()).filter(Boolean));
      const existingBarcodes = new Set(products.map((p) => p.barcode.trim()).filter(Boolean));
      let imported = 0;
      let duplicates = 0;
      const problems: string[] = [];

      for (const record of records) {
        if (record.errors.length) {
          problems.push('Row ' + record.rowNumber + ': ' + record.errors.join(', '));
          continue;
        }
        const skuKey = record.sku.trim().toLowerCase();
        const barcodeKey = record.barcode.trim();
        if ((skuKey && existingSkus.has(skuKey)) || (barcodeKey && existingBarcodes.has(barcodeKey))) {
          duplicates += 1;
          problems.push('Row ' + record.rowNumber + ': duplicate SKU or barcode — skipped');
          continue;
        }

        await saveProduct(tenant.id, {
          ...EMPTY_FORM,
          name: record.name,
          sku: record.sku,
          barcode: record.barcode,
          category: record.category,
          brand: record.brand,
          hsn: record.hsn,
          gstRate: record.gstRate,
          purchasePrice: record.purchasePrice,
          sellingPrice: record.sellingPrice,
          mrp: record.mrp,
          unit: record.unit,
          isWeightBased: record.isWeightBased,
          currentStock: record.currentStock,
          openingStock: record.currentStock,
          minStock: record.minStock,
          expiryDate: record.expiryDate,
          description: record.description,
        });
        if (skuKey) existingSkus.add(skuKey);
        if (barcodeKey) existingBarcodes.add(barcodeKey);
        imported += 1;
      }

      if (imported > 0) {
        await recordAuditLog(
          tenant.id,
          actorUid,
          actorName,
          'PRODUCTS_IMPORTED',
          file.name,
          imported + ' products imported; ' + (records.length - imported) + ' rows skipped.'
        );
      }
      const skipped = records.length - imported;
      setCsvImportStatus(
        imported + ' products imported. ' + skipped + ' rows skipped' +
        (duplicates ? ' (' + duplicates + ' duplicates)' : '') +
        (problems.length ? '. First issue: ' + problems[0] : '.')
      );
    } catch (error) {
      setCsvImportStatus(error instanceof Error ? 'Import failed: ' + error.message : 'Import failed. Check the CSV file and try again.');
    } finally {
      input.value = '';
      setImportingCsv(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => navigateSubTab('catalog')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition ${
              subTab === 'catalog'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Product Catalog ({products.length})
          </button>
          <button
            type="button"
            onClick={() => navigateSubTab('movements')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition ${
              subTab === 'movements'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Stock Movement History ({stockMovements.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular mr-2">
            Valuation: <strong className="text-slate-900 dark:text-white">{formatINR(totalValuation)}</strong>
          </span>
          <div className="relative inline-flex items-center">
            <div
              aria-hidden="true"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <Upload className="w-3.5 h-3.5" />
              {importingCsv ? 'Importing CSV…' : 'Import CSV'}
            </div>
            <input
              type="file"
              accept=".csv,text/csv,application/vnd.ms-excel"
              aria-label="Choose product CSV file"
              onChange={handleCsvImport}
              disabled={importingCsv}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            />
          </div>
          <button
            type="button"
            onClick={handleCsvExport}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => {
              setLabelStudioInitialProduct(null);
              setShowLabelStudio(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Barcode Labels
          </button>
          <button
            type="button"
            onClick={() => openNewForm(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/40 text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40"
          >
            <ScanBarcode className="w-3.5 h-3.5" />
            Scan Barcode to Add
          </button>
          <button
            type="button"
            onClick={() => openNewForm(false)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Product
          </button>
        </div>
      </div>

      {csvImportStatus && (
        <div role="status" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-700 dark:text-slate-300">
          {csvImportStatus}
        </div>
      )}

      {subTab === 'catalog' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, SKU, barcode, HSN, category..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>

            <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(
                [
                  ['all', 'All'],
                  ['weight', 'Weight-Based'],
                  ['low', 'Low Stock'],
                  ['out', 'Out of Stock'],
                  ['expiring', 'Expiring ≤30d'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStockFilter(key)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                    stockFilter === key
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Product</th>
                    <th className="py-2.5 px-4 font-medium">SKU / Barcode</th>
                    <th className="py-2.5 px-4 font-medium">Category · HSN</th>
                    <th className="py-2.5 px-4 font-medium text-right">Purchase</th>
                    <th className="py-2.5 px-4 font-medium text-right">Selling / Unit</th>
                    <th className="py-2.5 px-4 font-medium text-right">GST</th>
                    <th className="py-2.5 px-4 font-medium text-right">Stock</th>
                    <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                  {filtered.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4">
                        <button type="button" onClick={() => setSelectedProduct(p)} className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5 text-left hover:text-emerald-700 dark:hover:text-emerald-400">
                          {p.name}
                          {p.isWeightBased && <Scale className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                        </button>
                        {p.expiryDate && (
                          <div className="text-[11px] text-slate-500">
                            Exp: {formatDateDisplay(p.expiryDate, tenant.regionalConfig?.dateFormat)}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                        <div>{p.sku}</div>
                        <div className="text-[10px] text-slate-400">{p.barcode}</div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                        <div>{p.category}</div>
                        <div className="text-[11px] text-slate-400">HSN {p.hsn || '—'}</div>
                      </td>
                      <td className="py-2.5 px-4 text-right text-slate-600 dark:text-slate-400">
                        {formatINR(p.purchasePrice)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-semibold text-slate-900 dark:text-white">
                        {formatINR(p.sellingPrice)}/{p.unit.toUpperCase()}
                      </td>
                      <td className="py-2.5 px-4 text-right text-slate-600 dark:text-slate-400">
                        {p.gstRate}% {p.gstInclusive ? 'Incl' : 'Excl'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-semibold">
                        <span
                          className={
                            p.currentStock <= 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : p.currentStock <= p.minStock
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }
                        >
                          {p.currentStock.toFixed(p.isWeightBased ? 3 : 0)} {p.unit.toUpperCase()}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          {permissions.adjustStock && (
                            <button
                              type="button"
                              onClick={() => { adjustAttemptRef.current = null; setAdjustError(''); setAdjustTarget(p); }}
                              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                              title="Adjust Stock"
                            >
                              <ArrowUpDown className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setLabelStudioInitialProduct(p);
                              setShowLabelStudio(true);
                            }}
                            className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            title="Print Barcode Labels (Single or Batch)"
                          >
                            <Barcode className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditForm(p)}
                            className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            title="Edit Product"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          {permissions.deleteProducts && (
                            <button
                              type="button"
                              onClick={() => { setDeleteTarget(p); setDeleteError(''); }}
                              className="p-1.5 rounded-md border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                              title="Delete Product"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {subTab === 'movements' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Timestamp</th>
                  <th className="py-2.5 px-4 font-medium">Product</th>
                  <th className="py-2.5 px-4 font-medium">Type</th>
                  <th className="py-2.5 px-4 font-medium text-right">Delta</th>
                  <th className="py-2.5 px-4 font-medium text-right">Prev → New</th>
                  <th className="py-2.5 px-4 font-medium">Reference / Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                {stockMovements.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500">
                      Stock movements will appear here automatically as sales, purchases, and adjustments occur.
                    </td>
                  </tr>
                ) : (
                  stockMovements.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2.5 px-4 text-slate-500 font-mono text-[11px]">
                        {m.createdAt.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white">
                        {m.productName}
                      </td>
                      <td className="py-2.5 px-4 uppercase text-[11px] text-slate-600 dark:text-slate-400">
                        {m.type.replace('_', ' ')}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono font-semibold ${
                          m.quantityDelta >= 0 ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {m.quantityDelta >= 0 ? '+' : ''}
                        {m.quantityDelta.toFixed(3)} {m.unit.toUpperCase()}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-600 dark:text-slate-400">
                        {m.previousStock.toFixed(3)} → {m.newStock.toFixed(3)}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                        <span className="font-mono text-slate-800 dark:text-slate-200">{m.reference}</span>
                        {m.note ? ` · ${m.note}` : ''}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4" role="presentation">
          <div role="alertdialog" aria-modal="true" aria-labelledby="delete-product-title" className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900 p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="rounded-full bg-rose-100 dark:bg-rose-950/50 p-2 text-rose-600"><Trash2 className="w-5 h-5" /></div>
              <div className="min-w-0">
                <h3 id="delete-product-title" className="text-base font-bold text-slate-900 dark:text-white">Delete product?</h3>
                <p className="mt-1 text-sm font-semibold text-slate-800 dark:text-slate-200 break-words">{deleteTarget.name}</p>
                <p className="text-xs text-slate-500">SKU: {deleteTarget.sku || '—'} · Barcode: {deleteTarget.barcode || '—'}</p>
              </div>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This removes the product from your active catalogue. Past invoices and stock movement records are not deleted. This action cannot be undone from this screen.
            </p>
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Deletion is allowed only when stock is exactly zero and no offline sales or stock changes are waiting to sync.
            </p>
            {deleteError && <p role="alert" className="text-xs text-rose-600">{deleteError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={deleteSaving} onClick={() => setDeleteTarget(null)} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm disabled:opacity-50">Keep Product</button>
              <button type="button" disabled={deleteSaving} onClick={() => void handleDelete()} className="px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-semibold disabled:opacity-50">{deleteSaving ? 'Deleting…' : 'Delete Product'}</button>
            </div>
          </div>
        </div>
      )}

      {/* PRODUCT DETAILS — opens before the editor in the navigation stack */}
      {selectedProduct && !showForm && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div><h3 className="text-lg font-bold">{selectedProduct.name}</h3><p className="text-xs text-slate-500">Product details</p></div>
              <button type="button" onClick={() => setSelectedProduct(null)} aria-label="Close product details"><X className="w-5 h-5 text-slate-400" /></button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              {([['SKU', selectedProduct.sku], ['Barcode', selectedProduct.barcode || '—'], ['Category', selectedProduct.category || '—'], ['Brand', selectedProduct.brand || '—'], ['HSN', selectedProduct.hsn || '—'], ['GST', `${selectedProduct.gstRate}% ${selectedProduct.gstInclusive ? 'inclusive' : 'exclusive'}`], ['Purchase price', formatINR(selectedProduct.purchasePrice)], ['Selling price', `${formatINR(selectedProduct.sellingPrice)} / ${selectedProduct.unit}`], ['MRP', formatINR(selectedProduct.mrp)], ['Current stock', `${selectedProduct.currentStock} ${selectedProduct.unit}`], ['Minimum stock', `${selectedProduct.minStock} ${selectedProduct.unit}`], ['Expiry', selectedProduct.expiryDate || '—']] as [string, string][]).map(([label, value]) => (
                <div key={label} className="rounded-lg bg-slate-50 dark:bg-slate-950 p-3 min-w-0"><div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div><div className="mt-1 font-semibold break-words">{value}</div></div>
              ))}
            </div>
            {selectedProduct.description && <p className="text-xs text-slate-600 dark:text-slate-400">{selectedProduct.description}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSelectedProduct(null)} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm">Close</button>
              {permissions.inventory && <button type="button" onClick={() => openEditForm(selectedProduct)} className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold inline-flex items-center gap-2"><Edit2 className="w-4 h-4" /> Edit Product</button>}
            </div>
          </div>
        </div>
      )}

      {/* ADD / EDIT PRODUCT MODAL */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {editingProduct ? `Edit Product · ${editingProduct.name}` : 'Add New Product'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  setShowForm(false);
                }}
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {/* BARCODE SCANNER AUTO-FILL BANNER */}
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  Scan Barcode to Auto-Fill Item Details
                </div>
                <div className="flex items-center gap-1 text-[10px] text-indigo-700 dark:text-indigo-300">
                  <span>Try sample:</span>
                  {[
                    ['Maggi', '8901058851427'],
                    ['Parle-G', '8901719110016'],
                    ['Colgate', '8901314010520'],
                  ].map(([label, code]) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => void handleBarcodeLookup(code)}
                      className="px-1.5 py-0.5 rounded bg-white/90 dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800 hover:border-indigo-500 font-medium"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[190px]">
                  <ScanBarcode className="w-4 h-4 text-indigo-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={scanInputRef}
                    type="text"
                    value={scanInput}
                    onChange={(e) => setScanInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleBarcodeLookup(scanInput);
                      }
                    }}
                    placeholder="Point USB/Bluetooth scanner here or type EAN/UPC barcode..."
                    className="w-full pl-8 pr-3 py-2 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-950 text-xs font-mono"
                  />
                </div>
                <button
                  type="button"
                  disabled={scanLoading || !scanInput.trim()}
                  onClick={() => void handleBarcodeLookup(scanInput)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                >
                  {scanLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {scanLoading ? 'Looking up...' : 'Auto-Fill'}
                </button>
                <button
                  type="button"
                  onClick={() => void startCameraScan()}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition ${
                    cameraActive
                      ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
                      : 'border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                  {cameraActive ? 'Stop Camera' : 'Camera Scan'}
                </button>
              </div>

              {cameraActive && (
                <div className="relative rounded-lg overflow-hidden bg-slate-950 border border-indigo-400/50">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="w-full max-h-48 object-cover"
                  />
                  <div className="absolute inset-x-6 top-1/2 -translate-y-1/2 h-0.5 bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                  <div className="absolute bottom-2 inset-x-0 text-center">
                    <span className="px-2.5 py-1 rounded bg-black/70 text-[10px] text-white">
                      Hold barcode steady inside frame — auto-fills immediately on scan
                    </span>
                  </div>
                </div>
              )}

              {cameraError && (
                <div className="text-[11px] text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-lg px-2.5 py-2 flex items-start gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{cameraError}</span>
                </div>
              )}

              {scanStatus && (
                <div
                  className={`rounded-lg px-3 py-2 text-[11px] border flex flex-wrap items-start justify-between gap-2 ${
                    scanStatus.tone === 'ok'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                      : scanStatus.tone === 'warn'
                      ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <div className="flex items-start gap-1.5 flex-1 min-w-[200px]">
                    {scanStatus.tone === 'ok' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <div className="font-semibold">{scanStatus.title}</div>
                      <div className="opacity-90 mt-0.5">{scanStatus.detail}</div>
                    </div>
                  </div>
                  {scanStatus.existingProduct && (
                    <button
                      type="button"
                      onClick={() => openEditForm(scanStatus.existingProduct!)}
                      className="px-2.5 py-1.5 rounded-md bg-amber-600 text-white font-semibold text-[11px] hover:bg-amber-700 shrink-0"
                    >
                      Edit / Restock Existing
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="sm:col-span-2 flex flex-col gap-1 font-medium">
                Product Name *
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                SKU / PLU Code
                <input
                  value={form.sku}
                  onChange={(e) => setForm({ ...form, sku: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Barcode
                <input
                  value={form.barcode}
                  onChange={(e) => setForm({ ...form, barcode: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Category
                <input
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Brand
                <input
                  value={form.brand}
                  onChange={(e) => setForm({ ...form, brand: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="flex flex-col gap-1 font-medium">
                HSN / SAC Code
                <input
                  value={form.hsn}
                  onChange={(e) => setForm({ ...form, hsn: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                GST Rate (%)
                <select
                  value={form.gstRate}
                  onChange={(e) => setForm({ ...form, gstRate: parseFloat(e.target.value) })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {[0, 5, 12, 18, 28].map((r) => (
                    <option key={r} value={r}>
                      {r}%
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Tax Pricing
                <select
                  value={form.gstInclusive ? 'incl' : 'excl'}
                  onChange={(e) => setForm({ ...form, gstInclusive: e.target.value === 'incl' })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="incl">GST Inclusive</option>
                  <option value="excl">GST Exclusive</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Purchase Price (₹)
                <input
                  type="number"
                  step="0.01"
                  value={numericDrafts.purchasePrice ?? (form.purchasePrice === 0 ? '' : String(form.purchasePrice))}
                  onChange={(e) => updateNumericDraft('purchasePrice', e.target.value)}
                  onBlur={() => clearNumericDraft('purchasePrice')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Selling Price (₹) *
                <input
                  type="number"
                  step="0.01"
                  required
                  value={numericDrafts.sellingPrice ?? (form.sellingPrice === 0 ? '' : String(form.sellingPrice))}
                  onChange={(e) => updateNumericDraft('sellingPrice', e.target.value)}
                  onBlur={() => clearNumericDraft('sellingPrice')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                MRP (₹)
                <input
                  type="number"
                  step="0.01"
                  value={numericDrafts.mrp ?? (form.mrp === 0 ? '' : String(form.mrp))}
                  onChange={(e) => updateNumericDraft('mrp', e.target.value)}
                  onBlur={() => clearNumericDraft('mrp')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Selling Unit
                <select
                  value={form.unit}
                  onChange={(e) => {
                    const u = e.target.value as UnitType;
                    setForm({
                      ...form,
                      unit: u,
                      isWeightBased: u === 'kg' || u === 'g' || u === 'l' || u === 'ml' ? true : form.isWeightBased,
                    });
                  }}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {(['kg', 'g', 'l', 'ml', 'pcs', 'dozen', 'box', 'pack'] as UnitType[]).map((u) => (
                    <option key={u} value={u}>
                      {u.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Current Stock ({form.unit})
                <input
                  type="number"
                  step="0.001"
                  value={numericDrafts.currentStock ?? (form.currentStock === 0 ? '' : String(form.currentStock))}
                  onChange={(e) => updateNumericDraft('currentStock', e.target.value)}
                  onBlur={() => clearNumericDraft('currentStock')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Min Alert Stock
                <input
                  type="number"
                  step="0.001"
                  value={numericDrafts.minStock ?? (form.minStock === 0 ? '' : String(form.minStock))}
                  onChange={(e) => updateNumericDraft('minStock', e.target.value)}
                  onBlur={() => clearNumericDraft('minStock')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>

              <label className="flex items-center gap-2 pt-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isWeightBased}
                  onChange={(e) => setForm({ ...form, isWeightBased: e.target.checked })}
                  className="rounded border-slate-300 text-emerald-600"
                />
                <span>Weight / Loose Billing Item</span>
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Default Weight Method
                <select
                  value={form.defaultWeightMethod}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      defaultWeightMethod: e.target.value as Product['defaultWeightMethod'],
                    })
                  }
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="manual">Method A: Manual Weight</option>
                  <option value="direct_scale">Method B: Direct Scale</option>
                  <option value="barcode_label">Method C: Barcode Label</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Expiry Date
                <input
                  type="date"
                  value={form.expiryDate}
                  onChange={(e) => setForm({ ...form, expiryDate: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50"
              >
                {editingProduct ? 'Save Product' : 'Create Product'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* STOCK ADJUSTMENT MODAL */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Adjust Stock · {adjustTarget.name}
            </h3>
            <p className="text-xs text-slate-500 font-mono">
              Current Stock: {adjustTarget.currentStock.toFixed(3)} {adjustTarget.unit.toUpperCase()}
            </p>
            <label className="block text-xs font-medium">
              Adjustment Delta (use negative e.g. -0.750 to deduct, positive to add)
              <input
                type="number"
                step="0.001"
                value={adjustDelta}
                onChange={(e) => setAdjustDelta(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-xs font-medium">
              Reason / Note
              <input
                type="text"
                value={adjustNote}
                onChange={(e) => setAdjustNote(e.target.value)}
                placeholder="Spoilage, recount, opening balance correction..."
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </label>
            {adjustError && (
              <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {adjustError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => { adjustAttemptRef.current = null; setAdjustTarget(null); setAdjustError(''); }}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleAdjustStock()}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
              >
                Apply Adjustment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DEDICATED BARCODE LABEL PRINTING MACHINE & BATCH MODAL */}
      {showLabelStudio && (
        <BarcodeLabelPrinterModal
          tenant={tenant}
          products={products}
          initialProduct={labelStudioInitialProduct}
          onClose={() => setShowLabelStudio(false)}
        />
      )}
    </div>
  );
};
