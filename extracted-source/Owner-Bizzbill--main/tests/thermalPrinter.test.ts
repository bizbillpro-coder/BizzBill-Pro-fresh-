import { describe, expect, it } from 'vitest';
import {
  buildEscPosLayoutPreviewText,
  buildInvoiceEscPosBytes,
  buildTestReceiptEscPosBytes,
  formatLeftRight,
  getPaperColumnWidth,
  wrapText,
} from '../src/engines/escposBuilder';
import {
  classifyHardwareError,
  probeBrowserHardwareFeature,
} from '../src/engines/hardwarePermissions';
import { createReceiptLayoutModel } from '../src/engines/receiptLayout';
import {
  DEFAULT_BARCODE_SCALE_RULES,
  DEFAULT_RECEIPT_CONFIG,
  DEFAULT_REGIONAL_CONFIG,
  DEFAULT_SCALE_CONFIG,
  DEFAULT_TENANT_FEATURES,
  DEFAULT_THERMAL_PRINTER_CONFIG,
  SYSTEM_DEFAULT_ROLES,
  type Invoice,
  type Tenant,
  type ThermalPrinterConfig,
} from '../src/types';

const sampleTenant: Tenant = {
  id: 't1',
  ownerId: 'u1',
  ownerEmail: 'owner@test.com',
  businessName: 'Kaveri Fresh Supermarket',
  businessType: 'Supermarket',
  gstin: '29AABCK1234F1Z5',
  phone: '+91 98450 11223',
  email: 'store@kaveri.in',
  address: '42 MG Road, Indiranagar, Bengaluru 560038',
  state: 'Karnataka',
  upiId: 'kaverimart@okicici',
  upiMerchantName: 'Kaveri Fresh',
  planType: 'yearly',
  planStatus: 'active',
  monthlyFee: 999,
  subscriptionEndsAt: '2027-01-01',
  invoicePrefix: 'KFS',
  invoiceCounter: 1042,
  features: DEFAULT_TENANT_FEATURES,
  receiptConfig: DEFAULT_RECEIPT_CONFIG,
  printerConfig: DEFAULT_THERMAL_PRINTER_CONFIG,
  scaleConfig: DEFAULT_SCALE_CONFIG,
  barcodeScaleRules: DEFAULT_BARCODE_SCALE_RULES,
  regionalConfig: DEFAULT_REGIONAL_CONFIG,
  customRoles: SYSTEM_DEFAULT_ROLES,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const sampleInvoice: Invoice = {
  id: 'inv_test_1',
  tenantId: 't1',
  invoiceNumber: 'KFS-1042',
  idempotencyKey: 'idem_1',
  customerId: 'c1',
  customerName: 'Ramesh Kumar Sharma',
  customerPhone: '+91 99001 44556',
  customerGstin: '',
  cashierName: 'Priya',
  isInterState: false,
  items: [
    {
      id: 'l1',
      productId: 'p1',
      productName: 'Premium Aged Sona Masoori Steam Rice Extra Long Grain 5kg Pack',
      category: 'Staples',
      sku: '00101',
      hsn: '1006',
      baseUnit: 'kg',
      enteredQty: 1.25,
      enteredUnit: 'kg',
      baseQty: 1.25,
      unitPrice: 64,
      mrp: 72,
      purchasePrice: 52,
      discountPercent: 0,
      discountAmount: 0,
      gstRate: 5,
      gstInclusive: true,
      taxableValue: 76.19,
      cgstAmount: 1.91,
      sgstAmount: 1.9,
      igstAmount: 0,
      taxAmount: 3.81,
      lineTotal: 80,
      measurementMethod: 'direct_scale',
    },
  ],
  subtotal: 80,
  itemDiscountTotal: 0,
  billDiscount: 0,
  taxableTotal: 76.19,
  cgstTotal: 1.91,
  sgstTotal: 1.9,
  igstTotal: 0,
  taxTotal: 3.81,
  grandTotal: 80,
  estimatedCost: 65,
  estimatedProfit: 11.19,
  paymentMethod: 'upi',
  paymentSplits: [{ method: 'upi', amount: 80 }],
  amountPaid: 80,
  balanceDue: 0,
  status: 'paid',
  notes: '',
  offlineCreated: false,
  date: '2026-05-10',
  createdAt: '2026-05-10T10:00:00Z',
  updatedAt: '2026-05-10T10:00:00Z',
};

describe('Shared receipt content model parity', () => {
  it('adds the PAID stamp only to fully settled invoices by default', () => {
    const paid = createReceiptLayoutModel(sampleInvoice, sampleTenant, DEFAULT_RECEIPT_CONFIG, '80mm');
    expect(paid.stampLabel).toBe('PAID');

    const partialInvoice: Invoice = {
      ...sampleInvoice,
      status: 'partial',
      paymentMethod: 'cash',
      paymentSplits: [{ method: 'cash', amount: 50 }],
      amountPaid: 50,
      balanceDue: 30,
    };
    const partial = createReceiptLayoutModel(partialInvoice, sampleTenant, DEFAULT_RECEIPT_CONFIG, '80mm');
    expect(partial.stampLabel).toBe('');
  });

  it('keeps configured custom stamps and respects an explicit no-stamp setting', () => {
    const custom = createReceiptLayoutModel(
      sampleInvoice,
      sampleTenant,
      { ...DEFAULT_RECEIPT_CONFIG, stampPreset: 'CUSTOM', customStampText: 'VERIFIED' },
      '80mm'
    );
    expect(custom.stampLabel).toBe('VERIFIED');

    const none = createReceiptLayoutModel(
      sampleInvoice,
      sampleTenant,
      { ...DEFAULT_RECEIPT_CONFIG, stampPreset: 'none' },
      '80mm'
    );
    expect(none.stampLabel).toBe('');
  });

  it('shows UPI QR only for UPI payments or invoices with a remaining balance', () => {
    const cashPaid: Invoice = {
      ...sampleInvoice,
      paymentMethod: 'cash',
      paymentSplits: [{ method: 'cash', amount: 80 }],
    };
    expect(createReceiptLayoutModel(cashPaid, sampleTenant, DEFAULT_RECEIPT_CONFIG, '80mm').upi.visible).toBe(false);

    const cashCredit: Invoice = {
      ...cashPaid,
      status: 'partial',
      amountPaid: 50,
      balanceDue: 30,
    };
    expect(createReceiptLayoutModel(cashCredit, sampleTenant, DEFAULT_RECEIPT_CONFIG, '80mm').upi.visible).toBe(true);
  });

  it('uses the shared payment breakdown and honours hidden shop name settings', () => {
    const splitInvoice: Invoice = {
      ...sampleInvoice,
      paymentMethod: 'split',
      paymentSplits: [
        { method: 'cash', amount: 30 },
        { method: 'upi', amount: 50 },
      ],
    };
    const layout = createReceiptLayoutModel(
      splitInvoice,
      sampleTenant,
      { ...DEFAULT_RECEIPT_CONFIG, showShopName: false },
      '80mm'
    );
    expect(layout.header.businessName).toBe('');
    expect(layout.payments.map((payment) => payment.label)).toEqual([
      'Paid (SPLIT)',
      '  - CASH',
      '  - UPI',
    ]);
    expect(layout.upi.visible).toBe(true);
  });
});

describe('ESC/POS Thermal Receipt Formatting (58mm & 80mm)', () => {
  it('wraps long product names cleanly within 58mm (32 cols) and 80mm (48 cols) without exceeding line width', () => {
    const lines58 = wrapText(sampleInvoice.items[0].productName, getPaperColumnWidth('58mm', 'normal'));
    expect(lines58.length).toBeGreaterThan(1);
    for (const line of lines58) {
      expect(line.length).toBeLessThanOrEqual(32);
    }

    const lines80 = wrapText(sampleInvoice.items[0].productName, getPaperColumnWidth('80mm', 'normal'));
    for (const line of lines80) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
  });

  it('aligns left/right columns strictly within exact paper width', () => {
    const line58 = formatLeftRight('GRAND TOTAL', 'Rs.12,450.00', 32);
    expect(line58.length).toBe(32);
    expect(line58.startsWith('GRAND TOTAL')).toBe(true);
    expect(line58.endsWith('Rs.12,450.00')).toBe(true);

    const line80 = formatLeftRight('GRAND TOTAL', 'Rs.12,450.00', 48);
    expect(line80.length).toBe(48);
  });

  it('produces valid binary ESC/POS buffer with ESC @ init, GST totals, UPI QR (GS ( k), and auto-cut (GS V)', async () => {
    const cfg58: ThermalPrinterConfig = {
      ...DEFAULT_THERMAL_PRINTER_CONFIG,
      paperWidth: '58mm',
      autoCut: true,
      printLogoRaster: false,
      qrMode: 'native_escpos',
    };

    const bytes = await buildInvoiceEscPosBytes(sampleInvoice, sampleTenant, cfg58);
    expect(bytes.length).toBeGreaterThan(100);

    // Starts with ESC @ (0x1B 0x40)
    expect(bytes[0]).toBe(0x1b);
    expect(bytes[1]).toBe(0x40);

    // Ends with GS V 66 0 (0x1D 0x56 0x42 0x00) when autoCut is enabled
    expect(bytes[bytes.length - 4]).toBe(0x1d);
    expect(bytes[bytes.length - 3]).toBe(0x56);
    expect(bytes[bytes.length - 2]).toBe(66);
    expect(bytes[bytes.length - 1]).toBe(0x00);

    // Decoded ASCII payload includes key invoice fields & UPI URI
    const ascii = new TextDecoder('ascii').decode(bytes);
    expect(ascii).toContain('KAVERI FRESH SUPERMARKET');
    expect(ascii).toContain('GSTIN: 29AABCK1234F1Z5');
    expect(ascii).toContain('KFS-1042');
    expect(ascii).toContain('Ramesh Kumar Sharma');
    expect(ascii).toContain('CGST');
    expect(ascii).toContain('SGST');
    expect(ascii).toContain('GRAND TOTAL');
    expect(ascii).toContain('upi://pay?pa=kaverimart%40okicici');
    expect(ascii).toContain('Goods once sold can be exchanged');
  });

  it('builds 58mm and 80mm layout text previews with zero line overflows', () => {
    const cfg58: ThermalPrinterConfig = {
      ...DEFAULT_THERMAL_PRINTER_CONFIG,
      paperWidth: '58mm',
      characterSize: 'normal',
    };
    const preview58 = buildEscPosLayoutPreviewText(sampleInvoice, sampleTenant, cfg58);
    for (const line of preview58.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(32);
    }

    const cfg80: ThermalPrinterConfig = {
      ...DEFAULT_THERMAL_PRINTER_CONFIG,
      paperWidth: '80mm',
      characterSize: 'normal',
    };
    const preview80 = buildEscPosLayoutPreviewText(sampleInvoice, sampleTenant, cfg80);
    for (const line of preview80.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
  });

  it('emits a full-cut command when Full Cut is selected', async () => {
    const cfg: ThermalPrinterConfig = {
      ...DEFAULT_THERMAL_PRINTER_CONFIG,
      autoCut: true,
      cutMode: 'full',
      printLogoRaster: false,
    };
    const bytes = await buildTestReceiptEscPosBytes(sampleTenant, cfg, 'Test Printer');
    expect(Array.from(bytes.slice(-4))).toEqual([0x1d, 0x56, 65, 0x00]);
  });

  it('preserves Kannada text during thermal wrapping instead of silently deleting it', () => {
    const wrapped = wrapText('ತಾಜಾ ತರಕಾರಿ', 32);
    expect(wrapped.join(' ')).toContain('ತಾಜಾ');
    expect(wrapped.join(' ')).toContain('ತರಕಾರಿ');
  });

  it('builds a physical test receipt buffer with QR and totals', async () => {
    const cfg: ThermalPrinterConfig = {
      ...DEFAULT_THERMAL_PRINTER_CONFIG,
      paperWidth: '80mm',
      autoCut: false,
      qrMode: 'native_escpos',
    };
    const bytes = await buildTestReceiptEscPosBytes(sampleTenant, cfg, 'Epson TM-T82');
    const ascii = new TextDecoder('ascii').decode(bytes);
    expect(ascii).toContain('BIZBILL PRO TEST PRINT');
    expect(ascii).toContain('Epson TM-T82');
    expect(ascii).toContain('TEST TOTAL');
    expect(ascii).toContain('QR Code Hardware Verification');
  });
});

describe('Hardware Permissions-Policy Classification & Guard', () => {
  it('classifies Web Serial Permissions-Policy SecurityError cleanly and NOT as user denial', () => {
    const policyErr = new Error(
      "Failed to execute 'requestPort' on 'Serial': Access to the feature 'serial' is disallowed by permissions policy."
    );
    policyErr.name = 'SecurityError';

    const classified = classifyHardwareError('serial', policyErr);
    expect(classified.kind).toBe('permissions_policy_blocked');
    expect(classified.message.toLowerCase()).toContain('permissions policy');
  });

  it('reports unsupported_browser in non-browser Node test environment without throwing', () => {
    const res = probeBrowserHardwareFeature('serial');
    expect(res.usable).toBe(false);
    expect(res.state).toBe('unsupported_browser');
  });
});
