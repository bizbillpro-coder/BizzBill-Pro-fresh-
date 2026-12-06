import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
  provisionClientAuthUser,
  provisionStaffAuthUser,
  rollbackProvisionedStaffAuthUser,
} from '../lib/firebase';
import { addStockDecimal, deductStockDecimal, getTodayIST, roundMoney } from '../engines/financial';
import {
  buildOfflineInvoiceCustomerUpdate,
  enqueueOfflineSync,
  enqueueOfflineSyncBatch,
  getOfflineOutbox,
  removeOfflineSyncItem,
  updateOfflineSyncRetry,
} from '../engines/offlineSync';
import {
  DEFAULT_BARCODE_SCALE_RULES,
  DEFAULT_RECEIPT_CONFIG,
  DEFAULT_REGIONAL_CONFIG,
  DEFAULT_SCALE_CONFIG,
  DEFAULT_TENANT_FEATURES,
  DEFAULT_THERMAL_PRINTER_CONFIG,
  SYSTEM_DEFAULT_ROLES,
  type AuditLog,
  type Customer,
  type Expense,
  type Invoice,
  type PlanStatus,
  type PlanType,
  type Product,
  type Purchase,
  type RoleDefinition,
  type StaffMember,
  type StockMovement,
  type SubscriptionPayment,
  type Supplier,
  type Tenant,
} from '../types';

export function toSubscriptionExpiryDate(dateOnly: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly.trim());
  if (!match) throw new Error('Subscription expiry must use YYYY-MM-DD format.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const expiry = new Date(Date.UTC(year, month - 1, day, 18, 29, 59, 999)); // 23:59:59.999 IST
  if (expiry.getUTCFullYear() !== year || expiry.getUTCMonth() !== month - 1 || expiry.getUTCDate() !== day) {
    throw new Error('Subscription expiry date is invalid.');
  }
  return expiry;
}

export function makeShopCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'BBP';
  for (let i = 0; i < 7; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return code;
}

/** Allocate a shop code that is not already assigned to an existing tenant. */
export async function makeUniqueShopCode(): Promise<string> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = makeShopCode();
    const existing = await getDocs(
      query(collection(db, 'tenants'), where('shopCode', '==', candidate))
    );
    if (existing.empty) return candidate;
  }
  throw new Error('Could not allocate a unique Shop Code. Please try again.');
}

export function makeShopCodeForTenant(tenantId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < tenantId.length; i++) {
    hash ^= tenantId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `BBP${(hash >>> 0).toString(32).toUpperCase().padStart(7, '0').slice(-7)}`;
}

export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

/**
 * Recursively strips properties with `undefined` values from objects and arrays
 * because Firestore's setDoc/updateDoc rejects `undefined` anywhere in a payload.
 */
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const cleaned: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val !== undefined) {
        cleaned[key] = stripUndefined(val);
      }
    }
    return cleaned as T;
  }
  return value;
}

export const SUPER_ADMIN_EMAIL = 'bchiranth90@gmail.com';

export async function checkIsSuperAdmin(uid: string, email: string | null): Promise<boolean> {
  if (email?.toLowerCase() === SUPER_ADMIN_EMAIL) return true;
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function bootstrapOrLoadUserTenant(
  uid: string,
  email: string,
  displayName: string,
  allowAutoCreateForSuperAdmin = false
): Promise<{ tenant: Tenant | null; role: string }> {
  const userDirPath = `userDirectory/${uid}`;
  try {
    const dirSnap = await getDoc(doc(db, 'userDirectory', uid));
    if (dirSnap.exists()) {
      const dirData = dirSnap.data();
      if (dirData.active === false) return { tenant: null, role: 'none' };
      const tenantSnap = await getDoc(doc(db, 'tenants', dirData.tenantId));
      if (tenantSnap.exists()) {
        let tenant = normalizeTenant(tenantSnap.id, tenantSnap.data());
        if (!tenant.shopCode) {
          tenant = { ...tenant, shopCode: makeShopCodeForTenant(tenant.id) };
          try {
            await updateDoc(doc(db, 'tenants', tenant.id), { shopCode: tenant.shopCode, updatedAt: new Date().toISOString() });
          } catch (error) {
            // Keep the owner workspace usable if the updated Firestore rules have not yet been published.
            console.warn('[BizBill Pro] Shop Code could not be persisted. Publish the latest firestore.rules before creating staff logins.', error);
          }
        }
        return { tenant, role: dirData.role || 'owner' };
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userDirPath);
  }

  // Check if user already owns any provisioned tenant
  try {
    const q = query(collection(db, 'tenants'), where('ownerId', '==', uid));
    const snaps = await getDocs(q);
    if (!snaps.empty) {
      const first = snaps.docs[0];
      let tenant = normalizeTenant(first.id, first.data());
      if (!tenant.shopCode) {
        tenant = { ...tenant, shopCode: makeShopCodeForTenant(tenant.id) };
        try {
          await updateDoc(doc(db, 'tenants', tenant.id), { shopCode: tenant.shopCode, updatedAt: new Date().toISOString() });
        } catch (error) {
          console.warn('[BizBill Pro] Shop Code could not be persisted. Publish the latest firestore.rules before creating staff logins.', error);
        }
      }
      return { tenant, role: 'owner' };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'tenants');
  }

  // Public self-signup is disabled: only Super Admin auto-initializes their own admin workspace
  if (!allowAutoCreateForSuperAdmin) {
    return { tenant: null, role: 'none' };
  }

  // Create isolated starter shop workspace for first-time Super Admin
  const now = new Date().toISOString();
  const trialEnd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 14 * 86400000));
  const tenantId = makeId('shop');
  const businessName = displayName ? `${displayName}'s Mart` : 'My Retail Mart';

  const newTenantData = {
    shopCode: await makeUniqueShopCode(),
    ownerId: uid,
    ownerEmail: email,
    businessName,
    businessType: 'Supermarket & Grocery',
    gstin: '',
    phone: '',
    email,
    address: '',
    state: 'Karnataka',
    upiId: '',
    upiMerchantName: businessName,
    planType: 'trial' as PlanType,
    planStatus: 'trial' as PlanStatus,
    monthlyFee: 999,
    subscriptionEndsAt: trialEnd,
    subscriptionExpiryAt: toSubscriptionExpiryDate(trialEnd),
    invoicePrefix: 'BBP',
    invoiceCounter: 1001,
    features: DEFAULT_TENANT_FEATURES,
    receiptConfig: DEFAULT_RECEIPT_CONFIG,
    printerConfig: DEFAULT_THERMAL_PRINTER_CONFIG,
    scaleConfig: DEFAULT_SCALE_CONFIG,
    barcodeScaleRules: DEFAULT_BARCODE_SCALE_RULES,
    regionalConfig: DEFAULT_REGIONAL_CONFIG,
    customRoles: SYSTEM_DEFAULT_ROLES,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await setDoc(doc(db, 'tenants', tenantId), newTenantData);
    await setDoc(doc(db, 'userDirectory', uid), {
      uid,
      email,
      displayName: displayName || email.split('@')[0],
      tenantId,
      role: 'owner',
      createdAt: now,
      updatedAt: now,
    });

    // Seed owner staff record
    const ownerRole = SYSTEM_DEFAULT_ROLES[0];
    await setDoc(doc(db, `tenants/${tenantId}/staff`, uid), {
      tenantId,
      uid,
      name: displayName || email.split('@')[0],
      email,
      phone: '',
      role: 'owner',
      active: true,
      permissions: ownerRole.permissions,
      createdAt: now,
    });

    // Start with a clean workspace: no demo products, customers, or suppliers are inserted.
    await recordAuditLog(tenantId, uid, displayName || email, 'TENANT_CREATED', businessName, 'Initialized shop workspace with default GST, scale, and receipt configuration.');
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenantId}`);
  }

  return { tenant: { id: tenantId, ...newTenantData }, role: 'owner' };
}

export function normalizeTenant(id: string, raw: Record<string, any>): Tenant {
  const mergedReceipt = { ...DEFAULT_RECEIPT_CONFIG, ...(raw.receiptConfig || {}) };
  return {
    id,
    ownerId: raw.ownerId || '',
    ownerEmail: raw.ownerEmail || '',
    clientUserId: raw.clientUserId || undefined,
    businessName: raw.businessName || 'My Retail Store',
    shopCode: raw.shopCode || '',
    businessType: raw.businessType || 'Supermarket',
    gstin: raw.gstin || '',
    phone: raw.phone || '',
    email: raw.email || '',
    address: raw.address || '',
    state: raw.state || 'Karnataka',
    upiId: raw.upiId || '',
    upiMerchantName: raw.upiMerchantName || raw.businessName || '',
    planType: raw.planType || 'trial',
    planStatus: raw.planStatus || 'trial',
    monthlyFee: typeof raw.monthlyFee === 'number' ? raw.monthlyFee : 999,
    subscriptionEndsAt: raw.subscriptionEndsAt || '',
    subscriptionExpiryAt: raw.subscriptionExpiryAt?.toDate
      ? raw.subscriptionExpiryAt.toDate()
      : raw.subscriptionExpiryAt instanceof Date ? raw.subscriptionExpiryAt : undefined,
    invoicePrefix: raw.invoicePrefix || 'BBP',
    invoiceCounter: typeof raw.invoiceCounter === 'number' ? raw.invoiceCounter : 1001,
    features: { ...DEFAULT_TENANT_FEATURES, ...(raw.features || {}) },
    receiptConfig: mergedReceipt,
    printerConfig: { ...DEFAULT_THERMAL_PRINTER_CONFIG, ...(raw.printerConfig || {}) },
    scaleConfig: { ...DEFAULT_SCALE_CONFIG, ...(raw.scaleConfig || {}) },
    barcodeScaleRules:
      Array.isArray(raw.barcodeScaleRules) && raw.barcodeScaleRules.length > 0
        ? raw.barcodeScaleRules
        : DEFAULT_BARCODE_SCALE_RULES,
    regionalConfig: { ...DEFAULT_REGIONAL_CONFIG, ...(raw.regionalConfig || {}) },
    customRoles:
      Array.isArray(raw.customRoles) && raw.customRoles.length > 0
        ? raw.customRoles
        : SYSTEM_DEFAULT_ROLES,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

export async function updateTenantSettings(
  tenantId: string,
  patch: Partial<Tenant>
): Promise<void> {
  const path = `tenants/${tenantId}`;
  const cleanPatch: Record<string, unknown> = {
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  delete cleanPatch.id;
  delete cleanPatch.ownerId;
  delete cleanPatch.createdAt;
  try {
    await updateDoc(doc(db, 'tenants', tenantId), stripUndefined(cleanPatch));
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function recordAuditLog(
  tenantId: string,
  actorUid: string,
  actorName: string,
  action: string,
  target: string,
  details: string
): Promise<void> {
  const id = makeId('log');
  const path = `tenants/${tenantId}/auditLogs/${id}`;
  const payload: Omit<AuditLog, 'id'> = {
    tenantId,
    actorUid,
    actorName: actorName.slice(0, 120),
    action: action.slice(0, 80),
    target: target.slice(0, 160),
    details: details.slice(0, 500),
    createdAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, `tenants/${tenantId}/auditLogs`, id), payload);
  } catch {
    // Do not interrupt primary business flow if offline
  }
}

// --- Products & Stock ---
export async function saveProduct(
  tenantId: string,
  product: Omit<Product, 'id' | 'tenantId' | 'createdAt' | 'updatedAt'>,
  existingId?: string
): Promise<string> {
  const id = existingId || makeId('prod');
  const now = new Date().toISOString();
  const path = `tenants/${tenantId}/products/${id}`;
  try {
    if (existingId) {
      await updateDoc(doc(db, `tenants/${tenantId}/products`, id), stripUndefined({
        ...product,
        updatedAt: now,
      }));
    } else {
      await setDoc(doc(db, `tenants/${tenantId}/products`, id), stripUndefined({
        ...product,
        tenantId,
        createdAt: now,
        updatedAt: now,
      }));
    }
    return id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteProductDoc(tenantId: string, productId: string): Promise<void> {
  const path = `tenants/${tenantId}/products/${productId}`;
  try {
    await deleteDoc(doc(db, `tenants/${tenantId}/products`, productId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function adjustProductStock(
  tenantId: string,
  product: Product,
  delta: number,
  type: StockMovement['type'],
  reference: string,
  note: string
): Promise<number> {
  const nextStock =
    delta >= 0
      ? addStockDecimal(product.currentStock, delta)
      : deductStockDecimal(product.currentStock, Math.abs(delta));
  const now = new Date().toISOString();
  const moveId = makeId('stk');

  const movementPayload: Omit<StockMovement, 'id'> = {
    tenantId,
    productId: product.id,
    productName: product.name,
    type,
    quantityDelta: delta,
    unit: product.unit,
    previousStock: product.currentStock,
    newStock: nextStock,
    reference,
    note: note.slice(0, 300),
    createdAt: now,
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    // Store the movement as a delta, not a stale absolute stock value. The
    // synchronizer applies it against the latest server stock in a transaction.
    await enqueueOfflineSync({
      id: moveId,
      tenantId,
      collection: 'products',
      docId: product.id,
      operation: 'update',
      payload: { updatedAt: now },
      createdAt: now,
      retries: 0,
      stockDelta: delta,
      stockType: type,
      stockReference: reference,
      stockNote: note.slice(0, 300),
      movementId: moveId,
    });
    return nextStock;
  }

  try {
    const productRef = doc(db, `tenants/${tenantId}/products`, product.id);
    const movementRef = doc(db, `tenants/${tenantId}/stockMovements`, moveId);
    return await runTransaction(db, async (transaction) => {
      const productSnap = await transaction.get(productRef);
      if (!productSnap.exists()) throw new Error('Product no longer exists. Refresh inventory and try again.');
      const current = productSnap.data();
      const previousStock = Number.isFinite(Number(current.currentStock)) ? Number(current.currentStock) : 0;
      const committedNextStock = delta >= 0
        ? addStockDecimal(previousStock, delta)
        : deductStockDecimal(previousStock, Math.abs(delta));
      const committedMovement: Omit<StockMovement, 'id'> = {
        ...movementPayload,
        productName: String(current.name || product.name),
        unit: (current.unit || product.unit) as Product['unit'],
        previousStock,
        newStock: committedNextStock,
      };
      transaction.update(productRef, { currentStock: committedNextStock, updatedAt: now });
      transaction.set(movementRef, committedMovement);
      return committedNextStock;
    });
  } catch (err) {
    if (err instanceof Error && /product no longer exists/i.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/products/${product.id}`);
  }
}

// --- Invoices ---
export async function createInvoiceWithStockUpdate(
  tenant: Tenant,
  invoiceInput: Omit<Invoice, 'id' | 'createdAt' | 'updatedAt'>,
  products: Product[],
  customer: Customer | undefined,
  actorUid: string
): Promise<Invoice> {
  // A stable invoice document ID makes a retried checkout idempotent.
  const idempotencyKey = invoiceInput.idempotencyKey || makeId('idem');
  const safeIdempotencyKey = idempotencyKey.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 120) || makeId('idem');
  const id = `inv_${safeIdempotencyKey}`;
  const now = new Date().toISOString();
  const fullInvoice: Invoice = {
    ...invoiceInput,
    id,
    idempotencyKey,
    createdAt: now,
    updatedAt: now,
  };
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;

  // Aggregate repeated product lines so one product is only adjusted once per invoice.
  const stockByProduct = new Map<string, { quantity: number; methods: Set<string> }>();
  for (const item of fullInvoice.items) {
    if (!item.productId || fullInvoice.status === 'held') continue;
    const current = stockByProduct.get(item.productId) || { quantity: 0, methods: new Set<string>() };
    current.quantity = addStockDecimal(current.quantity, item.baseQty);
    current.methods.add(item.measurementMethod);
    stockByProduct.set(item.productId, current);
  }

  if (isOffline) {
    // Temporary offline numbers are unique across multiple devices/cashiers. The
    // server assigns the sequential invoice number when the outbox is synchronized.
    const offlineInvoice = fullInvoice.status === 'held'
      ? fullInvoice
      : { ...fullInvoice, invoiceNumber: `${tenant.invoicePrefix}-OFF-${Date.now()}` };
    const { id: _ignoredId, ...offlinePayload } = offlineInvoice;
    const offlineQueueItems = [
      {
        id: idempotencyKey,
        tenantId: tenant.id,
        collection: 'invoices' as const,
        docId: id,
        operation: 'set' as const,
        payload: stripUndefined({ ...offlinePayload, offlineCreated: true }),
        createdAt: now,
        retries: 0,
      },
      ...Array.from(stockByProduct.entries()).flatMap(([productId, aggregate]) => {
        const product = products.find((candidate) => candidate.id === productId);
        if (!product) return [];
        const movementId = makeId('stk');
        return [{
          id: movementId,
          tenantId: tenant.id,
          collection: 'products' as const,
          docId: product.id,
          operation: 'update' as const,
          payload: { updatedAt: now },
          createdAt: now,
          retries: 0,
          stockDelta: -aggregate.quantity,
          stockType: 'sale' as const,
          stockReference: offlineInvoice.invoiceNumber,
          stockNote: `Offline POS sale (${Array.from(aggregate.methods).join(', ')})`,
          movementId,
        }];
      }),
    ];
    // Invoice and every related stock delta are committed together locally.
    await enqueueOfflineSyncBatch(offlineQueueItems);
    return { ...offlineInvoice, offlineCreated: true };
  }

  const tenantRef = doc(db, 'tenants', tenant.id);
  const invoiceRef = doc(db, `tenants/${tenant.id}/invoices`, id);
  const result = await runTransaction(db, async (transaction) => {
    // If this checkout already committed, return it without touching stock or ledgers again.
    const existingInvoiceSnap = await transaction.get(invoiceRef);
    if (existingInvoiceSnap.exists()) {
      return { invoice: { id, ...(existingInvoiceSnap.data() as Omit<Invoice, 'id'>) } as Invoice, created: false };
    }

    const tenantSnap = await transaction.get(tenantRef);
    if (!tenantSnap.exists()) throw new Error('Shop settings could not be loaded. Refresh and try again.');
    const tenantData = tenantSnap.data();
    const currentCounter = Number.isSafeInteger(tenantData.invoiceCounter) && tenantData.invoiceCounter > 0
      ? tenantData.invoiceCounter
      : 1001;
    const invoiceNumber = fullInvoice.status === 'held'
      ? fullInvoice.invoiceNumber
      : `${tenantData.invoicePrefix || tenant.invoicePrefix}-${currentCounter}`;
    const committedInvoice: Invoice = { ...fullInvoice, invoiceNumber };

    const productRefs = Array.from(stockByProduct.keys()).map((productId) =>
      doc(db, `tenants/${tenant.id}/products`, productId)
    );
    const productSnaps = await Promise.all(productRefs.map((productRef) => transaction.get(productRef)));
    const customerRef = customer && fullInvoice.status !== 'held'
      ? doc(db, `tenants/${tenant.id}/customers`, customer.id)
      : null;
    const customerSnap = customerRef ? await transaction.get(customerRef) : null;

    // All reads are complete. The invoice, counter, stock and customer ledger now
    // commit together, preventing partial invoices and concurrent counter clashes.
    const { id: _ignoredId, ...invoicePayload } = committedInvoice;
    transaction.set(invoiceRef, stripUndefined(invoicePayload));

    if (fullInvoice.status !== 'held') {
      transaction.update(tenantRef, {
        invoiceCounter: currentCounter + 1,
        updatedAt: now,
      });

      let productIndex = 0;
      for (const [productId, aggregate] of stockByProduct) {
        const productSnap = productSnaps[productIndex++];
        if (!productSnap.exists()) {
          throw new Error(`Product ${productId} is no longer in this shop's inventory. Refresh the bill and try again.`);
        }
        const productData = productSnap.data();
        const previousStock = Number.isFinite(Number(productData.currentStock))
          ? Number(productData.currentStock)
          : 0;
        const nextStock = deductStockDecimal(previousStock, aggregate.quantity);
        const movementId = makeId('stk');
        const movementPayload: Omit<StockMovement, 'id'> = {
          tenantId: tenant.id,
          productId,
          productName: String(productData.name || productId),
          type: 'sale',
          quantityDelta: -aggregate.quantity,
          unit: (productData.unit || 'pcs') as Product['unit'],
          previousStock,
          newStock: nextStock,
          reference: committedInvoice.invoiceNumber,
          note: `POS sale (${Array.from(aggregate.methods).join(', ')})`,
          createdAt: now,
        };
        transaction.update(productRefs[productIndex - 1], { currentStock: nextStock, updatedAt: now });
        transaction.set(doc(db, `tenants/${tenant.id}/stockMovements`, movementId), movementPayload);
      }

      if (customerRef && customerSnap) {
        if (!customerSnap.exists()) {
          throw new Error('The selected customer no longer exists. Refresh the customer list and try again.');
        }
        const customerData = customerSnap.data();
        const newOutstanding = roundMoney(Number(customerData.outstandingBalance || 0) + committedInvoice.balanceDue);
        const newTotalPurchases = roundMoney(Number(customerData.totalPurchases || 0) + committedInvoice.grandTotal);
        const ledger = [{
          id: makeId('led'),
          date: committedInvoice.date,
          type: 'invoice' as const,
          reference: committedInvoice.invoiceNumber,
          debit: committedInvoice.grandTotal,
          credit: committedInvoice.amountPaid,
          balanceAfter: newOutstanding,
          method: committedInvoice.paymentMethod,
          note: committedInvoice.balanceDue > 0 ? 'Credit / Partial Sale' : 'Paid Invoice',
        }, ...((customerData.ledger || []) as Customer['ledger'])].slice(0, 190);
        transaction.update(customerRef, {
          outstandingBalance: newOutstanding,
          totalPurchases: newTotalPurchases,
          ledger,
          updatedAt: now,
        });
      }
    }

    return { invoice: committedInvoice, created: true };
  });

  if (result.created) {
    await recordAuditLog(
      tenant.id,
      actorUid,
      fullInvoice.cashierName,
      fullInvoice.status === 'held' ? 'INVOICE_HELD' : 'INVOICE_CREATED',
      result.invoice.invoiceNumber,
      `Total ₹${result.invoice.grandTotal.toFixed(2)} (${result.invoice.paymentMethod.toUpperCase()}) · ${result.invoice.items.length} items`
    );
  }
  return result.invoice;
}

export async function cancelInvoiceWithStockRestore(
  tenantId: string,
  invoice: Invoice,
  _products: Product[],
  reason: string,
  actorUid: string,
  actorName: string
): Promise<void> {
  const now = new Date().toISOString();
  const invoiceRef = doc(db, `tenants/${tenantId}/invoices`, invoice.id);
  const safeReason = reason.slice(0, 250);

  try {
    const cancelled = await runTransaction(db, async (transaction) => {
      const invoiceSnap = await transaction.get(invoiceRef);
      if (!invoiceSnap.exists()) throw new Error('Invoice no longer exists. Refresh and try again.');
      const currentInvoice = { id: invoice.id, ...invoiceSnap.data() } as Invoice;
      if (currentInvoice.status === 'cancelled') return false;

      const stockByProduct = new Map<string, number>();
      if (currentInvoice.status !== 'held') {
        for (const item of currentInvoice.items) {
          if (!item.productId) continue;
          stockByProduct.set(
            item.productId,
            addStockDecimal(stockByProduct.get(item.productId) || 0, item.baseQty)
          );
        }
      }

      const productRefs = Array.from(stockByProduct.keys()).map((productId) =>
        doc(db, `tenants/${tenantId}/products`, productId)
      );
      const productSnaps = await Promise.all(productRefs.map((productRef) => transaction.get(productRef)));

      // The invoice status, restored stock and stock movement records commit as one unit.
      transaction.update(invoiceRef, {
        status: 'cancelled',
        cancelReason: safeReason,
        updatedAt: now,
      });

      let productIndex = 0;
      for (const [productId, quantity] of stockByProduct) {
        const productRef = productRefs[productIndex];
        const productSnap = productSnaps[productIndex];
        productIndex += 1;
        if (!productSnap.exists()) {
          throw new Error(`Product ${productId} is no longer in inventory; cancellation was not applied.`);
        }
        const productData = productSnap.data();
        const previousStock = Number.isFinite(Number(productData.currentStock))
          ? Number(productData.currentStock)
          : 0;
        const nextStock = addStockDecimal(previousStock, quantity);
        const movementId = makeId('stk');
        const movementPayload: Omit<StockMovement, 'id'> = {
          tenantId,
          productId,
          productName: String(productData.name || productId),
          type: 'sale_cancel',
          quantityDelta: quantity,
          unit: (productData.unit || 'pcs') as Product['unit'],
          previousStock,
          newStock: nextStock,
          reference: currentInvoice.invoiceNumber,
          note: `Cancelled invoice stock restore: ${safeReason}`,
          createdAt: now,
        };
        transaction.update(productRef, { currentStock: nextStock, updatedAt: now });
        transaction.set(doc(db, `tenants/${tenantId}/stockMovements`, movementId), movementPayload);
      }
      return true;
    });

    if (cancelled) {
      await recordAuditLog(
        tenantId,
        actorUid,
        actorName,
        'INVOICE_CANCELLED',
        invoice.invoiceNumber,
        `Cancelled ₹${invoice.grandTotal.toFixed(2)} — Reason: ${safeReason}`
      );
    }
  } catch (err) {
    if (err instanceof Error && /invoice|product|cancellation/i.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/invoices/${invoice.id}`);
  }
}

export async function collectInvoicePayment(
  tenantId: string,
  invoice: Invoice,
  amount: number,
  method: string,
  customer: Customer | undefined,
  actorUid: string,
  actorName: string
): Promise<void> {
  const appliedAmount = roundMoney(amount);
  if (!Number.isFinite(appliedAmount) || appliedAmount <= 0) {
    throw new Error('Enter a payment amount greater than zero.');
  }

  const now = new Date().toISOString();
  const invoiceRef = doc(db, `tenants/${tenantId}/invoices`, invoice.id);
  const customerRef = customer
    ? doc(db, `tenants/${tenantId}/customers`, customer.id)
    : null;

  try {
    await runTransaction(db, async (transaction) => {
      const invoiceSnap = await transaction.get(invoiceRef);
      if (!invoiceSnap.exists()) throw new Error('Invoice no longer exists. Refresh and try again.');
      const currentInvoice = { id: invoice.id, ...invoiceSnap.data() } as Invoice;
      if (currentInvoice.status === 'cancelled' || currentInvoice.status === 'held') {
        throw new Error('Payment cannot be collected against a cancelled or held invoice.');
      }

      const currentBalance = roundMoney(Math.max(0, Number(currentInvoice.balanceDue) || 0));
      if (currentBalance <= 0) throw new Error('This invoice has no outstanding balance.');
      if (appliedAmount > currentBalance + 0.009) {
        throw new Error(`Payment exceeds the latest invoice balance of ₹${currentBalance.toFixed(2)}.`);
      }

      const newPaid = roundMoney((Number(currentInvoice.amountPaid) || 0) + appliedAmount);
      const newBalance = roundMoney(Math.max(0, currentBalance - appliedAmount));
      const newStatus: Invoice['status'] = newBalance <= 0 ? 'paid' : 'partial';

      const customerSnap = customerRef ? await transaction.get(customerRef) : null;

      // All reads finish before writes: invoice and customer ledger settle atomically.
      transaction.update(invoiceRef, {
        amountPaid: newPaid,
        balanceDue: newBalance,
        status: newStatus,
        updatedAt: now,
      });

      if (customerRef && customerSnap) {
        if (!customerSnap.exists()) throw new Error('Customer record no longer exists. Refresh and try again.');
        const customerData = customerSnap.data() as Customer;
        const nextOut = roundMoney(Math.max(0, (Number(customerData.outstandingBalance) || 0) - appliedAmount));
        const ledger = [
          {
            id: makeId('led'),
            date: getTodayIST(),
            type: 'payment' as const,
            reference: currentInvoice.invoiceNumber,
            debit: 0,
            credit: appliedAmount,
            balanceAfter: nextOut,
            method,
            note: `Payment collected against ${currentInvoice.invoiceNumber}`,
          },
          ...(customerData.ledger || []),
        ].slice(0, 190);
        transaction.update(customerRef, {
          outstandingBalance: nextOut,
          ledger,
          updatedAt: now,
        });
      }
    });

    await recordAuditLog(
      tenantId,
      actorUid,
      actorName,
      'PAYMENT_COLLECTED',
      invoice.invoiceNumber,
      `Collected ₹${appliedAmount.toFixed(2)} via ${method}`
    );
  } catch (err) {
    if (err instanceof Error && /invoice|payment|balance|customer/i.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/invoices/${invoice.id}`);
  }
}

// --- Purchases ---
export async function createPurchaseWithStockUpdate(
  tenantId: string,
  purchaseInput: Omit<Purchase, 'id' | 'tenantId' | 'createdAt'>,
  _products: Product[],
  supplier: Supplier | undefined,
  actorUid: string,
  actorName: string
): Promise<string> {
  const id = makeId('pur');
  const now = new Date().toISOString();
  const purchaseRef = doc(db, `tenants/${tenantId}/purchases`, id);
  const direction = purchaseInput.type === 'return' ? -1 : 1;
  const stockByProduct = new Map<string, number>();
  for (const item of purchaseInput.items) {
    if (!item.productId) continue;
    stockByProduct.set(
      item.productId,
      addStockDecimal(stockByProduct.get(item.productId) || 0, item.quantity)
    );
  }

  const productRefs = Array.from(stockByProduct.keys()).map((productId) =>
    doc(db, `tenants/${tenantId}/products`, productId)
  );
  const supplierRef = supplier ? doc(db, `tenants/${tenantId}/suppliers`, supplier.id) : null;
  const purchasePayload = stripUndefined({
    ...purchaseInput,
    tenantId,
    createdAt: now,
  });

  try {
    await runTransaction(db, async (transaction) => {
      const productSnaps = await Promise.all(productRefs.map((productRef) => transaction.get(productRef)));
      const supplierSnap = supplierRef ? await transaction.get(supplierRef) : null;

      // Purchase record, stock movements, inventory and supplier ledger commit together.
      transaction.set(purchaseRef, purchasePayload);

      let productIndex = 0;
      for (const [productId, quantity] of stockByProduct) {
        const productRef = productRefs[productIndex];
        const productSnap = productSnaps[productIndex];
        productIndex += 1;
        if (!productSnap.exists()) {
          throw new Error(`Product ${productId} is no longer in inventory. Refresh and try again.`);
        }
        const productData = productSnap.data();
        const previousStock = Number.isFinite(Number(productData.currentStock))
          ? Number(productData.currentStock)
          : 0;
        const delta = direction * quantity;
        const nextStock = delta >= 0
          ? addStockDecimal(previousStock, delta)
          : deductStockDecimal(previousStock, Math.abs(delta));
        const movementId = makeId('stk');
        const movementPayload: Omit<StockMovement, 'id'> = {
          tenantId,
          productId,
          productName: String(productData.name || productId),
          type: purchaseInput.type === 'return' ? 'purchase_return' : 'purchase',
          quantityDelta: delta,
          unit: (productData.unit || 'pcs') as Product['unit'],
          previousStock,
          newStock: nextStock,
          reference: purchaseInput.purchaseNumber,
          note: `${purchaseInput.type === 'return' ? 'Return to' : 'Purchased from'} ${purchaseInput.supplierName}`,
          createdAt: now,
        };
        transaction.update(productRef, { currentStock: nextStock, updatedAt: now });
        transaction.set(doc(db, `tenants/${tenantId}/stockMovements`, movementId), movementPayload);
      }

      if (supplierRef && supplierSnap) {
        if (!supplierSnap.exists()) throw new Error('Supplier record no longer exists. Refresh and try again.');
        const supplierData = supplierSnap.data() as Supplier;
        const balanceDelta = purchaseInput.type === 'return'
          ? -purchaseInput.grandTotal
          : purchaseInput.balanceDue;
        const newOut = roundMoney(Math.max(0, (Number(supplierData.outstandingBalance) || 0) + balanceDelta));
        const newSupplied = roundMoney(Math.max(
          0,
          (Number(supplierData.totalSupplied) || 0) + direction * purchaseInput.grandTotal
        ));
        const ledger = [
          {
            id: makeId('led'),
            date: purchaseInput.date,
            type: (purchaseInput.type === 'return' ? 'return' : 'purchase') as 'return' | 'purchase',
            reference: purchaseInput.purchaseNumber,
            debit: purchaseInput.type === 'return' ? purchaseInput.grandTotal : purchaseInput.amountPaid,
            credit: purchaseInput.type === 'return' ? 0 : purchaseInput.grandTotal,
            balanceAfter: newOut,
            note: purchaseInput.notes || purchaseInput.type,
          },
          ...(supplierData.ledger || []),
        ].slice(0, 190);
        transaction.update(supplierRef, {
          outstandingBalance: newOut,
          totalSupplied: newSupplied,
          ledger,
          updatedAt: now,
        });
      }
    });

    await recordAuditLog(
      tenantId,
      actorUid,
      actorName,
      purchaseInput.type === 'return' ? 'PURCHASE_RETURN' : 'PURCHASE_CREATED',
      purchaseInput.purchaseNumber,
      `${purchaseInput.supplierName} · ₹${purchaseInput.grandTotal.toFixed(2)}`
    );
    return id;
  } catch (err) {
    if (err instanceof Error && /product|supplier/i.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenantId}/purchases/${id}`);
  }
}

// --- Customers & Suppliers ---
export async function saveCustomer(
  tenantId: string,
  data: Omit<Customer, 'id' | 'tenantId' | 'createdAt' | 'updatedAt'>,
  existingId?: string
): Promise<string> {
  const id = existingId || makeId('cust');
  const now = new Date().toISOString();
  try {
    if (existingId) {
      await updateDoc(doc(db, `tenants/${tenantId}/customers`, id), stripUndefined({ ...data, updatedAt: now }));
    } else {
      await setDoc(doc(db, `tenants/${tenantId}/customers`, id), stripUndefined({
        ...data,
        tenantId,
        createdAt: now,
        updatedAt: now,
      }));
    }
    return id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, `tenants/${tenantId}/customers/${id}`);
  }
}

export async function recordCustomerPayment(
  tenantId: string,
  customer: Customer,
  amount: number,
  method: string,
  note: string,
  actorUid: string,
  actorName: string
): Promise<void> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Enter a payment amount greater than ₹0.');
  }

  const now = new Date().toISOString();
  const appliedAmount = roundMoney(amount);
  const customerRef = doc(db, `tenants/${tenantId}/customers`, customer.id);
  try {
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(customerRef);
      if (!snapshot.exists()) throw new Error('Customer record no longer exists.');
      const current = snapshot.data() as Customer;
      const outstanding = roundMoney(Math.max(0, current.outstandingBalance || 0));
      if (outstanding <= 0) {
        throw new Error('This customer has no outstanding balance to settle.');
      }
      if (appliedAmount > outstanding + 0.009) {
        throw new Error('Receipt cannot exceed the latest customer outstanding balance of ₹' + outstanding.toFixed(2) + '. Refresh the ledger and try again.');
      }
      const nextOut = roundMoney(outstanding - appliedAmount);
      const ledger = [
        {
          id: makeId('led'),
          date: getTodayIST(),
          type: 'payment' as const,
          reference: `RCPT-${Date.now().toString().slice(-5)}`,
          debit: 0,
          credit: appliedAmount,
          balanceAfter: nextOut,
          method,
          note: note || 'Customer payment received',
        },
        ...(current.ledger || []),
      ].slice(0, 190);
      transaction.update(customerRef, {
        outstandingBalance: nextOut,
        ledger,
        updatedAt: now,
      });
    });
    await recordAuditLog(tenantId, actorUid, actorName, 'CUSTOMER_PAYMENT', customer.name, `Received ₹${appliedAmount.toFixed(2)} via ${method}`);
  } catch (err) {
    if (err instanceof Error && /outstanding balance|record no longer exists|payment amount/.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/customers/${customer.id}`);
  }
}

export async function saveSupplier(
  tenantId: string,
  data: Omit<Supplier, 'id' | 'tenantId' | 'createdAt' | 'updatedAt'>,
  existingId?: string
): Promise<string> {
  const id = existingId || makeId('sup');
  const now = new Date().toISOString();
  try {
    if (existingId) {
      await updateDoc(doc(db, `tenants/${tenantId}/suppliers`, id), stripUndefined({ ...data, updatedAt: now }));
    } else {
      await setDoc(doc(db, `tenants/${tenantId}/suppliers`, id), stripUndefined({
        ...data,
        tenantId,
        createdAt: now,
        updatedAt: now,
      }));
    }
    return id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, `tenants/${tenantId}/suppliers/${id}`);
  }
}

export async function recordSupplierPayment(
  tenantId: string,
  supplier: Supplier,
  amount: number,
  method: string,
  note: string,
  actorUid: string,
  actorName: string
): Promise<void> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Enter a payment amount greater than ₹0.');
  }

  const now = new Date().toISOString();
  const appliedAmount = roundMoney(amount);
  const supplierRef = doc(db, `tenants/${tenantId}/suppliers`, supplier.id);
  try {
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(supplierRef);
      if (!snapshot.exists()) throw new Error('Supplier record no longer exists.');
      const current = snapshot.data() as Supplier;
      const outstanding = roundMoney(Math.max(0, current.outstandingBalance || 0));
      if (outstanding <= 0) {
        throw new Error('This supplier has no payable balance to settle.');
      }
      if (appliedAmount > outstanding + 0.009) {
        throw new Error('Payout cannot exceed the latest supplier payable balance of ₹' + outstanding.toFixed(2) + '. Refresh the ledger and try again.');
      }
      const nextOut = roundMoney(outstanding - appliedAmount);
      const ledger = [
        {
          id: makeId('led'),
          date: getTodayIST(),
          type: 'payment' as const,
          reference: `PAY-${Date.now().toString().slice(-5)}`,
          debit: appliedAmount,
          credit: 0,
          balanceAfter: nextOut,
          method,
          note: note || 'Supplier payment sent',
        },
        ...(current.ledger || []),
      ].slice(0, 190);
      transaction.update(supplierRef, {
        outstandingBalance: nextOut,
        ledger,
        updatedAt: now,
      });
    });
    await recordAuditLog(tenantId, actorUid, actorName, 'SUPPLIER_PAYMENT', supplier.name, `Paid ₹${appliedAmount.toFixed(2)} via ${method}`);
  } catch (err) {
    if (err instanceof Error && /outstanding balance|payable balance|record no longer exists|payment amount/.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/suppliers/${supplier.id}`);
  }
}

// --- Expenses ---
export async function saveExpense(
  tenantId: string,
  data: Omit<Expense, 'id' | 'tenantId' | 'createdAt'>,
  actorUid: string,
  actorName: string
): Promise<string> {
  const id = makeId('exp');
  const now = new Date().toISOString();
  try {
    await setDoc(doc(db, `tenants/${tenantId}/expenses`, id), stripUndefined({
      ...data,
      tenantId,
      createdAt: now,
    }));
    await recordAuditLog(tenantId, actorUid, actorName, 'EXPENSE_ADDED', data.category, `₹${data.amount.toFixed(2)} — ${data.description}`);
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenantId}/expenses/${id}`);
  }
}

export async function deleteExpenseDoc(tenantId: string, id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, `tenants/${tenantId}/expenses`, id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `tenants/${tenantId}/expenses/${id}`);
  }
}

// --- Staff & Roles ---
export async function createStaffAccount(
  tenant: Pick<Tenant, 'id' | 'shopCode'>,
  staff: Omit<StaffMember, 'id' | 'tenantId' | 'createdAt'>,
  password: string
): Promise<string> {
  if (!tenant.shopCode) throw new Error('This shop does not have a Shop Code yet. Reopen the workspace and try again.');
  const { uid, authEmail, staffCode } = await provisionStaffAuthUser(
    tenant.shopCode,
    staff.staffCode || '',
    password,
    staff.name
  );
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.set(doc(db, `tenants/${tenant.id}/staff`, uid), stripUndefined({
    ...staff,
    staffCode,
    email: staff.email || authEmail,
    uid,
    tenantId: tenant.id,
    createdAt: now,
  }));
  batch.set(doc(db, 'userDirectory', uid), {
    uid,
    email: authEmail,
    displayName: staff.name.slice(0, 120),
    tenantId: tenant.id,
    role: staff.role,
    active: staff.active,
    createdAt: now,
    updatedAt: now,
  });
  try {
    await batch.commit();
    return uid;
  } catch (err) {
    await rollbackProvisionedStaffAuthUser(tenant.shopCode, staff.staffCode || '', password).catch(() => undefined);
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenant.id}/staff/${uid}`);
  }
}

export async function saveStaffMember(
  tenantId: string,
  staff: Omit<StaffMember, 'id' | 'tenantId' | 'createdAt'>,
  existingId?: string
): Promise<string> {
  const id = existingId || makeId('stf');
  const now = new Date().toISOString();
  try {
    if (existingId) {
      await updateDoc(doc(db, `tenants/${tenantId}/staff`, id), stripUndefined({
        name: staff.name,
        email: staff.email,
        phone: staff.phone,
        role: staff.role,
        active: staff.active,
        permissions: staff.permissions,
        staffCode: staff.staffCode || '',
      }));
      if (staff.uid) {
        await updateDoc(doc(db, 'userDirectory', staff.uid), {
          role: staff.role,
          active: staff.active,
          updatedAt: new Date().toISOString(),
        });
      }
    } else {
      await setDoc(doc(db, `tenants/${tenantId}/staff`, id), stripUndefined({
        ...staff,
        tenantId,
        createdAt: now,
      }));
    }
    return id;
  } catch (err) {
    handleFirestoreError(err, existingId ? OperationType.UPDATE : OperationType.CREATE, `tenants/${tenantId}/staff/${id}`);
  }
}

export async function deleteStaffMember(tenantId: string, staffId: string): Promise<void> {
  try {
    // Deactivate instead of deleting the Auth identity; this allows safe reactivation
    // and prevents a removed staff login from entering the tenant.
    await updateDoc(doc(db, `tenants/${tenantId}/staff`, staffId), { active: false });
    await updateDoc(doc(db, 'userDirectory', staffId), {
      active: false,
      updatedAt: new Date().toISOString(),
    }).catch(() => undefined);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/staff/${staffId}`);
  }
}

export async function saveCustomRoles(
  tenantId: string,
  roles: RoleDefinition[],
  actorUid: string,
  actorName: string
): Promise<void> {
  const safeRoles = roles.map((role) => role.id === 'owner'
    ? { ...role, permissions: SYSTEM_DEFAULT_ROLES[0].permissions }
    : role);
  const staffSnapshot = await getDocs(collection(db, `tenants/${tenantId}/staff`));
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  const fallbackStaffRole = safeRoles.find((role) => role.id === 'cashier') || safeRoles.find((role) => role.id !== 'owner');
  for (const staffDoc of staffSnapshot.docs) {
    const staffRole = safeRoles.find((role) => role.id === staffDoc.data().role) || fallbackStaffRole;
    if (staffRole) {
      batch.update(staffDoc.ref, { role: staffRole.id, permissions: staffRole.permissions });
      if (staffDoc.data().uid && staffRole.id !== 'owner') {
        batch.update(doc(db, 'userDirectory', staffDoc.data().uid), {
          role: staffRole.id,
          updatedAt: now,
        });
      }
    }
  }
  batch.update(doc(db, 'tenants', tenantId), { customRoles: safeRoles, updatedAt: now });
  await batch.commit();
  await recordAuditLog(tenantId, actorUid, actorName, 'ROLES_UPDATED', 'RBAC Policy', `Updated ${safeRoles.length} role definitions and synchronised staff permissions`);
}

// --- Offline Outbox Synchronization ---
export async function syncOfflineOutbox(tenantId: string): Promise<{ synced: number; failed: number }> {
  const items = await getOfflineOutbox(tenantId);
  let synced = 0;
  let failed = 0;

  for (const item of items) {
    try {
      if (
        item.collection === 'products' &&
        typeof item.stockDelta === 'number' &&
        Number.isFinite(item.stockDelta) &&
        item.stockType &&
        item.movementId
      ) {
        const productRef = doc(db, `tenants/${tenantId}/products`, item.docId);
        const movementRef = doc(db, `tenants/${tenantId}/stockMovements`, item.movementId);
        const syncedAt = new Date().toISOString();
        await runTransaction(db, async (transaction) => {
          const [productSnap, movementSnap] = await Promise.all([
            transaction.get(productRef),
            transaction.get(movementRef),
          ]);
          if (movementSnap.exists()) return; // Already applied; safe to retry.
          if (!productSnap.exists()) throw new Error(`Product ${item.docId} is missing; stock adjustment remains queued.`);

          const productData = productSnap.data();
          const previousStock = Number.isFinite(Number(productData.currentStock))
            ? Number(productData.currentStock)
            : 0;
          const delta = item.stockDelta as number;
          const nextStock = delta >= 0
            ? addStockDecimal(previousStock, delta)
            : deductStockDecimal(previousStock, Math.abs(delta));
          const movementPayload: Omit<StockMovement, 'id'> = {
            tenantId,
            productId: item.docId,
            productName: String(productData.name || item.docId),
            type: item.stockType as StockMovement['type'],
            quantityDelta: delta,
            unit: (productData.unit || 'pcs') as Product['unit'],
            previousStock,
            newStock: nextStock,
            reference: item.stockReference || '',
            note: (item.stockNote || 'Offline stock adjustment').slice(0, 300),
            createdAt: item.createdAt || syncedAt,
          };
          transaction.update(productRef, { currentStock: nextStock, updatedAt: syncedAt });
          transaction.set(movementRef, movementPayload);
        });
        await removeOfflineSyncItem(item.id);
        synced += 1;
        continue;
      }

      const targetDoc = doc(db, `tenants/${tenantId}/${item.collection}`, item.docId);
      const cleanPayload = stripUndefined(item.payload);
      if (item.operation === 'set') {
        await setDoc(targetDoc, cleanPayload, { merge: true });
      } else {
        await updateDoc(targetDoc, cleanPayload);
      }

      // Offline POS invoices are stored locally first. When they reach Firestore,
      // reconcile the customer credit ledger in a transaction. A deterministic
      // ledger ID makes this safe to retry if the app closes mid-sync.
      if (item.collection === 'invoices' && item.operation === 'set') {
        const invoice = cleanPayload as unknown as Invoice;
        if (invoice.customerId && invoice.offlineCreated && invoice.status !== 'held' && invoice.status !== 'cancelled') {
          const customerRef = doc(db, `tenants/${tenantId}/customers`, invoice.customerId);
          await runTransaction(db, async (transaction) => {
            const customerSnap = await transaction.get(customerRef);
            if (!customerSnap.exists()) {
              throw new Error(`Customer ${invoice.customerId} is missing; keeping invoice in the offline sync queue until the customer record is available.`);
            }
            const customer = customerSnap.data() as Customer;
            const customerUpdate = buildOfflineInvoiceCustomerUpdate(
              invoice,
              customer,
              item.docId,
              new Date().toISOString()
            );
            if (customerUpdate) transaction.update(customerRef, customerUpdate);
          });
        }
      }

      await removeOfflineSyncItem(item.id);
      synced += 1;
    } catch (err) {
      failed += 1;
      await updateOfflineSyncRetry(item.id, err instanceof Error ? err.message : 'Sync failed');
    }
  }
  return { synced, failed };
}

// --- Super Admin Operations ---
export async function superAdminCreateTenant(input: {
  businessName: string;
  businessType: string;
  clientUserId: string;
  password: string;
  contactEmail?: string;
  phone: string;
  gstin: string;
  address: string;
  state: string;
  planType: PlanType;
  planStatus: PlanStatus;
  monthlyFee: number;
  subscriptionEndsAt: string;
}): Promise<{ tenantId: string; uid: string; clientUserId: string; authEmail: string }> {
  // Reserve a code by checking existing tenant records before creating the Auth identity.
  const shopCode = await makeUniqueShopCode();
  // 1. Provision real Firebase Auth credentials via secondary app (Super Admin stays signed in; password never saved to Firestore)
  const { uid, authEmail, clientUserId } = await provisionClientAuthUser(
    input.clientUserId,
    input.password,
    input.businessName
  );

  const tenantId = makeId('shop');
  const now = new Date().toISOString();
  const displayEmail = input.contactEmail?.trim() || authEmail;
  const payload = stripUndefined({
    ownerId: uid,
    ownerEmail: authEmail,
    clientUserId,
    businessName: input.businessName.trim(),
    shopCode,
    businessType: input.businessType || 'Supermarket',
    gstin: input.gstin || '',
    phone: input.phone || '',
    email: displayEmail,
    address: input.address || '',
    state: input.state || 'Karnataka',
    upiId: '',
    upiMerchantName: input.businessName.trim(),
    planType: input.planType,
    planStatus: input.planStatus,
    monthlyFee: input.monthlyFee,
    subscriptionEndsAt: input.subscriptionEndsAt,
    subscriptionExpiryAt: toSubscriptionExpiryDate(input.subscriptionEndsAt),
    invoicePrefix: 'BBP',
    invoiceCounter: 1001,
    features: DEFAULT_TENANT_FEATURES,
    receiptConfig: DEFAULT_RECEIPT_CONFIG,
    printerConfig: DEFAULT_THERMAL_PRINTER_CONFIG,
    scaleConfig: DEFAULT_SCALE_CONFIG,
    barcodeScaleRules: DEFAULT_BARCODE_SCALE_RULES,
    regionalConfig: DEFAULT_REGIONAL_CONFIG,
    customRoles: SYSTEM_DEFAULT_ROLES,
    createdAt: now,
    updatedAt: now,
  });

  try {
    await setDoc(doc(db, 'tenants', tenantId), payload);
    await setDoc(
      doc(db, 'userDirectory', uid),
      stripUndefined({
        uid,
        email: authEmail,
        clientUserId,
        displayName: input.businessName.trim().slice(0, 120),
        tenantId,
        role: 'owner',
        createdAt: now,
        updatedAt: now,
      })
    );
    const ownerRole = SYSTEM_DEFAULT_ROLES[0];
    await setDoc(
      doc(db, `tenants/${tenantId}/staff`, uid),
      stripUndefined({
        tenantId,
        uid,
        name: input.businessName.trim().slice(0, 120),
        email: displayEmail,
        phone: input.phone || '',
        role: 'owner',
        active: true,
        permissions: ownerRole.permissions,
        createdAt: now,
      })
    );
    // Client workspaces start empty; the owner imports or creates their own catalogue.
    return { tenantId, uid, clientUserId, authEmail };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenantId}`);
  }
}

export async function superAdminUpdateTenant(
  tenantId: string,
  patch: Partial<Tenant>
): Promise<void> {
  const safePatch: Partial<Tenant> = { ...patch };
  if (typeof safePatch.subscriptionEndsAt === 'string' && !safePatch.subscriptionExpiryAt) {
    safePatch.subscriptionExpiryAt = toSubscriptionExpiryDate(safePatch.subscriptionEndsAt);
  }
  const clean: Record<string, unknown> = stripUndefined({ ...safePatch, updatedAt: new Date().toISOString() });
  delete clean.id;
  try {
    await updateDoc(doc(db, 'tenants', tenantId), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}`);
  }
}

export async function superAdminDeleteTenant(tenantId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'tenants', tenantId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `tenants/${tenantId}`);
  }
}

export async function superAdminRecordPaymentAndRenew(input: {
  tenantId: string;
  businessName: string;
  planType: PlanType;
  amount: number;
  paymentMethod: string;
  reference: string;
  date: string;
  days: number;
}): Promise<{ paymentId: string; subscriptionEndsAt: string }> {
  if (!Number.isFinite(input.amount) || input.amount < 0 || !Number.isSafeInteger(input.days) || input.days < 1) {
    throw new Error('Enter a valid payment amount and subscription duration.');
  }
  const paymentId = makeId('subpay');
  const now = new Date().toISOString();
  const tenantRef = doc(db, 'tenants', input.tenantId);
  const paymentRef = doc(db, 'subscriptionPayments', paymentId);

  const subscriptionEndsAt = await runTransaction(db, async (transaction) => {
    const tenantSnap = await transaction.get(tenantRef);
    if (!tenantSnap.exists()) throw new Error('Client account was not found.');
    const data = tenantSnap.data();
    const storedExpiry = data.subscriptionExpiryAt?.toDate
      ? data.subscriptionExpiryAt.toDate()
      : data.subscriptionExpiryAt instanceof Date
        ? data.subscriptionExpiryAt
        : data.subscriptionEndsAt
          ? toSubscriptionExpiryDate(String(data.subscriptionEndsAt))
          : new Date();
    const baseMs = Math.max(Date.now(), storedExpiry.getTime());
    const adjustedMs = baseMs + input.days * 86400000;
    const nextDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(adjustedMs));
    const nextExpiry = toSubscriptionExpiryDate(nextDate);

    transaction.set(paymentRef, stripUndefined({
      tenantId: input.tenantId,
      businessName: input.businessName,
      planType: input.planType,
      amount: input.amount,
      paymentMethod: input.paymentMethod,
      reference: input.reference,
      date: input.date,
      createdAt: now,
    }));
    transaction.update(tenantRef, {
      planType: input.planType,
      monthlyFee: input.amount,
      planStatus: 'active',
      subscriptionEndsAt: nextDate,
      subscriptionExpiryAt: nextExpiry,
      updatedAt: now,
    });
    return nextDate;
  });

  return { paymentId, subscriptionEndsAt };
}

export async function superAdminRecordPayment(
  payment: Omit<SubscriptionPayment, 'id' | 'createdAt'>
): Promise<string> {
  const id = makeId('subpay');
  const now = new Date().toISOString();
  try {
    await setDoc(doc(db, 'subscriptionPayments', id), stripUndefined({
      ...payment,
      createdAt: now,
    }));
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `subscriptionPayments/${id}`);
  }
}
