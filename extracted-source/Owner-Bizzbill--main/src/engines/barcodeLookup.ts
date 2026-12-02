import type { UnitType } from '../types';

export interface BarcodeLookupResult {
  found: boolean;
  source: 'local_india_db' | 'open_food_facts' | 'open_products_facts' | 'fallback';
  barcode: string;
  name: string;
  brand: string;
  category: string;
  hsn: string;
  gstRate: number;
  unit: UnitType;
  isWeightBased: boolean;
  mrp?: number;
  sellingPrice?: number;
  description: string;
}

/**
 * Curated instant offline database of popular Indian 890-prefix FMCG & supermarket barcodes
 * so common store items auto-fill in 0ms even without internet connectivity.
 */
const INDIAN_RETAIL_BARCODE_DB: Record<
  string,
  Omit<BarcodeLookupResult, 'found' | 'source' | 'barcode'>
> = {
  '8901058851427': {
    name: 'Maggi 2-Minute Masala Noodles 70g',
    brand: 'Nestle',
    category: 'Snacks & Noodles',
    hsn: '1902',
    gstRate: 12,
    unit: 'pack',
    isWeightBased: false,
    mrp: 14,
    sellingPrice: 14,
    description: 'Instant masala noodles 70g single pack',
  },
  '8901058853995': {
    name: 'Maggi 2-Minute Masala Noodles 280g (4-Pack)',
    brand: 'Nestle',
    category: 'Snacks & Noodles',
    hsn: '1902',
    gstRate: 12,
    unit: 'pack',
    isWeightBased: false,
    mrp: 56,
    sellingPrice: 55,
    description: 'Instant masala noodles family 4-pack',
  },
  '8901719110016': {
    name: 'Parle-G Original Gluco Biscuits 80g',
    brand: 'Parle',
    category: 'Bakery & Biscuits',
    hsn: '1905',
    gstRate: 18,
    unit: 'pack',
    isWeightBased: false,
    mrp: 10,
    sellingPrice: 10,
    description: 'Glucose biscuits 80g pack',
  },
  '8901725133290': {
    name: 'Aashirvaad Shudh Chakki Atta 5kg',
    brand: 'ITC Aashirvaad',
    category: 'Staples & Grains',
    hsn: '1101',
    gstRate: 5,
    unit: 'pack',
    isWeightBased: false,
    mrp: 245,
    sellingPrice: 235,
    description: 'Whole wheat atta 5kg pack',
  },
  '8904043901015': {
    name: 'Tata Salt Vacuum Evaporated Iodised 1kg',
    brand: 'Tata',
    category: 'Staples & Grains',
    hsn: '2501',
    gstRate: 0,
    unit: 'pack',
    isWeightBased: false,
    mrp: 28,
    sellingPrice: 28,
    description: 'Iodised table salt 1kg pouch',
  },
  '8901262010023': {
    name: 'Amul Pasteurised Salted Butter 100g',
    brand: 'Amul',
    category: 'Dairy & Bakery',
    hsn: '0405',
    gstRate: 12,
    unit: 'pack',
    isWeightBased: false,
    mrp: 60,
    sellingPrice: 60,
    description: 'Pasteurised salted table butter 100g',
  },
  '8901314010520': {
    name: 'Colgate Strong Teeth Toothpaste 100g',
    brand: 'Colgate',
    category: 'Personal Care',
    hsn: '3306',
    gstRate: 18,
    unit: 'pcs',
    isWeightBased: false,
    mrp: 68,
    sellingPrice: 65,
    description: 'Anticavity fluoride toothpaste 100g',
  },
  '8901396388005': {
    name: 'Dettol Original Bathing Soap 75g',
    brand: 'Dettol',
    category: 'Personal Care',
    hsn: '3401',
    gstRate: 18,
    unit: 'pcs',
    isWeightBased: false,
    mrp: 36,
    sellingPrice: 35,
    description: 'Antibacterial bathing bar 75g',
  },
  '8901030865046': {
    name: 'Surf Excel Easy Wash Detergent 1kg',
    brand: 'HUL Surf Excel',
    category: 'Household & Cleaning',
    hsn: '3402',
    gstRate: 18,
    unit: 'pack',
    isWeightBased: false,
    mrp: 150,
    sellingPrice: 142,
    description: 'Detergent powder 1kg pack',
  },
  '8901491101831': {
    name: "Lay's India's Magic Masala Chips 50g",
    brand: "Lay's",
    category: 'Snacks & Noodles',
    hsn: '2005',
    gstRate: 12,
    unit: 'pack',
    isWeightBased: false,
    mrp: 20,
    sellingPrice: 20,
    description: 'Potato chips magic masala 50g',
  },
  '8901063132528': {
    name: 'Britannia Good Day Cashew Cookies 100g',
    brand: 'Britannia',
    category: 'Bakery & Biscuits',
    hsn: '1905',
    gstRate: 18,
    unit: 'pack',
    isWeightBased: false,
    mrp: 25,
    sellingPrice: 25,
    description: 'Cashew butter cookies 100g',
  },
  '8901764012273': {
    name: 'Coca-Cola Soft Drink 750ml PET',
    brand: 'Coca-Cola',
    category: 'Beverages',
    hsn: '2202',
    gstRate: 28,
    unit: 'pcs',
    isWeightBased: false,
    mrp: 40,
    sellingPrice: 40,
    description: 'Carbonated beverage 750ml bottle',
  },
  '8906017290015': {
    name: 'Bisleri Mineral Water 1 Litre',
    brand: 'Bisleri',
    category: 'Beverages',
    hsn: '2201',
    gstRate: 18,
    unit: 'pcs',
    isWeightBased: false,
    mrp: 20,
    sellingPrice: 20,
    description: 'Packaged drinking water 1L bottle',
  },
  '8901317500028': {
    name: 'Fortune Sunlite Refined Sunflower Oil 1L',
    brand: 'Fortune',
    category: 'Oils & Ghee',
    hsn: '1512',
    gstRate: 5,
    unit: 'pack',
    isWeightBased: false,
    mrp: 155,
    sellingPrice: 148,
    description: 'Refined sunflower cooking oil 1L pouch',
  },
  '8901030695421': {
    name: 'Bru Instant Coffee 50g Pouch',
    brand: 'HUL Bru',
    category: 'Beverages',
    hsn: '2101',
    gstRate: 18,
    unit: 'pack',
    isWeightBased: false,
    mrp: 120,
    sellingPrice: 115,
    description: 'Coffee-chicory instant blend 50g',
  },
  '8901030704352': {
    name: 'Lifebuoy Total 10 Bath Soap 125g',
    brand: 'Lifebuoy',
    category: 'Personal Care',
    hsn: '3401',
    gstRate: 18,
    unit: 'pcs',
    isWeightBased: false,
    mrp: 38,
    sellingPrice: 36,
    description: 'Germ protection bath soap 125g',
  },
};

function inferRetailMetaFromCategories(rawCats: string): {
  category: string;
  hsn: string;
  gstRate: number;
} {
  const c = rawCats.toLowerCase();
  if (c.includes('rice') || c.includes('grain') || c.includes('flour') || c.includes('atta') || c.includes('dal') || c.includes('pulse')) {
    return { category: 'Staples & Grains', hsn: '1006', gstRate: 5 };
  }
  if (c.includes('oil') || c.includes('ghee')) {
    return { category: 'Oils & Ghee', hsn: '1512', gstRate: 5 };
  }
  if (c.includes('milk') || c.includes('dairy') || c.includes('butter') || c.includes('cheese') || c.includes('paneer') || c.includes('yogurt')) {
    return { category: 'Dairy & Bakery', hsn: '0401', gstRate: 5 };
  }
  if (c.includes('biscuit') || c.includes('cookie') || c.includes('cake') || c.includes('bread') || c.includes('bakery')) {
    return { category: 'Bakery & Biscuits', hsn: '1905', gstRate: 18 };
  }
  if (c.includes('noodle') || c.includes('pasta') || c.includes('chip') || c.includes('snack') || c.includes('namkeen') || c.includes('chocolate')) {
    return { category: 'Snacks & Noodles', hsn: '1902', gstRate: 12 };
  }
  if (c.includes('soda') || c.includes('cola') || c.includes('soft drink') || c.includes('energy drink')) {
    return { category: 'Beverages', hsn: '2202', gstRate: 28 };
  }
  if (c.includes('water') || c.includes('juice') || c.includes('tea') || c.includes('coffee') || c.includes('beverage') || c.includes('drink')) {
    return { category: 'Beverages', hsn: '2202', gstRate: 18 };
  }
  if (c.includes('spice') || c.includes('masala') || c.includes('tea') || c.includes('pepper') || c.includes('turmeric')) {
    return { category: 'Spices & Masala', hsn: '0910', gstRate: 5 };
  }
  if (c.includes('soap') || c.includes('shampoo') || c.includes('toothpaste') || c.includes('cosmetic') || c.includes('skin') || c.includes('hair')) {
    return { category: 'Personal Care', hsn: '3401', gstRate: 18 };
  }
  if (c.includes('detergent') || c.includes('cleaner') || c.includes('wash') || c.includes('household')) {
    return { category: 'Household & Cleaning', hsn: '3402', gstRate: 18 };
  }
  return { category: 'Groceries', hsn: '2106', gstRate: 12 };
}

async function fetchOpenFacts(
  baseUrl: string,
  barcode: string,
  source: 'open_food_facts' | 'open_products_facts'
): Promise<BarcodeLookupResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(`${baseUrl}/api/v2/product/${encodeURIComponent(barcode)}.json`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || json.status !== 1 || !json.product) return null;
    const p = json.product;
    const rawName: string = p.product_name_en || p.product_name || p.generic_name || '';
    if (!rawName.trim()) return null;

    const qtyLabel = p.quantity ? ` ${String(p.quantity).trim()}` : '';
    const fullName = rawName.toLowerCase().includes((p.quantity || '').toLowerCase())
      ? rawName.trim()
      : `${rawName.trim()}${qtyLabel}`.trim();

    const brand = String(p.brands || '').split(',')[0].trim();
    const catSource = `${p.categories || ''} ${p.categories_old || ''} ${rawName}`;
    const inferred = inferRetailMetaFromCategories(catSource);

    return {
      found: true,
      source,
      barcode,
      name: fullName.slice(0, 140),
      brand: brand.slice(0, 70),
      category: inferred.category,
      hsn: inferred.hsn,
      gstRate: inferred.gstRate,
      unit: 'pcs',
      isWeightBased: false,
      description: [brand, p.quantity, p.packaging].filter(Boolean).join(' · ').slice(0, 300),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Looks up a scanned EAN/UPC/CODE128 barcode across:
 * 1. Instant offline Indian FMCG barcode catalog
 * 2. Open Food Facts public API
 * 3. Open Products Facts public API
 */
export async function lookupProductByBarcode(rawBarcode: string): Promise<BarcodeLookupResult> {
  const barcode = rawBarcode.trim().replace(/\s+/g, '');

  // 1. Instant local Indian retail DB
  const localMatch = INDIAN_RETAIL_BARCODE_DB[barcode];
  if (localMatch) {
    return {
      found: true,
      source: 'local_india_db',
      barcode,
      ...localMatch,
    };
  }

  // 2. Live Open Food Facts lookup
  const off = await fetchOpenFacts('https://world.openfoodfacts.org', barcode, 'open_food_facts');
  if (off) return off;

  // 3. Live Open Products Facts lookup (non-food household/personal care)
  const opf = await fetchOpenFacts(
    'https://world.openproductsfacts.org',
    barcode,
    'open_products_facts'
  );
  if (opf) return opf;

  // 4. Clean fallback (still auto-fills barcode & smart Indian GS1 prefix note)
  const isIndiaGs1 = barcode.startsWith('890');
  return {
    found: false,
    source: 'fallback',
    barcode,
    name: '',
    brand: '',
    category: 'Groceries',
    hsn: '',
    gstRate: 5,
    unit: 'pcs',
    isWeightBased: false,
    description: isIndiaGs1 ? 'Indian GS1-890 retail item' : '',
  };
}
