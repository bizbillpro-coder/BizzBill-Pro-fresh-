import Decimal from 'decimal.js';
import type { BarcodeScaleRule, Product, UnitType } from '../types';

export interface DecodedWeightBarcode {
  matched: boolean;
  valid: boolean;
  error?: string;
  ruleId?: string;
  ruleName?: string;
  rawBarcode: string;
  productCode?: string;
  encodeMode?: 'weight' | 'price';
  decodedValue?: number;
  weightUnit?: UnitType;
  checkDigitValid?: boolean;
}

/**
 * Computes standard EAN-13 check digit from the first 12 digits.
 */
export function computeEan13CheckDigit(first12Digits: string): number {
  if (!/^\d{12}$/.test(first12Digits)) {
    throw new Error('EAN-13 check digit requires exactly 12 numeric digits');
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = parseInt(first12Digits[i], 10);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10;
}

export function verifyEan13CheckDigit(barcode13: string): boolean {
  if (!/^\d{13}$/.test(barcode13)) return false;
  const expected = computeEan13CheckDigit(barcode13.slice(0, 12));
  return expected === parseInt(barcode13[12], 10);
}

/**
 * Generates a valid sample barcode for a given rule, product code, and value (weight or price).
 */
export function generateSampleScaleBarcode(
  rule: BarcodeScaleRule,
  productCode: string,
  value: number
): string {
  const cleanCode = productCode.replace(/\D/g, '').padStart(rule.productCodeLength, '0').slice(-rule.productCodeLength);
  const multiplier = new Decimal(10).pow(rule.decimalPlaces);
  const scaledInt = new Decimal(value).mul(multiplier).round().toFixed(0);
  const valueDigits = scaledInt.padStart(rule.valueLength, '0').slice(-rule.valueLength);

  // Build base digits
  const arr = new Array(rule.totalLength).fill('0');
  for (let i = 0; i < rule.prefix.length && i < arr.length; i++) {
    arr[i] = rule.prefix[i];
  }
  for (let i = 0; i < cleanCode.length && rule.productCodeStart + i < arr.length; i++) {
    arr[rule.productCodeStart + i] = cleanCode[i];
  }
  for (let i = 0; i < valueDigits.length && rule.valueStart + i < arr.length; i++) {
    arr[rule.valueStart + i] = valueDigits[i];
  }

  if (rule.totalLength === 13 && rule.validateCheckDigit) {
    const first12 = arr.slice(0, 12).join('');
    arr[12] = String(computeEan13CheckDigit(first12));
  }

  return arr.join('');
}

/**
 * Decodes a scanned barcode against the tenant's configured weighing-scale barcode rules.
 */
export function decodeScaleBarcode(
  rawInput: string,
  rules: BarcodeScaleRule[]
): DecodedWeightBarcode {
  const rawBarcode = rawInput.trim();
  if (!rawBarcode) {
    return { matched: false, valid: false, rawBarcode, error: 'Empty barcode' };
  }

  const activeRules = rules.filter((r) => r.enabled);

  for (const rule of activeRules) {
    if (rawBarcode.length !== rule.totalLength) continue;
    if (!rawBarcode.startsWith(rule.prefix)) continue;

    // Numeric check for EAN-style barcodes
    if (!/^\d+$/.test(rawBarcode)) {
      return {
        matched: true,
        valid: false,
        ruleId: rule.id,
        ruleName: rule.name,
        rawBarcode,
        error: 'Weighing-scale barcode must contain numeric digits only',
      };
    }

    let checkDigitValid = true;
    if (rule.validateCheckDigit && rule.totalLength === 13) {
      checkDigitValid = verifyEan13CheckDigit(rawBarcode);
      if (!checkDigitValid) {
        return {
          matched: true,
          valid: false,
          ruleId: rule.id,
          ruleName: rule.name,
          rawBarcode,
          checkDigitValid: false,
          error: 'Invalid EAN-13 check digit on weighing-scale label',
        };
      }
    }

    const productCode = rawBarcode.slice(
      rule.productCodeStart,
      rule.productCodeStart + rule.productCodeLength
    );
    const rawValueStr = rawBarcode.slice(rule.valueStart, rule.valueStart + rule.valueLength);
    if (!productCode || !rawValueStr) {
      return {
        matched: true,
        valid: false,
        ruleId: rule.id,
        ruleName: rule.name,
        rawBarcode,
        error: 'Rule field offsets exceed barcode length',
      };
    }

    const divisor = new Decimal(10).pow(rule.decimalPlaces);
    const decodedValue = Number(new Decimal(rawValueStr).div(divisor).toString());

    if (!Number.isFinite(decodedValue) || decodedValue <= 0) {
      return {
        matched: true,
        valid: false,
        ruleId: rule.id,
        ruleName: rule.name,
        rawBarcode,
        productCode,
        error: 'Decoded weight/price value must be greater than zero',
      };
    }

    return {
      matched: true,
      valid: true,
      ruleId: rule.id,
      ruleName: rule.name,
      rawBarcode,
      productCode,
      encodeMode: rule.encodeMode,
      decodedValue,
      weightUnit: rule.weightUnit,
      checkDigitValid,
    };
  }

  return {
    matched: false,
    valid: false,
    rawBarcode,
  };
}

/**
 * Matches a decoded product code from a weighing-scale label to a product in inventory.
 * Matches against SKU, barcode, or padded numeric suffix (e.g., '00101' matches SKU '101' or '00101').
 */
export function findProductByScaleCode(
  productCode: string,
  products: Product[]
): Product | undefined {
  const normalized = productCode.replace(/^0+/, '') || '0';
  return products.find((p) => {
    const skuNorm = (p.sku || '').replace(/^0+/, '') || '';
    const barcodeNorm = (p.barcode || '').replace(/^0+/, '') || '';
    return (
      p.sku === productCode ||
      p.barcode === productCode ||
      (skuNorm !== '' && skuNorm === normalized) ||
      (barcodeNorm !== '' && barcodeNorm === normalized)
    );
  });
}
