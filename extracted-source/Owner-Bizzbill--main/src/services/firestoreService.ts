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
  provisionStaffAuthUser,
  provisionClientAuthUser,
  normalizeShopCode,
} from '../lib/firebase';
import { addCalendarDays, addStockDecimal, deductStockDecimal, getTodayIST, roundMoney } from '../engines/financial';
import {
  buildOfflineInvoiceCustomerUpdate,
  enqueueOfflineSync,
  enqueueOfflineSyncBatch,
  getOfflineOutbox,
  removeOfflineSyncItem,
  updateOfflineSyncRetry,
  type OfflineSyncItem,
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
  type RolePermissions,
  type StaffMember,
  type StockMovement,
  type SubscriptionPayment,
  type Supplier,
  type Tenant,
} from '../types';

function subscriptionExpiryTimestamp(date: string): Date {
  return new Date(`${date}T23:59:59.999+05:30`);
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
      if (typeof dirData.tenantId !== 'string' || !dirData.tenantId) {
        return { tenant: null, role: 'none' };
      }
      // Check the caller's UID-keyed staff record first. This read is
      // intentionally allowed for the record owner even when inactive, so
      // revoked staff are rejected cleanly before attempting tenant access.
      const staffSnap = await getDoc(doc(db, `tenants/${dirData.tenantId}/staff`, uid));
      if (!staffSnap.exists()) {
        return { tenant: null, role: 'none' };
      }
      const staffData = staffSnap.data();
      if (
        staffData.uid !== uid ||
        staffData.tenantId !== dirData.tenantId ||
        staffData.active !== true ||
        typeof staffData.role !== 'string' ||
        !staffData.role
      ) {
        return { tenant: null, role: 'none' };
      }

      const tenantSnap = await getDoc(doc(db, 'tenants', dirData.tenantId));
      if (!tenantSnap.exists()) {
        return { tenant: null, role: 'none' };
      }
      const tenant = normalizeTenant(tenantSnap.id, tenantSnap.data());

      // The actual tenant owner is authoritative; never trust a directory
      // role string to grant owner access.
      if (tenant.ownerId === uid) {
        return { tenant, role: 'owner' };
      }
      return { tenant, role: staffData.role };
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
      const tenant = normalizeTenant(first.id, first.data());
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
  const trialEnd = addCalendarDays(getTodayIST(), 14);
  const tenantId = makeId('shop');
  const businessName = displayName ? `${displayName}'s Mart` : 'My Retail Mart';

  const newTenantData = {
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
    subscriptionEndsAtTimestamp: subscriptionExpiryTimestamp(trialEnd),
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
    // Create the tenant, owner directory entry, and UID-keyed owner staff
    // record together. Bootstrap can never observe a half-provisioned owner.
    const ownerRole = SYSTEM_DEFAULT_ROLES[0];
    const batch = writeBatch(db);
    batch.set(doc(db, 'tenants', tenantId), newTenantData);
    batch.set(doc(db, 'userDirectory', uid), {
      uid,
      email,
      displayName: displayName || email.split('@')[0],
      tenantId,
      role: 'owner',
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(db, `tenants/${tenantId}/staff`, uid), {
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
    await batch.commit();

    // Start with a clean workspace: no demo products, customers, or suppliers are inserted.
    await recordAuditLog(tenantId, uid, displayName || email, 'TENANT_CREATED', businessName, 'Initialized shop workspace with default GST, scale, and receipt configuration.');
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenantId}`);
  }

  return { tenant: { id: tenantId, ...newTenantData }, role: 'owner' };
}

export function normalizeTenant(id: string, raw: Record<string, any>): Tenant {
  const mergedReceipt = { ...DEFAULT_RECEIPT_CONFIG, ...(raw.receiptConfig || {}) };
  const savedRoles = Array.isArray(raw.customRoles) && raw.customRoles.length > 0
    ? raw.customRoles
    : [];
  // Add newly introduced system roles to existing shops without overwriting
  // any role definitions or permissions that the shop has already customized.
  const mergedRoles = [
    ...SYSTEM_DEFAULT_ROLES.map((defaultRole) => {
      const savedRole = savedRoles.find((role: RoleDefinition) => role.id === defaultRole.id);
      return savedRole
        ? { ...defaultRole, ...savedRole, permissions: { ...defaultRole.permissions, ...(savedRole.permissions || {}) } }
        : defaultRole;
    }),
    ...savedRoles.filter(
      (savedRole: RoleDefinition) => !SYSTEM_DEFAULT_ROLES.some((defaultRole) => defaultRole.id === savedRole.id)
    ),
  ];
  return {
    id,
    ownerId: raw.ownerId || '',
    ownerEmail: raw.ownerEmail || '',
    clientUserId: raw.clientUserId || undefined,
    businessName: raw.businessName || 'My Retail Store',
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
    subscriptionEndsAtTimestamp: raw.subscriptionEndsAtTimestamp || undefined,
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
    customRoles: mergedRoles,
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
    const productRef = doc(db, `tenants/${tenantId}/products`, productId);
    const productSnap = await getDoc(productRef);
    if (!productSnap.exists()) return;

    const stock = productSnap.data().currentStock;
    if (typeof stock !== 'number' || stock !== 0) {
      throw new Error('This product still has stock. Adjust its stock to exactly zero before deleting it.');
    }

    const pending = await getOfflineOutbox(tenantId);
    const hasPendingProductWork = pending.some((item) => {
      const payload = item.payload as Record<string, unknown>;
      if (payload?.productId === productId) return true;
      const items = payload?.items;
      return Array.isArray(items) && items.some((line) =>
        Boolean(line && typeof line === 'object' && (line as Record<string, unknown>).productId === productId)
      );
    });
    if (hasPendingProductWork) {
      throw new Error('This product has pending offline sales or stock changes. Sync them before deleting the product.');
    }

    await deleteDoc(productRef);
  } catch (err) {
    if (err instanceof Error && /still has stock|pending offline/.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function adjustProductStock(
  tenantId: string,
  product: Product,
  delta: number,
  type: StockMovement['type'],
  reference: string,
  note: string,
  movementId: string = makeId('stk')
): Promise<number> {
  if (!Number.isFinite(delta) || delta === 0) throw new Error('Stock adjustment must be a non-zero valid quantity.');
  const now = new Date().toISOString();
  const moveId = String(movementId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  if (!moveId) throw new Error('A valid stock adjustment reference is required.');
  const movementRef = doc(db, `tenants/${tenantId}/stockMovements`, moveId);
  const productRef = doc(db, `tenants/${tenantId}/products`, product.id);
  const movementPayload: Omit<StockMovement, 'id'> = {
    tenantId, productId: product.id, productName: product.name, type,
    quantityDelta: delta, unit: product.unit,
    previousStock: product.currentStock,
    newStock: delta >= 0 ? addStockDecimal(product.currentStock, delta) : deductStockDecimal(product.currentStock, Math.abs(delta)),
    reference, note: note.slice(0, 300), createdAt: now,
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    // Store a signed delta, never an absolute stock snapshot.
    await enqueueOfflineSync({
      id: moveId, tenantId, collection: 'stockMovements', docId: moveId,
      operation: 'stockDelta',
      payload: movementPayload as Record<string, unknown>,
      createdAt: now, retries: 0,
    });
    return movementPayload.newStock ?? product.currentStock;
  }

  try {
    return await runTransaction(db, async (transaction) => {
      const movementSnap = await transaction.get(movementRef);
      if (movementSnap.exists()) return (movementSnap.data() as StockMovement).newStock ?? product.currentStock;
      const productSnap = await transaction.get(productRef);
      if (!productSnap.exists()) throw new Error('Product no longer exists. Refresh inventory and try again.');
      const current = productSnap.data() as Product;
      const nextStock = delta >= 0 ? addStockDecimal(current.currentStock, delta) : deductStockDecimal(current.currentStock, Math.abs(delta));
      transaction.update(productRef, { currentStock: nextStock, updatedAt: now });
      transaction.set(movementRef, { ...movementPayload, previousStock: current.currentStock, newStock: nextStock });
      return nextStock;
    });
  } catch (err) {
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
  // The idempotency key is also the stable document identity. Retrying the same
  // checkout cannot create a second invoice or deduct stock twice.
  const safeKey = String(invoiceInput.idempotencyKey || makeId('idem')).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const id = `inv_${safeKey}`;
  const now = new Date().toISOString();
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;

  if (isOffline) {
    const offlineInvoice: Invoice = {
      ...invoiceInput,
      // Persist the normalized key even when the caller omitted one. The
      // outbox uses this as its IndexedDB primary key and retry identity.
      idempotencyKey: safeKey,
      // Offline devices cannot reserve the shared sequential counter. Use a
      // visibly marked unique temporary number rather than risk duplicate bills.
      invoiceNumber: `${tenant.invoicePrefix}-OFF-${Date.now().toString(36).toUpperCase()}-${safeKey.slice(-6).toUpperCase()}`,
      id,
      createdAt: now,
      updatedAt: now,
      offlineCreated: true,
    };
    const { id: _offlineId, ...offlineData } = offlineInvoice;
    const outboxItems: OfflineSyncItem[] = [{
      id: offlineInvoice.idempotencyKey,
      tenantId: tenant.id,
      collection: 'invoices' as const,
      docId: id,
      operation: 'set' as const,
      payload: stripUndefined(offlineData),
      createdAt: now,
      retries: 0,
    }];

    // Queue immutable stock deltas. The server applies each event against
    // the latest stock in a transaction when this device reconnects.
    if (offlineInvoice.status !== 'held') {
      const quantities = new Map<string, number>();
      for (const item of offlineInvoice.items) {
        quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.baseQty);
      }
      for (const [productId, soldQty] of quantities) {
        const product = products.find((candidate) => candidate.id === productId);
        if (!product) throw new Error(`Product ${productId} is missing from the offline inventory cache. Refresh inventory before billing.`);
        const movementId = `off_sale_${safeKey.slice(0, 72)}_${productId.slice(0, 40)}`;
        outboxItems.push({
          id: movementId, tenantId: tenant.id, collection: 'stockMovements',
          docId: movementId, operation: 'stockDelta',
          payload: {
            tenantId: tenant.id, productId, productName: product.name,
            invoiceId: id,
            type: 'sale', quantityDelta: -soldQty, unit: product.unit,
            reference: offlineInvoice.invoiceNumber, note: 'Offline POS sale', createdAt: now,
          },
          createdAt: now, retries: 0,
        });
      }
    }

    await enqueueOfflineSyncBatch(outboxItems);
    return offlineInvoice;
  }

  const tenantRef = doc(db, 'tenants', tenant.id);
  const invoiceRef = doc(db, `tenants/${tenant.id}/invoices`, id);
  const customerRef = customer
    ? doc(db, `tenants/${tenant.id}/customers`, customer.id)
    : null;

  // Aggregate repeated product lines so each product is read and updated once.
  const quantities = new Map<string, number>();
  for (const item of invoiceInput.items) {
    quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.baseQty);
  }
  const productRefs = Array.from(quantities.keys()).map((productId) =>
    doc(db, `tenants/${tenant.id}/products`, productId)
  );
  const movementRefs = Array.from(quantities.keys()).map((productId) =>
    doc(db, `tenants/${tenant.id}/stockMovements`, `sale_${id}_${productId}`.slice(0, 150))
  );

  let committedInvoice: Invoice;
  let wasAlreadyCreated = false;
  try {
    committedInvoice = await runTransaction(db, async (transaction) => {
      const existingInvoiceSnap = await transaction.get(invoiceRef);
      if (existingInvoiceSnap.exists()) {
        wasAlreadyCreated = true;
        return { ...existingInvoiceSnap.data(), id } as Invoice;
      }

      const tenantSnap = await transaction.get(tenantRef);
      if (!tenantSnap.exists()) throw new Error('Shop settings could not be found. Please reload and try again.');
      const tenantData = tenantSnap.data();
      const invoiceNumber = `${tenantData.invoicePrefix || tenant.invoicePrefix}-${tenantData.invoiceCounter || 1001}`;

      const productSnaps = await Promise.all(productRefs.map((ref) => transaction.get(ref)));
      const customerSnap = customerRef ? await transaction.get(customerRef) : null;

      const fullInvoice: Invoice = {
        ...invoiceInput,
        idempotencyKey: safeKey,
        id,
        invoiceNumber,
        createdAt: now,
        updatedAt: now,
        offlineCreated: false,
      };
      const { id: _ignoreId, ...rawFirestoreData } = fullInvoice;
      const firestoreData = stripUndefined(rawFirestoreData);

      transaction.set(invoiceRef, firestoreData);
      transaction.update(tenantRef, {
        invoiceCounter: (tenantData.invoiceCounter || 1001) + 1,
        updatedAt: now,
      });

      if (fullInvoice.status !== 'held') {
        productSnaps.forEach((productSnap, index) => {
          if (!productSnap.exists()) {
            throw new Error(`Product ${productRefs[index].id} no longer exists. Refresh inventory and try again.`);
          }
          const productData = productSnap.data() as Product;
          const delta = -(quantities.get(productRefs[index].id) || 0);
          const nextStock = deductStockDecimal(productData.currentStock, Math.abs(delta));
          transaction.update(productRefs[index], { currentStock: nextStock, updatedAt: now });
          transaction.set(movementRefs[index], {
            tenantId: tenant.id,
            productId: productRefs[index].id,
            productName: productData.name,
            type: 'sale',
            quantityDelta: delta,
            unit: productData.unit,
            previousStock: productData.currentStock,
            newStock: nextStock,
            reference: invoiceNumber,
            note: 'POS sale',
            createdAt: now,
          });
        });

        if (customerRef && customerSnap?.exists()) {
          const currentCustomer = customerSnap.data() as Customer;
          const newOutstanding = roundMoney(currentCustomer.outstandingBalance + fullInvoice.balanceDue);
          const newTotalPurchases = roundMoney(currentCustomer.totalPurchases + fullInvoice.grandTotal);
          const ledger = [{
            id: `invoice_${id}`,
            date: fullInvoice.date,
            type: 'invoice' as const,
            reference: invoiceNumber,
            debit: fullInvoice.grandTotal,
            credit: fullInvoice.amountPaid,
            balanceAfter: newOutstanding,
            method: fullInvoice.paymentMethod,
            note: fullInvoice.balanceDue > 0 ? 'Credit / Partial Sale' : 'Paid Invoice',
          }, ...(currentCustomer.ledger || [])].slice(0, 190);

          transaction.update(customerRef, {
            outstandingBalance: newOutstanding,
            totalPurchases: newTotalPurchases,
            ledger,
            updatedAt: now,
          });
        } else if (customerRef) {
          throw new Error('Selected customer no longer exists. Refresh customers and try again.');
        }
      }

      return fullInvoice;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenant.id}/invoices/${id}`);
  }

  if (!wasAlreadyCreated) {
    await recordAuditLog(
      tenant.id,
      actorUid,
      committedInvoice.cashierName,
      committedInvoice.status === 'held' ? 'INVOICE_HELD' : 'INVOICE_CREATED',
      committedInvoice.invoiceNumber,
      `Total ₹${committedInvoice.grandTotal.toFixed(2)} (${committedInvoice.paymentMethod.toUpperCase()}) · ${committedInvoice.items.length} items`
    );
  }

  return committedInvoice;
}

export async function cancelInvoiceWithStockRestore(
  tenantId: string,
  invoice: Invoice,
  products: Product[],
  reason: string,
  actorUid: string,
  actorName: string,
  refundMethod = 'cash'
): Promise<void> {
  const now = new Date().toISOString();
  const path = `tenants/${tenantId}/invoices/${invoice.id}`;
  const invoiceRef = doc(db, `tenants/${tenantId}/invoices`, invoice.id);
  const refundId = makeId('refund');
  const refundRef = doc(db, `tenants/${tenantId}/refunds`, refundId);
  let wasAlreadyCancelled = false;
  try {
    await runTransaction(db, async (transaction) => {
      const invoiceSnap = await transaction.get(invoiceRef);
      if (!invoiceSnap.exists()) throw new Error('Invoice was not found.');
      const currentInvoice = { ...invoiceSnap.data(), id: invoice.id } as Invoice;
      if (currentInvoice.status === 'cancelled') { wasAlreadyCancelled = true; return; }

      const paidAmount = roundMoney(Math.max(0, Number(currentInvoice.amountPaid) || 0));
      const safeRefundMethod = String(refundMethod || 'cash').slice(0, 30);
      if (paidAmount > 0 && !['cash', 'upi', 'bank_transfer', 'debit_card', 'credit_card'].includes(safeRefundMethod)) {
        throw new Error('Select the method used to refund the amount already collected before cancelling this invoice.');
      }

      const quantities = new Map<string, number>();
      if (currentInvoice.status !== 'held') {
        for (const item of currentInvoice.items) {
          quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.baseQty);
        }
      }
      const productIds = Array.from(quantities.keys());
      const productRefs = productIds.map((productId) =>
        doc(db, `tenants/${tenantId}/products`, productId)
      );
      const movementRefs = productIds.map((productId) =>
        doc(db, `tenants/${tenantId}/stockMovements`, `cancel_${invoice.id}_${productId}`.slice(0, 150))
      );
      const offlineKey = currentInvoice.id.startsWith('inv_') ? currentInvoice.id.slice(4) : currentInvoice.id;
      const saleMovementRefs = currentInvoice.offlineCreated
        ? productIds.map((productId) =>
            doc(db, `tenants/${tenantId}/stockMovements`, `off_sale_${offlineKey.slice(0, 72)}_${productId.slice(0, 40)}`)
          )
        : [];
      const productSnaps = await Promise.all(productRefs.map((ref) => transaction.get(ref)));
      const saleMovementSnaps = currentInvoice.offlineCreated
        ? await Promise.all(saleMovementRefs.map((ref) => transaction.get(ref)))
        : [];
      const customerRef = currentInvoice.status !== 'held' && currentInvoice.customerId
        ? doc(db, `tenants/${tenantId}/customers`, currentInvoice.customerId)
        : null;
      const customerSnap = customerRef ? await transaction.get(customerRef) : null;
      const existingRefundSnap = paidAmount > 0 ? await transaction.get(refundRef) : null;
      if (paidAmount > 0 && existingRefundSnap?.exists()) {
        throw new Error('A refund record already exists for this invoice. Refresh the invoice before retrying cancellation.');
      }
      if (customerRef && !customerSnap?.exists()) {
        throw new Error('Customer record no longer exists. Refresh customers before cancelling this invoice.');
      }

      const stockUpdates = productSnaps.reduce<Array<{
        product: Product;
        delta: number;
        nextStock: number;
        index: number;
      }>>((updates, snap, index) => {
        if (currentInvoice.offlineCreated && !saleMovementSnaps[index]?.exists()) return updates;
        if (!snap.exists()) throw new Error(`Product ${productRefs[index].id} is missing; cancellation was not applied.`);
        const product = snap.data() as Product;
        const delta = quantities.get(productRefs[index].id) || 0;
        updates.push({
          product,
          delta,
          nextStock: addStockDecimal(product.currentStock, delta),
          index,
        });
        return updates;
      }, []);

      let customerUpdate: Record<string, unknown> | null = null;
      if (customerSnap?.exists()) {
        const currentCustomer = customerSnap.data() as Customer;
        const previousOutstanding = Number(currentCustomer.outstandingBalance) || 0;
        const afterCreditNote = roundMoney(previousOutstanding - currentInvoice.grandTotal);
        const finalOutstanding = roundMoney(Math.max(0, afterCreditNote + paidAmount));
        const creditNote = {
          id: `cancel_${invoice.id}`,
          date: currentInvoice.date,
          type: 'credit_note' as const,
          reference: currentInvoice.invoiceNumber,
          debit: 0,
          credit: currentInvoice.grandTotal,
          balanceAfter: afterCreditNote,
          note: `Cancelled invoice: ${reason.slice(0, 250)}`,
        };
        const refundEntry = paidAmount > 0 ? {
          id: `refund_${invoice.id}`,
          date: currentInvoice.date,
          type: 'refund' as const,
          reference: currentInvoice.invoiceNumber,
          debit: paidAmount,
          credit: 0,
          balanceAfter: finalOutstanding,
          method: safeRefundMethod,
          note: `Refund issued for cancelled invoice ${currentInvoice.invoiceNumber}`,
        } : null;
        customerUpdate = {
          outstandingBalance: finalOutstanding,
          totalPurchases: roundMoney(Math.max(0, (Number(currentCustomer.totalPurchases) || 0) - currentInvoice.grandTotal)),
          ledger: [
            ...(refundEntry ? [refundEntry] : []),
            creditNote,
            ...(currentCustomer.ledger || []).filter((entry) => entry.id !== creditNote.id && entry.id !== refundEntry?.id),
          ].slice(0, 190),
          updatedAt: now,
        };
      }

      // Every read is complete. Invoice cancellation, stock restoration,
      // customer ledger reversal and any cash refund record commit together.
      transaction.update(invoiceRef, {
        status: 'cancelled',
        balanceDue: 0,
        cancelReason: reason.slice(0, 250),
        refundAmount: paidAmount,
        ...(paidAmount > 0 ? { refundMethod: safeRefundMethod } : {}),
        updatedAt: now,
      });
      stockUpdates.forEach(({ product, delta, nextStock, index }) => {
        transaction.update(productRefs[index], { currentStock: nextStock, updatedAt: now });
        transaction.set(movementRefs[index], {
          tenantId,
          productId: productRefs[index].id,
          productName: product.name,
          type: 'sale_cancel',
          quantityDelta: delta,
          unit: product.unit,
          previousStock: product.currentStock,
          newStock: nextStock,
          reference: currentInvoice.invoiceNumber,
          note: `Cancelled invoice: ${reason.slice(0, 250)}`,
          createdAt: now,
        });
      });
      if (customerRef && customerUpdate) transaction.update(customerRef, customerUpdate);
      if (paidAmount > 0) {
        transaction.set(refundRef, {
          tenantId,
          invoiceId: invoice.id,
          invoiceNumber: currentInvoice.invoiceNumber,
          amount: paidAmount,
          method: safeRefundMethod,
          date: getTodayIST(),
          reason: reason.slice(0, 250),
          actorUid,
          actorName: actorName.slice(0, 120),
          createdAt: now,
        });
      }
    });

    if (!wasAlreadyCancelled) await recordAuditLog(
      tenantId,
      actorUid,
      actorName,
      'INVOICE_CANCELLED',
      invoice.invoiceNumber,
      `Cancelled ₹${invoice.grandTotal.toFixed(2)}; refunded ₹${Math.max(0, invoice.amountPaid || 0).toFixed(2)} — Reason: ${reason}`
    );
  } catch (err) {
    if (err instanceof Error && /Select the method|supported refund method|refund record already exists|Customer record no longer exists|Product .* is missing|Invoice was not found/.test(err.message)) {
      throw err;
    }
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function collectInvoicePayment(
  tenantId: string,
  invoice: Invoice,
  amount: number,
  method: string,
  customer: Customer | undefined,
  actorUid: string,
  actorName: string,
  paymentId: string = makeId('payment')
): Promise<void> {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Payment amount must be greater than zero.');
  const safePaymentId = String(paymentId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  if (!safePaymentId) throw new Error('A valid payment reference is required.');
  const safeMethod = String(method || 'other').slice(0, 30);
  const now = new Date().toISOString();
  const paymentDate = getTodayIST();
  const invoiceRef = doc(db, `tenants/${tenantId}/invoices`, invoice.id);
  const paymentRef = doc(db, `tenants/${tenantId}/payments`, safePaymentId);
  // Resolve the customer from the invoice inside the transaction, not
  // from a possibly stale UI snapshot. Payment and customer ledger must agree.
  let collected = 0;
  let wasAlreadyRecorded = false;

  try {
    await runTransaction(db, async (transaction) => {
      // Immutable payment document is the primary idempotency key. Concurrent
      // retries serialize on this document and cannot collect the same payment twice.
      const paymentSnap = await transaction.get(paymentRef);
      if (paymentSnap.exists()) {
        wasAlreadyRecorded = true;
        return;
      }

      const invoiceSnap = await transaction.get(invoiceRef);
      if (!invoiceSnap.exists()) throw new Error('Invoice was not found.');
      const currentInvoice = invoiceSnap.data() as Invoice;
      const legacyPaymentIds = Array.isArray((currentInvoice as any).paymentIds)
        ? (currentInvoice as any).paymentIds as string[]
        : [];

      // Support retries of payments recorded by older app versions.
      if (legacyPaymentIds.includes(safePaymentId)) {
        wasAlreadyRecorded = true;
        return;
      }
      if (currentInvoice.status === 'cancelled' || currentInvoice.status === 'held') {
        throw new Error('Payment cannot be collected for a cancelled or held invoice.');
      }

      const currentBalance = Math.max(0, currentInvoice.balanceDue ?? (currentInvoice.grandTotal - currentInvoice.amountPaid));
      collected = roundMoney(Math.min(amount, currentBalance));
      if (collected <= 0) throw new Error('This invoice has no outstanding balance.');

      const newPaid = roundMoney(currentInvoice.amountPaid + collected);
      const newBalance = roundMoney(Math.max(0, currentInvoice.grandTotal - newPaid));
      const newStatus = newBalance <= 0 ? 'paid' : 'partial';
      const customerId = currentInvoice.customerId || customer?.id || '';
      const customerRef = customerId
        ? doc(db, `tenants/${tenantId}/customers`, customerId)
        : null;
      const customerSnap = customerRef ? await transaction.get(customerRef) : null;

      if (customerRef && !customerSnap?.exists()) {
        throw new Error('Customer record no longer exists. Refresh and try again.');
      }

      // Read operations are complete before any transaction writes.
      transaction.set(paymentRef, {
        tenantId,
        invoiceId: invoice.id,
        invoiceNumber: currentInvoice.invoiceNumber,
        amount: collected,
        method: safeMethod,
        date: paymentDate,
        createdAt: now,
        actorUid,
        actorName: String(actorName || '').slice(0, 120),
      });

      transaction.update(invoiceRef, {
        amountPaid: newPaid,
        balanceDue: newBalance,
        status: newStatus,
        // Keep the bounded legacy list temporarily for compatibility with
        // previously installed clients; the payments subcollection is canonical.
        paymentIds: [...legacyPaymentIds, safePaymentId].slice(-1000),
        updatedAt: now,
      });

      if (customerRef && customerSnap?.exists()) {
        const currentCustomer = customerSnap.data() as Customer;
        const nextOut = roundMoney(Math.max(0, currentCustomer.outstandingBalance - collected));
        const ledger = [{
          id: safePaymentId,
          date: paymentDate,
          type: 'payment' as const,
          reference: currentInvoice.invoiceNumber,
          debit: 0,
          credit: collected,
          balanceAfter: nextOut,
          method: safeMethod,
          note: `Payment collected against ${currentInvoice.invoiceNumber}`,
        }, ...(currentCustomer.ledger || []).filter((entry) => entry.id !== safePaymentId)].slice(0, 190);
        transaction.update(customerRef, {
          outstandingBalance: nextOut,
          ledger,
          updatedAt: now,
        });
      }
    });

    if (!wasAlreadyRecorded && collected > 0) {
      await recordAuditLog(
        tenantId,
        actorUid,
        actorName,
        'PAYMENT_COLLECTED',
        invoice.invoiceNumber,
        `Collected ₹${collected.toFixed(2)} via ${safeMethod}`
      );
    }
  } catch (err) {
    if (err instanceof Error && /Payment amount|valid payment reference|Payment cannot be collected|outstanding balance|Customer record no longer exists|Invoice was not found/.test(err.message)) {
      throw err;
    }
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/invoices/${invoice.id}`);
  }
}

// --- Purchases ---
export async function createPurchaseWithStockUpdate(
  tenantId: string,
  purchaseInput: Omit<Purchase, 'id' | 'tenantId' | 'createdAt'>,
  products: Product[],
  supplier: Supplier | undefined,
  actorUid: string,
  actorName: string
): Promise<string> {
  const safePurchaseNumber = String(purchaseInput.purchaseNumber || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
  if (!safePurchaseNumber) throw new Error('A valid purchase reference is required.');
  if (String(purchaseInput.purchaseNumber || '').length > 40) {
    throw new Error('Purchase reference cannot exceed 40 characters.');
  }
  const id = `pur_${safePurchaseNumber}`;
  const now = new Date().toISOString();
  const purchaseRef = doc(db, `tenants/${tenantId}/purchases`, id);
  const supplierRef = supplier
    ? doc(db, `tenants/${tenantId}/suppliers`, supplier.id)
    : null;

  // Aggregate repeated product lines before entering the transaction. Every
  // stock change, movement, purchase record and supplier ledger update is
  // committed atomically or not at all.
  const quantities = new Map<string, number>();
  for (const item of purchaseInput.items || []) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new Error('Purchase quantities must be greater than zero.');
    }
    quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.quantity);
  }
  if (quantities.size === 0) throw new Error('Add at least one valid purchase item.');

  const productEntries = Array.from(quantities.entries());
  const productRefs = productEntries.map(([productId]) =>
    doc(db, `tenants/${tenantId}/products`, productId)
  );
  const movementRefs = productEntries.map(([productId]) =>
    doc(db, `tenants/${tenantId}/stockMovements`, `purchase_${id}_${productId}`.slice(0, 128))
  );
  const direction = purchaseInput.type === 'return' ? -1 : 1;
  const purchasePayload = stripUndefined({
    ...purchaseInput,
    tenantId,
    createdAt: now,
  });

  let wasAlreadyRecorded = false;
  try {
    await runTransaction(db, async (transaction) => {
      const existingPurchase = await transaction.get(purchaseRef);
      if (existingPurchase.exists()) { wasAlreadyRecorded = true; return; }

      const productSnaps = await Promise.all(productRefs.map((ref) => transaction.get(ref)));
      const supplierSnap = supplierRef ? await transaction.get(supplierRef) : null;

      if (supplierRef && !supplierSnap?.exists()) {
        throw new Error('Supplier record no longer exists. Refresh suppliers and try again.');
      }

      const stockUpdates = productSnaps.map((snap, index) => {
        if (!snap.exists()) {
          throw new Error(`Product ${productRefs[index].id} no longer exists. Refresh inventory and try again.`);
        }
        const product = snap.data() as Product;
        const delta = direction * (quantities.get(productRefs[index].id) || 0);
        const nextStock = delta >= 0
          ? addStockDecimal(product.currentStock, delta)
          : deductStockDecimal(product.currentStock, Math.abs(delta));
        return { product, delta, nextStock, index };
      });

      let supplierUpdate: Record<string, unknown> | null = null;
      if (supplierSnap?.exists()) {
        const currentSupplier = supplierSnap.data() as Supplier;
        const balanceDelta = purchaseInput.type === 'return'
          ? -purchaseInput.grandTotal
          : purchaseInput.balanceDue;
        const currentOutstanding = Number.isFinite(Number(currentSupplier.outstandingBalance))
          ? Number(currentSupplier.outstandingBalance)
          : 0;
        const currentSupplied = Number.isFinite(Number(currentSupplier.totalSupplied))
          ? Number(currentSupplier.totalSupplied)
          : 0;
        const nextOutstanding = roundMoney(Math.max(0, currentOutstanding + balanceDelta));
        const nextSupplied = roundMoney(
          Math.max(0, currentSupplied + direction * purchaseInput.grandTotal)
        );
        const ledgerEntry = {
          id: `purchase_${id}`,
          date: purchaseInput.date,
          type: (purchaseInput.type === 'return' ? 'return' : 'purchase') as 'return' | 'purchase',
          reference: purchaseInput.purchaseNumber,
          debit: purchaseInput.type === 'return' ? purchaseInput.grandTotal : purchaseInput.amountPaid,
          credit: purchaseInput.type === 'return' ? 0 : purchaseInput.grandTotal,
          balanceAfter: nextOutstanding,
          note: purchaseInput.notes || purchaseInput.type,
        };
        supplierUpdate = {
          outstandingBalance: nextOutstanding,
          totalSupplied: nextSupplied,
          ledger: [ledgerEntry, ...(currentSupplier.ledger || []).filter((entry) => entry.id !== ledgerEntry.id)].slice(0, 190),
          updatedAt: now,
        };
      }

      // All reads are complete. Apply the entire business operation together.
      transaction.set(purchaseRef, purchasePayload);
      stockUpdates.forEach(({ product, delta, nextStock, index }) => {
        transaction.update(productRefs[index], { currentStock: nextStock, updatedAt: now });
        transaction.set(movementRefs[index], {
          tenantId,
          productId: productRefs[index].id,
          productName: product.name,
          type: purchaseInput.type === 'return' ? 'purchase_return' : 'purchase',
          quantityDelta: delta,
          unit: product.unit,
          previousStock: product.currentStock,
          newStock: nextStock,
          reference: purchaseInput.purchaseNumber,
          note: `${purchaseInput.type === 'return' ? 'Returned to' : 'Purchased from'} ${purchaseInput.supplierName}`,
          createdAt: now,
        });
      });
      if (supplierRef && supplierUpdate) transaction.update(supplierRef, supplierUpdate);
    });

    if (!wasAlreadyRecorded) await recordAuditLog(
      tenantId,
      actorUid,
      actorName,
      purchaseInput.type === 'return' ? 'PURCHASE_RETURN' : 'PURCHASE_CREATED',
      purchaseInput.purchaseNumber,
      `${purchaseInput.supplierName} · ₹${purchaseInput.grandTotal.toFixed(2)}`
    );
    return id;
  } catch (err) {
    if (err instanceof Error && /quantities|at least one valid|Supplier record|Product .* no longer exists/.test(err.message)) {
      throw err;
    }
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
  actorName: string,
  paymentRequestId = makeId('rcpt')
): Promise<void> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Enter a payment amount greater than ₹0.');
  }

  const now = new Date().toISOString();
  const appliedAmount = roundMoney(amount);
  const paymentId = String(paymentRequestId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const customerRef = doc(db, `tenants/${tenantId}/customers`, customer.id);
  let wasAlreadyRecorded = false;
  try {
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(customerRef);
      if (!snapshot.exists()) throw new Error('Customer record no longer exists.');
      const current = snapshot.data() as Customer;
      if ((current.ledger || []).some((entry) => entry.id === paymentId)) {
        wasAlreadyRecorded = true;
        return;
      }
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
          id: paymentId,
          date: getTodayIST(),
          type: 'payment' as const,
          reference: `RCPT-${paymentId.slice(-8).toUpperCase()}`,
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
    if (!wasAlreadyRecorded) await recordAuditLog(tenantId, actorUid, actorName, 'CUSTOMER_PAYMENT', customer.name, `Received ₹${appliedAmount.toFixed(2)} via ${method}`);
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
  actorName: string,
  paymentRequestId = makeId('pay')
): Promise<void> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Enter a payment amount greater than ₹0.');
  }

  const now = new Date().toISOString();
  const appliedAmount = roundMoney(amount);
  const paymentId = String(paymentRequestId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const supplierRef = doc(db, `tenants/${tenantId}/suppliers`, supplier.id);
  let wasAlreadyRecorded = false;
  try {
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(supplierRef);
      if (!snapshot.exists()) throw new Error('Supplier record no longer exists.');
      const current = snapshot.data() as Supplier;
      if ((current.ledger || []).some((entry) => entry.id === paymentId)) {
        wasAlreadyRecorded = true;
        return;
      }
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
          id: paymentId,
          date: getTodayIST(),
          type: 'payment' as const,
          reference: `PAY-${paymentId.slice(-8).toUpperCase()}`,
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
    if (!wasAlreadyRecorded) await recordAuditLog(tenantId, actorUid, actorName, 'SUPPLIER_PAYMENT', supplier.name, `Paid ₹${appliedAmount.toFixed(2)} via ${method}`);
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
  actorName: string,
  expenseRequestId: string = makeId('exp')
): Promise<string> {
  const id = String(expenseRequestId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  if (!id) throw new Error('A valid expense reference is required.');
  const now = new Date().toISOString();
  const expenseRef = doc(db, `tenants/${tenantId}/expenses`, id);
  let wasAlreadyRecorded = false;
  try {
    await runTransaction(db, async (transaction) => {
      const existing = await transaction.get(expenseRef);
      if (existing.exists()) {
        wasAlreadyRecorded = true;
        return;
      }
      transaction.set(expenseRef, stripUndefined({
        ...data,
        tenantId,
        createdAt: now,
      }));
    });
    if (!wasAlreadyRecorded) {
      await recordAuditLog(tenantId, actorUid, actorName, 'EXPENSE_ADDED', data.category, `₹${data.amount.toFixed(2)} — ${data.description}`);
    }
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
export async function createStaffLoginMember(
  tenantId: string,
  loginUserId: string,
  password: string,
  staff: Omit<StaffMember, 'id' | 'tenantId' | 'createdAt' | 'uid' | 'loginUserId'>
): Promise<{ id: string; loginUserId: string }> {
  const provisioned = await provisionStaffAuthUser(tenantId, loginUserId, password, staff.name);
  const now = new Date().toISOString();
  const staffRef = doc(db, `tenants/${tenantId}/staff`, provisioned.uid);
  const directoryRef = doc(db, 'userDirectory', provisioned.uid);
  try {
    // The staff record and login directory mapping are committed together:
    // neither can be left behind if the Firestore batch fails.
    const batch = writeBatch(db);
    batch.set(staffRef, stripUndefined({
      ...staff,
      tenantId,
      uid: provisioned.uid,
      loginUserId: provisioned.loginUserId,
      createdAt: now,
    }));
    batch.set(directoryRef, {
      uid: provisioned.uid,
      email: provisioned.authEmail,
      loginUserId: provisioned.loginUserId,
      displayName: staff.name.slice(0, 120),
      tenantId,
      role: staff.role,
      createdAt: now,
      updatedAt: now,
    });
    await batch.commit();
    await provisioned.complete();
    return { id: provisioned.uid, loginUserId: provisioned.loginUserId };
  } catch (err) {
    // If Firestore rejected the atomic mapping write, remove the newly created
    // Firebase Auth account too, preventing an unusable reserved login ID.
    await provisioned.rollback();
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenantId}/staff/${provisioned.uid}`);
  }
}

export async function saveStaffMember(
  tenantId: string,
  staff: Omit<StaffMember, 'id' | 'tenantId' | 'createdAt'>,
  existingId: string
): Promise<string> {
  if (!existingId) {
    throw new Error('Staff records must be linked to a Firebase login. Use the staff account creation flow.');
  }
  const id = existingId;
  const now = new Date().toISOString();
  try {
    const staffRef = doc(db, `tenants/${tenantId}/staff`, id);
    const staffSnap = await getDoc(staffRef);
    if (!staffSnap.exists()) {
      throw new Error('Staff account no longer exists. Refresh the staff list and try again.');
    }

    const uid = staffSnap.data().uid as string | undefined;
    if (!uid || uid !== id) {
      throw new Error('This staff record is not linked to its Firebase login. Migrate the legacy staff account before editing it.');
    }

    const directoryRef = doc(db, 'userDirectory', uid);
    const directorySnap = await getDoc(directoryRef);
    if (!directorySnap.exists()) {
      throw new Error('The staff login mapping is missing. Do not edit this record until its login is repaired.');
    }

    const batch = writeBatch(db);
    batch.update(staffRef, stripUndefined({
      name: staff.name,
      email: staff.email,
      phone: staff.phone,
      role: staff.role,
      active: staff.active,
      permissions: staff.permissions,
    }));

    // Keep the staff record and login directory role in sync in one commit.
    // Firestore rules validate the directory role against getAfter(staff).
    batch.update(directoryRef, { role: staff.role, updatedAt: now });
    await batch.commit();
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}/staff/${id}`);
  }
}

export async function deactivateStaffMember(tenantId: string, staffId: string): Promise<void> {
  try {
    // Retain staff identity and history; inactive records cannot load a workspace.
    await updateDoc(doc(db, `tenants/${tenantId}/staff`, staffId), { active: false });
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
  const staffSnap = await getDocs(collection(db, `tenants/${tenantId}/staff`));
  // Keep the tenant role matrix and every staff permission snapshot in one
  // atomic commit so the UI and Firestore authorization cannot drift apart.
  if (staffSnap.docs.length > 499) {
    throw new Error('This shop has more than 499 staff records. Role changes require a staged administrative migration.');
  }

  const denyAllPermissions: RolePermissions = {
    billing: false,
    applyDiscounts: false,
    modifyPrices: false,
    cancelBills: false,
    inventory: false,
    deleteProducts: false,
    adjustStock: false,
    purchases: false,
    customers: false,
    suppliers: false,
    expenses: false,
    reports: false,
    exportReports: false,
    settings: false,
    scaleConfig: false,
    staffManagement: false,
    auditCenter: false,
  };
  const permissionsByRole = new Map(roles.map((role) => [role.id, role.permissions]));
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, 'tenants', tenantId), { customRoles: roles, updatedAt: now });
  staffSnap.docs.forEach((staffDoc) => {
    const staffData = staffDoc.data() as StaffMember;
    batch.update(staffDoc.ref, {
      permissions: permissionsByRole.get(staffData.role) || denyAllPermissions,
    });
  });
  await batch.commit();

  await recordAuditLog(tenantId, actorUid, actorName, 'ROLES_UPDATED', 'RBAC Policy', `Updated ${roles.length} role definitions and synchronized staff permissions`);
}

// Queue removal of a held bill only after the replacement sale/hold is saved.
// Offline devices retain the delete operation until the server confirms it.
export async function removeHeldInvoiceAfterResume(tenantId: string, invoice: Invoice): Promise<void> {
  if (invoice.status !== 'held') return;
  const deleteId = `held_delete_${invoice.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  await enqueueOfflineSync({
    id: deleteId,
    tenantId,
    collection: 'invoices',
    docId: invoice.id,
    operation: 'delete',
    payload: { expectedStatus: 'held' },
    createdAt: new Date().toISOString(),
    retries: 0,
  });

  if (typeof navigator !== 'undefined' && navigator.onLine) {
    // The delete is already durable in IndexedDB. A transient network/rules
    // failure must leave it queued for retry, not undo the replacement sale.
    try {
      await syncOfflineOutbox(tenantId);
    } catch {
      // Pending delete remains visible in the outbox and retries on reconnect.
    }
  }
}

// --- Offline Outbox Synchronization ---
export async function syncOfflineOutbox(tenantId: string): Promise<{ synced: number; failed: number }> {
  const items = await getOfflineOutbox(tenantId);
  let synced = 0;
  let failed = 0;

  for (const item of items) {
    try {
      const cleanPayload = stripUndefined(item.payload);
      if (item.operation === 'delete') {
        if (item.collection !== 'invoices' || cleanPayload.expectedStatus !== 'held') {
          throw new Error('Invalid held-invoice removal request.');
        }
        const targetDoc = doc(db, `tenants/${tenantId}/invoices`, item.docId);
        await runTransaction(db, async (transaction) => {
          const existing = await transaction.get(targetDoc);
          // Never let a stale offline delete remove a finalized/paid invoice.
          if (existing.exists() && existing.data().status === 'held') {
            transaction.delete(targetDoc);
          }
        });
      } else if (item.operation === 'stockDelta') {
        if (item.collection !== 'stockMovements') throw new Error('Invalid offline stock event collection.');
        const movement = cleanPayload as unknown as Omit<StockMovement, 'id'>;
        if (typeof movement.productId !== 'string' || !Number.isFinite(movement.quantityDelta) || movement.quantityDelta === 0) {
          throw new Error('Invalid offline stock movement payload.');
        }
        const movementRef = doc(db, `tenants/${tenantId}/stockMovements`, item.docId);
        const productRef = doc(db, `tenants/${tenantId}/products`, movement.productId);
        await runTransaction(db, async (transaction) => {
          const movementSnap = await transaction.get(movementRef);
          if (movementSnap.exists()) return;
          const linkedInvoiceRef = movement.invoiceId
            ? doc(db, `tenants/${tenantId}/invoices`, movement.invoiceId)
            : null;
          const linkedInvoiceSnap = linkedInvoiceRef ? await transaction.get(linkedInvoiceRef) : null;
          if (linkedInvoiceRef && !linkedInvoiceSnap?.exists()) {
            throw new Error('Linked offline invoice has not synced yet; stock movement remains queued.');
          }
          if (linkedInvoiceSnap?.exists() && linkedInvoiceSnap.data().status === 'cancelled') return;
          const productSnap = await transaction.get(productRef);
          if (!productSnap.exists()) throw new Error(`Product ${movement.productId} is missing; stock event remains queued.`);
          const product = productSnap.data() as Product;
          const delta = movement.quantityDelta;
          const nextStock = delta >= 0 ? addStockDecimal(product.currentStock, delta) : deductStockDecimal(product.currentStock, Math.abs(delta));
          transaction.update(productRef, { currentStock: nextStock, updatedAt: new Date().toISOString() });
          transaction.set(movementRef, { ...movement, tenantId, previousStock: product.currentStock, newStock: nextStock });
        });
      } else if (item.collection === 'invoices' && item.operation === 'set') {
        const targetDoc = doc(db, `tenants/${tenantId}/invoices`, item.docId);
        const offlineInvoice = cleanPayload as unknown as Invoice;
        // Reconcile invoice, customer ledger, stock and stock movements atomically.
        // This closes the cross-device race where another device could cancel an
        // offline invoice after its invoice synced but before its stock delta did.
        await runTransaction(db, async (transaction) => {
          const existing = await transaction.get(targetDoc);
          if (existing.exists() && existing.data().status === 'cancelled') return;
          const serverInvoice = existing.exists()
            ? { ...existing.data(), id: item.docId } as Invoice
            : offlineInvoice;
          const isSale = serverInvoice.status !== 'held' && serverInvoice.status !== 'cancelled';
          const customerRef = serverInvoice.customerId && isSale
            ? doc(db, `tenants/${tenantId}/customers`, serverInvoice.customerId)
            : null;
          const customerSnap = customerRef ? await transaction.get(customerRef) : null;
          if (customerRef && !customerSnap?.exists()) {
            throw new Error(`Customer ${serverInvoice.customerId} is missing; keeping invoice in the offline sync queue until the customer record is available.`);
          }

          const quantities = new Map<string, number>();
          if (isSale) {
            for (const line of serverInvoice.items || []) {
              if (!line.productId || !Number.isFinite(line.baseQty) || line.baseQty <= 0) {
                throw new Error('Offline invoice contains an invalid product quantity; keeping it in the sync queue.');
              }
              quantities.set(line.productId, (quantities.get(line.productId) || 0) + line.baseQty);
            }
          }

          const idempotencyKey = String(serverInvoice.idempotencyKey || item.docId.replace(/^inv_/, ''))
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 72);
          const stockEntries = Array.from(quantities.entries()).map(([productId, quantity]) => {
            const movementId = `off_sale_${idempotencyKey}_${productId.slice(0, 40)}`;
            return {
              productId,
              quantity,
              movementRef: doc(db, `tenants/${tenantId}/stockMovements`, movementId),
              productRef: doc(db, `tenants/${tenantId}/products`, productId),
            };
          });
          const stockSnapshots = await Promise.all(stockEntries.map(async (entry) => {
            const [movementSnap, productSnap] = await Promise.all([
              transaction.get(entry.movementRef),
              transaction.get(entry.productRef),
            ]);
            return { ...entry, movementSnap, productSnap };
          }));

          if (!existing.exists()) {
            transaction.set(targetDoc, { ...cleanPayload, offlineSynced: true });
          } else if (serverInvoice.offlineCreated && serverInvoice.offlineSynced !== true) {
            transaction.update(targetDoc, { offlineSynced: true, updatedAt: new Date().toISOString() });
          }

          if (customerRef && customerSnap?.exists()) {
            const customerUpdate = buildOfflineInvoiceCustomerUpdate(
              serverInvoice,
              customerSnap.data() as Customer,
              item.docId,
              new Date().toISOString()
            );
            if (customerUpdate) transaction.update(customerRef, customerUpdate);
          }

          // These stable movement IDs match the queued legacy stock-delta events.
          // If an older client already applied one, its movement record prevents
          // a second deduction. Otherwise the deduction happens in this transaction.
          for (const entry of stockSnapshots) {
            if (entry.movementSnap.exists()) continue;
            if (!entry.productSnap.exists()) {
              throw new Error(`Product ${entry.productId} is missing; keeping offline invoice and stock in the sync queue.`);
            }
            const product = entry.productSnap.data() as Product;
            const nextStock = deductStockDecimal(product.currentStock, entry.quantity);
            transaction.update(entry.productRef, {
              currentStock: nextStock,
              updatedAt: new Date().toISOString(),
            });
            transaction.set(entry.movementRef, {
              tenantId,
              invoiceId: item.docId,
              productId: entry.productId,
              productName: product.name,
              type: 'sale',
              quantityDelta: -entry.quantity,
              unit: product.unit,
              previousStock: product.currentStock,
              newStock: nextStock,
              reference: serverInvoice.invoiceNumber,
              note: 'Offline POS sale',
              createdAt: serverInvoice.createdAt || new Date().toISOString(),
            });
          }
        });
      } else {
        const targetDoc = doc(db, `tenants/${tenantId}/${item.collection}`, item.docId);
        if (item.operation === 'set') await setDoc(targetDoc, cleanPayload, { merge: true });
        else await updateDoc(targetDoc, cleanPayload);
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
  shopCode: string;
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
  // The Super Admin chooses the shop code. It becomes the tenant document ID,
  // so the same code is used consistently by staff authentication and data paths.
  const tenantId = normalizeShopCode(input.shopCode);
  if (!/^[a-z0-9_-]{3,60}$/.test(tenantId)) {
    throw new Error('Shop Code must contain 3–60 letters, numbers, underscores or hyphens.');
  }

  const tenantRef = doc(db, 'tenants', tenantId);
  const existingTenant = await getDoc(tenantRef);
  if (existingTenant.exists()) {
    throw new Error('This Shop Code is already assigned to another shop. Choose a different code.');
  }

  // Provision credentials only after the manually entered Shop Code passes the
  // uniqueness pre-check. Passwords are never written to Firestore.
  const authProvision = await provisionClientAuthUser(
    input.clientUserId,
    input.password,
    input.businessName
  );
  const { uid, authEmail, clientUserId } = authProvision;

  const now = new Date().toISOString();
  const displayEmail = input.contactEmail?.trim() || authEmail;
  const payload = stripUndefined({
    ownerId: uid,
    ownerEmail: authEmail,
    clientUserId,
    businessName: input.businessName.trim(),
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
    subscriptionEndsAtTimestamp: subscriptionExpiryTimestamp(input.subscriptionEndsAt),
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
    // Recheck the Shop Code inside the transaction to prevent two concurrent
    // Super Admin submissions from overwriting the same tenant document.
    const ownerRole = SYSTEM_DEFAULT_ROLES[0];
    await runTransaction(db, async (transaction) => {
      const current = await transaction.get(tenantRef);
      if (current.exists()) {
        throw new Error('SHOP_CODE_TAKEN');
      }
      transaction.set(tenantRef, payload);
      transaction.set(doc(db, 'userDirectory', uid), stripUndefined({
        uid,
        email: authEmail,
        clientUserId,
        displayName: input.businessName.trim().slice(0, 120),
        tenantId,
        role: 'owner',
        createdAt: now,
        updatedAt: now,
      }));
      transaction.set(doc(db, `tenants/${tenantId}/staff`, uid), stripUndefined({
        tenantId,
        uid,
        name: input.businessName.trim().slice(0, 120),
        email: displayEmail,
        phone: input.phone || '',
        role: 'owner',
        active: true,
        permissions: ownerRole.permissions,
        createdAt: now,
      }));
    });
    await authProvision.complete();
    return { tenantId, uid, clientUserId, authEmail };
  } catch (err) {
    await authProvision.rollback();
    if (err instanceof Error && err.message === 'SHOP_CODE_TAKEN') {
      throw new Error('This Shop Code is already assigned to another shop. Choose a different code.');
    }
    handleFirestoreError(err, OperationType.CREATE, `tenants/${tenantId}`);
  }
}

export async function superAdminUpdateTenant(
  tenantId: string,
  patch: Partial<Tenant>
): Promise<void> {
  const clean: Record<string, unknown> = stripUndefined({ ...patch, updatedAt: new Date().toISOString() });
  if (typeof patch.subscriptionEndsAt === 'string' && patch.subscriptionEndsAt) {
    clean.subscriptionEndsAtTimestamp = subscriptionExpiryTimestamp(patch.subscriptionEndsAt);
  }
  delete clean.id;
  try {
    await updateDoc(doc(db, 'tenants', tenantId), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}`);
  }
}

export async function superAdminSuspendTenant(tenantId: string): Promise<void> {
  try {
    // Preserve the tenant and every subcollection. Deleting only the parent
    // Firestore document would orphan operational data and leave Auth users
    // and directory mappings behind. Suspension is reversible by Super Admin.
    await updateDoc(doc(db, 'tenants', tenantId), {
      planStatus: 'suspended',
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${tenantId}`);
  }
}

export async function superAdminRecordPaymentAndRenewTenant(
  payment: Omit<SubscriptionPayment, 'id' | 'createdAt'>,
  durationDays: number
): Promise<void> {
  if (!Number.isInteger(durationDays) || durationDays < 1) {
    throw new Error('Subscription duration must be at least one whole day.');
  }
  const safeReference = String(payment.reference || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  const safeTenantId = String(payment.tenantId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
  if (!safeReference || !safeTenantId) throw new Error('A unique subscription payment reference and tenant are required.');
  const paymentId = `subpay_${safeTenantId}_${safeReference}`;
  const paymentRef = doc(db, 'subscriptionPayments', paymentId);
  const tenantRef = doc(db, 'tenants', payment.tenantId);
  const now = new Date().toISOString();

  try {
    await runTransaction(db, async (transaction) => {
      const paymentSnap = await transaction.get(paymentRef);
      const tenantSnap = await transaction.get(tenantRef);
      if (paymentSnap.exists()) return; // A retried renewal must not charge/extend twice.
      if (!tenantSnap.exists()) throw new Error('Client shop no longer exists.');

      const tenantData = tenantSnap.data();
      const today = getTodayIST();
      const currentExpiry = typeof tenantData.subscriptionEndsAt === 'string'
        ? tenantData.subscriptionEndsAt
        : '';
      const baseDate = currentExpiry && currentExpiry > today ? currentExpiry : today;
      const nextExpiry = addCalendarDays(baseDate, durationDays);

      transaction.set(paymentRef, stripUndefined({
        ...payment,
        createdAt: now,
      }));
      transaction.update(tenantRef, {
        planType: payment.planType,
        monthlyFee: payment.amount,
        planStatus: 'active',
        subscriptionEndsAt: nextExpiry,
        subscriptionEndsAtTimestamp: subscriptionExpiryTimestamp(nextExpiry),
        updatedAt: now,
      });
    });
  } catch (err) {
    if (err instanceof Error && /duration|reference|shop no longer exists/.test(err.message)) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `tenants/${payment.tenantId}`);
  }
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
