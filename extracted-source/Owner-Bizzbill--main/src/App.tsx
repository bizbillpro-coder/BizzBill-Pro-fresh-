
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { collection, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import {
  BarChart3,
  Building2,
  Eye,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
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
import { DashboardView } from './components/DashboardView';
import { deductStockDecimal, getTodayIST } from './engines/financial';
import { buildOfflineInvoiceCustomerUpdate } from './engines/offlineSync';
import { HelpSupportView } from './components/HelpSupportView';
import { InvoicesView } from './components/InvoicesView';
import { CustomersView, ExpensesView, SuppliersView } from './components/LedgersExpensesView';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { POSBillingView } from './components/POSBillingView';
import { ProductsInventoryView } from './components/ProductsInventoryView';
import { PurchasesView } from './components/PurchasesView';
import { ReceiptPreview } from './components/ReceiptPreview';
import { ReportsView } from './components/ReportsView';
import { SettingsView, type SettingsSubTab } from './components/SettingsView';
import { StaffRolesAuditView } from './components/StaffRolesAuditView';
import { SuperAdminView } from './components/SuperAdminView';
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
  signInStaffWithUserId,
  normalizeShopCode,
} from './lib/firebase';
import {
  bootstrapOrLoadUserTenant,
  checkIsSuperAdmin,
  normalizeTenant,
  syncOfflineOutbox,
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
  | 'help'
  | 'super_admin';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [unprovisionedAccount, setUnprovisionedAccount] = useState(false);

  // Shop-owner and staff credentials use separate authentication namespaces.
  const [loginAccountType, setLoginAccountType] = useState<'shop' | 'staff'>('shop');
  const [loginShopCode, setLoginShopCode] = useState('');
  const [staffShopCodeConfirmed, setStaffShopCodeConfirmed] = useState(false);
  const [loginUserId, setLoginUserId] = useState('');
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
  const [posHasMounted, setPosHasMounted] = useState(false);
  const [settingsHasMounted, setSettingsHasMounted] = useState(false);
  useEffect(() => {
    if (activeTab === 'pos') setPosHasMounted(true);
    if (activeTab === 'settings') setSettingsHasMounted(true);
  }, [activeTab]);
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
  const [isOnline, setIsOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine);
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

  // Suppress the browser long-press context menu on app surfaces while
  // preserving normal editing and selection inside form controls.
  useEffect(() => {
    const handleContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [data-allow-context-menu="true"]')) {
        return;
      }
      event.preventDefault();
    };
    document.addEventListener('contextmenu', handleContextMenu);
    return () => document.removeEventListener('contextmenu', handleContextMenu);
  }, []);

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

        let outbox: Awaited<ReturnType<typeof getOfflineOutbox>> = [];
        try {
          outbox = await getOfflineOutbox(loadedTenant.id);
          setPendingSyncCount(outbox.length);
        } catch (outboxError) {
          // A local storage read failure must not block login or masquerade as
          // an empty queue. Keep the dashboard in an explicit unknown state.
          setPendingSyncCount(-1);
          console.warn('Offline queue status is unavailable; queued sales were not marked as synced.', outboxError);
        }

        // Resume queued work on app startup when the device is already online.
        // The browser 'online' event does not fire if connectivity returned
        // while the app was closed.
        if (navigator.onLine && outbox.length > 0) {
          try {
            await syncOfflineOutbox(loadedTenant.id);
            const remaining = await getOfflineOutbox(loadedTenant.id);
            setPendingSyncCount(remaining.length);
          } catch (syncError) {
            console.warn('Offline queue will retry when connectivity is available.', syncError);
          }
        }
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Failed to initialize workspace');
      } finally {
        setLoadingWorkspace(false);
      }
    });
    return () => unsub();
  }, []);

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

  // Attach tenant-isolated real-time Firestore listeners only after auth + tenant are ready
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

    const activeStoredRole = tenant.customRoles?.find((role) => role.id === userRole);
    const rolePerms = activeStoredRole?.permissions;
    const isActualTenantOwner = tenant.ownerId === user.uid;

    // Subscribe only to collections permitted by the active staff role.
    // Reports access also includes the source data needed to calculate reports.
    if (isActualTenantOwner || rolePerms?.billing || rolePerms?.inventory || rolePerms?.reports) {
      subscribeCol<Product>('products', setProducts, 'products');
    } else {
      setProducts([]);
    }
    if (isActualTenantOwner || rolePerms?.billing || rolePerms?.reports) {
      subscribeCol<Invoice>('invoices', setInvoices, 'invoices');
    } else {
      setInvoices([]);
    }
    if (isActualTenantOwner || rolePerms?.purchases || rolePerms?.reports) {
      subscribeCol<Purchase>('purchases', setPurchases);
    } else {
      setPurchases([]);
    }
    if (isActualTenantOwner || rolePerms?.customers || rolePerms?.billing || rolePerms?.reports) {
      subscribeCol<Customer>('customers', setCustomers, 'customers');
    } else {
      setCustomers([]);
    }
    if (isActualTenantOwner || rolePerms?.suppliers || rolePerms?.purchases || rolePerms?.reports) {
      subscribeCol<Supplier>('suppliers', setSuppliers);
    } else {
      setSuppliers([]);
    }
    if (isActualTenantOwner || rolePerms?.expenses || rolePerms?.reports) {
      subscribeCol<Expense>('expenses', setExpenses);
    } else {
      setExpenses([]);
    }
    if (isActualTenantOwner || rolePerms?.staffManagement) {
      subscribeCol<StaffMember>('staff', setStaff);
    } else {
      setStaff([]);
    }
    if (isActualTenantOwner || rolePerms?.inventory || rolePerms?.reports) {
      subscribeCol<StockMovement>('stockMovements', setStockMovements);
    } else {
      setStockMovements([]);
    }
    const canViewAuditLogs =
      isActualTenantOwner || userRole === 'manager' || rolePerms?.auditCenter === true;
    if (canViewAuditLogs) {
      subscribeCol<AuditLog>('auditLogs', setAuditLogs);
    } else {
      setAuditLogs([]);
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [authReady, user, tenant?.id, tenant?.customRoles, userRole, isSuperAdmin]);

  // Auto-sync offline outbox when network reconnects
  const refreshOutboxCount = useCallback(async () => {
    if (!tenant) return;
    try {
      const outbox = await getOfflineOutbox(tenant.id);
      setPendingSyncCount(outbox.length);
    } catch (error) {
      setPendingSyncCount(-1);
      console.warn('Offline queue status is unavailable; no items were assumed synced.', error);
    }
  }, [tenant]);

  useEffect(() => {
    if (!tenant) return;
    const handleOnline = async () => {
      setIsOnline(true);
      try {
        await syncOfflineOutbox(tenant.id);
      } catch (error) {
        console.warn('Offline sync will retry; pending items remain in the durable queue.', error);
      } finally {
        await refreshOutboxCount();
      }
    };
    const handleOffline = () => setIsOnline(false);
    const handleOutboxChanged = () => { void refreshOutboxCount(); };
    setIsOnline(navigator.onLine);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('bizbill:outbox-changed', handleOutboxChanged);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('bizbill:outbox-changed', handleOutboxChanged);
    };
  }, [tenant, refreshOutboxCount]);

  // Resolve active RBAC permissions from tenant role definitions
  const activeRoleDef = useMemo(() => {
    const roles = tenant?.customRoles?.length ? tenant.customRoles : SYSTEM_DEFAULT_ROLES;
    const assignedRole = roles.find((role) => role.id === activeRoleId);
    if (assignedRole) return assignedRole;

    // Never fall back to the first role: owner is first in the default matrix.
    // A deleted/malformed staff role must lose UI permissions, not inherit owner access.
    if (tenant && user && tenant.ownerId === user.uid) {
      return roles.find((role) => role.id === 'owner') || SYSTEM_DEFAULT_ROLES[0];
    }
    return {
      id: 'restricted',
      name: 'Restricted',
      description: 'No permissions are assigned to this account.',
      isSystem: true,
      permissions: {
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
      },
    };
  }, [tenant, user, activeRoleId]);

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
      { id: 'staff', label: permissions.auditCenter && !permissions.staffManagement ? 'Audit & Alerts Center' : t(lang, 'staff'), icon: Shield, allowed: permissions.staffManagement || permissions.auditCenter || userRole === 'owner' },
      { id: 'settings', label: t(lang, 'settings'), icon: Settings, allowed: permissions.settings || permissions.scaleConfig },
      { id: 'help', label: 'Help & Support', icon: LifeBuoy, allowed: true },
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

  const handleContinueWithShopCode = () => {
    const normalizedCode = normalizeShopCode(loginShopCode);
    if (!/^[a-z0-9_-]{3,60}$/.test(normalizedCode)) {
      setAuthError('Enter the unique Shop Code supplied by your Super Admin.');
      return;
    }
    setLoginShopCode(normalizedCode);
    setStaffShopCodeConfirmed(true);
    setAuthError('');
  };

  const handleClientLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (!loginUserId.trim() || !loginPassword) return;
    if (loginAccountType === 'staff' && (!loginShopCode.trim() || !staffShopCodeConfirmed)) {
      setAuthError('Enter and confirm the Shop Code before entering staff credentials.');
      return;
    }
    setSigningIn(true);
    try {
      if (loginAccountType === 'staff') {
        await signInStaffWithUserId(loginShopCode, loginUserId, loginPassword);
      } else {
        await signInClientWithUserId(loginUserId, loginPassword);
      }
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
        setAuthError('Invalid User ID or Password. Check the credentials given by your administrator.');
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

  // --- Loading / Sign-In Gate ---
  if (!authReady || loadingWorkspace) {
    return (
      <div className="min-h-screen relative overflow-hidden flex items-center justify-center bg-slate-950 text-white px-6">
        <div className="absolute -top-32 -right-24 w-80 h-80 rounded-full bg-emerald-500/15 blur-3xl" />
        <div className="absolute -bottom-36 -left-24 w-96 h-96 rounded-full bg-cyan-500/10 blur-3xl" />
        <div className="relative w-full max-w-sm text-center space-y-6">
          <div className="relative mx-auto w-24 h-24">
            <div className="absolute inset-0 rounded-[2rem] border border-emerald-400/50 animate-ping opacity-20" />
            <div className="absolute inset-1 rounded-[1.8rem] border border-emerald-300/30 animate-pulse" />
            <img
              src={BIZBILL_APP_ICON_URL}
              alt="BizBill Pro"
              className="absolute inset-4 w-16 h-16 rounded-2xl shadow-2xl shadow-emerald-950/40"
            />
          </div>
          <div className="space-y-1.5">
            <div className="text-xl font-bold tracking-wide">BizBill Workspace</div>
            <div className="text-xs text-slate-400">Your shop. Your counter. Ready for business.</div>
          </div>
          <div className="flex items-center justify-center gap-2.5">
            <span className="w-4 h-4 rounded-full border-2 border-emerald-300/30 border-t-emerald-300 animate-spin" />
            <span className="text-xs font-medium text-emerald-100">
              {authReady ? 'Opening your shop workspace…' : 'Securing your session…'}
            </span>
          </div>
          <div className="text-[10px] tracking-[0.18em] uppercase text-slate-500">BizBill Pro · Retail operations</div>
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
            <strong>Client User ID & Password</strong> issued by your BizBill Pro administrator.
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
            <PWAInstallButton compact />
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
                    Client Shop Sign In
                  </h2>
                  <p className="text-xs text-slate-500">
                    Enter the User ID & Password provided by your administrator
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

              <form onSubmit={handleClientLogin} className="space-y-3">
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                  <button type="button" onClick={() => { setLoginAccountType('shop'); setStaffShopCodeConfirmed(false); setAuthError(''); }} className={`rounded-lg py-2 text-xs font-semibold transition ${loginAccountType === 'shop' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}>Shop Owner</button>
                  <button type="button" onClick={() => { setLoginAccountType('staff'); setStaffShopCodeConfirmed(false); setAuthError(''); }} className={`rounded-lg py-2 text-xs font-semibold transition ${loginAccountType === 'staff' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}>Staff Login</button>
                </div>
                {loginAccountType === 'staff' && (
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Shop Code
                    <input
                      required
                      type="text"
                      autoComplete="organization"
                      placeholder="Enter the Shop Code"
                      value={loginShopCode}
                      onChange={(e) => { setLoginShopCode(normalizeShopCode(e.target.value)); setStaffShopCodeConfirmed(false); setLoginUserId(''); setLoginPassword(''); setAuthError(''); }}
                      className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </label>
                )}
                {(loginAccountType !== 'staff' || staffShopCodeConfirmed) && (
                  <>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {loginAccountType === 'staff' ? 'Staff Login ID' : 'Shop Client User ID'}
                      <input
                        required
                        type="text"
                        autoComplete="username"
                        placeholder={loginAccountType === 'staff' ? 'Enter your Staff Login ID' : 'Enter your Shop Client User ID'}
                        value={loginUserId}
                        onChange={(e) => setLoginUserId(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </label>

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
                      {signingIn ? 'Signing In...' : 'Sign In to Shop'}
                    </button>
                  </>
                )}
                {loginAccountType === 'staff' && !staffShopCodeConfirmed && (
                  <button
                    type="button"
                    onClick={handleContinueWithShopCode}
                    className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700"
                  >
                    Continue with Shop Code
                  </button>
                )}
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

  // Enforce subscription expiry in the client UI as well as Firestore rules.
  // The end date is inclusive in India Standard Time.
  const isSubscriptionExpired = Boolean(
    tenant.subscriptionEndsAt && tenant.subscriptionEndsAt < getTodayIST()
  );

  // Suspended / Inactive / Expired tenant lockout notice (except for Super Admin)
  if (
    (tenant.planStatus === 'suspended' ||
      tenant.planStatus === 'expired' ||
      tenant.planStatus === 'inactive' ||
      isSubscriptionExpired) &&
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
            Your workspace <strong>{tenant.businessName}</strong> is currently {isSubscriptionExpired ? 'expired' : tenant.planStatus}.
            Please contact your BizBill Pro administrator to renew or reactivate access. {isSubscriptionExpired ? `Your subscription ended on ${tenant.subscriptionEndsAt}.` : ''}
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

  const handlePersistPrinterConfig = async (nextPrinterConfig: ThermalPrinterConfig) => {
    setTenant((prev) => (prev ? { ...prev, printerConfig: nextPrinterConfig } : prev));
    if (permissions.settings || permissions.scaleConfig) {
      await updateTenantSettings(tenant.id, { printerConfig: nextPrinterConfig });
    }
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
              <PWAInstallButton compact />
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
                actorName={actorName}
                isOnline={isOnline}
                pendingSyncCount={pendingSyncCount}
                onNavigate={(tab) => navigateTo(tab as NavTab)}
                onViewInvoice={(inv) => setQuickViewInvoice(inv)}
              />
            )}

            {posHasMounted && (
              <div className={activeTab === 'pos' ? 'block' : 'hidden'}>
              <POSBillingView
                isActive={activeTab === 'pos'}
                tenant={tenant}
                products={products}
                customers={customers}
                heldInvoices={heldInvoices}
                cashierName={actorName}
                actorUid={user.uid}
                permissions={permissions}
                onInvoiceSaved={(saved) => {
                  if (saved.status === 'cancelled') {
                    // POS uses a cancelled local snapshot only to hide a held
                    // bill whose durable delete is queued for offline sync.
                    setInvoices((prev) => prev.filter((invoice) => invoice.id !== saved.id));
                    return;
                  }
                  setTenant((prev) =>
                    prev ? { ...prev, invoiceCounter: (prev.invoiceCounter || 1001) + 1 } : prev
                  );
                  if (saved.offlineCreated) {
                    setInvoices((prev) => [saved, ...prev.filter((invoice) => invoice.id !== saved.id)]);

                    // Apply offline sales to the in-memory workspace immediately.
                    // Without this, the same device could sell repeatedly against
                    // a stale cached stock quantity before reconnecting.
                    if (saved.status !== 'held') {
                      const sold = new Map<string, number>();
                      saved.items.forEach((item) => {
                        sold.set(item.productId, (sold.get(item.productId) || 0) + item.baseQty);
                      });
                      const nextProducts = products.map((product) => {
                        const quantity = sold.get(product.id) || 0;
                        return quantity > 0
                          ? { ...product, currentStock: deductStockDecimal(product.currentStock, quantity) }
                          : product;
                      });
                      setProducts(nextProducts);
                      void saveOfflineCache(tenant.id, 'products', nextProducts);
                    }

                    if (saved.customerId) {
                      const syncedAt = new Date().toISOString();
                      const nextCustomers = customers.map((customer) => {
                        if (customer.id !== saved.customerId) return customer;
                        const update = buildOfflineInvoiceCustomerUpdate(saved, customer, saved.id, syncedAt);
                        return update ? { ...customer, ...update, updatedAt: syncedAt } : customer;
                      });
                      setCustomers(nextCustomers);
                      void saveOfflineCache(tenant.id, 'customers', nextCustomers);
                    }

                    void refreshOutboxCount();
                  }
                }}
                onOpenPrinterSettings={
                  permissions.settings || permissions.scaleConfig ? openPrinterSettings : undefined
                }
              />
              </div>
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
                onProductStockChanged={(productId, newStock) => {
                  const nextProducts = products.map((product) =>
                    product.id === productId ? { ...product, currentStock: newStock } : product
                  );
                  setProducts(nextProducts);
                  if (tenant) void saveOfflineCache(tenant.id, 'products', nextProducts);
                }}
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
                isActualOwner={userRole === 'owner'}
                canManageStaff={permissions.staffManagement || userRole === 'owner'}
                canManageRoles={permissions.staffManagement || userRole === 'owner'}
                canViewAudit={permissions.auditCenter || userRole === 'owner'}
                actorUid={user.uid}
                actorName={actorName}
                onSwitchPreviewRole={(rid) => setActiveRoleId(rid)}
                onRolesSaved={(roles) => setTenant((current) => current ? { ...current, customRoles: roles } : current)}
              />
            )}

            {settingsHasMounted && (
              <div className={activeTab === 'settings' ? 'block' : 'hidden'}>
              <SettingsView
                isActive={activeTab === 'settings'}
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
              </div>
            )}

            {activeTab === 'help' && <HelpSupportView shopName={tenant.businessName} />}

            {activeTab === 'super_admin' && isSuperAdmin && (
              <SuperAdminView
                tenants={allTenants}
                payments={subPayments}
                onRefresh={() => void refreshSuperAdminData()}
              />
            )}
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
