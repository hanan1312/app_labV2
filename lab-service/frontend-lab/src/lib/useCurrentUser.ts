import { useEffect, useState } from 'react';
import { apiFetch } from './apiFetch';

export interface CurrentUser {
  id: number | string;
  username: string;
  role: string;
  roleSlug: string;
  isMaster: boolean;
  isSimulated?: boolean;
  permissions: string[];
}

export function useCurrentUser() {
  const [realUser, setRealUser] = useState<CurrentUser | null>(null);
  const [simTick, setSimTick] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/auth/current_user')
      .then((res) => {
        if (!res.ok) throw new Error('Failed to fetch current user');
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        const isMaster =
          Boolean(data.is_master) ||
          String(data.id || '').startsWith('master_') ||
          (data.username || '').toLowerCase().endsWith('_master') ||
          (data.role || '').toLowerCase().endsWith('_master');
        const roleSlug: string =
          typeof data.role_slug === 'string' && data.role_slug.trim()
            ? data.role_slug.trim().toLowerCase()
            : isMaster
            ? 'master'
            : (data.role || '').toLowerCase() === 'admin'
            ? 'admin'
            : 'user';
        setRealUser({
          id: data.id,
          username: data.username,
          role: isMaster ? 'master' : data.role,
          roleSlug,
          isMaster,
          permissions: typeof data.permissions === 'string'
            ? data.permissions.split(',').map((p: string) => p.trim()).filter(Boolean)
            : data.permissions || [],
        });
      })
      .catch(() => {
        if (!cancelled) setRealUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onViewAs = () => setSimTick((n) => n + 1);
    window.addEventListener('lab:view-as-changed', onViewAs);
    return () => window.removeEventListener('lab:view-as-changed', onViewAs);
  }, []);

  // Honor Master's "View As" created-user / role permission simulation across all React islands
  void simTick;
  const sim = realUser?.isMaster ? window._viewAsSimulation : null;
  const user: CurrentUser | null = sim
    ? {
        id: sim.id,
        username: sim.username,
        role: sim.role,
        roleSlug: (sim.role || 'user').toLowerCase(),
        isMaster: false,
        isSimulated: true,
        permissions: Array.isArray(sim.permissions) ? sim.permissions : [],
      }
    : realUser;

  const isMaster = Boolean(user?.isMaster);
  const isAdmin = user?.role === 'admin' || isMaster;

  return { user, loading, isAdmin, isMaster };
}
