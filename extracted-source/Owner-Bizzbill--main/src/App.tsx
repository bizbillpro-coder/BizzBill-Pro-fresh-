
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithCredential,
  GoogleAuthProvider,
  signOut,
  type User,
} from 'firebase/auth';
import { collection, doc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import {
  BarChart3,
  Building2,
  Eye,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Printer,
  Receipt,
  Settings,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Sun,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import type { SettingsSubTab } from './components/SettingsView';

// Split heavy workspaces into separate chunks so the sign-in shell and first screen
// do not download every POS, reporting, inventory and administration module at launch.
const DashboardView = lazy(() => import('./components/DashboardView').then((m) => ({ default: m.DashboardView })));
const InvoicesView = lazy(() => import('./components/InvoicesView').then((m) => ({ default: m.InvoicesView })));
const CustomersView = lazy(() => import('./components/LedgersExpensesView').then((m) => ({ default: m.CustomersView })));
const ExpensesView = lazy(() => import('./components/LedgersExpensesView').then((m) => ({ default: m.ExpensesView })));
const SuppliersView = lazy(() => import('./components/LedgersExpensesView').then((m) => ({ default: m.SuppliersView })));
const POSBillingView = lazy(() => import('./components/POSBillingView').then((m) => ({ default: m.POSBillingView })));
const ProductsInventoryView = lazy(() => import('./components/ProductsInventoryView').then((m) => ({ default: m.ProductsInventoryView })));
const PurchasesView = lazy(() => import('./components/PurchasesView').then((m) => ({ default: m.PurchasesView })));
const ReceiptPreview = lazy(() => import('./components/ReceiptPreview').then((m) => ({ default: m.ReceiptPreview })));
const ReportsView = lazy(() => import('./components/ReportsView').then((m) => ({ default: m.ReportsView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const StaffRolesAuditView = lazy(() => import('./components/StaffRolesAuditView').then((m) => ({ default: m.StaffRolesAuditView })));
const SuperAdminView = lazy(() => import('./components/SuperAdminView').then((m) => ({ default: m.SuperAdminView })));
import { ThermalPrinterProvider, useThermalPrinter } from './context/ThermalPrinterContext';
import { getOfflineOutbox, loadOfflineCache, saveOfflineCache } from './engines/offlineSync';
import { t, type Language } from './i18n/translations';
import {
  auth,
  db,
  FIREBASE_PROJECT_ID,
  googleProvider,
  handleFirestoreError,
  OperationType,
  signInClientWithUserId,
  signInStaffWithShopCode,
} from './lib/firebase';
import {
  bootstrapOrLoadUserTenant,
  checkIsSuperAdmin,
  normalizeTenant,
  syncOfflineOutbox,
  toSubscriptionExpiryDate,
  updateTenantSettings,
} from './services/firestoreService';
import {
  BIZBILL_APP_ICON_URL,
  SYSTEM_DEFAULT_ROLES,
  type AuditLog,
  type Customer,
  type Expense,
  type Invoice,
  type Product,
  type Purchase,
  type RolePermissions,
  type StaffMember,
  type StockMovement,
  type SubscriptionPayment,
  type Supplier,
  type Tenant,
  type ThermalPrinterConfig,
} from './types';

const TopBarPrinterButton: React.FC<{ onClick: () => void }> = ({ onClick }) => {
  const { info } = useThermalPrinter();
  const connected = info.status === 'connected';
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition whitespace-nowrap ${
        connected
          ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
      }`}
      title={
        connected
          ? `Connected to ${info.printerName}`
          : 'Thermal printer disconnected — click to configure'
      }
    >
      <Printer className="w-3.5 h-3.5" />
      <span className="hidden md:inline max-w-[130px] truncate">
        {connected ? info.printerName || 'Printer Ready' : 'Printer Offline'}
      </span>
    </button>
  );
};

type NavTab =
  | 'dashboard'
  | 'pos'
  | 'invoices'
  | 'products'
  | 'purchases'
  | 'customers'
  | 'suppliers'
  | 'expenses'
  | 'reports'
  | 'staff'
  | 'settings'
  | 'super_admin';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [unprovisionedAccount, setUnprovisionedAccount] = useState(false);

  // Client User ID + Password login form state
  const [loginMode, setLoginMode] = useState<'client' | 'staff'>('client');
  const [loginUserId, setLoginUserId] = useState('');
  const [staffShopCode, setStaffShopCode] = useState('');
  const [staffLoginId, setStaffLoginId] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPwd, setShowLoginPwd] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  // Tenant & Role State
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [userRole, setUserRole] = useState<string>('owner');
  const [activeRoleId, setActiveRoleId] = useState<string>('owner');
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);

  // Live Tenant Collections
  const [products, setProducts] = useState<Product[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [stockMovements, setStockMovements] = useState<StockMovement[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  // Super Admin Collections
  const [allTenants, setAllTenants] = useState<Tenant[]>([]);
  const [subPayments, setSubPayments] = useState<SubscriptionPayment[]>([]);

  // UI Shell State
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('receipt');
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const navHistoryRef = useRef<NavTab[]>([]);
  const activeTabRef = useRef<NavTab>('dashboard');

  const navigateTo = useCallback((nextTab: NavTab) => {
    if (activeTabRef.current === nextTab) return;
    navHistoryRef.current.push(activeTabRef.current);
    activeTabRef.current = nextTab;
    setActiveTab(nextTab);
    window.history.pushState({ bizBillPro: true }, '', window.location.href);
  }, []);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [lang, setLang] = useState<Language>('en');
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [quickViewInvoice, setQuickViewInvoice] = useState<Invoice | null>(null);

  // Keep a root history entry so Android Back reaches the app's own exit prompt.
  useEffect(() => {
    window.history.pushState({ bizBillPro: true }, '', window.location.href);
  }, []);

  // Android/browser Back follows the exact forward navigation stack. Nested views
  // get first chance to close themselves through the bizbill:back event.
  useEffect(() => {
    window.history.replaceState({ bizBillPro: true }, '', window.location.href);
    const handlePopState = () => {
      const nestedBack = new Event('bizbill:back', { cancelable: true });
      window.dispatchEvent(nestedBack);
      if (nestedBack.defaultPrevented) {
        window.history.pushState({ bizBillPro: true }, '', window.location.href);
        return;
      }
      if (mobileMenuOpen) {
        setMobileMenuOpen(false);
      } else if (quickViewInvoice) {
        setQuickViewInvoice(null);
      } else if (navHistoryRef.current.length) {
        const previous = navHistoryRef.current.pop()!;
        activeTabRef.current = previous;
        setActiveTab(previous);
      } else if (activeTabRef.current !== 'dashboard') {
        navHistoryRef.current.push(activeTabRef.current);
        activeTabRef.current = 'dashboard';
        setActiveTab('dashboard');
      } else {
        setShowExitConfirm(true);
      }
      window.history.pushState({ bizBillPro: true }, '', window.location.href);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [mobileMenuOpen, quickViewInvoice]);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setUser(fbUser);
      setAuthReady(true);
      if (!fbUser) {
        setTenant(null);
        setIsSuperAdmin(false);
        setUnprovisionedAccount(false);
        return;
      }
      setLoadingWorkspace(true);
      setUnprovisionedAccount(false);
      try {
        const superAdmin = await checkIsSuperAdmin(fbUser.uid, fbUser.email);
        setIsSuperAdmin(superAdmin);

        const { tenant: loadedTenant, role } = await bootstrapOrLoadUserTenant(
          fbUser.uid,
          fbUser.email || '',
          fbUser.displayName || '',
          superAdmin
        );

        if (!loadedTenant) {
          setTenant(null);
          setUnprovisionedAccount(true);
          return;
        }

        setTenant(loadedTenant);
        setUserRole(role);
        setActiveRoleId(role);
        setDarkMode(loadedTenant.regionalConfig?.theme === 'dark');
        setLang(loadedTenant.regionalConfig?.language || 'en');

        // Hydrate from IndexedDB cache immediately for instant offline-first UX
        const [cachedProds, cachedInvs, cachedCusts] = await Promise.all([
          loadOfflineCache<Product[]>(loadedTenant.id, 'products'),
          loadOfflineCache<Invoice[]>(loadedTenant.id, 'invoices'),
          loadOfflineCache<Customer[]>(loadedTenant.id, 'customers'),
        ]);
        if (cachedProds) setProducts(cachedProds);
        if (cachedInvs) setInvoices(cachedInvs);
        if (cachedCusts) setCustomers(cachedCusts);

        const outbox = await getOfflineOutbox(loadedTenant.id);
        setPendingSyncCount(outbox.length);
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Failed to initialize workspace');
      } finally {
        setLoadingWorkspace(false);
      }
    });
    return () => unsub();
  }, []);

  // Warm every workspace chunk as soon as the tenant is ready. This keeps
  // the first visit to POS, inventory, reports, settings, etc. from waiting
  // for a network round-trip after the cashier taps a navigation tab.
  useEffect(() => {
    if (!tenant?.id) return;
    void Promise.all([
      import('./components/DashboardView'),
      import('./components/InvoicesView'),
      import('./components/LedgersExpensesView'),
      import('./components/POSBillingView'),
      import('./components/ProductsInventoryView'),
      import('./components/PurchasesView'),
      import('./components/ReceiptPreview'),
      import('./components/ReportsView'),
      import('./components/SettingsView'),
      import('./components/StaffRolesAuditView'),
      import('./components/SuperAdminView'),
    ]).catch((error) => {
      console.warn('Workspace modules could not be preloaded; they will load when opened.', error);
    });
  }, [tenant?.id]);

  // Refresh Super Admin data
  const refreshSuperAdminData = useCallback(async () => {
    if (!isSuperAdmin || !user) return;
    try {
      const [tSnap, pSnap] = await Promise.all([
        getDocs(collection(db, 'tenants')),
        getDocs(collection(db, 'subscriptionPayments')),
      ]);
      setAllTenants(
        tSnap.docs
          .map((d) => normalizeTenant(d.id, d.data()))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
      setSubPayments(
        pSnap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<SubscriptionPayment, 'id'>) }))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'tenants');
    }
  }, [isSuperAdmin, user]);

  useEffect(() => {
    if (activeTab === 'super_admin' && isSuperAdmin) {
      void refreshSuperAdminData();
    }
  }, [activeTab, isSuperAdmin, refreshSuperAdminData]);

  const subscriptionPermissions = useMemo(() => {
    if (userRole === 'owner') return SYSTEM_DEFAULT_ROLES[0].permissions;
    const roleDefs = tenant?.customRoles?.length ? tenant.customRoles : SYSTEM_DEFAULT_ROLES;
    return roleDefs.find((r) => r.id === userRole)?.permissions || SYSTEM_DEFAULT_ROLES[0].permissions;
  }, [tenant?.customRoles, userRole]);

  // Keep tenant settings live so permission-matrix and subscription changes take effect
  // without forcing staff to sign out and back in.
  useEffect(() => {
    if (!user || !tenant) return;
    const tenantRef = doc(db, 'tenants', tenant.id);
    return onSnapshot(
      tenantRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          setAuthError('This shop account is no longer available. Please contact the administrator.');
          void signOut(auth);
          return;
        }
        setTenant(normalizeTenant(snapshot.id, snapshot.data()));
      },
      (error) => {
        if (navigator.onLine && error.code === 'permission-denied') {
          setAuthError('Your shop access is no longer active. Please sign in again or contact the owner.');
          void signOut(auth);
        }
      }
    );
  }, [user?.uid, tenant?.id]);

  // Re-check staff activation and role live. If the owner disables an account,
  // Firestore revokes its document access and this listener closes the session.
  useEffect(() => {
    if (!user || !tenant || userRole === 'owner') return;
    const staffRef = doc(db, `tenants/${tenant.id}/staff`, user.uid);
    return onSnapshot(
      staffRef,
      (snapshot) => {
        if (!snapshot.exists() || snapshot.data().active !== true || !snapshot.data().role || snapshot.data().role === 'owner') {
          setAuthError('Your staff access has been disabled. Please contact the shop owner.');
          void signOut(auth);
          return;
        }
        const nextRole = String(snapshot.data().role);
        if (nextRole !== userRole) {
          setUserRole(nextRole);
          setActiveRoleId(nextRole);
        }
      },
      (error) => {
        if (navigator.onLine && error.code === 'permission-denied') {
          setAuthError('Your staff access has been revoked. Please contact the shop owner.');
          void signOut(auth);
        }
      }
    );
  }, [user?.uid, tenant?.id, userRole]);

  // Expire an unattended signed-in session after 12 hours. The timestamp is
  // device-local metadata only; no credential or personal data is stored.
  useEffect(() => {
    if (!user) return;
    const idleLimitMs = 12 * 60 * 60 * 1000;
    const storageKey = `bizbill:last-active:${user.uid}`;
    let lastActivityAt = Date.now();
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved > 0) lastActivityAt = saved;
    } catch {
      // Continue with an in-memory inactivity clock if storage is unavailable.
    }

    const expireSession = () => {
      setAuthError('Your session expired after 12 hours of inactivity. Please sign in again.');
      try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
      void signOut(auth);
    };

    if (Date.now() - lastActivityAt >= idleLimitMs) {
      expireSession();
      return;
    }

    const recordActivity = () => {
      if (Date.now() - lastActivityAt >= idleLimitMs) {
        expireSession();
        return;
      }
      lastActivityAt = Date.now();
      try { localStorage.setItem(storageKey, String(lastActivityAt)); } catch { /* ignore */ }
    };
    const checkIdle = () => {
      if (Date.now() - lastActivityAt >= idleLimitMs) expireSession();
    };

    recordActivity();
    const activityEvents: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'touchstart', 'click'];
    activityEvents.forEach((eventName) => window.addEventListener(eventName, recordActivity, { passive: true }));
    const timer = window.setInterval(checkIdle, 60_000);
    return () => {
      window.clearInterval(timer);
      activityEvents.forEach((eventName) => window.removeEventListener(eventName, recordActivity));
    };
  }, [user?.uid]);

  // Attach only the tenant collections permitted by the active staff role.
  useEffect(() => {
    if (!authReady || !user || !tenant) return;
    const tid = tenant.id;
    const unsubs: (() => void)[] = [];

    const subscribeCol = <T extends { id: string; createdAt?: string }>(
      colName: string,
      setter: React.Dispatch<React.SetStateAction<T[]>>,
      cacheKey?: string
    ) => {
      const path = `tenants/${tid}/${colName}`;
      const q = query(collection(db, path), where('tenantId', '==', tid));
      const u = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<T, 'id'>) }) as T)
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
          setter(list);
          if (cacheKey) void saveOfflineCache(tid, cacheKey, list);
        },
        (error) => {
          if (navigator.onLine) {
            handleFirestoreError(error, OperationType.LIST, path);
          }
        }
      );
      unsubs.push(u);
    };

    if (subscriptionPermissions.billing || subscriptionPermissions.inventory || subscriptionPermissions.reports) subscribeCol<Product>('products', setProducts, 'products');
    if (subscriptionPermissions.billing || subscriptionPermissions.reports) subscribeCol<Invoice>('invoices', setInvoices, 'invoices');
    if (subscriptionPermissions.purchases || subscriptionPermissions.reports) subscribeCol<Purchase>('purchases', setPurchases);
    if (subscriptionPermissions.customers || subscriptionPermissions.billing || subscriptionPermissions.reports) subscribeCol<Customer>('customers', setCustomers, 'customers');
    if (subscriptionPermissions.suppliers || subscriptionPermissions.purchases || subscriptionPermissions.reports) subscribeCol<Supplier>('suppliers', setSuppliers);
    if (subscriptionPermissions.expenses || subscriptionPermissions.reports) subscribeCol<Expense>('expenses', setExpenses);
    if (subscriptionPermissions.staffManagement || userRole === 'owner') subscribeCol<StaffMember>('staff', setStaff);
    if (subscriptionPermissions.inventory || subscriptionPermissions.purchases || subscriptionPermissions.reports) subscribeCol<StockMovement>('stockMovements', setStockMovements);
    if (subscriptionPermissions.staffManagement || userRole === 'owner') subscribeCol<AuditLog>('auditLogs', setAuditLogs);

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [authReady, user, tenant?.id, tenant?.customRoles, userRole, subscriptionPermissions]);

  // Auto-sync offline outbox when network reconnects
  const refreshOutboxCount = useCallback(async () => {
    if (!tenant) return;
    const outbox = await getOfflineOutbox(tenant.id);
    setPendingSyncCount(outbox.length);
  }, [tenant]);

  useEffect(() => {
    if (!tenant) return;
    const handleOnline = async () => {
      await syncOfflineOutbox(tenant.id);
      await refreshOutboxCount();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [tenant, refreshOutboxCount]);

  // Resolve active RBAC permissions from tenant role definitions
  const activeRoleDef = useMemo(() => {
    const roles = tenant?.customRoles?.length ? tenant.customRoles : SYSTEM_DEFAULT_ROLES;
    if (activeRoleId === 'owner') return SYSTEM_DEFAULT_ROLES[0];
    return roles.find((r) => r.id === activeRoleId) || roles[0];
  }, [tenant, activeRoleId]);

  const permissions: RolePermissions = activeRoleDef.permissions;

  const navItems = useMemo(() => {
    const items: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }>; allowed: boolean }[] = [
      { id: 'dashboard', label: t(lang, 'dashboard'), icon: LayoutDashboard, allowed: true },
      { id: 'pos', label: t(lang, 'pos'), icon: ShoppingCart, allowed: permissions.billing },
      { id: 'invoices', label: t(lang, 'invoices'), icon: Receipt, allowed: permissions.billing || permissions.reports },
      { id: 'products', label: t(lang, 'products'), icon: Package, allowed: permissions.inventory },
      { id: 'purchases', label: t(lang, 'purchases'), icon: ShoppingBag, allowed: permissions.purchases },
      { id: 'customers', label: t(lang, 'customers'), icon: Users, allowed: permissions.customers },
      { id: 'suppliers', label: t(lang, 'suppliers'), icon: Truck, allowed: permissions.suppliers },
      { id: 'expenses', label: t(lang, 'expenses'), icon: Wallet, allowed: permissions.expenses },
      { id: 'reports', label: t(lang, 'reports'), icon: BarChart3, allowed: permissions.reports },
      { id: 'staff', label: t(lang, 'staff'), icon: Shield, allowed: permissions.staffManagement || userRole === 'owner' },
      { id: 'settings', label: t(lang, 'settings'), icon: Settings, allowed: permissions.settings || permissions.scaleConfig },
    ];
    if (isSuperAdmin) {
      items.push({ id: 'super_admin', label: t(lang, 'superAdmin'), icon: Building2, allowed: true });
    }
    return items.filter((i) => i.allowed);
  }, [lang, permissions, userRole, isSuperAdmin]);

  // Ensure active tab stays permitted when switching roles
  useEffect(() => {
    if (!navItems.some((i) => i.id === activeTab)) {
      navHistoryRef.current = [];
      activeTabRef.current = 'dashboard';
      setActiveTab('dashboard');
    }
  }, [navItems, activeTab]);

  const handleStaffLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (!staffShopCode.trim() || !staffLoginId.trim() || !loginPassword) return;
    setSigningIn(true);
    try {
      await signInStaffWithShopCode(staffShopCode, staffLoginId, loginPassword);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Staff login failed';
      if (msg.includes('operation-not-allowed')) {
        setAuthError('Email/Password login must be enabled in Firebase Authentication.');
      } else if (/invalid-credential|wrong-password|user-not-found/i.test(msg)) {
        setAuthError('Invalid Shop Code, Staff ID or Password.');
      } else {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleClientLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (!loginUserId.trim() || !loginPassword) return;
    setSigningIn(true);
    try {
      await signInClientWithUserId(loginUserId, loginPassword);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Login failed';
      if (msg.includes('operation-not-allowed')) {
        setAuthError(
          'Email/Password login is not yet enabled in Firebase Console. Super Admin: open Firebase Console -> Authentication -> Sign-in method -> Email/Password -> Enable.'
        );
      } else if (
        msg.includes('invalid-credential') ||
        msg.includes('wrong-password') ||
        msg.includes('user-not-found')
      ) {
        setAuthError('Invalid Client User ID or Password. Check the credentials given by your administrator.');
      } else {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  // Prefer native Google sign-in on Android. isPluginAvailable() can be true
  // because this plugin also ships a web implementation, even when the native
  // bridge did not register it. Therefore, handle the specific native
  // "plugin is not implemented" error and fall back to Firebase web auth.
  const handleGoogleSignIn = async () => {
    setAuthError('');
    try {
      if (Capacitor.isNativePlatform()) {
        try {
          const result = await FirebaseAuthentication.signInWithGoogle({
            skipNativeAuth: true,
          });

          const idToken = result.credential?.idToken;
          if (!idToken) {
            throw new Error('Google sign-in did not return an ID token.');
          }

          const credential = GoogleAuthProvider.credential(idToken);
          await signInWithCredential(auth, credential);
          return;
        } catch (nativeError) {
          const message =
            nativeError instanceof Error ? nativeError.message : String(nativeError);
          if (!/plugin.*not implemented|not implemented.*android|unimplemented/i.test(message)) {
            throw nativeError;
          }
          console.warn('Native Firebase Authentication bridge unavailable; using web sign-in.', nativeError);
        }
      }

      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  };

  const toggleTheme = async () => {
    const next = !darkMode;
    setDarkMode(next);
    if (tenant && permissions.settings) {
      const updatedRegional = { ...tenant.regionalConfig, theme: (next ? 'dark' : 'light') as 'light' | 'dark' };
      setTenant({ ...tenant, regionalConfig: updatedRegional });
      await updateTenantSettings(tenant.id, { regionalConfig: updatedRegional });
    }
  };

  const toggleLanguage = async () => {
    const next: Language = lang === 'en' ? 'kn' : 'en';
    setLang(next);
    if (tenant && permissions.settings) {
      const updatedRegional = { ...tenant.regionalConfig, language: next };
      setTenant({ ...tenant, regionalConfig: updatedRegional });
      await updateTenantSettings(tenant.id, { regionalConfig: updatedRegional });
    }
  };

  // Keep this hook above every conditional return. Calling it only after the
  // loading/login/tenant gates caused React error #310 when auth state changed.
  const handlePersistPrinterConfig = useCallback(async (nextPrinterConfig: ThermalPrinterConfig) => {
    if (!tenant) return;
    setTenant((prev) => (prev ? { ...prev, printerConfig: nextPrinterConfig } : prev));
    if (permissions.settings || permissions.scaleConfig) {
      await updateTenantSettings(tenant.id, { printerConfig: nextPrinterConfig });
    }
  }, [permissions.settings, permissions.scaleConfig, tenant?.id]);

  // --- Loading / Sign-In Gate ---
  if (!authReady || loadingWorkspace) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="text-center space-y-3">
          <img
            src={BIZBILL_APP_ICON_URL}
            alt="BizBill Pro"
            className="w-14 h-14 rounded-xl mx-auto shadow-sm"
          />
          <div className="text-sm font-medium text-slate-600 dark:text-slate-300">
            Loading BizBill Pro workspace...
          </div>
        </div>
      </div>
    );
  }

  if (user && unprovisionedAccount && !isSuperAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full rounded-2xl border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-sm">
          <div className="flex items-center gap-2.5 text-amber-600 dark:text-amber-400">
            <KeyRound className="w-5 h-5" />
            <h2 className="text-base font-bold">Shop Account Not Provisioned</h2>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Public self-signup is disabled on BizBill Pro. Please sign in with the{' '}
            <strong>shop login credentials</strong> issued by your BizBill Pro administrator.
          </p>
          <button
            type="button"
            onClick={() => void signOut(auth)}
            className="w-full py-2.5 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-xs font-semibold"
          >
            Back to Client Login
          </button>
        </div>
      </div>
    );
  }

  if (!user || !tenant) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col justify-between">
        <header className="flex items-center justify-between gap-8 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
            BizBill Pro
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
            <span className="whitespace-nowrap">Supermarket POS</span>
            <span className="whitespace-nowrap">3-Method Weight Billing</span>
            <span className="whitespace-nowrap">Indian GST & Ledgers</span>
            <span className="whitespace-nowrap">Custom Receipt & Label Printing</span>
          </nav>
          <div className="flex items-center gap-2 shrink-0">
            {!Capacitor.isNativePlatform() && <PWAInstallButton compact />}
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-4xl w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7 space-y-5">
              <div className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                Multi-Tenant Retail POS · Indian GST · Electronic Weighing Scales
              </div>
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight [text-wrap:balance]">
                Commercial-grade billing, precision weight pricing, and complete store control.
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
                Built for supermarkets, kirana stores, produce markets, and wholesalers. Supports manual decimal weights, direct USB/RS232/Bluetooth weighing scales, configurable scale barcode labels, dedicated thermal barcode label printing, dynamic UPI QR, offline billing, and custom receipts.
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pt-2 text-xs">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">3 Weight Methods</div>
                  <div className="text-slate-500 mt-0.5">Manual, Live Scale & Barcode Labels</div>
                </div>
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">Indian GST Ready</div>
                  <div className="text-slate-500 mt-0.5">CGST, SGST, IGST & HSN Summaries</div>
                </div>
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">Isolated Client Shops</div>
                  <div className="text-slate-500 mt-0.5">Admin-issued credentials & private data</div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 shadow-sm space-y-4">
              <div className="flex items-center gap-3">
                <img
                  src={BIZBILL_APP_ICON_URL}
                  alt="BizBill Pro Icon"
                  className="w-11 h-11 rounded-xl"
                />
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {loginMode === 'staff' ? 'Staff Sign In' : 'Client Shop Sign In'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {loginMode === 'staff' ? 'Enter your Shop Code, Staff ID and Password' : 'Enter the User ID & Password provided by your administrator'}
                  </p>
                </div>
              </div>

              {authError && (
                <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 p-3 text-xs text-rose-700 dark:text-rose-300 space-y-1">
                  <div>{authError}</div>
                  {authError.includes('Firebase Console') && (
                    <a
                      href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/providers`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-block underline font-semibold"
                    >
                      Enable Email/Password in Firebase Console →
                    </a>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                <button type="button" onClick={() => { setLoginMode('client'); setAuthError(''); }} className={`rounded-lg py-2 text-xs font-semibold ${loginMode === 'client' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'}`}>Shop Owner Login</button>
                <button type="button" onClick={() => { setLoginMode('staff'); setAuthError(''); }} className={`rounded-lg py-2 text-xs font-semibold ${loginMode === 'staff' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'}`}>Staff Login</button>
              </div>
              <form onSubmit={loginMode === 'client' ? handleClientLogin : handleStaffLogin} className="space-y-3">
                {loginMode === 'client' ? (
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Client User ID
                    <input
                      required
                      type="text"
                      autoComplete="username"
                      placeholder="e.g. kaverimart01"
                      value={loginUserId}
                      onChange={(e) => setLoginUserId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </label>
                ) : (
                  <>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Shop Code
                      <input required type="text" autoCapitalize="characters" placeholder="e.g. BBP7K4M9Q" value={staffShopCode} onChange={(e) => setStaffShopCode(e.target.value.toUpperCase())} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 text-sm font-mono text-slate-900 dark:text-white" />
                    </label>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Staff ID
                      <input required type="text" autoComplete="username" placeholder="Enter Staff ID" value={staffLoginId} onChange={(e) => setStaffLoginId(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 text-sm font-mono text-slate-900 dark:text-white" />
                    </label>
                  </>
                )}

                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Password
                  <div className="relative mt-1">
                    <input
                      required
                      type={showLoginPwd ? 'text' : 'password'}
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 pr-10 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPwd((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      aria-label="Toggle password visibility"
                    >
                      {showLoginPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </label>

                <button
                  type="submit"
                  disabled={signingIn}
                  className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition disabled:opacity-50"
                >
                  {signingIn ? 'Signing In...' : loginMode === 'staff' ? 'Sign In as Staff' : 'Sign In to Shop'}
                </button>
              </form>

              <div className="relative py-1">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-slate-200 dark:border-slate-800" />
                </div>
                <div className="relative flex justify-center text-[11px]">
                  <span className="bg-white dark:bg-slate-900 px-2 text-slate-400">
                    Administrator Access
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                className="w-full py-2.5 px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition flex items-center justify-center gap-2"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="currentColor" d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.24-.92 2.29-1.97 3v2.49h3.18c1.86-1.71 2.94-4.24 2.94-7.24 0-.64-.06-1.26-.24-1.23z" />
                  <path fill="currentColor" d="M12.17 22c2.66 0 4.89-.88 6.52-2.38l-3.18-2.49c-.88.59-2.01.94-3.34.94-2.57 0-4.74-1.73-5.52-4.06H3.37v2.57A9.83 9.83 0 0 0 12.17 22z" />
                  <path fill="currentColor" d="M6.65 14.01a5.9 5.9 0 0 1 0-3.78V7.66H3.37a9.83 9.83 0 0 0 0 8.92l3.28-2.57z" />
                  <path fill="currentColor" d="M12.17 6.17c1.45 0 2.74.5 3.77 1.48l2.82-2.82C17.05 3.24 14.82 2.24 12.17 2.24a9.83 9.83 0 0 0-8.8 5.42l3.28 2.57c.78-2.33 2.95-4.06 5.52-4.06z" />
                </svg>
                Super Admin Sign-In with Google
              </button>
            </div>
          </div>
        </main>

        <footer className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 flex items-center justify-between">
          <span>© {new Date().getFullYear()} BizBill Pro</span>
          <span>INR (₹) · Asia/Kolkata · English / ಕನ್ನಡ</span>
        </footer>
      </div>
    );
  }

  // Enforce date expiry in the app shell as well as Firestore rules. Legacy tenants
  // without the new timestamp are evaluated from their existing YYYY-MM-DD expiry.
  const effectiveExpiryMs = tenant.subscriptionExpiryAt instanceof Date
    ? tenant.subscriptionExpiryAt.getTime()
    : tenant.subscriptionEndsAt
      ? toSubscriptionExpiryDate(tenant.subscriptionEndsAt).getTime()
      : Number.POSITIVE_INFINITY;
  const subscriptionDateExpired = effectiveExpiryMs <= Date.now();

  // Suspended / Inactive / Expired tenant lockout notice (except for Super Admin)
  if (
    (tenant.planStatus === 'suspended' ||
      tenant.planStatus === 'expired' ||
      tenant.planStatus === 'inactive' ||
      subscriptionDateExpired) &&
    !isSuperAdmin
  ) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full rounded-2xl border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h2 className="text-lg font-bold text-rose-600">
            Account{' '}
            {tenant.planStatus === 'suspended'
              ? 'Suspended'
              : tenant.planStatus === 'inactive'
              ? 'Inactive'
              : 'Subscription Expired'}
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Your workspace <strong>{tenant.businessName}</strong> is currently {subscriptionDateExpired ? 'expired' : tenant.planStatus}.
            Please contact your BizBill Pro administrator to renew or reactivate access.
          </p>
          <button
            type="button"
            onClick={() => void signOut(auth)}
            className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  const currentNavMeta = navItems.find((i) => i.id === activeTab);
  const heldInvoices = invoices.filter((i) => i.status === 'held');
  const actorName = user.displayName || user.email || 'Cashier';

  const openPrinterSettings = () => {
    setSettingsSubTab('printer');
    navigateTo('settings');
  };



  return (
    <ThermalPrinterProvider tenant={tenant} onPersistPrinterConfig={handlePersistPrinterConfig}>
      <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
            <img src={BIZBILL_APP_ICON_URL} alt="BizBill Pro" className="w-8 h-8 rounded-lg shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold tracking-tight text-slate-900 dark:text-white truncate">
                BizBill Pro
              </div>
              <div className="text-[11px] text-slate-500 truncate">{tenant.businessName}</div>
            </div>
          </div>

          <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition ${
                    active
                      ? 'bg-slate-900 dark:bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <div className="px-2 py-1 text-[11px] text-slate-500">
              <div className="font-medium text-slate-800 dark:text-slate-200 truncate">{actorName}</div>
              <div>Role: {activeRoleDef.name} · {tenant.planType.toUpperCase()}</div>
            </div>
            <button
              type="button"
              onClick={() => void signOut(auth)}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <LogOut className="w-3.5 h-3.5" />
              {t(lang, 'signOut')}
            </button>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="w-64 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col p-3">
              <div className="flex items-center justify-between pb-3 mb-2 border-b border-slate-200 dark:border-slate-800">
                <span className="font-bold text-sm">BizBill Pro</span>
                <button type="button" onClick={() => setMobileMenuOpen(false)}>
                  <X className="w-5 h-5 text-slate-400" />
                </button>
              </div>
              <nav className="flex-1 space-y-1 overflow-y-auto">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        navigateTo(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-xs font-medium ${
                        activeTab === item.id
                          ? 'bg-slate-900 dark:bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
              <button
                type="button"
                onClick={() => void signOut(auth)}
                className="mt-2 flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-rose-600"
              >
                <LogOut className="w-4 h-4" /> Sign Out
              </button>
            </div>
            <div className="flex-1 bg-black/50" onClick={() => setMobileMenuOpen(false)} />
          </div>
        )}

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Clean Contextual Top Bar */}
          <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Open navigation menu"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
                <span className="text-slate-500 hidden sm:inline truncate max-w-[160px]">
                  {tenant.businessName}
                </span>
                <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">/</span>
                <span className="font-semibold text-slate-900 dark:text-white truncate">
                  {currentNavMeta?.label || 'Dashboard'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {(permissions.settings || permissions.scaleConfig) && (
                <TopBarPrinterButton onClick={openPrinterSettings} />
              )}
              {!Capacitor.isNativePlatform() && <PWAInstallButton compact />}
              <button
                type="button"
                onClick={() => void toggleLanguage()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                title="Switch English / Kannada"
              >
                <Globe className="w-3.5 h-3.5" />
                {lang === 'en' ? 'EN' : 'ಕನ್ನಡ'}
              </button>
              <button
                type="button"
                onClick={() => void toggleTheme()}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                aria-label="Toggle Light/Dark Theme"
              >
                {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
              {permissions.billing && activeTab !== 'pos' && (
                <button
                  type="button"
                  onClick={() => navigateTo('pos')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  POS Billing
                </button>
              )}
            </div>
          </header>

          {/* Active Module Viewport */}
          <main className="flex-1 p-4 sm:p-6 max-w-[1520px] w-full mx-auto">
            <Suspense fallback={<div className="min-h-[35vh] flex items-center justify-center text-xs text-slate-500">Loading workspace module…</div>}>
            {activeTab === 'dashboard' && (
              <DashboardView
                tenant={tenant}
                products={products}
                invoices={invoices}
                purchases={purchases}
                customers={customers}
                suppliers={suppliers}
                expenses={expenses}
                lang={lang}
                staffName={actorName}
                permissions={permissions}
                onNavigate={(tab) => navigateTo(tab as NavTab)}
                onViewInvoice={(inv) => setQuickViewInvoice(inv)}
              />
            )}

            {activeTab === 'pos' && (
              <POSBillingView
                tenant={tenant}
                products={products}
                customers={customers}
                heldInvoices={heldInvoices}
                cashierName={actorName}
                actorUid={user.uid}
                permissions={permissions}
                onInvoiceSaved={(saved) => {
                  setTenant((prev) =>
                    prev ? { ...prev, invoiceCounter: (prev.invoiceCounter || 1001) + 1 } : prev
                  );
                  if (saved.offlineCreated) {
                    setInvoices((prev) => [saved, ...prev]);
                    void refreshOutboxCount();
                  }
                }}
                onOpenPrinterSettings={
                  permissions.settings || permissions.scaleConfig ? openPrinterSettings : undefined
                }
              />
            )}

            {activeTab === 'invoices' && (
              <InvoicesView
                tenant={tenant}
                invoices={invoices}
                products={products}
                customers={customers}
                actorUid={user.uid}
                actorName={actorName}
                permissions={permissions}
                onOpenPrinterSettings={
                  permissions.settings || permissions.scaleConfig ? openPrinterSettings : undefined
                }
              />
            )}

            {activeTab === 'products' && (
              <ProductsInventoryView
                tenant={tenant}
                products={products}
                stockMovements={stockMovements}
                actorUid={user.uid}
                actorName={actorName}
                permissions={permissions}
              />
            )}

            {activeTab === 'purchases' && (
              <PurchasesView
                tenant={tenant}
                purchases={purchases}
                products={products}
                suppliers={suppliers}
                actorUid={user.uid}
                actorName={actorName}
              />
            )}

            {activeTab === 'customers' && (
              <CustomersView
                tenant={tenant}
                customers={customers}
                actorUid={user.uid}
                actorName={actorName}
              />
            )}

            {activeTab === 'suppliers' && (
              <SuppliersView
                tenant={tenant}
                suppliers={suppliers}
                actorUid={user.uid}
                actorName={actorName}
              />
            )}

            {activeTab === 'expenses' && (
              <ExpensesView
                tenant={tenant}
                expenses={expenses}
                actorUid={user.uid}
                actorName={actorName}
              />
            )}

            {activeTab === 'reports' && (
              <ReportsView
                tenant={tenant}
                invoices={invoices}
                products={products}
                purchases={purchases}
                customers={customers}
                suppliers={suppliers}
                expenses={expenses}
                stockMovements={stockMovements}
                permissions={permissions}
              />
            )}

            {activeTab === 'staff' && (
              <StaffRolesAuditView
                tenant={tenant}
                staff={staff}
                auditLogs={auditLogs}
                activeRoleId={activeRoleId}
                isActualOwner={userRole === 'owner' || isSuperAdmin}
                actorUid={user.uid}
                actorName={actorName}
                onSwitchPreviewRole={(rid) => setActiveRoleId(rid)}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsView
                tenant={tenant}
                products={products}
                invoices={invoices}
                customers={customers}
                pendingSyncCount={pendingSyncCount}
                actorUid={user.uid}
                actorName={actorName}
                initialSubTab={settingsSubTab}
                onTenantUpdated={(u) => {
                  setTenant(u);
                  setDarkMode(u.regionalConfig?.theme === 'dark');
                  setLang(u.regionalConfig?.language || 'en');
                }}
                onSyncComplete={() => void refreshOutboxCount()}
              />
            )}

            {activeTab === 'super_admin' && isSuperAdmin && (
              <SuperAdminView
                tenants={allTenants}
                payments={subPayments}
                onRefresh={() => void refreshSuperAdminData()}
              />
            )}
            </Suspense>
          </main>
        </div>

        {/* Quick Receipt Modal from Dashboard */}
        {quickViewInvoice && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-base font-bold">Invoice {quickViewInvoice.invoiceNumber}</h3>
                <button type="button" onClick={() => setQuickViewInvoice(null)}>
                  <X className="w-5 h-5 text-slate-400" />
                </button>
              </div>
              <Suspense fallback={<div className="py-8 text-center text-xs text-slate-500">Loading receipt…</div>}>
              <ReceiptPreview
                invoice={quickViewInvoice}
                tenant={tenant}
                onOpenPrinterSettings={
                  permissions.settings || permissions.scaleConfig
                    ? () => {
                        setQuickViewInvoice(null);
                        openPrinterSettings();
                      }
                    : undefined
                }
              />
              </Suspense>
            </div>
          </div>
        )}

        {showExitConfirm && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4" role="alertdialog" aria-modal="true" aria-labelledby="exit-bizbill-title">
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 shadow-2xl">
              <h3 id="exit-bizbill-title" className="text-base font-bold">Exit BizBill Pro?</h3>
              <p className="text-sm text-slate-600 dark:text-slate-400">You are at the dashboard. Do you want to leave BizBill Pro?</p>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowExitConfirm(false)} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium">Stay</button>
                <button type="button" onClick={() => { setShowExitConfirm(false); void signOut(auth); }} className="px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-semibold">Sign out</button>
              </div>
            </div>
          </div>
        )}
        <OfflineIndicator pendingCount={pendingSyncCount} />
      </div>
    </ThermalPrinterProvider>
  );
}
