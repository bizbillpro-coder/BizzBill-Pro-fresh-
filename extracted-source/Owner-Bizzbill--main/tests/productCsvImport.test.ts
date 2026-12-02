import { describe, expect, it } from 'vitest';
import { parseProductCsv } from '../src/engines/productCsvImport';

describe('product CSV import parser', () => {
  it('supports the existing BizBill positional export format', () => {
    const rows = parseProductCsv(
      'Name,SKU,Barcode,Category,HSN,GST%,Purchase,Selling,MRP,Unit,WeightBased,CurrentStock,MinStock,Expiry\nApple,APL1,,Produce,0808,5,100,140,150,kg,Yes,12.5,2,2027-01-31'
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Apple');
    expect(rows[0].currentStock).toBe(12.5);
    expect(rows[0].isWeightBased).toBe(true);
    expect(rows[0].barcode).toBe('');
    expect(rows[0].errors).toEqual([]);
  });

  it('supports header aliases, quoted commas, escaped quotes and UTF-8 BOM', () => {
    const rows = parseProductCsv(
      '\uFEFFProduct Name,Item Code,EAN,Product Category,Cost Price,Sale Price,Unit,Stock,Description\r\n"Tomato, Local",TOM1,890123,Fresh Produce,20,35,kg,4,"Fresh, ""farm"" stock"'
    );
    expect(rows[0].name).toBe('Tomato, Local');
    expect(rows[0].sku).toBe('TOM1');
    expect(rows[0].description).toBe('Fresh, "farm" stock');
    expect(rows[0].isWeightBased).toBe(true);
  });

  it('reports invalid values and missing product names', () => {
    const rows = parseProductCsv('Name,Unit,GST%,Selling Price,Stock\n,kg,150,abc,-2');
    expect(rows[0].errors).toContain('Product name is required');
    expect(rows[0].errors).toContain('GST rate cannot exceed 100%');
    expect(rows[0].errors).toContain('Selling price must be a valid non-negative number');
    expect(rows[0].errors).toContain('Stock must be a valid non-negative number');
  });

  it('rejects an unclosed quoted field', () => {
    expect(() => parseProductCsv('Name,SKU\n"Apple,APL1')).toThrow('unclosed quoted field');
  });
});
