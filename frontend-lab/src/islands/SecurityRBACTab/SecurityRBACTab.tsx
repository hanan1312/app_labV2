import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';

interface SecurityUser {
  id: number;
  username: string;
  email: string;
  role: string;
  is_active: boolean;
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

  const [activeSubTab, setActiveSubTab] = useState<'users' | 'roles' | 'policy'>('users');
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
  const [creating, setCreating] = useState(false);

  // Edit User Modal
  const [editUser, setEditUser] = useState<SecurityUser | null>(null);
  const [editRole, setEditRole] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editActive, setEditActive] = useState(true);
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

  const reload = () => setRefreshTick((n) => n + 1);

  useEffect(() => {
    const onRefresh = () => setRefreshTick((n) => n + 1);
    const onOpenUsers = () => {
      setActiveSubTab('users');
      setRefreshTick((n) => n + 1);
    };
    window.addEventListener('lab:refresh-security', onRefresh);
    window.addEventListener('lab:open-security-users', onOpenUsers);
    return () => {
      window.removeEventListener('lab:refresh-security', onRefresh);
      window.removeEventListener('lab:open-security-users', onOpenUsers);
    };
  }, []);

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
          body: JSON.stringify({ role: editRole, email: editEmail, is_active: editActive }),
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
              onClick={() => setActiveSubTab(tab)}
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
            <div className="card" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>TOTAL USERS</div>
              <div style={{ fontSize: 24, fontWeight: 700 }}>{users.length}</div>
            </div>
            <div className="card" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>ONLINE NOW</div>
              <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--ok)' }}>{onlineCount}</div>
            </div>
            <div className="card" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>AWAITING FIRST LOGIN</div>
              <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--warn)' }}>{firstLoginCount}</div>
            </div>
            <div className="card" style={{ padding: 14 }}>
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
                    <tr key={u.id}>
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
                        {!u.is_active ? (
                          <span className="pill danger">Deactivated</span>
                        ) : u.must_change_password ? (
                          <span className="pill warn">First Login Pending</span>
                        ) : u.is_online ? (
                          <span className="pill ok">Online</span>
                        ) : (
                          <span className="pill ghost">Active</span>
                        )}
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

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, cursor: 'pointer' }}>
              <input type="checkbox" style={{ width: 16, height: 16, margin: 0 }} checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />
              <span>Account Active (uncheck to deactivate)</span>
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
    </>
  );
}