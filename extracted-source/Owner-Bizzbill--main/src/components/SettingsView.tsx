import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from 'firebase/auth';
import {
  CloudUpload,
  Download,
  Globe,
  Palette,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Scale,
  ScanBarcode,
  Store,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  decodeScaleBarcode,
  findProductByScaleCode,
  generateSampleScaleBarcode,
} from '../engines/barcodeScale';
import { formatINR, getTodayIST } from '../engines/financial';
import { auth } from '../lib/firebase';
import { triggerJsonDownload } from '../engines/offlineSync';
import {
  createScaleAdapter,
  type ScaleConnectionStatus,
} from '../engines/weighingScale';
import {
  makeId,
  recordAuditLog,
  syncOfflineOutbox,
  updateTenantSettings,
} from '../services/firestoreService';
import { PWAInstallButton } from './PWAInstallButton';
import { ReceiptPreview } from './ReceiptPreview';
import { ThermalPrinterSettings } from './ThermalPrinterSettings';
import { useThermalPrinter } from '../context/ThermalPrinterContext';
import type {
  BarcodeScaleRule,
  BorderArtworkStyle,
  Customer,
  Invoice,
  LogoPlacement,
  Product,
  ReceiptConfig,
  RegionalConfig,
  ScaleConfig,
  StampPreset,
  Tenant,
} from '../types';

export type SettingsSubTab = 'receipt' | 'printer' | 'scale' | 'profile' | 'offline' | 'regional';

interface SettingsViewProps {
  isActive?: boolean;
  tenant: Tenant;
  products: Product[];
  invoices: Invoice[];
  customers: Customer[];
  pendingSyncCount: number;
  actorUid: string;
  actorName: string;
  initialSubTab?: SettingsSubTab;
  onTenantUpdated: (updated: Tenant) => void;
  onSyncComplete: () => void;
}



function compressImageFileToDataUrl(file: File, maxDim = 280): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(String(reader.result));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/png', 0.9));
      };
      img.onerror = reject;
      img.src = String(reader.result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  isActive = true,
  tenant,
  products,
  invoices,
  customers,
  pendingSyncCount,
  actorUid,
  actorName,
  initialSubTab,
  onTenantUpdated,
  onSyncComplete,
}) => {
  const [subTab, setSubTab] = useState<SettingsSubTab>(initialSubTab || 'receipt');
  const subTabHistoryRef = useRef<SettingsSubTab[]>([]);
  const navigateSettingsTo = (next: SettingsSubTab) => {
    if (next === subTab) return;
    subTabHistoryRef.current.push(subTab);
    setSubTab(next);
  };

  useEffect(() => {
    if (!isActive) return;
    const handleNestedBack = (event: Event) => {
      if (!subTabHistoryRef.current.length) return;
      event.preventDefault();
      setSubTab(subTabHistoryRef.current.pop()!);
    };
    window.addEventListener('bizbill:back', handleNestedBack);
    return () => window.removeEventListener('bizbill:back', handleNestedBack);
  }, [isActive]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState('');
  const [passwordError, setPasswordError] = useState('');

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  const handleChangeOwnPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    const currentUser = auth.currentUser;
    if (!currentUser?.email || !currentUser.providerData.some((provider) => provider.providerId === 'password')) {
      setPasswordError('This login does not use an in-app password. Manage it through the linked sign-in provider.');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError('Use at least 8 characters for the new password.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError('The new password and confirmation do not match.');
      return;
    }
    if (currentPassword === newPassword) {
      setPasswordError('Choose a new password different from your current password.');
      return;
    }

    setPasswordSaving(true);
    setPasswordError('');
    setPasswordMessage('');
    try {
      const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
      await reauthenticateWithCredential(currentUser, credential);
      await updatePassword(currentUser, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPasswordMessage('Your login password was updated successfully.');
    } catch (error) {
      const code = (error as { code?: string })?.code;
      setPasswordError(
        code === 'auth/wrong-password' || code === 'auth/invalid-credential'
          ? 'Current password is incorrect.'
          : error instanceof Error
            ? error.message
            : 'Password could not be changed. Please try again.'
      );
    } finally {
      setPasswordSaving(false);
    }
  };

  // Editable drafts
  const [profile, setProfile] = useState({
    businessName: tenant.businessName,
    businessType: tenant.businessType,
    gstin: tenant.gstin,
    phone: tenant.phone,
    email: tenant.email,
    address: tenant.address,
    state: tenant.state,
    upiId: tenant.upiId,
    upiMerchantName: tenant.upiMerchantName,
    invoicePrefix: tenant.invoicePrefix,
  });

  const [receiptCfg, setReceiptCfg] = useState<ReceiptConfig>(tenant.receiptConfig);
  const { config: activePrinterConfig } = useThermalPrinter();
  const [scaleCfg, setScaleCfg] = useState<ScaleConfig>(tenant.scaleConfig);
  const [rules, setRules] = useState<BarcodeScaleRule[]>(tenant.barcodeScaleRules);
  const [regionalCfg, setRegionalCfg] = useState<RegionalConfig>(tenant.regionalConfig);

  // Hardware test states
  const [testScaleStatus, setTestScaleStatus] = useState<ScaleConnectionStatus>('disconnected');
  const [testScaleMsg, setTestScaleMsg] = useState('Not connected. Click "Test Scale Connection" to check driver/adapter.');
  const [testBarcodeInput, setTestBarcodeInput] = useState(() => {
    const firstRule = tenant.barcodeScaleRules[0];
    return firstRule ? generateSampleScaleBarcode(firstRule, '00101', 1.25) : '2000101012500';
  });
  const [syncing, setSyncing] = useState(false);

  const sampleInvoice: Invoice = useMemo(
    () => ({
      id: 'preview_inv',
      tenantId: tenant.id,
      invoiceNumber: `${profile.invoicePrefix || 'BBP'}-${tenant.invoiceCounter || 1001}`,
      idempotencyKey: 'preview',
      customerId: '',
      customerName: 'Ananya Rao',
      customerPhone: '+91 98450 22334',
      customerGstin: '',
      cashierName: actorName,
      isInterState: false,
      items: [
        {
          id: 'i1',
          productId: 'p1',
          productName: 'Sona Masoori Rice',
          category: 'Staples',
          sku: '00101',
          hsn: '1006',
          baseUnit: 'kg',
          enteredQty: 1.25,
          enteredUnit: 'kg',
          baseQty: 1.25,
          unitPrice: 60,
          mrp: 68,
          purchasePrice: 48,
          discountPercent: 0,
          discountAmount: 0,
          gstRate: 5,
          gstInclusive: true,
          taxableValue: 71.43,
          cgstAmount: 1.79,
          sgstAmount: 1.78,
          igstAmount: 0,
          taxAmount: 3.57,
          lineTotal: 75,
          measurementMethod: 'direct_scale',
        },
        {
          id: 'i2',
          productId: 'p2',
          productName: 'Farm Fresh Tomato',
          category: 'Produce',
          sku: '00103',
          hsn: '0702',
          baseUnit: 'kg',
          enteredQty: 500,
          enteredUnit: 'g',
          baseQty: 0.5,
          unitPrice: 80,
          mrp: 90,
          purchasePrice: 55,
          discountPercent: 0,
          discountAmount: 0,
          gstRate: 0,
          gstInclusive: true,
          taxableValue: 40,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          taxAmount: 0,
          lineTotal: 40,
          measurementMethod: 'barcode_weight_label',
        },
      ],
      subtotal: 115,
      itemDiscountTotal: 0,
      billDiscount: 0,
      taxableTotal: 111.43,
      cgstTotal: 1.79,
      sgstTotal: 1.78,
      igstTotal: 0,
      taxTotal: 3.57,
      grandTotal: 115,
      estimatedCost: 87.5,
      estimatedProfit: 23.93,
      paymentMethod: 'upi',
      paymentSplits: [{ method: 'upi', amount: 115 }],
      amountPaid: 115,
      balanceDue: 0,
      status: 'paid',
      notes: '',
      offlineCreated: false,
      date: getTodayIST(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    [tenant.id, tenant.invoiceCounter, profile.invoicePrefix, actorName]
  );

  const decodedBarcodeTest = useMemo(() => {
    const res = decodeScaleBarcode(testBarcodeInput, rules);
    const matchedProd = res.productCode ? findProductByScaleCode(res.productCode, products) : undefined;
    return { ...res, matchedProd };
  }, [testBarcodeInput, rules, products]);

  const hasUnsavedSettings = useMemo(() => {
    const originalProfile = {
      businessName: tenant.businessName,
      businessType: tenant.businessType,
      gstin: tenant.gstin,
      phone: tenant.phone,
      email: tenant.email,
      address: tenant.address,
      state: tenant.state,
      upiId: tenant.upiId,
      upiMerchantName: tenant.upiMerchantName,
      invoicePrefix: tenant.invoicePrefix,
    };
    return (
      JSON.stringify(profile) !== JSON.stringify(originalProfile) ||
      JSON.stringify(receiptCfg) !== JSON.stringify(tenant.receiptConfig) ||
      JSON.stringify(scaleCfg) !== JSON.stringify(tenant.scaleConfig) ||
      JSON.stringify(rules) !== JSON.stringify(tenant.barcodeScaleRules) ||
      JSON.stringify(regionalCfg) !== JSON.stringify(tenant.regionalConfig)
    );
  }, [profile, receiptCfg, scaleCfg, rules, regionalCfg, tenant]);

  // Warn before a browser/WebView refresh or close if any settings draft is unsaved.
  useEffect(() => {
    if (!hasUnsavedSettings) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [hasUnsavedSettings]);

  const showSaved = (msg: string) => {
    setMessage(msg);
    setTimeout(() => setMessage(''), 3000);
  };

  const persistPatch = async (patch: Partial<Tenant>, auditAction: string, detail: string) => {
    setSaving(true);
    try {
      await updateTenantSettings(tenant.id, patch);
      await recordAuditLog(tenant.id, actorUid, actorName, auditAction, tenant.businessName, detail);
      onTenantUpdated({ ...tenant, ...patch });
      showSaved('Settings saved and synced.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await compressImageFileToDataUrl(file, 260);
    setReceiptCfg((prev) => ({ ...prev, showLogo: true, logoMode: 'uploaded_png', logoDataUrl: dataUrl }));
    e.target.value = '';
  };

  const handleExtraArtworkUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await compressImageFileToDataUrl(file, 240);
    setReceiptCfg((prev) => ({
      ...prev,
      extraArtworkDataUrl: dataUrl,
      extraArtworkPlacement: prev.extraArtworkPlacement === 'none' ? 'footer' : prev.extraArtworkPlacement,
    }));
    e.target.value = '';
  };

  const handleTestScaleConnection = async () => {
    const adapter = createScaleAdapter(scaleCfg.connectionType);
    await adapter.connect(scaleCfg, {
      onReading: (r) => {
        setTestScaleMsg(
          `${r.isSimulated ? '[SIMULATOR] ' : '[HARDWARE] '}Received ${r.weight} ${r.unit} (${r.stable ? 'STABLE' : 'UNSTABLE'}) · Frame: ${r.rawFrame}`
        );
      },
      onStatusChange: (st, msg) => {
        setTestScaleStatus(st);
        setTestScaleMsg(msg);
      },
    });
    setTimeout(() => {
      void adapter.disconnect();
    }, 3000);
  };

  const addNewBarcodeRule = () => {
    setRules((prev) => [
      ...prev,
      {
        id: makeId('rule'),
        name: `Custom Rule #${prev.length + 1}`,
        enabled: true,
        prefix: '24',
        totalLength: 13,
        encodeMode: 'weight',
        productCodeStart: 2,
        productCodeLength: 5,
        valueStart: 7,
        valueLength: 5,
        decimalPlaces: 3,
        weightUnit: 'kg',
        validateCheckDigit: true,
      },
    ]);
  };

  return (
    <div className="space-y-4">
      {message && (
        <div className="rounded-lg bg-emerald-600 text-white px-4 py-2 text-xs font-medium">
          {message}
        </div>
      )}

      {/* Settings Sub-Tabs */}
      <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 overflow-x-auto">
        {(
          [
            ['printer', 'Thermal Printer', Printer],
            ['receipt', 'Bill & Receipt Designer', Palette],
            ['scale', 'Weighing Scale & Barcode Labels', Scale],
            ['profile', 'Shop Profile & GST', Store],
            ['offline', 'Offline Sync & Backup', CloudUpload],
            ['regional', 'Language, Theme & Plan', Globe],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => navigateSettingsTo(key)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition ${
              subTab === key
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* TAB 0: REAL PHYSICAL THERMAL PRINTER SETTINGS */}
      {subTab === 'printer' && (
        <ThermalPrinterSettings
          tenant={{ ...tenant, ...profile, receiptConfig: receiptCfg }}
          sampleInvoice={sampleInvoice}
        />
      )}

      {/* TAB 1: BILL & RECEIPT DESIGNER (LOGO, DIMENSIONS, PLACEMENT, FONTS, CUSTOM TEXTS & ARTWORK) */}
      {subTab === 'receipt' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Controls Column */}
          <div className="xl:col-span-7 space-y-4">
            {/* 1. Logo, Dimensions & Placement */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
                <h4 className="font-semibold text-sm text-slate-900 dark:text-white">
                  1. Business Logo, Dimensions & Placement Area
                </h4>
                <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={receiptCfg.showLogo}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, showLogo: e.target.checked })}
                    className="rounded text-emerald-600"
                  />
                  Include Logo on Bill
                </label>
              </div>

              {receiptCfg.showLogo && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        ['uploaded_png', 'Upload Custom PNG'],
                        ['sample_emblem', 'Built-in Emblem'],
                        ['text_monogram', 'Text Monogram'],
                      ] as const
                    ).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setReceiptCfg({ ...receiptCfg, logoMode: mode })}
                        className={`py-2 px-3 rounded-lg border font-medium transition ${
                          receiptCfg.logoMode === mode
                            ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {receiptCfg.logoMode === 'uploaded_png' && (
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white font-medium cursor-pointer hover:opacity-90">
                        <Upload className="w-3.5 h-3.5" />
                        Upload Business Logo (PNG / JPG / SVG)
                        <input type="file" accept="image/*" onChange={handleLogoUpload} className="hidden" />
                      </label>
                      {receiptCfg.logoDataUrl && (
                        <button
                          type="button"
                          onClick={() => setReceiptCfg({ ...receiptCfg, logoDataUrl: '' })}
                          className="text-rose-600 hover:underline"
                        >
                          Remove PNG
                        </button>
                      )}
                    </div>
                  )}

                  {receiptCfg.logoMode === 'text_monogram' && (
                    <label className="block font-medium">
                      Monogram / Text Mark (2–6 characters)
                      <input
                        maxLength={6}
                        value={receiptCfg.logoMonogramText}
                        onChange={(e) => setReceiptCfg({ ...receiptCfg, logoMonogramText: e.target.value })}
                        className="mt-1 w-40 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 font-bold uppercase"
                      />
                    </label>
                  )}

                  {/* Placement Area */}
                  <label className="block font-medium">
                    Logo Placement Area
                    <select
                      value={receiptCfg.logoPlacement}
                      onChange={(e) =>
                        setReceiptCfg({ ...receiptCfg, logoPlacement: e.target.value as LogoPlacement })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                    >
                      <option value="top-center">Top Center (Classic Thermal Header)</option>
                      <option value="top-left">Top Left Aligned</option>
                      <option value="top-right">Top Right Aligned</option>
                    </select>
                  </label>

                  {/* Thermal-printable logo width */}
                  <label className="flex flex-col gap-1 font-medium">
                    Printed Logo Width: {receiptCfg.logoWidthPx}px
                    <input
                      type="range"
                      min={28}
                      max={160}
                      value={receiptCfg.logoWidthPx}
                      onChange={(e) => setReceiptCfg({ ...receiptCfg, logoWidthPx: parseInt(e.target.value, 10) })}
                    />
                  </label>
                </div>
              )}
            </div>

            {/* 2. Receipt Content & Printable Header */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                2. Receipt Paper & Printable Heading
              </h4>
              <p className="text-[11px] text-slate-500">
                Paper width follows the active setting in Thermal Printer. The preview uses that same 58mm / 80mm width as the physical print.
              </p>
              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={receiptCfg.headerBold}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, headerBold: e.target.checked })} />
                  Bold Store Heading (prints)
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={receiptCfg.headerUppercase}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, headerUppercase: e.target.checked })} />
                  Uppercase Heading (prints)
                </label>
                <span className="text-[11px] text-slate-500">Thermal text uses the printer's supported default fonts. Unsupported scripts are raster-printed.</span>
              </div>
            </div>

            {/* 3. Custom Texts, Artwork & Extraordinary Elements */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                3. Custom Texts, Decorative Borders, Stamps & Extra Artwork
              </h4>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 font-medium">
                  Bill Super-Title (e.g. TAX INVOICE, CASH MEMO)
                  <input
                    value={receiptCfg.invoiceTitle}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, invoiceTitle: e.target.value })}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  />
                </label>
                <label className="flex flex-col gap-1 font-medium">
                  Business Tagline / Subheading
                  <input
                    value={receiptCfg.businessTagline}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, businessTagline: e.target.value })}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  />
                </label>
                <label className="sm:col-span-2 flex flex-col gap-1 font-medium">
                  Promo / Festive Announcement Banner (Optional)
                  <input
                    value={receiptCfg.promoBannerText}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, promoBannerText: e.target.value })}
                    placeholder="e.g., Festive Offer: 5% off on Weekend Grocery Orders!"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  />
                </label>
                <label className="flex flex-col gap-1 font-medium">
                  Thank-You Message
                  <input
                    value={receiptCfg.thankYouMessage}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, thankYouMessage: e.target.value })}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  />
                </label>
                <label className="flex flex-col gap-1 font-medium">
                  Terms & Exchange Policy
                  <input
                    value={receiptCfg.termsText}
                    onChange={(e) => setReceiptCfg({ ...receiptCfg, termsText: e.target.value })}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  />
                </label>

                <label className="flex flex-col gap-1 font-medium">
                  Ornamental Divider / Border Artwork
                  <select
                    value={receiptCfg.borderArtwork}
                    onChange={(e) =>
                      setReceiptCfg({ ...receiptCfg, borderArtwork: e.target.value as BorderArtworkStyle })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  >
                    <option value="dashed">Classic Dashed Thermal Line</option>
                    <option value="double-line">Double Executive Rule</option>
                    <option value="geometric">Geometric Diamond Pattern (◆ ◇)</option>
                    <option value="scalloped">Festive Star Motif (• ✦ •)</option>
                    <option value="none">Clean Minimal (No Divider)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1 font-medium">
                  Decorative Stamp / Seal
                  <select
                    value={receiptCfg.stampPreset}
                    onChange={(e) =>
                      setReceiptCfg({ ...receiptCfg, stampPreset: e.target.value as StampPreset })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  >
                    <option value="none">No Stamp</option>
                    <option value="PAID">PAID Stamp</option>
                    <option value="ORIGINAL FOR RECIPIENT">ORIGINAL FOR RECIPIENT</option>
                    <option value="100% FRESH & PURE">100% FRESH & PURE</option>
                    <option value="GST COMPLIANT">GST COMPLIANT</option>
                    <option value="CUSTOM">Custom Stamp Text...</option>
                  </select>
                </label>

                {receiptCfg.stampPreset === 'CUSTOM' && (
                  <label className="sm:col-span-2 flex flex-col gap-1 font-medium">
                    Custom Stamp Text
                    <input
                      value={receiptCfg.customStampText}
                      onChange={(e) => setReceiptCfg({ ...receiptCfg, customStampText: e.target.value })}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 uppercase"
                    />
                  </label>
                )}
              </div>

              {/* Extra Artwork PNG (FSSAI badge, Signature, Festive Graphic) */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <div className="font-medium text-slate-700 dark:text-slate-300">
                  Extra Custom Artwork PNG (FSSAI / ISO Badge, Stamp, Signature, Festive Motif)
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                    <Upload className="w-3.5 h-3.5" /> Upload Extra Artwork PNG
                    <input type="file" accept="image/*" onChange={handleExtraArtworkUpload} className="hidden" />
                  </label>
                  <select
                    value={receiptCfg.extraArtworkPlacement}
                    onChange={(e) =>
                      setReceiptCfg({
                        ...receiptCfg,
                        extraArtworkPlacement: e.target.value as ReceiptConfig['extraArtworkPlacement'],
                      })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
                  >
                    <option value="none">Hide Extra Artwork</option>
                    <option value="header-right">Header Right</option>
                    <option value="beside-total">Beside Grand Total</option>
                    <option value="footer">Receipt Footer</option>
                  </select>
                  <label className="flex items-center gap-1.5">
                    Width: {receiptCfg.extraArtworkWidthPx}px
                    <input
                      type="range"
                      min={28}
                      max={140}
                      value={receiptCfg.extraArtworkWidthPx}
                      onChange={(e) =>
                        setReceiptCfg({ ...receiptCfg, extraArtworkWidthPx: parseInt(e.target.value, 10) })
                      }
                    />
                  </label>
                </div>
              </div>

              {/* Field Toggles */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                {(
                  [
                    ['showShopName', 'Show Shop Name'],
                    ['showGstin', 'Show GSTIN'],
                    ['showHsn', 'Show HSN Codes'],
                    ['showGstBreakup', 'GST Breakup'],
                    ['showCashierName', 'Cashier Name'],
                    ['showCustomerDetails', 'Customer Info'],
                    ['showWeightMethodTag', 'Weight Method'],
                    ['showUpiQr', 'Dynamic UPI QR'],
                    ['showSavingsSummary', 'MRP Savings'],
                    ['showSignatureBox', 'Signature Box'],
                    ['showItemHorizontalLines', 'Item Horizontal Lines'],
                    ['showItemVerticalLines', 'Item Vertical Lines'],
                  ] as [keyof ReceiptConfig, string][]
                ).map(([k, lbl]) => (
                  <label key={k} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(receiptCfg[k])}
                      onChange={(e) => setReceiptCfg({ ...receiptCfg, [k]: e.target.checked })}
                      className="rounded text-emerald-600"
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void persistPatch(
                    { receiptConfig: receiptCfg },
                    'RECEIPT_DESIGN_UPDATED',
                    `Updated printable receipt content, logo (${receiptCfg.showLogo ? receiptCfg.logoPlacement : 'off'}), active printer paper (${activePrinterConfig.paperWidth})`
                  )
                }
                className="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 inline-flex items-center justify-center gap-1.5"
              >
                <Save className="w-4 h-4" />
                Save Bill & Receipt Design
              </button>
            </div>
          </div>

          {/* Live Real-Time Preview Column */}
          <div className="xl:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900/70 p-4 sticky top-4">
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
              Live Receipt Preview (Updates Instantly)
            </div>
            <ReceiptPreview
              invoice={sampleInvoice}
              tenant={{ ...tenant, ...profile, receiptConfig: receiptCfg }}
              configOverride={receiptCfg}
              paperSizeOverride={activePrinterConfig.paperWidth}
              onOpenPrinterSettings={() => navigateSettingsTo('printer')}
            />
          </div>
        </div>
      )}

      {/* TAB 2: WEIGHING SCALE (METHOD B) & BARCODE LABEL RULES (METHOD C) */}
      {subTab === 'scale' && (
        <div className="space-y-5">
          {/* Method B Hardware Configuration */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  Method B — Electronic Weighing Scale Hardware Adapter
                </h4>
                <p className="text-slate-500">
                  Configure USB/RS232 serial, Bluetooth GATT, network bridge, or built-in test simulator.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleTestScaleConnection()}
                className="px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 text-white font-semibold"
              >
                Test Scale Connection
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="flex flex-col gap-1 font-medium">
                Connection Interface
                <select
                  value={scaleCfg.connectionType}
                  onChange={(e) =>
                    setScaleCfg({ ...scaleCfg, connectionType: e.target.value as ScaleConfig['connectionType'] })
                  }
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="simulator">Built-in Simulator (Testing Without Physical Hardware)</option>
                  <option value="serial_usb">USB / RS232 Serial (Web Serial API — Standalone Desktop)</option>
                  <option value="bluetooth">Bluetooth Scale (Web Bluetooth GATT — BLE)</option>
                  <option value="android_native">Android Native Bridge (Kotlin USB-Serial / RS232 / BT SPP)</option>
                  <option value="network">Network / Local Bridge (WebSocket)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Scale Protocol / Model Adapter
                <select
                  value={scaleCfg.protocol}
                  onChange={(e) =>
                    setScaleCfg({ ...scaleCfg, protocol: e.target.value as ScaleConfig['protocol'] })
                  }
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="generic_ascii">Generic ASCII / STX-ETX</option>
                  <option value="essae">Essae Teraoka / DS Series</option>
                  <option value="cas">CAS PR / ER / PD Series</option>
                  <option value="mettler_toledo">Mettler-Toledo 8217 / SICS</option>
                  <option value="and_gf">A&D Weighing Standard</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Baud Rate (RS232 / USB)
                <select
                  value={scaleCfg.baudRate}
                  onChange={(e) => setScaleCfg({ ...scaleCfg, baudRate: parseInt(e.target.value, 10) })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                >
                  {[2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => (
                    <option key={b} value={b}>
                      {b} bps
                    </option>
                  ))}
                </select>
              </label>

              {scaleCfg.connectionType === 'network' && (
                <label className="sm:col-span-2 flex flex-col gap-1 font-medium">
                  Network Scale Bridge WebSocket URL
                  <input
                    value={scaleCfg.networkEndpoint}
                    onChange={(e) => setScaleCfg({ ...scaleCfg, networkEndpoint: e.target.value })}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                  />
                </label>
              )}
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 text-xs">
              <strong>Adapter Status ({testScaleStatus.toUpperCase()}):</strong> {testScaleMsg}
              <div className="text-[11px] text-slate-500 mt-1">
                Note: Physical hardware validation requires connecting a compatible USB-Serial/RS232 or BLE scale on a supported browser (Chrome/Edge). Simulator mode never reports itself as physical hardware.
              </div>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void persistPatch(
                  { scaleConfig: scaleCfg },
                  'SCALE_CONFIG_UPDATED',
                  `Scale interface: ${scaleCfg.connectionType}, protocol: ${scaleCfg.protocol}, baud: ${scaleCfg.baudRate}`
                )
              }
              className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold"
            >
              Save Scale Settings
            </button>
          </div>

          {/* Method C Configurable Barcode Rules & Live Tester */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <ScanBarcode className="w-4 h-4 text-emerald-600" />
                  Method C — Weighing-Scale Barcode Label Rules & Live Decoder
                </h4>
                <p className="text-slate-500">
                  Configure prefix, product code offsets, weight/price field positions, decimal placement, and check-digit rules.
                </p>
              </div>
              <button
                type="button"
                onClick={addNewBarcodeRule}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium"
              >
                <Plus className="w-3.5 h-3.5" /> Add Rule
              </button>
            </div>

            <div className="space-y-3">
              {rules.map((r, idx) => (
                <div
                  key={r.id}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-end"
                >
                  <label className="col-span-2 flex flex-col gap-1 font-medium">
                    Rule Name
                    <input
                      value={r.name}
                      onChange={(e) =>
                        setRules((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                      }
                      className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
                    />
                  </label>
                  <label className="flex flex-col gap-1 font-medium">
                    Prefix
                    <input
                      value={r.prefix}
                      onChange={(e) =>
                        setRules((prev) => prev.map((x, i) => (i === idx ? { ...x, prefix: e.target.value } : x)))
                      }
                      className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-1 font-medium">
                    Encodes
                    <select
                      value={r.encodeMode}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, encodeMode: e.target.value as 'weight' | 'price' } : x
                          )
                        )
                      }
                      className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5"
                    >
                      <option value="weight">Weight</option>
                      <option value="price">Total Price</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 font-medium">
                    Prod Pos / Len
                    <div className="flex gap-1">
                      <input
                        type="number"
                        value={r.productCodeStart === 0 ? '' : r.productCodeStart}
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, productCodeStart: parseInt(e.target.value, 10) || 0 } : x
                            )
                          )
                        }
                        className="w-1/2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1.5 font-mono"
                      />
                      <input
                        type="number"
                        value={r.productCodeLength === 0 ? '' : r.productCodeLength}
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, productCodeLength: parseInt(e.target.value, 10) || 0 } : x
                            )
                          )
                        }
                        className="w-1/2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1.5 font-mono"
                      />
                    </div>
                  </label>
                  <label className="flex flex-col gap-1 font-medium">
                    Val Pos / Len / Dec
                    <div className="flex gap-1">
                      <input
                        type="number"
                        value={r.valueStart === 0 ? '' : r.valueStart}
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, valueStart: parseInt(e.target.value, 10) || 0 } : x
                            )
                          )
                        }
                        className="w-1/3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1 py-1.5 font-mono"
                      />
                      <input
                        type="number"
                        value={r.valueLength === 0 ? '' : r.valueLength}
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, valueLength: parseInt(e.target.value, 10) || 0 } : x
                            )
                          )
                        }
                        className="w-1/3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1 py-1.5 font-mono"
                      />
                      <input
                        type="number"
                        value={r.decimalPlaces === 0 ? '' : r.decimalPlaces}
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, decimalPlaces: parseInt(e.target.value, 10) || 0 } : x
                            )
                          )
                        }
                        className="w-1/3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1 py-1.5 font-mono"
                      />
                    </div>
                  </label>
                  <div className="col-span-full flex items-center justify-between pt-1">
                    <div className="flex items-center gap-4">
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          onChange={(e) =>
                            setRules((prev) => prev.map((x, i) => (i === idx ? { ...x, enabled: e.target.checked } : x)))
                          }
                        />
                        Enabled
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={r.validateCheckDigit}
                          onChange={(e) =>
                            setRules((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, validateCheckDigit: e.target.checked } : x))
                            )
                          }
                        />
                        Verify EAN-13 Check Digit
                      </label>
                    </div>
                    {rules.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-600 inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Remove
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Interactive Barcode Testing Tool */}
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-4 space-y-2.5">
              <div className="font-semibold text-slate-900 dark:text-white">
                Barcode Label Testing Tool
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  value={testBarcodeInput}
                  onChange={(e) => setTestBarcodeInput(e.target.value)}
                  placeholder="Enter sample 13-digit weighing scale barcode..."
                  className="flex-1 min-w-[200px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
                {rules[0] && (
                  <button
                    type="button"
                    onClick={() => setTestBarcodeInput(generateSampleScaleBarcode(rules[0], '00101', 1.25))}
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-medium"
                  >
                    Sample Weight (1.250 kg)
                  </button>
                )}
                {rules[1] && (
                  <button
                    type="button"
                    onClick={() => setTestBarcodeInput(generateSampleScaleBarcode(rules[1], '00103', 75))}
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-medium"
                  >
                    Sample Price (₹75.00)
                  </button>
                )}
              </div>
              <div className="text-xs font-mono-tabular">
                {decodedBarcodeTest.valid ? (
                  <div className="text-emerald-700 dark:text-emerald-400">
                    Decoded via <strong>{decodedBarcodeTest.ruleName}</strong> → PLU:{' '}
                    <strong>{decodedBarcodeTest.productCode}</strong> (
                    {decodedBarcodeTest.matchedProd ? decodedBarcodeTest.matchedProd.name : 'Unmatched SKU'}) ·{' '}
                    {decodedBarcodeTest.encodeMode === 'price'
                      ? `Final Price: ${formatINR(decodedBarcodeTest.decodedValue || 0)} (No double weight calculation)`
                      : `Weight: ${decodedBarcodeTest.decodedValue} ${decodedBarcodeTest.weightUnit?.toUpperCase()}`}
                  </div>
                ) : (
                  <div className="text-rose-600">
                    {decodedBarcodeTest.error || 'No enabled rule matched this barcode format.'}
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void persistPatch(
                  { barcodeScaleRules: rules },
                  'BARCODE_RULES_UPDATED',
                  `Saved ${rules.length} weighing-scale barcode parsing rules`
                )
              }
              className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold"
            >
              Save Barcode Label Rules
            </button>
          </div>
        </div>
      )}

      {/* TAB 3: SHOP PROFILE & GST */}
      {subTab === 'profile' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 max-w-3xl text-xs">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">Shop Profile, GSTIN & UPI Details</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 font-medium">
              Business / Shop Name
              <input value={profile.businessName} onChange={(e) => setProfile({ ...profile, businessName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Business Category
              <input value={profile.businessType} onChange={(e) => setProfile({ ...profile, businessType: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              GSTIN (15-character Indian GST Number)
              <input value={profile.gstin} onChange={(e) => setProfile({ ...profile, gstin: e.target.value.toUpperCase() })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono" />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              State (for CGST/SGST vs IGST)
              <input value={profile.state} onChange={(e) => setProfile({ ...profile, state: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Phone Number
              <input value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Invoice Number Prefix
              <input value={profile.invoicePrefix} onChange={(e) => setProfile({ ...profile, invoicePrefix: e.target.value.toUpperCase() })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono" />
            </label>
            <label className="sm:col-span-2 flex flex-col gap-1 font-medium">
              Store Address
              <input value={profile.address} onChange={(e) => setProfile({ ...profile, address: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Merchant UPI ID (for Dynamic Payment QR)
              <input value={profile.upiId} onChange={(e) => setProfile({ ...profile, upiId: e.target.value })} placeholder="yourshop@okaxis" className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono" />
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Merchant UPI Display Name
              <input value={profile.upiMerchantName} onChange={(e) => setProfile({ ...profile, upiMerchantName: e.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void persistPatch(profile, 'SHOP_PROFILE_UPDATED', `Updated business profile & GSTIN (${profile.gstin})`)}
            className="px-5 py-2.5 rounded-lg bg-emerald-600 text-white font-semibold"
          >
            Save Shop Profile
          </button>
        </div>
      )}

      {/* TAB 4: OFFLINE SYNC & BACKUP */}
      {subTab === 'offline' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 max-w-2xl text-xs">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">Offline Synchronization, PWA & Data Backup</h4>
          <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-4 flex items-center justify-between">
            <div>
              <div className="font-semibold text-slate-900 dark:text-white">
                Pending Offline Outbox Items: {pendingSyncCount < 0 ? 'Status unavailable' : pendingSyncCount}
              </div>
              <p className="text-slate-500 mt-0.5">
                Invoices created while offline are stored safely in IndexedDB with unique idempotency keys to prevent duplicates.
              </p>
            </div>
            <button
              type="button"
              disabled={syncing}
              onClick={async () => {
                setSyncing(true);
                try {
                  const res = await syncOfflineOutbox(tenant.id);
                  onSyncComplete();
                  showSaved(`Sync complete: ${res.synced} uploaded, ${res.failed} remaining.`);
                } finally {
                  setSyncing(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              Sync Now
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() =>
                triggerJsonDownload(`bizbill_backup_${tenant.businessName.replace(/\s+/g, '_')}_${getTodayIST()}.json`, {
                  version: '1.0',
                  exportedAt: new Date().toISOString(),
                  tenantId: tenant.id,
                  businessName: tenant.businessName,
                  products,
                  invoices,
                  customers,
                })
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-medium"
            >
              <Download className="w-3.5 h-3.5" /> Download Full JSON Backup
            </button>
            <PWAInstallButton />
          </div>
        </div>
      )}

      {/* TAB 5: REGIONAL, LANGUAGE & THEME */}
      {subTab === 'regional' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">Language, Date Format & Theme</h4>
            <label className="flex flex-col gap-1 font-medium">
              Interface Language
              <select
                value={regionalCfg.language}
                onChange={(e) => setRegionalCfg({ ...regionalCfg, language: e.target.value as 'en' | 'kn' })}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                <option value="en">English (India)</option>
                <option value="kn">ಕನ್ನಡ (Kannada)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Date Display Format
              <select
                value={regionalCfg.dateFormat}
                onChange={(e) =>
                  setRegionalCfg({ ...regionalCfg, dateFormat: e.target.value as RegionalConfig['dateFormat'] })
                }
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                <option value="DD/MM/YYYY">DD/MM/YYYY (Indian Standard)</option>
                <option value="DD-MMM-YYYY">DD-MMM-YYYY (e.g., 23-Nov-2026)</option>
                <option value="YYYY-MM-DD">YYYY-MM-DD (ISO)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 font-medium">
              Color Mode
              <select
                value={regionalCfg.theme}
                onChange={(e) => setRegionalCfg({ ...regionalCfg, theme: e.target.value as 'light' | 'dark' })}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                <option value="light">Light Mode</option>
                <option value="dark">Dark Mode</option>
              </select>
            </label>
            <div className="text-slate-500">Currency: Indian Rupee (₹) · Timezone: Asia/Kolkata (IST)</div>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void persistPatch(
                  { regionalConfig: regionalCfg },
                  'REGIONAL_SETTINGS_UPDATED',
                  `Language: ${regionalCfg.language}, Theme: ${regionalCfg.theme}`
                )
              }
              className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold"
            >
              Save Regional Preferences
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-white">Change Your Login Password</h4>
              <p className="mt-1 text-xs text-slate-500">Update the password for your own shop-owner or staff login. This does not change other users' passwords.</p>
            </div>
            {auth.currentUser?.providerData.some((provider) => provider.providerId === 'password') ? (
              <form onSubmit={handleChangeOwnPassword} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Current password
                  <input type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
                </label>
                <span />
                <label className="flex flex-col gap-1 text-xs font-medium">
                  New password
                  <input type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Confirm new password
                  <input type="password" autoComplete="new-password" minLength={8} required value={confirmNewPassword} onChange={(e) => setConfirmNewPassword(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
                </label>
                <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
                  <button type="submit" disabled={passwordSaving} className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50">
                    {passwordSaving ? 'Updating...' : 'Update My Password'}
                  </button>
                  {passwordMessage && <span className="text-xs text-emerald-600">{passwordMessage}</span>}
                  {passwordError && <span className="text-xs text-rose-600">{passwordError}</span>}
                </div>
              </form>
            ) : (
              <p className="text-xs text-slate-500">This account uses a linked sign-in provider. Change its password with that provider.</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2.5">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">Account Support</h4>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              Subscription plans, fees, expiry dates and renewals are managed only by the BizBill Pro administrator.
              Shop owners and staff cannot view or change subscription records inside this workspace. Contact your administrator for renewal or account assistance.
            </p>
            <div className="flex justify-between pt-1.5 border-t border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">Workspace ID</span>
              <span className="font-mono text-[11px]">{tenant.id}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
