import React, { useMemo } from 'react';
import {
  ArrowRight,
  BarChart3,
  Package,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDateDisplay, formatINR, getTodayIST } from '../engines/financial';
import { t, type Language } from '../i18n/translations';
import type {
  Customer,
  Expense,
  Invoice,
  Product,
  Purchase,
  Supplier,
  Tenant,
} from '../types';

interface DashboardViewProps {
  tenant: Tenant;
  products: Product[];
  invoices: Invoice[];
  purchases: Purchase[];
  customers: Customer[];
  suppliers: Supplier[];
  expenses: Expense[];
  lang: Language;
  actorName: string;
  isOnline: boolean;
  pendingSyncCount: number;
  onNavigate: (tab: string) => void;
  onViewInvoice: (invoice: Invoice) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  tenant,
  products,
  invoices,
  purchases,
  customers,
  suppliers,
  expenses,
  lang,
  actorName,
  isOnline,
  pendingSyncCount,
  onNavigate,
  onViewInvoice,
}) => {
  const today = getTodayIST();
  const currentMonth = today.slice(0, 7);

  const metrics = useMemo(() => {
    const validInvoices = invoices.filter((i) => i.status !== 'cancelled' && i.status !== 'held');
    const todayInv = validInvoices.filter((i) => i.date === today);
    const monthInv = validInvoices.filter((i) => i.date.startsWith(currentMonth));

    const todaySales = todayInv.reduce((s, i) => s + i.grandTotal, 0);
    const todayProfit = todayInv.reduce((s, i) => s + (i.estimatedProfit || 0), 0);
    const monthlySales = monthInv.reduce((s, i) => s + i.grandTotal, 0);

    const todayPurchases = purchases
      .filter((p) => p.type === 'purchase' && p.date === today)
      .reduce((s, p) => s + p.grandTotal, 0);

    const totalOutstanding = customers.reduce((s, c) => s + (c.outstandingBalance || 0), 0);

    let cashSales = 0;
    let upiSales = 0;
    let cardSales = 0;

    for (const inv of monthInv) {
      if (inv.paymentSplits && inv.paymentSplits.length > 0) {
        for (const sp of inv.paymentSplits) {
          if (sp.method === 'cash') cashSales += sp.amount;
          else if (sp.method === 'upi') upiSales += sp.amount;
          else if (sp.method === 'debit_card' || sp.method === 'credit_card' || sp.method === 'bank_transfer')
            cardSales += sp.amount;
        }
      } else {
        if (inv.paymentMethod === 'cash') cashSales += inv.amountPaid;
        else if (inv.paymentMethod === 'upi') upiSales += inv.amountPaid;
        else if (inv.paymentMethod === 'debit_card' || inv.paymentMethod === 'credit_card' || inv.paymentMethod === 'bank_transfer')
          cardSales += inv.amountPaid;
      }
    }

    const lowStock = products.filter((p) => p.currentStock > 0 && p.currentStock <= p.minStock);
    const outOfStock = products.filter((p) => p.currentStock <= 0);
    const inventoryValue = products.reduce(
      (s, p) => s + Math.max(0, p.currentStock) * (p.purchasePrice || p.sellingPrice),
      0
    );
    const monthlyExpenses = expenses
      .filter((e) => e.date.startsWith(currentMonth))
      .reduce((s, e) => s + e.amount, 0);

    // 7-day trend chart data
    const last7: { day: string; sales: number; purchases: number }[] = [];
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
      const label = iso.slice(5);
      const daySales = validInvoices
        .filter((i) => i.date === iso)
        .reduce((s, i) => s + i.grandTotal, 0);
      const dayPur = purchases
        .filter((p) => p.type === 'purchase' && p.date === iso)
        .reduce((s, p) => s + p.grandTotal, 0);
      last7.push({ day: label, sales: Number(daySales.toFixed(2)), purchases: Number(dayPur.toFixed(2)) });
    }

    const paymentChart = [
      { name: 'Cash', amount: Number(cashSales.toFixed(2)) },
      { name: 'UPI', amount: Number(upiSales.toFixed(2)) },
      { name: 'Card / Bank', amount: Number(cardSales.toFixed(2)) },
      { name: 'Credit Due', amount: Number(totalOutstanding.toFixed(2)) },
    ];

    return {
      todaySales,
      todayPurchases,
      todayProfit,
      monthlySales,
      monthlyExpenses,
      totalOutstanding,
      cashSales,
      upiSales,
      cardSales,
      lowStock,
      outOfStock,
      inventoryValue,
      last7,
      paymentChart,
      recentInvoices: invoices.slice(0, 8),
    };
  }, [invoices, purchases, products, customers, expenses, today, currentMonth]);

  const hour = Number(new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    hour12: false,
  }).format(new Date()));
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const localTime = new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-base font-bold text-slate-900 dark:text-white">{greeting}{actorName ? `, ${actorName}` : ''}</div>
          <div className="text-xs text-slate-500 mt-1">{tenant.businessName} · {today} · {localTime} IST</div>
        </div>
        <div className="flex items-center gap-2 text-xs font-semibold">
          <span className={`rounded-full px-2.5 py-1 ${isOnline ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'}`}>
            {isOnline ? 'Online' : 'Offline'}
          </span>
          <span className="rounded-full px-2.5 py-1 bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            {pendingSyncCount < 0 ? 'Sync status unavailable' : pendingSyncCount === 0 ? 'All changes synced' : `${pendingSyncCount} pending sync`}
          </span>
        </div>
      </div>
      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {t(lang, 'todaySales')}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white font-mono-tabular">
            {formatINR(metrics.todaySales)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Monthly: <span className="font-medium text-slate-700 dark:text-slate-300 tabular-nums">{formatINR(metrics.monthlySales)}</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {t(lang, 'estimatedProfit')}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono-tabular">
            {formatINR(metrics.todayProfit)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Today Purchases: <span className="font-medium text-slate-700 dark:text-slate-300 tabular-nums">{formatINR(metrics.todayPurchases)}</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {t(lang, 'totalOutstanding')}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-amber-600 dark:text-amber-400 font-mono-tabular">
            {formatINR(metrics.totalOutstanding)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            {customers.length} {t(lang, 'totalCustomers')} · {suppliers.length} {t(lang, 'totalSuppliers')}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Inventory Health
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white font-mono-tabular">
            {products.length} <span className="text-sm font-normal text-slate-500">SKUs</span>
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
            <span className="text-amber-600 dark:text-amber-400 font-medium">
              {metrics.lowStock.length} {t(lang, 'lowStock')}
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-rose-600 dark:text-rose-400 font-medium">
              {metrics.outOfStock.length} {t(lang, 'outOfStock')}
            </span>
          </div>
        </div>
      </div>

      {/* Payment Channels & Inventory Valuation Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: `${t(lang, 'cashSales')} (Month)`, value: formatINR(metrics.cashSales) },
          { label: `${t(lang, 'upiSales')} (Month)`, value: formatINR(metrics.upiSales) },
          { label: `${t(lang, 'cardSales')} (Month)`, value: formatINR(metrics.cardSales) },
          { label: 'Inventory Valuation', value: formatINR(metrics.inventoryValue) },
          { label: 'Monthly Expenses', value: formatINR(metrics.monthlyExpenses) },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-3"
          >
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{item.label}</div>
            <div className="mt-1 text-base font-semibold text-slate-900 dark:text-white font-mono-tabular">
              {item.value}
            </div>
          </div>
        ))}
      </div>

      {/* Charts Section */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-emerald-600" />
                Sales vs Purchases (Last 7 Days)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Daily gross billing and supplier restocking trend
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
            >
              Full Reports <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={metrics.last7}>
                <CartesianGrid strokeDasharray="3 3" stroke="#94a3b825" />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} stroke="#64748b" />
                <YAxis tick={{ fontSize: 11 }} stroke="#64748b" />
                <Tooltip
                  formatter={(v: unknown) => formatINR(Number(v || 0))}
                  contentStyle={{
                    borderRadius: '8px',
                    border: '1px solid #334155',
                    backgroundColor: '#0f172a',
                    color: '#f8fafc',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="sales"
                  name="Sales"
                  stroke="#059669"
                  fill="#05966925"
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="purchases"
                  name="Purchases"
                  stroke="#2563eb"
                  fill="#2563eb18"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-slate-600 dark:text-slate-300" />
              Payment Mix (This Month)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Cash, UPI, Card/Bank & Credit dues
            </p>
          </div>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={metrics.paymentChart}>
                <CartesianGrid strokeDasharray="3 3" stroke="#94a3b825" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} stroke="#64748b" />
                <YAxis tick={{ fontSize: 11 }} stroke="#64748b" />
                <Tooltip
                  formatter={(v: unknown) => formatINR(Number(v || 0))}
                  contentStyle={{
                    borderRadius: '8px',
                    border: '1px solid #334155',
                    backgroundColor: '#0f172a',
                    color: '#f8fafc',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="amount" name="Amount" fill="#059669" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Bottom Grid: Recent Invoices & Low Stock Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              {t(lang, 'recentInvoices')}
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('pos')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 transition whitespace-nowrap"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              New POS Bill
            </button>
          </div>
          {metrics.recentInvoices.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm text-slate-500 dark:text-slate-400">
                No invoices created yet. Launch the POS Billing Counter to issue your first GST or weight-based bill.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('pos')}
                className="mt-3 px-4 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-xs font-medium"
              >
                Open POS Counter
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Invoice #</th>
                    <th className="py-2.5 px-4 font-medium">Date</th>
                    <th className="py-2.5 px-4 font-medium">Customer</th>
                    <th className="py-2.5 px-4 font-medium">Payment</th>
                    <th className="py-2.5 px-4 font-medium text-right">Total</th>
                    <th className="py-2.5 px-4 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                  {metrics.recentInvoices.map((inv) => (
                    <tr
                      key={inv.id}
                      onClick={() => onViewInvoice(inv)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer transition"
                    >
                      <td className="py-2.5 px-4 font-mono font-medium text-slate-900 dark:text-white">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                        {formatDateDisplay(inv.date, tenant.regionalConfig?.dateFormat)}
                      </td>
                      <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200">
                        {inv.customerName || 'Walk-in'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 uppercase">
                        {inv.paymentMethod.replace('_', ' ')}
                      </td>
                      <td className="py-2.5 px-4 text-right font-semibold text-slate-900 dark:text-white">
                        {formatINR(inv.grandTotal)}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <span
                          className={`font-medium capitalize ${
                            inv.status === 'paid'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : inv.status === 'cancelled'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Low / Out of Stock Watchlist */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Package className="w-4 h-4 text-amber-600" />
              Inventory Alerts
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('products')}
              className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              Manage Stock
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
            {[...metrics.outOfStock, ...metrics.lowStock].length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                All products are stocked above minimum reorder levels.
              </div>
            ) : (
              [...metrics.outOfStock, ...metrics.lowStock].slice(0, 10).map((p) => (
                <div key={p.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-white truncate">
                      {p.name}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {p.category} · Min {p.minStock} {p.unit.toUpperCase()}
                    </div>
                  </div>
                  <div className="text-right shrink-0 font-mono-tabular">
                    <div
                      className={`text-xs font-semibold ${
                        p.currentStock <= 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {p.currentStock.toFixed(p.isWeightBased ? 3 : 0)} {p.unit.toUpperCase()}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {p.currentStock <= 0 ? 'Out of stock' : 'Low stock'}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
