// Delegates to the opener window's t() (script_lab.js) so alerts here honor whatever
// language the main app tab is set to; falls back to the English `fallback` text if this
// page was opened standalone (no opener) or the opener hasn't loaded translations yet.
function t(key, fallback, vars) {
    if (window.opener && typeof window.opener.t === 'function') {
        return window.opener.t(key, fallback, vars);
    }
    let template = fallback;
    if (vars) {
        Object.keys(vars).forEach(k => {
            template = template.split(`{${k}}`).join(vars[k]);
        });
    }
    return template;
}

// Standalone page (opened in a new window from the pending-samples "Enter Results" action).
// Deliberately not part of script_lab.js's SPA — no shared state needed beyond the visit id.

const visitId = (typeof window.__OFFLINE_VISIT_ID__ !== 'undefined' && window.__OFFLINE_VISIT_ID__ !== null)
    ? String(window.__OFFLINE_VISIT_ID__)
    : window.location.pathname.split('/').filter(Boolean).pop();
const offlineVisitCodeHint = (typeof window.__OFFLINE_VISIT_CODE__ === 'string' && window.__OFFLINE_VISIT_CODE__)
    ? window.__OFFLINE_VISIT_CODE__
    : '';
let schema = null;
let isOfflinePageMode = Boolean(window.__OFFLINE_RESULTS_ENTRY_MODE__);

function _isLocalHostOrLan() {
    try {
        const h = (window.location.hostname || '').toLowerCase();
        if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
        if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    } catch {}
    return false;
}

function _isLikelyOffline() {
    if (window.__OFFLINE_RESULTS_ENTRY_MODE__) return true;
    if (!_isLocalHostOrLan() && typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    try {
        if (window.opener && !window.opener.closed && window.opener._offlineModeActive) return true;
    } catch {}
    return false;
}

async function apiFetch(url, options = {}) {
    options.headers = options.headers || {};
    options.headers['X-App-Mode'] = localStorage.getItem('app_workspace') || 'lab';
    if (options.body && !options.headers['Content-Type']) {
        options.headers['Content-Type'] = 'application/json';
    }

    // Prefer the main app's offline-aware apiFetch when opened from the main dashboard/table
    // so GET caching, IndexedDB sync-outbox queueing, optimistic updates, and Pending Sync all stay unified!
    try {
        if (window.opener && !window.opener.closed && typeof window.opener.apiFetch === 'function') {
            return await window.opener.apiFetch(url, options);
        }
    } catch {}

    // Standalone fallback (e.g. opened directly via Service Worker cache without opener)
    if (_isLikelyOffline() && (!options.method || options.method.toUpperCase() === 'GET')) {
        throw new TypeError('Offline');
    }
    return fetch(url, options);
}

function _renderOfflineBanner(show, customText) {
    let el = document.getElementById('re-offline-banner');
    if (!show) {
        if (el) el.remove();
        return;
    }
    if (!el) {
        el = document.createElement('div');
        el.id = 're-offline-banner';
        el.style.cssText = [
            'margin: 0 0 18px',
            'padding: 12px 16px',
            'border-radius: 10px',
            'background: rgba(245, 158, 11, 0.16)',
            'border: 1px solid rgba(245, 158, 11, 0.5)',
            'color: #fde68a',
            'font-size: 13px',
            'line-height: 1.5',
            'display: flex',
            'align-items: center',
            'gap: 10px',
        ].join(';');
        const header = document.querySelector('.re-header');
        if (header && header.parentNode) {
            header.parentNode.insertBefore(el, header.nextSibling);
        }
    }
    el.innerHTML = `<span style="font-size:18px;">📡</span><div><strong>Offline Cached Page</strong> — ${escapeHtml(
        customText || 'Internet is currently unavailable. Enter and save results normally — they are stored locally and will automatically sync to the server and send to the patient as soon as internet returns.'
    )}</div>`;
}

// Standalone IndexedDB helper in case this tab was opened without window.opener
async function _standaloneLoadCachedSchema() {
    try {
        const ws = localStorage.getItem('app_workspace') || 'lab';
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('HelixOfflineDB', 2);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const readKey = (k) => new Promise((resolve) => {
            try {
                const tx = db.transaction('api-cache', 'readonly');
                const r = tx.objectStore('api-cache').get(`${ws}:${k}`);
                r.onsuccess = () => resolve(r.result ? r.result.data : null);
                r.onerror = () => resolve(null);
            } catch { resolve(null); }
        });
        const cachedSchema = await readKey(`/api/visits/${visitId}/results-schema`);
        if (cachedSchema && cachedSchema.tests) return cachedSchema;

        const visits = (await readKey('/api/visits')) || [];
        const clients = (await readKey('/api/clients')) || [];
        const boot = await readKey('/api/offline/results-bootstrap');
        const visit = visits.find(v => String(v.id) === String(visitId) || (offlineVisitCodeHint && String(v.visit_id) === String(offlineVisitCodeHint)));
        if (!visit) return null;
        const patient = clients.find(c => Number(c.id) === Number(visit.patient_id));
        const gender = (patient?.gender || '').toLowerCase();
        const testsByName = new Map(((boot && boot.tests) || []).map(lt => [String(lt.name || '').toLowerCase(), lt]));
        const tplMap = (boot && boot.templates_by_test) || {};
        const names = Array.isArray(visit.tests) ? visit.tests : [];
        const ids = Array.isArray(visit.test_ids) ? visit.test_ids : [];
        const builtTests = names.filter(n => n && n !== 'None').map((name, idx) => {
            const matched = testsByName.get(String(name).toLowerCase());
            const labTestId = ids[idx] ?? (matched ? matched.id : idx + 1);
            const rawTpls = tplMap[String(labTestId)] || [];
            const params = rawTpls.map(tpl => {
                let lo = tpl.ref_low, hi = tpl.ref_high, txt = tpl.reference_range_text;
                if (gender === 'male' && (tpl.male_ref_low != null || tpl.male_ref_high != null)) {
                    lo = tpl.male_ref_low; hi = tpl.male_ref_high;
                    if (lo != null && hi != null) txt = `${lo} - ${hi}`;
                } else if (gender === 'female' && (tpl.female_ref_low != null || tpl.female_ref_high != null)) {
                    lo = tpl.female_ref_low; hi = tpl.female_ref_high;
                    if (lo != null && hi != null) txt = `${lo} - ${hi}`;
                }
                return Object.assign({}, tpl, { ref_low: lo, ref_high: hi, reference_range_text: txt, result_value: '', absolute_count: '' });
            });
            return { lab_test_id: labTestId, test_name: name, comment: '', parameters: params };
        });
        return {
            visit_id: visit.id,
            visit_code: visit.visit_id || offlineVisitCodeHint || String(visitId),
            status: visit.status || 'collected',
            patient_name: visit.patient_name || (patient ? `${patient.first_name} ${patient.last_name}` : 'Patient'),
            referred_by: visit.physician_name || 'Self',
            date: visit.date || '',
            tests: builtTests,
            all_tests: names,
            completed_tests: Array.isArray(visit.completed_tests) ? visit.completed_tests : [],
            offline_cached: true,
        };
    } catch {
        return null;
    }
}

function escapeAttr(value) {
    return (value ?? '').toString().replace(/"/g, '&quot;');
}

function escapeHtml(value) {
    return (value ?? '').toString()
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Every timestamp from the API is already Africa/Cairo local time (see
// src/utils/timezone.py) — this only reformats the string for display, matching
// formatCairoDateTime() in script_lab.js.
function formatCairoDateTime(value, includeSeconds = true) {
    if (!value) return '';
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!match) return String(value);
    const [, year, month, day, hour, minute, second] = match;
    const datePart = `${day}/${month}/${year}`;
    if (hour === undefined) return datePart;
    const timePart = includeSeconds && second ? `${hour}:${minute}:${second}` : `${hour}:${minute}`;
    return `${datePart} ${timePart}`;
}

// Mirrors the "{lo:g} - {hi:g}" format save_results()/_effective_ref_range use in reports.py
// for the main value's reference range — absolute_ref_low/high aren't pre-formatted into a
// text field server-side the way the main range is, so this schema-driven display formats
// them the same way instead of showing raw numbers.
function absoluteRefRangeText(param) {
    if (param.absolute_ref_low == null || param.absolute_ref_high == null) return '-';
    const trim = (n) => (Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(6))));
    return `${trim(param.absolute_ref_low)} - ${trim(param.absolute_ref_high)}`;
}

async function loadSchema() {
    const loadFromOfflineCache = async () => {
        try {
            if (window.opener && !window.opener.closed && typeof window.opener.buildOfflineResultsSchema === 'function') {
                const built = await window.opener.buildOfflineResultsSchema(visitId, offlineVisitCodeHint);
                if (built) return built;
            }
        } catch {}
        return await _standaloneLoadCachedSchema();
    };

    try {
        if (isOfflinePageMode || _isLikelyOffline() || Number(visitId) < 0) {
            const cached = await loadFromOfflineCache();
            if (cached) {
                isOfflinePageMode = true;
                schema = cached;
                _renderOfflineBanner(true);
                render();
                return;
            }
        }
        const response = await apiFetch(`/api/visits/${visitId}/results-schema`);
        if (response.ok) {
            const json = await response.json();
            if (json && Array.isArray(json.tests)) {
                schema = json;
                if (json.offline_cached || response.headers.get('X-Offline-Cache')) {
                    isOfflinePageMode = true;
                    _renderOfflineBanner(true);
                }
                render();
                return;
            }
        }
        // Fallback to offline schema builder if server/cache returned non-schema fallback
        const fallback = await loadFromOfflineCache();
        if (fallback) {
            isOfflinePageMode = true;
            schema = fallback;
            _renderOfflineBanner(true);
            render();
            return;
        }
        document.getElementById('re-subtitle').textContent = 'Visit not found in server or offline cache.';
    } catch (error) {
        const fallback = await loadFromOfflineCache();
        if (fallback) {
            isOfflinePageMode = true;
            schema = fallback;
            _renderOfflineBanner(true);
            render();
            return;
        }
        document.getElementById('re-subtitle').textContent = 'Error loading visit: ' + error.message;
    }
}

function render() {
    let subtitle = `${schema.patient_name} — Visit ${schema.visit_code} — ${formatCairoDateTime(schema.date, false)}`;
    if (schema.status === 'partially_delivered') {
        subtitle += ` — ${completionStatusLine(schema)}`;
    }
    document.getElementById('re-subtitle').textContent = subtitle;

    const content = document.getElementById('re-content');

    if (!schema.tests.length) {
        content.innerHTML = '<div class="re-empty">No tests booked for this visit.</div>';
        return;
    }

    const cards = schema.tests.map((test, testIndex) => {
        if (!test.parameters.length) {
            return `
                <div class="re-test-card">
                    <h3>${test.test_name}</h3>
                    <p class="re-empty" style="padding: 10px 0;">
                        No parameters defined for this test yet — add them in Test Catalog &gt; Tests List &gt; Parameters.
                    </p>
                </div>
            `;
        }

        const rows = test.parameters.map((param, paramIndex) => `
            <tr>
                <td>
                    ${param.name}
                    ${param.method ? `<span class="re-method">Method: ${param.method}</span>` : ''}
                </td>
                <td>
                    <input type="text" id="re-input-${testIndex}-${paramIndex}" value="${escapeAttr(param.result_value)}"
                           oninput="handleParamInput(${testIndex})">
                </td>
                <td class="re-unit">${param.unit || '-'}</td>
                <td class="re-range">${param.reference_range_text || '-'}</td>
                <td>
                    <input type="text" id="re-abs-${testIndex}-${paramIndex}" value="${escapeAttr(param.absolute_count)}">
                </td>
                <td class="re-unit">${param.absolute_count_unit || '-'}</td>
                <td class="re-range">${absoluteRefRangeText(param)}</td>
            </tr>
        `).join('');

        return `
            <div class="re-test-card">
                <h3>${test.test_name}</h3>
                <table class="re-table">
                    <thead>
                        <tr><th>Parameter</th><th>Result</th><th>Unit</th><th>Ref. Range</th><th>Absolute Count</th><th>Unit</th><th>Ref. Range</th></tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
                <label class="re-comment-label" for="re-comment-${testIndex}">Comment (shown in the report footer)</label>
                <textarea id="re-comment-${testIndex}" class="re-comment" placeholder="Optional note from the technician about this test...">${escapeHtml(test.comment)}</textarea>
            </div>
        `;
    }).join('');

    content.innerHTML = cards + `
        <div class="re-actions">
            <button class="re-btn re-btn-ghost" onclick="previewReport()">
                👁️ Preview Report
            </button>
            <button class="re-btn re-btn-primary" onclick="saveResults()">
                💾 Save &amp; Finalize
            </button>
        </div>
        <div id="re-preview-panel"></div>
    `;
}

// --- PARAMETER AUTO-CALCULATION ("Formula" from the Result Parameters modal) ---
// Fires on every keystroke in any parameter's own input. A formula can reference any number
// of sibling parameters (each embedded as a "{id}" token — see relation_formula's docstring
// in src/models/test_parameter.py), so instead of tracing a single source -> dependent edge,
// every formula-bearing parameter in the test is recomputed from whatever's currently in its
// referenced inputs. Written values are the same as if the technician had typed them by hand
// — still overridable afterward, and picked up as-is by collectFormData().
function handleParamInput(testIndex) {
    recalcAllFormulas(testIndex);
}

function recalcAllFormulas(testIndex) {
    const test = schema.tests[testIndex];
    // Repeat passes so a chain (A feeds B, B feeds C) fully settles in one keystroke — capped
    // at parameters.length+1 as a safety net in case a cycle ever slips past server validation.
    const maxPasses = test.parameters.length + 1;
    for (let pass = 0; pass < maxPasses; pass++) {
        let changed = false;

        test.parameters.forEach((dependent, dependentIndex) => {
            if (!dependent.relation_formula) return;
            const applied = applyFormula(testIndex, test, dependent.relation_formula, `re-input-${testIndex}-${dependentIndex}`);
            changed = changed || applied;
        });

        // Absolute Count formulas read from the SAME main-value inputs (often including the
        // parameter's own — self-reference is allowed here, unlike relation_formula) and
        // write into a separate input, so they're recomputed after this pass's relation_formula
        // updates are already in the DOM, using whatever the main values settle to.
        test.parameters.forEach((param, paramIndex) => {
            if (!param.absolute_count_formula) return;
            const applied = applyFormula(testIndex, test, param.absolute_count_formula, `re-abs-${testIndex}-${paramIndex}`);
            changed = changed || applied;
        });

        if (!changed) break;
    }
}

// Evaluates `formula` against the CURRENT main-result inputs of whichever parameters it
// references, and writes the result into the input at `targetInputId` if it changed. Shared
// by relation_formula (target = the parameter's own main input) and absolute_count_formula
// (target = its separate Absolute Count input). Returns whether the target's value changed.
function applyFormula(testIndex, test, formula, targetInputId) {
    const referencedIds = extractReferencedIds(formula);
    const values = {};
    let allNumeric = true;
    referencedIds.forEach((id) => {
        const sourceIndex = test.parameters.findIndex((p) => p.template_id === id);
        const sourceInput = sourceIndex >= 0 ? document.getElementById(`re-input-${testIndex}-${sourceIndex}`) : null;
        const numeric = parseFloat(sourceInput ? sourceInput.value : '');
        if (Number.isNaN(numeric)) allNumeric = false;
        else values[id] = numeric;
    });
    if (!allNumeric) return false; // wait until every referenced field holds a real number

    const computed = evaluateFormula(formula, values);
    if (computed === null) return false;
    const targetInput = document.getElementById(targetInputId);
    if (!targetInput) return false;
    const rounded = String(roundForDisplay(computed));
    if (targetInput.value !== rounded) {
        targetInput.value = rounded;
        return true;
    }
    return false;
}

function roundForDisplay(value) {
    return Math.round(value * 1000) / 1000; // trims float noise (e.g. 2.9999999999996) without hiding real precision
}

function extractReferencedIds(formula) {
    const ids = [];
    const re = /\{(\d+)\}/g;
    let match;
    while ((match = re.exec(formula))) ids.push(parseInt(match[1], 10));
    return ids;
}

// Restricted arithmetic evaluator — mirrors _validate_formula_syntax/_ALLOWED_BIN_OPS in
// src/routes/reports.py. Deliberately not eval()/Function()-based: a formula is technician-
// authored config, but there's no reason to run it as arbitrary JS. Grammar: numbers, + - * /
// ** and parentheses, and any number of "{id}" reference tokens, each resolved from `values`
// (an id -> number map built by the caller from that referenced parameter's own input).
function evaluateFormula(formula, values) {
    if (!formula) return null;
    try {
        const tokens = tokenizeFormula(formula);
        let pos = 0;
        const peek = () => tokens[pos];
        const consume = () => tokens[pos++];

        const parseExpr = () => {
            let value = parseTerm();
            while (peek() && (peek().type === '+' || peek().type === '-')) {
                const op = consume().type;
                const rhs = parseTerm();
                value = op === '+' ? value + rhs : value - rhs;
            }
            return value;
        };
        const parseTerm = () => {
            let value = parseUnary();
            while (peek() && (peek().type === '*' || peek().type === '/')) {
                const op = consume().type;
                const rhs = parseUnary();
                value = op === '*' ? value * rhs : value / rhs;
            }
            return value;
        };
        // Matches Python's precedence: ** binds tighter than unary +/- on its LEFT but looser
        // on its RIGHT, so "-{55} ** 2" is "-({55} ** 2)" while "{55} ** -2" is "{55} ** (-2)"
        // — both fall out of parseUnary/parsePow calling each other rather than a linear chain.
        const parseUnary = () => {
            if (peek() && (peek().type === '+' || peek().type === '-')) {
                const op = consume().type;
                const value = parseUnary();
                return op === '-' ? -value : value;
            }
            return parsePow();
        };
        const parsePow = () => {
            const base = parseAtom();
            if (peek() && peek().type === '**') {
                consume();
                return Math.pow(base, parseUnary()); // right-associative, right side may be signed
            }
            return base;
        };
        const parseAtom = () => {
            const token = consume();
            if (!token) throw new Error('Unexpected end of formula');
            if (token.type === 'num') return token.value;
            if (token.type === 'ref') {
                const value = values[token.id];
                if (value === undefined) throw new Error('Missing value for referenced parameter');
                return value;
            }
            if (token.type === '(') {
                const value = parseExpr();
                if (!peek() || peek().type !== ')') throw new Error('Missing closing parenthesis');
                consume();
                return value;
            }
            throw new Error('Unexpected token in formula');
        };

        const result = parseExpr();
        if (pos !== tokens.length) throw new Error('Unexpected trailing tokens');
        return Number.isFinite(result) ? result : null;
    } catch (error) {
        return null; // malformed formula — already rejected at save time in the normal case
    }
}

function tokenizeFormula(formula) {
    const tokens = [];
    let i = 0;
    while (i < formula.length) {
        const ch = formula[i];
        if (/\s/.test(ch)) { i++; continue; }
        if (ch === '{') {
            const close = formula.indexOf('}', i);
            if (close === -1) throw new Error('Unterminated reference token');
            const idStr = formula.slice(i + 1, close);
            if (!/^\d+$/.test(idStr)) throw new Error('Invalid reference token');
            tokens.push({ type: 'ref', id: parseInt(idStr, 10) });
            i = close + 1;
            continue;
        }
        if (ch === '*' && formula[i + 1] === '*') { tokens.push({ type: '**' }); i += 2; continue; }
        if ('+-*/()'.includes(ch)) { tokens.push({ type: ch }); i++; continue; }
        if (/[0-9.]/.test(ch)) {
            let j = i;
            while (j < formula.length && /[0-9.]/.test(formula[j])) j++;
            tokens.push({ type: 'num', value: parseFloat(formula.slice(i, j)) });
            i = j;
            continue;
        }
        throw new Error('Unexpected character in formula: ' + ch);
    }
    return tokens;
}

// Shared by previewReport() (non-destructive) and saveResults() (the real save) — same
// {results, comments} shape the backend expects for both /results/preview and /results.
function collectFormData() {
    const results = [];
    const comments = {};
    schema.tests.forEach((test, testIndex) => {
        test.parameters.forEach((param, paramIndex) => {
            const input = document.getElementById(`re-input-${testIndex}-${paramIndex}`);
            const value = input ? input.value.trim() : '';
            if (!value) return; // blank — skip, matches backend's "skip blanks" behavior
            const absInput = document.getElementById(`re-abs-${testIndex}-${paramIndex}`);
            results.push({
                lab_test_id: test.lab_test_id,
                test_name: test.test_name,
                template_id: param.template_id,
                name: param.name,
                unit: param.unit,
                reference_range_text: param.reference_range_text,
                result_value: value,
                absolute_count: absInput ? absInput.value.trim() : '',
            });
        });

        const commentInput = document.getElementById(`re-comment-${testIndex}`);
        const commentValue = commentInput ? commentInput.value.trim() : '';
        if (commentValue) comments[test.lab_test_id] = commentValue;
    });
    return { results, comments };
}

// Non-destructive: renders a preview of exactly what Save would produce right now, without
// writing anything to the database, changing the visit's status, or sending any message.
// Re-invoked automatically after saving a report layout so the preview reflects it
// immediately (see saveLayout() below).
let currentPreviewBlobUrl = null;

function _buildOfflineReportPreviewHtml(payload, isSaved) {
    const byTest = new Map();
    (payload.results || []).forEach((r) => {
        const list = byTest.get(r.test_name) || [];
        list.push(r);
        byTest.set(r.test_name, list);
    });
    const sectionsHtml = (schema.tests || []).map((tItem) => {
        const rows = byTest.get(tItem.test_name) || [];
        if (!rows.length) return '';
        const trs = rows.map((r) => `
            <tr>
                <td style="padding:8px 10px; border-bottom:1px solid #e2e8f0; font-weight:600;">${escapeHtml(r.name)}</td>
                <td style="padding:8px 10px; border-bottom:1px solid #e2e8f0; font-weight:700; color:#0f172a;">${escapeHtml(r.result_value)}</td>
                <td style="padding:8px 10px; border-bottom:1px solid #e2e8f0; color:#475569;">${escapeHtml(r.unit || '-')}</td>
                <td style="padding:8px 10px; border-bottom:1px solid #e2e8f0; color:#475569;">${escapeHtml(r.reference_range_text || '-')}</td>
                <td style="padding:8px 10px; border-bottom:1px solid #e2e8f0; color:#475569;">${escapeHtml(r.absolute_count || '-')}</td>
            </tr>
        `).join('');
        const comment = (payload.comments || {})[tItem.lab_test_id] || '';
        return `
            <div style="margin-bottom:18px;">
                <h4 style="margin:0 0 8px; padding:6px 10px; background:#0f172a; color:#5cbdb9; border-radius:6px; font-size:13px; text-transform:uppercase;">${escapeHtml(tItem.test_name)}</h4>
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                    <thead>
                        <tr style="background:#f1f5f9; color:#334155; text-align:left;">
                            <th style="padding:7px 10px;">Parameter</th>
                            <th style="padding:7px 10px;">Result</th>
                            <th style="padding:7px 10px;">Unit</th>
                            <th style="padding:7px 10px;">Ref. Range</th>
                            <th style="padding:7px 10px;">Absolute Count</th>
                        </tr>
                    </thead>
                    <tbody>${trs}</tbody>
                </table>
                ${comment ? `<div style="margin-top:8px; padding:8px 10px; background:#f8fafc; border-left:3px solid #5cbdb9; font-size:12px; color:#334155;"><strong>Comment:</strong> ${escapeHtml(comment)}</div>` : ''}
            </div>
        `;
    }).join('');

    return `
        <div id="re-offline-report-sheet" style="background:#ffffff; color:#0f172a; border-radius:12px; padding:24px; box-shadow:0 8px 28px rgba(0,0,0,0.35);">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #0f172a; padding-bottom:12px; margin-bottom:16px; flex-wrap:wrap; gap:10px;">
                <div>
                    <div style="font-size:18px; font-weight:800; color:#0f172a;">Laboratory Report ${isSaved ? '(Cached — Pending Sync)' : '(Offline Preview)'}</div>
                    <div style="font-size:13px; color:#475569; margin-top:4px;">
                        <strong>Patient:</strong> ${escapeHtml(schema.patient_name)} &nbsp;|&nbsp;
                        <strong>Visit:</strong> ${escapeHtml(schema.visit_code)} &nbsp;|&nbsp;
                        <strong>Date:</strong> ${escapeHtml(formatCairoDateTime(schema.date, false))}
                    </div>
                </div>
                <span style="padding:4px 10px; border-radius:99px; background:#fef3c7; color:#92400e; font-size:11px; font-weight:700;">
                    ${isSaved ? '⏳ Saved Offline · Auto-sends when online' : '👁️ Offline Preview'}
                </span>
            </div>
            ${sectionsHtml || '<p style="color:#64748b; text-align:center; padding:20px;">Enter at least one result value to preview.</p>'}
        </div>
    `;
}

function printOfflinePreview() {
    const sheet = document.getElementById('re-offline-report-sheet');
    if (!sheet) { window.print(); return; }
    const w = window.open('', '_blank', 'width=900,height=750');
    if (!w) { window.print(); return; }
    w.document.open();
    w.document.write(`<!DOCTYPE html><html><head><title>Lab Report Preview</title><style>body{font-family:system-ui,sans-serif;padding:24px;margin:0;}</style></head><body>${sheet.outerHTML}</body></html>`);
    w.document.close();
    setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 150);
}

async function previewReport() {
    const panel = document.getElementById('re-preview-panel');
    if (!panel) return;
    const payload = collectFormData();

    if (!payload.results || payload.results.length === 0) {
        panel.innerHTML = '<p class="re-empty" style="padding: 10px 0;">Enter at least one result value before previewing.</p>';
        return;
    }

    if (isOfflinePageMode || _isLikelyOffline() || Number(visitId) < 0) {
        panel.innerHTML = `
            <div class="re-preview-bar">
                <strong style="color: var(--teal);">👁️ Offline Report Preview — not saved yet</strong>
                <div style="display:flex; gap:8px;">
                    <button class="re-btn re-btn-primary" onclick="printOfflinePreview()">🖨️ Print Preview</button>
                    <button class="re-btn re-btn-ghost" onclick="closePreview()">✕ Close Preview</button>
                </div>
            </div>
            ${_buildOfflineReportPreviewHtml(payload, false)}
        `;
        return;
    }

    panel.innerHTML = '<p class="re-empty" style="padding: 10px 0;">Generating preview…</p>';

    try {
        const response = await apiFetch(`/api/visits/${visitId}/results/preview`, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
        if (
            response.headers.get('X-Offline-Preview') ||
            response.headers.get('X-Offline-Queued') ||
            response.status === 503
        ) {
            panel.innerHTML = `
                <div class="re-preview-bar">
                    <strong style="color: var(--teal);">👁️ Offline Report Preview — not saved yet</strong>
                    <div style="display:flex; gap:8px;">
                        <button class="re-btn re-btn-primary" onclick="printOfflinePreview()">🖨️ Print Preview</button>
                        <button class="re-btn re-btn-ghost" onclick="closePreview()">✕ Close Preview</button>
                    </div>
                </div>
                ${_buildOfflineReportPreviewHtml(payload, false)}
            `;
            return;
        }
        if (!response.ok) {
            let errMsg = 'Unable to generate report preview.';
            try {
                const errJson = await response.json();
                if (errJson && errJson.error) errMsg = errJson.error;
            } catch {}
            panel.innerHTML = `<p class="re-empty" style="padding: 10px 0;">${escapeHtml(errMsg)}</p>`;
            return;
        }
        const blob = await response.blob();
        if (!blob || blob.size === 0) {
            panel.innerHTML = '<p class="re-empty" style="padding: 10px 0;">Preview PDF is empty. Enter at least one result value and try again.</p>';
            return;
        }
        if (currentPreviewBlobUrl) {
            URL.revokeObjectURL(currentPreviewBlobUrl);
        }
        currentPreviewBlobUrl = URL.createObjectURL(blob);
        panel.innerHTML = `
            <div class="re-preview-bar">
                <strong style="color: var(--teal);">Preview — not saved yet</strong>
                <button class="re-btn re-btn-ghost" onclick="closePreview()">✕ Close Preview</button>
            </div>
            <iframe class="re-preview-frame" src="${currentPreviewBlobUrl}"></iframe>
        `;
    } catch (error) {
        panel.innerHTML = `
            <div class="re-preview-bar">
                <strong style="color: var(--teal);">👁️ Offline Report Preview — not saved yet</strong>
                <div style="display:flex; gap:8px;">
                    <button class="re-btn re-btn-primary" onclick="printOfflinePreview()">🖨️ Print Preview</button>
                    <button class="re-btn re-btn-ghost" onclick="closePreview()">✕ Close Preview</button>
                </div>
            </div>
            ${_buildOfflineReportPreviewHtml(payload, false)}
        `;
    }
}

function closePreview() {
    if (currentPreviewBlobUrl) {
        URL.revokeObjectURL(currentPreviewBlobUrl);
        currentPreviewBlobUrl = null;
    }
    const panel = document.getElementById('re-preview-panel');
    if (panel) panel.innerHTML = '';
}

async function _standaloneQueueOfflineResults(payload) {
    const ws = localStorage.getItem('app_workspace') || 'lab';
    const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('HelixOfflineDB', 2);
        req.onupgradeneeded = (ev) => {
            const d = ev.target.result;
            if (!d.objectStoreNames.contains('sync-outbox')) d.createObjectStore('sync-outbox', { autoIncrement: true });
            if (!d.objectStoreNames.contains('api-cache')) d.createObjectStore('api-cache', { keyPath: 'key' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
        const tx = db.transaction('sync-outbox', 'readwrite');
        tx.objectStore('sync-outbox').add({
            url: `/api/visits/${visitId}/results`,
            method: 'POST',
            body: payload,
            workspace: ws,
            timestamp: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

function showOfflineQueuedSuccess(payload) {
    _renderOfflineBanner(
        true,
        'Results are safely cached offline! As soon as internet returns, they will automatically upload to the server, generate the official PDF, and send to the patient.'
    );
    document.getElementById('re-subtitle').textContent =
        `⏳ Results saved in offline cache (${(payload.results || []).length} parameter(s)) — waiting for internet to sync & send.`;

    const content = document.getElementById('re-content');
    content.innerHTML = `
        <div class="re-preview-bar" style="flex-wrap:wrap;">
            <a class="re-btn re-btn-ghost" href="/" onclick="returnToDashboard(event)">&larr; Back to Dashboard</a>
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
                <button class="re-btn re-btn-ghost" onclick="loadSchema()">✏️ Edit Cached Results</button>
                <button class="re-btn re-btn-primary" onclick="printOfflinePreview()">🖨️ Print Offline Copy</button>
            </div>
        </div>
        ${_buildOfflineReportPreviewHtml(payload, true)}
    `;
}

async function saveResults() {
    const { results, comments } = collectFormData();
    const requestPayload = {
        results,
        comments,
        _visit_code: schema?.visit_code || offlineVisitCodeHint || '',
        _patient_name: schema?.patient_name || '',
    };

    try {
        const response = await apiFetch(`/api/visits/${visitId}/results`, {
            method: 'POST',
            body: JSON.stringify(requestPayload),
        });
        const body = await response.json();
        if (body && body.offline_queued) {
            if (window.opener && !window.opener.closed) {
                if (typeof window.opener.refreshAfterResultsEntry === 'function') {
                    window.opener.refreshAfterResultsEntry();
                }
                if (typeof window.opener.showAlert === 'function') {
                    window.opener.showAlert(
                        `🧪 Results for ${schema?.patient_name || 'Patient'} saved in offline cache — will sync & send automatically when internet returns!`,
                        'warn'
                    );
                }
            }
            showOfflineQueuedSuccess(requestPayload);
            return;
        }
        if (!response.ok || !body.success) {
            alert(t('re_save_failed', 'Failed to save results: {msg}', {msg: body.error || t('hr_unknown_error', 'unknown error')}));
            return;
        }

        let messagingResult = null;
        if (body.is_complete && body.messaging && body.messaging.enabled) {
            messagingResult = await sendCompletionMessage(body.messaging, body.report_url);
        }

        // This page is a separate popup window (see docs/summary.md) — nothing here is
        // visible in the main app unless we reach across via window.opener. That includes
        // the on-screen toast: handleFileUpload()'s "Upload PDF Report" flow shows one via
        // showAlert() after sending, and this flow's own WhatsApp send needs the same
        // on-screen confirmation, not just this popup's own (easy-to-miss) subtitle text.
        if (window.opener && !window.opener.closed) {
            if (typeof window.opener.refreshAfterResultsEntry === 'function') {
                window.opener.refreshAfterResultsEntry();
            }
            if (messagingResult && typeof window.opener.showAlert === 'function') {
                window.opener.showAlert(
                    messagingResult.ok
                        ? `Message sent successfully via ${messagingResult.method.toUpperCase()}!`
                        : `Finished (Failed to Send) via ${messagingResult.method.toUpperCase()}: ${messagingResult.error || 'Messaging error'}`,
                    messagingResult.ok ? 'success' : 'error'
                );
            }
        }

        showSuccess(body, messagingResult);
    } catch (error) {
        // Standalone network failure fallback -> queue directly in HelixOfflineDB!
        try {
            await _standaloneQueueOfflineResults(requestPayload);
            showOfflineQueuedSuccess(requestPayload);
            return;
        } catch {}
        alert(t('re_save_error', 'Error saving results: {msg}', {msg: error.message}));
    }
}

// Fires through the Flask backend WhatsApp/SMS proxy (/api/whatsapp/send or /api/whatsapp/sms),
// which forwards to whichever standalone WhatsApp service is configured in the WhatsApp tab.
async function sendCompletionMessage(messaging, reportUrl) {
    const liveServer = (messaging.public_base_url || '').trim().replace(/\/+$/, '') || window.location.origin;
    const endpoint = messaging.method === 'sms' ? '/api/whatsapp/sms' : '/api/whatsapp/send';

    let cleanUrl = encodeURI(reportUrl.trim());
    if (!cleanUrl.startsWith('/')) cleanUrl = '/' + cleanUrl;

    const reportLinkLine = `📄 التقرير:\n${liveServer}${cleanUrl}`;
    const historyLink = `${liveServer}/patient-history/${messaging.patient_id}`;
    const defaultTpl =
        "مرحباً {patient_name}،\n\n" +
        "نتائج التحاليل الخاصة بك جاهزة الآن:\n\n" +
        "{report_links}\n\n" +
        "📋 لعرض السجل الطبي الكامل:\n" +
        "{history_link}";
    const tpl = (messaging.message_template && String(messaging.message_template).trim())
        ? String(messaging.message_template)
        : defaultTpl;
    const message = tpl
        .replace(/\{patient_name\}/g, messaging.patient_name || 'عميلنا العزيز')
        .replace(/\{report_links\}/g, reportLinkLine)
        .replace(/\{history_link\}/g, historyLink)
        .replace(/\{lab_name\}/g, messaging.lab_name || '')
        .replace(/\{lab_phone\}/g, messaging.lab_phone || '');

    const payload = {
        phone: messaging.phone || '',
        message,
        visit_id: messaging.visit_db_id || null,
        patient_name: messaging.patient_name || '',
    };
    if (messaging.method !== 'sms') {
        const fullPdfUrl = `${liveServer}${cleanUrl}`;
        payload.pdfUrl = fullPdfUrl;
        payload.pdfUrls = [fullPdfUrl];
    }

    try {
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-App-Mode': localStorage.getItem('app_workspace') || 'lab',
            },
            body: JSON.stringify(payload),
        });
        const body = await response.json().catch(() => ({}));
        return {
            ok: response.ok,
            method: messaging.method,
            error: response.ok ? null : (body.error || body.detail || `Server returned ${response.status}`),
        };
    } catch (error) {
        console.error('Messaging error:', error);
        return { ok: false, method: messaging.method, error: error.message };
    }
}

function completionStatusLine(body) {
    if (body.is_complete) return 'delivered'; // sentinel; caller appends messaging outcome
    const remaining = (body.all_tests || []).filter(t => !(body.completed_tests || []).includes(t));
    const doneText = (body.completed_tests || []).join(', ') || 'No tests';
    const remainingText = remaining.length ? ` — ${remaining.join(', ')} still pending.` : '.';
    return `🧪 ${doneText} delivered${remainingText}`;
}

function showSuccess(body, messagingResult) {
    const reportUrl = body.report_url;

    let statusLine;
    if (body.is_complete) {
        if (messagingResult) {
            statusLine = messagingResult.ok
                ? `✅ All results delivered — message sent via ${messagingResult.method.toUpperCase()}.`
                : `⚠️ Finished (Failed to Send) — ${messagingResult.method.toUpperCase()} error: ${messagingResult.error || 'unable to send'}. Master has been notified.`;
        } else if (body.messaging && body.messaging.approval_pending) {
            statusLine = '✅ All results delivered — pending approval before the message is sent (Test Results > Check).';
        } else {
            statusLine = '✅ All results delivered.';
        }
    } else {
        statusLine = completionStatusLine(body);
    }
    document.getElementById('re-subtitle').textContent = statusLine;

    const content = document.getElementById('re-content');

    if (!reportUrl) {
        content.innerHTML = '<div class="re-empty">Results saved, but the report PDF could not be generated.</div>';
        return;
    }

    const cleanReportSrc = `/${String(reportUrl).replace(/^\/+/, '')}`;

    content.innerHTML = `
        <div class="re-preview-bar">
            <a class="re-btn re-btn-ghost" href="/" onclick="returnToDashboard(event)">&larr; Back to Dashboard</a>
            <div style="display: flex; gap: 10px;">
                <a class="re-btn re-btn-ghost" href="/report/${visitId}" target="_blank">🔗 Public Report Link</a>
                <button class="re-btn re-btn-primary" onclick="printReport()">🖨️ Print</button>
            </div>
        </div>
        <iframe id="re-pdf-frame" class="re-preview-frame" src="${cleanReportSrc}"></iframe>
    `;
}

// --- REPORT LAYOUT EDITOR ("Organize Report Layout") ---
// Per-visit, one-off arrangement — not a reusable template. layoutState mirrors what
// gets POSTed: which page (or null = unassigned/default) each test sits on, plus each
// page's optional title/subtitle.
let layoutState = { pageOf: {}, pages: {} }; // pageOf: {lab_test_id: pageNumber|null}, pages: {pageNumber: {title, subtitle}}

async function openLayoutEditor() {
    if (!schema || !schema.tests.length) {
        alert(t('re_no_tests_booked', 'No tests booked for this visit yet.'));
        return;
    }
    try {
        const response = await apiFetch(`/api/visits/${visitId}/report-layout`);
        const layout = response.ok ? await response.json() : { pages: [], unassigned_tests: [] };

        layoutState = { pageOf: {}, pages: {} };
        (layout.pages || []).forEach(p => {
            layoutState.pages[p.page_number] = { title: p.title || '', subtitle: p.subtitle || '' };
            (p.tests || []).forEach(t => { layoutState.pageOf[t.lab_test_id] = p.page_number; });
        });
    } catch (error) {
        layoutState = { pageOf: {}, pages: {} };
    }
    renderLayoutEditor();
    document.getElementById('re-layout-overlay').classList.add('open');
}

function closeLayoutEditor() {
    document.getElementById('re-layout-overlay').classList.remove('open');
}

function usedPageNumbers() {
    const nums = new Set(Object.values(layoutState.pageOf).filter(n => n !== null && n !== undefined));
    Object.keys(layoutState.pages).forEach(n => nums.add(parseInt(n, 10)));
    return Array.from(nums).sort((a, b) => a - b);
}

function renderLayoutEditor() {
    const pages = usedPageNumbers();

    const rows = schema.tests.map(test => {
        const current = layoutState.pageOf[test.lab_test_id];
        const options = ['<option value="">Unassigned</option>']
            .concat(pages.map(n => `<option value="${n}" ${current === n ? 'selected' : ''}>Page ${n}</option>`))
            .concat(['<option value="__new__">+ New Page</option>']);
        return `
            <div class="re-layout-row">
                <span>${escapeHtml(test.test_name)}</span>
                <select onchange="assignTestPage(${test.lab_test_id}, this.value)">${options.join('')}</select>
            </div>
        `;
    }).join('');
    document.getElementById('re-layout-rows').innerHTML = rows;

    const pageCards = pages.map(n => {
        const p = layoutState.pages[n] || { title: '', subtitle: '' };
        return `
            <div class="re-page-card">
                <label>Page ${n} Title</label>
                <input type="text" value="${escapeAttr(p.title)}" oninput="updatePageField(${n}, 'title', this.value)" placeholder="e.g. Hematology">
                <label>Page ${n} Subtitle</label>
                <input type="text" value="${escapeAttr(p.subtitle)}" oninput="updatePageField(${n}, 'subtitle', this.value)" placeholder="Optional">
            </div>
        `;
    }).join('');
    document.getElementById('re-layout-pages').innerHTML = pageCards;
}

function assignTestPage(labTestId, value) {
    if (value === '__new__') {
        const nextPage = usedPageNumbers().reduce((max, n) => Math.max(max, n), 0) + 1;
        layoutState.pageOf[labTestId] = nextPage;
        layoutState.pages[nextPage] = { title: '', subtitle: '' };
    } else if (value === '') {
        layoutState.pageOf[labTestId] = null;
    } else {
        layoutState.pageOf[labTestId] = parseInt(value, 10);
    }
    renderLayoutEditor();
}

function updatePageField(pageNumber, field, value) {
    if (!layoutState.pages[pageNumber]) layoutState.pages[pageNumber] = { title: '', subtitle: '' };
    layoutState.pages[pageNumber][field] = value;
}

async function saveLayout() {
    const pages = usedPageNumbers().map(n => ({
        page_number: n,
        title: (layoutState.pages[n] || {}).title || '',
        subtitle: (layoutState.pages[n] || {}).subtitle || '',
        lab_test_ids: Object.entries(layoutState.pageOf)
            .filter(([, pageNum]) => pageNum === n)
            .map(([labTestId]) => parseInt(labTestId, 10)),
    }));

    try {
        const response = await apiFetch(`/api/visits/${visitId}/report-layout`, {
            method: 'POST',
            body: JSON.stringify({ pages }),
        });
        if (!response.ok) throw new Error('Server rejected layout save');
        closeLayoutEditor();
        previewReport(); // "after organise another preview" — reflect the new layout immediately
    } catch (error) {
        alert(t('re_layout_save_error', 'Error saving report layout: {msg}', {msg: error.message}));
    }
}

async function resetLayout() {
    try {
        await apiFetch(`/api/visits/${visitId}/report-layout`, { method: 'DELETE' });
        layoutState = { pageOf: {}, pages: {} };
        renderLayoutEditor();
    } catch (error) {
        alert(t('re_layout_reset_error', 'Error resetting report layout: {msg}', {msg: error.message}));
    }
}

function printReport() {
    const frame = document.getElementById('re-pdf-frame');
    try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
    } catch (error) {
        // Cross-origin or browser blocked in-frame printing — fall back to opening the PDF
        // directly, where the browser's own PDF viewer print button is always available.
        window.open(frame.src, '_blank');
    }
}

function returnToDashboard(event) {
    if (window.opener && !window.opener.closed) {
        if (event) event.preventDefault();
        try { window.opener.focus(); } catch (_) {}
        window.close();
    }
}

loadSchema();
