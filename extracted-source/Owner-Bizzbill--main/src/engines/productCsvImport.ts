export type ProductImportUnit = 'kg' | 'g' | 'l' | 'ml' | 'pcs' | 'dozen' | 'box' | 'pack';

export interface ProductCsvRecord {
  rowNumber: number;
  name: string;
  sku: string;
  barcode: string;
  category: string;
  brand: string;
  hsn: string;
  gstRate: number;
  purchasePrice: number;
  sellingPrice: number;
  mrp: number;
  unit: ProductImportUnit;
  isWeightBased: boolean;
  currentStock: number;
  minStock: number;
  expiryDate: string;
  description: string;
  errors: string[];
}

const UNIT_VALUES = new Set<ProductImportUnit>(['kg', 'g', 'l', 'ml', 'pcs', 'dozen', 'box', 'pack']);

function parseCsvRows(input: string): string[][] {
  const source = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (quoted) throw new Error('CSV contains an unclosed quoted field.');
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const HEADER_ALIASES: Record<string, string[]> = {
  name: ['name', 'product', 'productname', 'item', 'itemname'],
  sku: ['sku', 'itemcode', 'productcode', 'code'],
  barcode: ['barcode', 'barcodenumber', 'ean', 'ean13'],
  category: ['category', 'productcategory', 'group'],
  brand: ['brand', 'manufacturer'],
  hsn: ['hsn', 'hsncode', 'hsnsac'],
  gstRate: ['gst', 'gstpercent', 'gstrate', 'tax', 'taxpercent'],
  purchasePrice: ['purchase', 'purchaseprice', 'cost', 'costprice', 'buyingprice'],
  sellingPrice: ['selling', 'sellingprice', 'saleprice', 'rate', 'price'],
  mrp: ['mrp', 'maximumretailprice'],
  unit: ['unit', 'uom', 'measurementunit'],
  weightBased: ['weightbased', 'isweightbased', 'weighable'],
  currentStock: ['currentstock', 'stock', 'quantity', 'openingstock', 'openingquantity'],
  minStock: ['minstock', 'minimumstock', 'reorderlevel'],
  expiryDate: ['expiry', 'expirydate', 'bestbefore'],
  description: ['description', 'details', 'notes'],
};

function readNumber(value: string | undefined, fallback: number, label: string, errors: string[]): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value.trim().replace(/,/g, ''));
  if (!Number.isFinite(parsed) || parsed < 0) {
    errors.push(label + ' must be a valid non-negative number');
    return fallback;
  }
  return parsed;
}

function readBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const normalized = value.trim().toLowerCase();
  if (['yes', 'y', 'true', '1', 'weight', 'weighable'].includes(normalized)) return true;
  if (['no', 'n', 'false', '0', 'standard'].includes(normalized)) return false;
  return undefined;
}

/** Reads BizBill's positional export and header-based CSV files with quoted commas and escaped quotes. */
export function parseProductCsv(input: string): ProductCsvRecord[] {
  const rows = parseCsvRows(input);
  if (rows.length === 0) return [];

  const first = rows[0].map(normalizeHeader);
  const hasHeader = first.some((header) => HEADER_ALIASES.name.includes(header));
  const headerMap = new Map<string, number>();

  if (hasHeader) {
    first.forEach((header, index) => {
      for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
        if (aliases.includes(header) && !headerMap.has(field)) headerMap.set(field, index);
      }
    });
  }

  const dataRows = hasHeader ? rows.slice(1) : rows;
  return dataRows.map((cells, index) => {
    const get = (field: string, legacyIndex: number): string => {
      const column = hasHeader ? headerMap.get(field) : legacyIndex;
      return column === undefined || column < 0 ? '' : (cells[column] ?? '').trim();
    };
    const errors: string[] = [];
    const name = get('name', 0);
    const unitText = (get('unit', 9) || 'pcs').toLowerCase() as ProductImportUnit;
    const unit = UNIT_VALUES.has(unitText) ? unitText : 'pcs';
    if (!name) errors.push('Product name is required');
    if (!UNIT_VALUES.has(unitText)) errors.push('Unsupported unit: ' + unitText);

    const gstRate = readNumber(get('gstRate', 5), 0, 'GST rate', errors);
    if (gstRate > 100) errors.push('GST rate cannot exceed 100%');
    const purchasePrice = readNumber(get('purchasePrice', 6), 0, 'Purchase price', errors);
    const sellingPrice = readNumber(get('sellingPrice', 7), 0, 'Selling price', errors);
    const mrp = readNumber(get('mrp', 8), sellingPrice, 'MRP', errors);
    const currentStock = readNumber(get('currentStock', 11), 0, 'Stock', errors);
    const minStock = readNumber(get('minStock', 12), 5, 'Minimum stock', errors);
    const explicitWeight = readBoolean(get('weightBased', 10));

    return {
      rowNumber: hasHeader ? index + 2 : index + 1,
      name,
      sku: get('sku', 1),
      barcode: get('barcode', 2),
      category: get('category', 3) || 'General',
      brand: get('brand', -1),
      hsn: get('hsn', 4),
      gstRate,
      purchasePrice,
      sellingPrice,
      mrp,
      unit,
      isWeightBased: explicitWeight ?? ['kg', 'g', 'l', 'ml'].includes(unit),
      currentStock,
      minStock,
      expiryDate: get('expiryDate', 13),
      description: get('description', -1),
      errors,
    };
  });
}
