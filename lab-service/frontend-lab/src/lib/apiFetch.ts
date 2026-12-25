// Unified React-island fetch wrapper sharing script_lab.js's IndexedDB `api-cache` +
// `sync-outbox` offline engine so every tab keeps working smoothly when internet drops
// (only external WhatsApp/SMS delivery suspends until internet returns).
export async function apiFetch(endpoint: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('X-App-Mode', localStorage.getItem('app_workspace') || 'lab');
  if (options.body && !headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const method = (options.method || 'GET').toUpperCase();
  const isLan = typeof window.isLocalHostOrLan === 'function' ? window.isLocalHostOrLan() : false;

  // Fast-path when browser is offline against a remote host — avoids ERR_INTERNET_DISCONNECTED spam
  if (typeof navigator !== 'undefined' && navigator.onLine === false && !isLan) {
    if (typeof window.handleOfflineApiRequest === 'function') {
      return window.handleOfflineApiRequest(endpoint, options);
    }
  }

  try {
    const response = await fetch(endpoint, { ...options, headers });
    if (typeof window.markOfflineState === 'function') {
      window.markOfflineState(false);
    }
    if (response.status === 401 && endpoint !== '/api/auth/login') {
      try {
        const errPayload = await response.clone().json().catch(() => null);
        if (errPayload && errPayload.error) {
          sessionStorage.setItem('lab_logout_notice', String(errPayload.error));
        }
      } catch {
        // ignore storage/parse error
      }
      window.location.replace('/login');
      return response;
    }
    // Cache successful GET JSON payloads in IndexedDB for seamless offline reads
    if (method === 'GET' && response.ok && typeof window.offlineCachePut === 'function') {
      const ctype = response.headers.get('content-type') || '';
      if (ctype.includes('application/json')) {
        response
          .clone()
          .json()
          .then((json) => window.offlineCachePut?.(endpoint, json, response.status))
          .catch(() => {});
      }
    }
    return response;
  } catch (error) {
    const msg = error instanceof Error ? error.message : '';
    const isNetworkFailure =
      (typeof navigator !== 'undefined' && navigator.onLine === false) ||
      msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') ||
      msg.includes('Load failed') ||
      (error instanceof Error && error.name === 'TypeError');
    if (!isNetworkFailure) throw error;

    if (typeof window.handleOfflineApiRequest === 'function') {
      return window.handleOfflineApiRequest(endpoint, options);
    }

    // Fallback if vanilla globals are not mounted
    if (method !== 'GET') {
      let payload: unknown = null;
      if (typeof options.body === 'string') {
        try {
          payload = JSON.parse(options.body);
        } catch {
          payload = null;
        }
      }
      await window.saveToOfflineQueue?.(endpoint, method, payload);
      return new Response(
        JSON.stringify({ success: true, offline_queued: true, message: 'Saved offline. Will sync when connected.' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ offline: true, items: [], data: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
