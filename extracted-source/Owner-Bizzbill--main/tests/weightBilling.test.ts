import { describe, expect, it } from 'vitest';
import {
  decodeScaleBarcode,
  generateSampleScaleBarcode,
  verifyEan13CheckDigit,
} from '../src/engines/barcodeScale';
import {
  calculateInvoiceLineItem,
  calculateInvoiceTotals,
  convertQuantity,
  deductStockDecimal,
  formatINR,
} from '../src/engines/financial';
import {
  parseScaleProtocolFrame,
  SimulatedScaleAdapter,
} from '../src/engines/weighingScale';
import {
  DEFAULT_BARCODE_SCALE_RULES,
  DEFAULT_SCALE_CONFIG,
  type Product,
} from '../src/types';

function makeProduct(overrides: Partial<Product>): Product {
  return {
    id: 'p_test',
    tenantId: 't_test',
    name: 'Test Item',
    sku: '00101',
    barcode: '8901010001011',
    category: 'Groceries',
    brand: 'Test',
    hsn: '1006',
    gstRate: 0,
    gstInclusive: true,
    purchasePrice: 30,
    sellingPrice: 60,
    mrp: 70,
    unit: 'kg',
    isWeightBased: true,
    defaultWeightMethod: 'manual',
    openingStock: 100,
    currentStock: 100,
    minStock: 10,
    expiryDate: '',
    description: '',
    createdAt: '2026-11-23T00:00:00Z',
    updatedAt: '2026-11-23T00:00:00Z',
    ...overrides,
  };
}

describe('BizBill Pro — Mandatory Weight-Based Billing & Financial Test Suite', () => {
  it('Test 1: 500 g × ₹80/kg = ₹40.00 (unit conversion g → kg)', () => {
    const product = makeProduct({ name: 'Sugar', sellingPrice: 80, unit: 'kg', gstRate: 0 });
    const line = calculateInvoiceLineItem({
      id: 'l1',
      product,
      enteredQty: 500,
      enteredUnit: 'g',
      isInterState: false,
      measurementMethod: 'manual_weight',
    });
    expect(line.baseQty).toBe(0.5);
    expect(line.lineTotal).toBe(40);
  });

  it('Test 2: 1.250 kg × ₹60/kg = ₹75.00', () => {
    const product = makeProduct({ name: 'Rice', sellingPrice: 60, unit: 'kg', gstRate: 0 });
    const line = calculateInvoiceLineItem({
      id: 'l2',
      product,
      enteredQty: 1.25,
      enteredUnit: 'kg',
      isInterState: false,
      measurementMethod: 'manual_weight',
    });
    expect(line.baseQty).toBe(1.25);
    expect(line.lineTotal).toBe(75);
  });

  it('Test 3: 250 g × ₹100/kg = ₹25.00', () => {
    const product = makeProduct({ name: 'Almonds', sellingPrice: 100, unit: 'kg', gstRate: 0 });
    const line = calculateInvoiceLineItem({
      id: 'l3',
      product,
      enteredQty: 250,
      enteredUnit: 'g',
      isInterState: false,
      measurementMethod: 'manual_weight',
    });
    expect(line.baseQty).toBe(0.25);
    expect(line.lineTotal).toBe(25);
  });

  it('Test 4: 2.5 litres × ₹40/litre = ₹100.00', () => {
    const product = makeProduct({ name: 'Milk', sellingPrice: 40, unit: 'l', gstRate: 0 });
    const line = calculateInvoiceLineItem({
      id: 'l4',
      product,
      enteredQty: 2.5,
      enteredUnit: 'l',
      isInterState: false,
      measurementMethod: 'manual_weight',
    });
    expect(line.baseQty).toBe(2.5);
    expect(line.lineTotal).toBe(100);
  });

  it('Test 5: 3 pieces × ₹15 = ₹45.00', () => {
    const product = makeProduct({
      name: 'Soap',
      sellingPrice: 15,
      unit: 'pcs',
      isWeightBased: false,
      gstRate: 0,
    });
    const line = calculateInvoiceLineItem({
      id: 'l5',
      product,
      enteredQty: 3,
      enteredUnit: 'pcs',
      isInterState: false,
      measurementMethod: 'standard',
    });
    expect(line.baseQty).toBe(3);
    expect(line.lineTotal).toBe(45);
  });

  it('Test 6: Barcode containing weight (Method C — EAN-13 prefix 20)', () => {
    const weightRule = DEFAULT_BARCODE_SCALE_RULES[0]; // prefix 20, kg, 3 decimals
    const barcode = generateSampleScaleBarcode(weightRule, '00103', 1.75);
    expect(verifyEan13CheckDigit(barcode)).toBe(true);

    const decoded = decodeScaleBarcode(barcode, DEFAULT_BARCODE_SCALE_RULES);
    expect(decoded.valid).toBe(true);
    expect(decoded.encodeMode).toBe('weight');
    expect(decoded.productCode).toBe('00103');
    expect(decoded.decodedValue).toBe(1.75);

    const tomato = makeProduct({ name: 'Tomato', sku: '00103', sellingPrice: 40, unit: 'kg' });
    const line = calculateInvoiceLineItem({
      id: 'l6',
      product: tomato,
      enteredQty: decoded.decodedValue!,
      enteredUnit: decoded.weightUnit!,
      isInterState: false,
      measurementMethod: 'barcode_weight_label',
      rawBarcode: barcode,
    });
    expect(line.lineTotal).toBe(70); // 1.750 × ₹40 = ₹70
  });

  it('Test 7: Barcode containing total price (Method C — does NOT calculate weight twice)', () => {
    const priceRule = DEFAULT_BARCODE_SCALE_RULES[1]; // prefix 22, INR, 2 decimals
    const barcode = generateSampleScaleBarcode(priceRule, '00101', 90);
    const decoded = decodeScaleBarcode(barcode, DEFAULT_BARCODE_SCALE_RULES);
    expect(decoded.valid).toBe(true);
    expect(decoded.encodeMode).toBe('price');
    expect(decoded.decodedValue).toBe(90);

    const rice = makeProduct({ name: 'Rice', sku: '00101', sellingPrice: 60, unit: 'kg' });
    const line = calculateInvoiceLineItem({
      id: 'l7',
      product: rice,
      enteredQty: 1,
      enteredUnit: 'kg',
      isInterState: false,
      measurementMethod: 'barcode_price_label',
      fixedGrossTotal: decoded.decodedValue!,
      rawBarcode: barcode,
    });
    expect(line.lineTotal).toBe(90); // Final price preserved exactly
    expect(line.baseQty).toBe(1.5); // Implied weight derived cleanly for stock deduction
  });

  it('Test 8: Direct electronic scale protocol parsing & simulated adapter reading', async () => {
    const stableFrame = parseScaleProtocolFrame('ST,GS,+001.750kg', 'generic_ascii', 'kg');
    expect(stableFrame).not.toBeNull();
    expect(stableFrame!.weight).toBe(1.75);
    expect(stableFrame!.unit).toBe('kg');
    expect(stableFrame!.stable).toBe(true);

    const unstableFrame = parseScaleProtocolFrame('US,GS,+000.495kg', 'cas', 'kg');
    expect(unstableFrame!.stable).toBe(false);

    const sim = new SimulatedScaleAdapter();
    let captured = 0;
    await sim.connect(DEFAULT_SCALE_CONFIG, {
      onReading: (r) => {
        captured = r.weight;
      },
      onStatusChange: () => {},
    });
    sim.setSimulatedWeightKg(1.25, false);
    expect(captured).toBe(1.25);
    await sim.disconnect();
  });

  it('Test 9: Manual weight correction & decimal inventory stock deduction (750 g deducts 0.750 kg)', () => {
    const remaining = deductStockDecimal(10, 0.75);
    expect(remaining).toBe(9.25);
    expect(() => convertQuantity(500, 'g', 'l')).toThrow(/Incompatible unit conversion/);
  });

  it('Test 10: Decimal precision, rounding & Indian GST (CGST/SGST inclusive vs IGST exclusive)', () => {
    // Classic JS floating point trap: 0.1 + 0.2 = 0.30000000000000004
    const p1 = makeProduct({ sellingPrice: 33.33, gstRate: 18, gstInclusive: false, unit: 'kg' });
    const lineExcl = calculateInvoiceLineItem({
      id: 'l10a',
      product: p1,
      enteredQty: 0.3,
      enteredUnit: 'kg',
      isInterState: true,
      measurementMethod: 'manual_weight',
    });
    expect(lineExcl.taxableValue).toBe(10); // 0.3 * 33.33 = 9.999 -> 10.00
    expect(lineExcl.igstAmount).toBe(1.8);
    expect(lineExcl.lineTotal).toBe(11.8);

    // Inclusive 5% GST split equally into CGST + SGST
    const p2 = makeProduct({ sellingPrice: 105, gstRate: 5, gstInclusive: true, unit: 'kg' });
    const lineIncl = calculateInvoiceLineItem({
      id: 'l10b',
      product: p2,
      enteredQty: 1,
      enteredUnit: 'kg',
      isInterState: false,
      measurementMethod: 'manual_weight',
    });
    expect(lineIncl.taxableValue).toBe(100);
    expect(lineIncl.cgstAmount).toBe(2.5);
    expect(lineIncl.sgstAmount).toBe(2.5);
    expect(lineIncl.lineTotal).toBe(105);

    const totals = calculateInvoiceTotals([lineExcl, lineIncl], 5);
    expect(totals.grandTotal).toBe(111.8);
    expect(formatINR(123456.75)).toContain('1,23,456.75');
  });
});
