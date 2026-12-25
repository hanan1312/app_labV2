// Lab Management System Frontend Script

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js', { scope: '/' })
            .then(reg => console.log('Service Worker registered!', reg.scope))
            .catch(err => console.warn('Service Worker registration skipped:', err));
    });
}

let clients = [];
let currentUser = null;
let labConfig = null;
let testResults = [];
let serviceTypes = [];
let allVisits = [];
let warehouseItems = [];


// --- WORKSPACE LOGIC ---
let currentWorkspace = localStorage.getItem('app_workspace') || 'lab';

// --- i18n LANGUAGE LOGIC ---
let translations = {};
let currentLang = localStorage.getItem('app_lang') || 'EN'; // Default to English

// Open local IndexedDB (v2: sync-outbox for offline writes + api-cache for full offline reads)
const OFFLINE_DB_NAME = 'HelixOfflineDB';
const OFFLINE_DB_VERSION = 2;

function openOfflineDB() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB unavailable'));
            return;
        }
        const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
        req.onupgradeneeded = function(event) {
            const db = event.target.result;
            if (!db.objectStoreNames.contains('sync-outbox')) {
                db.createObjectStore('sync-outbox', { autoIncrement: true });
            }
            if (!db.objectStoreNames.contains('api-cache')) {
                db.createObjectStore('api-cache', { keyPath: 'key' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
    });
}
// Warm up DB immediately
openOfflineDB().catch(() => {});

function isLocalHostOrLan() {
    try {
        const h = (window.location.hostname || '').toLowerCase();
        if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
        if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    } catch {}
    return false;
}
window.isLocalHostOrLan = isLocalHostOrLan;

let _offlineBannerShown = false;
let _offlineModeActive = false;
window._offlineModeActive = false;

function _getWorkspaceKey() {
    return (typeof currentWorkspace !== 'undefined' && currentWorkspace)
        ? currentWorkspace
        : (localStorage.getItem('app_workspace') || 'lab');
}

function _normalizeEndpoint(endpoint) {
    try {
        if (typeof endpoint !== 'string') return String(endpoint || '');
        if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
            const u = new URL(endpoint);
            return u.pathname + u.search;
        }
        return endpoint;
    } catch {
        return String(endpoint || '');
    }
}

async function offlineCachePut(endpoint, data, status = 200) {
    try {
        const ep = _normalizeEndpoint(endpoint);
        if (!ep.startsWith('/api/')) return;
        if (ep.includes('/snapshot') || ep.includes('/stream') || ep.includes('/export') || ep.includes('/pdf')) return;
        const db = await openOfflineDB();
        const key = `${_getWorkspaceKey()}:${ep}`;
        await new Promise((resolve, reject) => {
            const tx = db.transaction('api-cache', 'readwrite');
            tx.objectStore('api-cache').put({ key, endpoint: ep, data, status, cachedAt: Date.now() });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    } catch {}
}
window.offlineCachePut = offlineCachePut;

async function offlineCacheGet(endpoint) {
    try {
        const ep = _normalizeEndpoint(endpoint);
        const db = await openOfflineDB();
        const ws = _getWorkspaceKey();
        const exactKey = `${ws}:${ep}`;
        const readOne = (k) => new Promise((resolve) => {
            const tx = db.transaction('api-cache', 'readonly');
            const req = tx.objectStore('api-cache').get(k);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
        });
        let hit = await readOne(exactKey);
        if (!hit && ep.includes('?')) {
            hit = await readOne(`${ws}:${ep.split('?')[0]}`);
        }
        return hit;
    } catch {
        return null;
    }
}
window.offlineCacheGet = offlineCacheGet;

async function getOfflineQueueCount() {
    try {
        const db = await openOfflineDB();
        return await new Promise((resolve) => {
            const tx = db.transaction('sync-outbox', 'readonly');
            const req = tx.objectStore('sync-outbox').count();
            req.onsuccess = () => resolve(Number(req.result || 0));
            req.onerror = () => resolve(0);
        });
    } catch {
        return 0;
    }
}
window.getOfflineQueueCount = getOfflineQueueCount;

async function updateOfflineStatusIndicator(forceOffline = null, syncing = false) {
    const pill = document.getElementById('topbar-offline-pill');
    const isOff = forceOffline !== null ? Boolean(forceOffline) : (_offlineModeActive || !navigator.onLine);
    const queued = await getOfflineQueueCount();
    let suspendedLocal = 0;
    try {
        const arr = JSON.parse(localStorage.getItem('lab_offline_suspended_reports') || '[]');
        if (Array.isArray(arr)) suspendedLocal = arr.length;
    } catch {}

    if (!pill) return;
    if (syncing) {
        pill.style.display = 'inline-flex';
        pill.classList.remove('is-offline');
        pill.classList.add('is-syncing');
        pill.textContent = t('offline_syncing_badge', '🔄 Syncing offline changes... ▾');
        pill.title = t('offline_pill_click_hint', 'Click to inspect pending offline processes & suspended reports');
        if (typeof renderPendingSyncModalBody === 'function') renderPendingSyncModalBody();
        return;
    }
    if (isOff) {
        pill.style.display = 'inline-flex';
        pill.classList.add('is-offline');
        pill.classList.remove('is-syncing');
        const extra = [];
        if (queued > 0) extra.push(`${queued} pending sync`);
        if (suspendedLocal > 0) extra.push(`${suspendedLocal} suspended`);
        pill.textContent = extra.length
            ? `🟡 Offline · ${extra.join(' · ')} ▾`
            : `${t('offline_working_locally', '🟡 Offline · Working Locally')} ▾`;
        pill.title = t('offline_pill_click_hint', 'Click to inspect pending offline processes & suspended reports');
    } else if (queued > 0 || suspendedLocal > 0) {
        pill.style.display = 'inline-flex';
        pill.classList.remove('is-offline');
        pill.classList.add('is-syncing');
        const parts = [];
        if (queued > 0) parts.push(`${queued} pending sync`);
        if (suspendedLocal > 0) parts.push(`${suspendedLocal} WA suspended`);
        pill.textContent = `🔄 ${parts.join(' · ')} ▾`;
        pill.title = t('offline_pill_click_hint', 'Click to inspect pending offline processes & suspended reports');
    } else {
        pill.style.display = 'none';
        pill.classList.remove('is-offline', 'is-syncing');
    }
    if (typeof renderPendingSyncModalBody === 'function') renderPendingSyncModalBody();
}
window.updateOfflineStatusIndicator = updateOfflineStatusIndicator;

async function getOfflineQueueEntries() {
    try {
        const db = await openOfflineDB();
        return await new Promise((resolve) => {
            const tx = db.transaction('sync-outbox', 'readonly');
            const store = tx.objectStore('sync-outbox');
            const rItems = store.getAll();
            const rKeys = store.getAllKeys();
            let items = null;
            let keys = null;
            rItems.onsuccess = () => {
                items = rItems.result || [];
                if (keys !== null) resolve(items.map((item, idx) => Object.assign({ _key: keys[idx] }, item)));
            };
            rKeys.onsuccess = () => {
                keys = rKeys.result || [];
                if (items !== null) resolve(items.map((item, idx) => Object.assign({ _key: keys[idx] }, item)));
            };
            tx.onerror = () => resolve([]);
        });
    } catch {
        return [];
    }
}
window.getOfflineQueueEntries = getOfflineQueueEntries;

async function removeOfflineQueueEntry(key) {
    try {
        const db = await openOfflineDB();
        await new Promise((resolve) => {
            const tx = db.transaction('sync-outbox', 'readwrite');
            tx.objectStore('sync-outbox').delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
        await updateOfflineStatusIndicator();
        await renderPendingSyncModalBody();
    } catch {}
}
window.removeOfflineQueueEntry = removeOfflineQueueEntry;

function describeOfflineQueueEntry(entry) {
    const url = String(entry.url || '');
    const base = url.split('?')[0];
    const method = String(entry.method || 'POST').toUpperCase();
    const b = entry.body && typeof entry.body === 'object' ? entry.body : {};

    if (method === 'POST' && base === '/api/transactions') {
        const tests = Array.isArray(b.tests) ? b.tests.join(', ') : '';
        return {
            icon: '🧪',
            title: 'New Test Order & Payment',
            detail: `${b.patient_name || 'Patient'}${tests ? ` · Tests: ${tests}` : ''}${b.final_payment != null ? ` · Total: ${Number(b.final_payment).toFixed(2)} EGP` : ''}`,
        };
    }
    if (method === 'POST' && base === '/api/clients') {
        const fullName = `${b.first_name || ''} ${b.last_name || ''}`.trim() || b.name || 'New Patient';
        return {
            icon: '👤',
            title: 'Register New Patient',
            detail: `${fullName}${b.phone ? ` · ${b.phone}` : ''}`,
        };
    }
    if (method === 'PUT' && /^\/api\/clients\//.test(base)) {
        const fullName = `${b.first_name || ''} ${b.last_name || ''}`.trim() || b.name || base;
        return { icon: '✏️', title: 'Update Patient Record', detail: fullName };
    }
    if (method === 'PUT' && /^\/api\/visits\/.+\/collect$/.test(base)) {
        const vid = decodeURIComponent(base.replace(/^\/api\/visits\//, '').replace(/\/collect$/, ''));
        return { icon: '🧫', title: 'Collect Sample', detail: `Visit #${vid}` };
    }
    if (method === 'POST' && /^\/api\/visits\/.+\/results$/.test(base)) {
        const count = Array.isArray(b.results) ? b.results.length : 0;
        const who = b._patient_name || `Visit #${base.split('/')[3]}`;
        return {
            icon: '🧪',
            title: 'Save Lab Results (Auto-Send on Reconnect)',
            detail: `${who}${b._visit_code ? ` (${b._visit_code})` : ''} · ${count} parameter(s) entered`,
        };
    }
    if (method === 'POST' && base === '/api/visits/approve') {
        const cnt = Array.isArray(b.visit_ids) ? b.visit_ids.length : 1;
        return { icon: '✅', title: 'Approve Lab Results', detail: `${cnt} visit(s) approved — WhatsApp delivery suspended until online` };
    }
    if (method === 'DELETE' && /^\/api\/visits\//.test(base)) {
        return { icon: '🗑️', title: 'Delete Visit / Order', detail: `Visit ID ${base.split('/').pop()}` };
    }
    if ((method === 'POST' || method === 'PUT') && /^\/api\/transactions\/.+\/payment$/.test(base)) {
        const amt = b.amount ?? b.amount_paid ?? b.payment_amount ?? '';
        return { icon: '💳', title: 'Complete Partial Payment', detail: `Transaction #${base.split('/')[3]}${amt !== '' ? ` · ${amt} EGP` : ''}` };
    }
    if (method === 'POST' && base === '/api/physicians') {
        return { icon: '🩺', title: 'Add Physician', detail: `${b.name || 'Physician'}${b.specialty ? ` (${b.specialty})` : ''}` };
    }
    if (method === 'POST' && base === '/api/lab-tests') {
        return { icon: '🧬', title: 'Add Lab Test', detail: `${b.name || 'Test'}${b.price != null ? ` · ${b.price} EGP` : ''}` };
    }
    if (method === 'POST' && (base === '/api/warehouse' || base === '/api/warehouse/items')) {
        return { icon: '📦', title: 'Add Warehouse Item', detail: b.name || 'Warehouse item' };
    }
    if (method === 'POST' && base === '/api/hr/employees') {
        return { icon: '👥', title: 'Add Employee', detail: b.name || 'Employee' };
    }
    if (base.startsWith('/api/lab/settings') || base.startsWith('/api/biometric') || base.startsWith('/api/cameras')) {
        return { icon: '⚙️', title: 'Save System Settings', detail: `${method} ${base}` };
    }
    return {
        icon: '📝',
        title: `${method} ${base.replace(/^\/api\//, '')}`,
        detail: b.name || b.patient_name || b.transaction_id || 'Queued change',
    };
}

function _escapeSyncHtml(s) {
    return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

async function renderPendingSyncModalBody() {
    const modal = document.getElementById('pending-sync-modal');
    if (!modal || modal.style.display === 'none') return;

    const statusBadge = document.getElementById('pending-sync-status-badge');
    const outboxList = document.getElementById('pending-sync-outbox-list');
    const suspendedList = document.getElementById('pending-sync-suspended-list');
    const syncNowBtn = document.getElementById('pending-sync-now-btn');

    const isOff = _offlineModeActive || !navigator.onLine;
    if (statusBadge) {
        if (_syncInProgress || window._suspendedResendingActive) {
            statusBadge.className = 'pill info';
            statusBadge.innerHTML = `<span class="sending-dots" style="padding:2px 8px; border:none; background:transparent;"><span class="dot"></span><span class="dot"></span><span class="dot"></span> Syncing & Resending...</span>`;
        } else if (isOff) {
            statusBadge.className = 'pill warn';
            statusBadge.textContent = '🟡 Offline — Working Locally from Cache';
        } else {
            statusBadge.className = 'pill ok';
            statusBadge.textContent = '🟢 Online';
        }
    }

    const entries = await getOfflineQueueEntries();
    if (outboxList) {
        if (entries.length === 0) {
            outboxList.innerHTML = `<div style="padding:14px; text-align:center; color:var(--muted); font-size:13px; border:1px dashed var(--border); border-radius:10px;">✓ All lab actions are synced with the server.</div>`;
        } else {
            outboxList.innerHTML = entries.map((entry, idx) => {
                const desc = describeOfflineQueueEntry(entry);
                const ts = entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString([], { hour12: false }) : '';
                return `
                    <div class="pending-sync-item">
                        <div style="display:flex; align-items:flex-start; gap:10px; min-width:0;">
                            <span style="font-size:18px; line-height:1.2;">${desc.icon}</span>
                            <div style="min-width:0;">
                                <div style="font-weight:700; font-size:13px; color:var(--text);">
                                    #${idx + 1} · ${_escapeSyncHtml(desc.title)}
                                </div>
                                <div style="font-size:12px; color:var(--muted); margin-top:2px; word-break:break-word;">
                                    ${_escapeSyncHtml(desc.detail)}
                                </div>
                                <div style="font-size:11px; color:var(--muted); opacity:0.8; margin-top:3px; font-family:monospace;">
                                    ${_escapeSyncHtml(entry.method)} ${_escapeSyncHtml(entry.url)} ${ts ? `· ${ts}` : ''}
                                </div>
                            </div>
                        </div>
                        <button type="button" class="btn ghost" style="padding:4px 8px; font-size:11px; color:var(--danger); flex-shrink:0;" onclick="removeOfflineQueueEntry(${Number(entry._key)})" title="Discard queued item">🗑️</button>
                    </div>
                `;
            }).join('');
        }
    }

    let localSuspended = [];
    try {
        const parsed = JSON.parse(localStorage.getItem('lab_offline_suspended_reports') || '[]');
        if (Array.isArray(parsed)) localSuspended = parsed;
    } catch {}
    if (suspendedList) {
        if (localSuspended.length === 0) {
            suspendedList.innerHTML = `<div style="padding:12px; text-align:center; color:var(--muted); font-size:12.5px; border:1px dashed var(--border); border-radius:10px;">✓ No locally queued suspended WhatsApp reports.</div>`;
        } else {
            suspendedList.innerHTML = localSuspended.map((item) => {
                const p = item.payload || {};
                const resending = Boolean(window._suspendedResendingActive);
                return `
                    <div class="pending-sync-item ${resending ? 'suspended-resending-row' : ''}">
                        <div style="min-width:0;">
                            <div style="font-weight:700; font-size:13px; color:var(--text);">
                                🚩 ${_escapeSyncHtml(p.patient_name || `Visit #${p.visit_id || '—'}`)}
                            </div>
                            <div style="font-size:12px; color:var(--muted); margin-top:2px;">
                                Phone: ${_escapeSyncHtml(p.phone || 'N/A')} · Queued: ${item.queuedAt ? new Date(item.queuedAt).toLocaleTimeString([], { hour12: false }) : ''}
                            </div>
                        </div>
                        ${resending
                            ? `<span class="sending-dots"><span class="dot"></span><span class="dot"></span><span class="dot"></span> Resending...</span>`
                            : `<span class="pill warn" style="font-size:11px; flex-shrink:0;">⏳ Waiting for Internet</span>`}
                    </div>
                `;
            }).join('');
        }
    }

    if (syncNowBtn) {
        syncNowBtn.disabled = _syncInProgress || (entries.length === 0 && localSuspended.length === 0);
    }
}
window.renderPendingSyncModalBody = renderPendingSyncModalBody;

async function openPendingSyncModal() {
    const modal = document.getElementById('pending-sync-modal');
    if (!modal) return;
    modal.style.display = 'block';
    await renderPendingSyncModalBody();
}
window.openPendingSyncModal = openPendingSyncModal;

function closePendingSyncModal() {
    const modal = document.getElementById('pending-sync-modal');
    if (modal) modal.style.display = 'none';
}
window.closePendingSyncModal = closePendingSyncModal;

async function triggerManualOfflineSync() {
    if (!navigator.onLine && !isLocalHostOrLan()) {
        showAlert(t('still_offline_sync', 'Still offline — queued processes will sync automatically the moment internet returns.'), 'warn');
        return;
    }
    await runReconnectSyncPipeline(true);
    await renderPendingSyncModalBody();
}
window.triggerManualOfflineSync = triggerManualOfflineSync;

function markOfflineState(isOffline) {
    const prev = _offlineModeActive;
    _offlineModeActive = Boolean(isOffline);
    window._offlineModeActive = _offlineModeActive;
    if (isOffline && !prev && !_offlineBannerShown) {
        _offlineBannerShown = true;
        if (typeof showAlert === 'function') {
            showAlert(
                t('offline_mode_banner', 'Offline mode active — working locally from cache. Changes will auto-sync and WhatsApp reports will suspend until internet returns.'),
                'info'
            );
        }
    }
    if (!isOffline) {
        _offlineBannerShown = false;
    }
    updateOfflineStatusIndicator(_offlineModeActive, false);
}
window.markOfflineState = markOfflineState;

window.addEventListener('offline', () => {
    if (!isLocalHostOrLan()) {
        markOfflineState(true);
    } else {
        updateOfflineStatusIndicator(false, false);
    }
});

let systemPolicies = {
    forceLogoutTime: '',
    loginResumeTime: '',
    idleLogoutMs: 0
};
let isLoggingOut = false;

// Function triggered by the new "Save Policies" button
function validateSessionPolicyTimes(logoutTime, resumeTime) {
    const logoutVal = (logoutTime || '').trim();
    const resumeVal = (resumeTime || '').trim();

    // Both blank = scheduled logout disabled (valid)
    if (!logoutVal && !resumeVal) {
        return { valid: true, summary: '' };
    }
    if (logoutVal && !resumeVal) {
        return {
            valid: false,
            error: t('hr_policy_resume_required', 'Please set "Login Allowed Again From" before saving a Daily Logout Time.'),
        };
    }
    if (!logoutVal && resumeVal) {
        return {
            valid: false,
            error: t('hr_policy_logout_required', 'Please set "Daily Logout Time" as well, or clear both times to disable.'),
        };
    }

    const parseTime = (val) => {
        const s = val.trim().toUpperCase();
        const m12 = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
        if (m12) {
            let h = parseInt(m12[1], 10);
            const min = parseInt(m12[2], 10);
            const mer = m12[3];
            if (h < 1 || h > 12 || min < 0 || min > 59) return null;
            if (mer === 'AM') h = h === 12 ? 0 : h;
            else h = h === 12 ? 12 : h + 12;
            return { mins: h * 60 + min, norm: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` };
        }
        const m24 = s.match(/^(\d{1,2}):(\d{2})$/);
        if (m24) {
            const h = parseInt(m24[1], 10);
            const min = parseInt(m24[2], 10);
            if (h < 0 || h > 23 || min < 0 || min > 59) return null;
            return { mins: h * 60 + min, norm: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` };
        }
        return null;
    };

    const parsedLogout = parseTime(logoutVal);
    const parsedResume = parseTime(resumeVal);
    if (!parsedLogout || !parsedResume) {
        return {
            valid: false,
            error: t('hr_policy_invalid_format', 'Use valid HH:MM or hh:mm AM/PM format (e.g. 22:00 / 10:00PM).'),
        };
    }

    const lockoutMins = (parsedResume.mins - parsedLogout.mins + 1440) % 1440;
    if (lockoutMins === 0) {
        return {
            valid: false,
            error: t('hr_policy_same_time', 'Daily Logout Time and Login Allowed Again From cannot be the same time.'),
        };
    }
    if (lockoutMins < 15) {
        return {
            valid: false,
            error: t('hr_policy_too_short', 'Lockout window is too short (minimum 15 minutes). Choose a reasonable Login Allowed time.'),
        };
    }
    if (lockoutMins > 20 * 60) {
        return {
            valid: false,
            error: t('hr_policy_too_long', 'Lockout window exceeds 20 hours (would block staff almost all day). Choose a reasonable Login Allowed time.'),
        };
    }

    const hrs = Math.floor(lockoutMins / 60);
    const mins = lockoutMins % 60;
    const durationText = mins ? `${hrs}h ${mins}m` : `${hrs}h`;
    return {
        valid: true,
        summary: `Lockout window: ${parsedLogout.norm} → ${parsedResume.norm} (${durationText})`,
    };
}

function updateSessionPolicyValidation() {
    const logoutEl = document.getElementById('hr-force-logout-time');
    const resumeEl = document.getElementById('hr-login-resume-time');
    const msgEl = document.getElementById('hr-policy-validation-msg');
    const saveBtn = document.getElementById('hr-save-policies-btn');
    if (!logoutEl || !resumeEl) return { valid: true };

    const check = validateSessionPolicyTimes(logoutEl.value, resumeEl.value);
    if (saveBtn) {
        saveBtn.disabled = !check.valid;
        saveBtn.style.opacity = check.valid ? '1' : '0.5';
        saveBtn.style.cursor = check.valid ? 'pointer' : 'not-allowed';
    }
    if (msgEl) {
        if (!check.valid) {
            msgEl.style.display = 'block';
            msgEl.style.color = 'var(--danger)';
            msgEl.textContent = `⚠️ ${check.error}`;
        } else if (check.summary) {
            msgEl.style.display = 'block';
            msgEl.style.color = 'var(--ok)';
            msgEl.textContent = `✅ ${check.summary}`;
        } else {
            msgEl.style.display = 'none';
            msgEl.textContent = '';
        }
    }
    return check;
}

async function saveSessionPolicies() {
    const logoutTime = (document.getElementById('hr-force-logout-time')?.value || '').trim();
    const resumeTime = (document.getElementById('hr-login-resume-time')?.value || '').trim();
    const check = updateSessionPolicyValidation();
    if (!check.valid) {
        showAlert(check.error, 'error');
        return;
    }

    const payload = {
        force_logout_time: logoutTime,
        login_resume_time: resumeTime,
        idle_logout_timeout: document.getElementById('hr-idle-logout-timeout').value
    };
    
    try {
        const response = await apiFetch('/api/lab/settings', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        
        if (response.ok) {
            showAlert(t('hr_policies_saved', 'Security policies updated successfully!'), 'success');
            applyGlobalSettings(); // Reloads settings into memory
        } else {
            const errBody = await response.json().catch(() => ({}));
            showAlert(errBody.error || t('hr_policies_save_failed', 'Failed to save policies.'), 'error');
        }
    } catch (error) {
        showAlert(t('hr_policies_save_failed', 'Failed to save policies.'), 'error');
    }
}

function saveToOfflineQueue(url, method, payload, meta = {}) {
    return openOfflineDB().then((db) => {
        return new Promise((resolve, reject) => {
            const tx = db.transaction('sync-outbox', 'readwrite');
            const store = tx.objectStore('sync-outbox');
            store.add({
                url: _normalizeEndpoint(url),
                method: (method || 'POST').toUpperCase(),
                body: payload,
                tempId: meta && meta.tempId ? meta.tempId : null,
                workspace: _getWorkspaceKey(),
                timestamp: Date.now(),
            });
            tx.oncomplete = () => {
                updateOfflineStatusIndicator(true, false);
                resolve();
            };
            tx.onerror = () => reject(tx.error);
        });
    });
}
window.saveToOfflineQueue = saveToOfflineQueue;

document.addEventListener('DOMContentLoaded', () => {
    const sidebar = document.getElementById('sidebar');
    const mainContent = document.querySelector('.main');
    const mobileMenuBtn = document.getElementById('mobile-menu-btn');

    // Close sidebar when tapping the main content area
    mainContent.addEventListener('click', (e) => {
        // Only close if it's currently open
        if (sidebar.classList.contains('open')) {
            sidebar.classList.remove('open');
        }
    });

    // Ensure the hamburger button doesn't trigger the "close" event immediately
    if (mobileMenuBtn) {
        mobileMenuBtn.addEventListener('click', (e) => {
            e.stopPropagation(); // Stop the event from bubbling up to mainContent
            sidebar.classList.toggle('open');
        });
    }
});

async function initializeTopbar() {
    try {
        const response = await apiFetch('/api/check-admin');
        const data = await response.json();
        
        const workspaceSelector = document.getElementById('workspace-selector');
        // Workspace dropdown is intentionally hidden for now
        if (workspaceSelector) {
            workspaceSelector.style.display = 'none';
        }
    } catch (error) {
        console.error("Error checking admin status:", error);
        addNotification(t('generic_error_colon', 'Error: {msg}', {msg: error}), 'danger');
    }
}

// Add this to your DOMContentLoaded
document.addEventListener('DOMContentLoaded', () => {
    initializeTopbar();
    applyGlobalSettings();
});
// Every timestamp arriving from the API is already Africa/Cairo local time — the backend
// converts before serializing (see src/utils/timezone.py) and stamps booking/transaction/
// warehouse timestamps in Cairo time at creation, never trusting the client's own clock. So
// this only reformats the string for display: it deliberately never builds a Date object or
// does any timezone math of its own, meaning display is correct regardless of the viewing
// browser's own clock/timezone (unlike the old approach of re-parsing as UTC and converting
// to the browser's local time, which double-shifted values that were already Cairo-local).
// "YYYY-MM-DD" for a given instant (default: right now) as it reads in Africa/Cairo local
// time — used to compute "today"/"this month"/"this year" boundaries so they agree with the
// server-stamped Cairo-local date/date_time strings (see formatCairoDateTime above),
// regardless of the viewing browser's own OS timezone (Intl's timeZone option ignores that
// entirely, unlike toISOString(), which is always UTC, or getFullYear()/getDate(), which are
// always the browser's local timezone).
function cairoDateStr(date = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(date);
}

function formatCairoDateTime(value, includeSeconds = true) {
    if (!value || value === 'N/A') return 'N/A';
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!match) return String(value); // not a recognized server timestamp shape — show as-is
    const [, year, month, day, hour, minute, second] = match;
    const datePart = `${day}/${month}/${year}`;
    if (hour === undefined) return datePart; // date-only value (e.g. a chart label with no time)
    const timePart = includeSeconds && second ? `${hour}:${minute}:${second}` : `${hour}:${minute}`;
    return `${datePart} ${timePart}`;
}

// isDateInRange() (Dashboard's old 'total' drill-down date filter) migrated to React — see
// frontend-lab/src/islands/DashboardTab/DashboardTab.tsx's own copy of the same helper.

// renderPaginationControls() (Prev/Next + numbered page buttons) migrated to React — see
// frontend-lab/src/lib/PaginationControls.tsx, an exact port used by every paginated React
// island. Test Results and then Transaction History were its last two vanilla callers.

// 1. Fetch the JSON file from your static folder
async function loadTranslations() {
    try {
        // Adjust this path if your Flask static folder is configured differently
        const response = await fetch('/static/translations.json'); 
        if (!response.ok) throw new Error("Could not load translations file.");
        
        translations = await response.json();
        
        // Ensure the dropdown matches the saved preference
        const langSelector = document.getElementById('language-selector');
        if (langSelector) langSelector.value = currentLang;
        
        // Apply translations immediately on load
        applyTranslations(currentLang);
    } catch (error) {
        console.error("Translation Error:", error);
        
    }
}

// 2. Handle the Dropdown Change
function changeLanguage(lang) {
    currentLang = lang;
    localStorage.setItem('app_lang', lang); // Save preference
    applyTranslations(lang);
    try {
        window.dispatchEvent(new CustomEvent('lab:language-changed', { detail: { lang } }));
    } catch {}
}

// 3. The Engine: Swap the text in the DOM
function applyTranslations(lang) {
    if (!translations[lang]) {
        if (typeof window.applyArabicUiTranslations === 'function') {
            window.applyArabicUiTranslations(lang);
        }
        return;
    }

    // Set Right-to-Left for Arabic, Left-to-Right for English
    document.body.dir = lang === 'AR' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang === 'AR' ? 'ar' : 'en';

    // Optional: Add a CSS class to body if you need to adjust specific fonts for Arabic
    if (lang === 'AR') {
        document.body.classList.add('arabic-layout');
    } else {
        document.body.classList.remove('arabic-layout');
    }

    // Find all elements with the data-i18n attribute
    const elements = document.querySelectorAll('[data-i18n]');
    
    elements.forEach(el => {
        // e.g., "sidebar.dashboard" becomes ["sidebar", "dashboard"]
        const keys = el.getAttribute('data-i18n').split('.'); 
        let value = translations[lang];

        // Drill down into the JSON object
        keys.forEach(k => {
            if (value) value = value[k];
        });

        // If a translation exists, apply it
        if (value) {
            // Check if it's an input field (we need to change the placeholder, not textContent)
            if (el.tagName === 'INPUT' && el.hasAttribute('placeholder')) {
                el.placeholder = value;
            } else {
                el.textContent = value;
            }
        }
    });

    if (typeof window.applyArabicUiTranslations === 'function') {
        window.applyArabicUiTranslations(lang);
    }
}

// --- Dynamic (runtime-composed) string translations — toast/alert/confirm messages built
// in JS rather than sitting in the DOM already, so data-i18n (which only rewrites elements
// already present in the page) can't reach them. Looks up
// translations[currentLang].alerts[key]; {name}-style placeholders in the template are
// substituted from `vars`. Falls back to `fallback` (the original English text) if the key
// or the whole translations file isn't loaded yet, so a bad/missing key degrades to English
// instead of showing "undefined".
function t(key, fallback, vars) {
    let template = translations && translations[currentLang] && translations[currentLang].alerts
        ? translations[currentLang].alerts[key]
        : undefined;
    if (template === undefined || template === null) template = fallback;
    if (vars) {
        Object.keys(vars).forEach(k => {
            template = template.split(`{${k}}`).join(vars[k]);
        });
    }
    return template;
}

function initializeWorkspaceDropdown() {
    const selector = document.getElementById('workspace-selector');
    if (selector) {
        selector.value = currentWorkspace;
    }
}

async function changeWorkspace() {
    const selector = document.getElementById('workspace-selector');
    currentWorkspace = selector.value;
    localStorage.setItem('app_workspace', currentWorkspace);
    
    // Update the backend session workspace
    try {
        const response = await apiFetch('/api/auth/update_workspace', {
            method: 'POST',
            body: JSON.stringify({ workspace: currentWorkspace })
        });
        
        if (response.ok) {
            // Full page reload to serve the correct HTML shell from the backend
            window.location.reload();
        } else {
            showAlert(t('workspace_update_failed', 'Failed to update workspace on server.'), 'danger');
        }
    } catch (error) {
        console.error('Error updating workspace:', error);
        showAlert(t('workspace_switch_error', 'An error occurred while switching workspaces.'), 'danger');
    }
}


async function runReconnectSyncPipeline(force = false) {
    window._suspendedResendingActive = true;
    window.dispatchEvent(new CustomEvent('lab:suspended-retrying-start'));
    if (typeof renderPendingSyncModalBody === 'function') renderPendingSyncModalBody();

    try {
        await syncOfflineData(force);
    } catch {}
    try {
        if (typeof flushSuspendedReportsOnOnline === 'function') {
            await flushSuspendedReportsOnOnline();
        }
    } catch {} finally {
        window._suspendedResendingActive = false;
        window.dispatchEvent(new CustomEvent('lab:suspended-retrying-done'));
        updateOfflineStatusIndicator(false, false);
        if (typeof renderPendingSyncModalBody === 'function') renderPendingSyncModalBody();
    }
}
window.runReconnectSyncPipeline = runReconnectSyncPipeline;

window.addEventListener('online', () => {
    markOfflineState(false);
    runReconnectSyncPipeline(false);
});

function _replaceTempIdsInValue(val, idMap) {
    if (!idMap || idMap.size === 0 || val === null || val === undefined) return val;
    if (typeof val === 'number') {
        return idMap.has(val) ? idMap.get(val) : val;
    }
    if (typeof val === 'string') {
        let out = val;
        for (const [tmp, real] of idMap.entries()) {
            out = out.split(String(tmp)).join(String(real));
        }
        return out;
    }
    if (Array.isArray(val)) return val.map((item) => _replaceTempIdsInValue(item, idMap));
    if (typeof val === 'object') {
        const clone = {};
        for (const k of Object.keys(val)) {
            clone[k] = _replaceTempIdsInValue(val[k], idMap);
        }
        return clone;
    }
    return val;
}

function _broadcastAllIslandRefreshes() {
    [
        'lab:refresh-dashboard',
        'lab:refresh-clients',
        'lab:refresh-test-results',
        'lab:refresh-reports',
        'lab:refresh-transactions',
        'lab:refresh-payments',
        'lab:refresh-financial',
        'lab:refresh-physicians',
        'lab:refresh-test-list',
        'lab:refresh-warehouse',
        'lab:refresh-hr',
        'lab:refresh-security',
        'lab:refresh-whatsapp',
    ].forEach((evt) => {
        if (evt === 'lab:refresh-dashboard' && window.__deferDashboardCounterRefresh) return;
        try { window.dispatchEvent(new CustomEvent(evt)); } catch {}
    });
}

let _syncInProgress = false;
async function syncOfflineData(force = false) {
    if (_syncInProgress) return;
    if (!force && !navigator.onLine && !isLocalHostOrLan()) return;
    const pendingCount = await getOfflineQueueCount();
    if (pendingCount === 0) {
        updateOfflineStatusIndicator(false, false);
        return;
    }

    _syncInProgress = true;
    updateOfflineStatusIndicator(false, true);
    if (!force) {
        showAlert(t('internet_restored', 'Internet restored! Syncing data in background...'), 'info');
        // Give routing a moment to stabilize after reconnect
        await new Promise(resolve => setTimeout(resolve, 1200));
    }

    try {
        const db = await openOfflineDB();
        const { items, keys } = await new Promise((resolve, reject) => {
            const tx = db.transaction('sync-outbox', 'readonly');
            const store = tx.objectStore('sync-outbox');
            const rItems = store.getAll();
            const rKeys = store.getAllKeys();
            let gotItems = null;
            let gotKeys = null;
            rItems.onsuccess = () => { gotItems = rItems.result || []; if (gotKeys !== null) resolve({ items: gotItems, keys: gotKeys }); };
            rKeys.onsuccess = () => { gotKeys = rKeys.result || []; if (gotItems !== null) resolve({ items: gotItems, keys: gotKeys }); };
            tx.onerror = () => reject(tx.error);
        });

        let successCount = 0;
        const tempIdMap = new Map();

        for (let i = 0; i < items.length; i++) {
            const entry = items[i];
            const key = keys[i];
            try {
                const resolvedUrl = _replaceTempIdsInValue(entry.url, tempIdMap);
                const resolvedBody = entry.body !== null && entry.body !== undefined
                    ? _replaceTempIdsInValue(entry.body, tempIdMap)
                    : null;

                const fetchOpts = {
                    method: entry.method || 'POST',
                    credentials: 'include',
                    headers: {
                        'X-App-Mode': entry.workspace || _getWorkspaceKey(),
                    },
                };
                if (resolvedBody !== null && entry.method !== 'GET' && entry.method !== 'HEAD') {
                    fetchOpts.headers['Content-Type'] = 'application/json';
                    fetchOpts.body = JSON.stringify(resolvedBody);
                }

                const response = await fetch(resolvedUrl, fetchOpts);
                if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 429)) {
                    // Capture real server ID so dependent queued operations remap cleanly
                    let respData = null;
                    if (response.ok) {
                        try { respData = await response.clone().json(); } catch {}
                    }
                    if (response.ok && entry.tempId && respData) {
                        const realId = respData?.id ?? respData?.client?.id ?? respData?.visit?.id ?? respData?.visit_id ?? respData?.physician?.id ?? respData?.test?.id ?? respData?.item?.id ?? respData?.camera?.id;
                        if (realId !== undefined && realId !== null) {
                            tempIdMap.set(entry.tempId, realId);
                        }
                    }
                    // If this synced item was an offline-entered Lab Results submission that completed
                    // the visit and has messaging enabled, automatically deliver the patient's report now!
                    if (
                        response.ok &&
                        respData &&
                        /^\/api\/visits\/.+\/results$/.test(resolvedUrl.split('?')[0]) &&
                        respData.is_complete &&
                        respData.messaging &&
                        respData.messaging.enabled &&
                        respData.report_url &&
                        typeof sendResultsReadyMessage === 'function'
                    ) {
                        try {
                            await sendResultsReadyMessage({
                                visitId: respData.messaging.visit_db_id,
                                phone: respData.messaging.phone,
                                patientName: respData.messaging.patient_name,
                                patientId: respData.messaging.patient_id,
                                reportUrls: [respData.report_url],
                                method: respData.messaging.method,
                                publicBaseUrl: respData.messaging.public_base_url,
                                messageTemplate: respData.messaging.message_template,
                                labName: respData.messaging.lab_name,
                                labPhone: respData.messaging.lab_phone,
                            });
                        } catch (msgErr) {
                            console.warn('Auto-send after synced results failed (handled by messaging retry queue):', msgErr);
                        }
                    }
                    await new Promise((resolve) => {
                        const delTx = db.transaction('sync-outbox', 'readwrite');
                        delTx.objectStore('sync-outbox').delete(key);
                        delTx.oncomplete = () => resolve();
                        delTx.onerror = () => resolve();
                    });
                    if (response.ok) successCount++;
                }
            } catch (err) {
                console.warn('Sync paused on offline item (will retry):', err);
                break;
            }
        }

        if (successCount > 0) {
            showAlert(t('offline_sync_success', 'Successfully synced {count} offline actions!', { count: successCount }), 'success');
            if (typeof loadInitialData === 'function') await loadInitialData();
            _broadcastAllIslandRefreshes();
        }
    } catch (err) {
        console.warn('Offline sync failed:', err);
    } finally {
        _syncInProgress = false;
        updateOfflineStatusIndicator(false, false);
    }
}

// Periodically retry pending offline outbox items so recovery works even if the browser misses an 'online' event
setInterval(async () => {
    if (_syncInProgress || typeof currentUser === 'undefined' || !currentUser) return;
    if (!navigator.onLine && !isLocalHostOrLan()) return;
    const queued = await getOfflineQueueCount();
    if (queued > 0) {
        syncOfflineData(true);
    }
}, 15000);

function _buildOfflineGetFallback(ep) {
    const base = ep.split('?')[0];
    if (base === '/api/notifications') {
        return { items: [], active_live_keys: [], offline: true };
    }
    if (base === '/api/whatsapp/suspended') {
        let localCount = 0;
        try {
            const arr = JSON.parse(localStorage.getItem('lab_offline_suspended_reports') || '[]');
            if (Array.isArray(arr)) localCount = arr.length;
        } catch {}
        return { count: localCount, items: [], retrying_visit_ids: [], offline: true };
    }
    if (base === '/api/auth/current_user' && typeof currentUser !== 'undefined' && currentUser) {
        return currentUser;
    }
    if (
        base.endsWith('/paged') ||
        base === '/api/activity-log' ||
        base === '/api/system-logs' ||
        base === '/api/visits/paged' ||
        base === '/api/transactions/paged'
    ) {
        return { items: [], total: 0, page: 1, per_page: 20, total_pages: 1, pages: 1, offline: true };
    }
    if (
        base === '/api/clients' ||
        base === '/api/visits' ||
        base === '/api/lab-tests' ||
        base === '/api/test-panels' ||
        base === '/api/test-results' ||
        base === '/api/physicians' ||
        base === '/api/transactions' ||
        base === '/api/warehouse/items' ||
        base === '/api/warehouse/bills' ||
        base === '/api/warehouse/work-orders' ||
        base === '/api/hr/employees' ||
        base === '/api/cameras' ||
        base === '/api/auth/users' ||
        base === '/api/auth/roles' ||
        base === '/api/auth/reset-requests'
    ) {
        return [];
    }
    return { offline: true, items: [], data: [] };
}

const OFFLINE_COLLECTED_LIKE = new Set([
    'collected',
    'partially_delivered',
    'awaiting_approval',
    'suspended_delivery',
    'finished_send_failed',
    'results_delivered_by_link',
]);

async function _queryCachedCollectionIfApplicable(ep) {
    if (!ep.includes('?')) return null;
    const [base, qs] = ep.split('?');
    const params = new URLSearchParams(qs);

    if (base === '/api/visits') {
        const cached = await offlineCacheGet('/api/visits');
        if (!cached || !Array.isArray(cached.data)) return null;
        let rows = cached.data.slice();

        const status = (params.get('status') || '').trim();
        const search = (params.get('search') || '').trim().toLowerCase();
        const dateFrom = (params.get('date_from') || '').trim();
        const dateTo = (params.get('date_to') || '').trim();
        const physician = (params.get('physician') || '').trim().toLowerCase();
        const test = (params.get('test') || '').trim().toLowerCase();

        if (status) {
            if (status === 'collected') {
                rows = rows.filter((v) => OFFLINE_COLLECTED_LIKE.has(v.status));
            } else if (status === 'results') {
                rows = rows.filter((v) => OFFLINE_COLLECTED_LIKE.has(v.status));
            } else {
                rows = rows.filter((v) => v.status === status);
            }
        }
        if (search) {
            rows = rows.filter((v) => {
                const hay = [
                    v.patient_name,
                    v.visit_id,
                    v.phone,
                    v.physician_name,
                    Array.isArray(v.tests) ? v.tests.join(' ') : '',
                    String(v.patient_id || ''),
                ].join(' ').toLowerCase();
                return hay.includes(search);
            });
        }
        if (dateFrom || dateTo) {
            rows = rows.filter((v) => {
                const raw = String(v.date || '');
                const d = raw.includes('T') ? raw.split('T')[0] : raw.split(' ')[0];
                if (!d) return false;
                if (dateFrom && d < dateFrom) return false;
                if (dateTo && d > dateTo) return false;
                return true;
            });
        }
        if (physician) {
            rows = rows.filter((v) => String(v.physician_name || '').toLowerCase() === physician);
        }
        if (test) {
            rows = rows.filter((v) => Array.isArray(v.tests) && v.tests.some((tName) => String(tName).toLowerCase() === test));
        }

        const sortDir = (params.get('sort') || 'desc').trim().toLowerCase();
        const visitSortKey = (v) => String(v.last_activity_at || v.date || '').replace('T', ' ');
        rows.sort((a, b) => {
            const cmp = visitSortKey(a).localeCompare(visitSortKey(b));
            if (cmp !== 0) return sortDir === 'asc' ? cmp : -cmp;
            return sortDir === 'asc' ? Number(a.id || 0) - Number(b.id || 0) : Number(b.id || 0) - Number(a.id || 0);
        });

        if (params.has('page')) {
            const page = Math.max(1, parseInt(params.get('page') || '1', 10) || 1);
            const perPage = Math.max(1, parseInt(params.get('per_page') || '100', 10) || 100);
            const total = rows.length;
            const totalPages = Math.max(1, Math.ceil(total / perPage));
            const start = (page - 1) * perPage;
            return {
                items: rows.slice(start, start + perPage),
                page,
                per_page: perPage,
                total,
                total_pages: totalPages,
                pages: totalPages,
                offline: true,
            };
        }
        return rows;
    }

    if (base === '/api/transactions') {
        const cached = await offlineCacheGet('/api/transactions');
        if (!cached || !Array.isArray(cached.data)) return null;
        let rows = cached.data.slice();

        const search = (params.get('search') || '').trim().toLowerCase();
        const dateFrom = (params.get('date_from') || '').trim();
        const dateTo = (params.get('date_to') || '').trim();
        const paymentStatus = (params.get('payment_status') || '').trim().toLowerCase();

        if (search) {
            rows = rows.filter((tr) => {
                const hay = [
                    tr.patient_name,
                    tr.transaction_id,
                    tr.patient_phone,
                    Array.isArray(tr.tests) ? tr.tests.join(' ') : '',
                ].join(' ').toLowerCase();
                return hay.includes(search);
            });
        }
        if (dateFrom || dateTo) {
            rows = rows.filter((tr) => {
                const raw = String(tr.date || '');
                const d = raw.includes('T') ? raw.split('T')[0] : raw.split(' ')[0];
                if (!d) return false;
                if (dateFrom && d < dateFrom) return false;
                if (dateTo && d > dateTo) return false;
                return true;
            });
        }
        if (paymentStatus === 'unpaid' || paymentStatus === 'partial') {
            rows = rows.filter((tr) => Number(tr.remaining_fees || 0) > 0);
        } else if (paymentStatus === 'paid') {
            rows = rows.filter((tr) => Number(tr.remaining_fees || 0) <= 0);
        }

        if (params.has('page')) {
            const page = Math.max(1, parseInt(params.get('page') || '1', 10) || 1);
            const perPage = Math.max(1, parseInt(params.get('per_page') || '50', 10) || 50);
            const total = rows.length;
            const totalPages = Math.max(1, Math.ceil(total / perPage));
            const start = (page - 1) * perPage;
            return {
                items: rows.slice(start, start + perPage),
                page,
                per_page: perPage,
                total,
                total_pages: totalPages,
                pages: totalPages,
                offline: true,
            };
        }
        return rows;
    }

    return null;
}

async function _applyOptimisticCacheUpdate(ep, method, payload, tempId) {
    const base = ep.split('?')[0];
    const body = payload && typeof payload === 'object' ? payload : {};
    try {
        if (method === 'POST') {
            // 1. New Test Order + Payment -> immediately create Visit (pending) + Transaction + update Client
            if (base === '/api/transactions') {
                const nowStr = body.date || new Date().toISOString().replace('T', ' ').slice(0, 19);
                const testsArr = Array.isArray(body.tests) ? body.tests : [];
                const visitRow = {
                    id: tempId,
                    visit_id: body.transaction_id || `OFFLINE-${Math.abs(tempId)}`,
                    patient_id: body.patient_id,
                    patient_name: body.patient_name || 'Patient',
                    date: nowStr,
                    tests: testsArr,
                    completed_tests: [],
                    status: 'pending',
                    phone: body.patient_phone || '',
                    physician_name: body.physician_name || 'Self',
                    offline_queued: true,
                };
                const cachedVisits = await offlineCacheGet('/api/visits');
                const curVisits = cachedVisits && Array.isArray(cachedVisits.data) ? cachedVisits.data : [];
                await offlineCachePut('/api/visits', [visitRow, ...curVisits], 200);

                const transRow = {
                    id: tempId,
                    transaction_id: visitRow.visit_id,
                    patient_id: body.patient_id,
                    patient_name: body.patient_name || 'Patient',
                    patient_phone: body.patient_phone || '',
                    date: nowStr,
                    tests: testsArr,
                    total_price: Number(body.total_price || 0),
                    discount_percentage: Number(body.discount_percentage || 0),
                    fraction_discount: Number(body.fraction_discount || 0),
                    payment_method: body.payment_method || 'Cash',
                    final_payment: Number(body.final_payment || 0),
                    amount_paid: Number(body.amount_paid != null ? body.amount_paid : (body.final_payment || 0)),
                    remaining_fees: Number(body.remaining_fees || 0),
                    offline_queued: true,
                };
                const cachedTrans = await offlineCacheGet('/api/transactions');
                const curTrans = cachedTrans && Array.isArray(cachedTrans.data) ? cachedTrans.data : [];
                await offlineCachePut('/api/transactions', [transRow, ...curTrans], 200);

                // Also update client record status in /api/clients cache
                const cachedClients = await offlineCacheGet('/api/clients');
                if (cachedClients && Array.isArray(cachedClients.data)) {
                    const updatedClients = cachedClients.data.map((c) =>
                        Number(c.id) === Number(body.patient_id)
                            ? Object.assign({}, c, { test_type: testsArr.join(', '), sample_status: 'pending' })
                            : c
                    );
                    await offlineCachePut('/api/clients', updatedClients, 200);
                }
                return;
            }

            // 2. Approve Results offline -> move visits to suspended_delivery & queue suspended WhatsApp indicator
            if (base === '/api/visits/approve') {
                const targetIds = new Set(Array.isArray(body.visit_ids) ? body.visit_ids.map(Number) : []);
                const cachedVisits = await offlineCacheGet('/api/visits');
                if (cachedVisits && Array.isArray(cachedVisits.data)) {
                    const updated = cachedVisits.data.map((v) => {
                        const match = targetIds.size > 0 ? targetIds.has(Number(v.id)) : v.status === 'awaiting_approval';
                        if (!match) return v;
                        return Object.assign({}, v, {
                            approval_status: 'approved',
                            status: 'suspended_delivery',
                            last_activity_at: nowStr,
                            has_newer_activity: Boolean(v.date && v.date !== nowStr),
                            offline_queued: true,
                        });
                    });
                    await offlineCachePut('/api/visits', updated, 200);
                }
                return;
            }

            // 2b. Save Lab Results offline -> update cached visit status & preserve entered values in cached schema
            const saveResMatch = base.match(/^\/api\/visits\/([^/]+)\/results$/);
            if (saveResMatch) {
                const targetVid = decodeURIComponent(saveResMatch[1]);
                const enteredList = Array.isArray(body.results) ? body.results : [];
                const enteredTestNames = [...new Set(enteredList.map((r) => r.test_name).filter(Boolean))];
                const bootCached = await offlineCacheGet('/api/offline/results-bootstrap');
                const requiresApproval = Boolean(bootCached?.data?.require_results_approval);

                const cachedVisits = await offlineCacheGet('/api/visits');
                if (cachedVisits && Array.isArray(cachedVisits.data)) {
                    const updated = cachedVisits.data.map((v) => {
                        const match =
                            String(v.id) === String(targetVid) ||
                            (body._visit_code && String(v.visit_id) === String(body._visit_code));
                        if (!match) return v;
                        const allT = Array.isArray(v.tests) ? v.tests.filter((x) => x && x !== 'None') : [];
                        const isComplete = allT.length > 0 && allT.every((tn) => enteredTestNames.includes(tn));
                        const nextStatus = isComplete
                            ? (requiresApproval ? 'awaiting_approval' : 'suspended_delivery')
                            : 'partially_delivered';
                        return Object.assign({}, v, {
                            status: nextStatus,
                            completed_tests: enteredTestNames,
                            last_activity_at: nowStr,
                            has_newer_activity: Boolean(v.date && v.date !== nowStr),
                            offline_queued: true,
                        });
                    });
                    await offlineCachePut('/api/visits', updated, 200);
                }

                // Also persist the entered values into the visit's cached results-schema so re-opening
                // Enter Results while still offline shows the technician's saved values!
                try {
                    const schemaObj = await buildOfflineResultsSchema(targetVid, body._visit_code || '');
                    if (schemaObj && Array.isArray(schemaObj.tests)) {
                        const valMap = new Map();
                        enteredList.forEach((r) => {
                            valMap.set(`${r.lab_test_id}:${r.name}`, r);
                        });
                        schemaObj.tests.forEach((tRow) => {
                            if (body.comments && body.comments[tRow.lab_test_id] !== undefined) {
                                tRow.comment = body.comments[tRow.lab_test_id];
                            }
                            (tRow.parameters || []).forEach((p) => {
                                const hit = valMap.get(`${tRow.lab_test_id}:${p.name}`);
                                p.result_value = hit ? hit.result_value : '';
                                p.absolute_count = hit ? (hit.absolute_count || '') : '';
                            });
                        });
                        schemaObj.completed_tests = enteredTestNames;
                        await offlineCachePut(`/api/visits/${targetVid}/results-schema`, schemaObj, 200);
                    }
                } catch {}
                return;
            }

            // 3. Partial payment completion
            const payMatch = base.match(/^\/api\/transactions\/(-?\d+)\/payment$/);
            if (payMatch) {
                const tid = Number(payMatch[1]);
                const payAmt = Number(body.amount ?? body.amount_paid ?? body.payment_amount ?? 0);
                const cachedTrans = await offlineCacheGet('/api/transactions');
                if (cachedTrans && Array.isArray(cachedTrans.data)) {
                    const updated = cachedTrans.data.map((tr) => {
                        if (Number(tr.id) !== tid) return tr;
                        const nextPaid = Number(tr.amount_paid || 0) + payAmt;
                        const nextRem = Math.max(0, Number(tr.final_payment || 0) - nextPaid);
                        return Object.assign({}, tr, { amount_paid: nextPaid, remaining_fees: nextRem });
                    });
                    await offlineCachePut('/api/transactions', updated, 200);
                }
                return;
            }

            // 4. Physicians (both names array & full directory array)
            if (base === '/api/physicians') {
                if (body.name) {
                    const cachedNames = await offlineCacheGet('/api/physicians');
                    const curNames = cachedNames && Array.isArray(cachedNames.data) ? cachedNames.data : [];
                    if (!curNames.includes(body.name)) {
                        await offlineCachePut('/api/physicians', [body.name, ...curNames], 200);
                    }
                    const cachedDir = await offlineCacheGet('/api/physicians/directory');
                    const curDir = cachedDir && Array.isArray(cachedDir.data) ? cachedDir.data : [];
                    const optimisticObj = Object.assign({ id: tempId, offline_queued: true, is_active: true }, body);
                    await offlineCachePut('/api/physicians/directory', [optimisticObj, ...curDir], 200);
                }
                return;
            }

            // 5. Clients, Tests, Warehouse, HR, Cameras
            const listEndpoints = ['/api/clients', '/api/lab-tests', '/api/warehouse', '/api/warehouse/items', '/api/hr/employees', '/api/cameras'];
            if (listEndpoints.includes(base)) {
                const cacheKey = base === '/api/warehouse' ? '/api/warehouse/items' : base;
                const cached = await offlineCacheGet(cacheKey);
                const cur = cached && Array.isArray(cached.data) ? cached.data : [];
                const optimisticRow = Object.assign(
                    { id: tempId, offline_queued: true, created_at: new Date().toISOString() },
                    body
                );
                await offlineCachePut(cacheKey, [optimisticRow, ...cur], 200);
            }
        } else if (method === 'PUT') {
            // Collect Sample -> immediately mark visit as collected in Dashboard, Pending Samples & Test Results!
            const collectMatch = base.match(/^\/api\/visits\/(.+)\/collect$/);
            if (collectMatch) {
                const targetVisit = decodeURIComponent(collectMatch[1]);
                const cachedVisits = await offlineCacheGet('/api/visits');
                if (cachedVisits && Array.isArray(cachedVisits.data)) {
                    const updated = cachedVisits.data.map((v) =>
                        String(v.visit_id) === targetVisit || String(v.id) === targetVisit
                            ? Object.assign({}, v, {
                                status: 'collected',
                                last_activity_at: nowStr,
                                has_newer_activity: Boolean(v.date && v.date !== nowStr),
                                offline_queued: true,
                            })
                            : v
                    );
                    await offlineCachePut('/api/visits', updated, 200);
                }
                return;
            }
            const clientMatch = base.match(/^\/api\/clients\/(-?\d+)$/);
            if (clientMatch) {
                const cid = Number(clientMatch[1]);
                const cachedClients = await offlineCacheGet('/api/clients');
                if (cachedClients && Array.isArray(cachedClients.data)) {
                    const updated = cachedClients.data.map((c) =>
                        Number(c.id) === cid ? Object.assign({}, c, body) : c
                    );
                    await offlineCachePut('/api/clients', updated, 200);
                }
                return;
            }
        } else if (method === 'DELETE') {
            const match = base.match(/^(\/api\/(?:clients|visits|transactions|physicians|lab-tests|warehouse\/items|hr\/employees|cameras))\/(-?\d+)$/);
            if (match) {
                const colPath = match[1] === '/api/physicians' ? '/api/physicians/directory' : match[1];
                const delId = Number(match[2]);
                const cached = await offlineCacheGet(colPath);
                if (cached && Array.isArray(cached.data)) {
                    await offlineCachePut(colPath, cached.data.filter((row) => Number(row.id) !== delId), 200);
                }
            }
        }
    } catch {}
}

function _isWhatsAppDeliveryEndpoint(ep) {
    const base = ep.split('?')[0];
    return (
        base === '/api/whatsapp/send-whatsapp' ||
        base === '/api/whatsapp/send-sms' ||
        base.startsWith('/api/whatsapp/retry-visit/') ||
        base === '/api/whatsapp/test-message' ||
        base === '/api/whatsapp/test-connection'
    );
}

async function handleOfflineApiRequest(endpoint, options = {}) {
    const ep = _normalizeEndpoint(endpoint);
    const base = ep.split('?')[0];
    const method = (options.method || 'GET').toUpperCase();

    markOfflineState(true);

    // 1. GET requests -> live-filtered canonical collection OR IndexedDB api-cache OR shape-aware 200 fallback
    if (method === 'GET' || method === 'HEAD') {
        const dynamicData = await _queryCachedCollectionIfApplicable(ep);
        if (dynamicData !== null) {
            return new Response(JSON.stringify(dynamicData), {
                status: 200,
                headers: { 'Content-Type': 'application/json', 'X-Offline-Cache': 'live-query' },
            });
        }
        if (base === '/api/transactions/summary') {
            const cachedTr = await offlineCacheGet('/api/transactions');
            if (cachedTr && Array.isArray(cachedTr.data)) {
                const list = cachedTr.data;
                const total_revenue = list.reduce((s, r) => s + Number(r.final_payment || 0), 0);
                const total_collected = list.reduce((s, r) => s + Number(r.amount_paid != null ? r.amount_paid : (r.final_payment || 0)), 0);
                const total_remaining = list.reduce((s, r) => s + Number(r.remaining_fees || 0), 0);
                return new Response(
                    JSON.stringify({ total_revenue, total_collected, total_remaining, count: list.length, offline: true }),
                    { status: 200, headers: { 'Content-Type': 'application/json', 'X-Offline-Cache': 'live-query' } }
                );
            }
        }
        const cached = await offlineCacheGet(ep);
        if (!cached && /^\/api\/visits\/[^/]+\/results-schema$/.test(base)) {
            const vid = decodeURIComponent(base.split('/')[3] || '');
            const rebuilt = await buildOfflineResultsSchema(vid);
            if (rebuilt) {
                return new Response(JSON.stringify(rebuilt), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json', 'X-Offline-Cache': 'reconstructed' },
                });
            }
        }
        const bodyData = cached ? cached.data : _buildOfflineGetFallback(ep);
        return new Response(JSON.stringify(bodyData), {
            status: 200,
            headers: {
                'Content-Type': 'application/json',
                'X-Offline-Cache': cached ? 'hit' : 'fallback',
            },
        });
    }

    // 2. External WhatsApp / SMS delivery requires internet -> suspend cleanly instead of faking success!
    if (_isWhatsAppDeliveryEndpoint(ep)) {
        let payload = null;
        if (options.body && typeof options.body === 'string') {
            try { payload = JSON.parse(options.body); } catch {}
        }
        if (base === '/api/whatsapp/send-whatsapp' || base === '/api/whatsapp/send-sms') {
            try {
                const key = 'lab_offline_suspended_reports';
                const existing = JSON.parse(localStorage.getItem(key) || '[]');
                if (!existing.some(item => item.endpoint === ep && item.payload?.visit_id === payload?.visit_id)) {
                    existing.push({ endpoint: ep, payload, queuedAt: new Date().toISOString() });
                    localStorage.setItem(key, JSON.stringify(existing));
                }
                // Also visibly flag that visit as suspended_delivery in cached /api/visits
                if (payload && payload.visit_id != null) {
                    const cv = await offlineCacheGet('/api/visits');
                    if (cv && Array.isArray(cv.data)) {
                        const nextV = cv.data.map((v) =>
                            Number(v.id) === Number(payload.visit_id) || String(v.visit_id) === String(payload.visit_id)
                                ? Object.assign({}, v, { status: 'suspended_delivery' })
                                : v
                        );
                        await offlineCachePut('/api/visits', nextV, 200);
                        _broadcastAllIslandRefreshes();
                    }
                }
                updateOfflineStatusIndicator(true, false);
            } catch {}
        }
        return new Response(
            JSON.stringify({
                ok: false,
                success: false,
                suspended: true,
                offline: true,
                error: 'Internet connection is offline — report delivery is suspended and will auto-send when connection returns.',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json', 'X-Offline-Suspended': '1' } }
        );
    }

    // 3. Background no-op POSTs while offline
    if (base === '/api/whatsapp/suspended/flush') {
        let localCount = 0;
        try {
            const arr = JSON.parse(localStorage.getItem('lab_offline_suspended_reports') || '[]');
            if (Array.isArray(arr)) localCount = arr.length;
        } catch {}
        return new Response(
            JSON.stringify({ success: true, sent: 0, failed: 0, remaining: localCount, offline: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
    }
    if (base === '/api/auth/admin-notifications/mark-read' || base === '/api/auth/presence' || base === '/api/activity/view' || base === '/api/system-logs/client-error') {
        return new Response(JSON.stringify({ success: true, offline: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }
    // Never queue ephemeral report previews into sync-outbox — results_entry.js renders a local offline preview instead
    if (/^\/api\/visits\/[^/]+\/results\/preview$/.test(base)) {
        return new Response(
            JSON.stringify({
                success: false,
                offline: true,
                preview_offline: true,
                error: 'Offline mode active — rendering local report preview.',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json', 'X-Offline-Preview': '1' } }
        );
    }

    // 4. All normal Lab data writes (POST / PUT / DELETE) -> queue in IndexedDB outbox + live optimistic cache update + refresh React islands!
    let payload = null;
    if (options.body && typeof options.body === 'string') {
        try { payload = JSON.parse(options.body); } catch {}
    }
    const tempId = -Date.now();
    await saveToOfflineQueue(ep, method, payload, { tempId });
    await _applyOptimisticCacheUpdate(ep, method, payload, tempId);
    // Notify all visible React tabs immediately so the new order / sample / patient / approval shows on screen right away!
    setTimeout(_broadcastAllIslandRefreshes, 30);

    const responseObj = Object.assign(
        {
            success: true,
            offline_queued: true,
            id: tempId,
            message: t('offline_saved_locally', 'Saved offline — will automatically sync when internet returns.'),
        },
        payload && typeof payload === 'object' ? payload : {}
    );

    // Extra shape compatibility for callers expecting nested keys
    if (base === '/api/visits/approve') {
        const ids = Array.isArray(payload?.visit_ids) ? payload.visit_ids : [];
        responseObj.approved_count = ids.length || 1;
        responseObj.results = [];
    } else if (base === '/api/physicians') {
        responseObj.physician = Object.assign({ id: tempId, offline_queued: true }, payload || {});
    } else if (base === '/api/clients') {
        responseObj.client = Object.assign({ id: tempId, offline_queued: true }, payload || {});
    } else if (base === '/api/cameras') {
        responseObj.camera = Object.assign({ id: tempId, offline_queued: true }, payload || {});
    }

    return new Response(JSON.stringify(responseObj), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Offline-Queued': '1' },
    });
}
window.handleOfflineApiRequest = handleOfflineApiRequest;

async function apiFetch(endpoint, options = {}) {
    if (!options.headers) {
        options.headers = {};
    }
    options.headers['X-App-Mode'] = _getWorkspaceKey();
    if (options.body && !options.headers['Content-Type'] && !(options.body instanceof FormData)) {
        options.headers['Content-Type'] = 'application/json';
    }

    const method = (options.method || 'GET').toUpperCase();

    // Fast-path: if browser is offline and server is remote (not local LAN), handle locally immediately
    // with ZERO ERR_INTERNET_DISCONNECTED console errors!
    if (typeof navigator !== 'undefined' && navigator.onLine === false && !isLocalHostOrLan()) {
        return handleOfflineApiRequest(endpoint, options);
    }

    try {
        const response = await fetch(endpoint, options);
        if (_offlineModeActive) {
            markOfflineState(false);
        }
        if (response.status === 401 && endpoint !== '/api/auth/login') {
            console.warn("Session killed by server (Policy/Offline/Timeout). Redirecting to login.");
            try {
                const errPayload = await response.clone().json().catch(() => null);
                if (errPayload && errPayload.error) {
                    sessionStorage.setItem('lab_logout_notice', String(errPayload.error));
                }
            } catch {}
            window.location.replace('/login');
            return response;
        }
        // Automatically cache successful GET JSON responses in IndexedDB for seamless offline work
        if (method === 'GET' && response.ok) {
            const ctype = response.headers.get('content-type') || '';
            if (ctype.includes('application/json')) {
                response.clone().json().then((json) => offlineCachePut(endpoint, json, response.status)).catch(() => {});
            }
        }
        return response;
    } catch (error) {
        const msg = error && error.message ? String(error.message) : '';
        const isNetworkError =
            (typeof navigator !== 'undefined' && navigator.onLine === false) ||
            msg.includes('Failed to fetch') ||
            msg.includes('NetworkError') ||
            msg.includes('Load failed') ||
            error?.name === 'TypeError';
        if (isNetworkError) {
            return handleOfflineApiRequest(endpoint, options);
        }
        throw error;
    }
}

// --- INITIALIZATION ---
document.addEventListener('DOMContentLoaded', main);

async function main() {
    try {
        // 1. Fetch auth user, skin config, translations, and feature flags IN PARALLEL
        //    so the left sidebar never waits for sequential round-trips or heavy DB fetches!
        const [userRes] = await Promise.all([
            apiFetch('/api/auth/current_user', { method: 'GET', credentials: 'include' }),
            loadSkinConfig(),
            loadTranslations(),
        ]);

        // 2. Handle Authentication
        if (!userRes.ok) {
            console.warn('User not logged in, redirecting...');
            try { sessionStorage.removeItem('lab_sidebar_nav_html'); } catch {}
            window.location.href = '/login';
            return;
        }

        // 3. Populate global user object
        currentUser = await userRes.json();
        window.currentUser = currentUser;

        // 4. Build, filter, translate, wire, and IMMEDIATELY reveal the sidebar
        resolvedSkin = resolveSkinConfig(skinConfig);
        applySkinTheme();
        renderSidebar(skinConfig);
        setupUIForRole();
        applyTranslations(currentLang);
        setupEventListeners();
        updateUserInfo();

        const sidebar = document.querySelector('.sidebar');
        if (sidebar) {
            sidebar.style.visibility = 'visible';
        }
        try {
            const navEl = document.getElementById('app-nav');
            if (navEl && navEl.innerHTML.trim()) {
                sessionStorage.setItem('lab_sidebar_nav_html', navEl.innerHTML);
            }
        } catch {}

        // 5. Load non-blocking background features, notifications, and initial table data
        initializeWorkspaceDropdown();
        loadFeatures();
        loadUserNotifications();
        startNotificationPolling();
        await loadInitialData();
        updateUserInfo();
        warnAboutDisabledScreens();
        // Pre-warm IndexedDB offline cache in the background while online (respecting user permissions
        // so restricted roles never trigger 403 noise) so switching tabs offline works seamlessly.
        setTimeout(() => {
            if (_offlineModeActive || (!isLocalHostOrLan() && typeof navigator !== 'undefined' && navigator.onLine === false)) return;
            const isM = isMasterUser();
            const perms = new Set(
                currentUser?.permissions
                    ? currentUser.permissions.split(',').map(p => p.trim()).filter(Boolean)
                    : []
            );
            const prewarmList = [
                ['/api/lab-tests', null],
                ['/api/test-panels', null],
                ['/api/offline/results-bootstrap', null],
                ['/api/physicians', null],
                ['/api/physicians/directory', 'physicians'],
                ['/api/lab/settings', 'settings'],
                ['/api/warehouse/items', 'warehouse'],
                ['/api/hr/employees', 'hr-management'],
                ['/api/visits/paged?page=1&per_page=20', 'test-results'],
                ['/api/transactions', 'transaction-history'],
                ['/api/transactions/summary', 'transaction-history'],
            ];
            prewarmList.forEach(([ep, reqPerm]) => {
                if (!reqPerm || isM || perms.has(reqPerm)) {
                    apiFetch(ep).catch(() => {});
                }
            });
            // Pre-cache standalone Enter Results HTML + JS into localStorage so opening
            // Action -> Enter Results while offline on plain HTTP servers works instantly
            // from cache with zero network requests!
            _prewarmResultsEntryAssets();
        }, 800);

    } catch (error) {
        console.error('Initialization failed:', error);
    }
}

// ==========================================
// OFFLINE-READY "ENTER RESULTS" CACHED PAGE
// ==========================================
const _RE_CACHE_HTML_KEY = 'lab_cached_results_entry_html';
const _RE_CACHE_JS_KEY = 'lab_cached_results_entry_js';
const _RE_CACHE_VER_KEY = 'lab_cached_results_entry_ver';
const _RE_CACHE_AR_KEY = 'lab_cached_results_entry_ar';

async function _prewarmResultsEntryAssets() {
    if (_offlineModeActive || (!isLocalHostOrLan() && typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    try {
        const fetches = [
            [['/static/results_entry.html', '/results_entry.html'], _RE_CACHE_HTML_KEY],
            [['/static/js/results_entry.js', '/js/results_entry.js'], _RE_CACHE_JS_KEY],
            [['/static/js/version.js', '/js/version.js'], _RE_CACHE_VER_KEY],
            [['/static/js/ar_ui_translator.js', '/js/ar_ui_translator.js'], _RE_CACHE_AR_KEY],
        ];
        await Promise.allSettled(
            fetches.map(async ([urls, key]) => {
                for (const url of urls) {
                    try {
                        const res = await fetch(url, { credentials: 'include' });
                        if (res && res.ok) {
                            const txt = await res.text();
                            // Ensure we cached the real asset (not an HTML redirect/login page for JS files)
                            const isHtmlKey = key === _RE_CACHE_HTML_KEY;
                            const looksValid = isHtmlKey
                                ? txt.includes('re-content')
                                : (txt.length > 20 && !txt.trim().startsWith('<!DOCTYPE'));
                            if (looksValid) {
                                localStorage.setItem(key, txt);
                                break;
                            }
                        }
                    } catch {}
                }
            })
        );
    } catch {}
}

async function buildOfflineResultsSchema(visitId, visitCodeHint = '') {
    try {
        // 1. Return previously cached exact schema if present
        const exact = await offlineCacheGet(`/api/visits/${visitId}/results-schema`);
        if (exact && exact.data && Array.isArray(exact.data.tests)) {
            return Object.assign({}, exact.data, { offline_cached: true });
        }

        // 2. Otherwise reconstruct from cached visits + clients + results-bootstrap
        const [visitsHit, clientsHit, bootHit] = await Promise.all([
            offlineCacheGet('/api/visits'),
            offlineCacheGet('/api/clients'),
            offlineCacheGet('/api/offline/results-bootstrap'),
        ]);
        const visitsList = (visitsHit && Array.isArray(visitsHit.data)) ? visitsHit.data : (Array.isArray(allVisits) ? allVisits : []);
        const clientsList = (clientsHit && Array.isArray(clientsHit.data)) ? clientsHit.data : (Array.isArray(clients) ? clients : []);
        const boot = (bootHit && bootHit.data) ? bootHit.data : { tests: [], templates_by_test: {} };

        const visit = visitsList.find(
            (v) =>
                String(v.id) === String(visitId) ||
                (visitCodeHint && String(v.visit_id) === String(visitCodeHint)) ||
                String(v.visit_id) === String(visitId)
        );
        if (!visit) return null;

        const patient = clientsList.find((c) => Number(c.id) === Number(visit.patient_id));
        const gender = String(patient?.gender || '').trim().toLowerCase();
        const testsByName = new Map((boot.tests || []).map((lt) => [String(lt.name || '').trim().toLowerCase(), lt]));
        const tplMap = boot.templates_by_test || {};
        const names = Array.isArray(visit.tests) ? visit.tests.filter((n) => n && n !== 'None') : [];
        const testIds = Array.isArray(visit.test_ids) ? visit.test_ids : [];

        const builtTests = names.map((name, idx) => {
            const matched = testsByName.get(String(name).trim().toLowerCase());
            const labTestId = (testIds[idx] != null ? testIds[idx] : (matched ? matched.id : idx + 1));
            const rawTpls = tplMap[String(labTestId)] || [];
            const parameters = rawTpls.map((tpl) => {
                let lo = tpl.ref_low;
                let hi = tpl.ref_high;
                let txt = tpl.reference_range_text;
                if (gender === 'male' && (tpl.male_ref_low != null || tpl.male_ref_high != null)) {
                    lo = tpl.male_ref_low;
                    hi = tpl.male_ref_high;
                    if (lo != null && hi != null) txt = `${lo} - ${hi}`;
                } else if (gender === 'female' && (tpl.female_ref_low != null || tpl.female_ref_high != null)) {
                    lo = tpl.female_ref_low;
                    hi = tpl.female_ref_high;
                    if (lo != null && hi != null) txt = `${lo} - ${hi}`;
                }
                return Object.assign({}, tpl, {
                    ref_low: lo,
                    ref_high: hi,
                    reference_range_text: txt,
                    result_value: '',
                    absolute_count: '',
                });
            });
            return {
                lab_test_id: labTestId,
                test_name: name,
                comment: '',
                parameters,
            };
        });

        return {
            visit_id: visit.id,
            visit_code: visit.visit_id || visitCodeHint || String(visitId),
            status: visit.status || 'collected',
            patient_name: visit.patient_name || (patient ? `${patient.first_name} ${patient.last_name}` : 'Patient'),
            referred_by: visit.physician_name || 'Self',
            date: visit.date || '',
            tests: builtTests,
            all_tests: names,
            completed_tests: Array.isArray(visit.completed_tests) ? visit.completed_tests : [],
            offline_cached: true,
        };
    } catch (err) {
        console.warn('buildOfflineResultsSchema error:', err);
        return null;
    }
}
window.buildOfflineResultsSchema = buildOfflineResultsSchema;

function _buildInlineOfflineResultsHtml(visitId, visitCode) {
    const cachedHtml = localStorage.getItem(_RE_CACHE_HTML_KEY) || '';
    const cachedJs = localStorage.getItem(_RE_CACHE_JS_KEY) || '';
    const cachedVer = localStorage.getItem(_RE_CACHE_VER_KEY) || '';
    const cachedAr = localStorage.getItem(_RE_CACHE_AR_KEY) || '';
    const runtimePorts = window.APP_PORTS || { backend: Number(window.location.port) || 9050 };
    const inlineCfg = `window.APP_PORTS = ${JSON.stringify(runtimePorts)};`;
    const originHref = `${String(window.location.origin || '').replace(/\/+$/, '')}/`;
    const baseTag = `<base href="${originHref.replace(/"/g, '&quot;')}">`;
    const safeScript = (code) => String(code || '').replace(/<\/script>/gi, '<\\/script>');
    const bootTag = `<script>
window.__OFFLINE_RESULTS_ENTRY_MODE__ = true;
window.__OFFLINE_VISIT_ID__ = ${JSON.stringify(String(visitId))};
window.__OFFLINE_VISIT_CODE__ = ${JSON.stringify(String(visitCode || ''))};
</script>`;
    const arTag = cachedAr ? `<script>${safeScript(cachedAr)}</script>` : '';

    if (cachedHtml && cachedJs) {
        // Inject <base>, inline all known scripts (including ar_ui_translator.js), and strip
        // any remaining external <script src=...> tags so zero network requests fire offline!
        let doc = cachedHtml;
        if (!/<base\b/i.test(doc)) {
            doc = doc.replace(/<head([^>]*)>/i, `<head$1>\n    ${baseTag}`);
        }
        doc = doc
            .replace(/<script\b[^>]*\bsrc=["'](?:\/static)?\/js\/version\.js["'][^>]*>\s*<\/script>/i, `<script>${safeScript(cachedVer)}</script>`)
            .replace(/<script\b[^>]*\bsrc=["'](?:\/static)?\/js\/config\.js["'][^>]*>\s*<\/script>/i, `<script>${safeScript(inlineCfg)}</script>`)
            .replace(/<script\b[^>]*\bsrc=["'](?:\/static)?\/js\/results_entry\.js["'][^>]*>\s*<\/script>/i, `${bootTag}\n<script>${safeScript(cachedJs)}</script>`)
            .replace(/<script\b[^>]*\bsrc=["'](?:\/static)?\/js\/ar_ui_translator\.js["'][^>]*>\s*<\/script>/i, arTag);
        // Strip any remaining external script tags to guarantee 100% self-contained offline execution
        doc = doc.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']*["'][^>]*>\s*<\/script>/gi, '');
        return doc;
    }

    if (cachedJs) {
        // Minimal self-contained shell if HTML wasn't cached yet but results_entry.js is cached
        return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8">${baseTag}<title>Enter Results (Offline)</title>
<style>body{margin:0;padding:28px;font-family:system-ui,sans-serif;background:#0a1d2e;color:#e6f1f7;max-width:960px;margin:0 auto;}
.re-test-card{background:rgba(15,23,42,.7);border:1px solid rgba(255,255,255,.15);border-radius:12px;padding:18px;margin-bottom:16px;}
table{width:100%;border-collapse:collapse;}th,td{padding:8px;text-align:left;border-bottom:1px solid rgba(255,255,255,.08);}
input,textarea{width:100%;padding:8px;border-radius:6px;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.3);color:#fff;}
.re-btn{padding:10px 16px;border-radius:8px;border:0;cursor:pointer;font-weight:700;margin-left:8px;}
.re-btn-primary{background:#5cbdb9;color:#04121d;}.re-btn-ghost{background:rgba(255,255,255,.1);color:#fff;}</style>
</head>
<body>
<div class="re-header"><h1>Enter Results (Offline)</h1><p id="re-subtitle">Loading cached visit...</p></div>
<div id="re-content"></div>
<script>${safeScript(cachedVer)}</script>
<script>${safeScript(inlineCfg)}</script>
${bootTag}
<script>${safeScript(cachedJs)}</script>
${arTag}
</body></html>`;
    }

    // Clear fallback if the user went offline before results_entry.js finished caching (never hang silently)
    const safeUrl = `/results-entry/${encodeURIComponent(String(visitId))}`;
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8">${baseTag}<title>Enter Results (Offline)</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,sans-serif;background:#0a1d2e;color:#e6f1f7;}
.card{max-width:520px;width:100%;background:rgba(15,23,42,.85);border:1px solid rgba(245,158,11,.45);border-radius:16px;padding:28px;box-shadow:0 12px 32px rgba(0,0,0,.4);}
h1{margin:0 0 10px;font-size:20px;color:#fde68a;}p{margin:0 0 18px;color:#cbd5e1;font-size:14px;line-height:1.55;}
.actions{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;}
.btn{padding:10px 18px;border-radius:10px;border:0;cursor:pointer;font-weight:700;font-size:13px;}
.btn-primary{background:#5cbdb9;color:#04121d;}.btn-ghost{background:rgba(255,255,255,.1);color:#fff;}</style>
</head>
<body>
<div class="card">
<h1>📡 Offline Cache Not Ready Yet</h1>
<p>The Enter Results offline bundle has not finished caching on this browser yet, and the server is currently unreachable. Reconnect to the internet briefly so the dashboard can cache it, then click Retry.</p>
<div class="actions">
<button class="btn btn-ghost" onclick="window.close()">Close</button>
<button class="btn btn-primary" onclick="window.location.replace(${JSON.stringify(safeUrl)})">🔄 Retry Connection</button>
</div>
</div>
${arTag}
</body></html>`;
}

async function _probeServerReachable(timeoutMs = 2500) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
        try { if (controller) controller.abort(); } catch {}
    }, timeoutMs);
    try {
        const res = await fetch('/api/auth/current_user', {
            method: 'HEAD',
            credentials: 'include',
            cache: 'no-store',
            signal: controller ? controller.signal : undefined,
        });
        clearTimeout(timer);
        return Boolean(res && res.status > 0 && res.status < 500);
    } catch {
        clearTimeout(timer);
        return false;
    }
}

function openResultsEntry(visitId, visitCode) {
    // Open synchronously inside the click gesture so browser popup blockers never block it
    const popupName = `EnterResults_${visitId}`;
    const popup = window.open('', popupName, 'width=1050,height=820,resizable=yes,scrollbars=yes');
    if (!popup) {
        showAlert(t('allow_popups_results', 'Please allow popups in your browser to open Enter Results.'), 'warn');
        return;
    }

    const writeOfflinePopup = () => {
        try {
            if (popup.closed) return;
            const html = _buildInlineOfflineResultsHtml(visitId, visitCode || '');
            popup.document.open();
            popup.document.write(html);
            popup.document.close();
            popup.focus();
        } catch (err) {
            console.error('Failed to render offline Enter Results tab:', err);
            showAlert('Could not open cached Enter Results page: ' + err.message, 'error');
        }
    };

    const isDefinitelyOffline =
        (!isLocalHostOrLan() && typeof navigator !== 'undefined' && navigator.onLine === false) ||
        _offlineModeActive ||
        Number(visitId) < 0;

    if (isDefinitelyOffline) {
        writeOfflinePopup();
        return;
    }

    // Show instant loading screen while probing real server reachability (handles dead ISP links where navigator.onLine stays true)
    try {
        popup.document.open();
        popup.document.write(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Enter Results</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif;background:#0a1d2e;color:#e6f1f7;}
.box{text-align:center;padding:28px 36px;border-radius:14px;background:rgba(15,23,42,.75);border:1px solid rgba(255,255,255,.14);box-shadow:0 10px 30px rgba(0,0,0,.35);}
.sp{width:34px;height:34px;border:3px solid rgba(92,189,185,.25);border-top-color:#5cbdb9;border-radius:50%;margin:0 auto 14px;animation:s .8s linear infinite;}
@keyframes s{to{transform:rotate(360deg);}}</style></head>
<body><div class="box"><div class="sp"></div><div style="font-weight:700;font-size:15px;">Opening Enter Results…</div><div style="color:#8aa6b8;font-size:12px;margin-top:6px;">Checking server connection</div></div></body></html>`);
        popup.document.close();
        popup.focus();
    } catch {}

    _probeServerReachable(2500).then((reachable) => {
        if (popup.closed) return;
        if (reachable) {
            try {
                popup.location.replace(`/results-entry/${visitId}`);
                popup.focus();
            } catch {
                writeOfflinePopup();
            }
            _prewarmResultsEntryAssets();
        } else {
            markOfflineState(true);
            writeOfflinePopup();
        }
    });
}
window.openResultsEntry = openResultsEntry;

// ==========================================
// HR & EMPLOYEE MANAGEMENT (UPGRADED)
// ==========================================
// Employee list/CRUD/bulk-actions, Attendance Policy + Holidays, the all-employees Attendance
// Report, and the per-employee attendance drill-down modal (sessions/permissions/vacations,
// trend chart, calendar heatmap) are all migrated to React now — see
// frontend-lab/src/islands/HREmployeesTab. The `employees` global and fetchHRData() were kept
// alive through earlier phases purely for the drill-down modal's own employee lookup; now
// that it's React too (taking `employees` as a prop from HREmployeesTab's own fetch), neither
// has any remaining purpose and both were removed, along with getInitials/avatarColorForName/
// renderAvatarHtml (ported as the React Avatar component, frontend-lab/src/lib/Avatar.tsx) —
// deleteEmployee() (single-record delete) stays unported: dead code, never called from
// anywhere; bulk delete (in HREmployeesTab) is and remains the only reachable delete path.

// ==========================================
// ATTENDANCE — managed entirely by admin/HR per employee (not all employees have a system
// login, so this is never self-service; see src/models/attendance.py).
// ==========================================

// Fills the from/to inputs for a given picker (`report`/`eam`) with a preset range —
// 'today' / 'week' (Mon-Sun) / 'month' / 'year' — using pure UTC-based arithmetic on
// cairoDateStr()'s components — never a local Date getter — so the boundary isn't skewed by
// the viewer's own browser timezone.
function attendancePresetRange(preset, refDateStr) {
    const [y, m, d] = (refDateStr || cairoDateStr()).split('-').map(Number);
    if (preset === 'today') {
        const today = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        return { from: today, to: today };
    }
    if (preset === 'week') {
        const refUTC = Date.UTC(y, m - 1, d);
        const weekday = new Date(refUTC).getUTCDay(); // 0=Sun..6=Sat
        const isoWeekday = weekday === 0 ? 7 : weekday; // 1=Mon..7=Sun
        const mondayMs = refUTC - (isoWeekday - 1) * 86400000;
        const sundayMs = mondayMs + 6 * 86400000;
        return { from: new Date(mondayMs).toISOString().slice(0, 10), to: new Date(sundayMs).toISOString().slice(0, 10) };
    }
    if (preset === 'year') {
        return { from: `${y}-01-01`, to: `${y}-12-31` };
    }
    // 'month' (default)
    const first = `${y}-${String(m).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const last = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    return { from: first, to: last };
}

// attendancePresetRange() above is the one piece of the vanilla attendance UI left in this
// file — everything that used to call it (Attendance Policy, the all-employees Attendance
// Report, and the whole per-employee drill-down modal: sessions/permissions/vacations CRUD,
// trend chart, calendar heatmap) is React now, in frontend-lab/src/islands/HREmployeesTab —
// but this one pure date-math function is still called directly as window.attendancePresetRange()
// from that same React code (see globals.d.ts), so unlike setAttendanceRangePreset()/
// attendanceRangeQuery() (its DOM-reading/writing wrappers, both fully removable and removed
// once their only callers — openEmployeeAttendanceModal()/loadEmployeeAttendanceModalData() —
// were gone), this one has to stay.

// ==========================================
// HR EXCEL IMPORT ENGINE
// ==========================================
async function processHRExcelImport(event) {
    const file = event.target.files[0];
    if (!file) return;

    showAlert(t('excel_reading_hr', 'Reading HR Excel file... Please wait.'), 'info');

    // Helper: Converts Arabic numerals (٤٥٠٠) to English (4500) so JS can read them
    const parseArabicNumbers = (str) => {
        if (!str) return 0;
        const arabicNumbers = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
        let englishStr = String(str).replace(/[٠-٩]/g, w => arabicNumbers.indexOf(w));
        return parseFloat(englishStr.replace(/[^0-9.]/g, '')) || 0;
    };

    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, {type: 'array'});
            const json = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
            
            if (json.length === 0) {
                showAlert(t('excel_sheet_empty', 'The Excel sheet is empty.'), 'warn');
                return;
            }

            let successCount = 0;
            let skippedCount = 0;

            for (let row of json) {
                const cleanRow = {};
                for (let key in row) {
                    let cleanKey = key.replace(/[^a-zA-Z0-9\u0600-\u06FF]/g, '').toLowerCase();
                    cleanRow[cleanKey] = row[key];
                }

                const name = cleanRow["name"] || cleanRow["employeename"] || cleanRow["firstname"] || cleanRow["الاسم"];
                if (!name) continue;

                const role = cleanRow["role"] || cleanRow["position"] || cleanRow["الوظيفة"] || "Lab Technician";
                const status = cleanRow["status"] || cleanRow["الحالة"] || "Active";
                let phone = cleanRow["phone"] || cleanRow["phonenumber"] || cleanRow["رقم"] || "";
                
                // 🚨 Apply the new Arabic number converter to the salary
                let salary = parseArabicNumbers(cleanRow["salary"] || cleanRow["الراتب"]);

                const payload = {
                    name: String(name).trim(),
                    role: String(role).trim(),
                    status: String(status).trim(),
                    phone: String(phone).trim(),
                    salary: salary
                };

                const response = await apiFetch('/api/hr/employees', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                
                if (response.ok) {
                    successCount++;
                } else {
                    console.error("Backend rejected row:", await response.text());
                    skippedCount++;
                }
            }

            event.target.value = ''; 

            if (successCount > 0) {
                showAlert(t('hr_import_complete', 'Import complete: {count} employees added.', {count: successCount}), 'success');
            } else if (skippedCount > 0) {
                showAlert(t('hr_import_failed_rows', 'Failed to import {count} rows. Check console.', {count: skippedCount}), 'error');
            }

            // Used to also call fetchHRData() here to refresh the employee list — that
            // function is gone now that the list itself is React (HREmployeesTab), which
            // polls its own /api/hr/employees every 10s while this tab is active, so newly
            // imported rows still show up shortly without a direct bridge back into React.

        } catch (error) {
            console.error("Excel Error:", error);
            showAlert(t('excel_parse_failed', 'Failed to parse Excel file.'), 'error');
        }
    };
    
    reader.readAsArrayBuffer(file);
}

// --- Skin config (skins.json) — the app's re-skinning layer. Fetched once at boot, same
// static-file precedent as loadTranslations()'s /static/translations.json fetch below, and
// used by renderSidebar() to build the sidebar from config instead of hardcoded HTML, plus
// skinEntityLabel()/skinStatusInfo() for any vanilla-owned UI that wants a config-driven
// noun/status label. See src/static/skins.json's own "_readme" and
// docs/app_flow_blueprint.md for the full shape this file is a config layer over.
let skinConfig = null;

// Cross-reference result for the current skinConfig — which screen ids are actually usable
// once categories/entities/statusGroups they declare a dependency on are checked against what
// still exists in the file. See resolveSkinConfig() below for the rules, and
// docs/testing_skins_json.md for the behavior this produces when hand-editing skins.json.
let resolvedSkin = { enabledScreenIds: new Set(), allScreenIds: new Set(), disabled: [] };

async function loadSkinConfig() {
    try {
        const response = await fetch('/static/skins.json');
        if (!response.ok) throw new Error('Could not load skins.json');
        skinConfig = await response.json();
    } catch (error) {
        console.error('Skin config error:', error);
        skinConfig = null;
    }
    return skinConfig;
}

// Cross-references skins.json's categories/screens/entities/statuses so that removing (or
// commenting out, by deleting the entry — plain JSON has no comment syntax) something a screen
// depends on automatically disables that screen, instead of leaving it silently reachable in a
// broken, unlabeled state (the pre-existing bug this closes: a screen dropped from the sidebar
// by an orphaned/deleted category was still fully reachable via a direct showTab() call — see
// quickEditPatient()/the Excel-import success handler below — and still fully rendered).
//
// A screen counts as disabled if: its own `enabled` is false; its `category` doesn't match an
// enabled entry under `categories`; or any id it lists under `entities`/`statusGroups` no
// longer has a matching key under this file's `entities`/`statuses`. Deleting one status
// *value* inside a group that still exists does NOT cascade here — statusInfo()/skinStatusInfo()
// already fall back gracefully per-value, this only reacts to an entire dependency disappearing.
function resolveSkinConfig(config) {
    const result = { enabledScreenIds: new Set(), allScreenIds: new Set(), disabled: [] };
    if (!config) return result;

    const categoryIds = new Set((config.categories || []).filter(c => c.enabled !== false).map(c => c.id));
    const entityIds = new Set(Object.keys(config.entities || {}));
    const statusGroupIds = new Set(Object.keys(config.statuses || {}));

    (config.screens || []).forEach(screen => {
        result.allScreenIds.add(screen.id);
        const reasons = [];

        if (screen.enabled === false) reasons.push('disabled');
        if (!categoryIds.has(screen.category)) reasons.push(`category "${screen.category}" missing or disabled`);
        (screen.entities || []).forEach(id => {
            if (!entityIds.has(id)) reasons.push(`entity "${id}" not found`);
        });
        (screen.statusGroups || []).forEach(id => {
            if (!statusGroupIds.has(id)) reasons.push(`status group "${id}" not found`);
        });

        if (reasons.length === 0) {
            result.enabledScreenIds.add(screen.id);
        } else {
            result.disabled.push({ id: screen.id, label: screen.label || screen.id, reasons });
        }
    });

    return result;
}

// Surfaces the *unintentional* casualties of resolveSkinConfig() — screens that got disabled
// only because something they depend on disappeared elsewhere in the file, not ones an admin
// explicitly turned off themselves — so a hand-edit doesn't silently lose a screen without
// anyone noticing. Admin/master only, matching who's expected to be hand-editing skins.json.
function warnAboutDisabledScreens() {
    if (!isAdminUser()) return;
    const cascaded = resolvedSkin.disabled.filter(d => !(d.reasons.length === 1 && d.reasons[0] === 'disabled'));
    if (cascaded.length === 0) return;

    const list = cascaded.map(d => `${d.label} (${d.reasons.join(', ')})`).join('; ');
    showAlert(
        t('skin_config_screens_disabled', 'skins.json: {list} — auto-disabled because something they depend on is missing. Check the file if this is unexpected.', { list }),
        'warn'
    );
}

// Builds the sidebar's category headers + nav-tab buttons from skinConfig instead of
// hardcoded HTML (see index_lab.html's now-empty <nav id="app-nav">). setupEventListeners()'s
// click wiring, setupUIForRole()'s permission-based show/hide, showTab(), and
// SecurityRBACTab's readTabPermissionOptions() (frontend-lab) all already operate generically
// on whatever `.nav-tab[data-tab]` elements exist in the DOM — none of them need to change,
// they just now query a DOM this function generated instead of static markup.
function _getSavedExpandedNavGroups() {
    try {
        const raw = sessionStorage.getItem('lab_nav_expanded_groups');
        const arr = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(arr) ? arr : []);
    } catch {
        return new Set();
    }
}

function _saveExpandedNavGroups(set) {
    try {
        sessionStorage.setItem('lab_nav_expanded_groups', JSON.stringify([...set]));
    } catch {}
}

function toggleNavGroup(catId, forceOpen = null) {
    const group = document.querySelector(`.nav-group[data-category="${catId}"]`);
    if (!group) return;
    const willExpand = forceOpen !== null ? Boolean(forceOpen) : !group.classList.contains('is-expanded');
    group.classList.toggle('is-expanded', willExpand);
    const saved = _getSavedExpandedNavGroups();
    if (willExpand) saved.add(catId);
    else saved.delete(catId);
    _saveExpandedNavGroups(saved);
}
window.toggleNavGroup = toggleNavGroup;

function renderSidebar(config) {
    const nav = document.getElementById('app-nav');
    if (!nav || !config) return;

    const screensByCategory = {};
    (config.screens || []).forEach(screen => {
        if (!resolvedSkin.enabledScreenIds.has(screen.id)) return;
        (screensByCategory[screen.category] ||= []).push(screen);
    });

    const categories = [...(config.categories || [])].filter(c => c.enabled !== false).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const expandedGroups = _getSavedExpandedNavGroups();

    const categoryIcons = {
        overview: '📊',
        records: '👥',
        catalog: '📋',
        results: '🔬',
        inventory: '📦',
        financial: '💰',
        staff: '🧑‍💼',
        admin: '⚙️',
    };

    nav.innerHTML = '';
    categories.forEach(category => {
        const screens = (screensByCategory[category.id] || []).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        if (screens.length === 0) return;

        // Single-screen categories render as direct top-level buttons at the same clean uniform font
        if (screens.length === 1) {
            const screen = screens[0];
            const button = document.createElement('button');
            button.className = 'nav-tab nav-top-tab';
            button.dataset.tab = screen.id;
            if (screen.masterOnly) button.dataset.masterOnly = '1';

            const iconSpan = document.createElement('span');
            iconSpan.className = 'nav-icon';
            iconSpan.textContent = screen.icon || '';
            button.appendChild(iconSpan);

            const labelSpan = document.createElement('span');
            labelSpan.className = 'nav-label';
            if (screen.i18nKey) labelSpan.setAttribute('data-i18n', screen.i18nKey);
            labelSpan.textContent = screen.label;
            button.appendChild(labelSpan);

            nav.appendChild(button);
            return;
        }

        // Multi-screen categories render as collapsed accordion menus that expand into indented sub-sections
        const group = document.createElement('div');
        group.className = 'nav-group' + (expandedGroups.has(category.id) ? ' is-expanded' : '');
        group.dataset.category = category.id;

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'nav-group-toggle';
        toggleBtn.onclick = () => toggleNavGroup(category.id);

        const gIcon = document.createElement('span');
        gIcon.className = 'nav-icon';
        gIcon.textContent = categoryIcons[category.id] || screens[0].icon || '📁';
        toggleBtn.appendChild(gIcon);

        const gLabel = document.createElement('span');
        gLabel.className = 'nav-label';
        if (category.i18nKey) gLabel.setAttribute('data-i18n', category.i18nKey);
        gLabel.textContent = category.label;
        toggleBtn.appendChild(gLabel);

        const chevron = document.createElement('span');
        chevron.className = 'nav-chevron';
        chevron.textContent = '▾';
        toggleBtn.appendChild(chevron);

        group.appendChild(toggleBtn);

        const itemsWrap = document.createElement('div');
        itemsWrap.className = 'nav-group-items';

        screens.forEach(screen => {
            const button = document.createElement('button');
            button.className = 'nav-tab nav-subtab';
            button.dataset.tab = screen.id;
            if (screen.masterOnly) button.dataset.masterOnly = '1';

            const iconSpan = document.createElement('span');
            iconSpan.className = 'nav-icon';
            iconSpan.textContent = screen.icon || '';
            button.appendChild(iconSpan);

            const labelSpan = document.createElement('span');
            labelSpan.className = 'nav-label';
            if (screen.i18nKey) labelSpan.setAttribute('data-i18n', screen.i18nKey);
            labelSpan.textContent = screen.label;
            button.appendChild(labelSpan);

            itemsWrap.appendChild(button);
        });

        group.appendChild(itemsWrap);
        nav.appendChild(group);
    });

    // Preserve the original default-active tab (dashboard) so first paint matches before.
    const firstTab = nav.querySelector('.nav-tab[data-tab="dashboard"]') || nav.querySelector('.nav-tab');
    if (firstTab) firstTab.classList.add('active');
}

// Looks up an entity's configured noun (skins.json's `entities` block), falling back to the
// caller-supplied English default if skins.json hasn't loaded yet or doesn't define that
// entity — mirrors t()'s same missing-key-degrades-to-fallback behavior.
function skinEntityLabel(entityId, { plural = false, fallback = '' } = {}) {
    const entity = skinConfig?.entities?.[entityId];
    if (!entity) return fallback;
    return (plural ? entity.plural : entity.singular) || fallback;
}

// Looks up a status value's configured {label, color} (skins.json's `statuses.<group>`
// block). `color` is one of the 5 pill tokens (ok/warn/danger/info/ghost) used everywhere
// else in the app for status pills. Translates via t(entry.i18nKey, entry.label) when an
// i18nKey is present (keeps existing Arabic translations working for unchanged labels);
// otherwise shows the configured label literally — a fully custom skin's own wording, shown
// as-authored regardless of language (see skins.json's own "_readme").
function skinStatusInfo(group, value, fallback = { label: value, color: 'ghost' }) {
    const entry = skinConfig?.statuses?.[group]?.[value];
    if (!entry) return fallback;
    const label = entry.i18nKey ? t(entry.i18nKey, entry.label) : entry.label;
    return { label, color: entry.color || fallback.color };
}

// Generic dot-path reader: skinGet('locale.currency', 'EGP')
function skinGet(path, fallback) {
    return path.split('.').reduce((obj, key) => (obj && obj[key] !== undefined ? obj[key] : undefined), skinConfig) ?? fallback;
}

// Runs any configured flow redirect (e.g. runSkinFlow('afterAddClient'))
function runSkinFlow(flowName, fallbackTab = null) {
    const flow = skinConfig?.flows?.[flowName];

    // Also support screen-level redirectAfterSubmit (e.g. add-client -> "clients")
    const screenRedirect = (flowName === 'afterAddClient' || flowName === 'afterEditClient')
        ? skinConfig?.screens?.find(s => s.id === 'add-client')?.redirectAfterSubmit
        : null;

    const targetTab = flow?.redirectTo ?? screenRedirect ?? fallbackTab;

    if (flow?.refreshTables && typeof refreshVisibleTables === 'function') {
        refreshVisibleTables();
    }
    if (targetTab) {
        showTab(targetTab);
    }
}

// Applies CSS color variables from skins.json -> theme.cssVariables
function applySkinTheme() {
    const vars = skinConfig?.theme?.cssVariables;
    if (!vars) return;
    Object.entries(vars).forEach(([key, val]) => {
        document.documentElement.style.setProperty(key, val);
    });
}

async function loadSkinConfig() {
    try {
        const response = await fetch(`/static/skins.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('Could not load skins.json');
        skinConfig = await response.json();
    } catch (error) {
        console.error('Skin config error:', error);
        skinConfig = null;
    }
    return skinConfig;
}

// Expose to React islands (AddClientTab, ClientsTab, etc.)
window.skinGet = skinGet;
window.runSkinFlow = runSkinFlow;

async function initializeApp() {
    await loadSkinConfig();
    resolvedSkin = resolveSkinConfig(skinConfig);
    applySkinTheme();
    renderSidebar(skinConfig);
    setupUIForRole();
    setupEventListeners();
    await loadFeatures();
    initializeWorkspaceDropdown();

    await loadTranslations();

    await loadInitialData();

    updateUserInfo();
    warnAboutDisabledScreens();
}

async function loadFeatures() {
    try {
        const response = await apiFetch('/api/features');
        if (response.ok) {
            const features = await response.json();
            const selector = document.getElementById('workspace-selector');
            
            if (selector && features.workspace_switcher === true) {
                selector.style.display = 'block'; 
            }
        }
    } catch (error) {
        console.error('Failed to load features:', error);
    }
}

function setupEventListeners() {
    document.querySelectorAll('.nav-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            const tabName = tab.dataset.tab;
            if (tabName) showTab(tabName);
        });
    });

    document.getElementById('total-clients-card')?.addEventListener('click', showTotalClientsDetails);
    document.getElementById('pending-tests-card')?.addEventListener('click', showPendingTestsDetails);
    document.getElementById('completed-today-card')?.addEventListener('click', showCompletedTodayDetails);

    document.getElementById('lab-config-form')?.addEventListener('submit', handleUpdateLabConfig);
}

// --- DATA & UI ---

async function loadInitialData() {
    try {
        // 1. Fetch everything at once
        const [clientsRes, configRes, testResultsRes, visitsRes] = await Promise.all([
            apiFetch('/api/clients'),
            apiFetch('/api/lab/config'),
            apiFetch('/api/test-results'),
            apiFetch('/api/visits')
        ]);
        // fetchHRData() used to be pre-fetched here too — removed along with the function
        // itself now that HREmployeesTab (React) does its own fetch on mount.

        // 2. Safely process fallback data
        const safelyProcess = async (response, name, currentData) => {
            if (response.ok) {
                return await response.json();
            } else if (response.status === 503) {
                console.warn(`[Offline] Skipped ${name} refresh. Using cached data.`);
                return currentData; // Return the exact data we passed in
            } else {
                console.error(`Server error fetching ${name}.`);
                return currentData; 
            }
        };

        // 3. THE FIX: Pass the local variables directly, NOT window.xyz!
        // This prevents JS from accidentally grabbing HTML elements with matching IDs.
        clients = await safelyProcess(clientsRes, 'clients', clients || []);
        labConfig = await safelyProcess(configRes, 'lab config', labConfig || {});
        testResults = await safelyProcess(testResultsRes, 'test results', testResults || []);
        allVisits = await safelyProcess(visitsRes, 'visits', allVisits || []);
        
        // 4. Update the UI
        if (typeof updateUserInfo === 'function') updateUserInfo();
        if (typeof populateSettingsForm === 'function') populateSettingsForm();

        // 5. Fetch transactions
        if (typeof fetchTransactionsData === 'function') {
            await fetchTransactionsData();
        }

        // 6. Refresh whatever's currently on screen, in place (see refreshVisibleTables()).
        refreshVisibleTables();

    } catch (error) {
        console.error('Critical error in loadInitialData:', error);
        showAlert(t('ui_update_failed', 'UI update failed. Check console.'), 'error');
    }
}

// Re-renders whatever tab/drill-down is currently on screen, in place, from already-loaded
// data (clients/allVisits/allTransactions/testResults) — never goes through showTab(), since
// its remaining per-tab case resets transient UI state that has nothing to do with the tab
// itself having changed: 'add-client' would reset an in-progress new-client form.
// Called after any action whose effect could be visible on more than one tab (booking a
// test, marking samples collected, entering results, bulk actions, ...) so every already-open
// table reflects the change without the user needing to reload the page.
function refreshVisibleTables() {
    // Dashboard tab migrated to React (frontend-lab/src/islands/DashboardTab) — it owns its
    // own state now, so tell it to refresh via a custom event instead of calling into it
    // directly (mirrors the Statistics tab's own lab:refresh-statistics event just below).
    if (!window.__deferDashboardCounterRefresh) {
        window.dispatchEvent(new CustomEvent('lab:refresh-dashboard'));
    }

    // Tech Screen migrated to React (frontend-lab/src/islands/TechScreenTab) — it now computes
    // its own KPI counts from its own fetched data (updateTechScreenBadges() is gone), same
    // lab:refresh-* CustomEvent bridge.
    window.dispatchEvent(new CustomEvent('lab:refresh-tech-screen'));
    // Clients list migrated to React (frontend-lab/src/islands/ClientsTab) — it owns its
    // own state now, same lab:refresh-* CustomEvent bridge as Statistics/Dashboard above.
    window.dispatchEvent(new CustomEvent('lab:refresh-clients'));
    // Physicians directory (frontend-lab/src/islands/PhysiciansTab) — syncs referral counts & revenue.
    window.dispatchEvent(new CustomEvent('lab:refresh-physicians'));
    // Pending Samples migrated to React (frontend-lab/src/islands/PendingSamplesTab) — same
    // lab:refresh-* CustomEvent bridge.
    window.dispatchEvent(new CustomEvent('lab:refresh-pending-samples'));
    // Test Results / Approvals migrated to React (frontend-lab/src/islands/TestResultsTab) —
    // same lab:refresh-* CustomEvent bridge (fires after approveVisitsAndNotify() too, via its
    // own loadInitialData() call).
    window.dispatchEvent(new CustomEvent('lab:refresh-test-results'));
    if (document.getElementById('client-history')?.classList.contains('active') && typeof loadClientHistory === 'function') {
        loadClientHistory();
    }
    // Transaction History migrated to React (frontend-lab/src/islands/TransactionHistoryTab) —
    // same lab:refresh-* CustomEvent bridge as Dashboard/Tech Screen/Clients/Pending
    // Samples/Test Results above.
    window.dispatchEvent(new CustomEvent('lab:refresh-transaction-history'));
    // Financial Overview migrated to React (frontend-lab/src/islands/FinancialOverviewTab) —
    // same lab:refresh-* CustomEvent bridge.
    window.dispatchEvent(new CustomEvent('lab:refresh-financial-overview'));
    // Day Close (frontend-lab/src/islands/DayCloseTab) aggregates transactions/visits booked
    // today, so a checkout here needs to reach it too — same lab:refresh-* CustomEvent bridge.
    window.dispatchEvent(new CustomEvent('lab:refresh-day-close'));
    // Statistics tab migrated to React (frontend-lab/src/islands/StatisticsTab) — it owns
    // its own state now, so tell it to refresh via a custom event instead of calling into it
    // directly (mirrors the tab-click listener it attaches to its own nav-tab button).
    if (document.getElementById('statistics')?.classList.contains('active')) {
        window.dispatchEvent(new CustomEvent('lab:refresh-statistics'));
    }
}

// Called via window.opener from the "Enter Results" popup (results_entry.js) right after a
// successful save — that page is a separate window with its own JS context, so without this
// the main app's status pills stayed stale until a manual reload. Only /api/visits could have
// changed from that popup, so this re-fetches just that before handing off to
// refreshVisibleTables() for the actual "redraw whatever's on screen" work.
function navigateToDashboardCard(cardView) {
    if (typeof showTab === 'function') {
        showTab('dashboard');
    }
    setTimeout(() => {
        window.dispatchEvent(new CustomEvent('lab:open-dashboard-view', { detail: { view: cardView || 'default' } }));
    }, 30);
}
window.navigateToDashboardCard = navigateToDashboardCard;

function refreshAfterResultsEntry() {
    apiFetch('/api/visits')
        .then(response => response.ok ? response.json() : null)
        .then(data => {
            if (!data) return;
            allVisits = data;
            refreshVisibleTables();
            navigateToDashboardCard('finished_results');
        })
        .catch(error => console.error('Failed to refresh visits after results entry:', error));
}

// ==========================================
// NOTIFICATIONS SYSTEM (PER-USER, AUTHORIZED & CLICKABLE)
// ==========================================
let notifications = [];

function getNotificationStorageKey() {
    const uname = (currentUser?.username || 'anonymous').toLowerCase();
    return `lab_notifications_${uname}`;
}

function saveUserNotifications() {
    if (!currentUser?.username) return;
    localStorage.setItem(getNotificationStorageKey(), JSON.stringify(notifications));
}

function loadUserNotifications() {
    if (!currentUser?.username) {
        notifications = [];
        renderNotifications();
        return;
    }
    try {
        notifications = JSON.parse(localStorage.getItem(getNotificationStorageKey()) || '[]') || [];
    } catch (_) {
        notifications = [];
    }
    // Clean up legacy shared key so notifications never bleed between users on one machine
    localStorage.removeItem('lab_notifications');
    renderNotifications();
}

function getNotificationTabLabel(tabId) {
    if (!tabId) return '';
    const tabBtn = document.querySelector(`.nav-tab[data-tab="${tabId}"] span:last-child`);
    if (tabBtn && tabBtn.textContent) return tabBtn.textContent.trim();
    const fallbacks = {
        dashboard: 'Dashboard',
        clients: 'Patients',
        'add-client': 'Add Patient',
        physicians: 'Physicians',
        'pending-samples': 'Pending Samples',
        'tech-screen': 'Tech Screen',
        'test-results': 'Test Results',
        reports: 'Reports',
        statistics: 'Statistics',
        warehouse: 'Warehouse',
        'transaction-history': 'Transaction History',
        'financial-overview': 'Financials',
        payments: 'Payments',
        'day-close': 'Day Close',
        'hr-management': 'HR & Staff',
        settings: 'Settings',
        security: 'Security',
        'activity-log': 'Activity Log',
        'system-logs': 'System Logs',
    };
    return fallbacks[tabId] || tabId;
}

function canUserSeeNotification(n) {
    const eff = getEffectiveUser();
    if (!eff) return false;
    const role = (eff.role || '').toLowerCase();
    const isMaster = isMasterUser();
    const isAdmin = isMaster || role === 'admin';
    const perms = new Set(
        (eff.permissions || '').split(',').map(p => p.trim()).filter(Boolean)
    );

    if ((n.masterOnly || n.permission === 'master_only') && !isMaster) return false;
    if (n.adminOnly && !isAdmin) return false;

    if (n.permission) {
        if (n.permission === 'master_only') {
            if (!isMaster) return false;
        } else if (n.permission === 'approve_results') {
            if (!isAdmin && !perms.has('approve_results')) return false;
        } else if (n.permission === 'security') {
            if (!isAdmin && !perms.has('security')) return false;
        } else if (!isMaster && !perms.has(n.permission)) {
            return false;
        }
    }

    if (n.targetTab) {
        if (typeof resolvedSkin !== 'undefined' && resolvedSkin && resolvedSkin.disabledScreens?.has(n.targetTab)) {
            return false;
        }
        // Ensure the user can actually open the target tab
        const allowedForTarget =
            isMaster ||
            perms.has(n.targetTab) ||
            (n.targetTab === 'security' && isAdmin) ||
            (n.permission === 'approve_results' && isAdmin);
        if (!allowedForTarget) return false;
    }

    return true;
}

function addNotification(text, type = 'info', options = {}) {
    const opts = options || {};
    const entry = {
        id: opts.id || `n_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        key: opts.key || null,
        live: Boolean(opts.live),
        text: text,
        type: type,
        targetTab: opts.targetTab || null,
        permission: opts.permission || null,
        action: opts.action || '',
        adminOnly: Boolean(opts.adminOnly),
        masterOnly: Boolean(opts.masterOnly || opts.permission === 'master_only'),
        date: opts.date || new Date().toISOString(),
        read: false,
    };

    // Never store or show notifications the current user is not authorized for
    if (currentUser && !canUserSeeNotification(entry)) return;

    if (entry.key) {
        const existingIdx = notifications.findIndex(n => n.key === entry.key);
        if (existingIdx !== -1) {
            const existing = notifications[existingIdx];
            if (existing.text === entry.text && existing.type === entry.type) {
                // Keep existing read state & metadata synced without spamming unread
                existing.targetTab = entry.targetTab;
                existing.permission = entry.permission;
                existing.action = entry.action;
                existing.adminOnly = entry.adminOnly;
                saveUserNotifications();
                renderNotifications();
                return;
            }
            // Count or message changed — replace at top as unread
            notifications.splice(existingIdx, 1);
        }
    }

    notifications.unshift(entry);
    if (notifications.length > 30) notifications.pop();

    saveUserNotifications();
    renderNotifications();
}

function notificationIcon(n) {
    if (n.action === 'open-whatsapp') return '💬';
    if (n.targetTab === 'security') return '🔒';
    if (n.targetTab === 'test-results') return '🔬';
    if (n.targetTab === 'pending-samples') return '🧪';
    if (n.targetTab === 'warehouse') return '📦';
    if (n.targetTab === 'transaction-history' || n.targetTab === 'financial-overview') return '💰';
    if (n.targetTab === 'day-close') return '🗓️';
    if (n.targetTab === 'physicians') return '🩺';
    if (n.targetTab === 'settings') return '⚙️';
    if (n.type === 'success' || n.type === 'ok') return '📈';
    if (n.type === 'danger') return '🚨';
    if (n.type === 'warn') return '⚠️';
    return '🔔';
}

function escapeNotifHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function renderNotifications() {
    const list = document.getElementById('notifications-list');
    const badge = document.getElementById('notif-badge');
    if (!list || !badge) return;

    // Only show notifications authorized for the currently logged-in user
    const visible = notifications.filter(canUserSeeNotification);
    const unreadCount = visible.filter(n => !n.read).length;

    if (unreadCount > 0) {
        badge.style.display = 'inline-block';
        badge.textContent = unreadCount > 99 ? '99+' : unreadCount;
    } else {
        badge.style.display = 'none';
    }

    if (visible.length === 0) {
        list.innerHTML = `<div style="padding: 20px; text-align: center; color: var(--muted); font-size: 13px;">${escapeNotifHtml(t('no_new_notifications', 'No new notifications'))}</div>`;
        return;
    }

    list.innerHTML = visible.map((n) => {
        const clickable = Boolean(n.targetTab || n.action);
        const destLabel = n.action === 'open-whatsapp'
            ? 'WhatsApp'
            : (n.targetTab ? getNotificationTabLabel(n.targetTab) : '');
        return `
            <div class="notif-item${clickable ? ' notif-clickable' : ''}${n.read ? '' : ' notif-unread'}"
                 data-notif-id="${escapeNotifHtml(n.id)}"
                 ${clickable ? `role="button" tabindex="0" onclick="handleNotificationClick('${escapeNotifHtml(n.id)}')"` : ''}>
                <div class="notif-body">
                    <span class="notif-icon">${notificationIcon(n)}</span>
                    <span class="notif-text">${escapeNotifHtml(n.text)}</span>
                </div>
                <div class="notif-meta">
                    <span>${new Date(n.date).toLocaleString()}</span>
                    ${destLabel ? `<span class="notif-dest-tag">${escapeNotifHtml(destLabel)} ➔</span>` : ''}
                </div>
            </div>
        `;
    }).join('');
}

function handleNotificationClick(notifId) {
    const n = notifications.find(item => item.id === notifId);
    if (!n || !canUserSeeNotification(n)) return;

    n.read = true;
    saveUserNotifications();
    renderNotifications();

    const dropdown = document.getElementById('notifications-dropdown');
    if (dropdown) dropdown.style.display = 'none';

    if (n.action === 'open-whatsapp') {
        if (typeof openWhatsAppTab === 'function') openWhatsAppTab();
        else if (typeof openWhatsAppModal === 'function') openWhatsAppModal();
        return;
    }

    if (n.targetTab) {
        showTab(n.targetTab);
        window.dispatchEvent(new CustomEvent(`lab:refresh-${n.targetTab}`));
    }

    // Deep-link into the exact modal/filter related to this notification
    if (n.action) {
        setTimeout(() => {
            if (n.action === 'open-approvals') {
                window.dispatchEvent(new CustomEvent('lab:open-pending-approvals'));
            } else if (n.action === 'open-failed-sends') {
                window.dispatchEvent(new CustomEvent('lab:open-failed-sends'));
            } else if (n.action && n.action.startsWith('highlight-failed-visits:')) {
                const rawIds = n.action.slice('highlight-failed-visits:'.length);
                const visitIds = rawIds.split(',').map(x => parseInt(x.trim(), 10)).filter(x => Number.isFinite(x) && x > 0);
                window.dispatchEvent(new CustomEvent('lab:highlight-failed-visits', { detail: { visitIds } }));
            } else if (n.action === 'open-suspended-sends') {
                window.dispatchEvent(new CustomEvent('lab:open-suspended-sends'));
            } else if (n.action && n.action.startsWith('highlight-recovered-visits:')) {
                const rawIds = n.action.slice('highlight-recovered-visits:'.length);
                const visitIds = rawIds.split(',').map(x => parseInt(x.trim(), 10)).filter(x => Number.isFinite(x) && x > 0);
                window.dispatchEvent(new CustomEvent('lab:highlight-recovered-visits', { detail: { visitIds } }));
            } else if (n.action === 'filter-unpaid-transactions') {
                window.dispatchEvent(new CustomEvent('lab:filter-unpaid-transactions'));
            } else if (n.action === 'filter-expired-warehouse') {
                window.dispatchEvent(new CustomEvent('lab:filter-expired-warehouse'));
            } else if (n.action === 'open-work-orders') {
                window.dispatchEvent(new CustomEvent('lab:open-work-orders'));
            } else if (n.action && n.action.startsWith('open-batch:')) {
                const batchId = parseInt(n.action.split(':')[1], 10);
                if (batchId) window.dispatchEvent(new CustomEvent('lab:open-warehouse-batch', { detail: { batchId } }));
            } else if (n.action === 'open-security-users') {
                window.dispatchEvent(new CustomEvent('lab:open-security-users'));
            }
        }, 60);
    }
}
window.handleNotificationClick = handleNotificationClick;

async function pollUserNotifications() {
    if (!currentUser) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false && !isLocalHostOrLan()) {
        updateOfflineStatusIndicator(true, false);
        return;
    }
    try {
        const response = await apiFetch('/api/notifications');
        if (!response.ok) return;
        const payload = await response.json();
        const items = Array.isArray(payload?.items) ? payload.items : [];
        const activeLiveKeys = new Set(Array.isArray(payload?.active_live_keys) ? payload.active_live_keys : []);

        // Remove stale live operational alerts whose underlying items were resolved
        const beforeLen = notifications.length;
        notifications = notifications.filter(n => !n.live || (n.key && activeLiveKeys.has(n.key)));
        if (notifications.length !== beforeLen) {
            saveUserNotifications();
            renderNotifications();
        }

        let hasUnreadAdminAlert = false;
        [...items].reverse().forEach(n => {
            const existingNotif = n.key ? notifications.find(existing => existing.key === n.key) : null;
            const isNew = !existingNotif || existingNotif.text !== n.message;
            addNotification(n.message, n.type || 'info', {
                key: n.key,
                live: Boolean(n.live),
                targetTab: n.target_tab || null,
                permission: n.permission || null,
                action: n.action || '',
                adminOnly: Boolean(n.admin_only),
                masterOnly: Boolean(n.master_only || n.permission === 'master_only'),
                date: n.created_at || new Date().toISOString(),
            });
            if (n.admin_notif_id) {
                hasUnreadAdminAlert = true;
                if (isNew) showAlert(n.message, n.type || 'info');
            } else if (n.toast_if_new && isNew) {
                showAlert(n.message, n.type || 'warn');
                if (n.action && (n.action.startsWith('highlight-recovered-visits:') || n.action.startsWith('highlight-failed-visits:'))) {
                    window.dispatchEvent(new CustomEvent('lab:refresh-test-results'));
                    if (!window.__deferDashboardCounterRefresh) {
                        window.dispatchEvent(new CustomEvent('lab:refresh-dashboard'));
                    }
                }
            }
        });

        if (hasUnreadAdminAlert) {
            await apiFetch('/api/auth/admin-notifications/mark-read', { method: 'POST' });
        }
    } catch (err) {
        console.warn('Notification poll failed:', err);
    }
}

let notifPollInterval = null;
function startNotificationPolling() {
    if (notifPollInterval) return;
    pollUserNotifications();
    notifPollInterval = setInterval(pollUserNotifications, 8000);
}
// Legacy alias
const startAdminNotificationPolling = startNotificationPolling;

function toggleNotifications(event) {
    if (event) event.stopPropagation(); // Prevent closing immediately
    const dropdown = document.getElementById('notifications-dropdown');

    if (dropdown.style.display === 'none') {
        dropdown.style.display = 'block';
        // Mark visible notifications as read when opened
        notifications.forEach(n => {
            if (canUserSeeNotification(n)) n.read = true;
        });
        saveUserNotifications();
        renderNotifications();
    } else {
        dropdown.style.display = 'none';
    }
}

function clearNotifications() {
    notifications = [];
    if (currentUser?.username) {
        localStorage.removeItem(getNotificationStorageKey());
    }
    localStorage.removeItem('lab_notifications');
    renderNotifications();
}

// Ensure notifications render on page load
document.addEventListener('DOMContentLoaded', renderNotifications);

// Close dropdowns if clicking outside
document.addEventListener('click', function(e) {
    const dropdown = document.getElementById('notifications-dropdown');
    if (dropdown && dropdown.style.display === 'block' && !e.target.closest('#topbar-profile-notif-wrapper')) {
        dropdown.style.display = 'none';
    }
    const gearMenu = document.getElementById('topbar-settings-menu');
    if (gearMenu && gearMenu.style.display === 'block' && !e.target.closest('#topbar-settings-wrapper')) {
        gearMenu.style.display = 'none';
    }
});

function toggleTopbarSettingsMenu(event) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('topbar-settings-menu');
    const notif = document.getElementById('notifications-dropdown');
    if (notif) notif.style.display = 'none';
    if (!menu) return;
    const nextOpen = menu.style.display !== 'block';
    menu.style.display = nextOpen ? 'block' : 'none';
    if (nextOpen) {
        syncTopbarSettingsMenuState();
    }
}
window.toggleTopbarSettingsMenu = toggleTopbarSettingsMenu;

function syncTopbarSettingsMenuState() {
    const langSw = document.getElementById('topbar-lang-switch');
    if (langSw) {
        langSw.checked = (localStorage.getItem('app_lang') || currentLang || 'EN').toUpperCase() === 'AR';
    }
    const secBtn = document.getElementById('topbar-security-shortcut');
    if (secBtn) {
        const eff = getEffectiveUser();
        const perms = eff?.permissions ? String(eff.permissions).split(',').map(p => p.trim()) : [];
        const canSec = isMasterUser() || (eff?.role || '').toLowerCase() === 'admin' || perms.includes('security');
        secBtn.style.display = canSec ? 'flex' : 'none';
    }
    const rmBtn = document.getElementById('topbar-remove-avatar-btn');
    if (rmBtn && currentUser) {
        const savedAvatar = currentUser.avatar_url || localStorage.getItem(`lab_user_avatar_${currentUser.username}`) || '';
        rmBtn.style.display = savedAvatar ? 'inline-flex' : 'none';
    }
}

function handleLangSwitchToggle(checkbox) {
    const nextLang = checkbox && checkbox.checked ? 'AR' : 'EN';
    const sel = document.getElementById('language-selector');
    if (sel) sel.value = nextLang;
    changeLanguage(nextLang);
    syncTopbarSettingsMenuState();
}
window.handleLangSwitchToggle = handleLangSwitchToggle;

function setUserPersonalTheme(themeName) {
    const safe = applyThemeToDOM(themeName);
    try { localStorage.setItem('theme', safe); } catch {}
    syncTopbarSettingsMenuState();
}
window.setUserPersonalTheme = setUserPersonalTheme;

function openAppearanceFromGear() {
    const menu = document.getElementById('topbar-settings-menu');
    if (menu) menu.style.display = 'none';
    setSubTabUrl('settings', 'appearance');
    showTab('settings', { subtab: 'appearance' });
    window.dispatchEvent(new CustomEvent('lab:subtab-changed', {
        detail: { tabName: 'settings', subtab: 'appearance' },
    }));
}
window.openAppearanceFromGear = openAppearanceFromGear;

function openAvatarPickerFromGear() {
    const input = document.getElementById('topbar-avatar-file-input');
    if (input) {
        input.value = '';
        input.click();
    }
}
window.openAvatarPickerFromGear = openAvatarPickerFromGear;

function _resizeAvatarImage(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Failed to read image'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('Invalid image file'));
            img.onload = () => {
                const maxDim = 140;
                const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
                const w = Math.max(1, Math.round(img.width * scale));
                const h = Math.max(1, Math.round(img.height * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (ctx) ctx.drawImage(img, 0, 0, w, h);
                resolve(canvas.toDataURL('image/jpeg', 0.82));
            };
            img.src = String(reader.result || '');
        };
        reader.readAsDataURL(file);
    });
}

async function handleAvatarFileChange(event) {
    const file = event?.target?.files?.[0];
    if (!file || !currentUser) return;
    try {
        const dataUrl = await _resizeAvatarImage(file);
        const res = await apiFetch('/api/auth/profile/avatar', {
            method: 'POST',
            body: JSON.stringify({ avatar_url: dataUrl }),
        });
        if (!res.ok) {
            const j = await res.json().catch(() => ({}));
            showAlert(j.error || 'Could not update profile picture.', 'error');
            return;
        }
        currentUser.avatar_url = dataUrl;
        try { localStorage.setItem(`lab_user_avatar_${currentUser.username}`, dataUrl); } catch {}
        updateUserInfo();
        const menu = document.getElementById('topbar-settings-menu');
        if (menu) menu.style.display = 'none';
        showAlert('Profile picture updated!', 'success');
    } catch (err) {
        showAlert('Could not process selected image.', 'error');
    }
}
window.handleAvatarFileChange = handleAvatarFileChange;

async function removeUserAvatar(event) {
    if (event) event.stopPropagation();
    if (!currentUser) return;
    try {
        await apiFetch('/api/auth/profile/avatar', {
            method: 'POST',
            body: JSON.stringify({ avatar_url: '' }),
        });
    } catch {}
    currentUser.avatar_url = '';
    try { localStorage.removeItem(`lab_user_avatar_${currentUser.username}`); } catch {}
    updateUserInfo();
    showAlert('Profile picture removed.', 'info');
}
window.removeUserAvatar = removeUserAvatar;

function openSecurityFromGear() {
    const menu = document.getElementById('topbar-settings-menu');
    if (menu) menu.style.display = 'none';
    showTab('security');
}
window.openSecurityFromGear = openSecurityFromGear;

function openChangePasswordModal() {
    const menu = document.getElementById('topbar-settings-menu');
    if (menu) menu.style.display = 'none';
    const modal = document.getElementById('change-password-modal');
    if (!modal) return;
    const cur = document.getElementById('own-pw-current');
    const nw = document.getElementById('own-pw-new');
    const cf = document.getElementById('own-pw-confirm');
    const err = document.getElementById('change-pw-error');
    if (cur) cur.value = '';
    if (nw) nw.value = '';
    if (cf) cf.value = '';
    if (err) {
        err.style.display = 'none';
        err.textContent = '';
    }
    modal.style.display = 'block';
    if (cur) setTimeout(() => cur.focus(), 50);
}
window.openChangePasswordModal = openChangePasswordModal;

function closeChangePasswordModal() {
    const modal = document.getElementById('change-password-modal');
    if (modal) modal.style.display = 'none';
}
window.closeChangePasswordModal = closeChangePasswordModal;

async function submitChangeOwnPassword(event) {
    if (event) event.preventDefault();
    const cur = (document.getElementById('own-pw-current')?.value || '');
    const nw = (document.getElementById('own-pw-new')?.value || '');
    const cf = (document.getElementById('own-pw-confirm')?.value || '');
    const errBox = document.getElementById('change-pw-error');
    const submitBtn = document.getElementById('own-pw-submit-btn');

    const showErr = (msg) => {
        if (errBox) {
            errBox.textContent = msg;
            errBox.style.display = 'block';
        } else {
            showAlert(msg, 'error');
        }
    };

    if (errBox) errBox.style.display = 'none';
    if (!cur || !nw) {
        showErr('Please fill in all password fields.');
        return;
    }
    if (nw !== cf) {
        showErr('New password and confirmation do not match.');
        return;
    }

    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Updating...';
    }
    try {
        const res = await apiFetch('/api/auth/change-own-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ current_password: cur, new_password: nw }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showErr(data.error || 'Could not change password.');
            return;
        }
        closeChangePasswordModal();
        showAlert(data.message || 'Password updated successfully!', 'success');
    } catch {
        showErr('Network error while updating password.');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Update Password';
        }
    }
}
window.submitChangeOwnPassword = submitChangeOwnPassword;

function updateUserInfo() {
    const userInfoDiv = document.getElementById('user-info');
    const avatarContent = document.getElementById('topbar-avatar-content');
    if (currentUser && userInfoDiv) {
        const displayRole = isRealMasterUser() ? 'master' : (currentUser.role || 'user');
        const sim = window._viewAsSimulation;
        const simBadge = sim
            ? ` <span class="pill warn" style="margin-left:6px; font-size:11px; padding:2px 8px;" title="Previewing interface with this account's exact permissions">👁️ Viewing as: ${_escapeSyncHtml(sim.username)} (${_escapeSyncHtml(sim.role)})</span>`
            : '';
        userInfoDiv.innerHTML = `<span class="topbar-user-name">${_escapeSyncHtml(currentUser.username)}</span><span class="topbar-user-role">${_escapeSyncHtml(displayRole)}</span>${simBadge}`;

        if (avatarContent) {
            const avatarSrc = currentUser.avatar_url || localStorage.getItem(`lab_user_avatar_${currentUser.username}`) || '';
            if (avatarSrc) {
                avatarContent.innerHTML = `<img src="${_escapeSyncHtml(avatarSrc)}" alt="Avatar" style="width:100%;height:100%;object-fit:cover;border-radius:50%;display:block;" />`;
            } else {
                const rawName = String(currentUser.username || 'U').replace(/^lab_|^clnc_/i, '').trim();
                const parts = rawName.split(/[_\s.-]+/).filter(Boolean);
                const initials = parts.length >= 2
                    ? (parts[0][0] + parts[1][0]).toUpperCase()
                    : rawName.slice(0, 2).toUpperCase() || 'U';
                avatarContent.textContent = initials;
            }
        }
        syncTopbarSettingsMenuState();
    }
}

async function initApp() {
    await fetchCurrentUser(); 
    
    setupUIForRole();
    
    document.querySelector('.sidebar').style.visibility = 'visible'; 
}

// Set by setupUIForRole() below, read by the Visit Results modal (renderVisitResultsModal)
// to decide whether to show its "Approve & Send" action — kept as a global rather than
// recomputed locally there so both places can never disagree about who's allowed to approve.
let userCanApproveResults = false;
window._viewAsSimulation = null;

function isRealMasterUser() {
    return Boolean(
        currentUser && (
            currentUser.is_master === true ||
            String(currentUser.id || '').startsWith('master_') ||
            (currentUser.role || '').toLowerCase() === 'lab_master' ||
            (currentUser.username || '').toLowerCase() === 'lab_master'
        )
    );
}
window.isRealMasterUser = isRealMasterUser;

function getEffectiveUser() {
    if (isRealMasterUser() && window._viewAsSimulation) {
        const sim = window._viewAsSimulation;
        return {
            id: sim.id,
            username: sim.username,
            role: sim.role,
            is_master: false,
            is_simulated: true,
            permissions: Array.isArray(sim.permissions) ? sim.permissions.join(',') : String(sim.permissions || ''),
        };
    }
    return currentUser;
}
window.getEffectiveUser = getEffectiveUser;

function isMasterUser() {
    const eff = getEffectiveUser();
    return Boolean(
        eff && !eff.is_simulated && (
            eff.is_master === true ||
            String(eff.id || '').startsWith('master_') ||
            (eff.role || '').toLowerCase() === 'lab_master' ||
            (eff.username || '').toLowerCase() === 'lab_master'
        )
    );
}

function getCurrentRoleSlug() {
    if (currentUser && currentUser.role_slug) return currentUser.role_slug;
    if (isMasterUser()) return 'master';
    const r = (currentUser?.role || '').trim().toLowerCase();
    if (r === 'admin') return 'admin';
    if (!r || r === 'user') return 'user';
    return r.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'user';
}

const activeSubTabs = {};

function parseAppRoute() {
    const parts = (window.location.pathname || '').split('/').filter(Boolean);
    return {
        roleSlug: parts[0] ? parts[0].toLowerCase() : '',
        tab: parts[1] ? parts[1].toLowerCase() : '',
        subtab: parts[2] ? parts[2].toLowerCase() : '',
    };
}

function buildAppUrl(tabName, subTabName) {
    const slug = getCurrentRoleSlug();
    const cleanTab = (tabName || '').trim().toLowerCase();
    const cleanSub = (subTabName || '').trim().toLowerCase();
    if (!cleanTab) return `/${slug}`;
    return cleanSub ? `/${slug}/${cleanTab}/${cleanSub}` : `/${slug}/${cleanTab}`;
}

function syncAppUrl(tabName, subTabName, replace = false) {
    if (!currentUser || !tabName) return;
    const targetUrl = buildAppUrl(tabName, subTabName);
    if (window.location.pathname === targetUrl) return;
    try {
        if (replace) {
            window.history.replaceState({ tab: tabName, subtab: subTabName || '' }, '', targetUrl);
        } else {
            window.history.pushState({ tab: tabName, subtab: subTabName || '' }, '', targetUrl);
        }
    } catch {}
}

function setSubTabUrl(tabName, subTabName, replace = false) {
    if (!tabName) return;
    const cleanSub = (subTabName || '').trim().toLowerCase();
    activeSubTabs[tabName] = cleanSub;
    const tabEl = document.getElementById(tabName);
    if (tabEl && tabEl.classList.contains('active')) {
        syncAppUrl(tabName, cleanSub, replace);
    }
}

function getInitialSubTab(tabName) {
    const route = parseAppRoute();
    if (route.tab === (tabName || '').toLowerCase() && route.subtab) {
        return route.subtab;
    }
    return activeSubTabs[tabName] || null;
}

window.setSubTabUrl = setSubTabUrl;
window.getInitialSubTab = getInitialSubTab;

window.addEventListener('popstate', () => {
    const route = parseAppRoute();
    if (!route.tab) return;
    const tabBtn = document.querySelector(`.nav-tab[data-tab="${route.tab}"]`);
    if (tabBtn && tabBtn.style.display !== 'none') {
        if (route.subtab) activeSubTabs[route.tab] = route.subtab;
        showTab(route.tab, { skipHistory: true, subtab: route.subtab || '' });
        window.dispatchEvent(new CustomEvent('lab:subtab-changed', {
            detail: { tabName: route.tab, subtab: route.subtab || '' },
        }));
    }
});

function userCanPairWhatsApp() {
    const eff = getEffectiveUser();
    if (!eff) return false;
    if (isMasterUser()) return true;
    const perms = eff.permissions
        ? eff.permissions.split(',').map(p => p.trim()).filter(Boolean)
        : [];
    return perms.includes('whatsapp_pairing');
}

function userCanViewCameras() {
    const eff = getEffectiveUser();
    if (!eff) return false;
    if (isMasterUser()) return true;
    const perms = eff.permissions
        ? eff.permissions.split(',').map(p => p.trim()).filter(Boolean)
        : [];
    return perms.includes('cameras');
}

let _lastMessagingMethod = 'whatsapp';
let _camerasEnabled = true;

function handleSidebarBrandClick() {
    if (!isMasterUser()) return;
    setSubTabUrl('settings', 'identity');
    showTab('settings', { subtab: 'identity' });
    window.dispatchEvent(new CustomEvent('lab:subtab-changed', {
        detail: { tabName: 'settings', subtab: 'identity' },
    }));
}

function updateSidebarBrandInteractivity() {
    const brandEl = document.getElementById('sidebar-brand');
    if (!brandEl) return;
    if (isMasterUser()) {
        brandEl.classList.add('brand-clickable');
        brandEl.title = t('settings.edit_lab_identity_hint', 'Edit Lab Identity & Branding (Settings)');
    } else {
        brandEl.classList.remove('brand-clickable');
        brandEl.removeAttribute('title');
    }
}

function updateTopbarWhatsAppButton() {
    const waButton = document.getElementById('topbar-wa-btn');
    if (!waButton) return;
    const canPair = userCanPairWhatsApp();
    const isWhatsApp = _lastMessagingMethod !== 'sms';
    waButton.style.display = (canPair && isWhatsApp) ? 'inline-flex' : 'none';
}

function updateTopbarCamerasButton() {
    const camButton = document.getElementById('topbar-cameras-btn');
    if (!camButton) return;
    const canView = userCanViewCameras();
    const allowed = canView && (_camerasEnabled || isMasterUser());
    camButton.style.display = allowed ? 'inline-flex' : 'none';
}

function openCamerasMonitorWindow() {
    if (!userCanViewCameras()) {
        showAlert(
            t('alerts.cameras_denied', 'Permission denied: Cameras access must be granted in Security → Manage Access.'),
            'error'
        );
        return;
    }
    const slug = getCurrentRoleSlug();
    window.open(`/${slug}/cameras`, '_blank', 'noopener');
}

function setupUIForRole() {
    const eff = getEffectiveUser();
    const isMaster = isMasterUser();
    const permissions = eff?.permissions
        ? eff.permissions.split(',').map(p => p.trim()).filter(Boolean)
        : [];
    const allTabs = document.querySelectorAll('.nav-tab');
    let firstAllowedTab = null;

    allTabs.forEach(tab => {
        const tabName = tab.getAttribute('data-tab');
        const masterOnly = tab.getAttribute('data-master-only') === '1' || tabName === 'tiers';

        // 1. Masters ALWAYS see every tab
        if (isMaster) {
            tab.style.display = 'flex';
            if (!firstAllowedTab) firstAllowedTab = tabName;
        // 2. Master-only tabs (e.g. Tiers) are strictly hidden from non-masters
        } else if (masterOnly) {
            tab.style.display = 'none';
        // 3. Non-masters (including admins) only see their granted permissions
        } else if (permissions.includes(tabName)) {
            tab.style.display = 'flex';
            if (!firstAllowedTab) firstAllowedTab = tabName;
        } else {
            tab.style.display = 'none';
        }
    });

    // Hide empty collapsible nav groups (and legacy nav-section-label if any)
    document.querySelectorAll('.nav-group').forEach(group => {
        const visibleChild = Array.from(group.querySelectorAll('.nav-tab')).some(btn => btn.style.display !== 'none');
        group.style.display = visibleChild ? '' : 'none';
    });
    document.querySelectorAll('.nav-section-label').forEach(header => {
        let sibling = header.nextElementSibling;
        let anyVisible = false;
        while (sibling && sibling.classList.contains('nav-tab')) {
            if (sibling.style.display !== 'none') { anyVisible = true; break; }
            sibling = sibling.nextElementSibling;
        }
        header.style.display = anyVisible ? '' : 'none';
    });
    syncTopbarSettingsMenuState();

    const route = parseAppRoute();
    const requestedTabBtn = route.tab ? document.querySelector(`.nav-tab[data-tab="${route.tab}"]`) : null;
    const dashboardTab = document.querySelector('.nav-tab[data-tab="dashboard"]');

    if (route.tab && requestedTabBtn && requestedTabBtn.style.display !== 'none') {
        if (route.subtab) {
            activeSubTabs[route.tab] = route.subtab;
        }
        showTab(route.tab, { replace: true, subtab: route.subtab || activeSubTabs[route.tab] || '' });
        if (route.subtab) {
            window.dispatchEvent(new CustomEvent('lab:subtab-changed', { detail: { tabName: route.tab, subtab: route.subtab } }));
        }
    } else if (dashboardTab && dashboardTab.style.display !== 'none') {
        showTab('dashboard', { replace: true });
    } else if (firstAllowedTab) {
        showTab(firstAllowedTab, { replace: true });
    }

    userCanApproveResults = isMaster || permissions.includes('approve_results');
    const checkApprovalsBtn = document.getElementById('check-approvals-btn');
    if (checkApprovalsBtn) checkApprovalsBtn.style.display = userCanApproveResults ? 'inline-block' : 'none';
    updateTopbarWhatsAppButton();
    updateTopbarCamerasButton();
    updateSidebarBrandInteractivity();
}
// function setupUIForRole() {
//     const permissions = currentUser?.permissions ? currentUser.permissions.split(',') : [];
//     const allTabs = document.querySelectorAll('.nav-tab');
//     let firstAllowedTab = null;
//     allTabs.forEach(tab => {
//         const tabName = tab.getAttribute('data-tab');

//         // Logic: Admins see all, others see only what is permitted
//         if (currentUser?.role === 'lab_master') {
//             tab.style.display = 'block'; // Make visible
//             if (!firstAllowedTab) firstAllowedTab = tabName;
//         } else if (tabName === 'security') {
//             // Every user-management/permissions route it leads to is @admin_required on the
//             // backend (not gated by a 'security' UserPermission key — that key doesn't
//             // exist), so there's no permission a non-admin could be granted that would make
//             // this tab do anything but 403. Hide it for non-admins unconditionally instead
//             // of going through the generic permissions.includes() path below.
//             tab.style.display = 'none';
//         } else if (permissions.includes(tabName)) {
//             tab.style.display = 'block'; // Make visible
//             if (!firstAllowedTab) firstAllowedTab = tabName;
//         } else {
//             tab.style.display = 'none'; // Keep hidden
//         }
//     });
//     // A skinConfig-driven category header (renderSidebar()) shouldn't float above a group of
//     // screens that all just got hidden by permission — hide the header too whenever none of
//     // the .nav-tab buttons immediately following it (until the next header) are visible.
//     document.querySelectorAll('.nav-section-label').forEach(header => {
//         let sibling = header.nextElementSibling;
//         let anyVisible = false;
//         while (sibling && sibling.classList.contains('nav-tab')) {
//             if (sibling.style.display !== 'none') { anyVisible = true; break; }
//             sibling = sibling.nextElementSibling;
//         }
//         header.style.display = anyVisible ? '' : 'none';
//     });

//     const dashboardTab = document.querySelector('.nav-tab[data-tab="dashboard"]');

//     // If the dashboard is hidden for this user, but there is another allowed tab, switch to it immediately
//     if (dashboardTab && dashboardTab.style.display === 'none' && firstAllowedTab) {
//         showTab(firstAllowedTab);
//     }
//     console.log("Current Permissions:", permissions)

//     // Test Results > Check — gated by its own permission, independent of the "test-results"
//     // tab permission itself, so a tab-visible user doesn't automatically get to approve.
//     userCanApproveResults = currentUser?.role === 'admin' || currentUser?.role === 'lab_master' || permissions.includes('approve_results');
//     const checkApprovalsBtn = document.getElementById('check-approvals-btn');
//     if (checkApprovalsBtn) checkApprovalsBtn.style.display = userCanApproveResults ? 'inline-block' : 'none';
// }
const VALID_THEMES = ['dark', 'light', 'midnight-teal', 'royal-obsidian', 'emerald-noir', 'arctic-pearl', 'warm-ivory'];
let _activeCoverUrl = '';

function applyCoverBackgroundToDOM(coverUrl) {
    if (coverUrl !== undefined) _activeCoverUrl = coverUrl || '';
    if (!_activeCoverUrl) return;
    const isLight = document.body.classList.contains('light-mode');
    const overlay = isLight
        ? 'linear-gradient(135deg, rgba(241, 245, 249, 0.84) 0%, rgba(226, 232, 240, 0.90) 100%)'
        : 'linear-gradient(135deg, rgba(15, 23, 42, 0.72) 0%, rgba(6, 16, 30, 0.88) 100%)';
    document.body.style.backgroundImage = `${overlay}, url('${_activeCoverUrl}')`;
    document.body.style.backgroundSize = 'cover';
    document.body.style.backgroundPosition = 'center';
    document.body.style.backgroundAttachment = 'fixed';
    document.body.style.backgroundRepeat = 'no-repeat';
}

function applyThemeToDOM(themeName) {
    const safeTheme = VALID_THEMES.includes(themeName) ? themeName : 'dark';
    const isLight = safeTheme === 'light' || safeTheme === 'arctic-pearl' || safeTheme === 'warm-ivory';

    if (isLight) {
        document.body.classList.add('light-mode');
    } else {
        document.body.classList.remove('light-mode');
    }

    if (safeTheme === 'dark' || safeTheme === 'light') {
        document.body.removeAttribute('data-theme');
    } else {
        document.body.setAttribute('data-theme', safeTheme);
    }
    if (_activeCoverUrl) {
        applyCoverBackgroundToDOM(_activeCoverUrl);
    }
    return safeTheme;
}

document.addEventListener('DOMContentLoaded', () => {
    const savedTheme = localStorage.getItem('theme');
    if (savedTheme) {
        applyThemeToDOM(savedTheme);
    }
});

// Set a specific theme palette (or 'dark' default) and sync to localStorage + database
async function setTheme(themeName) {
    const safeTheme = applyThemeToDOM(themeName);
    localStorage.setItem('theme', safeTheme);

    try {
        await apiFetch('/api/lab/settings/theme', {
            method: 'POST',
            body: JSON.stringify({ theme: safeTheme })
        });
    } catch (error) {
        console.error('Failed to sync theme to database:', error);
    }
    return safeTheme;
}

// Legacy toggle helper kept for backward compatibility
async function toggleTheme() {
    const isCurrentlyLight = document.body.classList.contains('light-mode');
    await setTheme(isCurrentlyLight ? 'midnight-teal' : 'arctic-pearl');
}
// if (localStorage.getItem('theme') === 'light') document.body.classList.add('light-mode');

function showTab(tabName, opts = {}) {
    // Only screens skins.json actually knows about are gated here — an id like
    // 'client-history' (a sub-screen/modal, not a top-level nav entry) is never in
    // resolvedSkin.allScreenIds, so it's untouched and always allowed through.
    if (resolvedSkin.allScreenIds.has(tabName) && !resolvedSkin.enabledScreenIds.has(tabName)) {
        console.warn(`showTab: "${tabName}" is disabled (or missing a dependency) in skins.json, ignoring.`);
        return;
    }

    document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
    document.querySelectorAll('.nav-tab').forEach(tab => tab.classList.remove('active'));

    const activeContent = document.getElementById(tabName);
    const activeTab = document.querySelector(`.nav-tab[data-tab="${tabName}"]`);

    if (activeContent) activeContent.classList.add('active');
    if (activeTab) {
        activeTab.classList.add('active');
        // Automatically expand parent collapsible menu group when navigating to a sub-section
        const parentGroup = activeTab.closest('.nav-group');
        if (parentGroup && !parentGroup.classList.contains('is-expanded')) {
            const catId = parentGroup.getAttribute('data-category');
            if (catId) toggleNavGroup(catId, true);
            else parentGroup.classList.add('is-expanded');
        }
    }

    const activeSub = opts.subtab !== undefined ? opts.subtab : (activeSubTabs[tabName] || '');
    if (!opts.skipHistory) {
        syncAppUrl(tabName, activeSub, Boolean(opts.replace));
    }

    window.dispatchEvent(new CustomEvent('lab:tab-changed', { detail: { tabName, subtab: activeSub } }));
    logTabView(tabName);

    // Switch statement triggers the correct drawing function for the active tab!
    switch(tabName) {
        // 'dashboard' migrated to React (frontend-lab/src/islands/DashboardTab) — it
        // re-fetches and resets its own drill-down view on this same nav-tab click (see its
        // useEffect), no per-tab-click trigger needed here.
        // 'clients' and 'add-client' migrated to React (frontend-lab/src/islands/ClientsTab,
        // frontend-lab/src/islands/AddClientTab) — each has its own self-attached nav-tab
        // click listener (AddClientTab's also replicates the old `if (!editingClientId)
        // resetClientForm()` guard), no per-tab-click trigger needed here.
        // 'pending-samples' migrated to React (frontend-lab/src/islands/PendingSamplesTab) —
        // it clears its own filters and re-fetches on this same nav-tab click (see its
        // useEffect), no per-tab-click trigger needed here.
        // 'test-results' migrated to React (frontend-lab/src/islands/TestResultsTab) — it
        // clears its own filters and re-fetches on this same nav-tab click, no per-tab-click
        // trigger needed here.
        case 'client-history': loadClientHistory(); break;
        // 'reports' migrated to React (frontend-lab/src/islands/ReportsTab) — it re-fetches
        // and clears its own filters on this same nav-tab click (see its useEffect), no
        // per-tab-click trigger needed here.
        // 'test-list' migrated to React (frontend-lab/src/islands/TestListTab) and
        // 'price-check' migrated to React (frontend-lab/src/islands/PriceCheckTab) — both
        // mount once and manage their own data/state, no per-tab-click trigger needed.
        // 'transaction-history' migrated to React (frontend-lab/src/islands/TransactionHistoryTab)
        // — it doesn't clear its own date/unpaid-only filters on this same nav-tab click
        // (matching the vanilla filterTransactions(), which never did either — only the
        // "Clear Filter" button did), just resets to page 1 and re-fetches (see its useEffect).
        // 'financial-overview' migrated to React (frontend-lab/src/islands/FinancialOverviewTab)
        // — it has its own self-attached nav-tab click listener, no per-tab-click trigger
        // needed here.
        case 'warehouse': fetchWarehouseData(); break;
        // 'hr-management' migrated to React (frontend-lab/src/islands/HREmployeesTab) — it
        // fetches on mount and polls independently, no per-tab-click trigger needed.
        // 'statistics' migrated to React (frontend-lab/src/islands/StatisticsTab) — it
        // listens for clicks on this same nav-tab button itself (see its useEffect).
        // 'activity-log' migrated to React (frontend-lab/src/islands/ActivityLogTab) —
        // same self-attached nav-tab click listener pattern.
    }
}

// --- DASHBOARD UPDATES ---
// Dashboard's own KPI badges/latest-clients table/demand chart migrated to React — see
// frontend-lab/src/islands/DashboardTab. Tech Screen's #tech-count-pending/-finished badges
// (formerly updateTechScreenBadges(), a side effect of the vanilla updateDashboard() before
// that) are now computed by frontend-lab/src/islands/TechScreenTab from its own fetched data.
// --- UPGRADED DASHBOARD TABLE LOGIC ---

// Clients list + Add/Edit Patient form migrated to React — see
// frontend-lab/src/islands/ClientsTab and frontend-lab/src/islands/AddClientTab. This used to
// reach directly into #client-form's DOM; now it just dispatches the same 'lab:edit-client'
// CustomEvent AddClientTab listens for (ClientsTab's own "Add New Patient" button dispatches
// { clientId: null } directly for the same reason) and lets showTab() handle visibility —
// still called unchanged from Tech Screen/Pending Samples row actions and from
// DashboardTab's window.quickEditPatient bridge.
function quickEditPatient(clientId) {
    window.dispatchEvent(new CustomEvent('lab:edit-client', { detail: { clientId } }));
    showTab('add-client');
}
// showDashboardTable()/resetDashboardView()/goToDashboardPage()/onDashboardFilterChange()/
// fetchDashboardVisitsPage()/renderDashboardTable() (and the dashboardTablePage/
// currentDashboardTableType state they shared) migrated to React — see
// frontend-lab/src/islands/DashboardTab.

// Notice the critical 'fileIndex = 0' parameter!
function printPDFReport(visitId, fileIndex = 0) {
    const visit = allVisits.find(v => v.visit_id === visitId);

    if (!visit || !visit.report_url) {
        showAlert(t('no_results_report_yet', 'Error: No results report generated yet!'), 'error');
        return;
    }

    // 1. Split the comma-separated string from the database
    const reportUrls = visit.report_url.split(',').filter(url => url.trim() !== '');

    // 2. Use the exact fileIndex sent from the dropdown button you clicked
    const safeIndex = (fileIndex >= 0 && fileIndex < reportUrls.length) ? fileIndex : 0;
    
    // Grab that specific file's URL
    let finalUrl = reportUrls[safeIndex].trim();

    // Ensure absolute routing
    if (!finalUrl.startsWith('/')) {
        finalUrl = '/' + finalUrl;
    }

    // 3. THE CACHE BUSTER: Force the browser to treat this as a brand-new file
    // By adding a unique timestamp, Firefox/Chrome cannot use the old cached PDF!
    const cacheBusterUrl = finalUrl + "?t=" + new Date().getTime();

    showAlert(t('sending_to_printer', 'Sending Document to printer...'), 'info');

    // 4. PRINTING ENGINE
    // If you are using Print.js:
    if (typeof printJS !== 'undefined') {
        printJS({
            printable: cacheBusterUrl,
            type: 'pdf',
            showModal: true 
        });
    } else {
        // If you are NOT using Print.js, fallback to the hidden iframe trick
        let printIframe = document.getElementById('hidden-pdf-printer');
        
        // Destroy the old iframe completely so memory is cleared
        if (printIframe) {
            printIframe.remove();
        }

        // Build a fresh one
        printIframe = document.createElement('iframe');
        printIframe.id = 'hidden-pdf-printer';
        printIframe.style.visibility = 'hidden';
        printIframe.style.position = 'absolute';
        printIframe.style.width = '0px';
        printIframe.style.height = '0px';
        printIframe.style.border = 'none';
        document.body.appendChild(printIframe);

        // Set the source to our fresh, cache-busted URL
        printIframe.src = cacheBusterUrl;

        printIframe.onload = function() {
            try {
                printIframe.contentWindow.focus();
                printIframe.contentWindow.print();
            } catch (error) {
                console.error("Browser blocked background printing:", error);
                window.open(cacheBusterUrl, '_blank');
            }
        };
    }
}

// buildAdminTableHTML()/toggleAllVisitCheckboxes()/updateBulkDeleteVisitsButton()/
// handleBulkDeleteVisits() — the shared visit-table renderer + its bulk-select/delete
// machinery, formerly used by Dashboard, Tech Screen, and Pending Samples — are gone now that
// all three are React (see frontend-lab/src/islands/DashboardTab/VisitsTable.tsx, which each
// of their own islands uses).

// --- CLIENT MANAGEMENT ---
// Patient Directory (list) + Add/Edit Patient form migrated to React — see
// frontend-lab/src/islands/ClientsTab and frontend-lab/src/islands/AddClientTab.
// quickEditPatient() above is the one piece still shared with this file (Tech Screen/Pending
// Samples row actions); everything else that used to live here (searchClients/
// fetchClientsPage/displayClients/viewClient/resetClientForm/handleAddClient, and the
// clientsPage/editingClientId/currentClientDetails state they shared) is gone.

// --- OTHER TABS (CONVERTED TO TABLES) ---

// loadPendingSamples() migrated to React (frontend-lab/src/islands/PendingSamplesTab) — its
// own nav-tab click listener clears filters itself.

// loadTestResults() migrated to React (frontend-lab/src/islands/TestResultsTab) — its own
// nav-tab click listener clears filters itself.

function loadClientHistory() {
    const listDiv = document.getElementById('client-history-list');
    if (clients.length === 0) {
        listDiv.innerHTML = `<p style="color: var(--muted);">${t('empty_no_history', 'No history available.')}</p>`;
        return;
    }
    
    let rows = clients.map(c => `
        <tr>
            <td><strong>2024${String(c.id).padStart(4, '0')}</strong></td>
            <td>${c.first_name} ${c.last_name}</td>
            <td style="color: var(--muted)">${c.date_of_birth}</td>
            <td><span class="pill info">${c.status || 'Active'}</span></td>
            <td style="color: var(--muted)">${formatCairoDateTime(c.updated_at, false).split(' ')[0]}</td>
            <td style="text-align: right;"><button class="btn ghost" onclick="viewClient(${c.id})">View Record</button></td>
        </tr>
    `).join('');

    listDiv.innerHTML = `<div class="table-container"><table><thead><tr><th>Code</th><th>Patient</th><th>DOB</th><th>Status</th><th>Last Updated</th><th style="text-align:right;">Action</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// "Master Patient Directory & Reports" (reports tab) migrated to React —
// frontend-lab/src/islands/ReportsTab, mounted by react/lab-islands.js.

async function downloadLabReport(clientId) {
    try {
        const response = await apiFetch(`/api/clients/${clientId}/lab-report`, {
            method: 'GET'
        });
        
        if (response.ok) {
            const blob = await response.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `lab_report_${clientId}.pdf`;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);
        } else {
            showAlert(t('report_download_failed', 'Failed to download report'), 'error');
        }
    } catch (error) {
        showAlert(t('report_download_error', 'Error downloading report: {msg}', {msg: error.message}), 'error');
    }
}

// Tech Screen (showTechTable()/goToTechTablePage()/renderTechTable(), and the
// currentTechTableType/techTablePage state they shared) migrated to React — see
// frontend-lab/src/islands/TechScreenTab. markSampleCollected() (the "Collect Sample" button
// buildAdminTableHTML() used to render) is gone too — Dashboard/Pending Samples/Tech Screen
// each now call PUT /api/visits/<id>/collect directly and refresh their own state.

function populateSettingsForm(settings) {
    if (!settings) return;
    
    // Safely loop through any settings data coming from your Python backend
    Object.keys(settings).forEach(key => {
        const inputElement = document.getElementById(key);
        
        // ONLY try to set the value if the element actually exists in the HTML
        if (inputElement) {
            inputElement.value = settings[key];
        }
    });
}

async function handleUpdateLabConfig(e) {
    e.preventDefault();
    
    const formData = new FormData(document.getElementById('lab-config-form'));
    const data = Object.fromEntries(formData);
    
    try {
        const response = await apiFetch('/api/lab/config', {
            method: 'PUT',
            body: JSON.stringify(data),
            headers: { 'Content-Type': 'application/json' }
        });
        
        if (response.ok) {
            showAlert(t('lab_config_updated', 'Lab configuration updated successfully!'), 'success');
            await loadInitialData();
        } else {
            showAlert(t('lab_config_update_failed', 'Failed to update configuration'), 'error');
        }
    } catch (error) {
        showAlert(t('generic_error_prefix', 'Error: {msg}', {msg: error.message}), 'error');
    }
}

// updateBulkDeleteButton()/toggleSelectAll()/handleBulkDelete() (Clients list bulk-delete —
// not shared with any other tab) migrated to React — see
// frontend-lab/src/islands/ClientsTab/ClientsTab.tsx.

async function logout(isPolicyTriggered = false) {
    if (isLoggingOut && !isPolicyTriggered) return;
    isLoggingOut = true;

    try {
        // Only send "offline" if it's a manual user logout
        if (!isPolicyTriggered && currentUser && currentUser.username) {
            await fetch('/api/auth/presence', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'offline', username: currentUser.username })
            });
        }
        
        // Destroys the backend session cookie
        await fetch('/api/auth/logout', { method: 'POST' });
        try { sessionStorage.removeItem('lab_sidebar_nav_html'); } catch {}
        
    } catch (err) {
        console.error("Logout cleanup failed, proceeding to redirect.");
    }

    // Redirect to login
    window.location.replace('/login');
}

function showAlert(message, type) {
    const container = document.getElementById('alert-container');
    const alertDiv = document.createElement('div');
    alertDiv.style.cssText = `
        padding: 15px;
        margin-bottom: 10px;
        border-radius: 8px;
        background: ${type === 'success' ? '#d1fae5' : '#fee2e2'};
        border: 1px solid ${type === 'success' ? '#6ee7b7' : '#fca5a5'};
        color: ${type === 'success' ? '#065f46' : '#7f1d1d'};
        animation: slideIn 0.3s ease-out;
    `;
    alertDiv.textContent = message;
    
    container.appendChild(alertDiv);
    
    setTimeout(() => {
        alertDiv.remove();
    }, 5000);
}

function performDailyReset() {
    if (confirm(t('confirm_daily_reset', 'Are you sure you want to perform a daily reset? This will reset sample statuses.'))) {
        showAlert(t('daily_reset_done', 'Daily reset performed'), 'success');
        // Implementation would go here
    }
}

// Search functions
// searchPendingSamples()/fetchPendingSamplesPage()/goToPendingSamplesPage()/
// updateBulkFinishButton()/handleBulkFinish() (and the pendingSamplesPage state they shared)
// migrated to React — see frontend-lab/src/islands/PendingSamplesTab. Note for whoever
// migrates Tech Screen next: updateBulkFinishButton()/handleBulkFinish() here read a
// `.pending-checkbox` class that buildAdminTableHTML() never actually rendered (it always
// used `.visit-checkbox`), so "Finish Selected" never worked in the vanilla app either —
// PendingSamplesTab's extraBulkAction on VisitsTable is a from-scratch (but intent-faithful)
// fix, not a port of working code.
// --- PDF GENERATOR WORKFLOW ---
async function downloadClientHistoryPDF(clientId) {
    try {
        showAlert(t('pdf_generating', 'Generating PDF report. Please wait...'), 'info');
        
        // This calls the specific client PDF route in your backend
        const response = await fetch(`/api/clients/${clientId}/report`, { 
            method: 'POST',
            headers: {
                'X-App-Mode': currentWorkspace
            }
        });
        
        if (!response.ok) {
            throw new Error('Failed to generate PDF from server.');
        }
        
        // Convert response to a blob and trigger browser download
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a'); 
        a.href = url; 
        
        // Name the file dynamically based on the client ID
        a.download = `patient_2024${String(clientId).padStart(4, '0')}_history.pdf`;
        
        document.body.appendChild(a); 
        a.click(); 
        window.URL.revokeObjectURL(url);
        
        showAlert(t('report_downloaded', 'Report downloaded successfully!'), 'success');
        
    } catch (error) { 
        console.error(error);
        showAlert(t('pdf_generate_error', 'Error generating PDF report.'), 'error'); 
    }
}

// searchTestResults()/goToTestResultsPage()/fetchTestResultsPage() (and the testResultsPage
// state they shared) migrated to React — see frontend-lab/src/islands/TestResultsTab.

// --- Test Results > Check: approve results held back by LabConfig.require_results_approval
// (see save_results()/upload_report() in the backend) before their WhatsApp/SMS message
// sends. Gated by the 'approve_results' permission — see setupUIForRole(). ---

// openPendingApprovalModal()/renderPendingApprovalList()/closePendingApprovalModal()/
// toggleAllApprovalRows()/approveSelectedResults() migrated to React — see
// frontend-lab/src/islands/TestResultsTab's own approval modal, which calls
// window.approveVisitsAndNotify() below directly instead of reimplementing it.

// Shared core for both bulk approval (Test Results > Check) and single-visit approval (the
// Visit Results modal's "Approve & Send" button) — POSTs to /api/visits/approve, sends the
// results-ready message for every returned visit that has a phone on file, and surfaces one
// aggregate summary toast rather than one per visit. Returns true on success so callers know
// whether to close their own modal; always refreshes the visible data either way it can.
async function approveVisitsAndNotify(body) {
    let data;
    try {
        const response = await apiFetch('/api/visits/approve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        data = await response.json();
        if (!response.ok || !data.success) {
            showAlert(data.error || t('network_error_occurred', 'Network error occurred.'), 'error');
            return false;
        }
    } catch (error) {
        console.error('Approve failed:', error);
        showAlert(t('network_error_occurred', 'Network error occurred.'), 'error');
        return false;
    }

    if (data.offline_queued) {
        showAlert(
            '🚩 Approved locally (Offline) — approval & WhatsApp report delivery are suspended/queued and will auto-send when internet returns.',
            'warn'
        );
        await loadInitialData();
        return true;
    }

    let sent = 0, skipped = 0, failed = 0, suspended = 0;
    const failureDetails = [];
    for (const result of (Array.isArray(data.results) ? data.results : [])) {
        if (result.msg_enabled === false) {
            skipped++;
            continue;
        }
        const outcome = await sendResultsReadyMessage({
            visitId: result.visit_id,
            phone: result.phone,
            patientName: result.patient_name,
            patientId: result.patient_id,
            reportUrls: result.report_urls,
            method: result.method,
            publicBaseUrl: result.public_base_url,
            messageTemplate: result.message_template,
            labName: result.lab_name,
            labPhone: result.lab_phone,
        });
        if (outcome.ok) {
            sent++;
        } else if (outcome.suspended) {
            suspended++;
            if (outcome.error) failureDetails.push(outcome.error);
        } else {
            failed++;
            if (outcome.error) failureDetails.push(outcome.error);
        }
    }

    const summaryText = suspended > 0
        ? `🚩 ${data.approved_count} approved — ${sent} sent, ${suspended} suspended (waiting for internet — will auto-send when connection returns)${failed > 0 ? `, ${failed} failed` : ''}`
        : failed > 0
            ? `${data.approved_count} approved — ${sent} sent, ${failed} finished (failed to send): ${failureDetails[0] || 'check WhatsApp configuration'}`
            : t('approve_summary', '{approved} approved — {sent} sent, {skipped} skipped (no phone), {failed} failed.',
                { approved: data.approved_count, sent, skipped, failed });
    showAlert(summaryText, suspended > 0 ? 'warn' : (failed > 0 ? 'error' : 'success'));

    await loadInitialData();
    if ((failed > 0 || suspended > 0) && typeof pollUserNotifications === 'function') {
        pollUserNotifications();
    }
    if (sent > 0 || (data && data.approved_count > 0 && failed === 0 && suspended === 0)) {
        navigateToDashboardCard('delivered_results');
    }
    return true;
}

// Called from the Visit Results modal's "Approve & Send" button (see renderVisitResultsModal)
// when that visit's status is 'awaiting_approval' — lets a permitted user review (and, via
// "Edit Results", correct) the actual entered values before approving a single visit, as an
// alternative to the bulk Check-approvals flow.
async function approveVisitFromModal(visitId) {
    const ok = await approveVisitsAndNotify({ visit_ids: [visitId] });
    if (ok) closeVisitResultsModal();
}

function searchClientHistory() {
    const searchTerm = document.getElementById('history-search').value.toLowerCase();
    const filtered = clients.filter(c =>
        c.first_name.toLowerCase().includes(searchTerm) ||
        c.last_name.toLowerCase().includes(searchTerm) ||
        c.phone.includes(searchTerm)
    );
    
    const listDiv = document.getElementById('client-history-list');
    
    if (filtered.length === 0) {
        listDiv.innerHTML = '<p style="color: var(--muted); padding: 20px;">No history records match your filters.</p>';
        return;
    }

    // Generate the Card Layout instead of the Table
    listDiv.innerHTML = filtered.map(c => `
        <div class="history-record-card card" style="margin-bottom: 15px; display: flex; justify-content: space-between; align-items: center; padding: 20px; border: 1px solid var(--border);">
            <div>
                <strong style="font-size: 16px; color: var(--text);">${c.first_name} ${c.last_name}</strong> 
                <span style="color: var(--muted)">(Code: 2024${String(c.id).padStart(4, '0')})</span><br>
                <small style="color: var(--muted); display: inline-block; margin-top: 6px;">DOB: ${c.date_of_birth} | Phone: ${c.phone || 'N/A'}</small><br>
                <small style="color: var(--muted); display: inline-block; margin-top: 4px;">Status: ${c.status || 'Active'} | Last Updated: ${formatCairoDateTime(c.updated_at, false).split(' ')[0]}</small>
            </div>
            
            <div>
                <button type="button" class="btn" style="background: var(--teal); color: #04121d; position: relative; z-index: 10;" 
                    onclick="event.preventDefault(); event.stopPropagation(); downloadClientHistoryPDF(${c.id}); return false;">
                    📄 View Record
                </button>
            </div>
        </div>
    `).join('');
}

// --- PDF GENERATOR WORKFLOW ---
async function downloadClientHistoryPDF(clientId) {
    try {
        showAlert(t('pdf_generating', 'Generating PDF report. Please wait...'), 'info');
        
        const response = await fetch(`/api/clients/${clientId}/report`, { 
            method: 'GET',
            headers: { 'X-App-Mode': currentWorkspace }
        });
        
        if (!response.ok) throw new Error('Failed to generate PDF');
        
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a'); 
        a.href = url; 
        a.download = `patient_2024${String(clientId).padStart(4, '0')}_history.pdf`;
        document.body.appendChild(a); 
        a.click(); 
        window.URL.revokeObjectURL(url);
        
        showAlert(t('report_downloaded', 'Report downloaded successfully!'), 'success');
    } catch (error) { 
        console.error(error);
        showAlert(t('pdf_generate_error', 'Error generating PDF report.'), 'error'); 
    }
}

// ==========================================
// PATIENT HISTORY MODAL LOGIC
// ==========================================

function openPatientHistoryModal(clientId) {
    // 1. Get Patient Details
    const patient = clients.find(c => c.id === clientId);
    if (!patient) return;

    document.getElementById('history-modal-title').textContent = `${patient.first_name} ${patient.last_name}`;
    document.getElementById('history-modal-subtitle').textContent = `Patient ID: 2024${String(patient.id).padStart(4, '0')} | Phone: ${patient.phone || 'N/A'} | Blood Type: ${patient.blood_type || 'N/A'}`;

    // 2. Get all visits for this patient
    let patientVisits = allVisits.filter(v => v.patient_id === clientId);
    
    // Sort visits by date (newest first)
    patientVisits.sort((a, b) => new Date(b.date) - new Date(a.date));

    const container = document.getElementById('history-modal-table-container');

    if (patientVisits.length === 0) {
        container.innerHTML = `<div style="text-align: center; padding: 30px; color: var(--muted); background: rgba(0,0,0,0.2); border-radius: 8px;">${t('empty_no_visits_recorded', 'No laboratory visits recorded for this patient yet.')}</div>`;
    } else {
        // 3. Generate the history table
        let rows = patientVisits.map(v => {
            let pillClass = 'danger';
            let badgeText = t('status_pending_badge', 'Pending');
            let countBadge = '';

            if (v.status === 'collected') {
                pillClass = 'warn';
                badgeText = t('status_processing', 'Processing');
            } else if (v.status === 'partially_delivered') {
                pillClass = 'info';
                badgeText = (v.completed_tests && v.completed_tests.length)
                    ? t('status_delivered_suffix', '{tests} Delivered', {tests: v.completed_tests.join(', ')})
                    : t('status_partially_delivered', 'Partially Delivered');
                const totalCount = v.tests ? v.tests.length : 0;
                const doneCount = v.completed_tests ? v.completed_tests.length : 0;
                countBadge = `<span style="position: absolute; top: -8px; right: -10px; background: var(--danger); color: white; border-radius: 50%; padding: 1px 5px; font-size: 9px; font-weight: bold; min-width: 14px; text-align: center; line-height: 1.4; box-shadow: 0 1px 3px rgba(0,0,0,0.4);">${doneCount}/${totalCount}</span>`;
            } else if (v.status === 'awaiting_approval') {
                pillClass = 'warn';
                badgeText = t('status_awaiting_approval', 'Waiting for Approval');
            } else if (v.status === 'suspended_delivery') {
                pillClass = 'warn';
                badgeText = '🚩 Suspended (Waiting for Internet)';
            } else if (v.status === 'finished_send_failed') {
                pillClass = 'danger';
                badgeText = t('status_finished_send_failed', 'Finished (Failed to Send)');
            } else if (v.status === 'results_delivered_by_link') {
                pillClass = 'ok';
                badgeText = t('status_delivered', 'Delivered');
            }

            // --- THE NEW MULTI-FILE PRINT LOGIC ---
            let actionBtn = `<span style="color: var(--muted); font-size: 11px;">${t('status_awaiting_results', 'Awaiting Results')}</span>`;

            if ((v.status === 'results_delivered_by_link' || v.status === 'finished_send_failed' || v.status === 'suspended_delivery' || v.status === 'partially_delivered' || v.status === 'awaiting_approval') && v.report_url) {
                // Split the comma-separated URLs
                const urls = v.report_url.split(',').filter(url => url.trim() !== '');

                if (urls.length === 1) {
                    // Single File
                    actionBtn = `<button class="btn ghost" style="color: var(--ok); border-color: var(--ok); padding: 4px 10px; font-size: 12px;" onclick="printPDFReport('${v.visit_id}', 0)">🖨️ Print PDF</button>`;
                } else if (urls.length > 1) {
                    // Multiple Files Dropdown
                    let dropdownItems = urls.map((url, idx) => {
                        
                        // 1. Get the raw filename from the URL
                        let fileName = url.split('/').pop();
                        fileName = decodeURIComponent(fileName);
                        
                        // 2. Slice off everything before the actual file name
                        let visitIdIndex = fileName.indexOf(v.visit_id);
                        if (visitIdIndex !== -1) {
                            // Find the exact underscore right after the visit ID
                            let slicePoint = fileName.indexOf('_', visitIdIndex);
                            if (slicePoint !== -1) {
                                fileName = fileName.substring(slicePoint + 1);
                            }
                        }

                        // 3. Failsafe: If the slice somehow results in a blank name, just show the full messy URL string so it's never empty
                        if (!fileName || fileName.trim() === '') {
                            fileName = url.split('/').pop(); 
                        }
                        
                        // Truncate super long names so the dropdown stays neat
                        let displayTitle = fileName;
                        if (displayTitle.length > 30) displayTitle = displayTitle.substring(0, 27) + '...';

                        return `<button onclick="printPDFReport('${v.visit_id}', ${idx})" title="${fileName}" style="width: 100%; text-align: left; padding: 8px 12px; background: transparent; border: none; color: var(--text); border-bottom: 1px solid var(--border); cursor: pointer; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">🖨️ ${displayTitle}</button>`;
                    }).join('');

                    actionBtn = `
                        <div class="action-dropdown" style="position: relative; display: inline-block;">
                            <button class="btn ghost" style="color: var(--ok); border-color: var(--ok); padding: 4px 10px; font-size: 12px;">🖨️ Print PDFs ▾</button>
                            <div class="action-dropdown-content" style="display: none; position: absolute; right: 0; top: 100%; margin-top: 5px; background: var(--surface); border: 1px solid var(--border); border-radius: 4px; z-index: 100; min-width: 200px; box-shadow: var(--shadow); overflow: hidden;">
                                ${dropdownItems}
                            </div>
                        </div>
                    `;
                }
            }

            let resendBtn = '';
            if ((v.status === 'results_delivered_by_link' || v.status === 'finished_send_failed' || v.status === 'suspended_delivery') && v.id) {
                const isFailed = v.status === 'finished_send_failed' || v.status === 'suspended_delivery';
                resendBtn = `<button class="btn ghost" style="color: ${isFailed ? 'var(--warn)' : 'var(--teal)'}; border-color: ${isFailed ? 'var(--warn)' : 'var(--teal)'}; padding: 4px 10px; font-size: 12px; margin-right: 6px;" onclick="retryVisitNotification(${v.id}, { isDelivered: ${!isFailed} })">${isFailed ? '🔄 Retry Send' : '📨 Resend'}</button>`;
            }

            return `
            <tr>
                <td style="color: var(--muted);">${formatCairoDateTime(v.date, false)}</td>
                <td><strong>${v.visit_id}</strong></td>
                <td>${v.tests.join('<br>')}</td>
                <td><span style="position: relative; display: inline-block;"><span class="pill ${pillClass}">${badgeText}</span>${countBadge}</span></td>
                <td style="text-align: right; white-space: nowrap;">${resendBtn}${actionBtn}</td>
            </tr>
            `;
        }).join('');

        container.innerHTML = `
        <div class="table-container">
            <table style="width: 100%; font-size: 13px;">
                <thead>
                    <tr>
                        <th>Date & Time</th>
                        <th>Visit Code</th>
                        <th>Tests Performed</th>
                        <th>Status</th>
                        <th style="text-align: right;">Report</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
    }

    document.getElementById('patient-history-modal').style.display = 'block';
}

function closePatientHistoryModal() {
    document.getElementById('patient-history-modal').style.display = 'none';
}

// ==========================================
// VISIT RESULTS MODAL — click a record in the Dashboard's tables to see its booked
// tests as expandable cards, each with a Parameter/Result/Status table.
// ==========================================

function openVisitResultsModal(visitId) {
    const modal = document.getElementById('visit-results-modal');
    modal.style.display = 'block';
    document.getElementById('vr-modal-title').textContent = 'Loading...';
    document.getElementById('vr-modal-subtitle').textContent = '';
    document.getElementById('vr-approval-bar').style.display = 'none';
    document.getElementById('vr-approval-bar').innerHTML = '';
    document.getElementById('vr-charts-container').innerHTML = '';
    document.getElementById('vr-modal-body').innerHTML = '';
    destroyVrCharts();

    apiFetch(`/api/visits/${visitId}/results-view`)
        .then(response => response.json())
        .then(data => {
            renderVisitResultsModal(data);
            if (data.patient_id) loadVisitResultsHistoryCharts(data.patient_id);
        })
        .catch(error => {
            document.getElementById('vr-modal-title').textContent = 'Error loading results';
            console.error('Failed to load visit results:', error);
        });
}

function closeVisitResultsModal() {
    destroyVrCharts();
    document.getElementById('visit-results-modal').style.display = 'none';
}

function renderVisitResultsModal(data) {
    if (data.error) {
        document.getElementById('vr-modal-title').textContent = data.error;
        return;
    }

    document.getElementById('vr-modal-title').textContent = `${data.patient_name} — ${data.visit_code}`;
    document.getElementById('vr-modal-subtitle').textContent = data.date || '';

    // Lets a permitted user review the entered values right here and either fix them first
    // (Edit Results, reusing the same results-entry popup the "Enter Results" action opens
    // elsewhere) or approve directly — an alternative, single-visit path to the bulk Check-
    // approvals flow. Only shown for a visit actually awaiting approval, and only to someone
    // with the approve_results permission (userCanApproveResults, set in setupUIForRole()).
    const approvalBar = document.getElementById('vr-approval-bar');
    if (data.status === 'awaiting_approval' && userCanApproveResults) {
        approvalBar.style.display = 'block';
        approvalBar.innerHTML = `
            <div class="card" style="display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-color: var(--warn);">
                <span class="pill warn">${t('status_awaiting_approval', 'Waiting for Approval')}</span>
                <div style="display: flex; gap: 10px;">
                    <button class="btn ghost" onclick="window.openResultsEntry(${data.visit_id})">${t('btn_enter_results', '🧪 Enter Results')}</button>
                    <button class="btn" style="background: var(--teal); color: #04121d;" onclick="approveVisitFromModal(${data.visit_id})">✅ ${t('results.approve_selected', 'Approve & Send')}</button>
                </div>
            </div>
        `;
    } else if (data.status === 'finished_send_failed' || data.status === 'suspended_delivery' || data.status === 'results_delivered_by_link') {
        const isSuspended = data.status === 'suspended_delivery';
        const isFailed = data.status === 'finished_send_failed';
        const needsRetry = isFailed || isSuspended;
        approvalBar.style.display = 'block';
        approvalBar.innerHTML = `
            <div class="card" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; padding: 12px 16px; border-color: ${isSuspended ? 'var(--warn)' : isFailed ? 'var(--danger)' : 'var(--ok)'};">
                <span class="pill ${isSuspended ? 'warn' : isFailed ? 'danger' : 'ok'}">${isSuspended ? '🚩 Suspended (Waiting for Internet)' : isFailed ? t('status_finished_send_failed', 'Finished (Failed to Send)') : t('status_delivered', 'Delivered')}</span>
                <div style="display: flex; gap: 10px;">
                    <button type="button" id="vr-resend-btn" class="btn ghost" style="border-color: ${needsRetry ? 'var(--warn)' : 'var(--teal)'}; color: ${needsRetry ? 'var(--warn)' : 'var(--teal)'};">
                        ${needsRetry ? '🔄 ' + t('actions.retry_send', 'Retry Send') : '📨 ' + t('actions.resend_results', 'Resend to Patient')}
                    </button>
                </div>
            </div>
        `;
        const resendBtnEl = document.getElementById('vr-resend-btn');
        if (resendBtnEl) {
            resendBtnEl.addEventListener('click', async () => {
                const ok = await retryVisitNotification(data.visit_id, {
                    patientName: data.patient_name || '',
                    isDelivered: !needsRetry,
                });
                if (ok) openVisitResultsModal(data.visit_id);
            });
        }
    } else {
        approvalBar.style.display = 'none';
        approvalBar.innerHTML = '';
    }

    const body = document.getElementById('vr-modal-body');
    if (!data.tests || !data.tests.length) {
        body.innerHTML = `<div style="text-align: center; padding: 30px; color: var(--muted); background: rgba(0,0,0,0.2); border-radius: 8px;">${t('empty_no_tests_booked_visit', 'No tests booked for this visit.')}</div>`;
        return;
    }

    body.innerHTML = data.tests.map(test => {
        const rows = test.parameters.length ? test.parameters.map(p => `
            <tr>
                <td>
                    ${p.name}
                    ${p.method ? `<div style="font-size: 11px; color: var(--muted);">${p.method}</div>` : ''}
                </td>
                <td>${p.result_value || '-'}</td>
                <td style="color: var(--muted);">${p.unit || '-'}</td>
                <td style="color: var(--muted);">${p.reference_range_text || '-'}</td>
                <td>${resultStatusPill(p.status)}</td>
            </tr>
        `).join('') : `<tr><td colspan="5" style="text-align: center; color: var(--muted);">${t('empty_no_parameters_defined', 'No parameters defined for this test.')}</td></tr>`;

        const isDelivered = test.status === 'delivered';
        return `
            <div class="card" style="margin-bottom: 12px; padding: 0; overflow: hidden;">
                <div onclick="const b=this.nextElementSibling; b.style.display = b.style.display === 'block' ? 'none' : 'block';"
                     style="padding: 14px 18px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; font-weight: 600; color: var(--text);">
                    <span>🧪 ${test.test_name}</span>
                    <span style="display: flex; align-items: center; gap: 10px;">
                        <span class="pill ${isDelivered ? 'ok' : 'danger'}">${isDelivered ? t('status_delivered', 'Delivered') : t('status_pending_badge', 'Pending')}</span>
                        <button class="btn ghost" style="padding: 4px 10px; font-size: 11px;" onclick="event.stopPropagation(); printTestBarcode('${data.visit_code}', '${(data.patient_name || '').replace(/'/g, "\\'")}', '${(test.sample_type || '').replace(/'/g, "\\'")}')">🏷️ ${t('btn_print_barcode', 'Print Barcode')}</button>
                        <span style="color: var(--muted);">▾</span>
                    </span>
                </div>
                <div style="display: none;">
                    <table>
                        <thead><tr><th>Parameter</th><th>Result</th><th>Unit</th><th>Ref. Range</th><th>Status</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>
        `;
    }).join('');
}

function resultStatusPill(status) {
    const map = {
        high: ['danger', t('status_high', 'High')],
        low: ['warn', t('status_low', 'Low')],
        normal: ['ok', t('status_normal', 'Normal')],
        abnormal: ['danger', t('status_abnormal', 'Abnormal')],
        entered: ['info', t('status_entered', 'Entered')],
        pending: ['ghost', t('status_pending_pill', 'Pending')],
    };
    const [pillClass, text] = map[status] || ['ghost', status || 'Pending'];
    return `<span class="pill ${pillClass}">${text}</span>`;
}

// --- Patient test-history trend charts (shown above the test cards, before any card is expanded) ---

let vrChartInstances = [];

function destroyVrCharts() {
    vrChartInstances.forEach(c => c.destroy());
    vrChartInstances = [];
}

async function loadVisitResultsHistoryCharts(patientId) {
    try {
        const response = await apiFetch(`/api/clients/${patientId}/test-history`);
        const data = response.ok ? await response.json() : { tests: [] };
        renderVisitResultsHistoryCharts(data.tests || []);
    } catch (error) {
        console.error('Failed to load patient test history:', error);
        renderVisitResultsHistoryCharts([]);
    }
}

const VR_CHART_COLORS = ['#5cbdb9', '#e8c07a', '#ef6b6b', '#7ce0c2', '#f4b860', '#2d8a9e', '#a78bfa', '#f472b6'];

function renderVisitResultsHistoryCharts(tests) {
    const container = document.getElementById('vr-charts-container');
    destroyVrCharts();

    if (!tests.length) {
        container.innerHTML = '';
        return;
    }

    container.innerHTML = `
        <h3 style="color: var(--text); margin-bottom: 15px; font-size: 14px; text-transform: uppercase; letter-spacing: 1px;">📈 Patient History Trends</h3>
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; margin-bottom: 24px;">
            ${tests.map((t, i) => `
                <div class="card" style="padding: 16px;">
                    <div style="font-weight: 600; color: var(--text); margin-bottom: 8px;">${t.test_name}</div>
                    <div style="height: 220px;"><canvas id="vr-chart-${i}"></canvas></div>
                </div>
            `).join('')}
        </div>
    `;

    tests.forEach((t, i) => {
        const canvas = document.getElementById(`vr-chart-${i}`);
        if (!canvas) return;
        vrChartInstances.push(new Chart(canvas, {
            type: 'line',
            data: {
                labels: t.labels.map(d => formatCairoDateTime(d, false)),
                datasets: t.series.map((s, idx) => ({
                    label: s.unit ? `${s.name} (${s.unit})` : s.name,
                    data: s.data,
                    borderColor: VR_CHART_COLORS[idx % VR_CHART_COLORS.length],
                    backgroundColor: VR_CHART_COLORS[idx % VR_CHART_COLORS.length],
                    spanGaps: true,
                    tension: 0.3,
                    pointRadius: 3,
                })),
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'bottom', labels: { color: '#8aa6b8', boxWidth: 10, font: { size: 10 } } },
                },
                scales: {
                    y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#8aa6b8' } },
                    x: { grid: { display: false }, ticks: { color: '#8aa6b8' } },
                },
            },
        }));
    });
}

// "Test Results Statistics" (statistics tab) migrated to React —
// frontend-lab/src/islands/StatisticsTab, mounted by react/lab-islands.js.

function showTotalClientsDetails() {
    // Implementation for showing total clients details
}

function showPendingTestsDetails() {
    // Implementation for showing pending tests details
}

function showCompletedTodayDetails() {
    // Implementation for showing completed today details
}

// ==========================================
// TEST BOOKING & SAMPLE COLLECTION WORKFLOW
// ==========================================

let currentBookingClientId = null;

window.currentUploadVisitId = null;
function openUploadModal(visitId, patientId, patientName) {
    // 1. Store the ID globally
    window.currentUploadVisitId = visitId; 
    window.currentUploadPatientId = patientId;
    window.currentUploadPatientName = patientName;

    console.log("Modal opened for:", visitId, patientId, patientName);
    console.log("Setting global upload ID to:", visitId);

    console.log("Saving to window:", { 
        visitId: window.currentUploadVisitId, 
        patientId: window.currentUploadPatientId, 
        patientName: window.currentUploadPatientName 
    });
    document.getElementById('upload-modal').style.display = 'block';
    
    const modal = document.getElementById('upload-modal');
    if (modal) {
        modal.style.display = 'block';
    } else {
        showAlert(t('upload_modal_missing', 'Upload modal not found!'), 'error');
    }
}

// Settings' own #setting-msg-enabled/#setting-msg-method inputs are gone now (migrated to
// React, see frontend-lab/src/islands/SettingsTab) — this only drives the topbar WhatsApp
// connect button now, so it takes the enabled/method values as args (from the LabConfig
// applyGlobalSettings() already fetched) instead of reading removed DOM elements.
function toggleMessagingOptions(isEnabled, method) {
    _lastMessagingMethod = method || 'whatsapp';
    const waConnectionSection = document.getElementById('wa-connection-section');
    updateTopbarWhatsAppButton();

    if (isEnabled) {
        const isWhatsApp = (_lastMessagingMethod === 'whatsapp');
        if (waConnectionSection) waConnectionSection.style.display = isWhatsApp ? 'block' : 'none';
    } else {
        if (waConnectionSection) waConnectionSection.style.display = 'none';
    }
}

async function handleFileUpload(event) {
    event.preventDefault();
    
    // 1. Get identifiers from global state
    const visitId = window.currentUploadVisitId; 
    const patientId = window.currentUploadPatientId;
    const patientName = window.currentUploadPatientName;

    if (!visitId || !patientId || !patientName) {
        console.error("Missing Data:", { visitId, patientId, patientName });
        showAlert(t('patient_info_missing', 'Error: Patient info missing.'), 'error');
        return;
    }
    
    const fileInput = document.getElementById('report-file-input');
    const files = fileInput.files;
    if (files.length === 0) {
        showAlert(t('select_files_first', 'Please select files first.'), 'error');
        return;
    }
    
    // 2. Prepare single FormData object
    const formData = new FormData();
    for (let i = 0; i < files.length; i++) {
        formData.append('reports', files[i]);
    }
    formData.append('visit_id', visitId);
    formData.append('patient_id', patientId); 
    formData.append('patient_name', patientName); 
    
    try {
        // 3. Single POST request to the Python backend
        const response = await fetch('/api/upload-report', {
            method: 'POST',
            body: formData 
        });
        
        if (!response.ok) {
            const err = await response.json();
            throw new Error(err.error || "Upload failed");
        }
        
        const data = await response.json();
        
        // 4. Update UI — loadInitialData()'s own refreshVisibleTables() call covers every
        // currently-visible table, Dashboard (React) included (via its lab:refresh-dashboard
        // event listener), so no separate redraw call is needed here.
        showAlert(t('report_uploaded', 'Report uploaded successfully!'), 'success');
        document.getElementById('upload-modal').style.display = 'none';
        await loadInitialData();

        // 5. Background WhatsApp Sending via Node.js
        if (data.success && data.report_urls.length > 0) {
            // Server-authoritative: same LabConfig.msg_enabled/msg_method/require_results_
            // approval the DB actually holds, fetched fresh in upload_report() (main.py) —
            // NOT this page's live Settings checkbox, which only matches the DB if the last
            // toggle was actually saved (and reverted on a failed/permission-denied save,
            // which it isn't). That mismatch used to make this path send when "Enter Results"
            // (which always asked the DB) would correctly have skipped, or vice versa.
            const method = data.messaging?.method || 'whatsapp';

            if (data.messaging?.approval_pending) {
                showAlert(t('report_uploaded_pending_approval', 'Report uploaded. Results are pending approval before sending — use Test Results > Check to approve.'), 'info');
                return;
            }
            if (!data.messaging?.enabled) {
                showAlert(t('report_uploaded_messaging_disabled', 'Report uploaded. Auto-messaging is disabled.'), 'info');
                return;
            }

            const result = await sendResultsReadyMessage({
                visitId: data.visit_db_id || visitId,
                phone: data.phone,
                patientName: window.currentUploadPatientName,
                patientId: data.patient_id,
                reportUrls: data.report_urls,
                method,
                publicBaseUrl: data.messaging?.public_base_url,
                messageTemplate: data.messaging?.message_template,
                labName: data.messaging?.lab_name,
                labPhone: data.messaging?.lab_phone,
            });
            if (result.ok) {
                showAlert(t('message_sent_via', 'Message sent successfully via {method}!', {method: method.toUpperCase()}), 'success');
            } else if (result.suspended) {
                showAlert(`🚩 Delivery suspended (waiting for internet) — will auto-send when connection returns.`, 'warn');
                await loadInitialData();
                if (typeof pollUserNotifications === 'function') pollUserNotifications();
            } else {
                showAlert(`🚨 Finished (Failed to Send) via ${method.toUpperCase()}: ${result.error || 'Messaging error'}`, 'error');
                await loadInitialData();
                if (typeof pollUserNotifications === 'function') pollUserNotifications();
            }
        }

    } catch (error) {
        console.error("Upload/WhatsApp Error:", error);
        showAlert(error.message || t('network_error_occurred', 'Network error occurred.'), 'error');
    }
}

// Builds the patient "results ready" message (using custom template if configured, else
// default Arabic template) and sends it via the Flask backend proxy (/api/whatsapp/send
// or /api/whatsapp/sms), which forwards to whichever standalone WhatsApp service is configured.
function renderClientNotificationMessage({ template, patientName, pdfLinksText, historyLink, labName, labPhone }) {
    const safeName = patientName || "عميلنا العزيز";
    const defaultTemplate =
        "مرحباً {patient_name}،\n\n" +
        "نتائج التحاليل الخاصة بك جاهزة الآن:\n\n" +
        "{report_links}\n\n" +
        "📋 لعرض السجل الطبي الكامل:\n" +
        "{history_link}";
    const tpl = (template && String(template).trim()) ? String(template) : defaultTemplate;
    return tpl
        .replace(/\{patient_name\}/g, safeName)
        .replace(/\{report_links\}/g, pdfLinksText || '')
        .replace(/\{history_link\}/g, historyLink || '')
        .replace(/\{lab_name\}/g, labName || (labConfig?.lab_name) || '')
        .replace(/\{lab_phone\}/g, labPhone || (labConfig?.lab_phone) || '');
}

async function sendResultsReadyMessage({ visitId, phone, patientName, patientId, reportUrls, method, publicBaseUrl, messageTemplate, labName, labPhone }) {
    method = method || 'whatsapp';
    const liveServer = (publicBaseUrl || '').trim().replace(/\/+$/, '') || window.location.origin;
    const endpoint = (method === 'sms') ? '/api/whatsapp/sms' : '/api/whatsapp/send';

    const urls = reportUrls || [];
    const pdfLinksText = urls.map((url, index) => {
        // FIX: encodeURI converts spaces into '%20' so WhatsApp doesn't break the link
        let cleanUrl = encodeURI(url.trim());
        if (!cleanUrl.startsWith('/')) {
            cleanUrl = '/' + cleanUrl;
        }
        return `📄 التقرير ${index + 1}:\n${liveServer}${cleanUrl}`;
    }).join('\n\n');

    const historyLink = `${liveServer}/patient-history/${patientId}`;
    const message = renderClientNotificationMessage({
        template: messageTemplate,
        patientName,
        pdfLinksText,
        historyLink,
        labName,
        labPhone,
    });
    const messagingPayload = {
        phone: phone || '',
        message,
        visit_id: visitId || null,
        patient_name: patientName || '',
        client_offline: (typeof navigator !== 'undefined' && navigator.onLine === false),
    };
    if (method === 'whatsapp' && urls.length > 0) {
        const fullUrls = urls.map((u) => {
            const trimmed = u.trim();
            return `${liveServer}${encodeURI(trimmed.startsWith('/') ? trimmed : '/' + trimmed)}`;
        });
        messagingPayload.pdfUrl = fullUrls[0];
        messagingPayload.pdfUrls = fullUrls;
    }

    try {
        const waResponse = await apiFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(messagingPayload)
        });
        const respBody = await waResponse.json().catch(() => ({}));
        if (!waResponse.ok) {
            const errMsg = respBody.error || respBody.detail || `Server returned ${waResponse.status}`;
            console.error("Messaging Error:", waResponse.status, respBody);
            return { ok: false, suspended: Boolean(respBody.suspended), error: errMsg, detail: respBody.detail || errMsg, status: waResponse.status, method };
        }
        return { ok: true, method };
    } catch (err) {
        // Browser itself is offline or server unreachable — save locally so it auto-sends once online!
        try {
            const key = 'lab_offline_suspended_reports';
            const existing = JSON.parse(localStorage.getItem(key) || '[]');
            if (!existing.some(item => item.endpoint === endpoint && item.payload?.visit_id === messagingPayload.visit_id)) {
                existing.push({ endpoint, payload: messagingPayload, queuedAt: new Date().toISOString() });
                localStorage.setItem(key, JSON.stringify(existing));
            }
        } catch (_) {}
        return {
            ok: false,
            suspended: true,
            offlineQueued: true,
            error: 'Internet connection interrupted — report suspended and queued to auto-send when connection returns.',
            method,
        };
    }
}

async function flushSuspendedReportsOnOnline() {
    if (!currentUser) return;
    const startedAt = Date.now();
    window._suspendedResendingActive = true;
    // Immediately switch suspended rows across Dashboard & Test Results to visible resending motion!
    window.dispatchEvent(new CustomEvent('lab:suspended-retrying-start'));
    if (typeof renderPendingSyncModalBody === 'function') renderPendingSyncModalBody();

    const key = 'lab_offline_suspended_reports';
    let sentLocal = 0;
    let hadAnyToProcess = false;
    try {
        const queued = JSON.parse(localStorage.getItem(key) || '[]');
        if (Array.isArray(queued) && queued.length > 0) {
            hadAnyToProcess = true;
            const remaining = [];
            for (const entry of queued) {
                try {
                    const res = await apiFetch(entry.endpoint, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(entry.payload),
                    });
                    if (res.ok) sentLocal++;
                    else remaining.push(entry);
                } catch (_) {
                    remaining.push(entry);
                }
            }
            localStorage.setItem(key, JSON.stringify(remaining));
        }
    } catch (_) {}

    try {
        const flushRes = await apiFetch('/api/whatsapp/suspended/flush', { method: 'POST' });
        if (flushRes.ok) {
            const body = await flushRes.json().catch(() => ({}));
            if ((body.sent || 0) > 0 || (body.failed || 0) > 0 || (body.remaining || 0) > 0 || sentLocal > 0) {
                hadAnyToProcess = true;
                // Keep the resending animation visible briefly so the user can visually track the transition
                const elapsed = Date.now() - startedAt;
                if (elapsed < 1200) {
                    await new Promise((r) => setTimeout(r, 1200 - elapsed));
                }
                await loadInitialData();
                _broadcastAllIslandRefreshes();
                if (typeof pollUserNotifications === 'function') pollUserNotifications();
            }
        }
    } catch (_) {
    } finally {
        if (hadAnyToProcess && Date.now() - startedAt < 1000) {
            await new Promise((r) => setTimeout(r, 1000 - (Date.now() - startedAt)));
        }
        window._suspendedResendingActive = false;
        window.dispatchEvent(new CustomEvent('lab:suspended-retrying-done'));
        updateOfflineStatusIndicator();
        if (typeof renderPendingSyncModalBody === 'function') renderPendingSyncModalBody();
    }
}
// Also periodically retry any browser-cached offline reports once connectivity returns
setInterval(() => {
    if (!currentUser || !navigator.onLine) return;
    try {
        const queued = JSON.parse(localStorage.getItem('lab_offline_suspended_reports') || '[]');
        if (Array.isArray(queued) && queued.length > 0) {
            flushSuspendedReportsOnOnline();
        }
    } catch (_) {}
}, 15000);

async function retryVisitNotification(visitDbId, opts = {}) {
    const isDelivered = Boolean(opts && opts.isDelivered);
    const patientLabel = (opts && opts.patientName) ? ` to ${opts.patientName}` : '';
    const promptMsg = isDelivered
        ? t('confirm_resend_results', `Resend delivered results notification${patientLabel} via your configured messaging service?`)
        : t('confirm_retry_send', `Retry sending results notification${patientLabel} via your configured messaging service?`);
    if (!window.confirm(promptMsg)) {
        return false;
    }
    window.dispatchEvent(new CustomEvent('lab:visit-retrying-start', { detail: { visitId: Number(visitDbId) } }));
    try {
        const retryPayload = Object.assign(
            {},
            opts && opts.method ? { method: opts.method } : {},
            { client_offline: (typeof navigator !== 'undefined' && navigator.onLine === false) }
        );
        const res = await apiFetch(`/api/whatsapp/retry-visit/${encodeURIComponent(visitDbId)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(retryPayload),
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && body.success) {
            showAlert(
                isDelivered
                    ? t('message_resent', 'Results notification resent successfully!')
                    : t('message_retry_sent', 'Notification sent! Visit status updated to Delivered.'),
                'success'
            );
            await loadInitialData();
            if (typeof pollUserNotifications === 'function') pollUserNotifications();
            return true;
        }
        if (body.suspended) {
            showAlert(`🚩 Internet still interrupted — report remains suspended and will auto-retry when connection returns.`, 'warn');
        } else {
            showAlert(`🚨 Finished (Failed to Send): ${body.error || 'HTTP ' + res.status}`, 'error');
        }
        await loadInitialData();
        if (typeof pollUserNotifications === 'function') pollUserNotifications();
        return false;
    } catch (err) {
        showAlert(`Failed to send notification: ${err.message}`, 'error');
        return false;
    } finally {
        window.dispatchEvent(new CustomEvent('lab:visit-retrying-done', { detail: { visitId: Number(visitDbId) } }));
    }
}
window.retryVisitNotification = retryVisitNotification;

// Variable to store the polling timer
let waPollInterval;

// Opens Device Connection & Pairing in a separate browser tab using the logged-in user's
// role-based URL (/master/whatsapp-pairing, /admin/whatsapp-pairing, or /user/whatsapp-pairing).
function openWhatsAppPairingWindow() {
    if (!userCanPairWhatsApp()) {
        showAlert(
            t('whatsapp_pairing_denied', 'Permission denied: Master authorization is required for WhatsApp pairing.'),
            'error'
        );
        return;
    }
    const slug = getCurrentRoleSlug();
    window.open(`/${slug}/whatsapp-pairing`, '_blank', 'noopener');
}

// Opens the WhatsApp pairing window when triggered from notifications, or falls back to
// the WhatsApp config tab if the user only has config access.
function openWhatsAppTab() {
    if (userCanPairWhatsApp()) {
        openWhatsAppPairingWindow();
        return;
    }
    const waTabBtn = document.querySelector('.nav-tab[data-tab="whatsapp"]');
    if (waTabBtn && waTabBtn.style.display !== 'none' && typeof showTab === 'function') {
        showTab('whatsapp');
        window.dispatchEvent(new CustomEvent('lab:refresh-whatsapp'));
        return;
    }
    showAlert(
        t('whatsapp_pairing_denied', 'Permission denied: Master authorization is required for WhatsApp pairing.'),
        'error'
    );
}

// Opens the modal and starts checking the status immediately
function openWhatsAppModal() {
    document.getElementById('wa-qr-modal').style.display = 'block';
    checkWhatsAppStatus();
}

// Closes the modal and stops the background checking to save memory
function closeWhatsAppModal() {
    document.getElementById('wa-qr-modal').style.display = 'none';
    if (waPollInterval) {
        clearInterval(waPollInterval);
        waPollInterval = null;
    }
}

// The core function to fetch the QR code or status via the backend WhatsApp proxy
async function checkWhatsAppStatus() {
    const statusMsg = document.getElementById('wa-modal-status-msg');
    const qrContainer = document.getElementById('wa-modal-qr-container');
    const qrImg = document.getElementById('wa-modal-qr-img');

    let data = {};
    try {
        const response = await apiFetch('/api/whatsapp/status');
        data = await response.json();

        if (data.status === 'connected') {
            if (window.lastWaStatus !== 'connected') {
                addNotification(t('whatsapp_paired', 'WhatsApp: Device is paired and ready!'), 'success', {
                    key: 'whatsapp-status',
                    action: 'open-whatsapp',
                    permission: 'settings',
                });
                window.lastWaStatus = 'connected';
            }
            // Success State
            statusMsg.textContent = "✅ Device is paired and ready!";
            statusMsg.style.color = "var(--ok)";
            qrContainer.style.display = 'none';
            
            // Stop polling since we are connected
            if (waPollInterval) clearInterval(waPollInterval);
            waPollInterval = null;
            
        } else if (data.status === 'qr') {
            window.lastWaStatus = 'qr';
            // QR Code State
            statusMsg.textContent = "⚠️ Device isn't paired, generating a qr code ...";
            statusMsg.style.color = "var(--warn)";
            
            // Render the raw QR string into an image using an external API
            qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(data.qrCode)}`;
            qrContainer.style.display = 'block';
            
            // Keep polling every 3 seconds to detect when the user scans it
            if (!waPollInterval) waPollInterval = setInterval(checkWhatsAppStatus, 3000);
            
        } else if (data.status === 'initializing') {
            // Loading State
            statusMsg.textContent = "⏳ Starting WhatsApp engine... please wait.";
            statusMsg.style.color = "var(--teal)";
            qrContainer.style.display = 'none';
            if (!waPollInterval) waPollInterval = setInterval(checkWhatsAppStatus, 3000);
            
        } else {
            // Offline / Unreachable / Error State
            if (window.lastWaStatus !== 'disconnected') {
                addNotification(t('whatsapp_prefix', 'WhatsApp: {msg}', {msg: data.message || data.error || t('connection_lost', 'Connection lost')}), 'warn', {
                    key: 'whatsapp-status',
                    action: 'open-whatsapp',
                    permission: 'settings',
                });
                window.lastWaStatus = 'disconnected';
            }
            statusMsg.textContent = `Status: ${data.message || data.error || data.status}`;
            statusMsg.style.color = data.status === 'unreachable' ? "var(--danger)" : "var(--text)";
            qrContainer.style.display = 'none';
            if (data.status === 'unreachable') {
                if (waPollInterval) clearInterval(waPollInterval);
                waPollInterval = null;
            } else if (!waPollInterval) {
                waPollInterval = setInterval(checkWhatsAppStatus, 3000);
            }
        }
    } catch (error) {
        statusMsg.textContent = "❌ Cannot reach WhatsApp service. Check Settings → WhatsApp.";
        statusMsg.style.color = "var(--danger)";
        qrContainer.style.display = 'none';
        addNotification(t('whatsapp_prefix', 'WhatsApp: {msg}', {msg: data.message || t('cannot_reach_node', '❌ Cannot reach WhatsApp service.')}), 'warn', {
            key: 'whatsapp-status',
            action: 'open-whatsapp',
            permission: 'settings',
        });
        if (waPollInterval) clearInterval(waPollInterval);
        waPollInterval = null;
    }
}
// ==========================================
// TEST DIRECTORY & API LOGIC
// ==========================================

// "Test List" (test-list tab: table, search, add/edit/delete CRUD) migrated to React —
// frontend-lab/src/islands/TestListTab, mounted by react/lab-islands.js. fetchLabTests()
// below is kept (trimmed of its old table-rendering call) purely to keep populating
// `availableTests`, which the still-vanilla Book Test modal, Test Panels, Parameters modal,
// and Excel import/export engine all read directly.
let availableTests = [];

// 1. Fetch tests from Python Database
async function fetchLabTests() {
    try {
        const response = await fetch('/api/tests', {
            method: 'GET',
            headers: { 'X-App-Mode': typeof currentWorkspace !== 'undefined' ? currentWorkspace : 'lab' }
        });

        if (!response.ok) throw new Error('Failed to fetch tests');

        availableTests = await response.json();

    } catch (error) {
        console.error("Database Error:", error);
    }
}

// Test add/edit/save (incl. the duplicate-name guard) migrated to React — see
// frontend-lab/src/islands/TestListTab. fetchLabTests() above still needs to run on load for
// the still-vanilla consumers of `availableTests` listed at its definition.
document.addEventListener('DOMContentLoaded', fetchLabTests);

// Result Parameter Templates (Test List > "Parameters", the formula builder) migrated to
// React — see frontend-lab/src/islands/TestListTab/ParametersModal. Fully self-contained
// (currentParameterRows etc. were never read outside this block), so unlike Test
// Panels/availablePanels there's no vanilla global left to keep populating here.

// --- TEST PANELS (Test List > "Manage Panels") --- CRUD UI migrated to React, see
// frontend-lab/src/islands/TestListTab. fetchPanels() below is kept as-is (it never rendered
// anything itself) purely to keep populating `availablePanels`, which the still-vanilla Book
// Test modal's applyPanelQuickSelect() (below) reads directly.
let availablePanels = [];

async function fetchPanels() {
    try {
        const response = await apiFetch('/api/panels');
        availablePanels = response.ok ? await response.json() : [];
    } catch (error) {
        availablePanels = [];
    }
}
document.addEventListener('DOMContentLoaded', fetchPanels);

// --- PHYSICIAN AUTOCOMPLETE & DIRECTORY CACHE (booking / dashboard / statistics / reports) ---
let availablePhysicians = [];
let _pendingBookingReturnDraft = null;

async function fetchPhysicians() {
    try {
        const dirRes = await apiFetch('/api/physicians/directory');
        if (dirRes.ok) {
            const payload = await dirRes.json();
            availablePhysicians = Array.isArray(payload?.items) ? payload.items : [];
            const activeNames = availablePhysicians
                .filter(p => p && p.name && p.is_active !== false)
                .map(p => p.name);
            const datalist = document.getElementById('physician-datalist');
            if (datalist) datalist.innerHTML = activeNames.map(n => `<option value="${n.replace(/"/g, '&quot;')}">`).join('');
            if (typeof updateBookPhysicianHelper === 'function') updateBookPhysicianHelper();
            return;
        }
        const response = await apiFetch('/api/physicians');
        const names = response.ok ? await response.json() : [];
        availablePhysicians = names.map(name => ({ name, is_active: true, in_directory: true, effective_potential_tests: [] }));
        const datalist = document.getElementById('physician-datalist');
        if (datalist) datalist.innerHTML = names.map(n => `<option value="${n.replace(/"/g, '&quot;')}">`).join('');
        if (typeof updateBookPhysicianHelper === 'function') updateBookPhysicianHelper();
    } catch (error) {
        console.error('Failed to load physicians:', error);
    }
}
document.addEventListener('DOMContentLoaded', fetchPhysicians);

function findBookingPhysicianByName(rawName) {
    const clean = (rawName || '').trim().toLowerCase();
    if (!clean || clean === 'self') return null;
    return (availablePhysicians || []).find(p => (p.name || '').trim().toLowerCase() === clean) || null;
}

function updateBookPhysicianHelper() {
    const container = document.getElementById('book-physician-actions');
    const input = document.getElementById('book-physician-name');
    if (!container || !input) return;

    const typed = (input.value || '').trim();
    if (!typed || typed.toLowerCase() === 'self') {
        container.style.display = 'none';
        container.innerHTML = '';
        return;
    }

    const matched = findBookingPhysicianByName(typed);
    if (matched) {
        const potTests = Array.isArray(matched.effective_potential_tests) ? matched.effective_potential_tests : [];
        const freqTests = Array.isArray(matched.frequent_tests) ? matched.frequent_tests : [];
        const parts = [];
        if (potTests.length > 0) {
            const previewList = freqTests.length
                ? freqTests.slice(0, 4).map(ft => `${ft.name} (${ft.count}×)`).join(', ')
                : potTests.slice(0, 4).join(', ');
            const safeTitle = `Select frequent prescription tests for ${matched.name}: ${previewList}`.replace(/"/g, '&quot;');
            parts.push(
                `<button type="button" class="btn ghost" onclick="applyPhysicianPotentialTests()" title="${safeTitle}" ` +
                `style="padding: 5px 12px; font-size: 12px; border-color: var(--teal); color: var(--teal); background: rgba(92,189,185,0.12); font-weight: 600;">` +
                `🧪 Potential Tests (${potTests.length})</button>`
            );
            parts.push(
                `<span style="font-size: 11.5px; color: var(--muted);">${previewList}</span>`
            );
        }
        if (matched.in_directory === false) {
            parts.push(
                `<button type="button" class="btn ghost" onclick="openAddPhysicianFromBooking()" ` +
                `style="padding: 4px 10px; font-size: 11.5px; border-color: var(--gold); color: var(--gold);">` +
                `➕ Save Physician Profile</button>`
            );
        }
        if (parts.length > 0) {
            container.innerHTML = parts.join('');
            container.style.display = 'flex';
        } else {
            container.style.display = 'none';
            container.innerHTML = '';
        }
        return;
    }

    // Typed physician name is NOT in the directory -> offer quick "Add New Physician" button
    const escapedLabel = typed.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    container.innerHTML = `
        <button type="button" class="btn ghost" onclick="openAddPhysicianFromBooking()"
            style="padding: 5px 12px; font-size: 12px; border-color: var(--gold); color: var(--gold); background: rgba(232,192,122,0.12); font-weight: 600;">
            ➕ Add New Physician "${escapedLabel}"
        </button>
        <span style="font-size: 11.5px; color: var(--muted);">Not in physicians list — save &amp; return right back to this order</span>
    `;
    container.style.display = 'flex';
}
window.updateBookPhysicianHelper = updateBookPhysicianHelper;

function applyPhysicianPotentialTests() {
    const input = document.getElementById('book-physician-name');
    const matched = findBookingPhysicianByName(input?.value || '');
    if (!matched) return;
    const potTests = Array.isArray(matched.effective_potential_tests) ? matched.effective_potential_tests : [];
    if (potTests.length === 0) {
        showAlert('No potential tests configured for this physician yet.', 'info');
        return;
    }

    const matchedCatalog = [];
    const unmatchedNames = [];
    for (const ptName of potTests) {
        const low = ptName.trim().toLowerCase();
        const found =
            (availableTests || []).find(t => (t.name || '').trim().toLowerCase() === low) ||
            (availableTests || []).find(t => (t.name || '').trim().toLowerCase().includes(low));
        if (found) matchedCatalog.push(found);
        else unmatchedNames.push(ptName);
    }

    if (matchedCatalog.length === 0) {
        showAlert(`None of "${potTests.join(', ')}" matched tests in your Tests List catalog.`, 'warn');
        return;
    }

    // Select all matching potential tests (or toggle off if every single one is already checked)
    const allAlreadySelected = matchedCatalog.every(t => Object.prototype.hasOwnProperty.call(bookTestSelectedTests, t.name));
    matchedCatalog.forEach(t => {
        if (allAlreadySelected) {
            delete bookTestSelectedTests[t.name];
        } else {
            bookTestSelectedTests[t.name] = { price: t.price, sample_type: t.sample_type || 'Unspecified' };
        }
    });
    renderBookTestCheckboxes();

    if (allAlreadySelected) {
        showAlert(`Deselected ${matchedCatalog.length} potential test(s) for ${matched.name}.`, 'info');
    } else {
        const extra = unmatchedNames.length ? ` (${unmatchedNames.length} not in Tests List)` : '';
        showAlert(`🧪 Selected ${matchedCatalog.length} potential test(s) for ${matched.name}${extra} — you can edit selections freely.`, 'success');
    }
}
window.applyPhysicianPotentialTests = applyPhysicianPotentialTests;

function openAddPhysicianFromBooking() {
    const typedName = (document.getElementById('book-physician-name')?.value || '').trim();
    const activeTabEl = document.querySelector('.tab-content.active');
    _pendingBookingReturnDraft = {
        clientId: currentBookingClientId,
        selectedTests: Object.assign({}, bookTestSelectedTests),
        search: document.getElementById('book-test-search')?.value || '',
        typedPhysicianName: typedName,
        returnTab: activeTabEl ? activeTabEl.id : 'clients',
    };

    // Hide modal temporarily without clearing the saved draft
    const modal = document.getElementById('book-test-modal');
    if (modal) modal.style.display = 'none';

    showTab('physicians', { subtab: 'add-new' });
    setTimeout(() => {
        window.dispatchEvent(new CustomEvent('lab:open-add-physician', {
            detail: { name: typedName, returnToBooking: true },
        }));
    }, 80);
}
window.openAddPhysicianFromBooking = openAddPhysicianFromBooking;

async function resumeBookingAfterPhysicianSaved(savedPhysicianName) {
    const draft = _pendingBookingReturnDraft;
    _pendingBookingReturnDraft = null;
    if (!draft || !draft.clientId) return;

    await fetchPhysicians();

    if (draft.returnTab && draft.returnTab !== 'physicians') {
        showTab(draft.returnTab);
    }

    openBookTestModal(draft.clientId, {
        preserveDraft: {
            selectedTests: draft.selectedTests,
            search: draft.search,
            physicianName: (savedPhysicianName || draft.typedPhysicianName || '').trim(),
        },
    });
}
window.resumeBookingAfterPhysicianSaved = resumeBookingAfterPhysicianSaved;

// 4. OVERRIDE: Dynamic "Book Test" Modal
// This overrides the old function to generate checkboxes from our live array!
// Selections for the "Book Tests" modal are tracked here (name -> {price, sample_type}):
// renderBookTestCheckboxes() re-renders the (filtered) checkbox list on every search keystroke,
// and a checked-but-filtered-out box
// would otherwise lose its checked state the moment it leaves the DOM. This object is the
// source of truth; submitTestBooking() reads from it, not from the checkboxes.
let bookTestSelectedTests = {};

function openBookTestModal(clientId, opts = {}) {
    currentBookingClientId = clientId;
    const draft = opts && opts.preserveDraft ? opts.preserveDraft : null;
    bookTestSelectedTests = draft && draft.selectedTests ? Object.assign({}, draft.selectedTests) : {};

    const searchInput = document.getElementById('book-test-search');
    if (searchInput) searchInput.value = draft ? (draft.search || '') : '';

    renderBookTestCheckboxes();

    const panelContainer = document.getElementById('panel-quick-select');
    if (panelContainer) {
        panelContainer.innerHTML = (availablePanels || []).map(p => {
            const pColor = /^#[0-9a-fA-F]{3,6}$/.test(p.color || '') ? p.color : '#5cbdb9';
            return `
            <button type="button" class="btn ghost panel-chip"
                style="padding: 6px 12px; font-size: 12px; border: 1px solid ${pColor}88; border-left: 4px solid ${pColor}; background: ${pColor}1f; color: var(--text); display: inline-flex; align-items: center; gap: 6px;"
                onclick="applyPanelQuickSelect(${p.id})">
                <span style="width: 8px; height: 8px; border-radius: 50%; background: ${pColor}; display: inline-block;"></span>
                ${p.name}
            </button>`;
        }).join('');
    }

    const physicianInput = document.getElementById('book-physician-name');
    if (physicianInput) physicianInput.value = draft ? (draft.physicianName || '') : '';
    updateBookPhysicianHelper();
    fetchPhysicians();

    document.getElementById('book-test-modal').style.display = 'block';
}

function renderBookTestCheckboxes() {
    const container = document.getElementById('dynamic-test-checkboxes');
    if (!container) return;

    if (availableTests.length === 0) {
        container.innerHTML = `<p style="color: var(--danger);">${t('empty_no_tests_in_directory', 'No tests available in directory. Please add tests in the "Test List" tab first.')}</p>`;
        return;
    }

    const searchTerm = (document.getElementById('book-test-search')?.value || '').toLowerCase();
    const filtered = availableTests.filter(test =>
        test.name.toLowerCase().includes(searchTerm) ||
        (test.sample_type || '').toLowerCase().includes(searchTerm)
    );

    container.innerHTML = filtered.length === 0
        ? `<p style="color: var(--muted);">${t('empty_no_tests_available', 'No tests available. Click "Add New Test" to begin.')}</p>`
        : filtered.map(test => `
        <label style="display: flex; align-items: center; cursor: pointer; color: var(--text); padding: 8px; border-radius: 4px;">
            <input type="checkbox" class="test-checkbox" value="${test.name}"
                   ${Object.prototype.hasOwnProperty.call(bookTestSelectedTests, test.name) ? 'checked' : ''}
                   onchange="toggleBookTestSelection('${test.name.replace(/'/g, "\\'")}', ${test.price}, '${(test.sample_type || 'Unspecified').replace(/'/g, "\\'")}', this.checked)"
                   style="margin-right: 10px; width: auto;">
            <span style="flex: 1;">${test.name} <span style="font-size:11px; color:var(--muted)">(${test.sample_type || 'Unspecified'})</span></span>
            <span style="color: var(--ok); font-size: 12px;">${parseFloat(test.price).toFixed(2)} EGP</span>
        </label>
    `).join('');
}

function toggleBookTestSelection(testName, price, sampleType, isChecked) {
    if (isChecked) {
        bookTestSelectedTests[testName] = { price, sample_type: sampleType };
    } else {
        delete bookTestSelectedTests[testName];
    }
}

// Toggle-checks every test that belongs to a panel — check all if any are unchecked, else
// uncheck all. The technician can still adjust individual checkboxes afterward. Writes into
// bookTestSelectedTests (not just DOM checked state) so a quick-selected panel survives a
// subsequent search re-render.
function applyPanelQuickSelect(panelId) {
    const panel = (availablePanels || []).find(p => p.id === panelId);
    if (!panel) return;
    const allSelected = panel.tests.every(t => Object.prototype.hasOwnProperty.call(bookTestSelectedTests, t.name));
    panel.tests.forEach(t => {
        if (allSelected) {
            delete bookTestSelectedTests[t.name];
        } else {
            bookTestSelectedTests[t.name] = { price: t.price, sample_type: t.sample_type || 'Unspecified' };
        }
    });
    renderBookTestCheckboxes();
}

// "Check Tests Total Price" (price-check tab) migrated to React —
// frontend-lab/src/islands/PriceCheckTab, mounted by react/lab-islands.js.

function closeBookTestModal() {
    document.getElementById('book-test-modal').style.display = 'none';
    currentBookingClientId = null;
    bookTestSelectedTests = {};
    document.getElementById('book-test-form').reset();
    const helper = document.getElementById('book-physician-actions');
    if (helper) {
        helper.style.display = 'none';
        helper.innerHTML = '';
    }
}

// 2. Submit the Booked Tests (Moves from Registered -> Pending)
// ==========================================
// BILLING, CHECKOUT & RECEIPT LOGIC
// ==========================================

let pendingTransaction = {}; // Stores the data temporarily while user selects discount

// 1. Intercept the "Submit Booking" button
function submitTestBooking(event) {
    event.preventDefault();

    // Find the patient details from the master list (preserve/fallback via pendingTransaction if needed)
    if (currentBookingClientId == null && pendingTransaction && pendingTransaction.patient_id != null) {
        currentBookingClientId = pendingTransaction.patient_id;
    }
    const patient = clients.find(c => String(c.id) === String(currentBookingClientId));
    if (!patient) return showAlert(t('patient_data_lost', 'Patient data lost. Please try again.'), 'error');

    // Gather selected tests and prices from the persisted selection object (not the DOM —
    // see bookTestSelectedTests above for why: a search filter can hide a checked box).
    const selectedEntries = Object.entries(bookTestSelectedTests);
    if (selectedEntries.length === 0) {
        showAlert(t('select_at_least_one_test', 'Please select at least one test.'), 'warn');
        return;
    }

    let testsList = [];
    let pricesList = [];
    let samplesList = [];
    let subtotal = 0;

    selectedEntries.forEach(([name, info]) => {
        testsList.push(name);
        samplesList.push(info.sample_type);
        pricesList.push(info.price);
        subtotal += info.price;
    });

    // Generate Unique Trans ID (YYYYMMDDHHMMSS-PID)
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateString = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const timeString = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const transId = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${patient.id}`;

    // Store in our temporary global object
    pendingTransaction = {
        transaction_id: transId,
        patient_id: patient.id,
        patient_name: `${patient.first_name} ${patient.last_name}`,
        patient_phone: patient.phone || 'N/A',
        physician_name: document.getElementById('book-physician-name')?.value.trim() || 'Self',
        date: `${dateString} ${timeString}`,
        tests: testsList,
        sampleTypes: samplesList,
        prices: pricesList,
        total_price: subtotal,
        discount_percentage: 0,
        fraction_discount: 0,
        payment_method: 'Cash',
        final_payment: subtotal
    };

    // Hide booking modal without wiping selections/patient so "← Back" from Payment restores the draft cleanly.
    // Booking state is reset only when Payment is completed (Pay Now) or explicitly cancelled.
    const bookModal = document.getElementById('book-test-modal');
    if (bookModal) bookModal.style.display = 'none';
    populatePaymentModal();
}

// 2. Populate the Checkout Window
function populatePaymentModal() {
    document.getElementById('pay-patient-name').textContent = pendingTransaction.patient_name;
    document.getElementById('pay-patient-id').textContent = pendingTransaction.patient_id;
    document.getElementById('pay-trans-id').textContent = pendingTransaction.transaction_id;
    document.getElementById('pay-date').textContent = pendingTransaction.date;
    
    // Draw the list of tests chosen
    const testListDiv = document.getElementById('pay-test-list');
    testListDiv.innerHTML = pendingTransaction.tests.map((t, i) => `
        <div style="display: flex; justify-content: space-between; margin-bottom: 5px; font-size: 14px;">
            <span>${t}</span>
            <span>${pendingTransaction.prices[i].toFixed(2)} EGP</span>
        </div>
    `).join('');

    document.getElementById('pay-subtotal').textContent = pendingTransaction.total_price.toFixed(2);
    
    // Reset inputs
    document.getElementById('pay-discount').value = "0";
    const fracInput = document.getElementById('pay-fraction-discount');
    if (fracInput) fracInput.value = "0";
    populatePaymentMethodOptions();
    document.getElementById('pay-method').value = "Cash";

    calculateFinalPayment();
    document.getElementById('payment-modal').style.display = 'block';
}

// 3. Do the Math when Discount % or Fraction Discount changes
function calculateFinalPayment() {
    const discountPercent = parseInt(document.getElementById('pay-discount').value, 10) || 0;
    const rawFraction = parseFloat(document.getElementById('pay-fraction-discount')?.value) || 0;
    const subtotal = pendingTransaction.total_price;

    const discountAmount = subtotal * (discountPercent / 100);
    const afterPercent = Math.max(0, subtotal - discountAmount);
    const fractionDiscount = Math.min(afterPercent, Math.max(0, rawFraction));
    const finalTotal = Math.max(0, Math.round((afterPercent - fractionDiscount) * 100) / 100);

    pendingTransaction.discount_percentage = discountPercent;
    pendingTransaction.fraction_discount = fractionDiscount;
    pendingTransaction.final_payment = finalTotal;

    document.getElementById('pay-final-total').textContent = finalTotal.toFixed(2);

    // Amount Paid defaults to fully paid whenever the total changes (e.g. discount edited);
    // updateRemainingFees() reconciles remaining_fees / the red-flag row from this.
    document.getElementById('pay-amount-paid').value = finalTotal.toFixed(2);
    updateRemainingFees();
}

// Remaining Fees = Total Due - Amount Paid (clamped to >= 0), recomputed live as the
// technician edits how much was actually tendered. Shown as a red flag row only when a
// balance remains — mirrors the treatment in the receipt and Transaction History.
function updateRemainingFees() {
    const amountPaid = parseFloat(document.getElementById('pay-amount-paid').value) || 0;
    const remaining = Math.max(0, pendingTransaction.final_payment - amountPaid);

    pendingTransaction.amount_paid = amountPaid;
    pendingTransaction.remaining_fees = remaining;

    document.getElementById('pay-remaining-fees').textContent = remaining.toFixed(2);
    document.getElementById('pay-remaining-row').style.display = remaining > 0 ? 'flex' : 'none';
}

let _pendingPostPaymentRefresh = false;
let _deferredPostPaymentSnapshot = null;

// 4. Submit "Pay Now" to Python
async function processTransaction() {
    pendingTransaction.payment_method = document.getElementById('pay-method').value;

    try {
        const response = await apiFetch('/api/transactions', {
            method: 'POST',
            body: JSON.stringify(pendingTransaction)
        });

        if (!response.ok) throw new Error("Failed to save transaction.");

        closePaymentModal();
        showAlert(t('payment_successful', 'Payment Successful!'), 'success');
        generateReceipt();

        // Hold dashboard card counter refresh & redirect until the user clicks "Close Window"
        // after finishing receipt/barcode printing, so the counter flip/pulse animation is seen live.
        _deferredPostPaymentSnapshot = {
            transaction_id: pendingTransaction.transaction_id,
            patient_id: pendingTransaction.patient_id,
            patient_name: pendingTransaction.patient_name,
            patient_phone: pendingTransaction.patient_phone,
            physician_name: pendingTransaction.physician_name,
            date: pendingTransaction.date,
            tests: Array.isArray(pendingTransaction.tests) ? pendingTransaction.tests.slice() : [],
            total_price: pendingTransaction.total_price,
            discount_percentage: pendingTransaction.discount_percentage,
            fraction_discount: pendingTransaction.fraction_discount || 0,
            payment_method: pendingTransaction.payment_method,
            final_payment: pendingTransaction.final_payment,
            amount_paid: pendingTransaction.amount_paid,
            remaining_fees: pendingTransaction.remaining_fees || 0,
        };
        _pendingPostPaymentRefresh = true;
        window.__deferDashboardCounterRefresh = true;

        const postPaymentModal = document.getElementById('post-payment-modal');
        if (postPaymentModal) postPaymentModal.style.display = 'flex';

    } catch (error) {
        console.error("Transaction Error:", error);
        showAlert(t('payment_db_error', 'Database error while processing payment.'), 'error');
    }
}

async function _flushDeferredPostPaymentRefresh() {
    const snap = _deferredPostPaymentSnapshot;
    _deferredPostPaymentSnapshot = null;
    _pendingPostPaymentRefresh = false;
    window.__deferDashboardCounterRefresh = false;

    if (snap) {
        // Optimistic updates so offline mode reflects the completed payment immediately on close
        if (typeof allVisits !== 'undefined') {
            allVisits.unshift({
                id: Date.now(),
                visit_id: snap.transaction_id,
                patient_id: snap.patient_id,
                patient_name: snap.patient_name,
                date: snap.date,
                tests: snap.tests,
                status: 'pending',
                phone: snap.patient_phone,
                physician_name: snap.physician_name
            });
        }
        if (typeof allTransactions !== 'undefined') {
            allTransactions.unshift({
                id: Date.now(),
                transaction_id: snap.transaction_id,
                patient_id: snap.patient_id,
                patient_name: snap.patient_name,
                date: snap.date,
                tests: snap.tests,
                total_price: snap.total_price,
                discount_percentage: snap.discount_percentage,
                fraction_discount: snap.fraction_discount || 0,
                payment_method: snap.payment_method,
                final_payment: snap.final_payment,
                amount_paid: snap.amount_paid,
                remaining_fees: snap.remaining_fees || 0
            });
        }
        if (typeof clients !== 'undefined') {
            const patientIndex = clients.findIndex(c => c.id === snap.patient_id);
            if (patientIndex !== -1) {
                clients[patientIndex].test_type = snap.tests.join(', ');
                clients[patientIndex].sample_status = 'pending';
            }
        }
    }

    // Auto-redirect workflow: Booked new test / order + Paid -> Samples Waiting For Collection
    navigateToDashboardCard('pending');

    // Give the browser a brief moment to paint the visible Dashboard before flipping the counter
    setTimeout(async () => {
        await loadInitialData();
        _broadcastAllIslandRefreshes();
        fetchPhysicians();
    }, 80);
}

// --- PRINTING & BARCODE ENGINE ---

// Helper: Generates a base64 Image of a Barcode using JsBarcode
function generateBarcodeImage(text) {
    const canvas = document.createElement('canvas');
    JsBarcode(canvas, text, { width: 1.5, height: 35, displayValue: true, fontSize: 14, margin: 0 });
    return canvas.toDataURL('image/png');
}

// One barcode value per (visit, sample type) — deterministic (not random) so printing it
// again later, e.g. via the "Print Barcode" button on a test's card in the visit-results
// modal, reproduces the exact same code that was on the tube's original sticker instead of
// a fresh unrelated one. Tests sharing a sample type share one tube/one code, matching
// groupTestsBySampleType() below. visitCode is stable (PatientVisit.visit_id, same string
// used as pendingTransaction.transaction_id at checkout — see confirmBooking()).
function sampleBarcodeValue(visitCode, sampleType) {
    const slug = (sampleType || 'SAMPLE').toString().toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 6) || 'SAMPLE';
    return `${visitCode}-${slug}`;
}

// Helper: Groups tests that share the same Sample Type
function groupTestsBySampleType() {
    const groups = {};
    pendingTransaction.tests.forEach((testName, i) => {
        const sType = pendingTransaction.sampleTypes[i] || 'Unspecified';
        if (!groups[sType]) {
            groups[sType] = { barcode: sampleBarcodeValue(pendingTransaction.transaction_id, sType), tests: [] };
        }
        groups[sType].tests.push(testName);
    });
    return groups;
}

// Measures how wide `text` actually renders at `fontSizePx`, in mm — used to size a
// barcode sticker snugly around its own content instead of guessing a fixed label size.
function _measureTextWidthMm(text, fontSizePx, bold) {
    const span = document.createElement('span');
    span.style.position = 'absolute';
    span.style.visibility = 'hidden';
    span.style.whiteSpace = 'nowrap';
    span.style.fontFamily = 'Arial, sans-serif';
    span.style.fontSize = `${fontSizePx}px`;
    if (bold) span.style.fontWeight = 'bold';
    span.textContent = text || '';
    document.body.appendChild(span);
    const widthPx = span.getBoundingClientRect().width;
    document.body.removeChild(span);
    return widthPx / 3.7795275591; // 96 CSS px/inch ÷ 25.4mm/inch
}

// --- Barcode print preview (adjustable margins + size, remembered per-browser) ---
// Different machines have different printers/alignment quirks, so this is deliberately a
// per-browser preference (localStorage), not a shared lab-wide setting — see
// printBarcodeStickers() below for how it's used.
const BARCODE_BASE_BAR_HEIGHT_MM = 6.5; // physical bar height at 100% scale
const BARCODE_LINE_HEIGHT_MM = 3;       // the one caption line under the barcode
const BARCODE_PAD_MM = 1;               // baseline padding always present, before any user margin
const BARCODE_MIN_CONTENT_WIDTH_MM = 16;
const BARCODE_MAX_CAPTION_WIDTH_MM = 42; // caption alone can be truncated; the barcode itself is never capped — scaling it up is the whole point
const BARCODE_MARGIN_STORAGE_KEY = 'barcodeStickerMargins';
let _pendingBarcodeStickers = null; // set while the preview modal is open; null otherwise

function _loadBarcodeSettings() {
    try {
        const saved = JSON.parse(localStorage.getItem(BARCODE_MARGIN_STORAGE_KEY));
        if (saved && typeof saved === 'object') {
            return {
                top: Number(saved.top) || 0, bottom: Number(saved.bottom) || 0,
                left: Number(saved.left) || 0, right: Number(saved.right) || 0,
                scale: Number(saved.scale) || 100, // absent in anything saved before resizing existed
            };
        }
    } catch (e) { /* malformed/missing — fall through to defaults */ }
    return { top: 0, bottom: 0, left: 0, right: 0, scale: 100 };
}

function _readBarcodeSettings() {
    return {
        top: parseFloat(document.getElementById('barcode-margin-top').value) || 0,
        bottom: parseFloat(document.getElementById('barcode-margin-bottom').value) || 0,
        left: parseFloat(document.getElementById('barcode-margin-left').value) || 0,
        right: parseFloat(document.getElementById('barcode-margin-right').value) || 0,
        scale: parseFloat(document.getElementById('barcode-scale').value) || 100,
    };
}

function _writeBarcodeSettings(s) {
    document.getElementById('barcode-margin-top').value = s.top;
    document.getElementById('barcode-margin-bottom').value = s.bottom;
    document.getElementById('barcode-margin-left').value = s.left;
    document.getElementById('barcode-margin-right').value = s.right;
    document.getElementById('barcode-scale').value = s.scale;
}

// A margin can go negative (see the -5..10 input range) but CSS padding cannot — a bare
// negative value would make the whole `padding` shorthand invalid and get dropped entirely,
// silently blanking every side, not just the negative one. Clamped at the point of use rather
// than on the stored margin itself, so the number input/localStorage still keep the real
// signed value the user set. Floored at 0 rather than at BARCODE_PAD_MM: the box's own
// dimensions (see _barcodeBoxDims()) already guarantee room for the bare content even at zero
// padding, so this can legitimately go all the way down to a snug 0.
function _barcodePaddingMm(marginMm) {
    return Math.max(0, BARCODE_PAD_MM + marginMm);
}

// The bare barcode+caption size at the given scale (%), with no padding — the floor every box
// dimension is built on top of, so a negative margin can zero out the *padding* but can never
// shrink the box below this and clip the actual content. This is what makes "resize" grow/
// shrink the barcode image itself: scale changes barHeightMm (and, via the barcode's fixed
// aspect ratio, its width) directly, independent of the margin/padding system entirely.
function _barcodeContentDims(sticker, scalePercent) {
    const barHeightMm = BARCODE_BASE_BAR_HEIGHT_MM * (scalePercent / 100);
    const barWidthMm = barHeightMm * sticker.barAspect;
    const widthMm = Math.max(BARCODE_MIN_CONTENT_WIDTH_MM, barWidthMm, sticker.captionWidthMm);
    const heightMm = barHeightMm + (sticker.caption ? BARCODE_LINE_HEIGHT_MM : 0);
    return { barHeightMm, widthMm, heightMm };
}

// Re-renders the preview stage from `_pendingBarcodeStickers` (set by printBarcodeStickers())
// at accurate mm size, with the currently-shown margins/scale applied — the same box
// confirmBarcodePrint() will actually send to the printer.
function renderBarcodePreview() {
    if (!_pendingBarcodeStickers) return;
    const m = _readBarcodeSettings();
    const padTop = _barcodePaddingMm(m.top), padRight = _barcodePaddingMm(m.right);
    const padBottom = _barcodePaddingMm(m.bottom), padLeft = _barcodePaddingMm(m.left);
    const stage = document.getElementById('barcode-preview-stage');
    stage.innerHTML = _pendingBarcodeStickers.map(s => {
        const dims = _barcodeContentDims(s, m.scale);
        const boxWidthMm = dims.widthMm + padLeft + padRight;
        const boxHeightMm = dims.heightMm + padTop + padBottom;
        return `
        <div class="bc-preview-box" style="
            position: relative;
            width: ${boxWidthMm}mm; height: ${boxHeightMm}mm;
            border: 1px dashed #999; box-sizing: border-box;">
            <div class="bc-handle bc-handle-top" onmousedown="startBarcodeEdgeDrag(event, 'top')" title="Drag to resize the barcode"></div>
            <div class="bc-handle bc-handle-bottom" onmousedown="startBarcodeEdgeDrag(event, 'bottom')" title="Drag to resize the barcode"></div>
            <div class="bc-handle bc-handle-left" onmousedown="startBarcodeEdgeDrag(event, 'left')" title="Drag to resize the barcode"></div>
            <div class="bc-handle bc-handle-right" onmousedown="startBarcodeEdgeDrag(event, 'right')" title="Drag to resize the barcode"></div>
            <div class="bc-content" onmousedown="startBarcodeContentDrag(event)" title="Drag to nudge position" style="
                position: absolute; inset: 0;
                padding: ${padTop}mm ${padRight}mm ${padBottom}mm ${padLeft}mm;
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                text-align: center; cursor: move;">
                <img src="${s.dataUrl}" draggable="false" style="height: ${dims.barHeightMm}mm; width: auto; pointer-events: none;">
                ${s.caption ? `<div style="font-size: 2.6mm; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; color: #000;">${s.caption}</div>` : ''}
            </div>
        </div>`;
    }).join('');
}

// Bound to each margin/size input's oninput — saves immediately (an edit IS the new default
// the moment it's made, even before Print is pressed) and updates the live preview.
function onBarcodeMarginChange() {
    localStorage.setItem(BARCODE_MARGIN_STORAGE_KEY, JSON.stringify(_readBarcodeSettings()));
    renderBarcodePreview();
}

function resetBarcodeMargins() {
    const defaults = { top: 0, bottom: 0, left: 0, right: 0, scale: 100 };
    _writeBarcodeSettings(defaults);
    localStorage.setItem(BARCODE_MARGIN_STORAGE_KEY, JSON.stringify(defaults));
    renderBarcodePreview();
}

// --- Mouse drag/resize for the preview box itself, mirroring the number inputs ---
// Two distinct gestures, both reflected live into the fields and saved immediately (same as
// typing a value): dragging an edge HANDLE resizes the barcode itself bigger/smaller (moves
// the shared "Barcode Size" field — any edge, dragged outward from the box's center, grows
// it); dragging the barcode/caption CONTENT nudges its position without changing the box's
// overall size (one side's margin grows exactly as much as the opposite side's shrinks). Both
// drive the same onBarcodeMarginChange() persistence path, just via mouse deltas instead of
// typed values.
const BARCODE_MM_PER_PX = 25.4 / 96; // inverse of the 96 CSS px/inch used elsewhere (see _measureTextWidthMm)
const BARCODE_SCALE_PERCENT_PER_MM = 4; // drag sensitivity for the resize handles
let _barcodeDragState = null;

function _clampBarcodeMargin(value) {
    return Math.max(-5, Math.min(10, Math.round(value * 2) / 2)); // snap to the inputs' own 0.5mm step
}

function _clampBarcodeScale(value) {
    return Math.max(50, Math.min(300, Math.round(value)));
}

function startBarcodeEdgeDrag(e, edge) {
    e.preventDefault();
    e.stopPropagation();
    _barcodeDragState = { mode: 'edge', edge, startX: e.clientX, startY: e.clientY, start: _readBarcodeSettings() };
    document.addEventListener('mousemove', _onBarcodeDragMove);
    document.addEventListener('mouseup', _onBarcodeDragEnd);
}

function startBarcodeContentDrag(e) {
    e.preventDefault();
    e.stopPropagation();
    _barcodeDragState = { mode: 'content', startX: e.clientX, startY: e.clientY, start: _readBarcodeSettings() };
    document.addEventListener('mousemove', _onBarcodeDragMove);
    document.addEventListener('mouseup', _onBarcodeDragEnd);
}

function _onBarcodeDragMove(e) {
    if (!_barcodeDragState) return;
    const dxMm = (e.clientX - _barcodeDragState.startX) * BARCODE_MM_PER_PX;
    const dyMm = (e.clientY - _barcodeDragState.startY) * BARCODE_MM_PER_PX;
    const start = _barcodeDragState.start;
    const m = { ...start };

    if (_barcodeDragState.mode === 'edge') {
        let deltaMm;
        switch (_barcodeDragState.edge) {
            case 'top': deltaMm = -dyMm; break;
            case 'bottom': deltaMm = dyMm; break;
            case 'left': deltaMm = -dxMm; break;
            case 'right': deltaMm = dxMm; break;
        }
        m.scale = _clampBarcodeScale(start.scale + deltaMm * BARCODE_SCALE_PERCENT_PER_MM);
    } else {
        m.left = _clampBarcodeMargin(start.left + dxMm);
        m.right = _clampBarcodeMargin(start.right - dxMm);
        m.top = _clampBarcodeMargin(start.top + dyMm);
        m.bottom = _clampBarcodeMargin(start.bottom - dyMm);
    }

    _writeBarcodeSettings(m);
    localStorage.setItem(BARCODE_MARGIN_STORAGE_KEY, JSON.stringify(m));
    renderBarcodePreview();
}

function _onBarcodeDragEnd() {
    _barcodeDragState = null;
    document.removeEventListener('mousemove', _onBarcodeDragMove);
    document.removeEventListener('mouseup', _onBarcodeDragEnd);
}

function closeBarcodePreviewModal() {
    document.getElementById('barcode-preview-modal').style.display = 'none';
    _pendingBarcodeStickers = null;
}

// Opens a preview step for a small roll-fed barcode sticker (a real physical label, unlike
// a full A4/Letter sheet) instead of printing straight away — each sticker's page is sized
// around its own barcode/caption content rather than a fixed guess, per `stickers`: [{
// caption, barcodeValue }]. Every sticker in one call shares the same page size (the widest
// one needed in the batch), so a whole multi-tube order still prints as one continuous job.
// Margin/size adjustment happens in the modal (see confirmBarcodePrint()); this function only
// renders the preview.
function printBarcodeStickers(stickers) {
    _pendingBarcodeStickers = stickers.map(s => {
        const canvas = document.createElement('canvas');
        JsBarcode(canvas, s.barcodeValue, { format: 'CODE128', width: 1, height: 60, displayValue: false, margin: 0 });
        return {
            ...s,
            dataUrl: canvas.toDataURL('image/png'),
            barAspect: canvas.width / canvas.height, // preserved at any scale
            captionWidthMm: s.caption ? Math.min(_measureTextWidthMm(s.caption, 9, false), BARCODE_MAX_CAPTION_WIDTH_MM) : 0,
        };
    });

    _writeBarcodeSettings(_loadBarcodeSettings());
    renderBarcodePreview();
    document.getElementById('barcode-preview-modal').style.display = 'block';
}

// Sends the previewed sticker(s) to print — called from the preview modal's Print button.
// Bakes the currently-shown margins/scale in exactly as shown in the live preview (same
// _barcodeContentDims()/_barcodePaddingMm() box-sizing math), then prints exactly as
// printBarcodeStickers() used to do unconditionally before this preview step existed.
function confirmBarcodePrint() {
    if (!_pendingBarcodeStickers || !_pendingBarcodeStickers.length) {
        closeBarcodePreviewModal();
        return;
    }
    const m = _readBarcodeSettings();
    const padTop = _barcodePaddingMm(m.top), padRight = _barcodePaddingMm(m.right);
    const padBottom = _barcodePaddingMm(m.bottom), padLeft = _barcodePaddingMm(m.left);
    const first = _pendingBarcodeStickers[0];
    const firstDims = _barcodeContentDims(first, m.scale);
    const width = Math.max(1, Math.ceil(firstDims.widthMm + padLeft + padRight));
    const height = Math.max(1, Math.ceil(firstDims.heightMm + padTop + padBottom));

    let html = `<html><head><title>Print Barcode</title><style>
        @page { size: ${width}mm ${height}mm; margin: 0; }
        * { box-sizing: border-box; }
        body { margin: 0; font-family: Arial, sans-serif; }
        .sticker {
            width: ${width}mm; height: ${height}mm; padding: ${padTop}mm ${padRight}mm ${padBottom}mm ${padLeft}mm;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            page-break-after: always; text-align: center;
        }
        .sticker .caption { font-size: 2.6mm; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
        .sticker img { height: ${firstDims.barHeightMm}mm; width: auto; }
    </style></head><body>`;
    _pendingBarcodeStickers.forEach(s => {
        html += `<div class="sticker"><img src="${s.dataUrl}">${s.caption ? `<div class="caption">${s.caption}</div>` : ''}</div>`;
    });
    html += '<script>window.onload = function(){ setTimeout(()=>{window.print(); window.close();}, 200); }</script></body></html>';

    const printWindow = window.open('', '_blank', 'width=400,height=300');
    printWindow.document.write(html);
    printWindow.document.close();

    closeBarcodePreviewModal();
}

// 1. Print Receipt
function printReceipt() {
    let printWindow = window.open('', '_blank', 'width=400,height=600');
    const sourceEl = document.getElementById('receipt-printable-area') || document.querySelector('#post-payment-receipt-card');
    let content = sourceEl ? sourceEl.innerHTML : '';
    content = content.replace(/<button.*?>.*?<\/button>/g, ''); // Remove buttons
    
    let html = `<html><head><title>Print Receipt</title><style>
        body { font-family: monospace; padding: 20px; color: #000; text-align: center; }
        table { width: 100%; font-size: 14px; margin-top: 15px; border-collapse: collapse; }
        th, td { border-bottom: 1px dashed #ccc; padding: 5px 0; text-align: left; }
        th:last-child, td:last-child { text-align: right; }
    </style></head><body>${content}
    <script>window.onload = function(){ setTimeout(()=>{window.print(); window.close();}, 200); }</script>
    </body></html>`;
    printWindow.document.write(html);
    printWindow.document.close();
}

// 2. Print Barcode Stickers — one small sticker per sample type/tube (see
// printBarcodeStickers()), not a full sheet of paper per barcode.
function printBarcodes() {
    const groups = groupTestsBySampleType();
    const stickers = Object.entries(groups).map(([sType, data]) => ({
        barcodeValue: data.barcode,
        caption: `${pendingTransaction.patient_name} · ${sType}`,
    }));
    printBarcodeStickers(stickers);
}

// Reprints the sticker for one already-booked test's sample/tube — same deterministic
// value sampleBarcodeValue() would have produced for it at checkout, so it matches
// whatever's physically on that tube already. Called from the "Print Barcode" button on
// each test's card in the visit-results modal (see renderVisitResultsModal()).
function printTestBarcode(visitCode, patientName, sampleType) {
    printBarcodeStickers([{
        barcodeValue: sampleBarcodeValue(visitCode, sampleType),
        caption: `${patientName} · ${sampleType}`,
    }]);
}

// 3. Print the Detailed Sampling Sheet (Matches your Image)
function printSamplingSheet() {
    const groups = groupTestsBySampleType();
    let printWindow = window.open('', '_blank', 'width=800,height=600');
    
    let rows = '';
    for (const [sType, data] of Object.entries(groups)) {
        const barcodeImg = generateBarcodeImage(data.barcode);
        data.tests.forEach((tName, index) => {
            rows += `
                <tr>
                    <td style="padding: 6px; border: 1px solid #000;">${tName}</td>
                    <td style="padding: 6px; border: 1px solid #000; text-align: center;">---</td>
                    <td style="padding: 6px; border: 1px solid #000; text-align: center;">
                        ${index === 0 ? `<img src="${barcodeImg}" style="height: 35px;"><br><small>${data.barcode}</small>` : ''}
                    </td>
                    <td style="padding: 6px; border: 1px solid #000;">${index === 0 ? sType : ''}</td>
                    <td style="padding: 6px; border: 1px solid #000; text-align: center;">Collected</td>
                </tr>
            `;
        });
    }

    let html = `
        <html><head><title>Sampling Details Sheet</title><style>
            body { font-family: 'Segoe UI', Arial, sans-serif; padding: 20px; color: #000; }
            .header { display: flex; justify-content: space-between; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 20px; font-size: 14px; }
            table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 20px; }
            th { border: 1px solid #000; padding: 8px; background: #f8f8f8; text-align: left; }
        </style></head><body>
            <h2 style="text-align: center; text-decoration: underline; margin-bottom: 20px;">Sampling Details Sheet</h2>
            <div class="header">
                <div style="line-height: 1.5;">
                    <strong>Acc. No:</strong> ${pendingTransaction.transaction_id}<br>
                    <strong>Name:</strong> ${pendingTransaction.patient_name}<br>
                    <strong>Date:</strong> ${pendingTransaction.date}
                </div>
                <div style="line-height: 1.5;">
                    <strong>Patient Id:</strong> ${pendingTransaction.patient_id}<br>
                    <strong>Phone:</strong> ${pendingTransaction.patient_phone}<br>
                </div>
            </div>
            <table>
                <thead>
                    <tr><th>Test Name</th><th>---</th><th style="width: 150px; text-align:center;">Barcode</th><th>Sample</th><th>Status</th></tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
            <script>window.onload = function(){ setTimeout(()=>{window.print(); window.close();}, 300); }</script>
        </body></html>
    `;
    printWindow.document.write(html);
    printWindow.document.close();
}

// 5. Draw the Receipt Modal
function generateReceipt() {
    document.getElementById('rec-name').textContent = pendingTransaction.patient_name;
    document.getElementById('rec-pid').textContent = pendingTransaction.patient_id;
    document.getElementById('rec-tid').textContent = pendingTransaction.transaction_id;
    document.getElementById('rec-date').textContent = pendingTransaction.date;
    
    document.getElementById('rec-table-body').innerHTML = pendingTransaction.tests.map((t, i) => `
        <tr>
            <td style="padding: 4px 0;">${t}</td>
            <td style="text-align: right; padding: 4px 0;">${pendingTransaction.prices[i].toFixed(2)} EGP</td>
        </tr>
    `).join('');

    document.getElementById('rec-subtotal').textContent = pendingTransaction.total_price.toFixed(2);
    document.getElementById('rec-discount').textContent = pendingTransaction.discount_percentage;
    const recFracRow = document.getElementById('rec-fraction-discount-row');
    const recFracVal = document.getElementById('rec-fraction-discount');
    const fracAmt = Number(pendingTransaction.fraction_discount || 0);
    if (recFracRow && recFracVal) {
        recFracRow.style.display = fracAmt > 0 ? 'block' : 'none';
        recFracVal.textContent = fracAmt.toFixed(2);
    }
    document.getElementById('rec-method').textContent = pendingTransaction.payment_method;

    // TOTAL PAID reflects what was actually tendered now (amount_paid), not the discounted
    // total due — those only differ when a balance is left remaining.
    const amountPaid = pendingTransaction.amount_paid ?? pendingTransaction.final_payment;
    const remaining = pendingTransaction.remaining_fees || 0;
    document.getElementById('rec-total').textContent = amountPaid.toFixed(2);

    document.getElementById('rec-due-row').style.display = remaining > 0 ? 'block' : 'none';
    document.getElementById('rec-due').textContent = pendingTransaction.final_payment.toFixed(2);
    document.getElementById('rec-remaining-row').style.display = remaining > 0 ? 'block' : 'none';
    document.getElementById('rec-remaining').textContent = remaining.toFixed(2);
}

function closePaymentModal() {
    document.getElementById('payment-modal').style.display = 'none';
    closeBookTestModal();
}

function closePostPaymentModal() {
    const postModal = document.getElementById('post-payment-modal');
    if (postModal) postModal.style.display = 'none';
    pendingTransaction = {}; // Clear memory
    if (_pendingPostPaymentRefresh) {
        _flushDeferredPostPaymentRefresh();
    } else {
        window.__deferDashboardCounterRefresh = false;
    }
}
window.closePostPaymentModal = closePostPaymentModal;

function closeReceiptModal() {
    closePostPaymentModal();
}

// ==========================================
// SETTINGS PAGE LOGIC
// ==========================================

// Handles the real-time image preview when selecting a file
// ==========================================
// SETTINGS PAGE LOGIC & GLOBAL THEME
// ==========================================

// "System Settings" (settings tab: branding, messaging, report credentials, image uploads)
// migrated to React — frontend-lab/src/islands/SettingsTab, mounted by react/lab-islands.js.
// previewImage()/saveSettings() (the settings form's own file-preview and save-payload
// logic) went with it; applyGlobalSettings() below stays vanilla — it's the page-wide
// (sidebar logo/name, background, theme) half, not the settings-form half.

// Apply the saved images to the Sidebar and Background
async function applyGlobalSettings() {
    try {
        const response = await apiFetch('/api/lab/settings');
        if (!response.ok) return;
        
        const settings = await response.json();
        const timestamp = new Date().getTime(); // Force browser to refresh images

        const logoutEl = document.getElementById('hr-force-logout-time');
        const displayLogoutEl = document.getElementById('display-logout-time');
        if (settings.force_logout_time) {
            systemPolicies.forceLogoutTime = settings.force_logout_time;
            if (logoutEl) logoutEl.value = settings.force_logout_time;
            if (displayLogoutEl) displayLogoutEl.textContent = `Daily logout is set to: ${settings.force_logout_time} (master & exempted users only are exempt)`;
        } else {
            systemPolicies.forceLogoutTime = null;
            if (logoutEl) logoutEl.value = '';
            if (displayLogoutEl) displayLogoutEl.textContent = '';
        }

        const resumeEl = document.getElementById('hr-login-resume-time');
        const displayResumeEl = document.getElementById('display-resume-time');
        if (settings.login_resume_time) {
            systemPolicies.loginResumeTime = settings.login_resume_time;
            if (resumeEl) resumeEl.value = settings.login_resume_time;
            if (displayResumeEl) displayResumeEl.textContent = `Login resumes at: ${settings.login_resume_time}`;
        } else {
            systemPolicies.loginResumeTime = null;
            if (resumeEl) resumeEl.value = '';
            if (displayResumeEl) displayResumeEl.textContent = '';
        }
        updateSessionPolicyValidation();

        if (settings.idle_logout_timeout !== undefined) {
            // Convert minutes to milliseconds for the background tracker
            const minutes = parseInt(settings.idle_logout_timeout);
            systemPolicies.idleLogoutMs = minutes > 0 ? minutes * 60 * 1000 : 0;
            const idleInput = document.getElementById('hr-idle-logout-timeout');
            if (idleInput) idleInput.value = settings.idle_logout_timeout;
        }
        // Apply Logo (sidebar only now — the Settings tab's own preview is migrated to
        // React, see frontend-lab/src/islands/SettingsTab, and fetches this same endpoint
        // itself rather than reading DOM state this function used to also populate).
        if (settings.logo_path) {
            const sidebarLogo = document.getElementById('sidebar-logo');
            const isBase64 = settings.logo_path.startsWith('data:');
            const logoUrl = isBase64 ? settings.logo_path : `${settings.logo_path}?t=${timestamp}`;
            if (sidebarLogo) sidebarLogo.src = logoUrl;
        }
        if (settings.theme) {
            const safeTheme = applyThemeToDOM(settings.theme);
            localStorage.setItem('theme', safeTheme);
        }

        // Drives the topbar WhatsApp connect button's visibility — see toggleMessagingOptions()'s
        // own comment for why it takes these as args instead of reading (now React-owned) DOM.
        toggleMessagingOptions(!!settings.msg_enabled, settings.msg_method);
        _camerasEnabled = settings.cameras_enabled !== false;
        updateTopbarCamerasButton();

        // Apply Cover Background (page-wide; theme-aware overlay + full-bleed cover)
        if (settings.cover_path) {
            const isBase64 = settings.cover_path.startsWith('data:');
            const coverUrl = isBase64 ? settings.cover_path : `${settings.cover_path}?t=${timestamp}`;
            applyCoverBackgroundToDOM(coverUrl);
        }

        // Apply Lab Name & Subtitle (sidebar only — see the Logo comment above)
        if (settings.lab_name) {
            const sidebarName = document.getElementById('sidebar-brand-name');
            if (sidebarName) sidebarName.textContent = settings.lab_name;
        }

        if (settings.lab_subtitle) {
            const sidebarSub = document.getElementById('sidebar-brand-sub');
            if (sidebarSub) sidebarSub.textContent = settings.lab_subtitle;
        }

        // Cache lightweight brand identity so refreshes paint the exact logo/name immediately
        try {
            localStorage.setItem('lab_brand_cache', JSON.stringify({
                logo_path: settings.logo_path && !settings.logo_path.startsWith('data:') ? settings.logo_path : (settings.logo_path && settings.logo_path.length < 180000 ? settings.logo_path : ''),
                lab_name: settings.lab_name || '',
                lab_subtitle: settings.lab_subtitle || '',
            }));
        } catch {}
    } catch (error) {
        console.error("Failed to load global settings:", error);
    }
}

// 3. Load these settings the exact second the page opens
document.addEventListener('DOMContentLoaded', () => {
    applyGlobalSettings();
});

function goToAddPatientTab() {
    // Look for the Lab version first ("add-client")
    const labTab = document.querySelector('.nav-tab[data-tab="add-client"]');
    // Look for the Clinic version second ("add-patient")
    const clinicTab = document.querySelector('.nav-tab[data-tab="add-patient"]');
    
    // Click whichever one actually exists on the page
    if (labTab) {
        labTab.click();
    } else if (clinicTab) {
        clinicTab.click();
    } else {
        console.error("Could not find the Add Patient tab in the sidebar.");
    }
}

// ==========================================
// TRANSACTIONS HISTORY & FINANCIAL DASHBOARD
// ==========================================

let allTransactions = [];

// 1. Fetch Transactions from Python Database
async function fetchTransactionsData() {
    try {
        // 1. USE APIFETCH FOR OFFLINE INTERCEPTION!
        const response = await apiFetch('/api/transactions');
        
        if (response.ok) {
            allTransactions = await response.json();
        } else if (response.status === 503) {
            console.warn("[Offline] Skipped transactions refresh. Using cached data.");
            // Do NOT wipe the array. Leave allTransactions exactly as it is!
        } else {
            console.error("Server error loading transactions.");
        }
        
        // Transaction History and Financial Overview both migrated to React and fetch their
        // own copies of /api/transactions now — this function stays alive purely to keep
        // `allTransactions` fresh for the checkout modal's payment-method <datalist> below, and
        // to tell Financial Overview to refetch (a transaction may have just changed here,
        // e.g. via window.fetchTransactionsData() called from TransactionHistoryTab's own
        // writes) — same lab:refresh-* CustomEvent bridge refreshVisibleTables() uses.
        window.dispatchEvent(new CustomEvent('lab:refresh-financial-overview'));
        populatePaymentMethodOptions();

    } catch (error) {
        console.error("Error loading transactions:", error);
    }
}

// Payment method field (checkout modal) is a free-text <input> with a <datalist> built
// from whatever payment_method values already exist in transaction history, plus a small
// default set so it's never empty before any transaction exists — typing a brand-new
// method is allowed, and using it on a transaction makes it a real suggestion next time.
const DEFAULT_PAYMENT_METHODS = ['Cash', 'Visa', 'InstaPay', 'Vodafone Cash'];

function populatePaymentMethodOptions() {
    const datalist = document.getElementById('pay-method-list');
    if (!datalist) return;
    const methods = [...new Set([
        ...DEFAULT_PAYMENT_METHODS,
        ...allTransactions.map(t => t.payment_method).filter(Boolean),
    ])].sort();
    datalist.innerHTML = methods.map(m => `<option value="${m}">`).join('');
}

// Transaction History table (filter/pagination/bulk-delete) and the Complete Payment
// modal migrated to React — see
// frontend-lab/src/islands/TransactionHistoryTab/{TransactionHistoryTab,CompletePaymentModal}.tsx.

// Financial Overview (calculateFinancials()/renderFinancialCharts(), and the
// revChartInstance/genderChartInstance/testChartInstance globals they used) migrated to
// React — see frontend-lab/src/islands/FinancialOverviewTab/FinancialOverviewTab.tsx.

// ==========================================
// WAREHOUSE MANAGEMENT SYSTEM
// ==========================================

// Mirrors the exact admin/master check setupUIForRole() already uses to decide tab
// visibility — used here to gate warehouse actions that are admin-only server-side too
// (bill status changes, work-order approve/reject, batch disposal).
function isAdminUser() {
    const role = (currentUser?.role || '').toLowerCase();
    return role === 'admin' || role === 'lab_master' || isMasterUser();
}

// Item list rendering (incl. the "Expired Only" filter/category filter+color), CRUD, the
// "Review Expired" button, and Batches (receive/FEFO view/dispose) all moved to React — see
// frontend-lab/src/islands/WarehouseTab. This now only keeps the `warehouseItems` global
// fresh for the still-vanilla Work-Orders modal and Excel import that read it directly, and
// tells the React tab to refresh via the same lab:refresh-* CustomEvent bridge used everywhere
// else — every mutating warehouse flow (item save/delete, Excel import, scan) already calls
// this function, so nothing else needed to change to pick up the new event.
async function fetchWarehouseData() {
    try {
        const response = await apiFetch('/api/warehouse');
        if (response.ok) {
            warehouseItems = await response.json();
            window.dispatchEvent(new CustomEvent('lab:refresh-warehouse'));
        }
    } catch (error) {
        console.error("Failed to load warehouse data", error);
    }
}

// populateWarehouseCategoryOptions()/categoryColor()/renderWarehouseTable() (item list +
// category filter/color) and openWarehouseModal()/closeWarehouseModal()/saveWarehouseItem()
// (Add/Edit Item) migrated to React — see frontend-lab/src/islands/WarehouseTab.

// Batches — FEFO view (openItemBatchesModal), receive-into-batch (openReceiveBatchModal),
// and expired-batch disposal (openExpiredBatchesModal/confirmDisposeBatch) migrated to React
// — see frontend-lab/src/islands/WarehouseTab/{ItemBatchesModal,ReceiveBatchModal,
// ExpiredBatchesModal}.tsx. generateBarcodeImage() (barcode-engine section above) stays here
// since printSamplingSheet() still uses it for an unrelated feature.

// updateBulkWarehouseBtn()/toggleAllWarehouseBoxes()/handleBulkDeleteWarehouse() (item
// checkboxes + bulk delete) migrated to React — see
// frontend-lab/src/islands/WarehouseTab/WarehouseTab.tsx.

// --- Excel Import Engine for Warehouse ---
async function processWarehouseExcelImport(event) {
    const file = event.target.files[0];
    if (!file) return;

    showAlert(t('excel_reading_warehouse', 'Reading Warehouse Excel file...'), 'info');
    const reader = new FileReader();
    
    reader.onload = async function(e) {
        try {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, {type: 'array'});
            const json = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
            
            // 1. Create a map of existing items (using lowercase names for strict comparison)
            const existingItemsMap = new Map();
            warehouseItems.forEach(i => existingItemsMap.set(i.name.toLowerCase(), i));
            
            let successCount = 0;
            let skippedCount = 0;
            
            for (let row of json) {
                const cleanRow = {};
                for (let key in row) cleanRow[key.trim().toLowerCase()] = row[key];

                const name = cleanRow["item name"] || cleanRow["name"] || cleanRow["item"] || cleanRow["الاسم"] || cleanRow["الصنف"];
                if (!name) continue;

                // 2. Check for Duplication
                const normalizedName = String(name).trim().toLowerCase();
                
                if (existingItemsMap.has(normalizedName)) {
                    // Ask the user before proceeding
                    let addAnyway = confirm(
                        `⚠️ DUPLICATE FOUND!\n\n` +
                        `Item: "${name}"\n` +
                        `This item already exists in the warehouse.\n\n` +
                        `Do you want to add a duplicate anyway?\n` +
                        `[OK] = Add duplicate\n` +
                        `[Cancel] = Skip this item`
                    );
                    
                    if (!addAnyway) {
                        skippedCount++;
                        continue; // Skip to the next row
                    }
                }

                // Smart Category Matching
                let rawCat = String(cleanRow["category"] || cleanRow["القسم"] || cleanRow["النوع"] || "").toLowerCase();
                let category = "Housekeeping"; 
                if (rawCat.includes("chem") || rawCat.includes("كيماو")) category = "Chemical";
                if (rawCat.includes("inst") || rawCat.includes("أدا") || rawCat.includes("ادوات")) category = "Instruments";

                const payload = {
                    name: String(name).trim(),
                    category: category,
                    quantity: parseInt(cleanRow["quantity"] || cleanRow["qty"] || cleanRow["الكمية"]) || 0,
                    critical_level: parseInt(cleanRow["critical level"] || cleanRow["critical"] || 5),
                    unit: String(cleanRow["unit"] || cleanRow["الوحدة"] || "Pieces").trim()
                };

                const response = await apiFetch('/api/warehouse', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                
                if (response.ok) successCount++;
            }

            event.target.value = ''; 
            showAlert(t('warehouse_import_complete', 'Import complete: {added} added, {skipped} skipped.', {added: successCount, skipped: skippedCount}), 'success');
            fetchWarehouseData(); 

        } catch (error) {
            console.error("Excel Error:", error);
            showAlert(t('excel_parse_failed', 'Failed to parse Excel file.'), 'error');
        }
    };
    reader.readAsArrayBuffer(file);
}

// ==========================================
// WAREHOUSE BILLS ENGINE
// ==========================================

// Single-item order (New Bill), bulk order (bulk-bill-*), Bills History (incl. per-bill and
// per-bulk-group status changes), and Receive-into-batch all migrated to React — see
// frontend-lab/src/islands/WarehouseTab. Nothing vanilla reads bill data anymore, so the old
// `warehouseBills` global that openReceiveBatchModal() used to populate is gone too.

// printBulkBill() migrated to React (BulkBillDetailModal's own print()) — see
// frontend-lab/src/islands/WarehouseTab.

// Work Orders (create/request, admin approve/reject) and Fulfill-via-Scan
// (barcode-driven per-batch fulfillment with server-side FEFO 409/override) migrated to
// React — see frontend-lab/src/islands/WarehouseTab/{WorkOrderModal,WorkOrdersHistoryModal,
// WorkOrderDetailModal,FulfillScanModal}.tsx. This was the last vanilla piece of Warehouse
// (see docs/app_react_migration.md) — the `.warehouse-checkbox`/`data-id` DOM convention
// openWorkOrderModal() used to read is gone too, since WarehouseTab.tsx now passes its own
// selection state straight into WorkOrderModal as a prop.

// ==========================================
// SECURITY, RBAC & USER MANAGEMENT
// ==========================================
// User CRUD + permissions (fetchUsers/createNewUser/deleteUser/openAccessModal/
// savePermissions) migrated to React — see frontend-lab/src/islands/SecurityRBACTab.
// switchRole()/initializeUserSecurity() below are a separate, unrelated mechanism (the
// master-only "View As" role simulator + the real-role tab-visibility fallback) and stay
// vanilla.

let currentActiveRole = 'lab_master';
let _viewAsUsersCache = [];
let _viewAsRolesCache = [];

async function populateViewAsDropdown() {
    if (!isRealMasterUser()) return;
    const selectEl = document.getElementById('role-simulator');
    if (!selectEl) return;

    const prevVal = selectEl.value || 'lab_master';
    try {
        const [usersRes, rolesRes] = await Promise.all([
            apiFetch('/api/auth/users'),
            apiFetch('/api/auth/roles'),
        ]);
        const rawUsers = usersRes.ok ? await usersRes.json() : [];
        const rawRoles = rolesRes.ok ? await rolesRes.json() : [];

        _viewAsUsersCache = (Array.isArray(rawUsers) ? rawUsers : []).filter(
            (u) =>
                !String(u.username || '').toLowerCase().endsWith('_master') &&
                !String(u.role || '').toLowerCase().endsWith('_master')
        );
        _viewAsRolesCache = Array.isArray(rawRoles) ? rawRoles : [];

        const escapeOpt = (str) =>
            String(str || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');

        let html = `<option value="lab_master">👑 Lab Master (Full Access)</option>`;

        if (_viewAsUsersCache.length > 0) {
            html += `<optgroup label="👤 Created Users">`;
            _viewAsUsersCache.forEach((u) => {
                const permsArr = (u.permissions || '').split(',').map((p) => p.trim()).filter(Boolean);
                const statusTag = u.is_active === false ? ' [Inactive]' : '';
                html += `<option value="user:${u.id}">👤 ${escapeOpt(u.username)} (${escapeOpt(u.role)} · ${permsArr.length} perms)${statusTag}</option>`;
            });
            html += `</optgroup>`;
        }

        if (_viewAsRolesCache.length > 0) {
            html += `<optgroup label="🎭 Roles (Default Permissions)">`;
            _viewAsRolesCache.forEach((r) => {
                const permsArr = (r.default_permissions || '').split(',').map((p) => p.trim()).filter(Boolean);
                html += `<option value="role:${escapeOpt(r.name)}">🎭 Role: ${escapeOpt(r.name)} (${permsArr.length} perms)</option>`;
            });
            html += `</optgroup>`;
        }

        selectEl.innerHTML = html;
        if ([...selectEl.options].some((o) => o.value === prevVal)) {
            selectEl.value = prevVal;
            // If currently simulating a user/role whose permissions just changed, re-apply live!
            if (prevVal !== 'lab_master') {
                switchRole(prevVal, true);
            }
        } else {
            selectEl.value = 'lab_master';
            if (window._viewAsSimulation) {
                switchRole('lab_master', true);
            }
        }
    } catch (err) {
        console.warn('Could not load users for View As selector:', err);
    }
}
window.populateViewAsDropdown = populateViewAsDropdown;
window.addEventListener('lab:users-updated', () => populateViewAsDropdown());
window.addEventListener('lab:refresh-security', () => populateViewAsDropdown());

// THE SECURITY BOUNCER (Master "View As" Real Created-User & Role Permission Simulator)
function switchRole(selection, isInitialLoad = false) {
    if (!isRealMasterUser()) return;
    const val = String(selection || 'lab_master').trim();
    currentActiveRole = val;

    if (val === 'lab_master') {
        window._viewAsSimulation = null;
        setupUIForRole();
        updateUserInfo();
        if (typeof renderNotifications === 'function') renderNotifications();
        window.dispatchEvent(new CustomEvent('lab:view-as-changed', { detail: { simulation: null } }));
        if (!isInitialLoad) {
            showAlert(t('role_switched', 'Returned to Master view (Full Access).'), 'success');
        }
        return;
    }

    let sim = null;
    if (val.startsWith('user:')) {
        const uid = Number(val.slice(5));
        const foundUser = _viewAsUsersCache.find((u) => Number(u.id) === uid);
        if (foundUser) {
            const perms = (foundUser.permissions || '').split(',').map((p) => p.trim()).filter(Boolean);
            sim = {
                type: 'user',
                id: foundUser.id,
                username: foundUser.username,
                role: foundUser.role || 'user',
                roles: Array.isArray(foundUser.roles) ? foundUser.roles : [foundUser.role || 'user'],
                permissions: perms,
                dashboard_cards: Array.isArray(foundUser.dashboard_cards) ? foundUser.dashboard_cards : undefined,
                role_features: foundUser.role_features || undefined,
                organization_id: foundUser.organization_id ?? null,
            };
        }
    } else if (val.startsWith('role:')) {
        const rName = val.slice(5);
        const foundRole = _viewAsRolesCache.find((r) => String(r.name).toLowerCase() === rName.toLowerCase());
        if (foundRole) {
            const perms = (foundRole.default_permissions || '').split(',').map((p) => p.trim()).filter(Boolean);
            sim = {
                type: 'role',
                id: `role_${foundRole.name}`,
                username: `Role: ${foundRole.name}`,
                role: foundRole.name,
                roles: [foundRole.name],
                permissions: perms,
                dashboard_cards: Array.isArray(foundRole.dashboard_cards) ? foundRole.dashboard_cards : undefined,
                role_features: foundRole.role_features || undefined,
                organization_id: null,
            };
        }
    } else {
        // Legacy fallback if called with 'Admin' / 'User'
        const foundRole = _viewAsRolesCache.find((r) => String(r.name).toLowerCase() === val.toLowerCase());
        const perms = foundRole
            ? (foundRole.default_permissions || '').split(',').map((p) => p.trim()).filter(Boolean)
            : [];
        sim = {
            type: 'role',
            id: `role_${val}`,
            username: `Role: ${val}`,
            role: val.toLowerCase(),
            permissions: perms,
        };
    }

    window._viewAsSimulation = sim;
    setupUIForRole();
    updateUserInfo();
    if (typeof renderNotifications === 'function') renderNotifications();
    window.dispatchEvent(new CustomEvent('lab:view-as-changed', { detail: { simulation: sim } }));

    if (!isInitialLoad && sim) {
        showAlert(
            `👁️ Viewing as ${sim.username} (${sim.role}) — showing exact ${sim.permissions.length} granted permission(s).`,
            'info'
        );
    }
}


// Load users when app starts
// 5. Check Real Login & Enforce Security Automatically
async function initializeUserSecurity() {
    try {
        const userData = currentUser || await (async () => {
            const response = await apiFetch('/api/auth/current_user');
            return response.ok ? await response.json() : null;
        })();
        if (!userData) return;
        if (!currentUser) {
            currentUser = userData;
            window.currentUser = userData;
        }

        const simulator = document.getElementById('role-simulator-container');
        if (userData.is_master || (userData.id && String(userData.id).startsWith('master_'))) {
            if (simulator) simulator.style.display = 'flex';
            await populateViewAsDropdown();
        } else {
            if (simulator) simulator.style.display = 'none';
        }
    } catch (error) {
        console.error("Failed to verify user session", error);
    }
}

// Add this to your main setup (or bottom of script_lab.js)
document.addEventListener('click', function(e) {
    // Close all dropdowns if clicking outside
    if (!e.target.matches('.btn.ghost')) {
        document.querySelectorAll('.action-dropdown-content').forEach(d => d.style.display = 'none');
    }
    
    // Open the one that was clicked
    if (e.target.matches('.btn.ghost') && e.target.nextElementSibling?.classList.contains('action-dropdown-content')) {
        const content = e.target.nextElementSibling;
        content.style.display = content.style.display === 'block' ? 'none' : 'block';
    }
});

// ==========================================
// EXCEL EXPORT ENGINE — real .xlsx workbooks via the SheetJS library already loaded for
// Excel *import* (index_lab.html's xlsx.full.min.js), not a .csv file wearing an "Excel"
// label. Every "📥 Export to Excel" button across the app calls this.
// ==========================================
function exportTableToExcel(btnElement, filename, containerSelector) {
    // Most callers render the export button inside a header row that's immediately
    // followed by a sibling ".table-container" holding the actual table — target that
    // specific table instead of "the first table anywhere in this tab/modal". The Dashboard
    // tab in particular has a second, unrelated 5-row "Latest Registered Clients" table
    // earlier in the DOM; searching the whole tab-content grabbed that one instead of the
    // KPI drill-down table the button actually belongs to. A caller whose button sits one
    // level deeper (e.g. grouped with other action buttons in their own wrapper div, so
    // "next sibling of the button's parent" isn't the table container) passes an explicit
    // containerSelector instead of relying on this relative-DOM guess.
    const table = containerSelector
        ? document.querySelector(containerSelector)?.querySelector('table')
        : btnElement.parentElement?.nextElementSibling?.querySelector('table');

    if (!table) {
        showAlert(t('no_table_to_export', 'Error: No table found to export.'), 'error');
        return;
    }

    const rows = table.querySelectorAll('tr');

    // Identify the "Action"/checkbox columns so we don't export buttons or checkbox cells.
    let actionColIndex = -1;
    let checkboxColIndex = -1;
    const headers = table.querySelectorAll('th');
    headers.forEach((th, index) => {
        if (th.innerText.includes('Action') || th.innerText.includes('إجراء')) {
            actionColIndex = index;
        }
        if (th.querySelector('input[type="checkbox"]')) {
            checkboxColIndex = index;
        }
    });

    const sheetData = [];
    for (let i = 0; i < rows.length; i++) {
        const row = [];
        const cols = rows[i].querySelectorAll('td, th');

        for (let j = 0; j < cols.length; j++) {
            if (j === actionColIndex || j === checkboxColIndex) continue;
            if (cols[j].querySelector('input[type="checkbox"]')) continue;
            row.push(cols[j].innerText.replace(/(\r\n|\n|\r)/gm, ' ').trim());
        }
        sheetData.push(row);
    }

    const worksheet = XLSX.utils.aoa_to_sheet(sheetData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Sheet1');
    XLSX.writeFile(workbook, (filename || 'export') + '.xlsx');
}
// ==========================================
// EXCEL IMPORT ENGINE (PATIENTS / CLIENTS)
// ==========================================
async function processPatientExcelImport(event) {
    const file = event.target.files[0];
    if (!file) return;

    showAlert(t('excel_reading_patients', 'Reading Patient Excel file... Please wait.'), 'info');

    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, {type: 'array'});
            const firstSheetName = workbook.SheetNames[0];
            const json = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheetName]);
            
            if (json.length === 0) {
                showAlert(t('excel_sheet_empty', 'The Excel sheet is empty.'), 'warn');
                return;
            }

            // 1. Create a map of existing patients to check for duplicates
            // We combine First+Last Name and Phone to make a unique key
            const existingPatientsMap = new Set();
            clients.forEach(c => {
                const fullName = `${c.first_name || ''} ${c.last_name || ''}`.trim().toLowerCase();
                const phone = (c.phone || '').trim();
                existingPatientsMap.add(`${fullName}-${phone}`);
            });

            let toImport = [];

            // 2. Loop and map the Excel rows
            for (let row of json) {
                // Clean headers
                const cleanRow = {};
                for (let key in row) {
                    cleanRow[key.trim().toLowerCase()] = row[key];
                }

                // A. Handle Names (If they only provide one "Name" column, split it into First/Last)
                let rawName = cleanRow["name"] || cleanRow["patient name"] || cleanRow["اسم المريض"] || cleanRow["الاسم"] || cleanRow["اسم الحالة"] || cleanRow["المريض"] || cleanRow["الاسم بالكامل"] || cleanRow["اسم"] || "";
                let fName = cleanRow["first name"] || cleanRow["الاسم الاول"] || "";
                let lName = cleanRow["last name"] || cleanRow["اسم العائلة"] || cleanRow["اللقب"] || "";

                if (!fName && rawName) {
                    const parts = rawName.toString().trim().split(" ");
                    fName = parts[0];
                    lName = parts.slice(1).join(" ") || "Unknown"; 
                }

                if (!fName) continue; // Skip completely blank rows

                // B. Handle Phone (Bulletproof Arabic Matching)
                let phoneRaw = cleanRow["phone"] || cleanRow["mobile"] || cleanRow["رقم الهاتف"] || cleanRow["الموبايل"] || cleanRow["تليفون"] || cleanRow["رقم الجوال"] || cleanRow["رقم الموبايل"] || cleanRow["التليفون"] || cleanRow["موبايل"] || "";
                
                // Clean the phone number (remove anything that isn't a number)
                let phone = phoneRaw.toString().replace(/[^0-9]/g, '');
                
                // 🚨 NEW: If the phone is blank or too short, send a dummy number that passes validation
                if (!phone || phone.length < 8) {
                    phone = "00000000000"; 
                } else if (!phone.startsWith("0")) {
                    phone = "0" + phone;
                }

                // C. Handle Gender
                let genderRaw = cleanRow["gender"] || cleanRow["sex"] || cleanRow["النوع"] || cleanRow["الجنس"] || cleanRow["ذكر/انثى"] || "Male";
                genderRaw = genderRaw.toString().toLowerCase().trim();
                let gender = (genderRaw.includes("f") || genderRaw.includes("انثى") || genderRaw.includes("أنثى") || genderRaw.includes("أنثي") || genderRaw === "أنثي") ? "Female" : "Male";

                // D. Handle DOB / Age
                let dob = cleanRow["dob"] || cleanRow["date of birth"] || cleanRow["تاريخ الميلاد"] || cleanRow["الميلاد"] || "1990-01-01";
                let age = cleanRow["age"] || cleanRow["السن"] || cleanRow["العمر"] || "";

                if (age && dob === "1990-01-01") {
                    const currentYear = new Date().getFullYear();
                    const calculatedYear = currentYear - parseInt(age);
                    dob = `${calculatedYear}-01-01`;
                }

                // 🚨 NEW: Absolute Failsafe Payload. Every field is guaranteed to be valid.
                const payload = {
                    first_name: fName.trim() || "Unknown",
                    last_name: lName.trim() || "Unknown",
                    phone: phone, // Will be 00000000000 if it was missing in Excel
                    gender: gender || "Male",
                    date_of_birth: dob || "1990-01-01",
                    contact_person: "Self"
                };

                // 3. Duplicate Check
                const checkKey = `${payload.first_name.toLowerCase()} ${payload.last_name.toLowerCase()}-${payload.phone}`;

                if (existingPatientsMap.has(checkKey)) {
                    let addAnyway = confirm(
                        `⚠️ DUPLICATE FOUND!\n\n` +
                        `Patient: "${payload.first_name} ${payload.last_name}"\n` +
                        `Phone: ${payload.phone || "N/A"}\n\n` +
                        `This patient already exists. Add anyway?\n` +
                        `[OK] = Add Duplicate\n` +
                        `[Cancel] = Skip`
                    );
                    
                    if (addAnyway) toImport.push(payload);
                } else {
                    toImport.push(payload);
                }
            }

            if (toImport.length === 0) {
                showAlert(t('no_new_patients', 'No new patients to import.'), 'info');
                event.target.value = ''; // Reset input
                return;
            }

            showAlert(t('importing_patients', 'Importing {count} patients...', {count: toImport.length}), 'info');
            let successCount = 0;

            // 4. Send to Database (With Offline Queue Support & Error Logging!)
            for (let payload of toImport) {
                const response = await apiFetch('/api/clients', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                
                if (response.ok) {
                    successCount++;
                } else {
                    // If Python rejects it, print the exact error so we can read it!
                    const errorText = await response.text();
                    console.error(`Backend rejected patient ${payload.first_name}:`, errorText);
                }
            }

            // 5. Clean up and Refresh UI
            event.target.value = ''; 
            showAlert(t('patients_imported', 'Successfully imported {count} patients!', {count: successCount}), 'success');
            
            // Instantly redraw the tables and KPIs
            await loadInitialData(); 
            showTab('clients');

        } catch (error) {
            console.error("Excel Parsing Error:", error);
            showAlert(t('excel_parse_failed_format', "Failed to parse the Excel file. Make sure it's a valid .xlsx or .csv"), 'error');
        }
    };
    
    // Start reading the file
    reader.readAsArrayBuffer(file);
}

// Test Directory's own two-sheet (Tests + Parameters) Excel import/export engine migrated to
// React — see frontend-lab/src/islands/TestListTab/excelImportExport.ts. Fully self-contained
// (getStandardizedTestName/exportTestsWithParameters/processExcelImport were never called or
// read outside this block), so — like the Parameters modal — there's no vanilla global left
// to keep populating here; the React version reads TestListTab's own `tests` state directly
// instead of the vanilla `availableTests` global this used to read.

// openAccessModal()/savePermissions()/EXTRA_PERMISSIONS migrated to React — see
// frontend-lab/src/islands/SecurityRBACTab/SecurityRBACTab.tsx.
window.onerror = function(message, source, lineno, colno, error) {
    const errorText = `System Error: ${message} (at ${source}:${lineno})`;
    
    // Add to notification list
    addNotification(errorText, 'danger');
    
    // Still show the alert on screen
    showAlert(errorText, 'danger');
    
    return false; // Let the browser handle the error normally too
};

// ==========================================
// REAL-TIME PRESENCE & IDLE TRACKER
// ==========================================

let heartbeatTimer;
let lastActivityTime = Date.now();
const IDLE_TIMEOUT_MS = 1 * 60 * 1000; // 1 minute of no activity
const HEARTBEAT_MS = 6 * 1000;         // 6s presence & live policy-revocation check
let currentPresenceState = 'offline';

async function sendPresenceUpdate(status, force = false) {
    if (currentPresenceState === status && !force) return;
    if (!currentUser || !currentUser.username) return; 
    
    currentPresenceState = status;
    
    try {
        await apiFetch('/api/auth/presence', {
            method: 'POST',
            credentials: 'include',
            body: JSON.stringify({ 
                status: status,
                username: currentUser.username
            })
        });
    } catch (error) {
        console.warn("Failed to update presence status in background.");
    }
}

// 1. Just updates the timestamp when the user moves
function updateActivity() {
    lastActivityTime = Date.now();
    
    // Instantly snap back to online if they were idle
    if (currentPresenceState !== 'online') {
        sendPresenceUpdate('online');
    }
}

// 2. The single continuous loop that manages the server connection
function checkPresence() {
    const timeSinceLastActivity = Date.now() - lastActivityTime;
    const isIdle = systemPolicies.idleLogoutMs > 0 && timeSinceLastActivity >= systemPolicies.idleLogoutMs;

    if (timeSinceLastActivity >= IDLE_TIMEOUT_MS) {
        // User is inactive: Send 'idle' ping to keep the session alive on the server
        sendPresenceUpdate('idle', true);
    } else {
        // User is active: Send 'online' ping
        sendPresenceUpdate('online', true);
    }
}

function initializePresenceTracker() {
    const activityEvents = ['mousemove', 'keydown', 'mousedown', 'scroll', 'touchstart'];
    activityEvents.forEach(evt => {
        document.addEventListener(evt, updateActivity, { passive: true });
    });

    // Mobile browsers suspend a backgrounded tab's timers (screen lock, app switch) — so
    // the checkPresence() heartbeat below never runs while that's the case, and 'idle' never
    // gets sent; the status sits stuck on 'online' until the server's own offline timeout
    // fires directly and logs them out, skipping 'idle' entirely. visibilitychange fires
    // synchronously even when other timers are suspended, so use it to report the state
    // change immediately instead of waiting on the polling loop.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            sendPresenceUpdate('idle', true);
        } else {
            updateActivity();
        }
    });

    // Initial ping
    updateActivity();

    // Start the endless heartbeat
    heartbeatTimer = setInterval(checkPresence, HEARTBEAT_MS);
}

window.addEventListener('beforeunload', () => {
    if (currentUser && currentUser.username) {
        const payload = JSON.stringify({ status: 'offline', username: currentUser.username });
        const blob = new Blob([payload], { type: 'application/json' });
        navigator.sendBeacon('/api/auth/presence', blob);
    }
});

setInterval(() => {
    if (!currentUser || isLoggingOut) return;

    // RULE 1: IDLE AUTO-LOGOUT
    if (systemPolicies.idleLogoutMs > 0) {
        const timeSinceLastActivity = Date.now() - lastActivityTime;
        if (timeSinceLastActivity >= systemPolicies.idleLogoutMs) {
            isLoggingOut = true;
            alert(t('session_expired_idle', 'Session expired due to inactivity.'));
            logout();
        }
    }

    // RULE 2: FORCED DAILY LOGOUT (Robust Version) — applies to ALL users except the master
    // account and users explicitly marked exempt in Security -> Manage Access. The server
    // enforces the exact same rule independently (before_request_interceptor in main.py).
    const isPolicyExempt = String(currentUser.id).startsWith('master_')
        || Boolean(currentUser.is_master)
        || Boolean(currentUser.exempt_from_session_policy);
    if (systemPolicies.forceLogoutTime && !isPolicyExempt) {
        const now = new Date();
        const currentTimeStr = now.toTimeString().substring(0, 5); // Returns "HH:MM"

        // Compare string matches
        if (currentTimeStr === systemPolicies.forceLogoutTime) {
            console.log("Idle threshold reached, logging out...");
            isLoggingOut = true;
            alert(t('maintenance_logout', 'Maintenance time reached ({time}). Logging out.', {time: systemPolicies.forceLogoutTime}));
            logout();
        }
    }
}, 30000);

// The #hr-management 10s poll that used to live here (calling the now-removed fetchHRData())
// is gone — HREmployeesTab (frontend-lab/src/islands/HREmployeesTab) has had its own
// equivalent poll since the employee list itself became React, so this was already fully
// redundant even before fetchHRData() was removed.

document.addEventListener('DOMContentLoaded', async () => {
    await initializeUserSecurity();
    
    initializePresenceTracker();

    if (typeof $ !== 'undefined' && typeof $.fn?.clockpicker === 'function') {
        $('#hr-force-logout-time').clockpicker({
            placement: 'bottom',
            align: 'left',
            autoclose: true,
            twelvehour: true,
            donetext: 'Done',
            container: 'body',
            afterDone: updateSessionPolicyValidation,
        });

        $('#hr-login-resume-time').clockpicker({
            placement: 'bottom',
            align: 'left',
            autoclose: true,
            twelvehour: true,
            donetext: 'Done',
            container: 'body',
            afterDone: updateSessionPolicyValidation,
        });
    }

    console.log("Application initialization complete.");
});
// Start the tracker when the app loads
//document.addEventListener('DOMContentLoaded', initializePresenceTracker);
// Start security checks the exact millisecond the app opens
//document.addEventListener('DOMContentLoaded', initializeUserSecurity);

// "Activity Log" (activity-log tab, incl. online-users polling) migrated to React —
// frontend-lab/src/islands/ActivityLogTab, mounted by react/lab-islands.js.

// Fire-and-forget frontend runtime error capture -> System Logs tab
let _lastClientErrKey = '';
let _lastClientErrAt = 0;
function _reportClientErrorToSystemLogs(message, stack, category) {
    try {
        if (!currentUser || !navigator.onLine) return;
        const msg = String(message || 'Unknown frontend error').slice(0, 1200);
        const key = `${category}:${msg.slice(0, 120)}`;
        const now = Date.now();
        if (key === _lastClientErrKey && now - _lastClientErrAt < 5000) return;
        _lastClientErrKey = key;
        _lastClientErrAt = now;
        fetch('/api/system-logs/client-error', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                level: 'ERROR',
                category: category || 'js_error',
                message: msg,
                stack: String(stack || '').slice(0, 6000),
                page_url: window.location.pathname + window.location.search,
            }),
        }).catch(() => {});
    } catch {}
}
window.addEventListener('error', (event) => {
    const err = event && event.error;
    const msg = (err && err.message) || (event && event.message) || 'Unhandled JS error';
    const stack = (err && err.stack) || `${event?.filename || ''}:${event?.lineno || ''}:${event?.colno || ''}`;
    _reportClientErrorToSystemLogs(msg, stack, 'js_error');
});
window.addEventListener('unhandledrejection', (event) => {
    const reason = event && event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || 'Unhandled Promise rejection');
    const stack = reason instanceof Error ? reason.stack : '';
    _reportClientErrorToSystemLogs(msg, stack, 'unhandled_rejection');
});

// Universal click-outside-to-close + Escape handler for ALL popup modals (React & vanilla)
let _modalBackdropMouseDownTarget = null;
document.addEventListener('mousedown', (e) => {
    const t = e.target;
    _modalBackdropMouseDownTarget = (t && t.classList && t.classList.contains('modal')) ? t : null;
});

function _closeModalElement(modalEl) {
    if (!modalEl || !document.contains(modalEl)) return;
    if (getComputedStyle(modalEl).display === 'none') return;
    const closeBtn = modalEl.querySelector(':scope > .modal-content > .close, .close, [data-modal-close]');
    if (closeBtn && typeof closeBtn.click === 'function') {
        closeBtn.click();
    } else {
        modalEl.style.display = 'none';
    }
}

document.addEventListener('click', (e) => {
    const target = e.target;
    if (target && target === _modalBackdropMouseDownTarget && target.classList && target.classList.contains('modal')) {
        // Defer a microtask so any React modal's own backdrop onClick runs first without double-firing
        setTimeout(() => _closeModalElement(target), 0);
    }
    _modalBackdropMouseDownTarget = null;
});

document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const openModals = Array.from(document.querySelectorAll('.modal')).filter(
        (el) => getComputedStyle(el).display !== 'none'
    );
    if (openModals.length > 0) {
        _closeModalElement(openModals[openModals.length - 1]);
    }
});

function showShiftCloseReturnBanner(contextLabel) {
    const banner = document.getElementById('shift-close-return-banner');
    const lbl = document.getElementById('shift-close-return-label');
    if (lbl) lbl.textContent = contextLabel ? `🔍 Checking ${contextLabel} for Shift Close` : '🔍 Checking records for Shift Close';
    if (banner) banner.style.display = 'inline-flex';
}
window.showShiftCloseReturnBanner = showShiftCloseReturnBanner;

function hideShiftCloseReturnBanner() {
    const banner = document.getElementById('shift-close-return-banner');
    if (banner) banner.style.display = 'none';
}
window.hideShiftCloseReturnBanner = hideShiftCloseReturnBanner;

function returnToShiftCloseModal() {
    hideShiftCloseReturnBanner();
    showTab('day-close');
    setTimeout(() => {
        window.dispatchEvent(new CustomEvent('lab:resume-shift-close'));
    }, 60);
}
window.returnToShiftCloseModal = returnToShiftCloseModal;

// Fired once per tab switch (see showTab()) rather than on every background polling GET —
// that would be noise, not a meaningful "what did they look at". Fire-and-forget: a failed
// view-log call shouldn't block or error out normal navigation.
function logTabView(tabName) {
    if (typeof currentUser === 'undefined' || !currentUser) return;
    apiFetch('/api/activity/view', {
        method: 'POST',
        body: JSON.stringify({ tab: tabName }),
    }).catch(() => {});
}


// ==========================================================================
// UNIVERSAL POPUP "← Back" BUTTON & MULTI-STEP MODAL NAVIGATION
// Ensures every popup/modal window (vanilla or React portal) has a Back button
// to return cleanly to the previous step if something was missed.
// ==========================================================================
(function initUniversalModalBackButtons() {
    const PREV_MODAL_MAP = {
        'payment-modal': 'book-test-modal',
        'barcode-preview-modal': 'post-payment-modal',
    };

    function handleModalBackClick(modalEl, contentEl) {
        // 1. If the modal has an explicit internal step-back button (e.g. multi-step wizard), trigger it
        const innerStepBack = contentEl.querySelector('[data-modal-step-back]');
        if (innerStepBack && innerStepBack.offsetParent !== null) {
            innerStepBack.click();
            return;
        }

        // 2. Multi-step vanilla modal chain (e.g. Payment -> Book Test modal with selections preserved)
        const modalId = modalEl.id || '';
        const prevId = modalEl.getAttribute('data-prev-modal') || PREV_MODAL_MAP[modalId];
        if (prevId) {
            const prevEl = document.getElementById(prevId);
            if (prevEl) {
                modalEl.style.display = 'none';
                if (modalId === 'payment-modal' && prevId === 'book-test-modal' && currentBookingClientId == null && pendingTransaction && pendingTransaction.patient_id != null) {
                    const restoredTests = {};
                    (pendingTransaction.tests || []).forEach((name, idx) => {
                        restoredTests[name] = {
                            price: (pendingTransaction.prices || [])[idx] || 0,
                            sample_type: (pendingTransaction.sampleTypes || [])[idx] || 'Unspecified',
                        };
                    });
                    openBookTestModal(pendingTransaction.patient_id, {
                        preserveDraft: {
                            selectedTests: restoredTests,
                            physicianName: pendingTransaction.physician_name && pendingTransaction.physician_name !== 'Self' ? pendingTransaction.physician_name : '',
                        },
                    });
                    return;
                }
                prevEl.style.display = prevId === 'post-payment-modal' ? 'flex' : 'block';
                return;
            }
        }

        // 3. Default: close the current popup back to the previous screen via its close button
        const closeBtn = contentEl.querySelector(':scope > .close, .close');
        if (closeBtn && typeof closeBtn.click === 'function') {
            closeBtn.click();
            return;
        }
        modalEl.style.display = 'none';
    }

    function ensureBackButton(modalEl) {
        if (!modalEl || modalEl.nodeType !== 1) return;
        // Skip irreversible completion modals (e.g. Transaction Complete + Receipt)
        if (modalEl.getAttribute('data-no-back') === 'true' || modalEl.id === 'post-payment-modal') return;
        const contentEl = modalEl.querySelector('.modal-content');
        if (!contentEl) return;
        if (contentEl.querySelector(':scope > .modal-back-bar, :scope > .modal-back-btn')) return;

        const bar = document.createElement('div');
        bar.className = 'modal-back-bar';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn ghost modal-back-btn';
        btn.innerHTML = '← Back';
        btn.title = 'Return to previous step';
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleModalBackClick(modalEl, contentEl);
        });

        bar.appendChild(btn);
        contentEl.insertBefore(bar, contentEl.firstChild);
    }

    function scanAllModals() {
        document.querySelectorAll('.modal').forEach(ensureBackButton);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', scanAllModals);
    } else {
        scanAllModals();
    }

    const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
            if (m.type === 'childList') {
                m.addedNodes.forEach((node) => {
                    if (node.nodeType !== 1) return;
                    if (node.classList && node.classList.contains('modal')) {
                        ensureBackButton(node);
                    } else if (node.querySelectorAll) {
                        node.querySelectorAll('.modal').forEach(ensureBackButton);
                    }
                });
            }
        }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
})();
