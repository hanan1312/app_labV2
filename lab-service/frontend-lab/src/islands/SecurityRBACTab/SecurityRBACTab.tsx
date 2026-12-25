import { useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser, DEFAULT_DASHBOARD_CARDS } from '../../lib/useCurrentUser';
import { RecordDetailModal, isInteractiveTarget, type RecordDetailData } from '../../lib/RecordDetailModal';

interface TierOption {
  id: number;
  name: string;
  max_total_users: number;
  max_admins: number;
  max_users: number;
}

interface OrganizationItem {
  id: number;
  name: string;
  tier_id: number | null;
  tier_name: string;
  max_total_users: number;
  max_admins: number;
  max_users: number;
  allow_admin_manage_users: boolean;
  created_by: string;
  user_count: number;
  admin_count: number;
  regular_user_count: number;
}

interface SecurityUser {
  id: number;
  username: string;
  email: string;
  has_recovery_email?: boolean;
  role: string;
  roles?: string[];
  organization_id?: number | null;
  assigned_admin_id?: number | null;
  is_active: boolean;
  exempt_from_session_policy?: boolean;
  must_change_password: boolean;
  is_online: boolean;
  employee_id: number | null;
  employee_name: string | null;
  permissions: string;
}

interface RoleFeaturesPayload {
  can_new_order_action: boolean;
  can_edit_patient_action: boolean;
  clickable_patient_records: boolean;
  clickable_dashboard_cards: string[];
}

interface RoleItem {
  id: number;
  name: string;
  color: string;
  default_permissions: string;
  dashboard_cards?: string[];
  role_features?: RoleFeaturesPayload;
  can_sign_in: boolean;
  is_builtin: boolean;
  user_count: number;
}

interface SecurityPolicy {
  pw_min_length: number;
  pw_require_letter_number: boolean;
  pw_require_mixed_case: boolean;
  pw_require_symbol: boolean;
  pw_expiry_days: number;
  lockout_max_attempts: number;
  lockout_duration_minutes: number;
  idle_logout_timeout: number;
  login_notice: string;
  show_demo_accounts: boolean;
  standard_work_hours_per_day: number;
}

interface ResetRequest {
  id: number;
  user_id: number;
  username: string;
  status: string;
  handled_by: string | null;
  recovery_email?: string;
  has_recovery_email?: boolean;
  is_active?: boolean;
  is_locked?: boolean;
  created_at: string;
}

interface HolidayLoginReq {
  id: number;
  user_id: number;
  username: string;
  holiday_date: string;
  holiday_name: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by?: string;
  reviewed_at?: string | null;
  created_at?: string | null;
}

interface EmployeeOption {
  id: number;
  name: string;
  email?: string;
  username?: string;
}

interface PermissionOption {
  key: string;
  label: string;
}

const DASHBOARD_CARD_META: Record<string, { label: string; icon: string; color: string }> = {
  all_patients: { label: 'All Patients', icon: '👥', color: '#3b82f6' },
  samples_waiting: { label: 'Samples Waiting For Collection', icon: '🧪', color: '#06b6d4' },
  collected: { label: 'Collected', icon: '🧫', color: '#f97316' },
  finished_results: { label: 'Finished Results', icon: '📋', color: '#14b8a6' },
  delivered_results: { label: 'Delivered Results', icon: '✅', color: '#22c55e' },
};

function readTabPermissionOptions(): PermissionOption[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.nav-tab[data-tab]'))
    .map((tab) => {
      const key = tab.getAttribute('data-tab') || '';
      const label = tab.querySelector('.nav-label')?.textContent?.trim()
        || tab.querySelector('span:last-child')?.textContent?.trim()
        || key;
      return { key, label };
    })
    .filter((opt) => opt.key && opt.key !== 'tiers');
}

function getCurrentUserAccess() {
  const user = (window as any).currentUser;
  const sim = (window as any)._viewAsSimulation;
  const isMaster =
    !sim &&
    (Boolean(user?.is_master) ||
      String(user?.id || '').startsWith('master_') ||
      (user?.role || '').toLowerCase() === 'lab_master' ||
      (user?.username || '').toLowerCase() === 'lab_master');
  const permsSource = sim ? (sim.permissions || []) : (user?.permissions || '').split(',');
  const myPermissions = new Set<string>(
    permsSource.map((p: string) => p.trim()).filter(Boolean)
  );
  return { isMaster, myPermissions };
}

const DEFAULT_POLICY: SecurityPolicy = {
  pw_min_length: 6,
  pw_require_letter_number: false,
  pw_require_mixed_case: false,
  pw_require_symbol: false,
  pw_expiry_days: 0,
  lockout_max_attempts: 5,
  lockout_duration_minutes: 5,
  idle_logout_timeout: 0,
  login_notice: '',
  show_demo_accounts: false,
  standard_work_hours_per_day: 8,
};

export default function SecurityRBACTab() {
  const { t } = useTranslations();
  const { user: currentUser, isAdmin, isMaster } = useCurrentUser();

  const [activeSubTab, setActiveSubTab] = useState<'users' | 'roles' | 'policy'>(() => {
    const fromUrl = typeof window.getInitialSubTab === 'function' ? window.getInitialSubTab('security') : null;
    return fromUrl === 'roles' || fromUrl === 'policy' || fromUrl === 'users' ? fromUrl : 'users';
  });
  const [refreshTick, setRefreshTick] = useState(0);

  // Organisations & Tiers (Master sees Organisations landing first; Admins skip directly to Security & Users)
  const [tiers, setTiers] = useState<TierOption[]>([]);
  const [organizations, setOrganizations] = useState<OrganizationItem[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<number | 'all' | null>(null);

  // Organisation Modal (Master only)
  const [orgModalOpen, setOrgModalOpen] = useState(false);
  const [editingOrg, setEditingOrg] = useState<OrganizationItem | null>(null);
  const [orgName, setOrgName] = useState('');
  const [orgTierId, setOrgTierId] = useState<string>('');
  const [orgAllowAdminManage, setOrgAllowAdminManage] = useState(true);
  const [orgInitAdminUsername, setOrgInitAdminUsername] = useState('');
  const [orgInitAdminEmail, setOrgInitAdminEmail] = useState('');
  const [savingOrg, setSavingOrg] = useState(false);

  // Data
  const [users, setUsers] = useState<SecurityUser[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [resetRequests, setResetRequests] = useState<ResetRequest[]>([]);
  const [holidayRequests, setHolidayRequests] = useState<HolidayLoginReq[]>([]);
  const [handlingHolidayReqId, setHandlingHolidayReqId] = useState<number | null>(null);
  const [policy, setPolicy] = useState<SecurityPolicy>(DEFAULT_POLICY);
  const [loadError, setLoadError] = useState(false);

  // Users filters
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  // Create User Modal (Multi-role checkboxes + Assigned Admin + Optional Temp Password)
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newEmpId, setNewEmpId] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newUseTempPassword, setNewUseTempPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [newConfirmPassword, setNewConfirmPassword] = useState('');
  const [newRoles, setNewRoles] = useState<Set<string>>(new Set(['user']));
  const [newAssignedAdminId, setNewAssignedAdminId] = useState<string>('');
  const [newExemptPolicy, setNewExemptPolicy] = useState(false);
  const [creating, setCreating] = useState(false);

  // Edit User Modal (Username + Recovery Email + Multi-role checkboxes + Password Reset + Permissions)
  const [editUser, setEditUser] = useState<SecurityUser | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editRoles, setEditRoles] = useState<Set<string>>(new Set(['user']));
  const [editAssignedAdminId, setEditAssignedAdminId] = useState<string>('');
  const [editEmail, setEditEmail] = useState('');
  const [editNewPassword, setEditNewPassword] = useState('');
  const [editConfirmPassword, setEditConfirmPassword] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editExemptPolicy, setEditExemptPolicy] = useState(false);
  const [editPerms, setEditPerms] = useState<Set<string>>(new Set());
  const [modalOptions, setModalOptions] = useState<PermissionOption[]>([]);
  const [savingUser, setSavingUser] = useState(false);

  // Role Modal (Master only — includes Dashboard Cards checkboxes + Drag-and-Drop flow order!)
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const [roleName, setRoleName] = useState('');
  const [roleColor, setRoleColor] = useState('#5cbdb9');
  const [roleCanSignIn, setRoleCanSignIn] = useState(true);
  const [rolePerms, setRolePerms] = useState<Set<string>>(new Set());
  const [roleCardOrder, setRoleCardOrder] = useState<string[]>([...DEFAULT_DASHBOARD_CARDS]);
  const [roleCardEnabled, setRoleCardEnabled] = useState<Set<string>>(new Set(DEFAULT_DASHBOARD_CARDS));
  const [roleCardClickable, setRoleCardClickable] = useState<Set<string>>(new Set(DEFAULT_DASHBOARD_CARDS));
  const [roleCanNewOrder, setRoleCanNewOrder] = useState(true);
  const [roleCanEditPatient, setRoleCanEditPatient] = useState(true);
  const [roleClickableRecords, setRoleClickableRecords] = useState(true);
  const [roleFeaturesCustomized, setRoleFeaturesCustomized] = useState(false);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [savingRole, setSavingRole] = useState(false);

  // Policy & Recovery
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [handlingReqId, setHandlingReqId] = useState<number | null>(null);
  const [detail, setDetail] = useState<RecordDetailData | null>(null);

  const reload = () => {
    setRefreshTick((n) => n + 1);
    window.dispatchEvent(new CustomEvent('lab:users-updated'));
  };

  // Non-master Admins must always stay on 'users' sub-tab (Roles & Policy are Master-only)
  useEffect(() => {
    if (!isMaster && activeSubTab !== 'users') {
      setActiveSubTab('users');
    }
  }, [isMaster, activeSubTab]);

  useEffect(() => {
    const onRefresh = () => setRefreshTick((n) => n + 1);
    const onTiersUpdated = () => setRefreshTick((n) => n + 1);
    const onOpenUsers = () => {
      setActiveSubTab('users');
      window.setSubTabUrl?.('security', 'users');
      setRefreshTick((n) => n + 1);
    };
    const onSubTab = (e: Event) => {
      const d = (e as CustomEvent<{ tabName?: string; subtab?: string }>).detail;
      if (d?.tabName === 'security' && (d.subtab === 'users' || d.subtab === 'roles' || d.subtab === 'policy')) {
        setActiveSubTab(d.subtab);
      }
    };
    window.addEventListener('lab:refresh-security', onRefresh);
    window.addEventListener('lab:tiers-updated', onTiersUpdated);
    window.addEventListener('lab:open-security-users', onOpenUsers);
    window.addEventListener('lab:subtab-changed', onSubTab);
    return () => {
      window.removeEventListener('lab:refresh-security', onRefresh);
      window.removeEventListener('lab:tiers-updated', onTiersUpdated);
      window.removeEventListener('lab:open-security-users', onOpenUsers);
      window.removeEventListener('lab:subtab-changed', onSubTab);
    };
  }, []);

  useEffect(() => {
    window.setSubTabUrl?.('security', activeSubTab, true);
  }, [activeSubTab]);

  const effectiveOrgId: number | null = isMaster
    ? (typeof selectedOrgId === 'number' ? selectedOrgId : null)
    : (currentUser?.organizationId ?? (organizations[0]?.id ?? null));

  useEffect(() => {
    let cancelled = false;
    const usersUrl =
      isMaster && typeof selectedOrgId === 'number'
        ? `/api/auth/users?organization_id=${selectedOrgId}`
        : '/api/auth/users';
    const resetReqsUrl =
      isMaster && typeof selectedOrgId === 'number'
        ? `/api/auth/reset-requests?organization_id=${selectedOrgId}`
        : '/api/auth/reset-requests';
    const holidayReqsUrl =
      isMaster && typeof selectedOrgId === 'number'
        ? `/api/auth/holiday-login-requests?organization_id=${selectedOrgId}`
        : '/api/auth/holiday-login-requests';

    Promise.all([
      apiFetch(usersUrl).then((r) => (r.ok ? r.json() : Promise.reject())),
      isAdmin ? apiFetch('/api/auth/roles').then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
      apiFetch('/api/auth/policy').then((r) => (r.ok ? r.json() : DEFAULT_POLICY)),
      isAdmin ? apiFetch(resetReqsUrl).then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
      isAdmin ? apiFetch(holidayReqsUrl).then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
      isAdmin ? apiFetch('/api/hr/employees').then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
      isAdmin ? apiFetch('/api/auth/tiers').then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
      isAdmin ? apiFetch('/api/auth/organizations').then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
    ])
      .then(([uData, rData, pData, reqData, holReqData, empData, tData, oData]) => {
        if (cancelled) return;
        setUsers(
          (Array.isArray(uData) ? uData : []).filter(
            (u: SecurityUser) =>
              !u.username.toLowerCase().endsWith('_master') &&
              !u.role.toLowerCase().endsWith('_master')
          )
        );
        setRoles(Array.isArray(rData) ? rData : []);
        setPolicy({ ...DEFAULT_POLICY, ...pData });
        setResetRequests(Array.isArray(reqData) ? reqData : []);
        setHolidayRequests(Array.isArray(holReqData) ? holReqData : []);
        setEmployees(Array.isArray(empData) ? empData : []);
        setTiers(Array.isArray(tData) ? tData : []);
        setOrganizations(Array.isArray(oData) ? oData : []);
        setLoadError(false);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshTick, isAdmin, isMaster, selectedOrgId]);

  const activeOrg: OrganizationItem | null =
    effectiveOrgId !== null
      ? organizations.find((o) => o.id === effectiveOrgId) || null
      : null;

  // Whether current viewer can see/use the "Manage" button on users
  const canShowManageBtn = isMaster || (isAdmin && (activeOrg ? activeOrg.allow_admin_manage_users : true));

  function getAvailablePermissionOptions() {
    const { isMaster: realMaster, myPermissions } = getCurrentUserAccess();
    const allOptions = [
      ...readTabPermissionOptions(),
      { key: 'approve_results', label: t('alerts.approve_results_permission', 'Approve Pending Results (Check)') },
      {
        key: 'confirm_warehouse_bills',
        label: t('alerts.confirm_warehouse_bills_permission', 'Confirm Warehouse Bills (Approve Requested Bills)'),
      },
      {
        key: 'cameras',
        label: t('alerts.cameras_permission', 'Live Cameras Monitor (Split Window & Topbar Button)'),
      },
      ...(realMaster
        ? [
            {
              key: 'whatsapp_pairing',
              label: t('alerts.whatsapp_pairing_permission', 'WhatsApp Device Pairing (Topbar Button)'),
            },
          ]
        : []),
    ];
    return realMaster ? allOptions : allOptions.filter((opt) => myPermissions.has(opt.key));
  }

  // --- ORGANISATIONS ACTIONS (Master only) ---
  function openCreateOrgModal() {
    setEditingOrg(null);
    setOrgName('');
    setOrgTierId(tiers[0] ? String(tiers[0].id) : '');
    setOrgAllowAdminManage(true);
    setOrgInitAdminUsername('');
    setOrgInitAdminEmail('');
    setOrgModalOpen(true);
  }

  function openEditOrgModal(org: OrganizationItem) {
    setEditingOrg(org);
    setOrgName(org.name);
    setOrgTierId(org.tier_id ? String(org.tier_id) : (tiers[0] ? String(tiers[0].id) : ''));
    setOrgAllowAdminManage(org.allow_admin_manage_users);
    setOrgInitAdminUsername('');
    setOrgInitAdminEmail('');
    setOrgModalOpen(true);
  }

  async function handleSaveOrg(e: FormEvent) {
    e.preventDefault();
    if (!orgName.trim()) {
      window.showAlert('Organisation name is required.', 'error');
      return;
    }
    if (!orgTierId) {
      window.showAlert('Please create and select a Tier first in the Tiers tab.', 'error');
      return;
    }
    setSavingOrg(true);
    try {
      const url = editingOrg ? `/api/auth/organizations/${editingOrg.id}` : '/api/auth/organizations';
      const method = editingOrg ? 'PUT' : 'POST';
      const bodyPayload: Record<string, unknown> = {
        name: orgName.trim(),
        tier_id: Number(orgTierId),
        allow_admin_manage_users: orgAllowAdminManage,
      };
      if (!editingOrg && orgInitAdminUsername.trim()) {
        bodyPayload.initial_admin = {
          username: orgInitAdminUsername.trim(),
          email: orgInitAdminEmail.trim(),
        };
      }
      const res = await apiFetch(url, { method, body: JSON.stringify(bodyPayload) });
      const data = await res.json();
      if (!res.ok) {
        window.showAlert(data.error || 'Failed to save organisation.', 'error');
        return;
      }
      setOrgModalOpen(false);
      if (data.initial_admin) {
        window.alert(
          `Organisation "${orgName.trim()}" created!\n\nInitial Admin Account: ${data.initial_admin.username}\nTemporary Password (shown once): ${data.initial_admin.temp_password}`
        );
      } else {
        window.showAlert(editingOrg ? 'Organisation updated.' : `Organisation "${orgName.trim()}" created.`, 'success');
      }
      reload();
    } catch {
      window.showAlert('Network error saving organisation.', 'error');
    } finally {
      setSavingOrg(false);
    }
  }

  async function handleDeleteOrg(org: OrganizationItem) {
    if (!window.confirm(`Delete organisation "${org.name}"? Existing users will be detached from it.`)) return;
    const res = await apiFetch(`/api/auth/organizations/${org.id}`, { method: 'DELETE' });
    if (res.ok) {
      window.showAlert(`Organisation "${org.name}" deleted.`, 'success');
      if (selectedOrgId === org.id) setSelectedOrgId(null);
      reload();
    }
  }

  async function handleToggleOrgAdminManage(org: OrganizationItem) {
    const res = await apiFetch(`/api/auth/organizations/${org.id}`, {
      method: 'PUT',
      body: JSON.stringify({ allow_admin_manage_users: !org.allow_admin_manage_users }),
    });
    if (res.ok) {
      window.showAlert(
        !org.allow_admin_manage_users
          ? 'Manage Users button enabled for Organisation Admins.'
          : 'Manage Users button hidden from Organisation Admins.',
        'success'
      );
      reload();
    }
  }

  // --- USERS ACTIONS ---
  function handleEmployeeSelect(empId: string) {
    setNewEmpId(empId);
    const emp = employees.find((e) => String(e.id) === empId);
    if (emp) {
      if (emp.email) setNewEmail(emp.email);
      if (!newUsername) setNewUsername(emp.name.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    if (!newUsername.trim()) return;
    const selectedRolesArr = [...newRoles];
    if (selectedRolesArr.length === 0) {
      window.showAlert('Please select at least one role.', 'error');
      return;
    }
    if (!newUseTempPassword) {
      if (!newPassword.trim()) {
        window.showAlert('Please enter a password, or enable "Generate Temp Password".', 'error');
        return;
      }
      if (newPassword !== newConfirmPassword) {
        window.showAlert('Passwords do not match.', 'error');
        return;
      }
    }
    setCreating(true);
    try {
      const res = await apiFetch('/api/auth/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername.trim(),
          email: newEmail.trim(),
          use_temp_password: newUseTempPassword,
          password: newUseTempPassword ? undefined : newPassword.trim(),
          roles: selectedRolesArr,
          role: selectedRolesArr.includes('admin') ? 'admin' : selectedRolesArr[0],
          organization_id: effectiveOrgId,
          assigned_admin_id: selectedRolesArr.includes('admin') ? null : (newAssignedAdminId ? Number(newAssignedAdminId) : null),
          employee_id: newEmpId ? Number(newEmpId) : null,
          exempt_from_session_policy: newExemptPolicy,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        window.showAlert(data.error || 'Failed to create user', 'error');
        return;
      }
      setShowCreateModal(false);
      setNewEmpId('');
      setNewUsername('');
      setNewEmail('');
      setNewUseTempPassword(false);
      setNewPassword('');
      setNewConfirmPassword('');
      setNewRoles(new Set(['user']));
      setNewAssignedAdminId('');
      setNewExemptPolicy(false);
      if (data.is_temp_password && data.temp_password) {
        window.alert(
          `Account created: ${data.username}\n\nTemporary Password (shown once): ${data.temp_password}\n` +
            (data.email_sent ? 'Credentials were also emailed to the user.' : 'Share this password with the user. They will be asked to change it on first login.')
        );
      } else {
        window.showAlert(
          `Account created for ${data.username}!` +
            (data.recovery_email ? ` Recovery email: ${data.recovery_email}.` : ''),
          'success'
        );
      }
      reload();
    } catch {
      window.showAlert('Failed to connect to server.', 'error');
    } finally {
      setCreating(false);
    }
  }

  function openUserDrawer(u: SecurityUser) {
    setModalOptions(getAvailablePermissionOptions());
    setEditUser(u);
    setEditUsername(u.username || '');
    const uRoles = Array.isArray(u.roles) && u.roles.length ? u.roles : [u.role || 'user'];
    setEditRoles(new Set(uRoles));
    setEditAssignedAdminId(u.assigned_admin_id ? String(u.assigned_admin_id) : '');
    setEditEmail(u.email || '');
    setEditNewPassword('');
    setEditConfirmPassword('');
    setEditActive(u.is_active);
    setEditExemptPolicy(Boolean(u.exempt_from_session_policy));
    setEditPerms(new Set(u.permissions ? u.permissions.split(',').filter(Boolean) : []));
  }

  function getRoleColor(roleName: string) {
    const match = roles.find((r) => r.name.toLowerCase() === (roleName || '').toLowerCase());
    return match?.color || '#5cbdb9';
  }

  async function handleSaveUser() {
    if (!editUser) return;
    const selectedRolesArr = [...editRoles];
    if (selectedRolesArr.length === 0) {
      window.showAlert('Select at least one role for this user.', 'error');
      return;
    }
    if (editNewPassword.trim() && editNewPassword !== editConfirmPassword) {
      window.showAlert('New passwords do not match.', 'error');
      return;
    }
    setSavingUser(true);
    try {
      // Run sequentially (avoid concurrent SQLite write lock between user update and permissions sync)
      const uRes = await apiFetch(`/api/auth/users/${editUser.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          username: editUsername.trim(),
          roles: selectedRolesArr,
          role: selectedRolesArr.includes('admin') ? 'admin' : selectedRolesArr[0],
          assigned_admin_id: selectedRolesArr.includes('admin') ? null : (editAssignedAdminId ? Number(editAssignedAdminId) : null),
          email: editEmail.trim(),
          is_active: editActive,
          exempt_from_session_policy: editExemptPolicy,
          apply_role_permissions: !canShowManageBtn,
          new_password: editNewPassword.trim() || undefined,
        }),
      });
      if (!uRes.ok) {
        const errJ = await uRes.json().catch(() => ({}));
        window.showAlert(errJ.error || 'Failed to update user.', 'error');
        return;
      }

      if (canShowManageBtn) {
        const pRes = await apiFetch(`/api/auth/users/${editUser.id}/permissions`, {
          method: 'PUT',
          body: JSON.stringify({ permissions: [...editPerms].join(',') }),
        });
        if (!pRes.ok) {
          const errJ = await pRes.json().catch(() => ({}));
          window.showAlert(errJ.error || 'User saved, but failed to update tab permissions.', 'warn');
          reload();
          return;
        }
      }

      window.showAlert('User updated!', 'success');
      setEditUser(null);
      reload();
    } catch {
      window.showAlert('Failed to update user.', 'error');
    } finally {
      setSavingUser(false);
    }
  }

  async function handleToggleUserActive(u: SecurityUser) {
    const nextActive = !u.is_active;
    const verb = nextActive ? 'Activate' : 'Deactivate';
    if (!window.confirm(`${verb} account "${u.username}"?`)) return;
    const res = await apiFetch(`/api/auth/users/${u.id}`, {
      method: 'PUT',
      body: JSON.stringify({ is_active: nextActive }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      window.showAlert(data.error || `Failed to ${verb.toLowerCase()} user.`, 'error');
      return;
    }
    window.showAlert(`User ${u.username} ${nextActive ? 'activated' : 'deactivated'}.`, nextActive ? 'success' : 'warn');
    reload();
  }

  async function handleIssueTempPassword(u: SecurityUser) {
    if (!window.confirm(`Issue a new temporary password for ${u.username}?`)) return;
    const res = await apiFetch(`/api/auth/users/${u.id}`, {
      method: 'PUT',
      body: JSON.stringify({ issue_temp_password: true }),
    });
    const data = await res.json();
    if (res.ok && data.temp_password) {
      window.alert(`New temporary password for ${u.username}:\n\n${data.temp_password}\n\nThey must change it on next login.`);
      reload();
    } else if (!res.ok) {
      window.showAlert(data.error || 'Failed to issue temporary password.', 'error');
    }
  }

  async function handleDeleteUser(u: SecurityUser) {
    if (!window.confirm(`Delete user "${u.username}" permanently? This cannot be undone.`)) return;
    const res = await apiFetch(`/api/auth/users/${u.id}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      window.showAlert('User deleted.', 'success');
      setEditUser(null);
      reload();
    } else {
      window.showAlert(data.error || 'Failed to delete user.', 'error');
    }
  }

  // --- RECOVERY ACTIONS ---
  async function handleSendResetEmail(req: ResetRequest) {
    setHandlingReqId(req.id);
    try {
      const res = await apiFetch(`/api/auth/reset-requests/${req.id}/send-email`, { method: 'POST' });
      const data = await res.json();
      window.showAlert(data.message || data.error || 'Done', res.ok ? 'success' : 'error');
      reload();
    } finally {
      setHandlingReqId(null);
    }
  }

  async function handleSetRecoveryPassword(req: ResetRequest, isTemp: boolean) {
    const promptMsg = isTemp
      ? `Optional temporary password for ${req.username} (leave blank to auto-generate):`
      : `Enter a new password for ${req.username} (user can sign in directly without forced reset):`;
    const customPw = window.prompt(promptMsg);
    if (customPw === null) return;
    if (!isTemp && !customPw.trim()) {
      window.showAlert('Please enter a password.', 'error');
      return;
    }
    setHandlingReqId(req.id);
    try {
      const res = await apiFetch(`/api/auth/reset-requests/${req.id}/temp-password`, {
        method: 'POST',
        body: JSON.stringify({ temp_password: customPw.trim(), is_temp: isTemp }),
      });
      const data = await res.json();
      if (res.ok) {
        if (isTemp) {
          window.alert(`Temporary password for ${req.username}:\n\n${data.temp_password}\n\nThe user will be asked to change it on first login.`);
        } else {
          window.showAlert(`Password updated and account unlocked for ${req.username}.`, 'success');
        }
        reload();
      } else {
        window.showAlert(data.error || 'Failed', 'error');
      }
    } finally {
      setHandlingReqId(null);
    }
  }

  async function handleHolidayRequestDecision(req: HolidayLoginReq, decision: 'approve' | 'reject') {
    setHandlingHolidayReqId(req.id);
    try {
      const res = await apiFetch(`/api/auth/holiday-login-requests/${req.id}/${decision}`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.showAlert(
          decision === 'approve'
            ? `Approved holiday login for ${req.username} on ${req.holiday_date}.`
            : `Rejected / revoked holiday login for ${req.username} on ${req.holiday_date}.`,
          decision === 'approve' ? 'success' : 'warn'
        );
        reload();
        window.dispatchEvent(new CustomEvent('lab:refresh-hr'));
      } else {
        window.showAlert(data.error || 'Failed to update holiday request.', 'error');
      }
    } finally {
      setHandlingHolidayReqId(null);
    }
  }

  // --- ROLES ACTIONS (Master only) ---
  function openRoleModal(role: RoleItem | null) {
    setModalOptions(getAvailablePermissionOptions());
    setEditingRole(role);
    setRoleName(role?.name || '');
    setRoleColor(role?.color || '#5cbdb9');
    setRoleCanSignIn(role ? role.can_sign_in : true);
    const permsSet = new Set(role?.default_permissions ? role.default_permissions.split(',').filter(Boolean) : []);
    setRolePerms(permsSet);

    const savedCards = Array.isArray(role?.dashboard_cards) ? role!.dashboard_cards! : [...DEFAULT_DASHBOARD_CARDS];
    const fullOrder = [...savedCards, ...DEFAULT_DASHBOARD_CARDS.filter((c) => !savedCards.includes(c))];
    setRoleCardOrder(fullOrder);
    setRoleCardEnabled(new Set(savedCards));

    const defaultSupportsPatients =
      (role?.name || '').toLowerCase() === 'admin' ||
      savedCards.includes('all_patients') ||
      permsSet.has('clients');
    const rf = role?.role_features;
    setRoleCanNewOrder(rf ? Boolean(rf.can_new_order_action) : defaultSupportsPatients);
    setRoleCanEditPatient(rf ? Boolean(rf.can_edit_patient_action) : defaultSupportsPatients);
    setRoleClickableRecords(rf ? Boolean(rf.clickable_patient_records) : defaultSupportsPatients);
    setRoleCardClickable(
      new Set(
        rf && Array.isArray(rf.clickable_dashboard_cards)
          ? rf.clickable_dashboard_cards
          : defaultSupportsPatients
          ? savedCards
          : []
      )
    );
    setRoleFeaturesCustomized(Boolean(role));
    setRoleModalOpen(true);
  }

  function syncRoleFeatureDefaultsIfAuto(nextCards: Set<string>, nextPerms: Set<string>, nextName?: string) {
    if (roleFeaturesCustomized) return;
    const rn = (nextName ?? roleName).trim().toLowerCase();
    const supports = rn === 'admin' || nextCards.has('all_patients') || nextPerms.has('clients');
    setRoleCanNewOrder(supports);
    setRoleCanEditPatient(supports);
    setRoleClickableRecords(supports);
    setRoleCardClickable(supports ? new Set(nextCards) : new Set());
  }

  function moveRoleCard(cardId: string, dir: -1 | 1) {
    setRoleCardOrder((prev) => {
      const idx = prev.indexOf(cardId);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  }

  function handleRoleCardDrop(targetCardId: string) {
    if (!dragCardId || dragCardId === targetCardId) {
      setDragCardId(null);
      return;
    }
    setRoleCardOrder((prev) => {
      const fromIdx = prev.indexOf(dragCardId);
      const toIdx = prev.indexOf(targetCardId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
    setDragCardId(null);
  }

  async function handleSaveRole(e: FormEvent) {
    e.preventDefault();
    if (!roleName.trim()) return;
    setSavingRole(true);
    try {
      const orderedEnabledCards = roleCardOrder.filter((id) => roleCardEnabled.has(id));
      const clickableEnabledCards = orderedEnabledCards.filter((id) => roleCardClickable.has(id));
      const url = editingRole ? `/api/auth/roles/${editingRole.id}` : '/api/auth/roles';
      const method = editingRole ? 'PUT' : 'POST';
      const res = await apiFetch(url, {
        method,
        body: JSON.stringify({
          name: roleName.trim(),
          color: roleColor,
          can_sign_in: roleCanSignIn,
          default_permissions: [...rolePerms].join(','),
          dashboard_cards: orderedEnabledCards,
          role_features: {
            can_new_order_action: roleCanNewOrder,
            can_edit_patient_action: roleCanEditPatient,
            clickable_patient_records: roleClickableRecords,
            clickable_dashboard_cards: clickableEnabledCards,
          },
          reapply_to_users: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        window.showAlert(data.error || 'Failed to save role', 'error');
        return;
      }
      window.showAlert('Role saved and applied to users!', 'success');
      setRoleModalOpen(false);
      reload();
    } finally {
      setSavingRole(false);
    }
  }

  async function handleToggleRoleSignIn(role: RoleItem) {
    const res = await apiFetch(`/api/auth/roles/${role.id}`, {
      method: 'PUT',
      body: JSON.stringify({ can_sign_in: !role.can_sign_in }),
    });
    if (res.ok) {
      window.showAlert(
        `Sign-in ${!role.can_sign_in ? 'enabled' : 'suspended'} for "${role.name}".`,
        !role.can_sign_in ? 'success' : 'warn'
      );
      reload();
    }
  }

  async function handleDeleteRole(role: RoleItem) {
    let reassignTo = '';
    if (role.user_count > 0) {
      const otherRoles = roles.filter((r) => r.id !== role.id);
      const defaultTarget = otherRoles[0]?.name || '';
      const availableList = otherRoles.map((r) => r.name).join(', ');
      const entered = window.prompt(
        `Delete role "${role.name}"? Enter a role name to move its ${role.user_count} user(s) to (available: ${availableList}):`,
        defaultTarget
      );
      if (entered === null) return;
      reassignTo = entered.trim();
    } else {
      if (!window.confirm(`Delete role "${role.name}"? This cannot be undone.`)) return;
    }

    const res = await apiFetch(`/api/auth/roles/${role.id}`, {
      method: 'DELETE',
      body: JSON.stringify(reassignTo ? { reassign_to: reassignTo } : {}),
    });
    const data = await res.json();
    if (!res.ok) {
      window.showAlert(data.error || 'Could not delete role', 'error');
      return;
    }
    window.showAlert('Role deleted.', 'success');
    reload();
  }

  // --- POLICY ACTIONS (Master only) ---
  async function handleSavePolicy(e: FormEvent) {
    e.preventDefault();
    setSavingPolicy(true);
    try {
      const res = await apiFetch('/api/auth/policy', {
        method: 'PUT',
        body: JSON.stringify(policy),
      });
      if (res.ok) {
        window.showAlert('Security policy saved!', 'success');
        reload();
      } else {
        window.showAlert('Failed to save policy.', 'error');
      }
    } finally {
      setSavingPolicy(false);
    }
  }

  if (loadError) {
    return <p style={{ color: 'var(--warn)', padding: 20 }}>Could not connect to database.</p>;
  }

  const filteredUsers = users.filter((u) => {
    const q = searchQuery.toLowerCase();
    const uRoles = Array.isArray(u.roles) && u.roles.length ? u.roles : [u.role];
    const matchSearch =
      !q || u.username.toLowerCase().includes(q) || (u.employee_name || '').toLowerCase().includes(q);
    const matchRole = roleFilter === 'all' || uRoles.includes(roleFilter);
    const matchStatus =
      statusFilter === 'all' ||
      (statusFilter === 'online' && u.is_active && !u.must_change_password && u.is_online) ||
      (statusFilter === 'offline' && u.is_active && !u.must_change_password && !u.is_online && !u.exempt_from_session_policy) ||
      (statusFilter === 'first_login' && u.is_active && u.must_change_password) ||
      (statusFilter === 'deactivated' && !u.is_active) ||
      (statusFilter === 'policy_exempt' && Boolean(u.exempt_from_session_policy));
    return matchSearch && matchRole && matchStatus;
  });

  // Build Admin -> Indented Non-Admin hierarchy
  const isUserAdmin = (u: SecurityUser) => {
    const rl = Array.isArray(u.roles) && u.roles.length ? u.roles : [u.role];
    return rl.some((r) => r.toLowerCase() === 'admin');
  };
  const adminUsersAll = users.filter(isUserAdmin);
  const filteredAdmins = filteredUsers.filter(isUserAdmin);
  const filteredNonAdmins = filteredUsers.filter((u) => !isUserAdmin(u));

  const hierarchicalRows: Array<{ user: SecurityUser; indented: boolean; parentAdminName?: string }> = [];
  const placedNonAdminIds = new Set<number>();

  for (const adm of filteredAdmins) {
    hierarchicalRows.push({ user: adm, indented: false });
    for (const staff of filteredNonAdmins) {
      if (staff.assigned_admin_id === adm.id) {
        hierarchicalRows.push({ user: staff, indented: true, parentAdminName: adm.username });
        placedNonAdminIds.add(staff.id);
      }
    }
  }
  // Any non-admin users whose assigned_admin_id is unset or filtered out still appear cleanly indented
  for (const staff of filteredNonAdmins) {
    if (!placedNonAdminIds.has(staff.id)) {
      const parentAdm = adminUsersAll.find((a) => a.id === staff.assigned_admin_id);
      hierarchicalRows.push({ user: staff, indented: true, parentAdminName: parentAdm?.username });
    }
  }

  const onlineCount = users.filter((u) => u.is_online).length;
  const firstLoginCount = users.filter((u) => u.must_change_password).length;
  const deactivatedCount = users.filter((u) => !u.is_active).length;

  // Master lands on Organisations screen first (until clicking an org card or switching to Roles/Policy)
  const showingOrganizationsLanding = isMaster && activeSubTab === 'users' && selectedOrgId === null;

  const selectedTierForOrgModal = tiers.find((ti) => String(ti.id) === orgTierId) || null;

  return (
    <>
      {/* ==================== HEADER ==================== */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {isMaster && activeSubTab === 'users' && selectedOrgId !== null && (
              <button
                type="button"
                className="btn ghost"
                style={{ padding: '6px 12px', fontSize: 12.5 }}
                onClick={() => setSelectedOrgId(null)}
              >
                ← Organisations
              </button>
            )}
            <h1 style={{ margin: 0 }}>
              {showingOrganizationsLanding
                ? '🏢 Organisations'
                : activeOrg
                ? `Security & Users — ${activeOrg.name}`
                : t('security.title_users', 'Security & Users')}
            </h1>
            {activeOrg && !showingOrganizationsLanding && (
              <span className="pill info" style={{ fontWeight: 700 }}>
                💎 {activeOrg.tier_name} ({activeOrg.user_count} / {activeOrg.max_total_users})
              </span>
            )}
          </div>
          <p style={{ color: 'var(--muted)', marginTop: 4 }}>
            {showingOrganizationsLanding
              ? 'Select an organisation to manage its admins and staff users, or create a new organisation under a Tier.'
              : 'Manage authorised admins, assigned staff users, roles, and access permissions.'}
          </p>
        </div>

        {/* Sub-tabs: Roles & Policy ONLY shown to Master (remove worthless "Organisations" button on top right) */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {showingOrganizationsLanding && organizations.length > 0 && (
            <button
              type="button"
              className="btn"
              style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
              onClick={openCreateOrgModal}
            >
              + Add New Organisation
            </button>
          )}
          {isMaster && (
            <>
              {activeSubTab !== 'users' && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    setActiveSubTab('users');
                    window.setSubTabUrl?.('security', 'users');
                  }}
                >
                  ← {selectedOrgId === null ? 'Organisations' : 'Security & Users'}
                </button>
              )}
              {(['roles', 'policy'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={activeSubTab === tab ? 'btn' : 'btn ghost'}
                  style={activeSubTab === tab ? { background: 'var(--teal)', color: '#04121d' } : undefined}
                  onClick={() => {
                    setActiveSubTab(tab);
                    window.setSubTabUrl?.('security', tab);
                  }}
                >
                  {tab === 'roles' ? 'Roles' : 'Policy'}
                </button>
              ))}
            </>
          )}
        </div>
      </div>

      {/* ==================== MASTER LANDING: ORGANISATIONS ==================== */}
      {showingOrganizationsLanding && (
        <div>
          {organizations.length === 0 ? (
            <div
              onClick={openCreateOrgModal}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openCreateOrgModal(); }}
              style={{
                border: '2px dashed var(--teal)',
                borderRadius: 16,
                minHeight: 260,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                cursor: 'pointer',
                background: 'rgba(92, 189, 185, 0.05)',
                padding: 32,
              }}
            >
              <div style={{ fontSize: 38, lineHeight: 1 }}>🏢</div>
              <button
                type="button"
                className="btn"
                style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700, padding: '11px 22px', fontSize: 14 }}
              >
                + Add New Organisation
              </button>
              <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                Create an organisation and assign a Tier to govern its authorised admins &amp; users.
              </span>
              <button
                type="button"
                className="btn ghost"
                style={{ fontSize: 12, marginTop: 6 }}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedOrgId('all');
                }}
              >
                Or view all existing users directly →
              </button>
            </div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 16 }}>
                {organizations.map((org) => (
                  <div
                    key={org.id}
                    className="glass-panel clickable-card"
                    style={{
                      padding: 20,
                      borderRadius: 14,
                      border: '1px solid var(--border-strong)',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 14,
                    }}
                    onClick={(e) => {
                      if (isInteractiveTarget(e)) return;
                      setSelectedOrgId(org.id);
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div>
                        <h3 style={{ margin: 0, fontSize: 18, color: 'var(--text)' }}>🏢 {org.name}</h3>
                        <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <span className="pill info" style={{ fontWeight: 700 }}>💎 {org.tier_name}</span>
                          <span className={`pill ${org.allow_admin_manage_users ? 'ok' : 'ghost'}`} style={{ fontSize: 11 }}>
                            {org.allow_admin_manage_users ? 'Admins Manage: ON' : 'Admins Manage: OFF'}
                          </span>
                        </div>
                      </div>
                      <span style={{ fontSize: 18, color: 'var(--teal)' }}>→</span>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr 1fr',
                        gap: 8,
                        background: 'rgba(0,0,0,0.22)',
                        padding: 12,
                        borderRadius: 10,
                        textAlign: 'center',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>Total Users</div>
                        <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--teal)' }}>
                          {org.user_count} / {org.max_total_users}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>Admins</div>
                        <div style={{ fontSize: 17, fontWeight: 800, color: '#e8c07a' }}>
                          {org.admin_count} / {org.max_admins}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>Staff</div>
                        <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--text)' }}>
                          {org.regular_user_count} / {org.max_users}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto' }}>
                      <span style={{ fontSize: 12, color: 'var(--teal)', fontWeight: 600 }}>Open Security &amp; Users →</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ padding: '5px 10px', fontSize: 12 }}
                          onClick={(e) => { e.stopPropagation(); openEditOrgModal(org); }}
                        >
                          ✏️ Edit
                        </button>
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ padding: '5px 10px', fontSize: 12, color: 'var(--danger)' }}
                          onClick={(e) => { e.stopPropagation(); handleDeleteOrg(org); }}
                        >
                          🗑️
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="btn ghost" style={{ fontSize: 12.5 }} onClick={() => setSelectedOrgId('all')}>
                  View All Users Across System →
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ==================== TAB 1: SECURITY & USERS ==================== */}
      {activeSubTab === 'users' && !showingOrganizationsLanding && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 20 }}>
            <div
              className="card clickable-card"
              style={{ padding: 14 }}
              title="Click to show all users and view tier seat summary"
              onClick={() => {
                setStatusFilter('all');
                setDetail({
                  title: activeOrg ? `Total Users — ${activeOrg.name}` : 'Total System Users',
                  badge: {
                    label: activeOrg ? `${users.length} / ${activeOrg.max_total_users} Authorised` : `${users.length} Account(s)`,
                    tone: 'info',
                  },
                  description: activeOrg
                    ? `Seat quota governed by Tier "${activeOrg.tier_name}" (Admins: ${activeOrg.admin_count}/${activeOrg.max_admins}, Staff: ${activeOrg.regular_user_count}/${activeOrg.max_users}).`
                    : isMaster
                      ? 'All staff accounts configured in the lab system (excluding hidden master accounts).'
                      : 'All staff accounts configured in the lab system.',
                  fields: [
                    { label: 'Created Users', value: String(users.length) },
                    ...(activeOrg
                      ? [
                          { label: 'Authorised Limit (Tier)', value: `${activeOrg.max_total_users} (${activeOrg.tier_name})` },
                          { label: 'Admins', value: `${activeOrg.admin_count} / ${activeOrg.max_admins}` },
                          { label: 'Non-Admin Users', value: `${activeOrg.regular_user_count} / ${activeOrg.max_users}` },
                        ]
                      : []),
                    { label: 'Active Right Now', value: String(onlineCount) },
                    { label: 'Awaiting First Login', value: String(firstLoginCount) },
                    { label: 'Deactivated', value: String(deactivatedCount) },
                  ],
                });
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>TOTAL USERS</div>
              <div style={{ fontSize: 24, fontWeight: 700 }}>
                {activeOrg ? (
                  <>
                    <span>{users.length}</span>
                    <span style={{ color: 'var(--muted)', fontSize: 17, fontWeight: 600 }}> / {activeOrg.max_total_users}</span>
                  </>
                ) : (
                  users.length
                )}
              </div>
              {activeOrg && (
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                  Admins {activeOrg.admin_count}/{activeOrg.max_admins} · Staff {activeOrg.regular_user_count}/{activeOrg.max_users}
                </div>
              )}
            </div>

            <div
              className="card clickable-card"
              style={{ padding: 14 }}
              title="Click to inspect active users & filter table"
              onClick={() => {
                setStatusFilter('online');
                const onlineUsers = users.filter((u) => u.is_online);
                setDetail({
                  title: 'Active Users Right Now',
                  badge: { label: `${onlineCount} Active`, tone: 'ok' },
                  description: 'Staff accounts with an active session heartbeat within the last 16 minutes.',
                  fields: [{ label: 'Currently Active', value: String(onlineCount) }],
                  table: {
                    heading: 'Active Sessions',
                    columns: [
                      { key: 'username', label: 'Username' },
                      { key: 'role', label: 'Role' },
                      { key: 'employee', label: 'Linked Employee' },
                    ],
                    rows: onlineUsers.map((u) => ({ username: u.username, role: (u.roles || [u.role]).join(', '), employee: u.employee_name || '—' })),
                    emptyText: 'No staff users are currently active.',
                  },
                });
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>ACTIVE NOW</div>
              <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--ok)' }}>{onlineCount}</div>
            </div>

            <div
              className="card clickable-card"
              style={{ padding: 14 }}
              title="Click to inspect accounts awaiting first login"
              onClick={() => {
                setStatusFilter('first_login');
                const pending = users.filter((u) => u.must_change_password);
                setDetail({
                  title: 'Awaiting First Login / Password Change',
                  badge: { label: `${firstLoginCount} Pending`, tone: 'warn' },
                  description: 'Accounts with a temporary password that must choose a personal password on their next sign-in.',
                  fields: [{ label: 'Pending First Login', value: String(firstLoginCount) }],
                  table: {
                    heading: 'Accounts Requiring Password Change',
                    columns: [
                      { key: 'username', label: 'Username' },
                      { key: 'role', label: 'Role' },
                      { key: 'email', label: 'Email' },
                    ],
                    rows: pending.map((u) => ({ username: u.username, role: (u.roles || [u.role]).join(', '), email: u.email || '—' })),
                    emptyText: 'All users have completed first login.',
                  },
                });
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>AWAITING FIRST LOGIN</div>
              <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--warn)' }}>{firstLoginCount}</div>
            </div>

            <div
              className="card clickable-card"
              style={{ padding: 14 }}
              title="Click to inspect deactivated accounts"
              onClick={() => {
                setStatusFilter('deactivated');
                const off = users.filter((u) => !u.is_active);
                setDetail({
                  title: 'Deactivated Accounts',
                  badge: { label: `${deactivatedCount} Disabled`, tone: 'danger' },
                  description: 'Disabled accounts cannot sign in, while preserving their historical audit logs and records.',
                  fields: [{ label: 'Deactivated Accounts', value: String(deactivatedCount) }],
                  table: {
                    heading: 'Deactivated Users',
                    columns: [
                      { key: 'username', label: 'Username' },
                      { key: 'role', label: 'Role' },
                      { key: 'employee', label: 'Linked Employee' },
                    ],
                    rows: off.map((u) => ({ username: u.username, role: (u.roles || [u.role]).join(', '), employee: u.employee_name || '—' })),
                    emptyText: 'No accounts are currently deactivated.',
                  },
                });
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>DEACTIVATED</div>
              <div style={{ fontSize: 24, fontWeight: 700, color: '#ef4444' }}>{deactivatedCount}</div>
            </div>
          </div>

          <div className="card" style={{ padding: 20 }}>
            <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="text"
                placeholder="Search username or employee..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ flex: 1, minWidth: 180 }}
              />
              <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
                <option value="all">All Roles</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.name}>{r.name}</option>
                ))}
              </select>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">All Statuses</option>
                <option value="online">Active</option>
                <option value="offline">Under Log In/Out Policy</option>
                <option value="first_login">First Login Pending</option>
                <option value="deactivated">Deactivated</option>
                <option value="policy_exempt">Policy Exempt</option>
              </select>
              {isMaster && activeOrg && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    color: 'var(--muted)',
                    background: 'rgba(255,255,255,0.04)',
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    cursor: 'pointer',
                  }}
                  title="Toggle whether Organisation Admins can see and use the Manage button"
                >
                  <input
                    type="checkbox"
                    style={{ width: 15, height: 15, margin: 0, accentColor: 'var(--teal)' }}
                    checked={activeOrg.allow_admin_manage_users}
                    onChange={() => handleToggleOrgAdminManage(activeOrg)}
                  />
                  <span>Show Manage to Admins</span>
                </label>
              )}
              {isAdmin && (
                <button
                  type="button"
                  className="btn"
                  style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
                  disabled={Boolean(activeOrg && activeOrg.max_total_users > 0 && activeOrg.user_count >= activeOrg.max_total_users)}
                  title={
                    activeOrg && activeOrg.max_total_users > 0 && activeOrg.user_count >= activeOrg.max_total_users
                      ? `Tier limit reached (${activeOrg.user_count}/${activeOrg.max_total_users} authorised users)`
                      : 'Add a new user and assign permissions by choosing their role(s)'
                  }
                  onClick={() => {
                    const defaultNonAdmin = roles.find((r) => r.name.toLowerCase() !== 'admin')?.name || roles[0]?.name || 'user';
                    setNewEmpId('');
                    setNewUsername('');
                    setNewEmail('');
                    setNewRoles(new Set([defaultNonAdmin]));
                    setNewAssignedAdminId(adminUsersAll[0] ? String(adminUsersAll[0].id) : '');
                    setNewUseTempPassword(false);
                    setNewPassword('');
                    setNewConfirmPassword('');
                    setNewExemptPolicy(false);
                    setShowCreateModal(true);
                  }}
                >
                  + New User
                </button>
              )}
            </div>

            <div className="table-container glass-panel">
              <table style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>User (Admins &amp; Indented Staff)</th>
                    <th>Roles</th>
                    <th>Status</th>
                    <th>Recovery Email</th>
                    {isAdmin && <th style={{ textAlign: 'right' }}>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {hierarchicalRows.length === 0 ? (
                    <tr>
                      <td colSpan={isAdmin ? 5 : 4} style={{ textAlign: 'center', padding: 24, color: 'var(--muted)' }}>
                        No users found in this organisation yet.
                      </td>
                    </tr>
                  ) : (
                    hierarchicalRows.map(({ user: u, indented, parentAdminName }) => {
                      const uRoles = Array.isArray(u.roles) && u.roles.length ? u.roles : [u.role];
                      const adm = !indented;
                      const isSelf = Boolean(currentUser && String(currentUser.id) === String(u.id));
                      const canEditThisUser = isMaster || (!adm && isAdmin) || (canShowManageBtn && isAdmin);
                      const canDeleteThisUser = !isSelf && (isMaster || (!adm && isAdmin));
                      const canToggleActive = !isSelf && canEditThisUser;
                      return (
                        <tr
                          key={u.id}
                          className="clickable-row"
                          style={
                            adm
                              ? { background: 'rgba(232, 192, 122, 0.06)' }
                              : undefined
                          }
                          title="Click to inspect user account & permissions"
                          onClick={(e) => {
                            if (isInteractiveTarget(e)) return;
                            const permList = (u.permissions || '').split(',').map((p) => p.trim()).filter(Boolean);
                            setDetail({
                              title: u.username,
                              subtitle: u.employee_name ? `Linked Employee: ${u.employee_name}` : 'System User Account',
                              badge: !u.is_active
                                ? { label: 'Deactivated', tone: 'danger' }
                                : u.must_change_password
                                ? { label: 'First Login Pending', tone: 'warn' }
                                : u.is_online
                                ? { label: 'Active', tone: 'ok' }
                                : u.exempt_from_session_policy
                                ? { label: 'Policy Exempt', tone: 'info' }
                                : { label: 'Under Log In/Out Policy', tone: 'info' },
                              description: 'System access account. Permissions control both which sidebar tabs this user sees and which notifications they receive.',
                              fields: [
                                { label: 'Username', value: u.username },
                                { label: 'Roles', value: uRoles.join(', ') },
                                ...(parentAdminName ? [{ label: 'Assigned Admin', value: parentAdminName }] : []),
                                { label: 'Recovery Email', value: u.email || 'Not set' },
                                { label: 'Linked Employee', value: u.employee_name || 'None' },
                                { label: 'Must Change Password', value: u.must_change_password ? 'Yes (next login)' : 'No' },
                                {
                                  label: 'Status',
                                  value: !u.is_active
                                    ? 'Deactivated'
                                    : u.must_change_password
                                    ? 'First Login Pending'
                                    : u.is_online
                                    ? 'Active'
                                    : u.exempt_from_session_policy
                                    ? 'Policy Exempt'
                                    : 'Under Log In/Out Policy',
                                },
                                {
                                  label: 'Login / Logout Hours Policy',
                                  value: u.exempt_from_session_policy ? 'Exempt (always allowed)' : 'Enforced (subject to HR schedule)',
                                },
                                { label: `Authorized Screens (${permList.length})`, value: permList.join(', ') || 'None assigned', fullWidth: true },
                              ],
                                actions: canEditThisUser
                                ? [{ label: canShowManageBtn ? '⚙️ Manage User & Permissions' : '✏️ Edit User', primary: true, onClick: () => openUserDrawer(u) }]
                                : undefined,
                            });
                          }}
                        >
                          <td style={indented ? { paddingLeft: 36 } : undefined}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              {indented ? (
                                <span style={{ color: 'var(--teal)', fontWeight: 700, fontSize: 14 }}>↳</span>
                              ) : (
                                <span title="Organisation Admin" style={{ fontSize: 14 }}>👑</span>
                              )}
                              <div>
                                <strong>{u.username}</strong>
                                {u.employee_name && <div style={{ fontSize: 11, color: 'var(--muted)' }}>{u.employee_name}</div>}
                                {indented && parentAdminName && (
                                  <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>under {parentAdminName}</div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                              {uRoles.map((rname) => (
                                <span
                                  key={rname}
                                  className="pill"
                                  style={{
                                    background: `${getRoleColor(rname)}22`,
                                    color: getRoleColor(rname),
                                    border: `1px solid ${getRoleColor(rname)}66`,
                                  }}
                                >
                                  {rname}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                              {!u.is_active ? (
                                <span className="pill danger">Deactivated</span>
                              ) : u.must_change_password ? (
                                <span className="pill warn">First Login Pending</span>
                              ) : u.is_online ? (
                                <span className="pill ok">Active</span>
                              ) : !u.exempt_from_session_policy ? (
                                <span className="pill ghost">Under Log In/Out Policy</span>
                              ) : null}
                              {u.exempt_from_session_policy && (
                                <span
                                  className="pill"
                                  title="Exempt from HR Daily Logout & Login Hours Policy"
                                  style={{
                                    background: 'rgba(92,189,185,0.16)',
                                    color: 'var(--teal)',
                                    border: '1px solid rgba(92,189,185,0.45)',
                                    fontSize: 10,
                                  }}
                                >
                                  🔓 Policy Exempt
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ color: 'var(--muted)', fontSize: 12 }}>{u.email || '—'}</td>
                          {isAdmin && (
                            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end' }}>
                                {canEditThisUser && (
                                  <button
                                    type="button"
                                    className="btn ghost"
                                    style={{ padding: '5px 10px', fontSize: 12 }}
                                    onClick={() => openUserDrawer(u)}
                                  >
                                    {canShowManageBtn ? 'Edit / Manage' : 'Edit'}
                                  </button>
                                )}
                                {canToggleActive && (
                                  <button
                                    type="button"
                                    className="btn ghost"
                                    style={{
                                      padding: '5px 10px',
                                      fontSize: 12,
                                      color: u.is_active ? 'var(--warn)' : 'var(--ok)',
                                    }}
                                    onClick={() => handleToggleUserActive(u)}
                                  >
                                    {u.is_active ? 'Deactivate' : 'Activate'}
                                  </button>
                                )}
                                {canDeleteThisUser && (
                                  <button
                                    type="button"
                                    className="btn ghost"
                                    style={{ padding: '5px 10px', fontSize: 12, color: '#ef4444' }}
                                    onClick={() => handleDeleteUser(u)}
                                  >
                                    Delete
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {isAdmin && (
            <div className="card" style={{ padding: 20, marginTop: 20 }}>
              <h3 style={{ marginBottom: 4 }}>🏖️ Holiday Login Access Requests</h3>
              <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 12 }}>
                Users who are not exempt from login/logout days cannot sign in on assigned HR holidays unless you approve their request here.
              </p>
              <div className="table-container glass-panel">
                <table style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Username</th>
                      <th>Holiday</th>
                      <th>Reason</th>
                      <th>Status</th>
                      <th>Requested At</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {holidayRequests.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ textAlign: 'center', padding: 16, color: 'var(--muted)' }}>
                          No holiday login requests.
                        </td>
                      </tr>
                    ) : (
                      holidayRequests.map((req) => (
                        <tr key={req.id}>
                          <td><strong>{req.username}</strong></td>
                          <td style={{ fontSize: 12 }}>
                            <strong>{req.holiday_date}</strong>
                            {req.holiday_name ? <span style={{ color: 'var(--muted)' }}> — {req.holiday_name}</span> : null}
                          </td>
                          <td style={{ color: 'var(--muted)', fontSize: 12 }}>{req.reason || '—'}</td>
                          <td>
                            <span className={`pill ${req.status === 'approved' ? 'ok' : req.status === 'rejected' ? 'danger' : 'warn'}`}>
                              {req.status}
                            </span>
                          </td>
                          <td style={{ color: 'var(--muted)', fontSize: 12 }}>{req.created_at || '—'}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {req.status !== 'approved' && (
                              <button
                                type="button"
                                className="btn"
                                style={{ padding: '5px 11px', fontSize: 12, background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
                                onClick={() => handleHolidayRequestDecision(req, 'approve')}
                                disabled={handlingHolidayReqId === req.id}
                              >
                                ✓ Approve
                              </button>
                            )}
                            {req.status !== 'rejected' && (
                              <button
                                type="button"
                                className="btn ghost"
                                style={{ marginLeft: 6, padding: '5px 11px', fontSize: 12, color: 'var(--danger)' }}
                                onClick={() => handleHolidayRequestDecision(req, 'reject')}
                                disabled={handlingHolidayReqId === req.id}
                              >
                                {req.status === 'approved' ? 'Revoke' : '✕ Reject'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {isAdmin && (
            <div className="card" style={{ padding: 20, marginTop: 20 }}>
              <h3 style={{ marginBottom: 4 }}>Account Recovery Requests</h3>
              <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 12 }}>
                When a user cannot sign in, they can ask you for recovery or use their assigned recovery email.
              </p>
              <div className="table-container glass-panel">
                <table style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Username</th>
                      <th>Recovery Email</th>
                      <th>Status</th>
                      <th>Requested At</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resetRequests.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 16, color: 'var(--muted)' }}>
                          No account recovery requests.
                        </td>
                      </tr>
                    ) : (
                      resetRequests.map((req) => (
                        <tr key={req.id}>
                          <td>
                            <strong>{req.username}</strong>
                            {req.is_locked && <span className="pill danger" style={{ marginLeft: 6, fontSize: 10 }}>Locked</span>}
                            {req.is_active === false && <span className="pill danger" style={{ marginLeft: 6, fontSize: 10 }}>Deactivated</span>}
                          </td>
                          <td style={{ color: 'var(--muted)', fontSize: 12 }}>
                            {req.recovery_email || <span style={{ opacity: 0.7 }}>Not assigned</span>}
                          </td>
                          <td><span className={`pill ${req.status === 'pending' ? 'warn' : 'ok'}`}>{req.status}</span></td>
                          <td style={{ color: 'var(--muted)', fontSize: 12 }}>{req.created_at}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              className="btn ghost"
                              style={{ padding: '5px 10px', fontSize: 12 }}
                              onClick={() => handleSendResetEmail(req)}
                              disabled={handlingReqId === req.id || !req.has_recovery_email}
                              title={req.has_recovery_email ? `Send reset link to ${req.recovery_email}` : 'No recovery email assigned to this user'}
                            >
                              Send Reset Email
                            </button>
                            <button
                              type="button"
                              className="btn ghost"
                              style={{ marginLeft: 6, padding: '5px 10px', fontSize: 12 }}
                              onClick={() => handleSetRecoveryPassword(req, false)}
                              disabled={handlingReqId === req.id}
                              title="Set a direct password and unlock account"
                            >
                              Set Password
                            </button>
                            <button
                              type="button"
                              className="btn ghost"
                              style={{ marginLeft: 6, padding: '5px 10px', fontSize: 12 }}
                              onClick={() => handleSetRecoveryPassword(req, true)}
                              disabled={handlingReqId === req.id}
                              title="Issue an optional temporary password (user must change on next login)"
                            >
                              Temp Password
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* ==================== TAB 2: ROLES (Master Only) ==================== */}
      {activeSubTab === 'roles' && isMaster && (
        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>System Roles (Master Only)</h3>
              <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 12.5 }}>
                Configure permissions, visible Dashboard cards, and drag-and-drop card flow order per role.
              </p>
            </div>
            <button type="button" className="btn" style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }} onClick={() => openRoleModal(null)}>
              + New Role
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 16 }}>
            {roles.map((r) => {
              const rCards = Array.isArray(r.dashboard_cards) ? r.dashboard_cards : DEFAULT_DASHBOARD_CARDS;
              return (
                <div key={r.id} className="card" style={{ padding: 16, borderTop: `3px solid ${r.color}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong>{r.name}</strong>
                    <span className={`pill ${r.can_sign_in ? 'ok' : 'danger'}`}>
                      {r.can_sign_in ? 'Sign-in On' : 'Suspended'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
                    {r.user_count} user(s) · {r.default_permissions ? r.default_permissions.split(',').filter(Boolean).length : 0} tab(s) · {rCards.length} dashboard card(s)
                  </div>
                  {r.role_features && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 10 }}>
                      <span className={`pill ${r.role_features.can_new_order_action ? 'info' : 'ghost'}`} style={{ fontSize: 10 }}>
                        New Order: {r.role_features.can_new_order_action ? 'On' : 'Off'}
                      </span>
                      <span className={`pill ${r.role_features.can_edit_patient_action ? 'info' : 'ghost'}`} style={{ fontSize: 10 }}>
                        Edit Patient: {r.role_features.can_edit_patient_action ? 'On' : 'Off'}
                      </span>
                      <span className={`pill ${r.role_features.clickable_patient_records ? 'info' : 'ghost'}`} style={{ fontSize: 10 }}>
                        Clickable Rows: {r.role_features.clickable_patient_records ? 'On' : 'Off'}
                      </span>
                      <span className="pill ghost" style={{ fontSize: 10 }}>
                        Clickable Cards: {(r.role_features.clickable_dashboard_cards || []).length}/{rCards.length}
                      </span>
                    </div>
                  )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 12 }}>
                    {rCards.map((cid, idx) => (
                      <span key={cid} className="pill ghost" style={{ fontSize: 10.5 }}>
                        {idx + 1}. {DASHBOARD_CARD_META[cid]?.icon} {DASHBOARD_CARD_META[cid]?.label || cid}
                      </span>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="btn ghost" onClick={() => openRoleModal(r)}>Edit</button>
                    <button type="button" className="btn ghost" onClick={() => handleToggleRoleSignIn(r)}>
                      {r.can_sign_in ? 'Suspend Sign-in' : 'Enable Sign-in'}
                    </button>
                    <button type="button" className="btn ghost" style={{ color: '#ef4444' }} onClick={() => handleDeleteRole(r)}>
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ==================== TAB 3: POLICY (Master Only) ==================== */}
      {activeSubTab === 'policy' && isMaster && (
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 20, alignItems: 'start' }}>
          <form className="card" style={{ padding: 20 }} onSubmit={handleSavePolicy}>
            <h3 style={{ marginBottom: 16 }}>Password &amp; Sign-in Policy</h3>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 16 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Min Password Length</label>
                <input type="number" min={4} max={64} value={policy.pw_min_length} onChange={(e) => setPolicy({ ...policy, pw_min_length: Number(e.target.value) })} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Password Expiry (days, 0 = never)</label>
                <input type="number" min={0} value={policy.pw_expiry_days} onChange={(e) => setPolicy({ ...policy, pw_expiry_days: Number(e.target.value) })} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Max Failed Attempts Before Lockout</label>
                <input type="number" min={1} value={policy.lockout_max_attempts} onChange={(e) => setPolicy({ ...policy, lockout_max_attempts: Number(e.target.value) })} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Lockout Duration (minutes)</label>
                <input type="number" min={1} value={policy.lockout_duration_minutes} onChange={(e) => setPolicy({ ...policy, lockout_duration_minutes: Number(e.target.value) })} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Idle Sign-out (minutes, 0 = off)</label>
                <input type="number" min={0} value={policy.idle_logout_timeout} onChange={(e) => setPolicy({ ...policy, idle_logout_timeout: Number(e.target.value) })} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Attendance Work Hours / Day</label>
                <input type="number" step="0.5" min={1} max={24} value={policy.standard_work_hours_per_day} onChange={(e) => setPolicy({ ...policy, standard_work_hours_per_day: Number(e.target.value) })} />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.pw_require_letter_number} onChange={(e) => setPolicy({ ...policy, pw_require_letter_number: e.target.checked })} />
                <span>Require letters and numbers</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.pw_require_mixed_case} onChange={(e) => setPolicy({ ...policy, pw_require_mixed_case: e.target.checked })} />
                <span>Require uppercase and lowercase letters</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.pw_require_symbol} onChange={(e) => setPolicy({ ...policy, pw_require_symbol: e.target.checked })} />
                <span>Require at least one symbol</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.show_demo_accounts} onChange={(e) => setPolicy({ ...policy, show_demo_accounts: e.target.checked })} />
                <span>Show demo accounts on sign-in page</span>
              </label>
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 12, color: 'var(--muted)' }}>Sign-in Page Notice</label>
              <textarea rows={2} style={{ width: '100%' }} value={policy.login_notice} onChange={(e) => setPolicy({ ...policy, login_notice: e.target.value })} placeholder="e.g. Authorized lab personnel only." />
            </div>

            <button type="submit" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} disabled={savingPolicy}>
              {savingPolicy ? 'Saving...' : 'Save Policy'}
            </button>
          </form>

          <div className="card" style={{ padding: 20 }}>
            <h4 style={{ marginBottom: 10 }}>Sign-in Page Live Preview</h4>
            {policy.login_notice && (
              <div style={{ padding: 10, borderRadius: 6, background: 'rgba(232,192,122,0.12)', border: '1px solid rgba(232,192,122,0.4)', fontSize: 12, marginBottom: 12 }}>
                {policy.login_notice}
              </div>
            )}
            <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.7 }}>
              <div>• Min length: <strong>{policy.pw_min_length} chars</strong></div>
              {policy.pw_require_letter_number && <div>• Must include letters &amp; numbers</div>}
              {policy.pw_require_mixed_case && <div>• Must include upper &amp; lower case</div>}
              {policy.pw_require_symbol && <div>• Must include a symbol</div>}
              <div>• Lockout: <strong>{policy.lockout_max_attempts}</strong> fails → <strong>{policy.lockout_duration_minutes}m</strong> lock</div>
              {policy.pw_expiry_days > 0 && <div>• Passwords expire every <strong>{policy.pw_expiry_days}</strong> days</div>}
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: ADD / EDIT ORGANISATION (Master) ==================== */}
      {orgModalOpen && createPortal(
        <div
          className="modal"
          style={{ display: 'flex', position: 'fixed', inset: 0, zIndex: 9999, alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.65)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setOrgModalOpen(false); }}
        >
          <div className="modal-content glass-panel" style={{ maxWidth: 500, width: '92%', padding: 24, borderRadius: 16, position: 'relative' }}>
            <span className="close" onClick={() => setOrgModalOpen(false)}>&times;</span>
            <h2 style={{ margin: '0 0 6px' }}>{editingOrg ? `Edit Organisation — ${editingOrg.name}` : '+ Add New Organisation'}</h2>
            <p style={{ margin: '0 0 16px', fontSize: 12.5, color: 'var(--muted)' }}>
              Assign a Tier from the Tiers tab to set how many Admins and Users can be created for this organisation.
            </p>
            <form onSubmit={handleSaveOrg} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)', display: 'block', marginBottom: 4 }}>Name of Organisation</label>
                <input type="text" required style={{ width: '100%' }} value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="e.g. Helix Cairo Central Branch" />
              </div>

              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)', display: 'block', marginBottom: 4 }}>Tier (synced with Tiers tab)</label>
                {tiers.length === 0 ? (
                  <div style={{ padding: 12, borderRadius: 8, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.4)', fontSize: 12.5, color: '#fde68a' }}>
                    No tiers exist yet. Please open the <strong>Tiers</strong> tab in the left panel and create a tier first.
                  </div>
                ) : (
                  <select required style={{ width: '100%' }} value={orgTierId} onChange={(e) => setOrgTierId(e.target.value)}>
                    <option value="">— Select Tier —</option>
                    {tiers.map((ti) => (
                      <option key={ti.id} value={ti.id}>
                        {ti.name} — {ti.max_total_users} total ({ti.max_admins} admins / {ti.max_users} users)
                      </option>
                    ))}
                  </select>
                )}
                {selectedTierForOrgModal && (
                  <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: 'rgba(92,189,185,0.09)', fontSize: 12, color: 'var(--teal)' }}>
                    Authorised capacity: <strong>{selectedTierForOrgModal.max_total_users}</strong> total ·{' '}
                    <strong>{selectedTierForOrgModal.max_admins}</strong> Admin(s) ·{' '}
                    <strong>{selectedTierForOrgModal.max_users}</strong> Non-Admin User(s)
                  </div>
                )}
              </div>

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  style={{ width: 16, height: 16, margin: '2px 0 0 0', accentColor: 'var(--teal)' }}
                  checked={orgAllowAdminManage}
                  onChange={(e) => setOrgAllowAdminManage(e.target.checked)}
                />
                <span style={{ fontSize: 13 }}>
                  Show &ldquo;Manage&rdquo; button to Organisation Admins
                  <span style={{ display: 'block', fontSize: 11, color: 'var(--muted)' }}>
                    Master controls whether this organisation&apos;s admins can create/manage staff users.
                  </span>
                </span>
              </label>

              {!editingOrg && (
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>
                    Initial Organisation Admin (Optional)
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label style={{ fontSize: 11.5, color: 'var(--muted)' }}>Admin Username</label>
                      <input type="text" style={{ width: '100%' }} value={orgInitAdminUsername} onChange={(e) => setOrgInitAdminUsername(e.target.value)} placeholder="e.g. cairo_admin" />
                    </div>
                    <div>
                      <label style={{ fontSize: 11.5, color: 'var(--muted)' }}>Admin Email</label>
                      <input type="email" style={{ width: '100%' }} value={orgInitAdminEmail} onChange={(e) => setOrgInitAdminEmail(e.target.value)} placeholder="admin@lab.com" />
                    </div>
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
                <button type="button" className="btn ghost" onClick={() => setOrgModalOpen(false)}>Cancel</button>
                <button
                  type="submit"
                  className="btn"
                  disabled={savingOrg || tiers.length === 0}
                  style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
                >
                  {savingOrg ? 'Saving...' : editingOrg ? 'Save Organisation' : 'Save Organisation'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ==================== MODAL: CREATE USER ==================== */}
      {showCreateModal && createPortal(
        <div
          className="modal"
          style={{ display: 'flex', position: 'fixed', inset: 0, zIndex: 9999, alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.65)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowCreateModal(false); }}
        >
          <div className="modal-content glass-panel" style={{ maxWidth: 460, width: '92%', maxHeight: '88vh', overflowY: 'auto', position: 'relative' }}>
            <span className="close" onClick={() => setShowCreateModal(false)}>&times;</span>
            <h2 style={{ marginBottom: 14 }}>New User Account</h2>
            {activeOrg && (
              <div style={{ fontSize: 12, color: 'var(--teal)', marginBottom: 12, padding: '8px 10px', borderRadius: 8, background: 'rgba(92,189,185,0.09)' }}>
                Organisation: <strong>{activeOrg.name}</strong> · Seats: <strong>{activeOrg.user_count}/{activeOrg.max_total_users}</strong> (Admins {activeOrg.admin_count}/{activeOrg.max_admins}, Staff {activeOrg.regular_user_count}/{activeOrg.max_users})
              </div>
            )}
            <form onSubmit={handleCreateUser} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Link HR Employee (optional)</label>
                <select style={{ width: '100%' }} value={newEmpId} onChange={(e) => handleEmployeeSelect(e.target.value)}>
                  <option value="">— None —</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>{emp.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Username (lab_ prefix auto-added)</label>
                <input type="text" required style={{ width: '100%' }} value={newUsername} onChange={(e) => setNewUsername(e.target.value)} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Recovery Email (optional — enables email recovery if user cannot log in)
                </label>
                <input
                  type="email"
                  placeholder="e.g. staff@lab.com"
                  style={{ width: '100%' }}
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                />
              </div>

              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)' }}>
                <label style={{ fontSize: 12, color: 'var(--muted)', display: 'block', marginBottom: 8 }}>
                  Password Setup
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{
                      padding: '7px 10px',
                      fontSize: 12,
                      fontWeight: 700,
                      borderColor: !newUseTempPassword ? 'var(--teal)' : 'var(--border)',
                      background: !newUseTempPassword ? 'rgba(92,189,185,0.18)' : 'transparent',
                      color: !newUseTempPassword ? 'var(--teal)' : 'var(--muted)',
                    }}
                    onClick={() => setNewUseTempPassword(false)}
                  >
                    🔑 Set Password
                  </button>
                  <button
                    type="button"
                    className="btn ghost"
                    style={{
                      padding: '7px 10px',
                      fontSize: 12,
                      fontWeight: 700,
                      borderColor: newUseTempPassword ? 'var(--gold)' : 'var(--border)',
                      background: newUseTempPassword ? 'rgba(232,192,122,0.16)' : 'transparent',
                      color: newUseTempPassword ? 'var(--gold)' : 'var(--muted)',
                    }}
                    onClick={() => setNewUseTempPassword(true)}
                  >
                    ⏱️ Temp Password (Optional)
                  </button>
                </div>

                {!newUseTempPassword ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div>
                      <label style={{ fontSize: 11, color: 'var(--muted)' }}>Password (min {policy.pw_min_length} chars)</label>
                      <input
                        type="password"
                        required
                        minLength={policy.pw_min_length}
                        placeholder="Enter password"
                        style={{ width: '100%' }}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: 11, color: 'var(--muted)' }}>Confirm Password</label>
                      <input
                        type="password"
                        required
                        minLength={policy.pw_min_length}
                        placeholder="Re-enter password"
                        style={{ width: '100%' }}
                        value={newConfirmPassword}
                        onChange={(e) => setNewConfirmPassword(e.target.value)}
                      />
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.45 }}>
                    A random one-time temporary password will be generated and shown once. The user will be asked to choose their own password on first login.
                  </div>
                )}
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)', display: 'block', marginBottom: 6 }}>
                  Choose Role(s) to Assign Permissions — synced with Roles tab
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 8, background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)' }}>
                  {roles.map((r) => {
                    const checked = newRoles.has(r.name);
                    const permCount = r.default_permissions ? r.default_permissions.split(',').filter(Boolean).length : 0;
                    return (
                      <label
                        key={r.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 10px',
                          borderRadius: 8,
                          cursor: 'pointer',
                          fontSize: 12.5,
                          background: checked ? `${r.color}24` : 'rgba(255,255,255,0.03)',
                          border: `1px solid ${checked ? r.color : 'var(--border)'}`,
                          color: checked ? r.color : 'var(--text)',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <input
                            type="checkbox"
                            style={{ width: 15, height: 15, margin: 0, accentColor: r.color }}
                            checked={checked}
                            onChange={(e) => {
                              const next = new Set(newRoles);
                              if (e.target.checked) next.add(r.name);
                              else next.delete(r.name);
                              setNewRoles(next);
                            }}
                          />
                          <strong>{r.name}</strong>
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {permCount} permission{permCount === 1 ? '' : 's'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {!newRoles.has('admin') && adminUsersAll.length > 0 && (
                <div>
                  <label style={{ fontSize: 12, color: 'var(--muted)' }}>Assigned Under Admin</label>
                  <select style={{ width: '100%' }} value={newAssignedAdminId} onChange={(e) => setNewAssignedAdminId(e.target.value)}>
                    <option value="">— Auto / Default Admin —</option>
                    {adminUsersAll.map((a) => (
                      <option key={a.id} value={a.id}>{a.username}{a.employee_name ? ` (${a.employee_name})` : ''}</option>
                    ))}
                  </select>
                </div>
              )}

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  id="create-user-exempt-session-policy"
                  style={{ width: 16, height: 16, margin: '2px 0 0 0', accentColor: 'var(--teal)' }}
                  checked={newExemptPolicy}
                  onChange={(e) => setNewExemptPolicy(e.target.checked)}
                />
                <span style={{ fontSize: 13 }}>
                  Exempt from Daily Logout / Login Hours Policy
                  {isMaster && (
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--muted)' }}>
                      Master account is always exempt; all other users follow HR hours unless checked.
                    </span>
                  )}
                </span>
              </label>
              <button type="submit" className="btn" style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }} disabled={creating}>
                {creating ? 'Creating...' : newUseTempPassword ? 'Create & Generate Temp Password' : 'Create User'}
              </button>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ==================== MODAL: MANAGE USER ==================== */}
      {editUser && createPortal(
        <div
          className="modal"
          style={{ display: 'flex', position: 'fixed', inset: 0, zIndex: 9999, alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.65)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setEditUser(null); }}
        >
          <div className="modal-content glass-panel" style={{ maxWidth: 500, width: '92%', maxHeight: '88vh', overflowY: 'auto', position: 'relative' }}>
            <span className="close" onClick={() => setEditUser(null)}>&times;</span>
            <h2 style={{ marginBottom: 14 }}>Edit User — {editUser.username}</h2>

            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 12, color: 'var(--muted)' }}>Username (lab_ prefix auto-added)</label>
              <input
                type="text"
                style={{ width: '100%' }}
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value)}
              />
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 12, color: 'var(--muted)', display: 'block', marginBottom: 6 }}>
                Assigned Role(s) — check one or more
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: 10, borderRadius: 8, background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)' }}>
                {roles.map((r) => {
                  const checked = editRoles.has(r.name);
                  return (
                    <label
                      key={r.id}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '5px 10px',
                        borderRadius: 999,
                        cursor: 'pointer',
                        fontSize: 12.5,
                        background: checked ? `${r.color}28` : 'rgba(255,255,255,0.04)',
                        border: `1px solid ${checked ? r.color : 'var(--border)'}`,
                        color: checked ? r.color : 'var(--text)',
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: 14, height: 14, margin: 0, accentColor: r.color }}
                        checked={checked}
                        onChange={(e) => {
                          const next = new Set(editRoles);
                          if (e.target.checked) next.add(r.name);
                          else next.delete(r.name);
                          setEditRoles(next);
                        }}
                      />
                      <span>{r.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: !editRoles.has('admin') && adminUsersAll.length > 0 ? '1fr 1fr' : '1fr', gap: 10, marginBottom: 14 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Recovery Email</label>
                <input type="email" style={{ width: '100%' }} value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
              </div>
              {!editRoles.has('admin') && adminUsersAll.length > 0 && (
                <div>
                  <label style={{ fontSize: 12, color: 'var(--muted)' }}>Assigned Under Admin</label>
                  <select style={{ width: '100%' }} value={editAssignedAdminId} onChange={(e) => setEditAssignedAdminId(e.target.value)}>
                    <option value="">— None —</option>
                    {adminUsersAll
                      .filter((a) => a.id !== editUser.id)
                      .map((a) => (
                        <option key={a.id} value={a.id}>{a.username}</option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer' }}>
              <input
                type="checkbox"
                style={{ width: 16, height: 16, margin: 0 }}
                checked={editActive}
                disabled={Boolean(currentUser && String(currentUser.id) === String(editUser.id))}
                onChange={(e) => setEditActive(e.target.checked)}
              />
              <span>Account Active (uncheck to deactivate)</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 14, cursor: 'pointer' }}>
              <input
                type="checkbox"
                id="manage-user-exempt-session-policy"
                style={{ width: 16, height: 16, margin: '2px 0 0 0', accentColor: 'var(--teal)' }}
                checked={editExemptPolicy}
                onChange={(e) => setEditExemptPolicy(e.target.checked)}
              />
              <span>
                <span>Exempt from Daily Logout / Login Hours Policy</span>
                <span style={{ display: 'block', fontSize: 11, color: 'var(--muted)' }}>
                  {isMaster
                    ? 'Allow this user to stay signed in and log in outside HR scheduled hours (master account is always exempt).'
                    : 'Allow this user to stay signed in and log in outside HR scheduled hours.'}
                </span>
              </span>
            </label>

            <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)', marginBottom: 14 }}>
              <label style={{ fontSize: 12, color: 'var(--muted)', display: 'block', marginBottom: 6 }}>
                Set New Password (optional — leave blank to keep current)
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input
                  type="password"
                  placeholder="New password"
                  style={{ width: '100%' }}
                  value={editNewPassword}
                  onChange={(e) => setEditNewPassword(e.target.value)}
                />
                <input
                  type="password"
                  placeholder="Confirm password"
                  style={{ width: '100%' }}
                  value={editConfirmPassword}
                  onChange={(e) => setEditConfirmPassword(e.target.value)}
                />
              </div>
            </div>

            {canShowManageBtn && (
              <>
                <h4 style={{ marginBottom: 8, fontSize: 13 }}>Tab Permissions</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
                  {modalOptions.map((opt) => (
                    <label key={opt.key} style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={editPerms.has(opt.key)}
                        onChange={(e) => {
                          const next = new Set(editPerms);
                          if (e.target.checked) next.add(opt.key);
                          else next.delete(opt.key);
                          setEditPerms(next);
                        }}
                        style={{ width: 16, height: 16, margin: 0, accentColor: 'var(--teal)' }}
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn" style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }} onClick={handleSaveUser} disabled={savingUser}>
                Save Changes
              </button>
              <button type="button" className="btn ghost" onClick={() => handleIssueTempPassword(editUser)}>
                Issue Temp Password (Optional)
              </button>
              {editUser.role !== 'lab_master' && !(currentUser && String(currentUser.id) === String(editUser.id)) && (isMaster || !isUserAdmin(editUser)) && (
                <button type="button" className="btn ghost" style={{ color: '#ef4444' }} onClick={() => handleDeleteUser(editUser)}>
                  Delete
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ==================== MODAL: CREATE / EDIT ROLE (Master Only) ==================== */}
      {roleModalOpen && isMaster && createPortal(
        <div
          className="modal"
          style={{ display: 'flex', position: 'fixed', inset: 0, zIndex: 9999, alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.65)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setRoleModalOpen(false); }}
        >
          <div className="modal-content glass-panel" style={{ maxWidth: 540, width: '94%', maxHeight: '90vh', overflowY: 'auto', position: 'relative' }}>
            <span className="close" onClick={() => setRoleModalOpen(false)}>&times;</span>
            <h2 style={{ marginBottom: 14 }}>{editingRole ? `Edit Role — ${editingRole.name}` : 'New Role'}</h2>
            <form onSubmit={handleSaveRole} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 12, color: 'var(--muted)' }}>Role Name</label>
                  <input type="text" required style={{ width: '100%' }} value={roleName} onChange={(e) => setRoleName(e.target.value)} placeholder="e.g. tech, receptionist, admin" />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--muted)' }}>Color</label>
                  <input type="color" value={roleColor} onChange={(e) => setRoleColor(e.target.value)} style={{ height: 38, width: 52, padding: 2 }} />
                </div>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={roleCanSignIn} onChange={(e) => setRoleCanSignIn(e.target.checked)} />
                <span>Allow users with this role to sign in</span>
              </label>

              {/* Dashboard Cards Visibility & Drag-and-Drop Flow Order */}
              <div style={{ padding: 12, borderRadius: 10, background: 'rgba(92,189,185,0.06)', border: '1px solid var(--border-strong)' }}>
                <h4 style={{ margin: '0 0 4px', fontSize: 13.5, color: 'var(--teal)' }}>
                  📊 Dashboard Cards &amp; Workflow Order (Drag &amp; Drop)
                </h4>
                <p style={{ margin: '0 0 10px', fontSize: 11.5, color: 'var(--muted)' }}>
                  Check which Dashboard cards this role can see, and drag the cards to arrange their left-to-right flow.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {roleCardOrder.map((cardId, idx) => {
                    const meta = DASHBOARD_CARD_META[cardId] || { label: cardId, icon: '📌', color: '#5cbdb9' };
                      const enabled = roleCardEnabled.has(cardId);
                    const cardClickable = roleCardClickable.has(cardId);
                    return (
                      <div
                        key={cardId}
                        draggable
                        onDragStart={() => setDragCardId(cardId)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => handleRoleCardDrop(cardId)}
                        onDragEnd={() => setDragCardId(null)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '8px 12px',
                          borderRadius: 8,
                          background: dragCardId === cardId ? 'rgba(92,189,185,0.22)' : 'rgba(0,0,0,0.25)',
                          border: `1px solid ${enabled ? meta.color + '66' : 'var(--border)'}`,
                          opacity: enabled ? 1 : 0.55,
                          cursor: 'grab',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ color: 'var(--muted)', fontSize: 14, userSelect: 'none' }} title="Drag to reorder">⋮⋮</span>
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={(e) => {
                              const next = new Set(roleCardEnabled);
                              if (e.target.checked) next.add(cardId);
                              else next.delete(cardId);
                              setRoleCardEnabled(next);
                              syncRoleFeatureDefaultsIfAuto(next, rolePerms);
                            }}
                            style={{ width: 15, height: 15, margin: 0, accentColor: meta.color }}
                          />
                          <span style={{ fontSize: 13, fontWeight: 600 }}>
                            {meta.icon} {meta.label}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {enabled && (
                            <label
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 11,
                                color: cardClickable ? 'var(--teal)' : 'var(--muted)',
                                cursor: 'pointer',
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: cardClickable ? 'rgba(92,189,185,0.14)' : 'rgba(255,255,255,0.04)',
                                border: `1px solid ${cardClickable ? 'rgba(92,189,185,0.45)' : 'var(--border)'}`,
                                margin: 0,
                              }}
                              title="Allow clicking patient/visit records inside this Dashboard card's table"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={cardClickable}
                                onChange={(e) => {
                                  setRoleFeaturesCustomized(true);
                                  const next = new Set(roleCardClickable);
                                  if (e.target.checked) next.add(cardId);
                                  else next.delete(cardId);
                                  setRoleCardClickable(next);
                                }}
                                style={{ width: 13, height: 13, margin: 0, accentColor: 'var(--teal)' }}
                              />
                              <span>🖱️ Clickable</span>
                            </label>
                          )}
                          <span style={{ fontSize: 11, color: 'var(--muted)', marginRight: 2 }}>#{idx + 1}</span>
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ padding: '2px 7px', fontSize: 11 }}
                            disabled={idx === 0}
                            onClick={() => moveRoleCard(cardId, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="btn ghost"
                            style={{ padding: '2px 7px', fontSize: 11 }}
                            disabled={idx === roleCardOrder.length - 1}
                            onClick={() => moveRoleCard(cardId, 1)}
                          >
                            ↓
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Optional Table Actions & Record Clickability Overrides */}
              <div style={{ padding: 12, borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)' }}>
                <h4 style={{ margin: '0 0 4px', fontSize: 13.5, color: 'var(--text)' }}>
                  ⚙️ Table Actions &amp; Clickable Patient Records (Optional)
                </h4>
                <p style={{ margin: '0 0 10px', fontSize: 11.5, color: 'var(--muted)' }}>
                  By default, roles without the All Patients card or Patients tab have these disabled. Master can enable or disable any option per role.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0, cursor: 'pointer', fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={roleCanNewOrder}
                      onChange={(e) => {
                        setRoleFeaturesCustomized(true);
                        setRoleCanNewOrder(e.target.checked);
                      }}
                      style={{ width: 16, height: 16, margin: 0, accentColor: 'var(--teal)' }}
                    />
                    <span>📋 Show &quot;New Order&quot; in table Action menu</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0, cursor: 'pointer', fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={roleCanEditPatient}
                      onChange={(e) => {
                        setRoleFeaturesCustomized(true);
                        setRoleCanEditPatient(e.target.checked);
                      }}
                      style={{ width: 16, height: 16, margin: 0, accentColor: 'var(--teal)' }}
                    />
                    <span>✏️ Show &quot;Edit Patient&quot; in table Action menu</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0, cursor: 'pointer', fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={roleClickableRecords}
                      onChange={(e) => {
                        setRoleFeaturesCustomized(true);
                        setRoleClickableRecords(e.target.checked);
                      }}
                      style={{ width: 16, height: 16, margin: 0, accentColor: 'var(--teal)' }}
                    />
                    <span>🖱️ Allow clickable patient records in tables</span>
                  </label>
                </div>
              </div>

              <h4 style={{ fontSize: 13, margin: '4px 0 0' }}>Default Tab &amp; Feature Permissions</h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {modalOptions.map((opt) => (
                  <label key={opt.key} style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={rolePerms.has(opt.key)}
                      onChange={(e) => {
                        const next = new Set(rolePerms);
                        if (e.target.checked) next.add(opt.key);
                        else next.delete(opt.key);
                        setRolePerms(next);
                        syncRoleFeatureDefaultsIfAuto(roleCardEnabled, next);
                      }}
                      style={{ width: 16, height: 16, margin: 0, accentColor: 'var(--teal)' }}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>

              <button type="submit" className="btn" style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700 }} disabled={savingRole}>
                {savingRole ? 'Saving...' : 'Save & Apply to Users'}
              </button>
            </form>
          </div>
        </div>,
        document.body
      )}
      <RecordDetailModal detail={detail} onClose={() => setDetail(null)} />
    </>
  );
}
