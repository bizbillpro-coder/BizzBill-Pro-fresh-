export type UnitType = 'kg' | 'g' | 'l' | 'ml' | 'pcs' | 'dozen' | 'box' | 'pack';

export type WeightMeasurementMethod =
  | 'standard'
  | 'manual_weight'
  | 'direct_scale'
  | 'barcode_weight_label'
  | 'barcode_price_label';

export type PlanType = 'trial' | 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
export type PlanStatus = 'active' | 'trial' | 'inactive' | 'suspended' | 'expired';

export interface RolePermissions {
  billing: boolean;
  applyDiscounts: boolean;
  modifyPrices: boolean;
  cancelBills: boolean;
  inventory: boolean;
  deleteProducts: boolean;
  adjustStock: boolean;
  purchases: boolean;
  customers: boolean;
  suppliers: boolean;
  expenses: boolean;
  reports: boolean;
  exportReports: boolean;
  settings: boolean;
  scaleConfig: boolean;
  staffManagement: boolean;
  auditCenter: boolean;
}

export interface RoleDefinition {
  id: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: RolePermissions;
}

export type ReceiptFontFamily =
  | 'JetBrains Mono'
  | 'IBM Plex Mono'
  | 'Plus Jakarta Sans'
  | 'DM Sans'
  | 'Manrope'
  | 'Playfair Display'
  | 'Noto Sans Kannada';

export type LogoPlacement =
  | 'top-center'
  | 'top-left'
  | 'top-right'
  | 'header-split'
  | 'watermark-center';

export type ReceiptPaperSize = '58mm' | '80mm' | 'A4' | 'A5' | 'custom';

export type BorderArtworkStyle =
  | 'none'
  | 'dashed'
  | 'double-line'
  | 'geometric'
  | 'classic-frame'
  | 'scalloped';

export type StampPreset =
  | 'none'
  | 'PAID'
  | 'ORIGINAL FOR RECIPIENT'
  | '100% FRESH & PURE'
  | 'GST COMPLIANT'
  | 'CUSTOM';

export interface ReceiptConfig {
  designPreset: 'premium_custom' | 'classic_thermal' | 'modern_gst';
  defaultPaperSize: ReceiptPaperSize;
  customWidthMm: number;
  // Logo controls
  showLogo: boolean;
  logoMode: 'uploaded_png' | 'sample_emblem' | 'text_monogram';
  logoDataUrl: string;
  logoMonogramText: string;
  logoWidthPx: number;
  logoHeightPx: number;
  logoBorderRadiusPx: number;
  logoPlacement: LogoPlacement;
  // Typography & Fonts
  fontFamily: ReceiptFontFamily;
  fontSizeScale: 'compact' | 'standard' | 'large';
  lineHeight: number;
  headerBold: boolean;
  headerUppercase: boolean;
  // Color & Thermal mode
  accentColor: string;
  monochromeThermal: boolean;
  // Custom texts
  invoiceTitle: string;
  businessTagline: string;
  promoBannerText: string;
  termsText: string;
  thankYouMessage: string;
  footerNote: string;
  // Artwork & Extraordinary Elements
  borderArtwork: BorderArtworkStyle;
  stampPreset: StampPreset;
  customStampText: string;
  extraArtworkDataUrl: string;
  extraArtworkPlacement: 'none' | 'header-right' | 'beside-total' | 'footer';
  extraArtworkWidthPx: number;
  showSignatureBox: boolean;
  signatureLabel: string;
  // Content visibility toggles
  showShopName: boolean;
  showGstin: boolean;
  showHsn: boolean;
  showGstBreakup: boolean;
  showCashierName: boolean;
  showCustomerDetails: boolean;
  showWeightMethodTag: boolean;
  showUpiQr: boolean;
  showSavingsSummary: boolean;
  /** Draw horizontal rules between item rows in the thermal item table. */
  showItemHorizontalLines: boolean;
  /** Draw vertical column rules in the thermal item table. */
  showItemVerticalLines: boolean;
}

export type ScaleConnectionType =
  | 'serial_usb'
  | 'bluetooth'
  | 'network'
  | 'android_native'
  | 'simulator';
export type ScaleProtocol = 'generic_ascii' | 'essae' | 'cas' | 'mettler_toledo' | 'and_gf';

export interface ScaleConfig {
  enabled: boolean;
  connectionType: ScaleConnectionType;
  protocol: ScaleProtocol;
  baudRate: number;
  dataBits: 7 | 8;
  stopBits: 1 | 2;
  parity: 'none' | 'even' | 'odd';
  networkEndpoint: string;
  autoCaptureStable: boolean;
  defaultUnit: 'kg' | 'g';
}

export type ThermalConnectionType =
  | 'web_bluetooth'
  | 'web_usb'
  | 'web_serial'
  | 'wifi_lan'
  | 'android_bridge';

export type ThermalPaperWidth = '58mm' | '80mm';
export type ThermalPrintDensity = 'light' | 'normal' | 'dark' | 'extra_dark';
export type ThermalCharSize = 'compact' | 'normal' | 'large';
export type ThermalQrMode = 'native_escpos' | 'raster_bitmap';
export type ThermalFontMode = 'native_escpos' | 'raster_font' | 'raster_monospace';
export type ThermalRasterFontFamily =
  | 'DejaVu Sans Mono'
  | 'Liberation Mono'
  | 'Courier New'
  | 'Arial';

export interface ThermalPrinterConfig {
  connectionType: ThermalConnectionType;
  paperWidth: ThermalPaperWidth;
  printDensity: ThermalPrintDensity;
  characterSize: ThermalCharSize;
  autoCut: boolean;
  /** ESC/POS cut command: full, partial, or disabled. */
  cutMode: 'full' | 'partial' | 'none';
  feedLinesAfter: number;
  lineSpacingDots: number;
  /** Vertical height multiplier for rasterized text lines; ignored by native ESC/POS text. */
  rasterLineHeight?: number;
  printLogoRaster: boolean;
  /** Bold weight for item names, quantity, MRP, rate, amount and item metadata. Serial numbers stay bold. */
  boldItemDetails: boolean;
  /** Native printer font, selected raster font, or fully monospace raster output. */
  printFontMode: ThermalFontMode;
  /** Used only when printFontMode is raster_font. */
  rasterFontFamily: ThermalRasterFontFamily;
  qrMode: ThermalQrMode;
  baudRate: number;
  bleChunkSize: number;
  bleChunkDelayMs: number;
  printerIp: string;
  printerPort: number;
  lastPrinterName: string;
  lastPrinterAddress: string;
}

export interface BarcodeScaleRule {
  id: string;
  name: string;
  enabled: boolean;
  prefix: string;
  totalLength: number;
  encodeMode: 'weight' | 'price';
  productCodeStart: number;
  productCodeLength: number;
  valueStart: number;
  valueLength: number;
  decimalPlaces: number;
  weightUnit: 'kg' | 'g' | 'l' | 'ml';
  validateCheckDigit: boolean;
}

export interface RegionalConfig {
  language: 'en' | 'kn';
  dateFormat: 'DD/MM/YYYY' | 'DD-MMM-YYYY' | 'YYYY-MM-DD';
  timezone: 'Asia/Kolkata';
  currency: 'INR';
  defaultGstInclusive: boolean;
  theme: 'light' | 'dark';
}

export interface TenantFeatures {
  directScale: boolean;
  barcodeWeightLabels: boolean;
  gstReports: boolean;
  multiStaff: boolean;
  customReceiptDesigner: boolean;
  offlineSync: boolean;
}

export interface Tenant {
  id: string;
  ownerId: string;
  ownerEmail: string;
  clientUserId?: string;
  businessName: string;
  businessType: string;
  gstin: string;
  phone: string;
  email: string;
  address: string;
  state: string;
  upiId: string;
  upiMerchantName: string;
  planType: PlanType;
  planStatus: PlanStatus;
  monthlyFee: number;
  subscriptionEndsAt: string;
  subscriptionEndsAtTimestamp?: unknown;
  invoicePrefix: string;
  invoiceCounter: number;
  features: TenantFeatures;
  receiptConfig: ReceiptConfig;
  printerConfig?: ThermalPrinterConfig;
  scaleConfig: ScaleConfig;
  barcodeScaleRules: BarcodeScaleRule[];
  regionalConfig: RegionalConfig;
  customRoles: RoleDefinition[];
  createdAt: string;
  updatedAt: string;
}

export interface StaffMember {
  id: string;
  tenantId: string;
  uid?: string;
  loginUserId?: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  active: boolean;
  permissions: RolePermissions;
  createdAt: string;
}

export interface Product {
  id: string;
  tenantId: string;
  name: string;
  sku: string;
  barcode: string;
  category: string;
  brand: string;
  hsn: string;
  gstRate: number;
  gstInclusive: boolean;
  purchasePrice: number;
  sellingPrice: number;
  mrp: number;
  unit: UnitType;
  isWeightBased: boolean;
  defaultWeightMethod: 'manual' | 'direct_scale' | 'barcode_label';
  openingStock: number;
  currentStock: number;
  minStock: number;
  expiryDate: string;
  description: string;
  imageUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceLineItem {
  id: string;
  productId: string;
  productName: string;
  category: string;
  sku: string;
  hsn: string;
  baseUnit: UnitType;
  enteredQty: number;
  enteredUnit: UnitType;
  baseQty: number; // Quantity normalized in product's base selling unit (for stock deduction)
  unitPrice: number; // Price per baseUnit
  mrp: number;
  purchasePrice: number;
  discountPercent: number;
  discountAmount: number;
  gstRate: number;
  gstInclusive: boolean;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  lineTotal: number;
  measurementMethod: WeightMeasurementMethod;
  rawBarcode?: string;
  priceOverridden?: boolean;
}

export type PaymentMethodType = 'cash' | 'upi' | 'debit_card' | 'credit_card' | 'bank_transfer' | 'credit' | 'split';

export interface PaymentSplit {
  method: Exclude<PaymentMethodType, 'split'>;
  amount: number;
  reference?: string;
}

export interface Invoice {
  id: string;
  tenantId: string;
  invoiceNumber: string;
  idempotencyKey: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerGstin: string;
  cashierName: string;
  isInterState: boolean;
  items: InvoiceLineItem[];
  subtotal: number;
  itemDiscountTotal: number;
  billDiscount: number;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  taxTotal: number;
  grandTotal: number;
  estimatedCost: number;
  estimatedProfit: number;
  paymentMethod: PaymentMethodType;
  paymentSplits: PaymentSplit[];
  amountPaid: number;
  balanceDue: number;
  status: 'paid' | 'partial' | 'credit' | 'held' | 'cancelled';
  notes: string;
  cancelReason?: string;
  refundAmount?: number;
  refundMethod?: string;
  offlineCreated: boolean;
  offlineSynced?: boolean;
  date: string; // YYYY-MM-DD in Asia/Kolkata
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseItem {
  productId: string;
  productName: string;
  unit: UnitType;
  quantity: number;
  purchasePrice: number;
  gstRate: number;
  discount: number;
  taxAmount: number;
  total: number;
}

export interface Purchase {
  id: string;
  tenantId: string;
  purchaseNumber: string;
  supplierId: string;
  supplierName: string;
  date: string;
  type: 'purchase' | 'return';
  items: PurchaseItem[];
  subtotal: number;
  discount: number;
  taxTotal: number;
  grandTotal: number;
  amountPaid: number;
  balanceDue: number;
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  notes: string;
  createdAt: string;
}

export interface LedgerEntry {
  id: string;
  date: string;
  type: 'invoice' | 'payment' | 'refund' | 'purchase' | 'return' | 'opening' | 'credit_note';
  reference: string;
  debit: number;
  credit: number;
  balanceAfter: number;
  method?: string;
  note?: string;
}

export interface Customer {
  id: string;
  tenantId: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  gstin: string;
  outstandingBalance: number;
  creditLimit: number;
  totalPurchases: number;
  ledger: LedgerEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface Supplier {
  id: string;
  tenantId: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  gstin: string;
  outstandingBalance: number;
  totalSupplied: number;
  ledger: LedgerEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface Expense {
  id: string;
  tenantId: string;
  category: string;
  amount: number;
  date: string;
  paymentMethod: string;
  description: string;
  receiptRef: string;
  createdAt: string;
}

export interface StockMovement {
  id: string;
  tenantId: string;
  invoiceId?: string;
  productId: string;
  productName: string;
  type: 'sale' | 'purchase' | 'purchase_return' | 'adjustment' | 'sale_cancel';
  quantityDelta: number;
  unit: UnitType;
  previousStock: number;
  newStock: number;
  reference: string;
  note: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  tenantId: string;
  actorUid: string;
  actorName: string;
  action: string;
  target: string;
  details: string;
  createdAt: string;
}

export interface SubscriptionPayment {
  id: string;
  tenantId: string;
  businessName: string;
  planType: PlanType;
  amount: number;
  paymentMethod: string;
  reference: string;
  date: string;
  createdAt: string;
}

export const SYSTEM_DEFAULT_ROLES: RoleDefinition[] = [
  {
    id: 'owner',
    name: 'Owner',
    description: 'Full unrestricted access across billing, inventory, staff, roles, reports, and settings.',
    isSystem: true,
    permissions: {
      billing: true,
      applyDiscounts: true,
      modifyPrices: true,
      cancelBills: true,
      inventory: true,
      deleteProducts: true,
      adjustStock: true,
      purchases: true,
      customers: true,
      suppliers: true,
      expenses: true,
      reports: true,
      exportReports: true,
      settings: true,
      scaleConfig: true,
      staffManagement: true,
      auditCenter: true,
    },
  },
  {
    id: 'manager',
    name: 'Manager',
    description: 'Store operations manager with billing overrides, inventory, purchases, expenses, and reports.',
    isSystem: true,
    permissions: {
      billing: true,
      applyDiscounts: true,
      modifyPrices: true,
      cancelBills: true,
      inventory: true,
      deleteProducts: false,
      adjustStock: true,
      purchases: true,
      customers: true,
      suppliers: true,
      expenses: true,
      reports: true,
      exportReports: true,
      settings: false,
      scaleConfig: true,
      staffManagement: false,
      auditCenter: true,
    },
  },
  {
    id: 'supervisor',
    name: 'Supervisor',
    description: 'Limited floor-supervision access for POS, customer lookup, and reports without price overrides, cancellations, inventory changes, or staff administration.',
    isSystem: true,
    permissions: {
      billing: true,
      applyDiscounts: true,
      modifyPrices: false,
      cancelBills: false,
      inventory: false,
      deleteProducts: false,
      adjustStock: false,
      purchases: false,
      customers: true,
      suppliers: false,
      expenses: false,
      reports: true,
      exportReports: false,
      settings: false,
      scaleConfig: false,
      staffManagement: false,
      auditCenter: false,
    },
  },
  {
    id: 'cashier',
    name: 'Cashier',
    description: 'Fast POS billing counter access with customer lookup; restricted from price overrides and cancellations.',
    isSystem: true,
    permissions: {
      billing: true,
      applyDiscounts: true,
      modifyPrices: false,
      cancelBills: false,
      inventory: false,
      deleteProducts: false,
      adjustStock: false,
      purchases: false,
      customers: true,
      suppliers: false,
      expenses: false,
      reports: false,
      exportReports: false,
      settings: false,
      scaleConfig: false,
      staffManagement: false,
      auditCenter: false,
    },
  },
  {
    id: 'inventory_manager',
    name: 'Inventory Manager',
    description: 'Manages products, decimal stock adjustments, supplier purchases, and inventory reports.',
    isSystem: true,
    permissions: {
      billing: false,
      applyDiscounts: false,
      modifyPrices: false,
      cancelBills: false,
      inventory: true,
      deleteProducts: true,
      adjustStock: true,
      purchases: true,
      customers: false,
      suppliers: true,
      expenses: false,
      reports: true,
      exportReports: true,
      settings: false,
      scaleConfig: true,
      staffManagement: false,
      auditCenter: false,
    },
  },
];

export const DEFAULT_RECEIPT_CONFIG: ReceiptConfig = {
  designPreset: 'premium_custom',
  defaultPaperSize: '80mm',
  customWidthMm: 80,
  showLogo: true,
  logoMode: 'sample_emblem',
  logoDataUrl: '',
  logoMonogramText: 'BP',
  logoWidthPx: 64,
  logoHeightPx: 64,
  logoBorderRadiusPx: 8,
  logoPlacement: 'top-center',
  fontFamily: 'JetBrains Mono',
  fontSizeScale: 'standard',
  lineHeight: 1.4,
  headerBold: true,
  headerUppercase: true,
  accentColor: '#059669',
  monochromeThermal: false,
  invoiceTitle: 'TAX INVOICE',
  businessTagline: 'Fresh Quality · Honest Weights · Fair Prices',
  promoBannerText: '',
  termsText: 'Goods once sold can be exchanged within 48 hrs with original bill.',
  thankYouMessage: 'Thank you for shopping with us! Visit again.',
  footerNote: 'Powered by BizBill Pro',
  borderArtwork: 'dashed',
  stampPreset: 'PAID',
  customStampText: 'VERIFIED & PACKED',
  extraArtworkDataUrl: '',
  extraArtworkPlacement: 'none',
  extraArtworkWidthPx: 56,
  showSignatureBox: false,
  signatureLabel: 'Authorized Signatory',
  showShopName: true,
  showGstin: true,
  showHsn: true,
  showGstBreakup: true,
  showCashierName: true,
  showCustomerDetails: true,
  showWeightMethodTag: true,
  showUpiQr: true,
  showSavingsSummary: true,
  showItemHorizontalLines: true,
  showItemVerticalLines: true,
};

export const DEFAULT_SCALE_CONFIG: ScaleConfig = {
  enabled: true,
  connectionType: 'simulator',
  protocol: 'generic_ascii',
  baudRate: 9600,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  networkEndpoint: 'ws://127.0.0.1:8765/scale',
  autoCaptureStable: false,
  defaultUnit: 'kg',
};

export const DEFAULT_THERMAL_PRINTER_CONFIG: ThermalPrinterConfig = {
  connectionType: 'web_bluetooth',
  paperWidth: '80mm',
  printDensity: 'normal',
  characterSize: 'normal',
  autoCut: true,
  cutMode: 'partial',
  feedLinesAfter: 4,
  lineSpacingDots: 26,
  rasterLineHeight: 1.15,
  printLogoRaster: true,
  boldItemDetails: true,
  printFontMode: 'raster_monospace',
  rasterFontFamily: 'DejaVu Sans Mono',
  qrMode: 'native_escpos',
  baudRate: 9600,
  bleChunkSize: 100,
  bleChunkDelayMs: 25,
  printerIp: '192.168.1.100',
  printerPort: 9100,
  lastPrinterName: '',
  lastPrinterAddress: '',
};

export const DEFAULT_BARCODE_SCALE_RULES: BarcodeScaleRule[] = [
  {
    id: 'rule_ean13_weight_20',
    name: 'Supermarket Weight Label (Prefix 20 · KG)',
    enabled: true,
    prefix: '20',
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
  {
    id: 'rule_ean13_price_22',
    name: 'Supermarket Total Price Label (Prefix 22 · INR)',
    enabled: true,
    prefix: '22',
    totalLength: 13,
    encodeMode: 'price',
    productCodeStart: 2,
    productCodeLength: 5,
    valueStart: 7,
    valueLength: 5,
    decimalPlaces: 2,
    weightUnit: 'kg',
    validateCheckDigit: true,
  },
  {
    id: 'rule_ean13_grams_21',
    name: 'Deli / Produce Weight Label (Prefix 21 · Grams)',
    enabled: true,
    prefix: '21',
    totalLength: 13,
    encodeMode: 'weight',
    productCodeStart: 2,
    productCodeLength: 5,
    valueStart: 7,
    valueLength: 5,
    decimalPlaces: 0,
    weightUnit: 'g',
    validateCheckDigit: true,
  },
];

export const DEFAULT_REGIONAL_CONFIG: RegionalConfig = {
  language: 'en',
  dateFormat: 'DD/MM/YYYY',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  defaultGstInclusive: true,
  theme: 'light',
};

export const DEFAULT_TENANT_FEATURES: TenantFeatures = {
  directScale: true,
  barcodeWeightLabels: true,
  gstReports: true,
  multiStaff: true,
  customReceiptDesigner: true,
  offlineSync: true,
};

export const SAMPLE_SHOP_LOGO_URL = '/src/assets/images/sample_shop_logo_1795491683730.jpg';
export const BIZBILL_APP_ICON_URL = '/src/assets/images/bizbill_app_icon_1795491673368.jpg';
