import React, { useEffect, useMemo, useState } from 'react';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { formatDateDisplay, formatINR, getTodayIST, roundMoney } from '../engines/financial';
import { createPurchaseWithStockUpdate } from '../services/firestoreService';
import type { Product, Purchase, PurchaseItem, Supplier, Tenant } from '../types';

interface PurchasesViewProps {
  tenant: Tenant;
  purchases: Purchase[];
  products: Product[];
  suppliers: Supplier[];
  actorUid: string;
  actorName: string;
}

export const PurchasesView: React.FC<PurchasesViewProps> = ({
  tenant,
  purchases,
  products,
  suppliers,
  actorUid,
  actorName,
}) => {
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    const handleNestedBack = (event: Event) => {
      if (!showModal) return;
      event.preventDefault();
      setShowModal(false);
    };
    window.addEventListener('bizbill:back', handleNestedBack);
    return () => window.removeEventListener('bizbill:back', handleNestedBack);
  }, [showModal]);
  const [type, setType] = useState<'purchase' | 'return'>('purchase');
  const [purchaseRefNumber, setPurchaseRefNumber] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [date, setDate] = useState(getTodayIST());
  const [items, setItems] = useState<PurchaseItem[]>([]);
  const [discount, setDiscount] = useState(0);
  const [amountPaid, setAmountPaid] = useState(0);
  const [discountDraft, setDiscountDraft] = useState<string | null>(null);
  const [amountPaidDraft, setAmountPaidDraft] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [selectedProdId, setSelectedProdId] = useState('');
  const [qtyInput, setQtyInput] = useState('10');
  const [priceInput, setPriceInput] = useState('');
  const [saving, setSaving] = useState(false);

  const summary = useMemo(() => {
    const subtotal = roundMoney(items.reduce((s, i) => s + i.quantity * i.purchasePrice, 0));
    const taxTotal = roundMoney(items.reduce((s, i) => s + i.taxAmount, 0));
    const grandTotal = roundMoney(Math.max(0, subtotal + taxTotal - discount));
    const balanceDue = roundMoney(Math.max(0, grandTotal - amountPaid));
    return { subtotal, taxTotal, grandTotal, balanceDue };
  }, [items, discount, amountPaid]);

  const addItem = () => {
    const prod = products.find((p) => p.id === selectedProdId);
    if (!prod) return;
    const qty = parseFloat(qtyInput);
    const rate = parseFloat(priceInput) || prod.purchasePrice || prod.sellingPrice;
    if (!Number.isFinite(qty) || qty <= 0) return;
    const base = roundMoney(qty * rate);
    const tax = roundMoney((base * (prod.gstRate || 0)) / 100);
    setItems((prev) => [
      ...prev,
      {
        productId: prod.id,
        productName: prod.name,
        unit: prod.unit,
        quantity: qty,
        purchasePrice: rate,
        gstRate: prod.gstRate || 0,
        discount: 0,
        taxAmount: tax,
        total: roundMoney(base + tax),
      },
    ]);
    setSelectedProdId('');
    setQtyInput('10');
    setPriceInput('');
  };

  const openModal = (mode: 'purchase' | 'return') => {
    setType(mode);
    setPurchaseRefNumber(`${mode === 'return' ? 'PRTN' : 'PUR'}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`);
    setSupplierId(suppliers[0]?.id || '');
    setDate(getTodayIST());
    setItems([]);
    setDiscount(0);
    setAmountPaid(0);
    setDiscountDraft(null);
    setAmountPaidDraft(null);
    setNotes('');
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (items.length === 0) return;
    setSaving(true);
    try {
      const sup = suppliers.find((s) => s.id === supplierId);
      const purchaseNumber = purchaseRefNumber;
      const paymentStatus: Purchase['paymentStatus'] =
        summary.balanceDue <= 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid';

      await createPurchaseWithStockUpdate(
        tenant.id,
        {
          purchaseNumber,
          supplierId: sup?.id || '',
          supplierName: sup?.name || 'Direct Supplier',
          date,
          type,
          items,
          subtotal: summary.subtotal,
          discount,
          taxTotal: summary.taxTotal,
          grandTotal: summary.grandTotal,
          amountPaid: Math.min(summary.grandTotal, amountPaid),
          balanceDue: summary.balanceDue,
          paymentStatus,
          notes,
        },
        products,
        sup,
        actorUid,
        actorName
      );
      setShowModal(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Purchase Invoices & Returns
          </h3>
          <p className="text-xs text-slate-500">
            Confirmed purchases automatically update decimal stock and supplier ledgers.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openModal('return')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Purchase Return
          </button>
          <button
            type="button"
            onClick={() => openModal('purchase')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
          >
            <Plus className="w-3.5 h-3.5" />
            Record Purchase
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Bill #</th>
                <th className="py-2.5 px-4 font-medium">Date</th>
                <th className="py-2.5 px-4 font-medium">Type</th>
                <th className="py-2.5 px-4 font-medium">Supplier</th>
                <th className="py-2.5 px-4 font-medium text-right">Items</th>
                <th className="py-2.5 px-4 font-medium text-right">Total</th>
                <th className="py-2.5 px-4 font-medium text-right">Balance</th>
                <th className="py-2.5 px-4 font-medium">Payment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
              {purchases.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    No purchase bills recorded yet.
                  </td>
                </tr>
              ) : (
                purchases.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 dark:text-white">
                      {p.purchaseNumber}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                      {formatDateDisplay(p.date, tenant.regionalConfig?.dateFormat)}
                    </td>
                    <td className="py-2.5 px-4 capitalize font-medium">
                      <span className={p.type === 'return' ? 'text-rose-600' : 'text-blue-600 dark:text-blue-400'}>
                        {p.type}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200">{p.supplierName}</td>
                    <td className="py-2.5 px-4 text-right text-slate-600">{p.items.length}</td>
                    <td className="py-2.5 px-4 text-right font-semibold text-slate-900 dark:text-white">
                      {formatINR(p.grandTotal)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-rose-600">
                      {p.balanceDue > 0 ? formatINR(p.balanceDue) : '—'}
                    </td>
                    <td className="py-2.5 px-4 capitalize text-slate-600 dark:text-slate-400">
                      {p.paymentStatus}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {type === 'return' ? 'Record Purchase Return' : 'New Purchase Invoice'}
              </h3>
              <button type="button" onClick={() => setShowModal(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="flex flex-col gap-1 font-medium">
                Supplier
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">Direct / Walk-in Vendor</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Purchase Date
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
            </div>

            {/* Add Purchase Line */}
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end text-xs">
              <label className="sm:col-span-5 flex flex-col gap-1 font-medium">
                Product
                <select
                  value={selectedProdId}
                  onChange={(e) => {
                    setSelectedProdId(e.target.value);
                    const p = products.find((x) => x.id === e.target.value);
                    if (p) setPriceInput(String(p.purchasePrice || p.sellingPrice));
                  }}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                >
                  <option value="">Select product...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.unit.toUpperCase()})
                    </option>
                  ))}
                </select>
              </label>
              <label className="sm:col-span-2 flex flex-col gap-1 font-medium">
                Qty (Decimal OK)
                <input
                  type="number"
                  step="0.001"
                  value={qtyInput}
                  onChange={(e) => setQtyInput(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono"
                />
              </label>
              <label className="sm:col-span-3 flex flex-col gap-1 font-medium">
                Unit Cost (₹)
                <input
                  type="number"
                  step="0.01"
                  value={priceInput}
                  onChange={(e) => setPriceInput(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono"
                />
              </label>
              <button
                type="button"
                onClick={addItem}
                className="sm:col-span-2 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white font-semibold"
              >
                Add Line
              </button>
            </div>

            {items.length > 0 && (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
                {items.map((it, idx) => (
                  <div key={idx} className="p-2.5 flex items-center justify-between gap-2 font-mono-tabular">
                    <div className="font-sans">
                      <span className="font-semibold text-slate-900 dark:text-white">{it.productName}</span>
                      <span className="text-slate-500 ml-2">
                        {it.quantity} {it.unit} × {formatINR(it.purchasePrice)} (+GST {it.gstRate}%)
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{formatINR(it.total)}</span>
                      <button
                        type="button"
                        onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="flex flex-col gap-1 font-medium">
                Discount (₹)
                <input
                  type="number"
                  step="0.01"
                  value={discountDraft ?? (discount === 0 ? '' : String(discount))}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDiscountDraft(raw);
                    const parsed = Number.parseFloat(raw);
                    setDiscount(Number.isFinite(parsed) ? Math.max(0, parsed) : 0);
                  }}
                  onBlur={() => setDiscountDraft(null)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                Amount Paid (₹)
                <input
                  type="number"
                  step="0.01"
                  value={amountPaidDraft ?? (amountPaid === 0 ? '' : String(amountPaid))}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setAmountPaidDraft(raw);
                    const parsed = Number.parseFloat(raw);
                    setAmountPaid(Number.isFinite(parsed) ? Math.max(0, parsed) : 0);
                  }}
                  onBlur={() => setAmountPaidDraft(null)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800 p-2.5 font-mono-tabular">
                <div className="text-slate-500 text-[11px]">Grand Total</div>
                <div className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                  {formatINR(summary.grandTotal)}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || items.length === 0}
                className="px-5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                Confirm & Update Stock
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
