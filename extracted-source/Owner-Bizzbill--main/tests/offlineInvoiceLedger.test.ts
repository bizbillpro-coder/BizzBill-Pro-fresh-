import { describe, expect, it } from 'vitest';
import { buildOfflineInvoiceCustomerUpdate } from '../src/engines/offlineSync';
import type { Customer, Invoice } from '../src/types';

const invoice = (overrides: Partial<Invoice> = {}): Invoice => ({
  id: 'inv_offline_1',
  tenantId: 'tenant_1',
  invoiceNumber: 'BBP-1001',
  idempotencyKey: 'idem_1',
  customerId: 'customer_1',
  customerName: 'Test Customer',
  customerPhone: '',
  customerGstin: '',
  cashierName: 'Cashier',
  isInterState: false,
  items: [],
  subtotal: 100,
  itemDiscountTotal: 0,
  billDiscount: 0,
  taxableTotal: 100,
  cgstTotal: 0,
  sgstTotal: 0,
  igstTotal: 0,
  taxTotal: 0,
  grandTotal: 100,
  estimatedCost: 50,
  estimatedProfit: 50,
  paymentMethod: 'credit',
  paymentSplits: [],
  amountPaid: 25,
  balanceDue: 75,
  status: 'partial',
  notes: '',
  offlineCreated: true,
  date: '2026-12-01',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  ...overrides,
});

const customer = (overrides: Partial<Customer> = {}): Customer => ({
  id: 'customer_1',
  tenantId: 'tenant_1',
  name: 'Test Customer',
  phone: '',
  email: '',
  address: '',
  gstin: '',
  outstandingBalance: 20,
  creditLimit: 1000,
  totalPurchases: 200,
  ledger: [],
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  ...overrides,
});

describe('offline invoice customer ledger reconciliation', () => {
  it('adds the offline invoice to the latest customer balances', () => {
    const update = buildOfflineInvoiceCustomerUpdate(invoice(), customer(), 'inv_offline_1', '2026-12-01T11:00:00.000Z');
    expect(update?.outstandingBalance).toBe(95);
    expect(update?.totalPurchases).toBe(300);
    expect(update?.ledger).toHaveLength(1);
    expect(update?.ledger[0]).toMatchObject({
      id: 'offline_invoice_inv_offline_1',
      reference: 'BBP-1001',
      debit: 100,
      credit: 25,
      balanceAfter: 95,
    });
  });

  it('does not apply the same invoice twice after a retry', () => {
    const first = buildOfflineInvoiceCustomerUpdate(invoice(), customer(), 'inv_offline_1', '2026-12-01T11:00:00.000Z');
    const updatedCustomer = customer({
      outstandingBalance: first!.outstandingBalance,
      totalPurchases: first!.totalPurchases,
      ledger: first!.ledger,
    });
    expect(buildOfflineInvoiceCustomerUpdate(invoice(), updatedCustomer, 'inv_offline_1', '2026-12-01T11:05:00.000Z')).toBeNull();
  });

  it('does not create customer debt for held, cancelled or non-offline invoices', () => {
    expect(buildOfflineInvoiceCustomerUpdate(invoice({ status: 'held' }), customer(), 'held_1', 'now')).toBeNull();
    expect(buildOfflineInvoiceCustomerUpdate(invoice({ status: 'cancelled' }), customer(), 'cancelled_1', 'now')).toBeNull();
    expect(buildOfflineInvoiceCustomerUpdate(invoice({ offlineCreated: false }), customer(), 'online_1', 'now')).toBeNull();
  });
});
