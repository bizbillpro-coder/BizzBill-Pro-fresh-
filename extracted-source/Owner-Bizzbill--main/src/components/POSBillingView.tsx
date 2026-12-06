import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  PauseCircle,
  Plus,
  QrCode,
  RefreshCw,
  Scale,
  ScanBarcode,
  Search,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  decodeScaleBarcode,
  findProductByScaleCode,
  generateSampleScaleBarcode,
} from '../engines/barcodeScale';
import {
  calculateInvoiceLineItem,
  calculateInvoiceTotals,
  convertQuantity,
  formatINR,
  formatQty,
  getCompatibleUnits,
  getTodayIST,
  roundMoney,
} from '../engines/financial';
import {
  getStandaloneAppUrl,
  hasAndroidNativeHardwareBridge,
  probeBrowserHardwareFeature,
} from '../engines/hardwarePermissions';
import { generateUpiQrDataUrl } from '../engines/receiptPdf';
import {
  createScaleAdapter,
  SimulatedScaleAdapter,
  type ScaleConnectionStatus,
  type ScaleReading,
  type WeighingScaleAdapter,
} from '../engines/weighingScale';
import {
  createInvoiceWithStockUpdate,
  makeId,
  recordAuditLog,
  saveCustomer,
} from '../services/firestoreService';
import { ReceiptPreview } from './ReceiptPreview';
import type {
  Customer,
  Invoice,
  InvoiceLineItem,
  PaymentMethodType,
  PaymentSplit,
  Product,
  RolePermissions,
  Tenant,
  UnitType,
  WeightMeasurementMethod,
} from '../types';

interface POSBillingViewProps {
  tenant: Tenant;
  products: Product[];
  customers: Customer[];
  heldInvoices: Invoice[];
  cashierName: string;
  actorUid: string;
  permissions: RolePermissions;
  onInvoiceSaved: (inv: Invoice) => void;
  onOpenPrinterSettings?: () => void;
}

export const POSBillingView: React.FC<POSBillingViewProps> = ({
  tenant,
  products,
  customers,
  heldInvoices,
  cashierName,
  actorUid,
  permissions,
  onInvoiceSaved,
  onOpenPrinterSettings,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [cart, setCart] = useState<InvoiceLineItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [billCustomerName, setBillCustomerName] = useState('');
  const [billCustomerPhone, setBillCustomerPhone] = useState('');
  const [billCustomerGstin, setBillCustomerGstin] = useState('');
  const [savingQuickCustomer, setSavingQuickCustomer] = useState(false);
  const [isInterState, setIsInterState] = useState(false);
  const [billDiscount, setBillDiscount] = useState(0);
  const [notes, setNotes] = useState('');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Weight-based billing modal (Methods A, B, C)
  const [weightProduct, setWeightProduct] = useState<Product | null>(null);
  const [weightTab, setWeightTab] = useState<'manual' | 'scale' | 'barcode'>('manual');
  const [manualWeightVal, setManualWeightVal] = useState('');
  const [manualWeightUnit, setManualWeightUnit] = useState<UnitType>('kg');
  const [barcodeTestInput, setBarcodeTestInput] = useState('');

  // Method B: Electronic Scale state
  const scaleAdapterRef = useRef<WeighingScaleAdapter | null>(null);
  const [scaleStatus, setScaleStatus] = useState<ScaleConnectionStatus>('disconnected');
  const [scaleStatusMsg, setScaleStatusMsg] = useState('Scale disconnected');
  const [scaleReading, setScaleReading] = useState<ScaleReading | null>(null);
  const [simWeightInput, setSimWeightInput] = useState('');

  // Camera Scanner modal
  const [showCameraScanner, setShowCameraScanner] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [cameraError, setCameraError] = useState('');

  // Held Bills drawer
  const [showHeldModal, setShowHeldModal] = useState(false);

  // Payment Checkout Modal
  const [showCheckout, setShowCheckout] = useState(false);
  const [showCartModal, setShowCartModal] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodType>('cash');
  const [amountPaid, setAmountPaid] = useState(0);
  const [splits, setSplits] = useState<PaymentSplit[]>([
    { method: 'cash', amount: 0 },
    { method: 'upi', amount: 0 },
  ]);
  const [upiQrDataUrl, setUpiQrDataUrl] = useState('');
  const [upiConfirmedManually, setUpiConfirmedManually] = useState(false);
  const [savingBill, setSavingBill] = useState(false);
  const checkoutIdempotencyKeyRef = useRef<string | null>(null);
  // Keep number fields as editable strings while the cashier clears/retypes them.
  const [cartNumericDrafts, setCartNumericDrafts] = useState<Record<string, string>>({});
  const setCartNumericDraft = (key: string, raw: string) =>
    setCartNumericDrafts((prev) => ({ ...prev, [key]: raw }));
  const clearCartNumericDraft = (key: string) =>
    setCartNumericDrafts((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });

  const readNumericDraft = (key: string, fallback: number) => {
    const raw = cartNumericDrafts[key];
    return raw === undefined ? fallback : raw.trim() === '' ? NaN : Number(raw);
  };

  const clearNumericDrafts = (...keys: string[]) =>
    setCartNumericDrafts((prev) => {
      const next = { ...prev };
      keys.forEach((key) => delete next[key]);
      return next;
    });

  const hasInvalidPaymentDraft = () => {
    const numericKeys = ['billDiscount', 'amountPaid', ...splits.map((_, index) => `split:${index}`)];
    return numericKeys.some((key) => {
      if (!Object.prototype.hasOwnProperty.call(cartNumericDrafts, key)) return false;
      const raw = cartNumericDrafts[key].trim();
      return raw === '' || !Number.isFinite(Number(raw)) || Number(raw) < 0;
    });
  };

  // Completed Invoice Receipt Preview
  const [completedInvoice, setCompletedInvoice] = useState<Invoice | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scannerBufferRef = useRef('');
  const scannerLastKeyAtRef = useRef(0);
  const scannerTargetRef = useRef<HTMLElement | null>(null);
  const scannerHandlerRef = useRef<(code: string) => boolean>(() => false);

  const showNotice = (text: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 3500);
  };

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    products.forEach((p) => set.add(p.category || 'General'));
    return Array.from(set);
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'All' && (p.category || 'General') !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [products, search, selectedCategory]);

  const totals = useMemo(() => calculateInvoiceTotals(cart, billDiscount), [cart, billDiscount]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId),
    [customers, selectedCustomerId]
  );

  const handleSelectCustomer = (customerId: string) => {
    setSelectedCustomerId(customerId);
    const found = customers.find((c) => c.id === customerId);
    if (found) {
      setBillCustomerName(found.name || '');
      setBillCustomerPhone(found.phone || '');
      setBillCustomerGstin(found.gstin || '');
    } else {
      setBillCustomerName('');
      setBillCustomerPhone('');
      setBillCustomerGstin('');
    }
  };

  const handleQuickSaveCustomer = async () => {
    const cleanName = billCustomerName.trim();
    if (!cleanName) {
      showNotice('Enter customer name first to save to Customers list', 'err');
      return;
    }
    setSavingQuickCustomer(true);
    try {
      const newId = await saveCustomer(tenant.id, {
        name: cleanName,
        phone: billCustomerPhone.trim(),
        email: '',
        address: '',
        gstin: billCustomerGstin.trim().toUpperCase(),
        outstandingBalance: 0,
        creditLimit: 10000,
        totalPurchases: 0,
        ledger: [],
      });
      setSelectedCustomerId(newId);
      showNotice(`Saved "${cleanName}" to Customers & selected for billing`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Could not save customer', 'err');
    } finally {
      setSavingQuickCustomer(false);
    }
  };

  // Recalculate cart lines when inter-state GST toggle changes
  useEffect(() => {
    setCart((prev) =>
      prev.map((item) => {
        const prod = products.find((p) => p.id === item.productId);
        if (!prod) return item;
        return calculateInvoiceLineItem({
          id: item.id,
          product: prod,
          enteredQty: item.enteredQty,
          enteredUnit: item.enteredUnit,
          unitPriceOverride: item.unitPrice,
          discountPercent: item.discountPercent,
          isInterState,
          measurementMethod: item.measurementMethod,
          fixedGrossTotal:
            item.measurementMethod === 'barcode_price_label' ? item.lineTotal : undefined,
          rawBarcode: item.rawBarcode,
        });
      })
    );
  }, [isInterState, products]);

  // Cleanup scale adapter on unmount
  useEffect(() => {
    return () => {
      void scaleAdapterRef.current?.disconnect();
    };
  }, []);

  // Generate dynamic UPI QR when UPI payment is selected (NEVER auto-marks paid!)
  useEffect(() => {
    let active = true;
    const upiPayAmount =
      paymentMethod === 'split'
        ? splits.filter((s) => s.method === 'upi').reduce((acc, s) => acc + (s.amount || 0), 0)
        : paymentMethod === 'upi'
        ? amountPaid
        : 0;

    if (showCheckout && tenant.upiId && upiPayAmount > 0) {
      generateUpiQrDataUrl(
        tenant.upiId,
        tenant.upiMerchantName || tenant.businessName,
        upiPayAmount,
        `${tenant.invoicePrefix}-${tenant.invoiceCounter}`
      )
        .then((url) => {
          if (active) setUpiQrDataUrl(url);
        })
        .catch(() => {
          if (active) setUpiQrDataUrl('');
        });
    } else {
      setUpiQrDataUrl('');
    }
    return () => {
      active = false;
    };
  }, [showCheckout, paymentMethod, amountPaid, splits, tenant]);

  // Keyboard shortcuts for PC POS billing counters
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        const firstWeight = products.find((p) => p.isWeightBased) || products[0];
        if (firstWeight) openWeightModal(firstWeight);
      } else if (e.key === 'F8' && cart.length > 0) {
        e.preventDefault();
        void handleHoldBill();
      } else if (e.key === 'F9' && cart.length > 0) {
        e.preventDefault();
        setShowCartModal(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Global HID scanner capture: accept scans wherever the cashier happens to be
  // typing in POS. A scanner behaves like a fast keyboard and normally ends with Enter.
  // We let characters reach the focused field, then remove the just-entered scan from
  // that field before routing it to product lookup so customer/quantity fields stay clean.
  useEffect(() => {
    const onGlobalScannerKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      const now = Date.now();
      if (
        now - scannerLastKeyAtRef.current > 90 ||
        (scannerTargetRef.current && scannerTargetRef.current !== target)
      ) {
        scannerBufferRef.current = '';
      }
      scannerLastKeyAtRef.current = now;
      scannerTargetRef.current = target;

      if (e.key === 'Enter') {
        const scanned = scannerBufferRef.current.trim();
        scannerBufferRef.current = '';
        scannerTargetRef.current = null;
        if (scanned.length >= 4) {
          e.preventDefault();
          e.stopPropagation();

          if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
            const currentValue = target.value;
            if (currentValue.endsWith(scanned)) {
              const prototype = target instanceof HTMLTextAreaElement
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
              const valueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
              valueSetter?.call(target, currentValue.slice(0, -scanned.length));
              target.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }

          scannerHandlerRef.current(scanned);
        }
        return;
      }

      if (e.key.length === 1 && !e.repeat && !e.isComposing) {
        scannerBufferRef.current += e.key;
        if (scannerBufferRef.current.length > 80) scannerBufferRef.current = '';
      }
    };

    window.addEventListener('keydown', onGlobalScannerKeyDown, true);
    return () => window.removeEventListener('keydown', onGlobalScannerKeyDown, true);
  }, []);

  // Android Back closes the top-most POS dialog before leaving the billing screen.
  useEffect(() => {
    const onBack = (event: Event) => {
      if (showCheckout) setShowCheckout(false);
      else if (showCartModal) setShowCartModal(false);
      else if (showCameraScanner) setShowCameraScanner(false);
      else if (showHeldModal) setShowHeldModal(false);
      else if (weightProduct) setWeightProduct(null);
      else if (completedInvoice) setCompletedInvoice(null);
      else return;
      event.preventDefault();
    };
    window.addEventListener('bizbill:back', onBack);
    return () => window.removeEventListener('bizbill:back', onBack);
  }, [showCheckout, showCartModal, showCameraScanner, showHeldModal, weightProduct, completedInvoice]);

  // Camera barcode scanner lifecycle
  useEffect(() => {
    if (!showCameraScanner) return;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let stopped = false;

    const startCamera = async () => {
      setCameraError('');
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        if ('BarcodeDetector' in window) {
          const detector = new (window as any).BarcodeDetector({
            formats: ['ean_13', 'ean_8', 'code_128', 'upc_a', 'qr_code'],
          });
          const scanLoop = async () => {
            if (stopped || !videoRef.current) return;
            try {
              const detected = await detector.detect(videoRef.current);
              if (detected && detected.length > 0 && detected[0].rawValue) {
                handleBarcodeInput(detected[0].rawValue);
                setShowCameraScanner(false);
                return;
              }
            } catch {
              // ignore frame errors
            }
            rafId = requestAnimationFrame(scanLoop);
          };
          rafId = requestAnimationFrame(scanLoop);
        } else {
          setCameraError(
            'Camera preview is active, but native BarcodeDetector is not supported by this browser. Use a USB/Bluetooth barcode scanner or enter/simulate a label below.'
          );
        }
      } catch {
        setCameraError(
          'Camera permission denied or unavailable. Connect a USB/Bluetooth scanner or test barcode decoding manually below.'
        );
      }
    };

    void startCamera();
    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [showCameraScanner]);

  const addLineItemToCart = (
    product: Product,
    enteredQty: number,
    enteredUnit: UnitType,
    method: WeightMeasurementMethod,
    fixedGrossTotal?: number,
    rawBarcode?: string
  ) => {
    // Merge identical standard items; keep separate entries for individual weighed packages
    if (method === 'standard') {
      const existing = cart.find(
        (c) => c.productId === product.id && c.measurementMethod === 'standard' && !c.priceOverridden
      );
      if (existing) {
        const updated = calculateInvoiceLineItem({
          id: existing.id,
          product,
          enteredQty: existing.enteredQty + enteredQty,
          enteredUnit: existing.enteredUnit,
          unitPriceOverride: existing.unitPrice,
          discountPercent: existing.discountPercent,
          isInterState,
          measurementMethod: 'standard',
        });
        setCart((prev) => prev.map((c) => (c.id === existing.id ? updated : c)));
        return;
      }
    }

    const line = calculateInvoiceLineItem({
      id: makeId('line'),
      product,
      enteredQty,
      enteredUnit,
      isInterState,
      measurementMethod: method,
      fixedGrossTotal,
      rawBarcode,
    });
    setCart((prev) => [...prev, line]);
  };

  const openWeightModal = (product: Product) => {
    setWeightProduct(product);
    setManualWeightUnit(product.unit);
    setManualWeightVal('');
    setSimWeightInput('');
    if (product.defaultWeightMethod === 'direct_scale') setWeightTab('scale');
    else if (product.defaultWeightMethod === 'barcode_label') setWeightTab('barcode');
    else setWeightTab('manual');
    setBarcodeTestInput('');
  };

  const handleProductClick = (product: Product) => {
    if (product.isWeightBased) {
      openWeightModal(product);
    } else {
      addLineItemToCart(product, 1, product.unit, 'standard');
      showNotice(`Added ${product.name}`);
    }
  };

  /**
   * Handles USB / Bluetooth / Camera / Manual barcode scanning.
   * First checks Method C configurable weighing-scale barcode rules, then standard product barcodes.
   */
  const handleBarcodeInput = (rawCode: string): boolean => {
    const code = rawCode.trim();
    if (!code) return false;

    // 1. Check Method C weighing-scale barcode label rules
    const decoded = decodeScaleBarcode(code, tenant.barcodeScaleRules);
    if (decoded.matched) {
      if (!decoded.valid || !decoded.productCode || !decoded.decodedValue) {
        showNotice(decoded.error || 'Invalid weighing-scale barcode label', 'err');
        return false;
      }
      const matchedProduct = findProductByScaleCode(decoded.productCode, products);
      if (!matchedProduct) {
        showNotice(`No product matched scale PLU/SKU code "${decoded.productCode}"`, 'err');
        return false;
      }

      if (decoded.encodeMode === 'price') {
        addLineItemToCart(
          matchedProduct,
          1,
          matchedProduct.unit,
          'barcode_price_label',
          decoded.decodedValue,
          code
        );
        showNotice(
          `Decoded Price Label: ${matchedProduct.name} = ${formatINR(decoded.decodedValue)}`
        );
      } else {
        const unit = decoded.weightUnit || matchedProduct.unit;
        addLineItemToCart(
          matchedProduct,
          decoded.decodedValue,
          unit,
          'barcode_weight_label',
          undefined,
          code
        );
        showNotice(
          `Decoded Weight Label: ${matchedProduct.name} (${decoded.decodedValue} ${unit.toUpperCase()})`
        );
      }
      return true;
    }

    // 2. Check standard product barcode or SKU
    const standardProd = products.find(
      (p) => p.barcode === code || p.sku.toLowerCase() === code.toLowerCase()
    );
    if (standardProd) {
      if (standardProd.isWeightBased) {
        openWeightModal(standardProd);
      } else {
        addLineItemToCart(standardProd, 1, standardProd.unit, 'standard', undefined, code);
        showNotice(`Scanned ${standardProd.name}`);
      }
      return true;
    }

    showNotice(`Barcode "${code}" not found in inventory or scale label rules`, 'err');
    return false;
  };
  scannerHandlerRef.current = handleBarcodeInput;

  const handleConnectScale = async (forceType?: Tenant['scaleConfig']['connectionType']) => {
    await scaleAdapterRef.current?.disconnect();
    const effectiveType = forceType || tenant.scaleConfig.connectionType;
    const adapter = createScaleAdapter(effectiveType);
    scaleAdapterRef.current = adapter;
    await adapter.connect(
      { ...tenant.scaleConfig, connectionType: effectiveType },
      {
        onReading: (r) => setScaleReading(r),
        onStatusChange: (st, msg) => {
          setScaleStatus(st);
          setScaleStatusMsg(msg);
        },
      }
    );
  };

  const handleDisconnectScale = async () => {
    await scaleAdapterRef.current?.disconnect();
    scaleAdapterRef.current = null;
    setScaleReading(null);
  };

  const applySimulatedWeight = (kg: number) => {
    if (scaleAdapterRef.current instanceof SimulatedScaleAdapter) {
      scaleAdapterRef.current.setSimulatedWeightKg(kg, true);
      setSimWeightInput(kg.toFixed(3));
    }
  };

  const confirmManualWeightAdd = () => {
    if (!weightProduct) return;
    const val = Number(manualWeightVal);
    if (!Number.isFinite(val) || val <= 0) {
      showNotice('Enter a valid positive weight or quantity', 'err');
      return;
    }
    try {
      addLineItemToCart(weightProduct, val, manualWeightUnit, 'manual_weight');
      showNotice(`Added ${weightProduct.name} (${val} ${manualWeightUnit.toUpperCase()})`);
      setWeightProduct(null);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Unit conversion error', 'err');
    }
  };

  const confirmScaleWeightAdd = () => {
    if (!weightProduct || !scaleReading) return;
    if (scaleReading.weight <= 0) {
      showNotice('Place item on scale — weight must be greater than zero', 'err');
      return;
    }
    if (!scaleReading.stable) {
      showNotice('Wait for weight reading to stabilize before confirming', 'err');
      return;
    }
    try {
      addLineItemToCart(weightProduct, scaleReading.weight, scaleReading.unit, 'direct_scale');
      showNotice(
        `Scale Captured: ${weightProduct.name} (${scaleReading.weight} ${scaleReading.unit.toUpperCase()})`
      );
      setWeightProduct(null);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Incompatible scale unit for this product', 'err');
    }
  };

  const updateCartItem = (
    lineId: string,
    patch: { qty?: number; unitPrice?: number; discountPercent?: number }
  ) => {
    setCart((prev) =>
      prev.map((item) => {
        if (item.id !== lineId) return item;
        const prod = products.find((p) => p.id === item.productId);
        if (!prod) return item;
        if (patch.unitPrice !== undefined && !permissions.modifyPrices) {
          showNotice('Your role does not allow price modifications', 'err');
          return item;
        }
        if (patch.discountPercent !== undefined && !permissions.applyDiscounts) {
          showNotice('Your role does not allow applying discounts', 'err');
          return item;
        }
        if (patch.unitPrice !== undefined && patch.unitPrice !== item.unitPrice) {
          void recordAuditLog(
            tenant.id,
            actorUid,
            cashierName,
            'PRICE_MODIFIED',
            item.productName,
            `Changed unit rate from ₹${item.unitPrice} to ₹${patch.unitPrice}`
          );
        }
        return calculateInvoiceLineItem({
          id: item.id,
          product: prod,
          enteredQty: patch.qty !== undefined ? Math.max(0, patch.qty) : item.enteredQty,
          enteredUnit: item.enteredUnit,
          unitPriceOverride: patch.unitPrice !== undefined ? Math.max(0, patch.unitPrice) : item.unitPrice,
          discountPercent:
            patch.discountPercent !== undefined ? patch.discountPercent : item.discountPercent,
          isInterState,
          measurementMethod:
            patch.qty !== undefined && item.measurementMethod === 'direct_scale'
              ? 'manual_weight'
              : item.measurementMethod,
        });
      })
    );
  };

  const openCheckoutModal = () => {
    if (cart.length === 0) return;
    // Reuse this key for retries inside the same checkout; a reopened checkout gets a new key.
    checkoutIdempotencyKeyRef.current = makeId('idem');
    clearNumericDrafts('billDiscount', 'amountPaid', ...splits.map((_, index) => `split:${index}`));
    setPaymentMethod('cash');
    setAmountPaid(totals.grandTotal);
    setSplits([
      { method: 'cash', amount: roundMoney(totals.grandTotal / 2) },
      { method: 'upi', amount: roundMoney(totals.grandTotal - roundMoney(totals.grandTotal / 2)) },
    ]);
    setUpiConfirmedManually(false);
    setShowCartModal(false);
    setShowCheckout(true);
  };

  const handleHoldBill = async () => {
    if (cart.length === 0) return;
    setSavingBill(true);
    try {
      const invNum = `${tenant.invoicePrefix}-HOLD-${Date.now().toString().slice(-4)}`;
      const resolvedCustomerName =
        billCustomerName.trim() || selectedCustomer?.name || 'Walk-in Customer';
      const resolvedCustomerPhone = billCustomerPhone.trim() || selectedCustomer?.phone || '';
      const resolvedCustomerGstin =
        billCustomerGstin.trim().toUpperCase() || selectedCustomer?.gstin || '';

      const held = await createInvoiceWithStockUpdate(
        tenant,
        {
          tenantId: tenant.id,
          invoiceNumber: invNum,
          idempotencyKey: checkoutIdempotencyKeyRef.current || (checkoutIdempotencyKeyRef.current = makeId('idem')),
          customerId: selectedCustomer?.id || '',
          customerName: resolvedCustomerName,
          customerPhone: resolvedCustomerPhone,
          customerGstin: resolvedCustomerGstin,
          cashierName,
          createdByUid: actorUid,
          createdByName: cashierName,
          isInterState,
          items: cart,
          subtotal: totals.subtotal,
          itemDiscountTotal: totals.itemDiscountTotal,
          billDiscount: totals.billDiscount,
          taxableTotal: totals.taxableTotal,
          cgstTotal: totals.cgstTotal,
          sgstTotal: totals.sgstTotal,
          igstTotal: totals.igstTotal,
          taxTotal: totals.taxTotal,
          grandTotal: totals.grandTotal,
          estimatedCost: totals.estimatedCost,
          estimatedProfit: totals.estimatedProfit,
          paymentMethod: 'cash',
          paymentSplits: [],
          amountPaid: 0,
          balanceDue: totals.grandTotal,
          status: 'held',
          notes: notes || 'Held at POS counter',
          offlineCreated: !navigator.onLine,
          date: getTodayIST(),
        },
        products,
        selectedCustomer,
        actorUid
      );
      onInvoiceSaved(held);
      // A completed hold is a separate document; the next hold needs a fresh key.
      checkoutIdempotencyKeyRef.current = null;
      setCart([]);
      setCartNumericDrafts({});
      setBillDiscount(0);
      setNotes('');
      setSelectedCustomerId('');
      setBillCustomerName('');
      setBillCustomerPhone('');
      setBillCustomerGstin('');
      showNotice(`Bill ${invNum} placed on hold`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to hold bill', 'err');
    } finally {
      setSavingBill(false);
    }
  };

  const resumeHeldBill = (held: Invoice) => {
    setCartNumericDrafts({});
    setCart(held.items);
    setSelectedCustomerId(held.customerId || '');
    setBillCustomerName(
      held.customerName && held.customerName !== 'Walk-in Customer' ? held.customerName : ''
    );
    setBillCustomerPhone(held.customerPhone || '');
    setBillCustomerGstin(held.customerGstin || '');
    setBillDiscount(held.billDiscount || 0);
    setIsInterState(held.isInterState || false);
    setNotes(held.notes || '');
    setShowHeldModal(false);
    showNotice(`Resumed ${held.invoiceNumber}`);
  };

  const finalizeSale = async () => {
    if (cart.length === 0) return;
    if (hasInvalidPaymentDraft()) {
      showNotice('Complete or correct the empty/invalid discount and payment amount fields before saving.', 'err');
      return;
    }
    if (cart.some((item) => !Number.isFinite(item.enteredQty) || item.enteredQty <= 0)) {
      showNotice('One or more item quantities are empty or invalid. Enter a quantity before completing the bill.', 'err');
      return;
    }

    const currentAmountPaid = readNumericDraft('amountPaid', amountPaid);
    const currentBillDiscount = readNumericDraft('billDiscount', billDiscount);
    const currentSplits = splits.map((split, index) => ({
      ...split,
      amount: readNumericDraft(`split:${index}`, split.amount),
    }));
    if (!Number.isFinite(currentBillDiscount) || currentBillDiscount < 0 ||
        !Number.isFinite(currentAmountPaid) || currentAmountPaid < 0 ||
        currentSplits.some((split) => !Number.isFinite(split.amount) || split.amount < 0)) {
      showNotice('Enter valid non-negative values for discount and payment amounts.', 'err');
      return;
    }
    const usesUpi =
      paymentMethod === 'upi' ||
      (paymentMethod === 'split' && currentSplits.some((s) => s.method === 'upi' && s.amount > 0));
    if (usesUpi && !upiConfirmedManually) {
      showNotice(
        'Please verify UPI payment receipt on your phone/soundbox and check the confirmation box before completing.',
        'err'
      );
      return;
    }

    let finalPaid = currentAmountPaid;
    let finalSplits: PaymentSplit[] = [];

    if (paymentMethod === 'credit') {
      finalPaid = 0;
      finalSplits = [{ method: 'credit', amount: totals.grandTotal }];
    } else if (paymentMethod === 'split') {
      finalSplits = currentSplits.filter((s) => s.amount > 0);
      finalPaid = roundMoney(finalSplits.reduce((acc, s) => acc + s.amount, 0));
    } else {
      finalPaid = roundMoney(Math.max(0, Math.min(totals.grandTotal, currentAmountPaid)));
      finalSplits = [{ method: paymentMethod, amount: finalPaid }];
    }

    const balanceDue = roundMoney(Math.max(0, totals.grandTotal - finalPaid));
    if (balanceDue > 0 && !selectedCustomer) {
      showNotice('Select a registered customer for Credit or Partial payment sales', 'err');
      return;
    }

    const status: Invoice['status'] =
      balanceDue <= 0 ? 'paid' : finalPaid > 0 ? 'partial' : 'credit';

    setSavingBill(true);
    try {
      const invoiceNumber = `${tenant.invoicePrefix}-${tenant.invoiceCounter || 1001}`;
      const resolvedCustomerName =
        billCustomerName.trim() || selectedCustomer?.name || 'Walk-in Customer';
      const resolvedCustomerPhone = billCustomerPhone.trim() || selectedCustomer?.phone || '';
      const resolvedCustomerGstin =
        billCustomerGstin.trim().toUpperCase() || selectedCustomer?.gstin || '';

      const saved = await createInvoiceWithStockUpdate(
        tenant,
        {
          tenantId: tenant.id,
          invoiceNumber,
          idempotencyKey: checkoutIdempotencyKeyRef.current || (checkoutIdempotencyKeyRef.current = makeId('idem')),
          customerId: selectedCustomer?.id || '',
          customerName: resolvedCustomerName,
          customerPhone: resolvedCustomerPhone,
          customerGstin: resolvedCustomerGstin,
          cashierName,
          createdByUid: actorUid,
          createdByName: cashierName,
          isInterState,
          items: cart,
          subtotal: totals.subtotal,
          itemDiscountTotal: totals.itemDiscountTotal,
          billDiscount: totals.billDiscount,
          taxableTotal: totals.taxableTotal,
          cgstTotal: totals.cgstTotal,
          sgstTotal: totals.sgstTotal,
          igstTotal: totals.igstTotal,
          taxTotal: totals.taxTotal,
          grandTotal: totals.grandTotal,
          estimatedCost: totals.estimatedCost,
          estimatedProfit: totals.estimatedProfit,
          paymentMethod,
          paymentSplits: finalSplits,
          amountPaid: finalPaid,
          balanceDue,
          status,
          notes,
          offlineCreated: typeof navigator !== 'undefined' ? !navigator.onLine : false,
          date: getTodayIST(),
        },
        products,
        selectedCustomer,
        actorUid
      );

      onInvoiceSaved(saved);
      checkoutIdempotencyKeyRef.current = null;
      setShowCheckout(false);
      setCompletedInvoice(saved);
      setCart([]);
      setCartNumericDrafts({});
      setBillDiscount(0);
      setNotes('');
      setSelectedCustomerId('');
      setBillCustomerName('');
      setBillCustomerPhone('');
      setBillCustomerGstin('');
      showNotice(`Invoice ${saved.invoiceNumber} generated`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to save invoice', 'err');
    } finally {
      setSavingBill(false);
    }
  };

  // Live preview for Method A manual entry
  const manualPreview = useMemo(() => {
    if (!weightProduct) return null;
    const num = Number(manualWeightVal);
    if (!Number.isFinite(num) || num <= 0) return null;
    try {
      const converted = convertQuantity(num, manualWeightUnit, weightProduct.unit);
      const line = calculateInvoiceLineItem({
        id: 'preview',
        product: weightProduct,
        enteredQty: num,
        enteredUnit: manualWeightUnit,
        isInterState,
        measurementMethod: 'manual_weight',
      });
      return { converted, line };
    } catch {
      return null;
    }
  }, [weightProduct, manualWeightVal, manualWeightUnit, isInterState]);

  return (
    <div className="space-y-4 pb-24">
      {toast && (
        <div
          className={`fixed top-4 right-4 z-50 px-4 py-2.5 rounded-lg text-xs font-medium shadow-lg ${
            toast.type === 'err' ? 'bg-rose-600 text-white' : 'bg-slate-900 dark:bg-emerald-600 text-white'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Top POS Bar: Search, Barcode Scanner, Scale Status, Held Bills */}
      <div className="flex flex-wrap items-center gap-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (search.trim()) {
              const ok = handleBarcodeInput(search);
              if (ok) setSearch('');
            }
          }}
          className="relative flex-1 min-w-[240px]"
        >
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search product or scan USB/Bluetooth barcode or scale label (F2)..."
            className="w-full pl-9 pr-24 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
          <button
            type="submit"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
          >
            Scan
          </button>
        </form>

        <button
          type="button"
          onClick={() => setShowCameraScanner(true)}
          className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          <Camera className="w-4 h-4" />
          Camera Scan
        </button>

        <button
          type="button"
          onClick={() => {
            const firstWeight = products.find((p) => p.isWeightBased) || products[0];
            if (firstWeight) openWeightModal(firstWeight);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 whitespace-nowrap"
        >
          <Scale className="w-4 h-4" />
          Weight / Scale (F4)
          {scaleReading && scaleStatus === 'connected' && (
            <span className="font-mono-tabular font-semibold">
              · {scaleReading.weight.toFixed(scaleReading.unit === 'kg' ? 3 : 0)} {scaleReading.unit}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setShowHeldModal(true)}
          className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          <PauseCircle className="w-4 h-4" />
          Held ({heldInvoices.length})
        </button>
      </div>

      {/* Main Split POS Counter: Product Grid (Left) + Cart & Summary (Right) */}
      <div className="w-full">
        {/* Left: Product Catalog */}
        <div className="w-full space-y-3">
          {/* Category Filter Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition ${
                  selectedCategory === cat
                    ? 'bg-slate-900 dark:bg-emerald-600 text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {/* Product Grid */}
          <div className="grid grid-cols-4 gap-1.5 max-h-[calc(100dvh-220px)] overflow-y-auto pr-1">
            {filteredProducts.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleProductClick(p)}
                className="min-w-0 text-left rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-1 py-0.5 hover:border-emerald-500 dark:hover:border-emerald-500 transition flex flex-col justify-center gap-0 min-h-[34px]"
              >
                <span className="text-[9px] font-semibold text-slate-900 dark:text-white leading-tight truncate">
                  {p.name}
                </span>
                <span className="text-[8px] text-slate-500 dark:text-slate-400 truncate leading-tight">
                  {p.brand || '—'}
                </span>
                <span className="text-[9px] font-bold font-mono-tabular text-slate-900 dark:text-white truncate leading-tight">
                  {formatINR(p.sellingPrice)}/{p.unit}
                </span>
              </button>
            ))}
            {filteredProducts.length === 0 && (
              <div className="col-span-full py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                No matching products found.
              </div>
            )}
          </div>
        </div>

        {/* Cart & Customer Details Modal */}
        {showCartModal && (
          <div
            className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/60 p-2 sm:p-4"
            onClick={(e) => { if (e.target === e.currentTarget) setShowCartModal(false); }}
          >
          <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col shadow-2xl">
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Cart & Customer Details</h3>
              <p className="text-[11px] text-slate-500">{cart.length} items · {formatINR(totals.grandTotal)}</p>
            </div>
            <button type="button" onClick={() => setShowCartModal(false)} className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close cart">
              <X className="w-4 h-4" />
            </button>
          </div>
          {/* Customer details are collected before payment */}
          <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5 bg-slate-50/60 dark:bg-slate-950/30">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedCustomerId}
                onChange={(e) => handleSelectCustomer(e.target.value)}
                className="flex-1 min-w-[150px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
              >
                <option value="">New / Quick Customer Entry</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.phone ? `(${c.phone})` : ''}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setIsInterState((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition whitespace-nowrap ${
                  isInterState
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                }`}
              >
                {isInterState ? 'IGST (Inter-State)' : 'CGST + SGST'}
              </button>
            </div>

            {/* Direct Customer Name & Phone Inputs (printed on bill instead of Walk-in Customer) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={billCustomerName}
                onChange={(e) => {
                  setBillCustomerName(e.target.value);
                  if (selectedCustomerId) setSelectedCustomerId('');
                }}
                placeholder="Customer Name (prints on bill)"
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
              />
              <input
                type="tel"
                value={billCustomerPhone}
                onChange={(e) => setBillCustomerPhone(e.target.value)}
                placeholder="Phone Number (for Bill / WhatsApp)"
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-400"
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={billCustomerGstin}
                onChange={(e) => setBillCustomerGstin(e.target.value.toUpperCase())}
                placeholder="Customer GSTIN (optional, for B2B)"
                className="flex-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-mono text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-400"
              />
              {!selectedCustomerId && billCustomerName.trim() && (
                <button
                  type="button"
                  disabled={savingQuickCustomer}
                  onClick={() => void handleQuickSaveCustomer()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
                  title="Save customer to directory for future bills & credit ledger"
                >
                  <UserPlus className="w-3 h-3" />
                  {savingQuickCustomer ? 'Saving...' : 'Save Customer'}
                </button>
              )}
            </div>
          </div>

          {/* Cart Items List */}
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[340px] overflow-y-auto">
            {cart.length === 0 ? (
              <div className="py-12 px-4 text-center text-xs text-slate-500 dark:text-slate-400 space-y-1">
                <p className="font-medium text-slate-700 dark:text-slate-300">Bill is empty</p>
                <p>Click a product, scan a barcode, or press F4 for weight billing.</p>
              </div>
            ) : (
              cart.map((item) => (
                <div key={item.id} className="p-3 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                        {item.productName}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {formatQty(item.enteredQty, item.enteredUnit)} · GST {item.gstRate}%
                        {item.measurementMethod !== 'standard' && (
                          <span> · {item.measurementMethod.replace(/_/g, ' ')}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs font-bold text-slate-900 dark:text-white font-mono-tabular">
                        {formatINR(item.lineTotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCart((prev) => prev.filter((c) => c.id !== item.id));
                          setCartNumericDrafts((prev) => {
                            const next = { ...prev };
                            delete next[`${item.id}:qty`];
                            delete next[`${item.id}:price`];
                            delete next[`${item.id}:discount`];
                            return next;
                          });
                        }}
                        className="p-1 text-slate-400 hover:text-rose-600"
                        aria-label="Remove line item"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Inline Editable Qty, Rate (permission gated), Discount % (permission gated) */}
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <label className="text-[10px] text-slate-500 flex flex-col gap-0.5">
                      Qty ({item.enteredUnit})
                      <input
                        type="number"
                        step={item.baseUnit === 'kg' || item.baseUnit === 'l' ? '0.05' : '1'}
                        min="0.001"
                        value={cartNumericDrafts[`${item.id}:qty`] ?? (item.enteredQty ? String(item.enteredQty) : '')}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setCartNumericDraft(`${item.id}:qty`, raw);
                          if (raw !== '' && Number.isFinite(Number(raw)) && Number(raw) > 0) {
                            updateCartItem(item.id, { qty: Number(raw) });
                          }
                        }}
                        onBlur={() => {
                          if (Object.prototype.hasOwnProperty.call(cartNumericDrafts, `${item.id}:qty`) && (
                            cartNumericDrafts[`${item.id}:qty`].trim() === '' ||
                            !Number.isFinite(Number(cartNumericDrafts[`${item.id}:qty`])) ||
                            Number(cartNumericDrafts[`${item.id}:qty`]) <= 0
                          )) {
                            updateCartItem(item.id, { qty: 0 });
                          }
                          clearCartNumericDraft(`${item.id}:qty`);
                        }}
                        className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs font-mono-tabular text-slate-900 dark:text-white"
                      />
                    </label>
                    <label className="text-[10px] text-slate-500 flex flex-col gap-0.5">
                      Rate (₹/{item.baseUnit})
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        disabled={!permissions.modifyPrices}
                        value={cartNumericDrafts[`${item.id}:price`] ?? (item.unitPrice ? String(item.unitPrice) : '')}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setCartNumericDraft(`${item.id}:price`, raw);
                          if (raw !== '' && Number.isFinite(Number(raw)) && Number(raw) >= 0) {
                            updateCartItem(item.id, { unitPrice: Number(raw) });
                          }
                        }}
                        onBlur={() => {
                          if (Object.prototype.hasOwnProperty.call(cartNumericDrafts, `${item.id}:price`) && cartNumericDrafts[`${item.id}:price`].trim() === '') {
                            updateCartItem(item.id, { unitPrice: 0 });
                          }
                          clearCartNumericDraft(`${item.id}:price`);
                        }}
                        className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs font-mono-tabular text-slate-900 dark:text-white disabled:opacity-50"
                      />
                    </label>
                    <label className="text-[10px] text-slate-500 flex flex-col gap-0.5">
                      Disc %
                      <input
                        type="number"
                        step="1"
                        min="0"
                        max="100"
                        disabled={!permissions.applyDiscounts}
                        value={cartNumericDrafts[`${item.id}:discount`] ?? (item.discountPercent ? String(item.discountPercent) : '')}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setCartNumericDraft(`${item.id}:discount`, raw);
                          if (raw !== '' && Number.isFinite(Number(raw)) && Number(raw) >= 0 && Number(raw) <= 100) {
                            updateCartItem(item.id, { discountPercent: Number(raw) });
                          }
                        }}
                        onBlur={() => {
                          if (Object.prototype.hasOwnProperty.call(cartNumericDrafts, `${item.id}:discount`) && cartNumericDrafts[`${item.id}:discount`].trim() === '') {
                            updateCartItem(item.id, { discountPercent: 0 });
                          }
                          clearCartNumericDraft(`${item.id}:discount`);
                        }}
                        className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs font-mono-tabular text-slate-900 dark:text-white disabled:opacity-50"
                      />
                    </label>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Totals & Actions */}
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-2 text-xs font-mono-tabular">
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>Subtotal ({cart.length} items)</span>
              <span>{formatINR(totals.subtotal)}</span>
            </div>
            {totals.itemDiscountTotal > 0 && (
              <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                <span>Item Discounts</span>
                <span>-{formatINR(totals.itemDiscountTotal)}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
              <span>Extra Bill Discount (₹)</span>
              <input
                type="number"
                min="0"
                step="1"
                disabled={!permissions.applyDiscounts}
                value={cartNumericDrafts.billDiscount ?? (billDiscount ? String(billDiscount) : '')}
                onChange={(e) => {
                  const raw = e.target.value;
                  setCartNumericDraft('billDiscount', raw);
                  if (raw.trim() !== '' && Number.isFinite(Number(raw))) setBillDiscount(Math.max(0, Number(raw)));
                }}
                className="w-24 text-right rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-white disabled:opacity-50"
              />
            </div>
            <div className="flex justify-between text-slate-600 dark:text-slate-400">
              <span>
                {isInterState
                  ? `IGST`
                  : `GST (CGST ${formatINR(totals.cgstTotal)} + SGST ${formatINR(totals.sgstTotal)})`}
              </span>
              <span>{formatINR(totals.taxTotal)}</span>
            </div>
            <div className="flex justify-between items-baseline pt-2 border-t border-slate-200 dark:border-slate-800 text-base font-bold text-slate-900 dark:text-white">
              <span>Grand Total</span>
              <span className="text-emerald-600 dark:text-emerald-400 text-lg">
                {formatINR(totals.grandTotal)}
              </span>
            </div>

            <div className="pt-2 font-sans">
              <button
                type="button"
                disabled={cart.length === 0 || savingBill}
                onClick={openCheckoutModal}
                className="w-full py-3 px-3 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition disabled:opacity-40"
              >
                Continue to Payment & Checkout
              </button>
            </div>
          </div>
          </div>
          </div>
        )}

        {/* Compact fixed POS action dock */}
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur px-3 pt-2 pb-[calc(env(safe-area-inset-bottom,0px)+0.5rem)]">
          <div className="mx-auto max-w-[1520px] grid grid-cols-4 gap-2">
            <button type="button" onClick={() => setShowCartModal(true)} className="py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-white">
              Cart ({cart.length})
            </button>
            <button type="button" disabled={!cart.length || savingBill} onClick={() => void handleHoldBill()} className="py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium disabled:opacity-40">
              Hold (F8)
            </button>
            <button type="button" disabled={!cart.length || savingBill} onClick={() => { setCart([]); setCartNumericDrafts({}); setBillDiscount(0); }} className="py-2.5 rounded-lg border border-rose-300 dark:border-rose-800 text-xs font-medium text-rose-600 disabled:opacity-40">
              Clear
            </button>
            <button type="button" disabled={!cart.length || savingBill} onClick={() => setShowCartModal(true)} className="py-2.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-40">
              Pay (F9)
            </button>
          </div>
        </div>
      </div>

      {/* ADVANCED WEIGHT-BASED BILLING MODAL (METHODS A, B & C) */}
      {weightProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Weight-Based Billing · {weightProduct.name}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                  Rate: {formatINR(weightProduct.sellingPrice)}/{weightProduct.unit.toUpperCase()} · Stock: {weightProduct.currentStock.toFixed(3)} {weightProduct.unit.toUpperCase()} · SKU {weightProduct.sku}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWeightProduct(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Method Switcher */}
            <div className="px-5 pt-4">
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setWeightTab('manual')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition ${
                    weightTab === 'manual'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Method A · Manual
                </button>
                <button
                  type="button"
                  onClick={() => setWeightTab('scale')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition ${
                    weightTab === 'scale'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Method B · Live Scale
                </button>
                <button
                  type="button"
                  onClick={() => setWeightTab('barcode')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition ${
                    weightTab === 'barcode'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Method C · Label Scan
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4">
              {/* METHOD A: MANUAL WEIGHT ENTRY */}
              {weightTab === 'manual' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="sm:col-span-2 text-xs font-medium text-slate-700 dark:text-slate-300 flex flex-col gap-1.5">
                      Measured Weight / Quantity
                      <input
                        type="number"
                        step="0.001"
                        min="0.001"
                        value={manualWeightVal}
                        onChange={(e) => setManualWeightVal(e.target.value)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-lg font-mono-tabular font-bold text-slate-900 dark:text-white"
                      />
                    </label>
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300 flex flex-col gap-1.5">
                      Measurement Unit
                      <select
                        value={manualWeightUnit}
                        onChange={(e) => setManualWeightUnit(e.target.value as UnitType)}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm font-medium text-slate-900 dark:text-white"
                      >
                        {getCompatibleUnits(weightProduct.unit).map((u) => (
                          <option key={u} value={u}>
                            {u.toUpperCase()}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* Quick presets */}
                  <div className="flex flex-wrap gap-2">
                    {(weightProduct.unit === 'kg'
                      ? [
                          { label: '250 g', v: '250', u: 'g' as UnitType },
                          { label: '500 g', v: '500', u: 'g' as UnitType },
                          { label: '750 g', v: '750', u: 'g' as UnitType },
                          { label: '1.000 kg', v: '1.000', u: 'kg' as UnitType },
                          { label: '1.250 kg', v: '1.250', u: 'kg' as UnitType },
                          { label: '1.750 kg', v: '1.750', u: 'kg' as UnitType },
                        ]
                      : weightProduct.unit === 'l'
                      ? [
                          { label: '250 ml', v: '250', u: 'ml' as UnitType },
                          { label: '500 ml', v: '500', u: 'ml' as UnitType },
                          { label: '1.0 L', v: '1.000', u: 'l' as UnitType },
                          { label: '2.5 L', v: '2.500', u: 'l' as UnitType },
                        ]
                      : [
                          { label: '1', v: '1', u: weightProduct.unit },
                          { label: '3', v: '3', u: weightProduct.unit },
                          { label: '6', v: '6', u: weightProduct.unit },
                        ]
                    ).map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setManualWeightVal(preset.v);
                          setManualWeightUnit(preset.u);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-mono-tabular text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {manualPreview && (
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-4 flex items-center justify-between font-mono-tabular">
                      <div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          Converted: {manualPreview.converted.toFixed(3)} {weightProduct.unit.toUpperCase()} × {formatINR(weightProduct.sellingPrice)}/{weightProduct.unit.toUpperCase()}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          Stock Deduction: -{manualPreview.line.baseQty.toFixed(3)} {weightProduct.unit.toUpperCase()}
                        </div>
                      </div>
                      <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                        {formatINR(manualPreview.line.lineTotal)}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={confirmManualWeightAdd}
                    className="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition"
                  >
                    Add Measured Item to Bill
                  </button>
                </div>
              )}

              {/* METHOD B: DIRECT ELECTRONIC WEIGHING SCALE */}
              {weightTab === 'scale' && (
                <div className="space-y-4">
                  {/* Hardware LCD Display */}
                  <div className="rounded-xl bg-slate-950 border border-slate-800 p-5 text-white">
                    <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                      <span>
                        {scaleStatus === 'connected'
                          ? scaleReading?.isSimulated
                            ? 'SIMULATOR MODE (No physical scale connected)'
                            : 'HARDWARE SCALE CONNECTED'
                          : scaleStatusMsg}
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          scaleReading?.stable ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        {scaleStatus === 'connected'
                          ? scaleReading?.stable
                            ? 'STABLE'
                            : 'UNSTABLE'
                          : scaleStatus.toUpperCase()}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between font-mono-tabular">
                      <div className="text-4xl font-bold tracking-tight text-emerald-400">
                        {scaleReading
                          ? `${scaleReading.weight.toFixed(scaleReading.unit === 'kg' ? 3 : 0)} ${scaleReading.unit.toUpperCase()}`
                          : '0.000 KG'}
                      </div>
                      <div className="text-right">
                        <div className="text-[11px] text-slate-400">Calculated Amount</div>
                        <div className="text-xl font-bold text-white">
                          {scaleReading
                            ? formatINR(
                                calculateInvoiceLineItem({
                                  id: 'sc',
                                  product: weightProduct,
                                  enteredQty: scaleReading.weight,
                                  enteredUnit: scaleReading.unit,
                                  isInterState,
                                  measurementMethod: 'direct_scale',
                                }).lineTotal
                              )
                            : formatINR(0)}
                        </div>
                      </div>
                    </div>
                    {scaleReading && (
                      <div className="mt-2 text-[11px] font-mono text-slate-500">
                        Raw Frame: {scaleReading.rawFrame}
                      </div>
                    )}
                  </div>

                  {/* Connection & Hardware Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    {scaleStatus !== 'connected' ? (
                      <>
                        {(() => {
                          const serialProbe = probeBrowserHardwareFeature('serial');
                          const btProbe = probeBrowserHardwareFeature('bluetooth');
                          return (
                            <>
                              <button
                                type="button"
                                disabled={serialProbe.state === 'permissions_policy_blocked'}
                                onClick={() => void handleConnectScale('serial_usb')}
                                className="px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium hover:opacity-90 disabled:opacity-45"
                                title={serialProbe.reason}
                              >
                                Connect USB / RS232 Scale
                              </button>
                              <button
                                type="button"
                                disabled={btProbe.state === 'permissions_policy_blocked'}
                                onClick={() => void handleConnectScale('bluetooth')}
                                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-45"
                                title={btProbe.reason}
                              >
                                Connect Bluetooth Scale
                              </button>
                              {hasAndroidNativeHardwareBridge() && (
                                <button
                                  type="button"
                                  onClick={() => void handleConnectScale('android_native')}
                                  className="px-3 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                                >
                                  Android Native Scale
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleConnectScale('simulator')}
                                className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700"
                              >
                                Start Test Simulator
                              </button>
                            </>
                          );
                        })()}
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => void scaleAdapterRef.current?.zero()}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                        >
                          Zero
                        </button>
                        <button
                          type="button"
                          onClick={() => void scaleAdapterRef.current?.tare()}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                        >
                          Tare
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDisconnectScale()}
                          className="px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-xs font-medium text-rose-600 dark:text-rose-400"
                        >
                          Disconnect
                        </button>
                      </>
                    )}
                  </div>

                  {scaleStatus === 'policy_blocked' && (
                    <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-3 text-[11px] text-amber-900 dark:text-amber-200 space-y-1.5">
                      <div className="font-semibold">
                        Embedded Preview blocks direct serial/USB access (Permissions Policy — not a user denial).
                      </div>
                      <div>{scaleStatusMsg}</div>
                      <a
                        href={getStandaloneAppUrl()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block underline font-semibold"
                      >
                        Open BizBill Pro in a standalone browser tab →
                      </a>
                    </div>
                  )}

                  {/* Simulator controls (only shown when simulator is active) */}
                  {scaleStatus === 'connected' && scaleReading?.isSimulated && (
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        Simulator Weight Control (Place item on virtual pan)
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {[0.25, 0.5, 0.75, 1.25, 1.75, 2.5].map((w) => (
                          <button
                            key={w}
                            type="button"
                            onClick={() => applySimulatedWeight(w)}
                            className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-mono-tabular text-slate-800 dark:text-slate-200"
                          >
                            {w.toFixed(3)} kg
                          </button>
                        ))}
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={simWeightInput}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setSimWeightInput(raw);
                            if (raw.trim() === '') return;
                            const v = Number(raw);
                            if (Number.isFinite(v) && v >= 0 &&
                                scaleAdapterRef.current instanceof SimulatedScaleAdapter) {
                              // Update the simulator without formatting the controlled input
                              // on every keystroke; otherwise typing decimals gets interrupted.
                              scaleAdapterRef.current.setSimulatedWeightKg(v, true);
                            }
                          }}
                          className="w-24 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono-tabular"
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={scaleStatus !== 'connected' || !scaleReading || !scaleReading.stable || scaleReading.weight <= 0}
                    onClick={confirmScaleWeightAdd}
                    className="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition disabled:opacity-40"
                  >
                    Confirm Stable Scale Reading & Add to Bill
                  </button>
                </div>
              )}

              {/* METHOD C: BARCODE WEIGHING-SCALE LABEL SCANNING */}
              {weightTab === 'barcode' && (
                <div className="space-y-4">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Scan a supermarket weighing-scale barcode label encoding either <strong>weight</strong> (e.g., Prefix 20) or <strong>final price</strong> (e.g., Prefix 22). Price-encoded labels never double-calculate weight.
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={barcodeTestInput}
                      onChange={(e) => setBarcodeTestInput(e.target.value)}
                      placeholder="Scan or paste 13-digit scale label barcode..."
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-tabular text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const ok = handleBarcodeInput(barcodeTestInput);
                        if (ok) setWeightProduct(null);
                      }}
                      className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                    >
                      Decode & Add
                    </button>
                  </div>

                  {/* Quick sample label generators for this product */}
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Generate & Test Sample Scale Labels for {weightProduct.name} (PLU {weightProduct.sku})
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {tenant.barcodeScaleRules
                        .filter((r) => r.enabled)
                        .map((rule) => {
                          const sampleVal =
                            rule.encodeMode === 'price'
                              ? roundMoney(weightProduct.sellingPrice * 1.25)
                              : rule.weightUnit === 'g'
                              ? 500
                              : 1.25;
                          const sampleCode = generateSampleScaleBarcode(
                            rule,
                            weightProduct.sku,
                            sampleVal
                          );
                          return (
                            <button
                              key={rule.id}
                              type="button"
                              onClick={() => setBarcodeTestInput(sampleCode)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-200 hover:border-emerald-500"
                            >
                              <ScanBarcode className="w-3.5 h-3.5 text-emerald-600" />
                              <span className="font-mono">{sampleCode}</span>
                              <span className="text-slate-500">
                                ({rule.encodeMode === 'price' ? `₹${sampleVal}` : `${sampleVal} ${rule.weightUnit}`})
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CAMERA BARCODE SCANNER MODAL */}
      {showCameraScanner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Camera Barcode & Scale Label Scanner
              </h3>
              <button
                type="button"
                onClick={() => setShowCameraScanner(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="relative rounded-xl overflow-hidden bg-slate-950 aspect-video flex items-center justify-center">
              <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
              <div className="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 bg-emerald-400/80" />
            </div>
            {cameraError && (
              <p className="text-xs text-amber-600 dark:text-amber-400 leading-relaxed">{cameraError}</p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (handleBarcodeInput(barcodeTestInput)) {
                  setBarcodeTestInput('');
                  setShowCameraScanner(false);
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={barcodeTestInput}
                onChange={(e) => setBarcodeTestInput(e.target.value)}
                placeholder="Or enter barcode manually..."
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
              />
              <button
                type="submit"
                className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium"
              >
                Decode
              </button>
            </form>
          </div>
        </div>
      )}

      {/* HELD BILLS MODAL */}
      {showHeldModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Held Bills</h3>
              <button type="button" onClick={() => setShowHeldModal(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            {heldInvoices.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">No bills currently on hold.</p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-80 overflow-y-auto">
                {heldInvoices.map((h) => (
                  <div key={h.id} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-white font-mono">
                        {h.invoiceNumber} · {h.customerName}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {h.items.length} items · {formatINR(h.grandTotal)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => resumeHeldBill(h)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                    >
                      Resume
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CHECKOUT & PAYMENT MODAL */}
      {showCheckout && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Collect Payment
                </h3>
                <p className="text-xs text-slate-500 font-mono-tabular">
                  Payable Total: <strong className="text-emerald-600 dark:text-emerald-400">{formatINR(totals.grandTotal)}</strong>
                </p>
              </div>
              <button type="button" onClick={() => setShowCheckout(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            {/* Payment Method Buttons */}
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {(
                [
                  ['cash', 'Cash'],
                  ['upi', 'UPI QR'],
                  ['debit_card', 'Debit Card'],
                  ['credit_card', 'Credit Card'],
                  ['bank_transfer', 'Bank Transfer'],
                  ['credit', 'Credit Sale'],
                  ['split', 'Split Pay'],
                ] as [PaymentMethodType, string][]
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    clearNumericDrafts('amountPaid', ...splits.map((_, index) => `split:${index}`));
                    setPaymentMethod(m);
                    setUpiConfirmedManually(false);
                    if (m === 'credit') setAmountPaid(0);
                    else setAmountPaid(totals.grandTotal);
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-medium border transition ${
                    paymentMethod === m
                      ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Single Payment Amount (Supports Partial Payment) */}
            {paymentMethod !== 'split' && paymentMethod !== 'credit' && (
              <div className="space-y-2">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300 flex flex-col gap-1">
                  Amount Received (₹) — enter less for partial payment
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={totals.grandTotal}
                    value={cartNumericDrafts.amountPaid ?? (amountPaid ? String(amountPaid) : '')}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setCartNumericDraft('amountPaid', raw);
                      if (raw.trim() !== '' && Number.isFinite(Number(raw))) setAmountPaid(Math.max(0, Number(raw)));
                    }}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-base font-mono-tabular font-bold text-slate-900 dark:text-white"
                  />
                </label>
                {totals.grandTotal - amountPaid > 0.01 && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Remaining balance {formatINR(totals.grandTotal - amountPaid)} will be recorded to customer credit ledger.
                  </p>
                )}
              </div>
            )}

            {/* Split Payment Builder */}
            {paymentMethod === 'split' && (
              <div className="space-y-2.5">
                {splits.map((sp, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      value={sp.method}
                      onChange={(e) =>
                        setSplits((prev) =>
                          prev.map((s, i) =>
                            i === idx
                              ? { ...s, method: e.target.value as PaymentSplit['method'] }
                              : s
                          )
                        )
                      }
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                    >
                      <option value="cash">Cash</option>
                      <option value="upi">UPI</option>
                      <option value="debit_card">Debit Card</option>
                      <option value="credit_card">Credit Card</option>
                      <option value="bank_transfer">Bank Transfer</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={cartNumericDrafts[`split:${idx}`] ?? (sp.amount ? String(sp.amount) : '')}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setCartNumericDraft(`split:${idx}`, raw);
                        if (raw.trim() !== '' && Number.isFinite(Number(raw))) {
                          setSplits((prev) => prev.map((split, i) =>
                            i === idx ? { ...split, amount: Math.max(0, Number(raw)) } : split
                          ));
                        }
                      }}
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-tabular"
                    />
                    {splits.length > 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSplits((prev) => prev.filter((_, i) => i !== idx));
                          setCartNumericDrafts((prev) => {
                            const next = { ...prev };
                            delete next[`split:${idx}`];
                            const shifted: Record<string, string> = {};
                            Object.entries(next).forEach(([key, value]) => {
                              const oldIndex = key.startsWith('split:') ? Number(key.slice(6)) : NaN;
                              if (Number.isInteger(oldIndex) && oldIndex >= 0) {
                                shifted[`split:${oldIndex > idx ? oldIndex - 1 : oldIndex}`] = value;
                                delete next[key];
                              }
                            });
                            return { ...next, ...shifted };
                          });
                        }}
                        className="p-1.5 text-rose-500"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setSplits((prev) => [...prev, { method: 'cash', amount: 0 }])}
                  className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Split Line
                </button>
              </div>
            )}

            {/* Dynamic Amount-Aware UPI QR (Manual Verification Required) */}
            {(paymentMethod === 'upi' ||
              (paymentMethod === 'split' && splits.some((s) => s.method === 'upi' && s.amount > 0))) && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                  <QrCode className="w-4 h-4 text-emerald-600" />
                  Dynamic UPI Payment QR
                </div>
                {tenant.upiId && upiQrDataUrl ? (
                  <div className="flex flex-col items-center gap-2">
                    <img src={upiQrDataUrl} alt="UPI QR" className="w-40 h-40 rounded-lg bg-white p-2" />
                    <div className="text-xs text-slate-600 dark:text-slate-300 font-mono">
                      {tenant.upiMerchantName || tenant.businessName} · {tenant.upiId}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-amber-600">
                    Configure your Merchant UPI ID in Settings → Shop Profile to generate scannable QR codes.
                  </p>
                )}
                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={upiConfirmedManually}
                    onChange={(e) => setUpiConfirmedManually(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-emerald-600"
                  />
                  <span>
                    I have verified receipt of the UPI funds on my merchant app/soundbox. (QR generation alone does not mark payment successful.)
                  </span>
                </label>
              </div>
            )}

            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Invoice Note (optional)
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Delivery note, transaction ref, etc."
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
              />
            </label>

            <button
              type="button"
              disabled={savingBill}
              onClick={() => void finalizeSale()}
              className="w-full py-3 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {savingBill ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              Complete Bill & Generate Receipt
            </button>
          </div>
        </div>
      )}

      {/* COMPLETED INVOICE RECEIPT MODAL */}
      {completedInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Invoice {completedInvoice.invoiceNumber} — Premium Custom Receipt
              </h3>
              <button
                type="button"
                onClick={() => setCompletedInvoice(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <ReceiptPreview
              invoice={completedInvoice}
              tenant={tenant}
              onOpenPrinterSettings={
                onOpenPrinterSettings
                  ? () => {
                      setCompletedInvoice(null);
                      onOpenPrinterSettings();
                    }
                  : undefined
              }
            />
          </div>
        </div>
      )}
    </div>
  );
};
