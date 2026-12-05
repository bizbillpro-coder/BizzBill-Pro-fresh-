import React, { useEffect, useState } from 'react';
import { History, KeyRound, Plus, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import {
  createStaffAccount,
  deleteStaffMember,
  makeId,
  recordAuditLog,
  saveCustomRoles,
  saveStaffMember,
} from '../services/firestoreService';
import { resetStaffPasswordForTenant } from '../lib/firebase';
import type {
  AuditLog,
  RoleDefinition,
  RolePermissions,
  StaffMember,
  Tenant,
} from '../types';

interface StaffRolesAuditViewProps {
  tenant: Tenant;
  staff: StaffMember[];
  auditLogs: AuditLog[];
  activeRoleId: string;
  isActualOwner: boolean;
  actorUid: string;
  actorName: string;
  onSwitchPreviewRole: (roleId: string) => void;
}

const PERMISSION_META: { key: keyof RolePermissions; label: string; group: string }[] = [
  { key: 'billing', label: 'POS Billing Counter', group: 'Billing' },
  { key: 'applyDiscounts', label: 'Apply Item & Bill Discounts', group: 'Billing' },
  { key: 'modifyPrices', label: 'Override Selling Prices', group: 'Billing' },
  { key: 'cancelBills', label: 'Cancel Finalized Bills', group: 'Billing' },
  { key: 'inventory', label: 'Products & Inventory', group: 'Inventory' },
  { key: 'adjustStock', label: 'Manual Stock Adjustments', group: 'Inventory' },
  { key: 'deleteProducts', label: 'Delete Products', group: 'Inventory' },
  { key: 'purchases', label: 'Purchase Invoices & Returns', group: 'Operations' },
  { key: 'customers', label: 'Customer Profiles & Ledgers', group: 'Operations' },
  { key: 'suppliers', label: 'Supplier Profiles & Ledgers', group: 'Operations' },
  { key: 'expenses', label: 'Expense Management', group: 'Operations' },
  { key: 'reports', label: 'View Business Reports', group: 'Analytics' },
  { key: 'exportReports', label: 'Export PDF / Excel / CSV', group: 'Analytics' },
  { key: 'scaleConfig', label: 'Weighing Scale & Barcode Rules', group: 'Settings' },
  { key: 'settings', label: 'Shop & Receipt Settings', group: 'Settings' },
  { key: 'staffManagement', label: 'Staff, Roles & Audit Logs', group: 'Admin' },
];

export const StaffRolesAuditView: React.FC<StaffRolesAuditViewProps> = ({
  tenant,
  staff,
  auditLogs,
  activeRoleId,
  isActualOwner,
  actorUid,
  actorName,
  onSwitchPreviewRole,
}) => {
  const [subTab, setSubTab] = useState<'staff' | 'roles' | 'audit'>('staff');
  const [showStaffModal, setShowStaffModal] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null);
  const [staffForm, setStaffForm] = useState({ name: '', email: '', phone: '', staffCode: '', password: '', role: 'cashier', active: true });
  const [staffFormError, setStaffFormError] = useState('');
  const [resetTarget, setResetTarget] = useState<StaffMember | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetSaving, setResetSaving] = useState(false);

  useEffect(() => {
    const onBack = (event: Event) => {
      if (resetTarget) {
        event.preventDefault();
        setResetTarget(null);
        return;
      }
      if (showStaffModal) {
        event.preventDefault();
        setShowStaffModal(false);
      }
    };
    window.addEventListener('bizbill:back', onBack);
    return () => window.removeEventListener('bizbill:back', onBack);
  }, [showStaffModal, resetTarget]);

  // Custom role creator / editor
  const [rolesDraft, setRolesDraft] = useState<RoleDefinition[]>(tenant.customRoles);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');
  const [savingRoles, setSavingRoles] = useState(false);

  // Audit search
  const [auditQuery, setAuditQuery] = useState('');

  const roles = tenant.customRoles;

  const openStaffForm = (member?: StaffMember) => {
    if (member) {
      setEditingStaff(member);
      setStaffForm({
        name: member.name,
        email: member.email,
        phone: member.phone,
        staffCode: member.staffCode || '',
        password: '',
        role: member.role,
        active: member.active,
      });
    } else {
      setEditingStaff(null);
      setStaffForm({ name: '', email: '', phone: '', staffCode: '', password: '', role: 'cashier', active: true });
    }
    setStaffFormError('');
    setShowStaffModal(true);
  };

  const handleSaveStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffForm.name.trim()) return;
    if (!editingStaff && (!staffForm.staffCode.trim() || staffForm.password.length < 6)) {
      setStaffFormError('Enter a Staff ID and a password of at least 6 characters.');
      return;
    }
    const matchedRole = roles.find((r) => r.id === staffForm.role && r.id !== 'owner') || roles.find((r) => r.id !== 'owner');
    if (!matchedRole) { setStaffFormError('Create a non-owner staff role before adding staff.'); return; }
    const staffPayload = {
      name: staffForm.name.trim(),
      email: staffForm.email.trim(),
      phone: staffForm.phone.trim(),
      staffCode: staffForm.staffCode.trim().toUpperCase(),
      role: matchedRole.id,
      active: staffForm.active,
      permissions: matchedRole.permissions,
      uid: editingStaff?.uid,
    };
    try {
      if (editingStaff) {
        await saveStaffMember(tenant.id, staffPayload, editingStaff.id);
      } else {
        await createStaffAccount(tenant, staffPayload, staffForm.password);
      }
      await recordAuditLog(
        tenant.id,
        actorUid,
        actorName,
        editingStaff ? 'STAFF_UPDATED' : 'STAFF_ADDED',
        staffForm.name,
        `Role assigned: ${matchedRole.name} (${staffForm.active ? 'Active' : 'Inactive'}); Staff ID: ${staffForm.staffCode || editingStaff?.staffCode || ''}`
      );
      setShowStaffModal(false);
    } catch (err) {
      setStaffFormError(err instanceof Error ? err.message : 'Unable to save staff account.');
    }
  };

  const handleResetStaffPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resetTarget) return;
    if (resetPassword.length < 8) {
      setResetError('Use a password with at least 8 characters.');
      return;
    }
    if (resetPassword !== resetPasswordConfirm) {
      setResetError('The two passwords do not match.');
      return;
    }
    setResetSaving(true);
    setResetError('');
    try {
      await resetStaffPasswordForTenant(tenant.id, resetTarget.id, resetPassword);
      await recordAuditLog(
        tenant.id,
        actorUid,
        actorName,
        'STAFF_PASSWORD_RESET',
        resetTarget.name,
        `Password reset for staff account ${resetTarget.staffCode || resetTarget.email}`
      ).catch(() => undefined);
      setResetTarget(null);
      setResetPassword('');
      setResetPasswordConfirm('');
    } catch (error) {
      setResetError(error instanceof Error ? error.message : 'Unable to reset this staff password.');
    } finally {
      setResetSaving(false);
    }
  };

  const toggleRolePermission = (roleId: string, permKey: keyof RolePermissions) => {
    if (roleId === 'owner') return; // Owner always retains full control
    setRolesDraft((prev) =>
      prev.map((r) =>
        r.id === roleId
          ? { ...r, permissions: { ...r.permissions, [permKey]: !r.permissions[permKey] } }
          : r
      )
    );
  };

  const handleAddCustomRole = () => {
    if (!newRoleName.trim()) return;
    const id = newRoleName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .slice(0, 32);
    if (rolesDraft.some((r) => r.id === id)) return;
    const blankPerms: RolePermissions = {
      billing: true,
      applyDiscounts: false,
      modifyPrices: false,
      cancelBills: false,
      inventory: false,
      deleteProducts: false,
      adjustStock: false,
      purchases: false,
      customers: true,
      suppliers: false,
      expenses: false,
      reports: false,
      exportReports: false,
      settings: false,
      scaleConfig: false,
      staffManagement: false,
    };
    setRolesDraft((prev) => [
      ...prev,
      {
        id: id || makeId('role'),
        name: newRoleName.trim(),
        description: newRoleDesc.trim() || 'Custom shop role',
        isSystem: false,
        permissions: blankPerms,
      },
    ]);
    setNewRoleName('');
    setNewRoleDesc('');
  };

  const handleSaveRolesMatrix = async () => {
    setSavingRoles(true);
    try {
      await saveCustomRoles(tenant.id, rolesDraft, actorUid, actorName);
    } finally {
      setSavingRoles(false);
    }
  };

  const filteredLogs = auditLogs.filter((l) => {
    if (!auditQuery.trim()) return true;
    const q = auditQuery.toLowerCase();
    return (
      l.actorName.toLowerCase().includes(q) ||
      l.action.toLowerCase().includes(q) ||
      l.target.toLowerCase().includes(q) ||
      l.details.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-4">
      {/* Counter Handover / Live Role Enforcement Switcher for Owners */}
      {isActualOwner && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              Active Terminal Role Mode (Counter Handover & RBAC Verification)
            </div>
            <p className="text-xs text-slate-500">
              Switch the active POS terminal role to enforce granular permissions across navigation, pricing, discounts, cancellations, and reports.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={activeRoleId}
              onChange={(e) => onSwitchPreviewRole(e.target.value)}
              className="rounded-lg border border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/30 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  Active Role: {r.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setSubTab('staff')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition ${
              subTab === 'staff'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Users className="w-3.5 h-3.5" /> Staff ({staff.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setRolesDraft(tenant.customRoles);
              setSubTab('roles');
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition ${
              subTab === 'roles'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" /> Roles & Permissions ({roles.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition ${
              subTab === 'audit'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <History className="w-3.5 h-3.5" /> Audit Logs ({auditLogs.length})
          </button>
        </div>

        {subTab === 'staff' && (
          <button
            type="button"
            onClick={() => openStaffForm()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
          >
            <Plus className="w-3.5 h-3.5" /> Add Staff Member
          </button>
        )}
      </div>

      {/* STAFF DIRECTORY */}
      {subTab === 'staff' && (
        <>
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 p-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Your Shop Code — share this with staff</div>
            <div className="text-lg font-mono font-bold tracking-widest text-slate-900 dark:text-white">{tenant.shopCode || 'Generating…'}</div>
          </div>
          <button type="button" disabled={!tenant.shopCode} onClick={() => void navigator.clipboard?.writeText(tenant.shopCode)} className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50">Copy Shop Code</button>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Staff Member</th>
                <th className="py-2.5 px-4 font-medium">Staff ID</th>
                <th className="py-2.5 px-4 font-medium">Email / Phone</th>
                <th className="py-2.5 px-4 font-medium">Assigned Role</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {staff.map((m) => {
                const roleObj = roles.find((r) => r.id === m.role);
                return (
                  <tr key={m.id}>
                    <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-white">{m.name}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-slate-300">{m.staffCode || '—'}</td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                      <div>{m.email}</div>
                      <div className="text-[11px]">{m.phone || '—'}</div>
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-800 dark:text-slate-200">
                      {roleObj?.name || m.role}
                    </td>
                    <td className="py-2.5 px-4">
                      <span className={m.active ? 'text-emerald-600 font-medium' : 'text-rose-600 font-medium'}>
                        {m.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right space-x-2">
                      {isActualOwner && m.role !== 'owner' && (
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(m);
                            setResetPassword('');
                            setResetPasswordConfirm('');
                            setResetError('');
                          }}
                          className="text-slate-600 dark:text-slate-300 hover:underline font-medium"
                        >
                          Reset Password
                        </button>
                      )}
                      {m.role !== 'owner' && (
                        <button
                          type="button"
                          onClick={() => openStaffForm(m)}
                          className="text-emerald-600 hover:underline font-medium"
                        >
                          Edit
                        </button>
                      )}
                      {m.role !== 'owner' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteStaffMember(tenant.id, m.id);
                            await recordAuditLog(tenant.id, actorUid, actorName, 'STAFF_DEACTIVATED', m.name, `Deactivated staff account (${m.staffCode || m.email})`);
                          }}
                          className="text-rose-600 hover:underline font-medium"
                        >
                          Deactivate
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}

      {/* ROLE & PERMISSIONS MATRIX */}
      {subTab === 'roles' && (
        <div className="space-y-4">
          {/* Create Custom Role */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-end gap-3 text-xs">
            <label className="flex-1 min-w-[180px] flex flex-col gap-1 font-medium">
              Create Custom Role Name
              <input
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                placeholder="e.g., Floor Supervisor, Accountant"
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <label className="flex-1 min-w-[220px] flex flex-col gap-1 font-medium">
              Description
              <input
                value={newRoleDesc}
                onChange={(e) => setNewRoleDesc(e.target.value)}
                placeholder="Scope of responsibilities..."
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </label>
            <button
              type="button"
              onClick={handleAddCustomRole}
              className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 text-white font-semibold"
            >
              Add Role
            </button>
            <button
              type="button"
              disabled={savingRoles}
              onClick={() => void handleSaveRolesMatrix()}
              className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50"
            >
              {savingRoles ? 'Saving...' : 'Save Permission Matrix'}
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Permission / Action</th>
                  {rolesDraft.map((r) => (
                    <th key={r.id} className="py-2.5 px-3 font-semibold text-center text-slate-900 dark:text-white">
                      <div className="flex items-center justify-center gap-1">
                        <span>{r.name}</span>
                        {!r.isSystem && (
                          <button
                            type="button"
                            onClick={() => setRolesDraft((prev) => prev.filter((x) => x.id !== r.id))}
                            className="text-rose-500"
                            title="Delete Custom Role"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {PERMISSION_META.map((pm) => (
                  <tr key={pm.key}>
                    <td className="py-2 px-4">
                      <span className="font-medium text-slate-800 dark:text-slate-200">{pm.label}</span>
                      <span className="ml-2 text-[10px] text-slate-400">{pm.group}</span>
                    </td>
                    {rolesDraft.map((r) => (
                      <td key={r.id} className="py-2 px-3 text-center">
                        <input
                          type="checkbox"
                          disabled={r.id === 'owner'}
                          checked={!!r.permissions[pm.key]}
                          onChange={() => toggleRolePermission(r.id, pm.key)}
                          className="rounded border-slate-300 text-emerald-600 cursor-pointer disabled:opacity-50"
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* AUDIT LOGS */}
      {subTab === 'audit' && (
        <div className="space-y-3">
          <input
            type="text"
            value={auditQuery}
            onChange={(e) => setAuditQuery(e.target.value)}
            placeholder="Filter audit logs by user, action, target, or details..."
            className="w-full max-w-md rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
          />
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Timestamp</th>
                  <th className="py-2.5 px-4 font-medium">User</th>
                  <th className="py-2.5 px-4 font-medium">Action</th>
                  <th className="py-2.5 px-4 font-medium">Target</th>
                  <th className="py-2.5 px-4 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-500">No audit logs recorded yet.</td>
                  </tr>
                ) : (
                  filteredLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {l.createdAt.slice(0, 19).replace('T', ' ')}
                      </td>
                      <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white">{l.actorName}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                        {l.action}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{l.target}</td>
                      <td className="py-2.5 px-4 text-slate-500">{l.details}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* STAFF PASSWORD RESET MODAL */}
      {resetTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={handleResetStaffPassword} className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">Reset Staff Password</h3>
                <p className="text-slate-500 mt-1">{resetTarget.name} · {resetTarget.staffCode || resetTarget.email}</p>
              </div>
              <button type="button" onClick={() => setResetTarget(null)} aria-label="Close password reset"><X className="w-4 h-4" /></button>
            </div>
            <label className="block font-medium">New Password
              <input required type="password" minLength={8} autoComplete="new-password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
            <label className="block font-medium">Confirm New Password
              <input required type="password" minLength={8} autoComplete="new-password" value={resetPasswordConfirm} onChange={(e) => setResetPasswordConfirm(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            </label>
            <p className="text-[11px] text-slate-500">The password is updated directly in Firebase Authentication and is not stored in the shop database.</p>
            {resetError && <p className="text-xs text-rose-600">{resetError}</p>}
            <button type="submit" disabled={resetSaving || resetPassword.length < 8 || resetPassword !== resetPasswordConfirm} className="w-full py-2.5 rounded-lg bg-emerald-600 text-white font-semibold disabled:opacity-50">
              {resetSaving ? 'Resetting…' : 'Reset Password'}
            </button>
          </form>
        </div>
      )}

      {/* STAFF MODAL */}
      {showStaffModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={handleSaveStaff} className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">{editingStaff ? 'Edit Staff Member' : 'Add Staff Member'}</h3>
              <button type="button" onClick={() => setShowStaffModal(false)}><X className="w-4 h-4" /></button>
            </div>
            <input required placeholder="Full Name *" value={staffForm.name} onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <input type="email" placeholder="Contact Email (optional)" value={staffForm.email} onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            {!editingStaff && (
              <>
                <label className="block font-medium">Staff ID
                  <input required autoCapitalize="characters" placeholder="Unique Staff ID (e.g. CASHIER01)" value={staffForm.staffCode} onChange={(e) => setStaffForm({ ...staffForm, staffCode: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono" />
                </label>
                <label className="block font-medium">Initial Password
                  <input required type="password" minLength={6} autoComplete="new-password" placeholder="At least 6 characters" value={staffForm.password} onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
                </label>
              </>
            )}
            {editingStaff && <div className="rounded-lg bg-slate-50 dark:bg-slate-800 p-2 text-xs">Staff ID: <strong className="font-mono">{editingStaff.staffCode || 'Legacy account'}</strong>. Use the Reset Password action in the staff list to set a new password.</div>}
            <input placeholder="Phone" value={staffForm.phone} onChange={(e) => setStaffForm({ ...staffForm, phone: e.target.value })} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2" />
            <label className="block font-medium">
              Assign Role
              <select value={staffForm.role} onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2">
                {roles.filter((r) => r.id !== 'owner').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={staffForm.active} onChange={(e) => setStaffForm({ ...staffForm, active: e.target.checked })} className="rounded text-emerald-600" />
              <span>Account Active</span>
            </label>
            {staffFormError && <p className="text-xs text-rose-600">{staffFormError}</p>}
            <button type="submit" className="w-full py-2.5 rounded-lg bg-emerald-600 text-white font-semibold">
              {editingStaff ? 'Update Staff' : 'Add Staff Member'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
