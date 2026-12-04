import Decimal from 'decimal.js';
import type { InvoiceLineItem, Product, UnitType, WeightMeasurementMethod } from '../types';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

type UnitFamily = 'weight' | 'volume' | 'count' | 'pack';

const UNIT_FAMILY: Record<UnitType, UnitFamily> = {
  kg: 'weight',
  g: 'weight',
  l: 'volume',
  ml: 'volume',
  pcs: 'count',
  dozen: 'count',
  box: 'pack',
  pack: 'pack',
};

// Conversion factor relative to family's canonical base (kg for weight, l for volume, pcs for count)
const UNIT_TO_CANONICAL: Record<UnitType, string> = {
  kg: '1',
  g: '0.001',
  l: '1',
  ml: '0.001',
  pcs: '1',
  dozen: '12',
  box: '1',
  pack: '1',
};

export function areUnitsCompatible(fromUnit: UnitType, toUnit: UnitType): boolean {
  if (fromUnit === toUnit) return true;
  if (UNIT_FAMILY[fromUnit] === 'pack' || UNIT_FAMILY[toUnit] === 'pack') {
    return fromUnit === toUnit;
  }
  return UNIT_FAMILY[fromUnit] === UNIT_FAMILY[toUnit];
}

export function getCompatibleUnits(baseUnit: UnitType): UnitType[] {
  const family = UNIT_FAMILY[baseUnit];
  if (family === 'weight') return ['kg', 'g'];
  if (family === 'volume') return ['l', 'ml'];
  if (family === 'count') return ['pcs', 'dozen'];
  return [baseUnit];
}

export function convertQuantity(
  quantity: number | string,
  fromUnit: UnitType,
  toUnit: UnitType
): number {
  if (!areUnitsCompatible(fromUnit, toUnit)) {
    throw new Error(`Incompatible unit conversion: cannot convert ${fromUnit} to ${toUnit}`);
  }
  const qty = new Decimal(quantity);
  if (qty.isNaN() || qty.lt(0)) {
    throw new Error('Quantity must be a non-negative number');
  }
  if (fromUnit === toUnit) {
    return Number(qty.toDecimalPlaces(3).toString());
  }
  const canonical = qty.mul(new Decimal(UNIT_TO_CANONICAL[fromUnit]));
  const converted = canonical.div(new Decimal(UNIT_TO_CANONICAL[toUnit]));
  return Number(converted.toDecimalPlaces(4).toString());
}

export function roundMoney(value: number | string | Decimal): number {
  return Number(new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString());
}

export function roundQty(value: number | string | Decimal): number {
  return Number(new Decimal(value).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toString());
}

export interface CalculateLineParams {
  id: string;
  product: Product;
  enteredQty: number;
  enteredUnit: UnitType;
  unitPriceOverride?: number;
  discountPercent?: number;
  isInterState: boolean;
  measurementMethod: WeightMeasurementMethod;
  /**
   * When Method C barcode encodes the FINAL TOTAL PRICE directly,
   * pass fixedGrossTotal so we NEVER calculate weight twice!
   */
  fixedGrossTotal?: number;
  rawBarcode?: string;
}

export function calculateInvoiceLineItem(params: CalculateLineParams): InvoiceLineItem {
  const {
    id,
    product,
    enteredQty,
    enteredUnit,
    unitPriceOverride,
    discountPercent = 0,
    isInterState,
    measurementMethod,
    fixedGrossTotal,
    rawBarcode,
  } = params;

  const effectiveUnitPrice = new Decimal(
    unitPriceOverride !== undefined ? unitPriceOverride : product.sellingPrice
  );

  let baseQtyDec: Decimal;
  let grossAmountDec: Decimal;

  if (fixedGrossTotal !== undefined && measurementMethod === 'barcode_price_label') {
    // Barcode label already carries final price — derive implied weight for inventory deduction
    // WITHOUT recalculating price from weight twice!
    grossAmountDec = new Decimal(fixedGrossTotal);
    if (effectiveUnitPrice.gt(0)) {
      baseQtyDec = grossAmountDec.div(effectiveUnitPrice).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    } else {
      baseQtyDec = new Decimal(1);
    }
  } else {
    const converted = convertQuantity(enteredQty, enteredUnit, product.unit);
    baseQtyDec = new Decimal(converted);
    grossAmountDec = baseQtyDec.mul(effectiveUnitPrice);
  }

  const discPct = new Decimal(Math.max(0, Math.min(100, discountPercent)));
  const discountAmountDec = grossAmountDec.mul(discPct).div(100);
  const netAfterDiscount = grossAmountDec.sub(discountAmountDec);

  const gstRateDec = new Decimal(Math.max(0, product.gstRate || 0));
  let taxableDec: Decimal;
  let taxDec: Decimal;
  let lineTotalDec: Decimal;

  if (product.gstInclusive) {
    // Inclusive GST: lineTotal = netAfterDiscount, taxable = net / (1 + rate/100)
    lineTotalDec = netAfterDiscount;
    if (gstRateDec.gt(0)) {
      taxableDec = netAfterDiscount.div(new Decimal(1).add(gstRateDec.div(100)));
      taxDec = lineTotalDec.sub(taxableDec);
    } else {
      taxableDec = netAfterDiscount;
      taxDec = new Decimal(0);
    }
  } else {
    // Exclusive GST: taxable = netAfterDiscount, tax = taxable * rate / 100
    taxableDec = netAfterDiscount;
    taxDec = taxableDec.mul(gstRateDec).div(100);
    lineTotalDec = taxableDec.add(taxDec);
  }

  const taxRounded = roundMoney(taxDec);
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;

  if (isInterState) {
    igstAmount = taxRounded;
  } else {
    const halfTax = new Decimal(taxRounded).div(2);
    cgstAmount = roundMoney(halfTax);
    sgstAmount = roundMoney(new Decimal(taxRounded).sub(cgstAmount));
  }

  const displayEnteredQty =
    fixedGrossTotal !== undefined && measurementMethod === 'barcode_price_label'
      ? Number(baseQtyDec.toString())
      : roundQty(enteredQty);

  const displayEnteredUnit =
    fixedGrossTotal !== undefined && measurementMethod === 'barcode_price_label'
      ? product.unit
      : enteredUnit;

  return {
    id,
    productId: product.id,
    productName: product.name,
    category: product.category || 'General',
    sku: product.sku || '',
    hsn: product.hsn || '',
    baseUnit: product.unit,
    enteredQty: displayEnteredQty,
    enteredUnit: displayEnteredUnit,
    baseQty: Number(baseQtyDec.toDecimalPlaces(3).toString()),
    unitPrice: roundMoney(effectiveUnitPrice),
    mrp: roundMoney(product.mrp || product.sellingPrice),
    purchasePrice: roundMoney(product.purchasePrice || 0),
    discountPercent: Number(discPct.toString()),
    discountAmount: roundMoney(discountAmountDec),
    gstRate: Number(gstRateDec.toString()),
    gstInclusive: product.gstInclusive,
    taxableValue: roundMoney(taxableDec),
    cgstAmount,
    sgstAmount,
    igstAmount,
    taxAmount: taxRounded,
    lineTotal: roundMoney(lineTotalDec),
    measurementMethod,
    ...(rawBarcode !== undefined ? { rawBarcode } : {}),
    priceOverridden:
      unitPriceOverride !== undefined &&
      roundMoney(unitPriceOverride) !== roundMoney(product.sellingPrice),
  };
}

export interface InvoiceTotalsSummary {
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
  mrpSavings: number;
}

export function calculateInvoiceTotals(
  items: InvoiceLineItem[],
  billDiscountAmount = 0
): InvoiceTotalsSummary {
  let subtotal = new Decimal(0);
  let itemDiscountTotal = new Decimal(0);
  let taxableTotal = new Decimal(0);
  let cgstTotal = new Decimal(0);
  let sgstTotal = new Decimal(0);
  let igstTotal = new Decimal(0);
  let taxTotal = new Decimal(0);
  let linesGrandTotal = new Decimal(0);
  let estimatedCost = new Decimal(0);
  let mrpTotal = new Decimal(0);

  for (const item of items) {
    const gross = new Decimal(item.baseQty).mul(item.unitPrice);
    subtotal = subtotal.add(gross);
    itemDiscountTotal = itemDiscountTotal.add(item.discountAmount);
    taxableTotal = taxableTotal.add(item.taxableValue);
    cgstTotal = cgstTotal.add(item.cgstAmount);
    sgstTotal = sgstTotal.add(item.sgstAmount);
    igstTotal = igstTotal.add(item.igstAmount);
    taxTotal = taxTotal.add(item.taxAmount);
    linesGrandTotal = linesGrandTotal.add(item.lineTotal);
    estimatedCost = estimatedCost.add(new Decimal(item.baseQty).mul(item.purchasePrice || 0));
    mrpTotal = mrpTotal.add(new Decimal(item.baseQty).mul(item.mrp || item.unitPrice));
  }

  const safeBillDiscount = Decimal.max(
    0,
    Decimal.min(new Decimal(billDiscountAmount || 0), linesGrandTotal)
  );
  const grandTotal = linesGrandTotal.sub(safeBillDiscount);
  // Estimated profit based on pre-tax net revenue minus cost of goods sold
  const netRevenueExTax = grandTotal.sub(taxTotal);
  const estimatedProfit = netRevenueExTax.sub(estimatedCost);
  const mrpSavings = Decimal.max(0, mrpTotal.sub(grandTotal));

  return {
    subtotal: roundMoney(subtotal),
    itemDiscountTotal: roundMoney(itemDiscountTotal),
    billDiscount: roundMoney(safeBillDiscount),
    taxableTotal: roundMoney(taxableTotal),
    cgstTotal: roundMoney(cgstTotal),
    sgstTotal: roundMoney(sgstTotal),
    igstTotal: roundMoney(igstTotal),
    taxTotal: roundMoney(taxTotal),
    grandTotal: roundMoney(grandTotal),
    estimatedCost: roundMoney(estimatedCost),
    estimatedProfit: roundMoney(estimatedProfit),
    mrpSavings: roundMoney(mrpSavings),
  };
}

export function deductStockDecimal(currentStock: number, soldBaseQty: number): number {
  const result = new Decimal(currentStock).sub(new Decimal(soldBaseQty));
  return Number(result.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toString());
}

export function addStockDecimal(currentStock: number, addedQty: number): number {
  const result = new Decimal(currentStock).add(new Decimal(addedQty));
  return Number(result.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toString());
}

/**
 * Formats currency using standard Indian Numbering System (lakhs/crores): ₹1,23,456.75
 */
export function formatINR(amount: number, showDecimals = true): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  }).format(safe);
}

export function formatQty(qty: number, unit: UnitType): string {
  const isWeightOrVol = unit === 'kg' || unit === 'l';
  const formatted = isWeightOrVol ? qty.toFixed(3) : Number.isInteger(qty) ? String(qty) : qty.toFixed(2);
  return `${formatted} ${unit.toUpperCase()}`;
}

export function getTodayIST(): string {
  const now = new Date();
  const ist = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return ist; // YYYY-MM-DD
}

/** Adds whole calendar days to a YYYY-MM-DD date without UTC/local-time drift. */
export function addCalendarDays(dateString: string, days: number): string {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(dateString) || !Number.isInteger(days)) {
    throw new Error('A valid date and whole number of days are required.');
  }
  const [year, month, day] = dateString.split('-').map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days));
  return result.toISOString().slice(0, 10);
}

export function formatDateDisplay(
  dateStr: string,
  format: 'DD/MM/YYYY' | 'DD-MMM-YYYY' | 'YYYY-MM-DD' = 'DD/MM/YYYY'
): string {
  if (!dateStr) return '—';
  const parts = dateStr.slice(0, 10).split('-');
  if (parts.length !== 3) return dateStr;
  const [y, m, d] = parts;
  if (format === 'YYYY-MM-DD') return `${y}-${m}-${d}`;
  if (format === 'DD-MMM-YYYY') {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mName = months[Math.max(0, Math.min(11, parseInt(m, 10) - 1))];
    return `${d}-${mName}-${y}`;
  }
  return `${d}/${m}/${y}`;
}
