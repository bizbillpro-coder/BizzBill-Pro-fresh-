import React, { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { formatDateDisplay, formatINR, getTodayIST, roundMoney } from '../engines/financial';
import { exportTableCSV, exportTableExcel, exportTablePDF } from '../engines/receiptPdf';
import type {
  Customer,
  Expense,
  Invoice,
  Product,
  Purchase,
  RolePermissions,
  StockMovement,
  Supplier,
  Tenant,
} from '../types';

interface ReportsViewProps {
  tenant: Tenant;
  invoices: Invoice[];
  products: Product[];
  purchases: Purchase[];
  customers: Customer[];
  suppliers: Supplier[];
  expenses: Expense[];
  stockMovements: StockMovement[];
  permissions: RolePermissions;
}

type ReportTab = 'sales' | 'inventory' | 'financial' | 'purchases' | 'gst';
type DatePreset = 'today' | 'week' | 'month' | 'year' | 'all' | 'custom';

function getPresetRange(preset: DatePreset, customFrom: string, customTo: string): [string, string] {
  const today = getTodayIST();
  if (preset === 'custom') return [customFrom || '2000-01-01', customTo || '2099-12-31'];
  if (preset === 'all') return ['2000-01-01', '2099-12-31'];
  if (preset === 'today') return [today, today];
  if (preset === 'month') return [`${today.slice(0, 7)}-01`, today];
  if (preset === 'year') return [`${today.slice(0, 4)}-01-01`, today];
  // week (last 7 days)
  const d = new Date();
  d.setDate(d.getDate() - 6);
  const start = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
  return [start, today];
}

export const ReportsView: React.FC<ReportsViewProps> = ({
  tenant,
  invoices,
  products,
  purchases,
  customers,
  suppliers,
  expenses,
  stockMovements,
  permissions,
}) => {
  const [tab, setTab] = useState<ReportTab>('sales');
  const [datePreset, setDatePreset] = useState<DatePreset>('month');
  const [customFrom, setCustomFrom] = useState(getTodayIST());
  const [customTo, setCustomTo] = useState(getTodayIST());

  // Sales advanced filters
  const [salesProductId, setSalesProductId] = useState('all');
  const [salesCategory, setSalesCategory] = useState('all');
  const [salesCustomerId, setSalesCustomerId] = useState('all');
  const [salesPaymentMethod, setSalesPaymentMethod] = useState('all');
  const [salesperson, setSalesperson] = useState('all');
  const [salesGroupBy, setSalesGroupBy] = useState<'invoices' | 'product' | 'category' | 'customer' | 'payment'>('invoices');

  // Inventory filters
  const [invStatus, setInvStatus] = useState<'all' | 'healthy' | 'low' | 'out'>('all');
  const [invCategory, setInvCategory] = useState('all');
  const [invProductId, setInvProductId] = useState('all');

  // Financial filters
  const [expenseCategoryFilter, setExpenseCategoryFilter] = useState('all');

  // Purchases filters
  const [purchaseSupplierId, setPurchaseSupplierId] = useState('all');

  const [fromDate, toDate] = useMemo(
    () => getPresetRange(datePreset, customFrom, customTo),
    [datePreset, customFrom, customTo]
  );

  const categories = useMemo(
    () => Array.from(new Set(products.map((p) => p.category || 'General'))).sort(),
    [products]
  );

  const salespersons = useMemo(
    () => Array.from(new Set(invoices.map((i) => i.cashierName || 'Staff'))).sort(),
    [invoices]
  );

  const expenseCategories = useMemo(
    () => Array.from(new Set(expenses.map((e) => e.category || 'General'))).sort(),
    [expenses]
  );

  // --- Filtered Sales ---
  const filteredSalesInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      if (inv.status === 'cancelled' || inv.status === 'held') return false;
      if (inv.date < fromDate || inv.date > toDate) return false;
      if (salesCustomerId !== 'all') {
        if (salesCustomerId === 'walkin' && inv.customerId) return false;
        if (salesCustomerId !== 'walkin' && inv.customerId !== salesCustomerId) return false;
      }
      if (salesPaymentMethod !== 'all' && inv.paymentMethod !== salesPaymentMethod) return false;
      if (salesperson !== 'all' && (inv.cashierName || 'Staff') !== salesperson) return false;
      if (salesProductId !== 'all' && !inv.items.some((it) => it.productId === salesProductId)) return false;
      if (salesCategory !== 'all' && !inv.items.some((it) => (it.category || 'General') === salesCategory))
        return false;
      return true;
    });
  }, [invoices, fromDate, toDate, salesCustomerId, salesPaymentMethod, salesperson, salesProductId, salesCategory]);

  const salesTableData = useMemo(() => {
    if (salesGroupBy === 'invoices') {
      return {
        headers: ['Invoice #', 'Date', 'Customer', 'Salesperson', 'Payment', 'Taxable', 'GST', 'Total'],
        rows: filteredSalesInvoices.map((i) => [
          i.invoiceNumber,
          formatDateDisplay(i.date, tenant.regionalConfig?.dateFormat),
          i.customerName || 'Walk-in',
          i.cashierName || 'Staff',
          i.paymentMethod.toUpperCase(),
          i.taxableTotal.toFixed(2),
          i.taxTotal.toFixed(2),
          i.grandTotal.toFixed(2),
        ]),
      };
    }

    if (salesGroupBy === 'product') {
      const map = new Map<string, { name: string; unit: string; qty: number; rev: number; gst: number }>();
      for (const inv of filteredSalesInvoices) {
        for (const it of inv.items) {
          if (salesProductId !== 'all' && it.productId !== salesProductId) continue;
          if (salesCategory !== 'all' && (it.category || 'General') !== salesCategory) continue;
          const prev = map.get(it.productId) || { name: it.productName, unit: it.baseUnit, qty: 0, rev: 0, gst: 0 };
          prev.qty += it.baseQty;
          prev.rev += it.lineTotal;
          prev.gst += it.taxAmount;
          map.set(it.productId, prev);
        }
      }
      return {
        headers: ['Product', 'Qty Sold', 'Unit', 'GST Collected', 'Revenue (₹)'],
        rows: Array.from(map.values()).map((v) => [
          v.name,
          v.qty.toFixed(3),
          v.unit.toUpperCase(),
          v.gst.toFixed(2),
          v.rev.toFixed(2),
        ]),
      };
    }

    if (salesGroupBy === 'category') {
      const map = new Map<string, { items: number; rev: number; gst: number }>();
      for (const inv of filteredSalesInvoices) {
        for (const it of inv.items) {
          const cat = it.category || 'General';
          if (salesCategory !== 'all' && cat !== salesCategory) continue;
          const prev = map.get(cat) || { items: 0, rev: 0, gst: 0 };
          prev.items += 1;
          prev.rev += it.lineTotal;
          prev.gst += it.taxAmount;
          map.set(cat, prev);
        }
      }
      return {
        headers: ['Category', 'Line Count', 'GST (₹)', 'Revenue (₹)'],
        rows: Array.from(map.entries()).map(([cat, v]) => [cat, v.items, v.gst.toFixed(2), v.rev.toFixed(2)]),
      };
    }

    if (salesGroupBy === 'customer') {
      const map = new Map<string, { bills: number; total: number; paid: number; due: number }>();
      for (const inv of filteredSalesInvoices) {
        const key = inv.customerName || 'Walk-in Customer';
        const prev = map.get(key) || { bills: 0, total: 0, paid: 0, due: 0 };
        prev.bills += 1;
        prev.total += inv.grandTotal;
        prev.paid += inv.amountPaid;
        prev.due += inv.balanceDue;
        map.set(key, prev);
      }
      return {
        headers: ['Customer', 'Bills', 'Billed (₹)', 'Paid (₹)', 'Due (₹)'],
        rows: Array.from(map.entries()).map(([name, v]) => [
          name,
          v.bills,
          v.total.toFixed(2),
          v.paid.toFixed(2),
          v.due.toFixed(2),
        ]),
      };
    }

    // payment-wise
    const map = new Map<string, { bills: number; total: number }>();
    for (const inv of filteredSalesInvoices) {
      const key = inv.paymentMethod.toUpperCase();
      const prev = map.get(key) || { bills: 0, total: 0 };
      prev.bills += 1;
      prev.total += inv.grandTotal;
      map.set(key, prev);
    }
    return {
      headers: ['Payment Method', 'Invoices', 'Total Amount (₹)'],
      rows: Array.from(map.entries()).map(([m, v]) => [m, v.bills, v.total.toFixed(2)]),
    };
  }, [filteredSalesInvoices, salesGroupBy, salesProductId, salesCategory, tenant.regionalConfig?.dateFormat]);

  // --- Filtered Inventory ---
  const filteredInventory = useMemo(() => {
    return products.filter((p) => {
      if (invStatus === 'out' && p.currentStock > 0) return false;
      if (invStatus === 'low' && !(p.currentStock > 0 && p.currentStock <= p.minStock)) return false;
      if (invStatus === 'healthy' && p.currentStock <= p.minStock) return false;
      if (invCategory !== 'all' && (p.category || 'General') !== invCategory) return false;
      if (invProductId !== 'all' && p.id !== invProductId) return false;
      return true;
    });
  }, [products, invStatus, invCategory, invProductId]);

  // --- Filtered Financial ---
  const financialSummary = useMemo(() => {
    const periodInv = invoices.filter(
      (i) => i.status !== 'cancelled' && i.status !== 'held' && i.date >= fromDate && i.date <= toDate
    );
    const periodExp = expenses.filter((e) => {
      if (e.date < fromDate || e.date > toDate) return false;
      if (expenseCategoryFilter !== 'all' && e.category !== expenseCategoryFilter) return false;
      return true;
    });
    const revenue = roundMoney(periodInv.reduce((s, i) => s + i.grandTotal, 0));
    const cogs = roundMoney(periodInv.reduce((s, i) => s + (i.estimatedCost || 0), 0));
    const taxCollected = roundMoney(periodInv.reduce((s, i) => s + i.taxTotal, 0));
    const grossProfit = roundMoney(revenue - taxCollected - cogs);
    const totalExpenses = roundMoney(periodExp.reduce((s, e) => s + e.amount, 0));
    const estimatedNetProfit = roundMoney(grossProfit - totalExpenses);
    const cashInflow = roundMoney(periodInv.reduce((s, i) => s + i.amountPaid, 0));
    const receivables = roundMoney(customers.reduce((s, c) => s + (c.outstandingBalance || 0), 0));
    const payables = roundMoney(suppliers.reduce((s, s2) => s + (s2.outstandingBalance || 0), 0));
    return {
      periodExp,
      revenue,
      cogs,
      taxCollected,
      grossProfit,
      totalExpenses,
      estimatedNetProfit,
      cashInflow,
      receivables,
      payables,
    };
  }, [invoices, expenses, customers, suppliers, fromDate, toDate, expenseCategoryFilter]);

  // --- Filtered Purchases ---
  const filteredPurchases = useMemo(() => {
    return purchases.filter((p) => {
      if (p.date < fromDate || p.date > toDate) return false;
      if (purchaseSupplierId !== 'all' && p.supplierId !== purchaseSupplierId) return false;
      return true;
    });
  }, [purchases, fromDate, toDate, purchaseSupplierId]);

  // --- GST & HSN Summary ---
  const gstHsnRows = useMemo(() => {
    const map = new Map<string, { rate: number; qty: number; taxable: number; cgst: number; sgst: number; igst: number; total: number }>();
    for (const inv of filteredSalesInvoices) {
      for (const it of inv.items) {
        const key = `${it.hsn || 'N/A'}|${it.gstRate}`;
        const prev = map.get(key) || { rate: it.gstRate, qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
        prev.qty += it.baseQty;
        prev.taxable += it.taxableValue;
        prev.cgst += it.cgstAmount;
        prev.sgst += it.sgstAmount;
        prev.igst += it.igstAmount;
        prev.total += it.lineTotal;
        map.set(key, prev);
      }
    }
    return Array.from(map.entries()).map(([k, v]) => {
      const [hsn] = k.split('|');
      return { hsn, ...v };
    });
  }, [filteredSalesInvoices]);

  // Unified Export Payload builder (strictly respects current tab & active filters!)
  const getActiveExportPayload = () => {
    const filterSubtitle = `${tenant.businessName} · Period: ${fromDate} to ${toDate}`;
    if (tab === 'sales') {
      return {
        filename: `bizbill_sales_${salesGroupBy}_${fromDate}_${toDate}`,
        title: `Sales Report (${salesGroupBy.toUpperCase()})`,
        subtitle: `${filterSubtitle} · Payment: ${salesPaymentMethod} · Salesperson: ${salesperson}`,
        headers: salesTableData.headers,
        rows: salesTableData.rows,
      };
    }
    if (tab === 'inventory') {
      return {
        filename: `bizbill_inventory_${invStatus}`,
        title: 'Inventory Valuation & Stock Report',
        subtitle: `${tenant.businessName} · Status: ${invStatus} · Category: ${invCategory}`,
        headers: ['Product', 'SKU', 'Category', 'Unit', 'Current Stock', 'Min Stock', 'Status', 'Cost Valuation (₹)'],
        rows: filteredInventory.map((p) => [
          p.name,
          p.sku,
          p.category,
          p.unit.toUpperCase(),
          p.currentStock.toFixed(3),
          p.minStock,
          p.currentStock <= 0 ? 'Out of Stock' : p.currentStock <= p.minStock ? 'Low Stock' : 'Healthy',
          (Math.max(0, p.currentStock) * (p.purchasePrice || p.sellingPrice)).toFixed(2),
        ]),
      };
    }
    if (tab === 'financial') {
      return {
        filename: `bizbill_financial_${fromDate}_${toDate}`,
        title: 'Financial P&L & Expense Report',
        subtitle: `${filterSubtitle} · Expense Category: ${expenseCategoryFilter}`,
        headers: ['Date', 'Expense Category', 'Method', 'Description', 'Amount (₹)'],
        rows: [
          ['SUMMARY', 'Gross Revenue', '', '', financialSummary.revenue.toFixed(2)],
          ['SUMMARY', 'Estimated COGS', '', '', financialSummary.cogs.toFixed(2)],
          ['SUMMARY', 'Gross Profit', '', '', financialSummary.grossProfit.toFixed(2)],
          ['SUMMARY', 'Total Filtered Expenses', '', '', financialSummary.totalExpenses.toFixed(2)],
          ['SUMMARY', 'Estimated Net Profit', '', '', financialSummary.estimatedNetProfit.toFixed(2)],
          ...financialSummary.periodExp.map((e) => [
            e.date,
            e.category,
            e.paymentMethod,
            e.description || '—',
            e.amount.toFixed(2),
          ]),
        ],
      };
    }
    if (tab === 'purchases') {
      return {
        filename: `bizbill_purchases_${fromDate}_${toDate}`,
        title: 'Purchase & Returns Report',
        subtitle: filterSubtitle,
        headers: ['Bill #', 'Date', 'Type', 'Supplier', 'Tax (₹)', 'Total (₹)', 'Paid (₹)', 'Status'],
        rows: filteredPurchases.map((p) => [
          p.purchaseNumber,
          p.date,
          p.type.toUpperCase(),
          p.supplierName,
          p.taxTotal.toFixed(2),
          p.grandTotal.toFixed(2),
          p.amountPaid.toFixed(2),
          p.paymentStatus,
        ]),
      };
    }
    return {
      filename: `bizbill_gst_hsn_${fromDate}_${toDate}`,
      title: 'Indian GST & HSN Summary Report',
      subtitle: `${filterSubtitle} · GSTIN: ${tenant.gstin || 'N/A'}`,
      headers: ['HSN/SAC', 'GST %', 'Qty', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Invoice Total'],
      rows: gstHsnRows.map((r) => [
        r.hsn,
        `${r.rate}%`,
        r.qty.toFixed(3),
        r.taxable.toFixed(2),
        r.cgst.toFixed(2),
        r.sgst.toFixed(2),
        r.igst.toFixed(2),
        r.total.toFixed(2),
      ]),
    };
  };

  const handleExport = (kind: 'csv' | 'excel' | 'pdf') => {
    if (!permissions.exportReports) return;
    const p = getActiveExportPayload();
    if (kind === 'csv') exportTableCSV(p.filename, p.headers, p.rows);
    else if (kind === 'excel') exportTableExcel(p.filename, p.title, p.headers, p.rows);
    else exportTablePDF(p.filename, p.title, p.subtitle, p.headers, p.rows);
  };

  return (
    <div className="space-y-4">
      {/* Report Tabs + Export Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 overflow-x-auto">
          {(
            [
              ['sales', 'Sales Reports'],
              ['inventory', 'Inventory Reports'],
              ['financial', 'Financial P&L'],
              ['purchases', 'Purchases'],
              ['gst', 'GST & HSN'],
            ] as [ReportTab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition ${
                tab === k
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {permissions.exportReports && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('pdf')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-xs font-medium hover:opacity-90"
            >
              <FileText className="w-3.5 h-3.5" /> PDF
            </button>
            <button
              type="button"
              onClick={() => handleExport('excel')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" /> Excel
            </button>
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
          </div>
        )}
      </div>

      {/* Filter Control Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs">
        {tab !== 'inventory' && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-500">Date Range:</span>
            {(['today', 'week', 'month', 'year', 'all', 'custom'] as DatePreset[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setDatePreset(p)}
                className={`px-2.5 py-1 rounded-md border text-xs font-medium capitalize transition ${
                  datePreset === p
                    ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {p === 'custom' ? 'Custom Date Range' : p}
              </button>
            ))}
            {datePreset === 'custom' && (
              <div className="flex items-center gap-2 ml-2">
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs"
                />
              </div>
            )}
          </div>
        )}

        {/* Sales Specific Advanced Filters */}
        {(tab === 'sales' || tab === 'gst') && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 pt-1">
            <select value={salesProductId} onChange={(e) => setSalesProductId(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Products</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={salesCategory} onChange={(e) => setSalesCategory(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select value={salesCustomerId} onChange={(e) => setSalesCustomerId(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Customers</option>
              <option value="walkin">Walk-in Customers</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select value={salesPaymentMethod} onChange={(e) => setSalesPaymentMethod(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Payment Methods</option>
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="debit_card">Debit Card</option>
              <option value="credit_card">Credit Card</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="credit">Credit</option>
              <option value="split">Split</option>
            </select>
            <select value={salesperson} onChange={(e) => setSalesperson(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Salespersons</option>
              {salespersons.map((sp) => <option key={sp} value={sp}>{sp}</option>)}
            </select>
            {tab === 'sales' && (
              <select value={salesGroupBy} onChange={(e) => setSalesGroupBy(e.target.value as any)} className="rounded-lg border border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/30 px-2.5 py-1.5 font-medium">
                <option value="invoices">View: Invoice-Wise</option>
                <option value="product">View: Product-Wise</option>
                <option value="category">View: Category-Wise</option>
                <option value="customer">View: Customer-Wise</option>
                <option value="payment">View: Payment-Wise</option>
              </select>
            )}
          </div>
        )}

        {/* Inventory Filters */}
        {tab === 'inventory' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <select value={invStatus} onChange={(e) => setInvStatus(e.target.value as any)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Stock Statuses</option>
              <option value="healthy">In Stock (Healthy)</option>
              <option value="low">Low Stock</option>
              <option value="out">Out of Stock</option>
            </select>
            <select value={invCategory} onChange={(e) => setInvCategory(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select value={invProductId} onChange={(e) => setInvProductId(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5">
              <option value="all">All Products</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        )}

        {/* Financial Filters */}
        {tab === 'financial' && (
          <div className="flex items-center gap-3">
            <span className="font-medium text-slate-500">Expense Category:</span>
            <select value={expenseCategoryFilter} onChange={(e) => setExpenseCategoryFilter(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5">
              <option value="all">All Expense Categories</option>
              {expenseCategories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        )}

        {/* Purchases Filters */}
        {tab === 'purchases' && (
          <div className="flex items-center gap-3">
            <span className="font-medium text-slate-500">Supplier:</span>
            <select value={purchaseSupplierId} onChange={(e) => setPurchaseSupplierId(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5">
              <option value="all">All Suppliers</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}
      </div>

      {/* Report Content Views */}
      {tab === 'sales' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono-tabular">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] font-sans text-slate-500">Filtered Invoices</div>
              <div className="text-lg font-bold">{filteredSalesInvoices.length}</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] font-sans text-slate-500">Total Sales</div>
              <div className="text-lg font-bold text-emerald-600">
                {formatINR(filteredSalesInvoices.reduce((s, i) => s + i.grandTotal, 0))}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] font-sans text-slate-500">GST Collected</div>
              <div className="text-lg font-bold">
                {formatINR(filteredSalesInvoices.reduce((s, i) => s + i.taxTotal, 0))}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
              <div className="text-[11px] font-sans text-slate-500">Est. Profit</div>
              <div className="text-lg font-bold text-blue-600 dark:text-blue-400">
                {formatINR(filteredSalesInvoices.reduce((s, i) => s + (i.estimatedProfit || 0), 0))}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  {salesTableData.headers.map((h) => (
                    <th key={h} className="py-2.5 px-4 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {salesTableData.rows.length === 0 ? (
                  <tr>
                    <td colSpan={salesTableData.headers.length} className="py-10 text-center text-slate-500">
                      No sales match the applied filters.
                    </td>
                  </tr>
                ) : (
                  salesTableData.rows.map((r, i) => (
                    <tr key={i}>
                      {r.map((cell, ci) => (
                        <td key={ci} className="py-2.5 px-4">{cell}</td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'inventory' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Product</th>
                  <th className="py-2.5 px-4 font-medium">Category</th>
                  <th className="py-2.5 px-4 font-medium text-right">Stock</th>
                  <th className="py-2.5 px-4 font-medium text-right">Min Stock</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Cost Valuation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredInventory.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white">{p.name}</td>
                    <td className="py-2.5 px-4 text-slate-500">{p.category}</td>
                    <td className="py-2.5 px-4 text-right font-mono font-semibold">
                      {p.currentStock.toFixed(p.isWeightBased ? 3 : 0)} {p.unit.toUpperCase()}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-500">{p.minStock}</td>
                    <td className="py-2.5 px-4">
                      <span className={p.currentStock <= 0 ? 'text-rose-600 font-semibold' : p.currentStock <= p.minStock ? 'text-amber-600 font-semibold' : 'text-emerald-600'}>
                        {p.currentStock <= 0 ? 'Out of Stock' : p.currentStock <= p.minStock ? 'Low Stock' : 'Healthy'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-semibold">
                      {formatINR(Math.max(0, p.currentStock) * (p.purchasePrice || p.sellingPrice))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <h4 className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
              Recent Weight-Based Stock Movements ({stockMovements.filter((m) => m.unit === 'kg' || m.unit === 'g' || m.unit === 'l' || m.unit === 'ml').length})
            </h4>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs tabular-nums">
              {stockMovements
                .filter((m) => ['kg', 'g', 'l', 'ml'].includes(m.unit))
                .slice(0, 10)
                .map((m) => (
                  <div key={m.id} className="py-2 flex justify-between">
                    <span>
                      <strong>{m.productName}</strong> · {m.reference} ({m.type})
                    </span>
                    <span className={`font-mono font-semibold ${m.quantityDelta < 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                      {m.quantityDelta >= 0 ? '+' : ''}{m.quantityDelta.toFixed(3)} {m.unit.toUpperCase()}
                    </span>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'financial' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono-tabular">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs font-sans text-slate-500">Revenue</div>
              <div className="text-xl font-bold mt-1">{formatINR(financialSummary.revenue)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs font-sans text-slate-500">Gross Profit (Excl. GST)</div>
              <div className="text-xl font-bold text-emerald-600 mt-1">{formatINR(financialSummary.grossProfit)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs font-sans text-slate-500">Filtered Expenses</div>
              <div className="text-xl font-bold text-rose-600 mt-1">{formatINR(financialSummary.totalExpenses)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-xs font-sans text-slate-500">Estimated Net Profit</div>
              <div className="text-xl font-bold text-blue-600 dark:text-blue-400 mt-1">{formatINR(financialSummary.estimatedNetProfit)}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono-tabular text-xs">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="font-sans text-slate-500">Cash & Digital Inflow</div>
              <div className="text-base font-bold mt-0.5">{formatINR(financialSummary.cashInflow)}</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="font-sans text-slate-500">Customer Receivables</div>
              <div className="text-base font-bold text-amber-600 mt-0.5">{formatINR(financialSummary.receivables)}</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="font-sans text-slate-500">Supplier Payables</div>
              <div className="text-base font-bold text-rose-600 mt-0.5">{formatINR(financialSummary.payables)}</div>
            </div>
          </div>
        </div>
      )}

      {tab === 'purchases' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Bill #</th>
                <th className="py-2.5 px-4 font-medium">Date</th>
                <th className="py-2.5 px-4 font-medium">Type</th>
                <th className="py-2.5 px-4 font-medium">Supplier</th>
                <th className="py-2.5 px-4 font-medium text-right">Tax</th>
                <th className="py-2.5 px-4 font-medium text-right">Total</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredPurchases.map((p) => (
                <tr key={p.id}>
                  <td className="py-2.5 px-4 font-mono font-semibold">{p.purchaseNumber}</td>
                  <td className="py-2.5 px-4">{formatDateDisplay(p.date, tenant.regionalConfig?.dateFormat)}</td>
                  <td className="py-2.5 px-4 uppercase">{p.type}</td>
                  <td className="py-2.5 px-4">{p.supplierName}</td>
                  <td className="py-2.5 px-4 text-right">{formatINR(p.taxTotal)}</td>
                  <td className="py-2.5 px-4 text-right font-semibold">{formatINR(p.grandTotal)}</td>
                  <td className="py-2.5 px-4 capitalize">{p.paymentStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'gst' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">HSN / SAC</th>
                <th className="py-2.5 px-4 font-medium text-right">GST Rate</th>
                <th className="py-2.5 px-4 font-medium text-right">Qty</th>
                <th className="py-2.5 px-4 font-medium text-right">Taxable Value</th>
                <th className="py-2.5 px-4 font-medium text-right">CGST</th>
                <th className="py-2.5 px-4 font-medium text-right">SGST</th>
                <th className="py-2.5 px-4 font-medium text-right">IGST</th>
                <th className="py-2.5 px-4 font-medium text-right">Total Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {gstHsnRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">No GST transactions in selected range.</td>
                </tr>
              ) : (
                gstHsnRows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-2.5 px-4 font-mono font-semibold">{r.hsn}</td>
                    <td className="py-2.5 px-4 text-right">{r.rate}%</td>
                    <td className="py-2.5 px-4 text-right font-mono">{r.qty.toFixed(3)}</td>
                    <td className="py-2.5 px-4 text-right">{formatINR(r.taxable)}</td>
                    <td className="py-2.5 px-4 text-right">{formatINR(r.cgst)}</td>
                    <td className="py-2.5 px-4 text-right">{formatINR(r.sgst)}</td>
                    <td className="py-2.5 px-4 text-right">{formatINR(r.igst)}</td>
                    <td className="py-2.5 px-4 text-right font-semibold">{formatINR(r.total)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
