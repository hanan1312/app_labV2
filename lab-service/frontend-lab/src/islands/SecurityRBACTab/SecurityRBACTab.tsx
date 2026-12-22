import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';
import { RecordDetailModal, isInteractiveTarget, type RecordDetailData } from '../../lib/RecordDetailModal';

interface SecurityUser {
  id: number;
  username: string;
  email: string;
  role: string;
  is_active: boolean;
  exempt_from_session_policy?: boolean;
  must_change_password: boolean;
  is_online: boolean;
  employee_id: number | null;
  employee_name: string | null;
  permissions: string;
}

interface RoleItem {
  id: number;
  name: string;
  color: string;
  default_permissions: string;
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
  created_at: string;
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

function readTabPermissionOptions(): PermissionOption[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.nav-tab[data-tab]'))
    .map((tab) => {
      const key = tab.getAttribute('data-tab') || '';
      const label = tab.querySelector('span:last-child')?.textContent?.trim() || key;
      return { key, label };
    })
    .filter((opt) => opt.key);
}

function getCurrentUserAccess() {
  const user = (window as any).currentUser;
  const isMaster =
    String(user?.id || '').startsWith('master_') ||
    (user?.role || '').toLowerCase() === 'lab_master' ||
    (user?.username || '').toLowerCase() === 'lab_master';
  const myPermissions = new Set<string>(
    (user?.permissions || '').split(',').map((p: string) => p.trim()).filter(Boolean)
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
  const { isAdmin } = useCurrentUser();

  const [activeSubTab, setActiveSubTab] = useState<'users' | 'roles' | 'policy'>(() => {
    const fromUrl = typeof window.getInitialSubTab === 'function' ? window.getInitialSubTab('security') : null;
    return fromUrl === 'roles' || fromUrl === 'policy' || fromUrl === 'users' ? fromUrl : 'users';
  });
  const [refreshTick, setRefreshTick] = useState(0);

  // Data
  const [users, setUsers] = useState<SecurityUser[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [resetRequests, setResetRequests] = useState<ResetRequest[]>([]);
  const [policy, setPolicy] = useState<SecurityPolicy>(DEFAULT_POLICY);
  const [loadError, setLoadError] = useState(false);

  // Users filters
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  // Create User Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newEmpId, setNewEmpId] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState('user');
  const [newExemptPolicy, setNewExemptPolicy] = useState(false);
  const [creating, setCreating] = useState(false);

  // Edit User Modal
  const [editUser, setEditUser] = useState<SecurityUser | null>(null);
  const [editRole, setEditRole] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editExemptPolicy, setEditExemptPolicy] = useState(false);
  const [editPerms, setEditPerms] = useState<Set<string>>(new Set());
  const [modalOptions, setModalOptions] = useState<PermissionOption[]>([]);
  const [savingUser, setSavingUser] = useState(false);

  // Role Modal
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const [roleName, setRoleName] = useState('');
  const [roleColor, setRoleColor] = useState('#5cbdb9');
  const [roleCanSignIn, setRoleCanSignIn] = useState(true);
  const [rolePerms, setRolePerms] = useState<Set<string>>(new Set());
  const [savingRole, setSavingRole] = useState(false);

  // Policy & Recovery
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [handlingReqId, setHandlingReqId] = useState<number | null>(null);
  const [detail, setDetail] = useState<RecordDetailData | null>(null);

  const reload = () => {
    setRefreshTick((n) => n + 1);
    window.dispatchEvent(new CustomEvent('lab:users-updated'));
  };

  useEffect(() => {
    const onRefresh = () => setRefreshTick((n) => n + 1);
    const onOpenUsers = () => {
      setActiveSubTab('users');
      window.setSubTabUrl?.('security', 'users');
      setRefreshTick((n) => n + 1);
    };
    const onSubTab = (e: Event) => {
      const detail = (e as CustomEvent<{ tabName?: string; subtab?: string }>).detail;
      if (detail?.tabName === 'security' && (detail.subtab === 'users' || detail.subtab === 'roles' || detail.subtab === 'policy')) {
        setActiveSubTab(detail.subtab);
      }
    };
    window.addEventListener('lab:refresh-security', onRefresh);
    window.addEventListener('lab:open-security-users', onOpenUsers);
    window.addEventListener('lab:subtab-changed', onSubTab);
    return () => {
      window.removeEventListener('lab:refresh-security', onRefresh);
      window.removeEventListener('lab:open-security-users', onOpenUsers);
      window.removeEventListener('lab:subtab-changed', onSubTab);
    };
  }, []);

  useEffect(() => {
    window.setSubTabUrl?.('security', activeSubTab, true);
  }, [activeSubTab]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      apiFetch('/api/auth/users').then((r) => (r.ok ? r.json() : Promise.reject())),
      isAdmin ? apiFetch('/api/auth/roles').then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
      apiFetch('/api/auth/policy').then((r) => (r.ok ? r.json() : DEFAULT_POLICY)),
      isAdmin ? apiFetch('/api/auth/reset-requests').then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
      isAdmin ? apiFetch('/api/hr/employees').then((r) => (r.ok ? r.json() : [])) : Promise.resolve([]),
    ])
      .then(([uData, rData, pData, reqData, empData]) => {
        if (cancelled) return;
        // const { isMaster } = getCurrentUserAccess();
        setUsers(
          uData.filter(
            (u: SecurityUser) =>
              !u.username.toLowerCase().endsWith('_master') &&
              !u.role.toLowerCase().endsWith('_master')
          )
        );
        setRoles(rData);
        setPolicy({ ...DEFAULT_POLICY, ...pData });
        setResetRequests(reqData);
        setEmployees(empData);
        setLoadError(false);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshTick, isAdmin]);

  function getAvailablePermissionOptions() {
    const { isMaster, myPermissions } = getCurrentUserAccess();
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
      // Master-only permission: grants access to the topbar WhatsApp Pairing icon & separate pairing tab
      ...(isMaster
        ? [
            {
              key: 'whatsapp_pairing',
              label: t('alerts.whatsapp_pairing_permission', 'WhatsApp Device Pairing (Topbar Button)'),
            },
          ]
        : []),
    ];
    return isMaster ? allOptions : allOptions.filter((opt) => myPermissions.has(opt.key));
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
    setCreating(true);
    try {
      const res = await apiFetch('/api/auth/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername.trim(),
          email: newEmail.trim(),
          role: newRole,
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
      setNewExemptPolicy(false);
      window.alert(
        `Account created: ${data.username}\n\nTemporary Password (shown once): ${data.temp_password}\n` +
          (data.email_sent ? 'Credentials were also emailed to the user.' : 'Share this password with the user. They will be forced to change it on first login.')
      );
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
    setEditRole(u.role);
    setEditEmail(u.email || '');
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
    setSavingUser(true);
    try {
      const [uRes, pRes] = await Promise.all([
        apiFetch(`/api/auth/users/${editUser.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            role: editRole,
            email: editEmail,
            is_active: editActive,
            exempt_from_session_policy: editExemptPolicy,
          }),
        }),
        apiFetch(`/api/auth/users/${editUser.id}/permissions`, {
          method: 'PUT',
          body: JSON.stringify({ permissions: [...editPerms].join(',') }),
        }),
      ]);
      if (!uRes.ok || !pRes.ok) throw new Error('Update failed');
      window.showAlert('User updated!', 'success');
      setEditUser(null);
      reload();
    } catch {
      window.showAlert('Failed to update user.', 'error');
    } finally {
      setSavingUser(false);
    }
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
    }
  }

  async function handleDeleteUser(u: SecurityUser) {
    if (!window.confirm(`Delete user ${u.username}?`)) return;
    const res = await apiFetch(`/api/auth/users/${u.id}`, { method: 'DELETE' });
    if (res.ok) {
      window.showAlert('User deleted.', 'success');
      setEditUser(null);
      reload();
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

  async function handleSetTempPassword(req: ResetRequest) {
    const customPw = window.prompt(`Temporary password for ${req.username} (leave blank to auto-generate):`);
    if (customPw === null) return;
    setHandlingReqId(req.id);
    try {
      const res = await apiFetch(`/api/auth/reset-requests/${req.id}/temp-password`, {
        method: 'POST',
        body: JSON.stringify({ temp_password: customPw.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        window.alert(`Temporary password for ${req.username}:\n\n${data.temp_password}`);
        reload();
      } else {
        window.showAlert(data.error || 'Failed', 'error');
      }
    } finally {
      setHandlingReqId(null);
    }
  }

  // --- ROLES ACTIONS ---
  function openRoleModal(role: RoleItem | null) {
    setModalOptions(getAvailablePermissionOptions());
    setEditingRole(role);
    setRoleName(role?.name || '');
    setRoleColor(role?.color || '#5cbdb9');
    setRoleCanSignIn(role ? role.can_sign_in : true);
    setRolePerms(new Set(role?.default_permissions ? role.default_permissions.split(',').filter(Boolean) : []));
    setRoleModalOpen(true);
  }

  async function handleSaveRole(e: FormEvent) {
    e.preventDefault();
    if (!roleName.trim()) return;
    setSavingRole(true);
    try {
      const url = editingRole ? `/api/auth/roles/${editingRole.id}` : '/api/auth/roles';
      const method = editingRole ? 'PUT' : 'POST';
      const res = await apiFetch(url, {
        method,
        body: JSON.stringify({
          name: roleName.trim(),
          color: roleColor,
          can_sign_in: roleCanSignIn,
          default_permissions: [...rolePerms].join(','),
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
    const reassign = window.prompt(
      `Delete role "${role.name}"? Enter the role name to move its ${role.user_count} user(s) to:`,
      'user'
    );
    if (!reassign) return;
    const res = await apiFetch(`/api/auth/roles/${role.id}`, {
      method: 'DELETE',
      body: JSON.stringify({ reassign_to: reassign.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      window.showAlert(data.error || 'Could not delete role', 'error');
      return;
    }
    window.showAlert('Role deleted.', 'success');
    reload();
  }

  // --- POLICY ACTIONS ---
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
    const matchSearch =
      !q || u.username.toLowerCase().includes(q) || (u.employee_name || '').toLowerCase().includes(q);
    const matchRole = roleFilter === 'all' || u.role === roleFilter;
    const matchStatus =
      statusFilter === 'all' ||
      (statusFilter === 'online' && u.is_online) ||
      (statusFilter === 'first_login' && u.must_change_password) ||
      (statusFilter === 'deactivated' && !u.is_active);
    return matchSearch && matchRole && matchStatus;
  });

  const onlineCount = users.filter((u) => u.is_online).length;
  const firstLoginCount = users.filter((u) => u.must_change_password).length;
  const deactivatedCount = users.filter((u) => !u.is_active).length;

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>{t('security.title', 'Security & Access')}</h1>
          <p style={{ color: 'var(--muted)' }}>
            {t('security.subtitle', 'Manage users, roles, recovery requests, and sign-in policy')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {(['users', 'roles', 'policy'] as const).map((tab) => (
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
              {tab === 'users' ? 'Users' : tab === 'roles' ? 'Roles' : 'Policy'}
            </button>
          ))}
        </div>
      </div>

      {/* ==================== TAB 1: USERS ==================== */}
      {activeSubTab === 'users' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 20 }}>
            <div
              className="card clickable-card"
              style={{ padding: 14 }}
              title="Click to show all users and view summary"
              onClick={() => {
                setStatusFilter('all');
                setDetail({
                  title: 'Total System Users',
                  badge: { label: `${users.length} Account(s)`, tone: 'info' },
                  description: 'All staff accounts configured in the lab system (excluding hidden master accounts). Clicking this card also clears the status filter.',
                  fields: [
                    { label: 'Total Accounts', value: String(users.length) },
                    { label: 'Online Right Now', value: String(onlineCount) },
                    { label: 'Awaiting First Login', value: String(firstLoginCount) },
                    { label: 'Deactivated', value: String(deactivatedCount) },
                  ],
                });
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>TOTAL USERS</div>
              <div style={{ fontSize: 24, fontWeight: 700 }}>{users.length}</div>
            </div>
            <div
              className="card clickable-card"
              style={{ padding: 14 }}
              title="Click to inspect online users & filter table"
              onClick={() => {
                setStatusFilter('online');
                const onlineUsers = users.filter((u) => u.is_online);
                setDetail({
                  title: 'Online Users Right Now',
                  badge: { label: `${onlineCount} Online`, tone: 'ok' },
                  description: 'Staff accounts with an active session heartbeat within the last 16 minutes.',
                  fields: [{ label: 'Currently Active', value: String(onlineCount) }],
                  table: {
                    heading: 'Active Sessions',
                    columns: [
                      { key: 'username', label: 'Username' },
                      { key: 'role', label: 'Role' },
                      { key: 'employee', label: 'Linked Employee' },
                    ],
                    rows: onlineUsers.map((u) => ({ username: u.username, role: u.role, employee: u.employee_name || '—' })),
                    emptyText: 'No staff users are currently online.',
                  },
                });
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>ONLINE NOW</div>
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
                    rows: pending.map((u) => ({ username: u.username, role: u.role, email: u.email || '—' })),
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
                    rows: off.map((u) => ({ username: u.username, role: u.role, employee: u.employee_name || '—' })),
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
                <option value="online">Online</option>
                <option value="first_login">Awaiting First Login</option>
                <option value="deactivated">Deactivated</option>
              </select>
              {isAdmin && (
                <button
                  type="button"
                  className="btn"
                  style={{ background: 'var(--teal)', color: '#04121d' }}
                  onClick={() => setShowCreateModal(true)}
                >
                  + New User
                </button>
              )}
            </div>

            <div className="table-container glass-panel">
              <table style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Recovery Email</th>
                    <th style={{ textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((u) => (
                    <tr
                      key={u.id}
                      className="clickable-row"
                      title="Click to inspect user account & permissions"
                      onClick={(e) => {
                        if (isInteractiveTarget(e)) return;
                        const permList = (u.permissions || '').split(',').map((p) => p.trim()).filter(Boolean);
                        setDetail({
                          title: u.username,
                          subtitle: u.employee_name ? `Linked Employee: ${u.employee_name}` : 'System User Account',
                          badge: !u.is_active
                            ? { label: 'Deactivated', tone: 'danger' }
                            : u.is_online
                              ? { label: 'Online', tone: 'ok' }
                              : { label: 'Active', tone: 'info' },
                          description: 'System access account. Permissions control both which sidebar tabs this user sees and which notifications they receive.',
                          fields: [
                            { label: 'Username', value: u.username },
                            { label: 'Role', value: u.role },
                            { label: 'Recovery Email', value: u.email || 'Not set' },
                            { label: 'Linked Employee', value: u.employee_name || 'None' },
                            { label: 'Must Change Password', value: u.must_change_password ? 'Yes (next login)' : 'No' },
                            { label: 'Online Status', value: u.is_online ? 'Online' : 'Offline' },
                            {
                              label: 'Login / Logout Hours Policy',
                              value: u.exempt_from_session_policy ? 'Exempt (always allowed)' : 'Enforced (subject to HR schedule)',
                            },
                            { label: `Authorized Screens (${permList.length})`, value: permList.join(', ') || 'None assigned', fullWidth: true },
                          ],
                          actions: isAdmin ? [{ label: '⚙️ Manage User & Permissions', primary: true, onClick: () => openUserDrawer(u) }] : undefined,
                        });
                      }}
                    >
                      <td>
                        <strong>{u.username}</strong>
                        {u.employee_name && <div style={{ fontSize: 11, color: 'var(--muted)' }}>{u.employee_name}</div>}
                      </td>
                      <td>
                        <span
                          className="pill"
                          style={{
                            background: `${getRoleColor(u.role)}22`,
                            color: getRoleColor(u.role),
                            border: `1px solid ${getRoleColor(u.role)}66`,
                          }}
                        >
                          {u.role}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                          {!u.is_active ? (
                            <span className="pill danger">Deactivated</span>
                          ) : u.must_change_password ? (
                            <span className="pill warn">First Login Pending</span>
                          ) : u.is_online ? (
                            <span className="pill ok">Online</span>
                          ) : (
                            <span className="pill ghost">Active</span>
                          )}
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
                      <td style={{ textAlign: 'right' }}>
                        <button type="button" className="btn ghost" onClick={() => openUserDrawer(u)} disabled={!isAdmin}>
                          Manage
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {isAdmin && (
            <div className="card" style={{ padding: 20, marginTop: 20 }}>
              <h3 style={{ marginBottom: 12 }}>Password Recovery Requests</h3>
              <div className="table-container glass-panel">
                <table style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Username</th>
                      <th>Status</th>
                      <th>Requested At</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resetRequests.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', padding: 16, color: 'var(--muted)' }}>
                          No password recovery requests.
                        </td>
                      </tr>
                    ) : (
                      resetRequests.map((req) => (
                        <tr key={req.id}>
                          <td><strong>{req.username}</strong></td>
                          <td><span className={`pill ${req.status === 'pending' ? 'warn' : 'ok'}`}>{req.status}</span></td>
                          <td style={{ color: 'var(--muted)' }}>{req.created_at}</td>
                          <td style={{ textAlign: 'right' }}>
                            <button type="button" className="btn ghost" onClick={() => handleSendResetEmail(req)} disabled={handlingReqId === req.id}>
                              Send Reset Email
                            </button>
                            <button type="button" className="btn ghost" style={{ marginLeft: 8 }} onClick={() => handleSetTempPassword(req)} disabled={handlingReqId === req.id}>
                              Set Temp Password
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

      {/* ==================== TAB 2: ROLES ==================== */}
      {activeSubTab === 'roles' && (
        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <h3>System Roles</h3>
            {isAdmin && (
              <button type="button" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} onClick={() => openRoleModal(null)}>
                + New Role
              </button>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 16 }}>
            {roles.map((r) => (
              <div key={r.id} className="card" style={{ padding: 16, borderTop: `3px solid ${r.color}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong>{r.name}</strong>
                  <span className={`pill ${r.can_sign_in ? 'ok' : 'danger'}`}>
                    {r.can_sign_in ? 'Sign-in On' : 'Suspended'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 12 }}>
                  {r.user_count} user(s) · {r.default_permissions ? r.default_permissions.split(',').filter(Boolean).length : 0} tab(s)
                </div>
                {isAdmin && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="btn ghost" onClick={() => openRoleModal(r)}>Edit</button>
                    <button type="button" className="btn ghost" onClick={() => handleToggleRoleSignIn(r)}>
                      {r.can_sign_in ? 'Suspend Sign-in' : 'Enable Sign-in'}
                    </button>
                    {!r.is_builtin && (
                      <button type="button" className="btn ghost" style={{ color: '#ef4444' }} onClick={() => handleDeleteRole(r)}>
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ==================== TAB 3: POLICY ==================== */}
      {activeSubTab === 'policy' && (
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 20, alignItems: 'start' }}>
          <form className="card" style={{ padding: 20 }} onSubmit={handleSavePolicy}>
            <h3 style={{ marginBottom: 16 }}>Password &amp; Sign-in Policy</h3>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 16 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Min Password Length</label>
                <input type="number" min={4} max={64} value={policy.pw_min_length} onChange={(e) => setPolicy({ ...policy, pw_min_length: Number(e.target.value) })} disabled={!isAdmin} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Password Expiry (days, 0 = never)</label>
                <input type="number" min={0} value={policy.pw_expiry_days} onChange={(e) => setPolicy({ ...policy, pw_expiry_days: Number(e.target.value) })} disabled={!isAdmin} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Max Failed Attempts Before Lockout</label>
                <input type="number" min={1} value={policy.lockout_max_attempts} onChange={(e) => setPolicy({ ...policy, lockout_max_attempts: Number(e.target.value) })} disabled={!isAdmin} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Lockout Duration (minutes)</label>
                <input type="number" min={1} value={policy.lockout_duration_minutes} onChange={(e) => setPolicy({ ...policy, lockout_duration_minutes: Number(e.target.value) })} disabled={!isAdmin} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Idle Sign-out (minutes, 0 = off)</label>
                <input type="number" min={0} value={policy.idle_logout_timeout} onChange={(e) => setPolicy({ ...policy, idle_logout_timeout: Number(e.target.value) })} disabled={!isAdmin} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Attendance Work Hours / Day</label>
                <input type="number" step="0.5" min={1} max={24} value={policy.standard_work_hours_per_day} onChange={(e) => setPolicy({ ...policy, standard_work_hours_per_day: Number(e.target.value) })} disabled={!isAdmin} />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.pw_require_letter_number} onChange={(e) => setPolicy({ ...policy, pw_require_letter_number: e.target.checked })} disabled={!isAdmin} />
                <span>Require letters and numbers</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.pw_require_mixed_case} onChange={(e) => setPolicy({ ...policy, pw_require_mixed_case: e.target.checked })} disabled={!isAdmin} />
                <span>Require uppercase and lowercase letters</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.pw_require_symbol} onChange={(e) => setPolicy({ ...policy, pw_require_symbol: e.target.checked })} disabled={!isAdmin} />
                <span>Require at least one symbol</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={policy.show_demo_accounts} onChange={(e) => setPolicy({ ...policy, show_demo_accounts: e.target.checked })} disabled={!isAdmin} />
                <span>Show demo accounts on sign-in page</span>
              </label>
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 12, color: 'var(--muted)' }}>Sign-in Page Notice</label>
              <textarea rows={2} style={{ width: '100%' }} value={policy.login_notice} onChange={(e) => setPolicy({ ...policy, login_notice: e.target.value })} placeholder="e.g. Authorized lab personnel only." disabled={!isAdmin} />
            </div>

            <button type="submit" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} disabled={!isAdmin || savingPolicy}>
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

      {/* ==================== MODAL: CREATE USER ==================== */}
      {showCreateModal && (
        <div className="modal" style={{ display: 'block' }}>
          <div className="modal-content glass-panel" style={{ maxWidth: 420 }}>
            <span className="close" onClick={() => setShowCreateModal(false)}>&times;</span>
            <h2 style={{ marginBottom: 16 }}>New User Account</h2>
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
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Recovery Email</label>
                <input type="email" style={{ width: '100%' }} value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Role</label>
                <select style={{ width: '100%' }} value={newRole} onChange={(e) => setNewRole(e.target.value)}>
                  {roles.map((r) => (
                    <option key={r.id} value={r.name}>{r.name}</option>
                  ))}
                </select>
              </div>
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
                  <span style={{ display: 'block', fontSize: 11, color: 'var(--muted)' }}>
                    Master account is always exempt; all other users follow HR hours unless checked.
                  </span>
                </span>
              </label>
              <button type="submit" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} disabled={creating}>
                {creating ? 'Creating...' : 'Create & Generate Temp Password'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: MANAGE USER ==================== */}
      {editUser && (
        <div className="modal" style={{ display: 'block' }}>
          <div className="modal-content glass-panel" style={{ maxWidth: 460, maxHeight: '85vh', overflowY: 'auto' }}>
            <span className="close" onClick={() => setEditUser(null)}>&times;</span>
            <h2 style={{ marginBottom: 14 }}>Manage — {editUser.username}</h2>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Role</label>
                <select style={{ width: '100%' }} value={editRole} onChange={(e) => setEditRole(e.target.value)}>
                  {roles.map((r) => (
                    <option key={r.id} value={r.name}>{r.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--muted)' }}>Recovery Email</label>
                <input type="email" style={{ width: '100%' }} value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer' }}>
              <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />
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
                  Allow this user to stay signed in and log in outside HR scheduled hours (master account is always exempt).
                </span>
              </span>
            </label>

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

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} onClick={handleSaveUser} disabled={savingUser}>
                Save Changes
              </button>
              <button type="button" className="btn ghost" onClick={() => handleIssueTempPassword(editUser)}>
                Issue Temp Password
              </button>
              {editUser.role !== 'lab_master' && (
                <button type="button" className="btn ghost" style={{ color: '#ef4444' }} onClick={() => handleDeleteUser(editUser)}>
                  Delete
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CREATE / EDIT ROLE ==================== */}
      {roleModalOpen && (
        <div className="modal" style={{ display: 'block' }}>
          <div className="modal-content glass-panel" style={{ maxWidth: 440, maxHeight: '85vh', overflowY: 'auto' }}>
            <span className="close" onClick={() => setRoleModalOpen(false)}>&times;</span>
            <h2 style={{ marginBottom: 14 }}>{editingRole ? `Edit Role — ${editingRole.name}` : 'New Role'}</h2>
            <form onSubmit={handleSaveRole} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 12, color: 'var(--muted)' }}>Role Name</label>
                  <input type="text" required disabled={Boolean(editingRole?.is_builtin)} style={{ width: '100%' }} value={roleName} onChange={(e) => setRoleName(e.target.value)} />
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

              <h4 style={{ fontSize: 13 }}>Default Tabs</h4>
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
                      }}
                      style={{ width: 16, height: 16, margin: 0, accentColor: 'var(--teal)' }}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>

              <button type="submit" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} disabled={savingRole}>
                {savingRole ? 'Saving...' : 'Save & Apply to Users'}
              </button>
            </form>
          </div>
        </div>
      )}
      <RecordDetailModal detail={detail} onClose={() => setDetail(null)} />
    </>
  );
}