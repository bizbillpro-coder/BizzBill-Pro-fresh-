import type { Invoice, Product, Customer, LedgerEntry } from '../types';
import { roundMoney } from './financial';

const DB_NAME = 'bizbill_pro_offline_v1';
const DB_VERSION = 1;

export interface OfflineSyncItem {
  id: string; // idempotency key
  tenantId: string;
  collection: 'invoices' | 'products' | 'customers' | 'stockMovements';
  docId: string;
  operation: 'set' | 'update' | 'stockDelta';
  payload: Record<string, unknown>;
  createdAt: string;
  retries: number;
  lastError?: string;
}

export function buildOfflineInvoiceCustomerUpdate(
  invoice: Invoice,
  customer: Customer,
  invoiceDocId: string,
  updatedAt: string
): Pick<Customer, 'outstandingBalance' | 'totalPurchases' | 'ledger'> | null {
  if (!invoice.offlineCreated || invoice.status === 'held' || invoice.status === 'cancelled') return null;

  const entryId = `offline_invoice_${invoiceDocId}`;
  const currentLedger = customer.ledger || [];
  if (currentLedger.some((entry) => entry.id === entryId)) return null;

  const balanceDue = roundMoney(Math.max(0, invoice.balanceDue || 0));
  const grandTotal = roundMoney(Math.max(0, invoice.grandTotal || 0));
  const nextOutstanding = roundMoney(Math.max(0, customer.outstandingBalance || 0) + balanceDue);
  const nextTotalPurchases = roundMoney(Math.max(0, customer.totalPurchases || 0) + grandTotal);
  const entry: LedgerEntry = {
    id: entryId,
    date: invoice.date,
    type: 'invoice',
    reference: invoice.invoiceNumber,
    debit: grandTotal,
    credit: roundMoney(Math.max(0, invoice.amountPaid || 0)),
    balanceAfter: nextOutstanding,
    method: invoice.paymentMethod,
    note: balanceDue > 0 ? 'Credit / Partial Sale (offline sync)' : 'Paid Invoice (offline sync)',
  };

  return {
    outstandingBalance: nextOutstanding,
    totalPurchases: nextTotalPurchases,
    ledger: [entry, ...currentLedger].slice(0, 190),
  };
}

function openOfflineDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('cache')) {
        db.createObjectStore('cache', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('heldBills')) {
        db.createObjectStore('heldBills', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveOfflineCache<T>(tenantId: string, name: string, data: T): Promise<void> {
  try {
    const db = await openOfflineDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('cache', 'readwrite');
      tx.objectStore('cache').put({
        key: `${tenantId}:${name}`,
        updatedAt: new Date().toISOString(),
        data,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback when IndexedDB is unavailable (e.g., SSR/tests)
  }
}

export async function loadOfflineCache<T>(tenantId: string, name: string): Promise<T | null> {
  try {
    const db = await openOfflineDB();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction('cache', 'readonly');
      const req = tx.objectStore('cache').get(`${tenantId}:${name}`);
      req.onsuccess = () => resolve(req.result ? (req.result.data as T) : null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function enqueueOfflineSyncBatch(items: OfflineSyncItem[]): Promise<void> {
  if (items.length === 0) return;
  let db: IDBDatabase;
  try {
    db = await openOfflineDB();
  } catch (error) {
    throw new Error(`Offline storage is unavailable. The transaction was NOT saved. ${error instanceof Error ? error.message : ''}`.trim());
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('outbox', 'readwrite');
      const store = tx.objectStore('outbox');
      // All invoice, stock and movement records are persisted in one IDB transaction.
      items.forEach((item) => store.put(item));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Offline queue write failed.'));
      tx.onabort = () => reject(tx.error || new Error('Offline queue write was aborted.'));
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('bizbill:outbox-changed'));
    }
  } catch (error) {
    throw new Error(`Offline transaction could not be saved. Please keep the app open and retry. ${error instanceof Error ? error.message : ''}`.trim());
  } finally {
    db.close();
  }
}

export async function enqueueOfflineSync(item: OfflineSyncItem): Promise<void> {
  return enqueueOfflineSyncBatch([item]);
}

export async function getOfflineOutbox(tenantId: string): Promise<OfflineSyncItem[]> {
  try {
    const db = await openOfflineDB();
    const all = await new Promise<OfflineSyncItem[]>((resolve, reject) => {
      const tx = db.transaction('outbox', 'readonly');
      const req = tx.objectStore('outbox').getAll();
      req.onsuccess = () => resolve((req.result as OfflineSyncItem[]) || []);
      req.onerror = () => reject(req.error);
    });
    return all
      .filter((i) => i.tenantId === tenantId)
      .sort((a, b) => {
        const timeOrder = a.createdAt.localeCompare(b.createdAt);
        if (timeOrder !== 0) return timeOrder;
        if (a.collection === 'invoices' && b.collection !== 'invoices') return -1;
        if (b.collection === 'invoices' && a.collection !== 'invoices') return 1;
        return a.id.localeCompare(b.id);
      });
  } catch {
    return [];
  }
}

export async function removeOfflineSyncItem(id: string): Promise<void> {
  try {
    const db = await openOfflineDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('outbox', 'readwrite');
      tx.objectStore('outbox').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function updateOfflineSyncRetry(id: string, lastError: string): Promise<void> {
  try {
    const db = await openOfflineDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('outbox', 'readwrite');
      const store = tx.objectStore('outbox');
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        if (getReq.result) {
          store.put({
            ...getReq.result,
            retries: (getReq.result.retries || 0) + 1,
            lastError,
          });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export interface BackupSnapshot {
  version: string;
  exportedAt: string;
  tenantId: string;
  businessName: string;
  products: Product[];
  invoices: Invoice[];
  customers: Customer[];
}

export function triggerJsonDownload(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
