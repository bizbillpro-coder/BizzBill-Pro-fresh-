import React, { useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, Eye, Search, X } from 'lucide-react';
import { formatDateDisplay, formatINR } from '../engines/financial';
import {
  cancelInvoiceWithStockRestore,
  collectInvoicePayment,
  makeId,
} from '../services/firestoreService';
import { ReceiptPreview } from './ReceiptPreview';
import type { Customer, Invoice, Product, RolePermissions, Tenant } from '../types';

interface InvoicesViewProps {
  tenant: Tenant;
  invoices: Invoice[];
  products: Product[];
  customers: Customer[];
  actorUid: string;
  actorName: string;
  permissions: RolePermissions;
  onOpenPrinterSettings?: () => void;
}

export const InvoicesView: React.FC<InvoicesViewProps> = ({
  tenant,
  invoices,
  products,
  customers,
  actorUid,
  actorName,
  permissions,
  onOpenPrinterSettings,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);

  useEffect(() => {
    const handleNestedBack = (event: Event) => {
      if (!selectedInvoice) return;
      event.preventDefault();
      setSelectedInvoice(null);
    };
    window.addEventListener('bizbill:back', handleNestedBack);
    return () => window.removeEventListener('bizbill:back', handleNestedBack);
  }, [selectedInvoice]);
  const [cancelTarget, setCancelTarget] = useState<Invoice | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelRefundMethod, setCancelRefundMethod] = useState('cash');
  const [collectTarget, setCollectTarget] = useState<Invoice | null>(null);
  const [collectAmount, setCollectAmount] = useState(0);
  const [collectAmountDraft, setCollectAmountDraft] = useState<string | null>(null);
  const [collectMethod, setCollectMethod] = useState('cash');
  const [collectPaymentId, setCollectPaymentId] = useState('');
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (statusFilter !== 'all' && inv.status !== statusFilter) return false;
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.customerName.toLowerCase().includes(q) ||
        inv.cashierName.toLowerCase().includes(q) ||
        inv.paymentMethod.toLowerCase().includes(q)
      );
    });
  }, [invoices, search, statusFilter]);

  const handleCancel = async () => {
    if (!cancelTarget || !cancelReason.trim()) return;
    setBusy(true);
    try {
      await cancelInvoiceWithStockRestore(
        tenant.id,
        cancelTarget,
        products,
        cancelReason.trim(),
        actorUid,
        actorName,
        cancelRefundMethod
      );
      setCancelTarget(null);
      setCancelReason('');
    } finally {
      setBusy(false);
    }
  };

  const handleCollect = async () => {
    if (!collectTarget || collectAmount <= 0) return;
    setBusy(true);
    try {
      const cust = customers.find((c) => c.id === collectTarget.customerId);
      await collectInvoicePayment(
        tenant.id,
        collectTarget,
        collectAmount,
        collectMethod,
        cust,
        actorUid,
        actorName,
        collectPaymentId || makeId('payment')
      );
      setCollectTarget(null);
      setCollectAmountDraft(null);
      setCollectPaymentId('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Scan invoice barcode or search invoice #, customer..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
          />
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          {['all', 'paid', 'partial', 'credit', 'held', 'cancelled'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize transition ${
                statusFilter === st
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Invoice #</th>
                <th className="py-2.5 px-4 font-medium">Date</th>
                <th className="py-2.5 px-4 font-medium">Customer</th>
                <th className="py-2.5 px-4 font-medium">Cashier</th>
                <th className="py-2.5 px-4 font-medium">Method</th>
                <th className="py-2.5 px-4 font-medium text-right">Total</th>
                <th className="py-2.5 px-4 font-medium text-right">Due</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500">
                    No invoices match your filter.
                  </td>
                </tr>
              ) : (
                filtered.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 dark:text-white">
                      {inv.invoiceNumber}
                      {inv.offlineCreated && (
                        <span className="ml-1.5 text-[10px] font-sans text-amber-600">Offline</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                      {formatDateDisplay(inv.date, tenant.regionalConfig?.dateFormat)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200">
                      {inv.customerName || 'Walk-in'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                      {inv.cashierName}
                    </td>
                    <td className="py-2.5 px-4 uppercase text-slate-600 dark:text-slate-400">
                      {inv.paymentMethod.replace('_', ' ')}
                    </td>
                    <td className="py-2.5 px-4 text-right font-semibold text-slate-900 dark:text-white">
                      {formatINR(inv.grandTotal)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-medium text-rose-600 dark:text-rose-400">
                      {inv.balanceDue > 0 ? formatINR(inv.balanceDue) : '—'}
                    </td>
                    <td className="py-2.5 px-4 capitalize font-medium">
                      <span
                        className={
                          inv.status === 'paid'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : inv.status === 'cancelled'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }
                      >
                        {inv.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedInvoice(inv)}
                          className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          title="View / Print Receipt"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        {inv.balanceDue > 0 && inv.status !== 'cancelled' && inv.status !== 'held' && (
                          <button
                            type="button"
                            onClick={() => {
                              setCollectTarget(inv);
                              setCollectAmount(inv.balanceDue);
                              setCollectAmountDraft(null);
                              setCollectPaymentId(makeId('payment'));
                            }}
                            className="p-1.5 rounded-md border border-emerald-300 dark:border-emerald-700 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                            title="Collect Balance Payment"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {permissions.cancelBills && inv.status !== 'cancelled' && (
                          <button
                            type="button"
                            onClick={() => { setCancelTarget(inv); setCancelReason(''); setCancelRefundMethod('cash'); }}
                            disabled={Boolean(inv.offlineCreated && !inv.offlineSynced)}
                            className="p-1.5 rounded-md border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-40 disabled:cursor-not-allowed"
                            title={inv.offlineCreated && !inv.offlineSynced ? 'Wait for this offline invoice to finish syncing before cancelling.' : 'Cancel Bill & Restore Stock'}
                          >
                            <Ban className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Receipt Preview Modal */}
      {selectedInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Invoice {selectedInvoice.invoiceNumber}
              </h3>
              <button type="button" onClick={() => setSelectedInvoice(null)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <ReceiptPreview
              invoice={selectedInvoice}
              tenant={tenant}
              onOpenPrinterSettings={
                onOpenPrinterSettings
                  ? () => {
                      setSelectedInvoice(null);
                      onOpenPrinterSettings();
                    }
                  : undefined
              }
            />
          </div>
        </div>
      )}

      {/* Cancel Bill Modal */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Cancel Invoice {cancelTarget.invoiceNumber}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Cancelling restores sold stock, reverses the customer ledger and records an immutable audit entry.
            </p>
            {(Number(cancelTarget.amountPaid) || 0) > 0 && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
                <p className="text-xs text-amber-900 dark:text-amber-200">
                  Confirm that <strong>{formatINR(cancelTarget.amountPaid)}</strong> already collected has been refunded to the customer. BizBill Pro records the refund; it does not transfer money.
                </p>
                <label className="flex flex-col gap-1 text-xs font-medium">
                  Refund method
                  <select
                    value={cancelRefundMethod}
                    onChange={(e) => setCancelRefundMethod(e.target.value)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  >
                    <option value="cash">Cash</option>
                    <option value="upi">UPI</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="debit_card">Debit Card</option>
                    <option value="credit_card">Credit Card</option>
                  </select>
                </label>
              </div>
            )}
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Enter authorization reason for cancellation..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
              >
                Keep Bill
              </button>
              <button
                type="button"
                disabled={busy || !cancelReason.trim()}
                onClick={() => void handleCancel()}
                className="px-3.5 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                Confirm Cancellation
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Collect Payment Modal */}
      {collectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Collect Balance · {collectTarget.invoiceNumber}
            </h3>
            <p className="text-xs text-slate-500 font-mono-tabular">
              Balance Due: {formatINR(collectTarget.balanceDue)}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs font-medium flex flex-col gap-1">
                Amount (₹)
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={collectTarget.balanceDue}
                  value={collectAmountDraft ?? (collectAmount === 0 ? '' : String(collectAmount))}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setCollectAmountDraft(raw);
                    const parsed = Number.parseFloat(raw);
                    setCollectAmount(Number.isFinite(parsed) ? parsed : 0);
                    setCollectPaymentId(makeId('payment'));
                  }}
                  onBlur={() => setCollectAmountDraft(null)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-tabular"
                />
              </label>
              <label className="text-xs font-medium flex flex-col gap-1">
                Method
                <select
                  value={collectMethod}
                  onChange={(e) => { setCollectMethod(e.target.value); setCollectPaymentId(makeId('payment')); }}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="debit_card">Card</option>
                </select>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => { setCollectTarget(null); setCollectAmountDraft(null); setCollectPaymentId(''); }}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || collectAmount <= 0}
                onClick={() => void handleCollect()}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                Record Payment
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
