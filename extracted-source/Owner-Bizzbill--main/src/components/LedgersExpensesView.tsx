import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, MessageCircle, Plus, Trash2, Wallet, X } from 'lucide-react';
import { formatDateDisplay, formatINR, getTodayIST } from '../engines/financial';
import { exportTableCSV } from '../engines/receiptPdf';
import {
  makeId,
  deleteExpenseDoc,
  recordCustomerPayment,
  recordSupplierPayment,
  saveCustomer,
  saveExpense,
  saveSupplier,
} from '../services/firestoreService';
import type { Customer, Expense, Supplier, Tenant } from '../types';

export const CustomersView: React.FC<{
  tenant: Tenant;
  customers: Customer[];
  actorUid: string;
  actorName: string;
}> = ({ tenant, customers, actorUid, actorName }) => {
  const [showAdd, setShowAdd] = useState(false);
  const [selected, setSelected] = useState<Customer | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [payError, setPayError] = useState('');
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentRequestId, setPaymentRequestId] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '', gstin: '', creditLimit: 10000 });
  useEffect(() => {
    const handleNestedBack = (event: Event) => {
      if (selected) { event.preventDefault(); setSelected(null); }
      else if (showAdd) { event.preventDefault(); setShowAdd(false); }
    };
    window.addEventListener('bizbill:back', handleNestedBack);
    return () => window.removeEventListener('bizbill:back', handleNestedBack);
  }, [selected, showAdd]);


  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    await saveCustomer(tenant.id, {
      ...form,
      outstandingBalance: 0,
      totalPurchases: 0,
      ledger: [],
    });
    setForm({ name: '', phone: '', email: '', address: '', gstin: '', creditLimit: 10000 });
    setShowAdd(false);
  };

  const handleReceivePayment = async () => {
    if (!selected || paymentSaving) return;
    const amt = parseFloat(payAmount);
    const outstanding = Math.max(0, selected.outstandingBalance || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      setPayError('Enter an amount greater than ₹0.');
      return;
    }
    if (outstanding <= 0) {
      setPayError('This customer has no outstanding balance.');
      return;
    }
    if (amt > outstanding + 0.009) {
      setPayError('Receipt cannot exceed ' + formatINR(outstanding) + '.');
      return;
    }
    setPaymentSaving(true);
    setPayError('');
    try {
      await recordCustomerPayment(tenant.id, selected, amt, payMethod, 'Ledger settlement', actorUid, actorName, paymentRequestId || makeId('rcpt'));
      setPayAmount('');
      setSelected(null);
      setPaymentRequestId('');
    } catch (error) {
      setPayError(error instanceof Error ? error.message : 'Could not record receipt. Please try again.');
    } finally {
      setPaymentSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Customers & Credit Ledgers</h3>
          <p className="text-xs text-slate-500">Track customer GSTIN, outstanding credit balances, and payment history.</p>
        </div>
        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
        >
          <Plus className="w-3.5 h-3.5" /> Add Customer
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Customer</th>
                <th className="py-2.5 px-4 font-medium">Phone · GSTIN</th>
                <th className="py-2.5 px-4 font-medium text-right">Total Purchases</th>
                <th className="py-2.5 px-4 font-medium text-right">Outstanding</th>
                <th className="py-2.5 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
              {customers.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-4">
                    <div className="font-semibold text-slate-900 dark:text-white">{c.name}</div>
                    <div className="text-[11px] text-slate-500">{c.address || '—'}</div>
                  </td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                    <div>{c.phone || '—'}</div>
                    <div className="text-[11px] font-mono">{c.gstin || 'Unregistered'}</div>
                  </td>
                  <td className="py-2.5 px-4 text-right font-medium">{formatINR(c.totalPurchases || 0)}</td>
                  <td className="py-2.5 px-4 text-right font-semibold text-amber-600 dark:text-amber-400">
                    {formatINR(c.outstandingBalance || 0)}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelected(c);
                          setPaymentRequestId(makeId('rcpt'));
                          setPayAmount(String(c.outstandingBalance || ''));
                          setPayError('');
                        }}
                        className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        Ledger / Pay
                      </button>
                      {c.phone && c.outstandingBalance > 0 && (
                        <a
                          href={`https://wa.me/${c.phone.replace(/\D/g, '')}?text=${encodeURIComponent(
                            `Hello ${c.name}, reminder from ${tenant.businessName}: Outstanding balance is ${formatINR(c.outstandingBalance)}.`
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 rounded-md border border-emerald-300 text-emerald-600"
                          title="Send WhatsApp Reminder"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={handleAdd} className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Add Customer</h3>
              <button type="button" onClick={() => setShowAdd(false)}><X className="w-4 h-4" /></button>
            </div>
            <input required placeholder="Full Name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <input placeholder="Phone Number" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <input placeholder="GSTIN (Optional)" value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono" />
            <input placeholder="Address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <input type="number" placeholder="Credit Limit (₹)" value={form.creditLimit === 0 ? '' : form.creditLimit} onChange={(e) => setForm({ ...form, creditLimit: parseFloat(e.target.value) || 0 })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-emerald-600 text-white font-semibold">Save Customer</button>
          </form>
        </div>
      )}

      {selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">{selected.name} — Ledger</h3>
                <p className="text-xs text-amber-600 font-mono-tabular">Outstanding: {formatINR(selected.outstandingBalance)}</p>
              </div>
              <button type="button" onClick={() => { setSelected(null); setPaymentRequestId(''); }}><X className="w-5 h-5" /></button>
            </div>
            <div className="flex gap-2">
              <input type="number" step="0.01" placeholder="Receive ₹" value={payAmount} onChange={(e) => { setPayAmount(e.target.value); setPaymentRequestId(makeId('rcpt')); setPayError(''); }} className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono" />
              <select value={payMethod} onChange={(e) => { setPayMethod(e.target.value); setPaymentRequestId(makeId('rcpt')); }} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="bank_transfer">Bank</option>
              </select>
              <button type="button" disabled={paymentSaving || !(selected.outstandingBalance > 0)} onClick={() => void handleReceivePayment()} className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50">{paymentSaving ? 'Saving…' : 'Record Receipt'}</button>
            </div>
            {payError && <p role="alert" className="text-xs text-rose-600">{payError}</p>}
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs tabular-nums">
              {(selected.ledger || []).length === 0 ? (
                <p className="py-6 text-center text-slate-500">No ledger transactions yet.</p>
              ) : (
                selected.ledger.map((l) => (
                  <div key={l.id} className="py-2 flex justify-between">
                    <div>
                      <span className="font-mono font-semibold">{l.reference}</span>
                      <span className="text-slate-500 ml-2">{formatDateDisplay(l.date, tenant.regionalConfig?.dateFormat)} · {l.note}</span>
                    </div>
                    <div className="text-right font-mono">
                      {l.debit > 0 && <span className="text-rose-600 mr-2">Dr {formatINR(l.debit)}</span>}
                      {l.credit > 0 && <span className="text-emerald-600">Cr {formatINR(l.credit)}</span>}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const SuppliersView: React.FC<{
  tenant: Tenant;
  suppliers: Supplier[];
  actorUid: string;
  actorName: string;
}> = ({ tenant, suppliers, actorUid, actorName }) => {
  const [showAdd, setShowAdd] = useState(false);
  const [selected, setSelected] = useState<Supplier | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('bank_transfer');
  const [payError, setPayError] = useState('');
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentRequestId, setPaymentRequestId] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '', gstin: '' });
  useEffect(() => {
    const handleNestedBack = (event: Event) => {
      if (selected) { event.preventDefault(); setSelected(null); }
      else if (showAdd) { event.preventDefault(); setShowAdd(false); }
    };
    window.addEventListener('bizbill:back', handleNestedBack);
    return () => window.removeEventListener('bizbill:back', handleNestedBack);
  }, [selected, showAdd]);


  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    await saveSupplier(tenant.id, { ...form, outstandingBalance: 0, totalSupplied: 0, ledger: [] });
    setForm({ name: '', phone: '', email: '', address: '', gstin: '' });
    setShowAdd(false);
  };

  const handlePaySupplier = async () => {
    if (!selected || paymentSaving) return;
    const amt = parseFloat(payAmount);
    const outstanding = Math.max(0, selected.outstandingBalance || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      setPayError('Enter an amount greater than ₹0.');
      return;
    }
    if (outstanding <= 0) {
      setPayError('This supplier has no payable balance.');
      return;
    }
    if (amt > outstanding + 0.009) {
      setPayError('Payout cannot exceed ' + formatINR(outstanding) + '.');
      return;
    }
    setPaymentSaving(true);
    setPayError('');
    try {
      await recordSupplierPayment(tenant.id, selected, amt, payMethod, 'Supplier payout', actorUid, actorName, paymentRequestId || makeId('pay'));
      setPayAmount('');
      setSelected(null);
      setPaymentRequestId('');
    } catch (error) {
      setPayError(error instanceof Error ? error.message : 'Could not record payout. Please try again.');
    } finally {
      setPaymentSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Suppliers & Payable Ledgers</h3>
          <p className="text-xs text-slate-500">Manage wholesale vendors, GSTINs, purchase history, and supplier payments.</p>
        </div>
        <button type="button" onClick={() => setShowAdd(true)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold">
          <Plus className="w-3.5 h-3.5" /> Add Supplier
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Supplier</th>
                <th className="py-2.5 px-4 font-medium">Contact · GSTIN</th>
                <th className="py-2.5 px-4 font-medium text-right">Total Supplied</th>
                <th className="py-2.5 px-4 font-medium text-right">Payable Due</th>
                <th className="py-2.5 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
              {suppliers.map((s) => (
                <tr key={s.id}>
                  <td className="py-2.5 px-4">
                    <div className="font-semibold text-slate-900 dark:text-white">{s.name}</div>
                    <div className="text-[11px] text-slate-500">{s.address || '—'}</div>
                  </td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                    <div>{s.phone || '—'}</div>
                    <div className="text-[11px] font-mono">{s.gstin || '—'}</div>
                  </td>
                  <td className="py-2.5 px-4 text-right font-medium">{formatINR(s.totalSupplied || 0)}</td>
                  <td className="py-2.5 px-4 text-right font-semibold text-rose-600">{formatINR(s.outstandingBalance || 0)}</td>
                  <td className="py-2.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(s);
                        setPaymentRequestId(makeId('pay'));
                        setPayAmount(String(s.outstandingBalance || ''));
                        setPayError('');
                      }}
                      className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium"
                    >
                      Ledger / Pay
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={handleAdd} className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Add Supplier</h3>
              <button type="button" onClick={() => setShowAdd(false)}><X className="w-4 h-4" /></button>
            </div>
            <input required placeholder="Supplier / Company Name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <input placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <input placeholder="GSTIN" value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono" />
            <input placeholder="Address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-emerald-600 text-white font-semibold">Save Supplier</button>
          </form>
        </div>
      )}

      {selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">{selected.name} — Supplier Ledger</h3>
                <p className="text-xs text-rose-600 font-mono-tabular">Payable: {formatINR(selected.outstandingBalance)}</p>
              </div>
              <button type="button" onClick={() => { setSelected(null); setPaymentRequestId(''); }}><X className="w-5 h-5" /></button>
            </div>
            <div className="flex gap-2">
              <input type="number" step="0.01" placeholder="Pay ₹" value={payAmount} onChange={(e) => { setPayAmount(e.target.value); setPaymentRequestId(makeId('pay')); setPayError(''); }} className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono" />
              <select value={payMethod} onChange={(e) => { setPayMethod(e.target.value); setPaymentRequestId(makeId('pay')); }} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
                <option value="bank_transfer">Bank Transfer</option>
                <option value="upi">UPI</option>
                <option value="cash">Cash</option>
              </select>
              <button type="button" disabled={paymentSaving || !(selected.outstandingBalance > 0)} onClick={() => void handlePaySupplier()} className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50">{paymentSaving ? 'Saving…' : 'Record Payout'}</button>
            </div>
            {payError && <p role="alert" className="text-xs text-rose-600">{payError}</p>}
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs tabular-nums">
              {(selected.ledger || []).map((l) => (
                <div key={l.id} className="py-2 flex justify-between">
                  <div>
                    <span className="font-mono font-semibold">{l.reference}</span>
                    <span className="text-slate-500 ml-2">{formatDateDisplay(l.date, tenant.regionalConfig?.dateFormat)} · {l.note}</span>
                  </div>
                  <div className="font-mono">
                    {l.credit > 0 && <span className="text-rose-600 mr-2">Bill {formatINR(l.credit)}</span>}
                    {l.debit > 0 && <span className="text-emerald-600">Paid {formatINR(l.debit)}</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const ExpensesView: React.FC<{
  tenant: Tenant;
  expenses: Expense[];
  actorUid: string;
  actorName: string;
}> = ({ tenant, expenses, actorUid, actorName }) => {
  const [category, setCategory] = useState('Shop Rent');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(getTodayIST());
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [description, setDescription] = useState('');
  const [receiptRef, setReceiptRef] = useState('');
  const [savingExpense, setSavingExpense] = useState(false);
  const [expenseError, setExpenseError] = useState('');
  const expenseAttemptRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const totalExpenses = useMemo(() => expenses.reduce((s, e) => s + e.amount, 0), [expenses]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(amount);
    if (!Number.isFinite(num) || num <= 0 || savingExpense) return;
    const payload = { category, amount: num, date, paymentMethod, description, receiptRef };
    const fingerprint = JSON.stringify({ tenantId: tenant.id, ...payload });
    const previousAttempt = expenseAttemptRef.current;
    const attempt = previousAttempt?.fingerprint === fingerprint
      ? previousAttempt
      : { fingerprint, key: makeId('exp') };
    expenseAttemptRef.current = attempt;
    setSavingExpense(true);
    setExpenseError('');
    try {
      await saveExpense(tenant.id, payload, actorUid, actorName, attempt.key);
      expenseAttemptRef.current = null;
      setAmount('');
      setDescription('');
      setReceiptRef('');
    } catch (error) {
      setExpenseError(error instanceof Error ? error.message : 'Expense could not be saved. Retry without changing the form.');
    } finally {
      setSavingExpense(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Wallet className="w-4 h-4 text-emerald-600" />
            Expense Management
          </h3>
          <p className="text-xs text-slate-500 font-mono-tabular">
            Total Recorded Expenses: <strong className="text-slate-900 dark:text-white">{formatINR(totalExpenses)}</strong>
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            exportTableCSV(
              'bizbill_expenses.csv',
              ['Date', 'Category', 'Amount', 'Method', 'Reference', 'Description'],
              expenses.map((e) => [e.date, e.category, e.amount, e.paymentMethod, e.receiptRef, e.description])
            )
          }
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
        >
          <Download className="w-3.5 h-3.5" /> Export CSV
        </button>
      </div>

      <form
        onSubmit={handleAdd}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 sm:grid-cols-7 gap-3 text-xs items-end"
      >
        <label className="flex flex-col gap-1 font-medium">
          Category
          <select value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2">
            {['Shop Rent', 'Electricity & Utilities', 'Staff Salary', 'Transport & Delivery', 'Packaging & Bags', 'Equipment Maintenance', 'Miscellaneous'].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-medium">
          Amount (₹)
          <input type="number" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono" />
        </label>
        <label className="flex flex-col gap-1 font-medium">
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2" />
        </label>
        <label className="flex flex-col gap-1 font-medium">
          Payment
          <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2">
            <option value="cash">Cash</option>
            <option value="upi">UPI</option>
            <option value="bank_transfer">Bank Transfer</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 font-medium">
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Monthly bill..." className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2" />
        </label>
        <label className="flex flex-col gap-1 font-medium">
          Receipt / Reference #
          <input value={receiptRef} onChange={(e) => setReceiptRef(e.target.value)} placeholder="Transaction or receipt ID" className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2" />
        </label>
        <button type="submit" disabled={savingExpense} className="py-2 px-4 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50">
          {savingExpense ? 'Saving...' : 'Add Expense'}
        </button>
        {expenseError && <div className="sm:col-span-7 text-rose-600">{expenseError}</div>}
      </form>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Date</th>
                <th className="py-2.5 px-4 font-medium">Category</th>
                <th className="py-2.5 px-4 font-medium">Description</th>
                <th className="py-2.5 px-4 font-medium">Method</th>
                <th className="py-2.5 px-4 font-medium text-right">Amount</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
              {expenses.map((e) => (
                <tr key={e.id}>
                  <td className="py-2.5 px-4 text-slate-600">{formatDateDisplay(e.date, tenant.regionalConfig?.dateFormat)}</td>
                  <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white">{e.category}</td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">{e.description || '—'}</td>
                  <td className="py-2.5 px-4 uppercase text-slate-500">{e.paymentMethod.replace('_', ' ')}</td>
                  <td className="py-2.5 px-4 text-right font-semibold text-rose-600">{formatINR(e.amount)}</td>
                  <td className="py-2.5 px-4 text-right">
                    <button type="button" onClick={() => void deleteExpenseDoc(tenant.id, e.id)} className="text-slate-400 hover:text-rose-600">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
