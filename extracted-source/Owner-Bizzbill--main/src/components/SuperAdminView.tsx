import React, { useEffect, useMemo, useRef, useState } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import {
  Building2,
  Check,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { formatINR, getTodayIST } from '../engines/financial';
import { db, FIREBASE_PROJECT_ID, normalizeClientUserId } from '../lib/firebase';
import {
  superAdminCreateTenant,
  superAdminDeleteTenant,
  superAdminRecordPaymentAndRenew,
  superAdminUpdateTenant,
  toSubscriptionExpiryDate,
} from '../services/firestoreService';
import type { PlanStatus, PlanType, SubscriptionPayment, Tenant } from '../types';

interface SuperAdminViewProps {
  tenants: Tenant[];
  payments: SubscriptionPayment[];
  onRefresh: () => void;
}

const DEFAULT_PLAN_PRICES: Record<PlanType, { fee: number; days: number; label: string }> = {
  trial: { fee: 0, days: 14, label: '14-Day Free Trial' },
  monthly: { fee: 999, days: 30, label: 'Monthly (₹999)' },
  quarterly: { fee: 2699, days: 90, label: 'Quarterly (₹2,699)' },
  half_yearly: { fee: 4999, days: 180, label: 'Half-Yearly (₹4,999)' },
  yearly: { fee: 8999, days: 365, label: 'Yearly (₹8,999)' },
};

function generateStrongPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%';
  const all = upper + lower + digits + symbols;
  const arr = new Uint32Array(10);
  crypto.getRandomValues(arr);
  let pwd =
    upper[arr[0] % upper.length] +
    lower[arr[1] % lower.length] +
    digits[arr[2] % digits.length] +
    symbols[arr[3] % symbols.length];
  for (let i = 4; i < 10; i++) {
    pwd += all[arr[i] % all.length];
  }
  return pwd;
}

export const SuperAdminView: React.FC<SuperAdminViewProps> = ({
  tenants,
  payments,
  onRefresh,
}) => {
  const [subTab, setSubTab] = useState<'clients' | 'payments'>('clients');
  const subTabHistoryRef = useRef<Array<'clients' | 'payments'>>([]);
  const navigateSubTab = (next: 'clients' | 'payments') => {
    if (next === subTab) return;
    subTabHistoryRef.current.push(subTab);
    setSubTab(next);
  };
  const [tenantSearch, setTenantSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [showPassword, setShowPassword] = useState(true);

  // One-time credentials handover modal (password is NEVER persisted to Firestore)
  const [issuedCreds, setIssuedCreds] = useState<{
    businessName: string;
    clientUserId: string;
    password: string;
    planLabel: string;
    expiresAt: string;
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Tenant | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [payTarget, setPayTarget] = useState<Tenant | null>(null);
  const [payPlan, setPayPlan] = useState<PlanType>('monthly');
  const [payRef, setPayRef] = useState('');
  const [customPayPrice, setCustomPayPrice] = useState('');
  const [customPayDays, setCustomPayDays] = useState('');
  const [payError, setPayError] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [planPrices, setPlanPrices] = useState(DEFAULT_PLAN_PRICES);
  const [showPricing, setShowPricing] = useState(false);
  const [savingPricing, setSavingPricing] = useState(false);
  const [pricingMessage, setPricingMessage] = useState('');
  // Keep the field as text while editing so clearing it never snaps back to zero.
  const [dayInputs, setDayInputs] = useState<Record<string, string>>({});
  const [pricingDrafts, setPricingDrafts] = useState<Record<PlanType, { fee: string; days: string }>>({
    trial: { fee: '', days: '' }, monthly: { fee: '', days: '' }, quarterly: { fee: '', days: '' },
    half_yearly: { fee: '', days: '' }, yearly: { fee: '', days: '' },
  });

  const latestPaymentDateByTenant = useMemo(() => {
    const latest = new Map<string, string>();
    for (const payment of payments) {
      const current = latest.get(payment.tenantId);
      if (!current || payment.date > current) latest.set(payment.tenantId, payment.date);
    }
    return latest;
  }, [payments]);

  // Backfill existing tenants so Firestore can enforce expiry server-side.
  const expiryBackfillRef = useRef(new Set<string>());
  useEffect(() => {
    const legacyTenants = tenants.filter((tenant) =>
      !tenant.subscriptionExpiryAt && tenant.subscriptionEndsAt && !expiryBackfillRef.current.has(tenant.id)
    );
    if (legacyTenants.length === 0) return;
    legacyTenants.forEach((tenant) => expiryBackfillRef.current.add(tenant.id));
    void Promise.all(legacyTenants.map((tenant) =>
      superAdminUpdateTenant(tenant.id, {
        subscriptionExpiryAt: toSubscriptionExpiryDate(tenant.subscriptionEndsAt),
      })
    )).then(onRefresh).catch((error) => {
      legacyTenants.forEach((tenant) => expiryBackfillRef.current.delete(tenant.id));
      console.error('Unable to migrate subscription expiry timestamps', error);
    });
  }, [tenants, onRefresh]);

  useEffect(() => {
    let alive = true;
    getDoc(doc(db, 'systemSettings', 'subscriptionPlans')).then((snap) => {
      if (!alive || !snap.exists()) return;
      const saved = snap.data().plans as Partial<typeof DEFAULT_PLAN_PRICES> | undefined;
      if (saved) setPlanPrices((current) => ({
        trial: { ...current.trial, ...(saved.trial || {}) },
        monthly: { ...current.monthly, ...(saved.monthly || {}) },
        quarterly: { ...current.quarterly, ...(saved.quarterly || {}) },
        half_yearly: { ...current.half_yearly, ...(saved.half_yearly || {}) },
        yearly: { ...current.yearly, ...(saved.yearly || {}) },
      }));
    }).catch((error) => console.error('Unable to load subscription pricing', error));
    return () => { alive = false; };
  }, []);

  const savePricing = async () => {
    const nextPlans = Object.fromEntries(
      (Object.keys(planPrices) as PlanType[]).map((key) => {
        const feeRaw = pricingDrafts[key].fee.trim();
        const daysRaw = pricingDrafts[key].days.trim();
        return [key, {
          ...planPrices[key],
          fee: feeRaw === '' ? Number.NaN : Number(feeRaw),
          days: daysRaw === '' ? Number.NaN : Number(daysRaw),
        }];
      })
    ) as typeof planPrices;
    if (Object.values(nextPlans).some((plan) => !Number.isFinite(plan.fee) || plan.fee < 0 || !Number.isInteger(plan.days) || plan.days < 1)) {
      setPricingMessage('Enter a valid non-negative price and at least 1 subscription day for every plan.');
      return;
    }
    setSavingPricing(true);
    setPricingMessage('');
    try {
      await setDoc(doc(db, 'systemSettings', 'subscriptionPlans'), {
        plans: nextPlans,
        updatedAt: new Date().toISOString(),
      });
      setPlanPrices(nextPlans);
      setPricingDrafts(Object.fromEntries(
        (Object.keys(nextPlans) as PlanType[]).map((key) => [key, {
          fee: String(nextPlans[key].fee), days: String(nextPlans[key].days),
        }])
      ) as typeof pricingDrafts);
      setPricingMessage('Subscription pricing saved. New accounts and payments will use these rates.');
    } catch (error) {
      setPricingMessage(error instanceof Error ? error.message : 'Unable to save pricing.');
    } finally {
      setSavingPricing(false);
    }
  };

  // Android Back dismisses one Super Admin dialog at a time, without
  // navigating away from the underlying client/payment screen.
  useEffect(() => {
    const handleNestedBack = (event: Event) => {
      if (issuedCreds) {
        event.preventDefault();
        setIssuedCreds(null);
      } else if (deleteTarget) {
        event.preventDefault();
        setDeleteTarget(null);
        setDeleteConfirmText('');
      } else if (payTarget) {
        event.preventDefault();
        setPayTarget(null);
      } else if (showCreate) {
        event.preventDefault();
        setShowCreate(false);
      } else if (showPricing) {
        event.preventDefault();
        setShowPricing(false);
      } else if (subTabHistoryRef.current.length) {
        event.preventDefault();
        setSubTab(subTabHistoryRef.current.pop()!);
      }
    };
    window.addEventListener('bizbill:back', handleNestedBack);
    return () => window.removeEventListener('bizbill:back', handleNestedBack);
  }, [issuedCreds, deleteTarget, payTarget, showCreate, showPricing]);

  const [form, setForm] = useState({
    businessName: '',
    businessType: 'Supermarket',
    clientUserId: '',
    password: '',
    contactEmail: '',
    phone: '',
    gstin: '',
    address: '',
    state: 'Karnataka',
    planType: 'monthly' as PlanType,
    planStatus: 'active' as PlanStatus,
  });

  const filteredTenants = useMemo(() => {
    const query = tenantSearch.trim().toLowerCase();
    if (!query) return tenants;
    return tenants.filter((tenant) => [tenant.businessName, tenant.phone, tenant.gstin, tenant.clientUserId, tenant.ownerEmail, tenant.email, tenant.id].some((value) => (value || '').toLowerCase().includes(query)));
  }, [tenants, tenantSearch]);

  const stats = useMemo(() => {
    const active = tenants.filter((t) => t.planStatus === 'active').length;
    const trial = tenants.filter((t) => t.planStatus === 'trial').length;
    const suspended = tenants.filter(
      (t) => t.planStatus === 'suspended' || t.planStatus === 'inactive' || t.planStatus === 'expired'
    ).length;
    const collectedRevenue = payments.reduce((s, p) => s + p.amount, 0);
    const estMrr = tenants
      .filter((t) => t.planStatus === 'active')
      .reduce((s, t) => s + (t.monthlyFee || 999), 0);
    return { active, trial, suspended, collectedRevenue, estMrr };
  }, [tenants, payments]);

  const suggestUserId = () => {
    const base = form.businessName
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 12);
    const suffix = String(Math.floor(10 + Math.random() * 89));
    setForm((prev) => ({ ...prev, clientUserId: `${base || 'shop'}${suffix}` }));
  };

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    if (!form.businessName.trim() || !form.clientUserId.trim() || !form.password) return;
    if (form.password.length < 6) {
      setCreateError('Password must be at least 6 characters.');
      return;
    }

    setCreating(true);
    try {
      const planMeta = planPrices[form.planType];
      const endsAt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + planMeta.days * 86400000));
      const plainPasswordSnapshot = form.password;
      const result = await superAdminCreateTenant({
        businessName: form.businessName,
        businessType: form.businessType,
        clientUserId: form.clientUserId,
        password: form.password,
        contactEmail: form.contactEmail,
        phone: form.phone,
        gstin: form.gstin,
        address: form.address,
        state: form.state,
        planType: form.planType,
        planStatus: form.planType === 'trial' ? 'trial' : form.planStatus,
        monthlyFee: form.planType === 'trial' ? 0 : planPrices[form.planType].fee,
        subscriptionEndsAt: endsAt,
      });

      setShowCreate(false);
      setIssuedCreds({
        businessName: form.businessName.trim(),
        clientUserId: result.clientUserId,
        password: plainPasswordSnapshot,
        planLabel: planMeta.label,
        expiresAt: endsAt,
      });
      setCopiedCreds(false);
      setForm({
        businessName: '',
        businessType: 'Supermarket',
        clientUserId: '',
        password: '',
        contactEmail: '',
        phone: '',
        gstin: '',
        address: '',
        state: 'Karnataka',
        planType: 'monthly',
        planStatus: 'active',
      });
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create client account';
      if (msg.includes('operation-not-allowed')) {
        setCreateError(
          'Email/Password sign-in is not yet enabled in Firebase Console. Open Authentication -> Sign-in method -> Email/Password -> Enable, then try again.'
        );
      } else if (msg.includes('email-already-in-use')) {
        setCreateError('This Client User ID is already taken. Choose a different User ID.');
      } else {
        setCreateError(msg);
      }
    } finally {
      setCreating(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!issuedCreds) return;
    const text = [
      `BizBill Pro — Shop Login Credentials`,
      `Shop: ${issuedCreds.businessName}`,
      `Login Link: ${window.location.origin}`,
      `User ID: ${issuedCreds.clientUserId}`,
      `Password: ${issuedCreds.password}`,
      `Plan: ${issuedCreds.planLabel} (Valid till ${issuedCreds.expiresAt})`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCreds(true);
      setTimeout(() => setCopiedCreds(false), 3000);
    } catch {
      // clipboard blocked
    }
  };

  const handleAdjustSubscriptionDays = async (t: Tenant, days: number) => {
    if (!Number.isInteger(days) || days === 0) return;
    const parsedExpiry = t.subscriptionExpiryAt instanceof Date
      ? t.subscriptionExpiryAt.getTime()
      : t.subscriptionEndsAt ? toSubscriptionExpiryDate(t.subscriptionEndsAt).getTime() : Date.now();
    const baseMs = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now();
    const adjustedMs = Math.max(Date.now(), baseMs) + days * 86400000;
    const nextDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(adjustedMs));
    await superAdminUpdateTenant(t.id, {
      subscriptionEndsAt: nextDate,
      subscriptionExpiryAt: toSubscriptionExpiryDate(nextDate),
      planStatus: adjustedMs <= Date.now() ? 'expired' : 'active',
    });
    onRefresh();
  };

  const handleApplyDayInput = async (t: Tenant) => {
    const raw = (dayInputs[t.id] ?? '').trim();
    // Accept a signed whole number, optionally followed by d/day/days (for example: 7, +23, or 23 days).
    const match = raw.match(/^([+-]?\d+)\s*(?:d|day|days)?$/i);
    if (!match) return;
    const days = Number(match[1]);
    if (!Number.isSafeInteger(days) || days === 0) return;
    await handleAdjustSubscriptionDays(t, days);
    setDayInputs((current) => ({ ...current, [t.id]: '' }));
  };

  const handleStatusChange = async (t: Tenant, nextStatus: PlanStatus) => {
    await superAdminUpdateTenant(t.id, { planStatus: nextStatus });
    onRefresh();
  };

  const handleToggleFeature = async (t: Tenant, key: keyof Tenant['features']) => {
    await superAdminUpdateTenant(t.id, {
      features: { ...t.features, [key]: !t.features[key] },
    });
    onRefresh();
  };

  useEffect(() => {
    if (!payTarget) return;
    const selectedPlan = planPrices[payPlan];
    setPayError('');
    setCustomPayPrice(String(selectedPlan.fee));
    setCustomPayDays(String(selectedPlan.days));
  }, [payPlan, payTarget?.id]);

  const handleRecordPayment = async () => {
    if (!payTarget) return;
    const amount = Number(customPayPrice);
    const days = Number(customPayDays);
    if (!Number.isFinite(amount) || amount < 0 || customPayPrice.trim() === '') {
      setPayError('Enter a valid custom subscription price.');
      return;
    }
    if (!Number.isSafeInteger(days) || days < 1 || customPayDays.trim() === '') {
      setPayError('Enter a valid subscription duration of at least 1 day.');
      return;
    }
    setPayError('');
    setSavingPayment(true);
    try {
      await superAdminRecordPaymentAndRenew({
        tenantId: payTarget.id,
        businessName: payTarget.businessName,
        planType: payPlan,
        amount,
        paymentMethod: 'UPI / Bank',
        reference: payRef || `SUB-${Date.now().toString().slice(-5)}`,
        date: getTodayIST(),
        days,
      });
      setPayTarget(null);
      setPayRef('');
      setCustomPayPrice('');
      setCustomPayDays('');
      onRefresh();
    } catch (error) {
      setPayError(error instanceof Error ? error.message : 'Unable to record payment and renew the subscription.');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteConfirmText.trim() !== deleteTarget.businessName.trim()) return;
    await superAdminDeleteTenant(deleteTarget.id);
    setDeleteTarget(null);
    setDeleteConfirmText('');
    onRefresh();
  };

  return (
    <div className="space-y-5">
      {/* SaaS Overview KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 font-mono-tabular">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-xs font-sans text-slate-500">Total Client Shops</div>
          <div className="text-xl font-bold mt-1">{tenants.length}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-sans text-slate-500">Active Paid Clients</div>
          <div className="text-2xl font-bold text-emerald-600 mt-1">{stats.active}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-sans text-slate-500">Trial Accounts</div>
          <div className="text-2xl font-bold text-blue-600 mt-1">{stats.trial}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-sans text-slate-500">Suspended / Inactive</div>
          <div className="text-2xl font-bold text-rose-600 mt-1">{stats.suspended}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-sans text-slate-500">Collected SaaS Revenue</div>
          <div className="text-2xl font-bold text-emerald-600 mt-1">
            {formatINR(stats.collectedRevenue, false)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-xs font-sans text-slate-500">Estimated Monthly Recurring</div>
          <div className="text-xl font-bold text-indigo-600 mt-1">{formatINR(stats.estMrr, false)}</div>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="relative flex-1 min-w-[190px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input value={tenantSearch} onChange={(e) => setTenantSearch(e.target.value)} placeholder="Search shop, phone, GSTIN or Client ID" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-xs" />
        </label>
        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => navigateSubTab('clients')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold ${
              subTab === 'clients'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" /> Client Tenants ({tenants.length})
          </button>
          <button
            type="button"
            onClick={() => navigateSubTab('payments')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold ${
              subTab === 'payments'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" /> Subscription Payments ({payments.length})
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => {
          setPricingMessage('');
          setPricingDrafts(Object.fromEntries(
            (Object.keys(planPrices) as PlanType[]).map((key) => [key, {
              fee: String(planPrices[key].fee), days: String(planPrices[key].days),
            }])
          ) as typeof pricingDrafts);
          setShowPricing(true);
        }} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
          Subscription Pricing
        </button>
        <button
          type="button"
          onClick={() => {
            setCreateError('');
            setForm((prev) => ({ ...prev, password: prev.password || generateStrongPassword() }));
            setShowCreate(true);
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
        >
          <Plus className="w-3.5 h-3.5" /> Create Client Account (ID & Password)
        </button>
        </div>
      </div>

      {subTab === 'clients' && filteredTenants.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500">{tenantSearch ? 'No client accounts match this search.' : 'No client accounts yet. Create your first client account to get started.'}</div>
      )}
      {subTab === 'clients' && filteredTenants.length > 0 && (
        <div className="lg:hidden space-y-3">
          {filteredTenants.map((t) => (
            <section key={t.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold text-slate-900 dark:text-white break-words">{t.businessName}</h3>
                  <p className="text-[11px] text-slate-500 break-all">{t.phone || 'No phone'} · {t.gstin || 'No GSTIN'}</p>
                </div>
                <span className="shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-1 text-[10px] font-semibold uppercase">{t.planType.replace('_', ' ')}</span>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 p-3 text-xs space-y-1">
                <div><span className="text-slate-500">Client User ID: </span><strong className="font-mono">{t.clientUserId || '—'}</strong></div>
                <div className="break-all"><span className="text-slate-500">Account ID: </span><span className="font-mono">{t.id}</span></div>
                <div><span className="text-slate-500">Start / Last payment: </span>{latestPaymentDateByTenant.get(t.id) || (t.createdAt ? t.createdAt.slice(0, 10) : '—')}</div>
                <div><span className="text-slate-500">Expiry: </span>{t.subscriptionEndsAt || '—'}</div>
              </div>
              <label className="block text-xs font-medium space-y-1">
                <span className="text-slate-500">Subscription Status</span>
                <select
                  value={t.planStatus}
                  onChange={(e) => void handleStatusChange(t, e.target.value as PlanStatus)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 capitalize"
                >
                  <option value="active">Active</option>
                  <option value="trial">Trial</option>
                  <option value="inactive">Inactive</option>
                  <option value="suspended">Suspended</option>
                  <option value="expired">Expired</option>
                </select>
              </label>
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-500">Feature Access</div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {([
                    ['directScale', 'Scale'],
                    ['barcodeWeightLabels', 'Wt-Barcode'],
                    ['gstReports', 'GST'],
                    ['customReceiptDesigner', 'Receipt'],
                  ] as [keyof Tenant['features'], string][]).map(([fk, lbl]) => (
                    <label key={fk} className="inline-flex items-center gap-2 rounded-lg bg-slate-50 dark:bg-slate-950 px-2.5 py-2">
                      <input type="checkbox" checked={!!t.features?.[fk]} onChange={() => void handleToggleFeature(t, fk)} />
                      {lbl}
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void handleAdjustSubscriptionDays(t, 30)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium">+30 days</button>
                <button type="button" onClick={() => void handleAdjustSubscriptionDays(t, -30)} className="rounded-lg border border-amber-300 dark:border-amber-800 px-3 py-2 text-xs font-medium">−30 days</button>
                <button type="button" onClick={() => void handleAdjustSubscriptionDays(t, -1)} className="rounded-lg border border-amber-300 dark:border-amber-800 px-3 py-2 text-xs font-medium" title="Subtract 1 subscription day">−1 day</button>
                <div className="flex min-w-0 flex-1 gap-1">
                  <input type="text" inputMode="text" value={dayInputs[t.id] ?? ''} onChange={(e) => setDayInputs((current) => ({ ...current, [t.id]: e.target.value }))} placeholder="Custom days (e.g. 1, 7, 23)" aria-label={`Custom subscription days for ${t.businessName}`} className="w-full min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-2 text-xs" />
                  <button type="button" onClick={() => void handleApplyDayInput(t)} className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold">Apply</button>
                </div>
                <button type="button" onClick={() => { setPayTarget(t); setPayPlan(t.planType === 'trial' ? 'monthly' : t.planType); }} className="rounded-lg bg-emerald-600 text-white px-3 py-2 text-xs font-semibold">Log Payment</button>
                <button type="button" onClick={() => { setDeleteTarget(t); setDeleteConfirmText(''); }} className="rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 px-3 py-2 text-xs font-semibold">Delete</button>
              </div>
            </section>
          ))}
        </div>
      )}
      {subTab === 'clients' && filteredTenants.length > 0 && (
        <div className="hidden lg:block rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Shop / Business</th>
                <th className="py-2.5 px-4 font-medium">Client User ID / Login</th>
                <th className="py-2.5 px-4 font-medium">Plan & Expiry</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium">Feature Access</th>
                <th className="py-2.5 px-4 font-medium text-right">Admin Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
              {tenants.map((t) => (
                <tr key={t.id}>
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900 dark:text-white">{t.businessName}</div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {t.phone || 'No phone'} · {t.gstin || 'No GSTIN'}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    {t.clientUserId ? (
                      <div className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        {t.clientUserId}
                      </div>
                    ) : (
                      <div className="text-slate-600 dark:text-slate-400">{t.ownerEmail || t.email}</div>
                    )}
                    <div className="text-[10px] text-slate-400 font-mono">{t.id}</div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="uppercase font-semibold">{t.planType.replace('_', ' ')}</div>
                    <div className="text-[11px] font-mono text-slate-500">
                      Start / Last paid: {latestPaymentDateByTenant.get(t.id) || (t.createdAt ? t.createdAt.slice(0, 10) : '—')}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      Exp: {t.subscriptionEndsAt || '—'}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <select
                      value={t.planStatus}
                      onChange={(e) => void handleStatusChange(t, e.target.value as PlanStatus)}
                      className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs capitalize"
                    >
                      <option value="active">Active</option>
                      <option value="trial">Trial</option>
                      <option value="inactive">Inactive</option>
                      <option value="suspended">Suspended</option>
                      <option value="expired">Expired</option>
                    </select>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      {(
                        [
                          ['directScale', 'Scale'],
                          ['barcodeWeightLabels', 'Wt-Barcode'],
                          ['gstReports', 'GST'],
                          ['customReceiptDesigner', 'Receipt'],
                        ] as [keyof Tenant['features'], string][]
                      ).map(([fk, lbl]) => (
                        <label key={fk} className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={!!t.features?.[fk]}
                            onChange={() => void handleToggleFeature(t, fk)}
                          />
                          {lbl}
                        </label>
                      ))}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button type="button" onClick={() => void handleAdjustSubscriptionDays(t, 30)} className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium" title="Add 30 subscription days">+30d</button>
                      <button type="button" onClick={() => void handleAdjustSubscriptionDays(t, -30)} className="px-2 py-1 rounded border border-amber-300 dark:border-amber-800 text-[11px] font-medium" title="Subtract 30 subscription days">−30d</button>
                      <button type="button" onClick={() => void handleAdjustSubscriptionDays(t, -1)} className="px-2 py-1 rounded border border-amber-300 dark:border-amber-800 text-[11px] font-medium" title="Subtract 1 subscription day">−1d</button>
                      <input type="text" inputMode="text" value={dayInputs[t.id] ?? ''} onChange={(e) => setDayInputs((current) => ({ ...current, [t.id]: e.target.value }))} placeholder="Custom days" aria-label={`Custom subscription days for ${t.businessName}`} className="w-28 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 text-[11px]" />
                      <button type="button" onClick={() => void handleApplyDayInput(t)} className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium">Apply</button>
                      <button
                        type="button"
                        onClick={() => {
                          setPayTarget(t);
                          setPayPlan(t.planType === 'trial' ? 'monthly' : t.planType);
                        }}
                        className="px-2 py-1 rounded bg-emerald-600 text-white text-[11px] font-medium"
                      >
                        Log Pay
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteTarget(t);
                          setDeleteConfirmText('');
                        }}
                        className="p-1.5 rounded border border-rose-200 dark:border-rose-800 text-rose-600"
                        title="Delete Tenant (Safeguarded)"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'payments' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Date</th>
                <th className="py-2.5 px-4 font-medium">Client Shop</th>
                <th className="py-2.5 px-4 font-medium">Plan</th>
                <th className="py-2.5 px-4 font-medium">Reference</th>
                <th className="py-2.5 px-4 font-medium text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {payments.map((p) => (
                <tr key={p.id}>
                  <td className="py-2.5 px-4">{p.date}</td>
                  <td className="py-2.5 px-4 font-semibold">{p.businessName}</td>
                  <td className="py-2.5 px-4 uppercase">{p.planType.replace('_', ' ')}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-500">{p.reference}</td>
                  <td className="py-2.5 px-4 text-right font-bold text-emerald-600">
                    {formatINR(p.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* CONFIGURABLE SUBSCRIPTION PRICING */}
      {showPricing && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div><h3 className="text-base font-bold">Subscription Pricing</h3><p className="text-xs text-slate-500">Set the price and validity used when creating or renewing client accounts.</p></div>
              <button type="button" onClick={() => setShowPricing(false)} aria-label="Close pricing settings"><X className="w-5 h-5" /></button>
            </div>
            <div className="space-y-3">
              {(Object.keys(planPrices) as PlanType[]).map((key) => (
                <div key={key} className="grid grid-cols-[1fr_100px_100px] gap-2 items-center">
                  <div className="text-sm font-semibold capitalize">{key.replace('_', ' ')}</div>
                  <label className="text-[10px] text-slate-500">Price (₹)<input type="number" min="0" step="1" value={pricingDrafts[key].fee} onChange={(e) => setPricingDrafts((prev) => ({ ...prev, [key]: { ...prev[key], fee: e.target.value } }))} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-2 text-sm" /></label>
                  <label className="text-[10px] text-slate-500">Days<input type="number" min="1" step="1" value={pricingDrafts[key].days} onChange={(e) => setPricingDrafts((prev) => ({ ...prev, [key]: { ...prev[key], days: e.target.value } }))} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-2 text-sm" /></label>
                </div>
              ))}
            </div>
            {pricingMessage && <p className="text-xs text-slate-600 dark:text-slate-300">{pricingMessage}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowPricing(false)} className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm">Close</button>
              <button type="button" disabled={savingPricing} onClick={() => void savePricing()} className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50">{savingPricing ? 'Saving…' : 'Save Pricing'}</button>
            </div>
          </div>
        </div>
      )}

      {/* CREATE CLIENT TENANT MODAL (USER ID + PASSWORD) */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreateClient}
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3.5 text-xs"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">Provision New Client Shop</h3>
                <p className="text-[11px] text-slate-500">
                  Create a User ID & Password to hand over to your client. Public self-signup is disabled.
                </p>
              </div>
              <button type="button" onClick={() => setShowCreate(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>

            {createError && (
              <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 text-rose-700 dark:text-rose-300 space-y-1.5">
                <div>{createError}</div>
                {createError.includes('Firebase Console') && (
                  <a
                    href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/providers`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-block underline font-semibold"
                  >
                    Open Firebase Authentication Providers →
                  </a>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <label className="col-span-2 flex flex-col gap-1 font-medium">
                Business / Shop Name *
                <input
                  required
                  placeholder="e.g. Kaveri Super Mart"
                  value={form.businessName}
                  onChange={(e) => setForm({ ...form, businessName: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="col-span-2 flex flex-col gap-1 font-medium">
                <div className="flex items-center justify-between">
                  <span>Client Login User ID *</span>
                  <button
                    type="button"
                    onClick={suggestUserId}
                    className="text-[11px] text-emerald-600 hover:underline font-medium"
                  >
                    Auto-suggest from shop name
                  </button>
                </div>
                <input
                  required
                  placeholder="e.g. kaverimart01 (letters, numbers, . _ -)"
                  value={form.clientUserId}
                  onChange={(e) =>
                    setForm({ ...form, clientUserId: normalizeClientUserId(e.target.value) })
                  }
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>

              <label className="col-span-2 flex flex-col gap-1 font-medium">
                <div className="flex items-center justify-between">
                  <span>Client Password * (min 6 characters)</span>
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, password: generateStrongPassword() })}
                    className="inline-flex items-center gap-1 text-[11px] text-emerald-600 hover:underline font-medium"
                  >
                    <RefreshCw className="w-3 h-3" /> Generate Strong Password
                  </button>
                </div>
                <div className="relative">
                  <input
                    required
                    minLength={6}
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Enter or generate password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 pr-9 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    aria-label="Toggle password visibility"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Phone Number
                <input
                  placeholder="+91 98765 43210"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                GSTIN (optional)
                <input
                  placeholder="29ABCDE1234F1Z5"
                  value={form.gstin}
                  onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Contact Email (optional)
                <input
                  type="email"
                  placeholder="owner@shop.in"
                  value={form.contactEmail}
                  onChange={(e) => setForm({ ...form, contactEmail: e.target.value })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </label>

              <label className="flex flex-col gap-1 font-medium">
                Subscription Plan
                <select
                  value={form.planType}
                  onChange={(e) => setForm({ ...form, planType: e.target.value as PlanType })}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {Object.entries(planPrices).map(([k, v]) => (
                    <option key={k} value={k}>
                      {k === 'trial' ? `${v.days}-Day Free Trial` : `${k.replace('_', ' ')} (₹${v.fee.toLocaleString('en-IN')})`}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <button
              type="submit"
              disabled={creating}
              className="w-full py-2.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50"
            >
              {creating ? 'Creating Client Account...' : 'Create Client Shop & Generate Credentials'}
            </button>
          </form>
        </div>
      )}

      {/* ONE-TIME CLIENT CREDENTIALS HANDOVER MODAL */}
      {issuedCreds && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-800 p-5 space-y-4 text-xs shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-bold text-sm">
                <KeyRound className="w-4 h-4" />
                Client Account Created — Copy Credentials
              </div>
              <button type="button" onClick={() => setIssuedCreds(null)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>

            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
              Share these credentials securely with <strong>{issuedCreds.businessName}</strong>. For security, the password is encrypted by Firebase Auth and will not be displayed again.
            </p>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2 font-mono">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 font-sans">User ID:</span>
                <span className="font-bold text-slate-900 dark:text-white select-all">
                  {issuedCreds.clientUserId}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 font-sans">Password:</span>
                <span className="font-bold text-emerald-600 dark:text-emerald-400 select-all">
                  {issuedCreds.password}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 font-sans">Plan:</span>
                <span className="font-sans text-slate-700 dark:text-slate-300">
                  {issuedCreds.planLabel} (till {issuedCreds.expiresAt})
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyCredentials()}
                className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 inline-flex items-center justify-center gap-1.5"
              >
                {copiedCreds ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedCreds ? 'Copied for WhatsApp / SMS!' : 'Copy Credentials'}
              </button>
              <button
                type="button"
                onClick={() => setIssuedCreds(null)}
                className="px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RECORD SUBSCRIPTION PAYMENT MODAL */}
      {payTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
            <h3 className="text-base font-bold">
              Record Subscription Payment · {payTarget.businessName}
            </h3>
            <select
              value={payPlan}
              onChange={(e) => setPayPlan(e.target.value as PlanType)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {Object.entries(planPrices).map(([k, v]) => (
                <option key={k} value={k}>
                  {k === 'trial' ? `${v.days}-Day Free Trial` : `${k.replace('_', ' ')} (₹${v.fee.toLocaleString('en-IN')})`}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-slate-500">
                Custom price (₹)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={customPayPrice}
                  onChange={(e) => setCustomPayPrice(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </label>
              <label className="text-[11px] text-slate-500">
                Custom duration (days)
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={customPayDays}
                  onChange={(e) => setCustomPayDays(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-white"
                />
              </label>
            </div>
            {payError && <p className="text-xs text-rose-600">{payError}</p>}
            <input
              placeholder="UPI / Transaction Reference"
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                disabled={savingPayment}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleRecordPayment()}
                disabled={savingPayment}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold disabled:opacity-50"
              >
                {savingPayment ? 'Saving…' : 'Save & Extend Plan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SAFEGUARDED DELETE MODAL */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 p-5 space-y-3 text-xs">
            <div className="flex items-center gap-2 text-rose-600 font-bold text-sm">
              <ShieldAlert className="w-5 h-5" />
              Safeguarded Account Deletion
            </div>
            <p className="text-slate-600 dark:text-slate-400">
              Type <strong>{deleteTarget.businessName}</strong> exactly to permanently remove this
              tenant account record.
            </p>
            <input
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteConfirmText.trim() !== deleteTarget.businessName.trim()}
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 rounded-lg bg-rose-600 text-white font-semibold disabled:opacity-40"
              >
                Delete Account
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
