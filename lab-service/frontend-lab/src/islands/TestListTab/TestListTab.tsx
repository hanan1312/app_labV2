import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/apiFetch';
import { useTranslations } from '../../lib/i18n';
import { useCurrentUser } from '../../lib/useCurrentUser';
import ParametersModal, {
  BLANK_PARAMETER_ROW,
  ParametersTableEditor,
  loadParametersForTest,
  saveParametersForTest,
  type ParameterRow,
} from './ParametersModal';
import { exportTestsWithParameters, processExcelImport } from './excelImportExport';
import { RecordDetailModal, isInteractiveTarget, type RecordDetailData } from '../../lib/RecordDetailModal';

interface LabTest {
  id: number;
  name: string;
  sample_type?: string;
  price: number | string;
  is_locked?: boolean;
  edit_requested?: boolean;
  edit_requested_by?: string;
  edit_request_reason?: string;
  edit_approved?: boolean;
  edit_approved_by?: string;
}

interface ModalState {
  open: boolean;
  editingId: number | null;
  name: string;
  sampleType: string;
  price: string;
}

const CLOSED_MODAL: ModalState = { open: false, editingId: null, name: '', sampleType: '', price: '' };

interface Panel {
  id: number;
  name: string;
  color?: string;
  lab_test_ids: number[];
  tests: { id: number; name: string }[];
}

interface PanelFormState {
  editingId: number | null;
  name: string;
  color: string;
  selectedTestIds: Set<number>;
}

const PANEL_COLOR_PRESETS = [
  '#5cbdb9', // Teal
  '#3b82f6', // Blue
  '#8b5cf6', // Violet
  '#ec4899', // Rose
  '#f59e0b', // Amber
  '#10b981', // Emerald
  '#ef4444', // Crimson
  '#06b6d4', // Cyan
];

const DEFAULT_PANEL_COLOR = PANEL_COLOR_PRESETS[0];

const NEW_PANEL_FORM: PanelFormState = {
  editingId: null,
  name: '',
  color: DEFAULT_PANEL_COLOR,
  selectedTestIds: new Set(),
};

function pickNextPanelColor(existingPanels: Panel[]): string {
  const used = new Set(existingPanels.map((p) => (p.color || '').toLowerCase()));
  const unused = PANEL_COLOR_PRESETS.find((c) => !used.has(c.toLowerCase()));
  return unused || PANEL_COLOR_PRESETS[existingPanels.length % PANEL_COLOR_PRESETS.length];
}

export default function TestListTab() {
  const { t } = useTranslations();
  const { isAdmin } = useCurrentUser();
  const [tests, setTests] = useState<LabTest[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState('');
  const [externalFilter, setExternalFilter] = useState<{ testNames: string[]; label: string } | null>(null);
  const [physicianHighlight, setPhysicianHighlight] = useState<{
    physician: string;
    testNames: string[];
    countsByName: Record<string, { count: number; share_pct: number }>;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [modal, setModal] = useState<ModalState>(CLOSED_MODAL);
  const [modalParams, setModalParams] = useState<ParameterRow[]>([]);
  const [loadingModalParams, setLoadingModalParams] = useState(false);
  const [savingTest, setSavingTest] = useState(false);
  const modalDeletedParamIdsRef = useRef<number[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [panels, setPanels] = useState<Panel[]>([]);
  const [panelsModalOpen, setPanelsModalOpen] = useState(false);
  const [panelForm, setPanelForm] = useState<PanelFormState>(NEW_PANEL_FORM);
  const [panelTestSearch, setPanelTestSearch] = useState('');

  const [paramsModal, setParamsModal] = useState<{ open: boolean; testId: number | null; testName: string }>({
    open: false,
    testId: null,
    testName: '',
  });
  const [detail, setDetail] = useState<RecordDetailData | null>(null);

  const editingTestObj = useMemo(
    () => (modal.editingId != null ? tests.find((x) => x.id === modal.editingId) || null : null),
    [modal.editingId, tests]
  );
  const isModalPriceAndParamsFrozen = Boolean(
    modal.editingId != null &&
      !isAdmin &&
      (editingTestObj ? editingTestObj.is_locked !== false && !editingTestObj.edit_approved : true)
  );

  async function handleRequestTestEditApproval(testId: number, testName: string) {
    const reason = window.prompt(
      `Request Admin approval to edit price/parameters for "${testName}". Optional reason:`,
      ''
    );
    if (reason === null) return;
    try {
      const res = await apiFetch(`/api/tests/${testId}/request-edit`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      if (!res.ok) throw new Error('Request failed');
      window.showAlert(`Approval request sent to Admin for "${testName}".`, 'success');
      await refetch();
    } catch {
      window.showAlert('Failed to send approval request.', 'error');
    }
  }

  async function handleApproveTestEdit(testId: number, approve: boolean) {
    try {
      const res = await apiFetch(`/api/tests/${testId}/approve-edit`, {
        method: 'POST',
        body: JSON.stringify({ approve }),
      });
      if (!res.ok) throw new Error('Approval failed');
      window.showAlert(
        approve ? 'Test unlocked for user editing (will re-freeze after save).' : 'Test price & parameters re-frozen.',
        'success'
      );
      await refetch();
    } catch {
      window.showAlert('Failed to update test approval state.', 'error');
    }
  }

  async function refetch() {
    try {
      const res = await apiFetch('/api/tests');
      if (!res.ok) throw new Error('Failed to fetch tests');
      setTests(await res.json());
      setLoadError(false);
    } catch (err) {
      console.error('Database Error:', err);
      setLoadError(true);
    }
  }

  async function refetchPanels(): Promise<Panel[]> {
    try {
      const res = await apiFetch('/api/panels');
      const data: Panel[] = res.ok ? await res.json() : [];
      setPanels(data);
      return data;
    } catch {
      setPanels([]);
      return [];
    }
  }

  useEffect(() => {
    refetch();
    refetchPanels();
    const onFilterTests = (e: Event) => {
      const detail = (e as CustomEvent<{ search?: string; testNames?: string[]; label?: string }>).detail || {};
      setPhysicianHighlight(null);
      if (Array.isArray(detail.testNames) && detail.testNames.length > 0) {
        setExternalFilter({
          testNames: detail.testNames.map((n) => n.trim().toLowerCase()).filter(Boolean),
          label: detail.label || 'Filtered Tests',
        });
        setSearch('');
      } else {
        setExternalFilter(null);
        setSearch(detail.search || '');
      }
    };
    const onHighlightPhysicianTests = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          physician?: string;
          testNames?: string[];
          frequentTests?: { name: string; count: number; share_pct: number }[];
        }>
      ).detail || {};
      const names = (detail.testNames || []).map((n) => n.trim().toLowerCase()).filter(Boolean);
      const countsByName: Record<string, { count: number; share_pct: number }> = {};
      for (const ft of detail.frequentTests || []) {
        if (ft?.name) {
          countsByName[ft.name.trim().toLowerCase()] = { count: ft.count, share_pct: ft.share_pct };
        }
      }
      setExternalFilter(null);
      setSearch('');
      setPhysicianHighlight(
        names.length > 0
          ? { physician: detail.physician || 'Physician', testNames: names, countsByName }
          : null
      );
    };
    window.addEventListener('lab:filter-test-list', onFilterTests);
    window.addEventListener('lab:highlight-physician-tests', onHighlightPhysicianTests);
    return () => {
      window.removeEventListener('lab:filter-test-list', onFilterTests);
      window.removeEventListener('lab:highlight-physician-tests', onHighlightPhysicianTests);
    };
  }, []);

  // After this island writes (add/edit/delete), the still-vanilla availableTests global
  // (script_lab.js) — read by the Book Test modal, Test Panels, the Parameters modal, and
  // the Excel import/export engine — needs refreshing too, or those features keep showing
  // stale data until an unrelated page reload happens to re-run fetchLabTests(). Calling the
  // vanilla function directly (still declared as a real `function`, so reachable as
  // window.fetchLabTests) is simpler and more robust than trying to keep two copies of the
  // same list in sync by hand.
  async function refetchEverywhere() {
    await refetch();
    window.fetchLabTests();
  }

  // Mirrors refetchEverywhere() above: the still-vanilla Book Test modal's quick-select
  // (applyPanelQuickSelect(), script_lab.js) reads the `availablePanels` global directly,
  // populated by window.fetchPanels() — call it after any write here too.
  async function refetchPanelsEverywhere(): Promise<Panel[]> {
    const fresh = await refetchPanels();
    window.fetchPanels();
    return fresh;
  }

  function openPanelsModal() {
    setPanelForm({
      editingId: null,
      name: '',
      color: pickNextPanelColor(panels),
      selectedTestIds: new Set(),
    });
    setPanelTestSearch('');
    setPanelsModalOpen(true);
  }

  function closePanelsModal() {
    setPanelsModalOpen(false);
    setPanelTestSearch('');
  }

  function editPanelForm(panel: Panel) {
    setPanelForm({
      editingId: panel.id,
      name: panel.name,
      color: panel.color || DEFAULT_PANEL_COLOR,
      selectedTestIds: new Set(panel.lab_test_ids),
    });
  }

  function startNewPanelForm() {
    setPanelForm({
      editingId: null,
      name: '',
      color: pickNextPanelColor(panels),
      selectedTestIds: new Set(),
    });
    setPanelTestSearch('');
  }

  function togglePanelTestId(id: number, checked: boolean) {
    setPanelForm((f) => {
      const next = new Set(f.selectedTestIds);
      if (checked) next.add(id);
      else next.delete(id);
      return { ...f, selectedTestIds: next };
    });
  }

  async function handleSavePanel() {
    const name = panelForm.name.trim();
    if (!name) {
      window.showAlert(t('alerts.panel_name_required', 'Panel name is required.'), 'warn');
      return;
    }
    const lab_test_ids = [...panelForm.selectedTestIds];
    if (lab_test_ids.length === 0) {
      window.showAlert(t('alerts.panel_select_one_test', 'Select at least one test for the panel.'), 'warn');
      return;
    }

    try {
      const url = panelForm.editingId ? `/api/panels/${panelForm.editingId}` : '/api/panels';
      const method = panelForm.editingId ? 'PUT' : 'POST';
      const color = panelForm.color || DEFAULT_PANEL_COLOR;
      const res = await apiFetch(url, { method, body: JSON.stringify({ name, color, lab_test_ids }) });
      if (!res.ok) throw new Error('Server rejected panel save');
      const freshPanels = await refetchPanelsEverywhere();
      setPanelForm({
        editingId: null,
        name: '',
        color: pickNextPanelColor(freshPanels),
        selectedTestIds: new Set(),
      });
      setPanelTestSearch('');
      window.showAlert(t('alerts.panel_saved', 'Panel saved!'), 'success');
    } catch (err) {
      window.showAlert(t('alerts.panel_save_error', 'Error saving panel: {msg}', { msg: err instanceof Error ? err.message : String(err) }), 'error');
    }
  }

  async function handleDeletePanel(panelId: number) {
    if (!window.confirm(t('alerts.confirm_delete_panel', 'Delete this panel? This only removes the booking shortcut — no existing visits or tests are affected.'))) {
      return;
    }
    try {
      await apiFetch(`/api/panels/${panelId}`, { method: 'DELETE' });
      await refetchPanelsEverywhere();
      if (panelForm.editingId === panelId) setPanelForm(NEW_PANEL_FORM);
    } catch (err) {
      window.showAlert(t('alerts.panel_delete_error', 'Error deleting panel: {msg}', { msg: err instanceof Error ? err.message : String(err) }), 'error');
    }
  }

  const searchTerm = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    let list = tests;
    if (externalFilter && externalFilter.testNames.length > 0) {
      list = list.filter((test) => {
        const lower = test.name.toLowerCase();
        return externalFilter.testNames.some((target) => lower === target || lower.includes(target));
      });
    }
    if (searchTerm) {
      list = list.filter(
        (test) =>
          test.name.toLowerCase().includes(searchTerm) || (test.sample_type || '').toLowerCase().includes(searchTerm)
      );
    }
    if (physicianHighlight && physicianHighlight.testNames.length > 0) {
      const hlSet = new Set(physicianHighlight.testNames);
      const countsMap = physicianHighlight.countsByName;
      list = [...list].sort((a, b) => {
        const aLow = a.name.trim().toLowerCase();
        const bLow = b.name.trim().toLowerCase();
        const aHit = hlSet.has(aLow) ? 1 : 0;
        const bHit = hlSet.has(bLow) ? 1 : 0;
        if (aHit !== bHit) return bHit - aHit;
        if (aHit && bHit) {
          const aCnt = countsMap[aLow]?.count || 0;
          const bCnt = countsMap[bLow]?.count || 0;
          if (aCnt !== bCnt) return bCnt - aCnt;
        }
        return 0;
      });
    }
    return list;
  }, [tests, searchTerm, externalFilter, physicianHighlight]);

  const panelTestSearchTerm = panelTestSearch.trim().toLowerCase();
  const filteredPanelTests = useMemo(() => {
    if (!panelTestSearchTerm) return tests;
    return tests.filter(
      (test) =>
        test.name.toLowerCase().includes(panelTestSearchTerm) ||
        (test.sample_type || '').toLowerCase().includes(panelTestSearchTerm)
    );
  }, [tests, panelTestSearchTerm]);

  const panelsByTestId = useMemo(() => {
    const map = new Map<number, Panel[]>();
    for (const p of panels) {
      for (const tid of p.lab_test_ids || []) {
        const list = map.get(tid) || [];
        list.push(p);
        map.set(tid, list);
      }
    }
    return map;
  }, [panels]);

  // Nudges toward "+ Add New Test" when a search turns up nothing — see openAddModal(),
  // which pre-fills the search term into the name field so acting on it is one click.
  const noMatchesForSearch = searchTerm !== '' && filtered.length === 0;

  function findDuplicateTestName(name: string, excludeId: number | null): LabTest | undefined {
    const normalized = name.trim().toLowerCase();
    return tests.find((test) => test.name.trim().toLowerCase() === normalized && test.id !== excludeId);
  }

  function openAddModal() {
    modalDeletedParamIdsRef.current = [];
    setModalParams([{ ...BLANK_PARAMETER_ROW }]);
    setLoadingModalParams(false);
    setModal({ open: true, editingId: null, name: noMatchesForSearch ? search.trim() : '', sampleType: '', price: '' });
  }

  async function openEditModal(test: LabTest) {
    modalDeletedParamIdsRef.current = [];
    setModalParams([]);
    setLoadingModalParams(true);
    setModal({
      open: true,
      editingId: test.id,
      name: test.name,
      sampleType: test.sample_type || '',
      price: String(test.price),
    });
    const loaded = await loadParametersForTest(test.id, t);
    setModalParams(loaded);
    setLoadingModalParams(false);
  }

  function closeModal() {
    setModal(CLOSED_MODAL);
    setModalParams([]);
    modalDeletedParamIdsRef.current = [];
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    let name = modal.name.trim();
    if (!name) {
      window.showAlert(t('alerts.test_name_required', 'Test name is required.'), 'error');
      return;
    }

    // Keep prompting until the name is unique or the user cancels — Cancel aborts the save
    // entirely rather than falling back to the original (still-duplicate) name.
    let duplicate = findDuplicateTestName(name, modal.editingId);
    while (duplicate) {
      const newName = window.prompt(
        t('alerts.duplicate_test_name_prompt', 'A test named "{name}" already exists. Enter a different name to continue, or press Cancel to stop.', { name: duplicate.name }),
        ''
      );
      if (newName === null) return; // cancelled - do not save anything
      name = newName.trim();
      if (!name) {
        window.showAlert(t('alerts.test_name_required', 'Test name is required.'), 'error');
        return;
      }
      duplicate = findDuplicateTestName(name, modal.editingId);
    }

    const payload: Record<string, unknown> = {
      name,
      sample_type: modal.sampleType,
      price: isModalPriceAndParamsFrozen && editingTestObj ? editingTestObj.price : modal.price,
      pending_params_setup: true,
    };
    if (modal.editingId) payload.id = modal.editingId;

    setSavingTest(true);
    try {
      const res = await apiFetch('/api/tests', { method: 'POST', body: JSON.stringify(payload) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.showAlert(body.error || 'Server rejected save request', 'error');
        return;
      }
      const savedTestId: number | null = body.id ?? modal.editingId ?? null;

      const hasNonBlankParams = modalParams.some((r) => r.name.trim() !== '');
      const hasDeletedParams = modalDeletedParamIdsRef.current.length > 0;
      let savedParamsCount = 0;
      if (!isModalPriceAndParamsFrozen && savedTestId != null && (hasNonBlankParams || hasDeletedParams)) {
        savedParamsCount = await saveParametersForTest(savedTestId, modalParams, modalDeletedParamIdsRef.current, t);
      }

      // Freeze price & parameters immediately after initial creation or approved non-admin edit
      if (savedTestId != null && (!modal.editingId || (!isAdmin && editingTestObj?.edit_approved))) {
        await apiFetch(`/api/tests/${savedTestId}/lock`, { method: 'POST' }).catch(() => {});
      }

      closeModal();
      await refetchEverywhere();
      window.showAlert(
        !modal.editingId
          ? 'Test saved! Price & parameters are now frozen (Admin approval required for future edits).'
          : savedParamsCount > 0
            ? t('alerts.test_and_params_saved', 'Test & {count} parameter(s) saved to database!', { count: savedParamsCount })
            : t('alerts.test_saved_db', 'Test saved to database!'),
        'success'
      );
    } catch (err) {
      console.error('Save Error:', err);
      window.showAlert(t('alerts.test_save_db_failed', 'Failed to save to database.'), 'error');
    } finally {
      setSavingTest(false);
    }
  }

  function toggleSelect(id: number, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleSelectAll(checked: boolean) {
    setSelectedIds(checked ? new Set(filtered.map((test) => test.id)) : new Set());
  }

  async function handleBulkDelete() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    if (!window.confirm(t('alerts.confirm_delete_tests', 'Are you sure you want to delete {count} test(s)? This cannot be undone.', { count: ids.length }))) {
      return;
    }

    // Checked individually — a test still referenced by a booked visit, transaction, or
    // panel is blocked server-side (409) instead of silently failing, and a bare success
    // count would otherwise hide exactly why nothing got deleted.
    let successCount = 0;
    const failures: string[] = [];
    for (const id of ids) {
      try {
        const res = await apiFetch(`/api/tests/${id}`, { method: 'DELETE' });
        if (res.ok) {
          successCount++;
        } else {
          const body = await res.json().catch(() => ({}));
          failures.push(body.error || `#${id}: ${res.status}`);
        }
      } catch (err) {
        failures.push(`#${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (failures.length === 0) {
      window.showAlert(t('alerts.tests_deleted', 'Successfully deleted {count} tests!', { count: successCount }), 'success');
    } else if (successCount === 0) {
      window.showAlert(t('alerts.tests_delete_error', 'Error deleting tests: {msg}', { msg: failures.join('; ') }), 'error');
    } else {
      window.showAlert(
        t('alerts.tests_delete_partial', 'Deleted {ok} test(s); {failed} failed: {msg}', {
          ok: successCount,
          failed: failures.length,
          msg: failures.join('; '),
        }),
        'error'
      );
    }

    setSelectedIds(new Set());
    await refetchEverywhere();
  }

  const allChecked = filtered.length > 0 && filtered.every((test) => selectedIds.has(test.id));

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
        <div>
          <h1>{t('tests.title', 'Test Directory')}</h1>
          <p style={{ color: 'var(--muted)' }}>{t('tests.subtitle', 'Manage available laboratory tests and pricing')}</p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          {externalFilter && (
            <button
              className="btn ghost"
              style={{ borderColor: 'var(--teal)', color: 'var(--teal)' }}
              onClick={() => setExternalFilter(null)}
            >
              🔍 {externalFilter.label} ({filtered.length}) ✕ Clear
            </button>
          )}
          {selectedIds.size > 0 && (
            <button className="btn btn-danger" onClick={handleBulkDelete}>
              {t('actions.delete_selected', 'Delete Selected')}
            </button>
          )}

          <button
            className="btn ghost"
            style={{ borderColor: 'var(--ok)', color: 'var(--ok)' }}
            onClick={() => exportTestsWithParameters(tests, t)}
          >
            📥 <span>{t('actions.export_excel', 'Export to Excel')}</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            id="import-excel-file"
            accept=".xlsx, .xls, .csv"
            style={{ display: 'none' }}
            onChange={(e) => processExcelImport(e.nativeEvent, tests, t, refetchEverywhere)}
          />
          <button
            className="btn ghost"
            style={{ borderColor: '#3b82f6', color: '#3b82f6' }}
            onClick={() => fileInputRef.current?.click()}
          >
            📤 Import Excel
          </button>

          <button className="btn ghost" style={{ borderColor: 'var(--teal)', color: 'var(--teal)' }} onClick={openPanelsModal}>
            🗂 Manage Panels
          </button>

          <button
            className={`btn${noMatchesForSearch ? ' btn-attention' : ''}`}
            style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold' }}
            onClick={openAddModal}
          >
            + <span>{t('modals.add_test', 'Add New Test')}</span>
          </button>
        </div>
      </div>

      <div className="search-box" style={{ margin: '0 0 20px 0', maxWidth: 400 }}>
        <span className="search-icon">⌕</span>
        <input
          type="text"
          placeholder={t('tests.search_placeholder', 'Search tests by name or sample type...')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {physicianHighlight && (
        <div
          className="glass-panel"
          style={{
            padding: '12px 16px',
            marginBottom: 16,
            border: '1px solid var(--teal)',
            background: 'rgba(92, 189, 185, 0.14)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ color: 'var(--teal)', fontWeight: 600, fontSize: 13 }}>
            🩺 Highlighting {physicianHighlight.testNames.length} frequent prescription test(s) for <strong>{physicianHighlight.physician}</strong> (pinned to top below)
          </div>
          <button
            type="button"
            className="btn ghost"
            style={{ borderColor: 'var(--teal)', color: 'var(--teal)', padding: '4px 10px', fontSize: 12 }}
            onClick={() => setPhysicianHighlight(null)}
          >
            ✕ Clear Highlight
          </button>
        </div>
      )}

      <div className="table-container">
        {loadError ? (
          <p style={{ color: 'var(--warn)', padding: 20 }}>Could not connect to database.</p>
        ) : tests.length === 0 ? (
          <table style={{ width: '100%' }}>
            <tbody>
              <tr>
                <td style={{ textAlign: 'center', padding: 30, color: 'var(--muted)' }}>
                  {t('alerts.empty_no_tests_available', 'No tests available. Click "Add New Test" to begin.')}
                </td>
              </tr>
            </tbody>
          </table>
        ) : noMatchesForSearch ? (
          <table style={{ width: '100%' }}>
            <tbody>
              <tr>
                <td style={{ textAlign: 'center', padding: 30, color: 'var(--muted)' }}>
                  {t('alerts.empty_no_tests_match_search', 'No tests match "{term}" — click "+ Add New Test" to create it.', { term: search.trim() })}
                </td>
              </tr>
            </tbody>
          </table>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 40 }}>
                  <input type="checkbox" checked={allChecked} onChange={(e) => toggleSelectAll(e.target.checked)} />
                </th>
                <th style={{ width: 80 }}>ID</th>
                <th>Test Name</th>
                <th>Sample Type</th>
                <th style={{ width: 150 }}>Price</th>
                <th style={{ textAlign: 'right', width: 150 }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((test) => {
                const lowerName = test.name.trim().toLowerCase();
                const isPhysHighlighted = Boolean(physicianHighlight?.testNames.includes(lowerName));
                const physFreq = physicianHighlight?.countsByName[lowerName];
                return (
                <tr
                  key={test.id}
                  className="clickable-row"
                  title="Click to inspect test details"
                  style={
                    isPhysHighlighted
                      ? {
                          background: 'rgba(92, 189, 185, 0.16)',
                          boxShadow: 'inset 4px 0 0 var(--teal)',
                        }
                      : undefined
                  }
                  onClick={(e) => {
                    if (isInteractiveTarget(e)) return;
                    setDetail({
                      title: test.name,
                      subtitle: `Catalog Test #${test.id}`,
                      badge: { label: `${Number(test.price).toFixed(2)} EGP`, tone: 'ok' },
                      description: 'Catalog definition used during test booking, sample-tube barcode generation, pricing quotes, and structured result entry.',
                      fields: [
                        { label: 'Test Name', value: test.name },
                        { label: 'Required Sample Type', value: test.sample_type || 'Unspecified' },
                        { label: 'Standard Price', value: `${Number(test.price).toFixed(2)} EGP` },
                        { label: 'Catalog ID', value: `#${test.id}` },
                        ...((panelsByTestId.get(test.id)?.length || 0) > 0
                          ? [{
                              label: 'Assigned Panels',
                              value: (panelsByTestId.get(test.id) || []).map((p) => p.name).join(', '),
                              fullWidth: true,
                            }]
                          : []),
                      ],
                      actions: [
                        { label: '🧪 Configure Parameters', primary: true, onClick: () => setParamsModal({ open: true, testId: test.id, testName: test.name }) },
                        { label: '✏️ Edit Test', onClick: () => openEditModal(test) },
                      ],
                    });
                  }}
                >
                  <td>
                    <input type="checkbox" checked={selectedIds.has(test.id)} onChange={(e) => toggleSelect(test.id, e.target.checked)} />
                  </td>
                  <td>
                    <strong>{test.id}</strong>
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <span>{test.name}</span>
                      {isPhysHighlighted && (
                        <span
                          className="pill ok"
                          style={{
                            fontSize: 10.5,
                            padding: '2px 8px',
                            background: 'rgba(92, 189, 185, 0.22)',
                            color: 'var(--teal)',
                            border: '1px solid rgba(92, 189, 185, 0.5)',
                          }}
                          title={`Frequently demanded in ${physicianHighlight?.physician}'s patient prescriptions`}
                        >
                          🩺 {physicianHighlight?.physician}
                          {physFreq ? ` • ${physFreq.count}× (${physFreq.share_pct}%)` : ''}
                        </span>
                      )}
                    </div>
                    {(panelsByTestId.get(test.id)?.length || 0) > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                        {(panelsByTestId.get(test.id) || []).map((p) => {
                          const pColor = p.color || DEFAULT_PANEL_COLOR;
                          return (
                            <span
                              key={p.id}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 10,
                                fontWeight: 600,
                                padding: '1px 7px',
                                borderRadius: 999,
                                background: `${pColor}20`,
                                color: pColor,
                                border: `1px solid ${pColor}66`,
                              }}
                            >
                              <span style={{ width: 6, height: 6, borderRadius: '50%', background: pColor }} />
                              {p.name}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </td>
                  <td style={{ color: 'var(--muted)' }}>{test.sample_type || 'Unspecified'}</td>
                  <td style={{ color: 'var(--ok)', fontWeight: 600 }}>
                    {Number(test.price).toFixed(2)} EGP
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3 }}>
                      {test.edit_requested ? (
                        <span className="pill warn" style={{ fontSize: 10 }} title={test.edit_request_reason || `Requested by ${test.edit_requested_by}`}>
                          📩 Edit Requested
                        </span>
                      ) : test.edit_approved ? (
                        <span className="pill ok" style={{ fontSize: 10 }}>
                          🔓 Edit Approved
                        </span>
                      ) : test.is_locked !== false ? (
                        <span className="pill ghost" style={{ fontSize: 10 }} title="Price & parameters frozen for non-admin users">
                          🔒 Frozen
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {isAdmin && test.edit_requested && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '6px 10px', fontSize: 11.5, background: 'var(--teal)', color: '#04121d', fontWeight: 700, marginRight: 6 }}
                        onClick={() => handleApproveTestEdit(test.id, true)}
                      >
                        🔓 Approve Edit
                      </button>
                    )}
                    {isAdmin && test.edit_approved && (
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ padding: '6px 10px', fontSize: 11.5, color: 'var(--warn)', marginRight: 6 }}
                        onClick={() => handleApproveTestEdit(test.id, false)}
                      >
                        🔒 Re-lock
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '6px 12px', fontSize: 12, border: '1px solid var(--border)' }}
                      onClick={() => setParamsModal({ open: true, testId: test.id, testName: test.name })}
                    >
                      {t('actions.parameters', 'Parameters')}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ padding: '6px 12px', fontSize: 12, border: '1px solid var(--border)', marginLeft: 4 }}
                      onClick={() => openEditModal(test)}
                    >
                      Edit
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div
        id="test-modal"
        className="modal"
        style={{
          display: modal.open ? 'flex' : 'none',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '12px',
        }}
      >
        <div
          className="modal-content glass-panel"
          style={{
            width: '98vw',
            maxWidth: '98vw',
            height: '95vh',
            maxHeight: '95vh',
            margin: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexShrink: 0 }}>
            <h2 style={{ margin: 0, color: 'var(--text)' }}>
              {modal.editingId ? t('modals.edit_test', 'Edit Test') : t('modals.add_test', 'Add New Test')}
            </h2>
            <span className="close" style={{ position: 'static', float: 'none', lineHeight: 1 }} onClick={closeModal}>
              &times;
            </span>
          </div>
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            {isModalPriceAndParamsFrozen && editingTestObj && (
              <div
                style={{
                  marginBottom: 14,
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid rgba(245, 158, 11, 0.45)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                  flexShrink: 0,
                }}
              >
                <div style={{ fontSize: 13, color: '#fde68a' }}>
                  🔒 <strong>Price &amp; Parameters are frozen</strong> after initial creation.
                  {editingTestObj.edit_requested
                    ? ' Your edit approval request is pending Admin review.'
                    : ' Request Admin approval first to edit price or parameters.'}
                </div>
                {!editingTestObj.edit_requested && (
                  <button
                    type="button"
                    className="btn"
                    style={{ background: '#f59e0b', color: '#04121d', fontWeight: 700, padding: '7px 14px', fontSize: 12.5 }}
                    onClick={() => handleRequestTestEditApproval(editingTestObj.id, editingTestObj.name)}
                  >
                    📩 Request Admin Approval
                  </button>
                )}
              </div>
            )}
            {isAdmin && editingTestObj?.edit_requested && (
              <div
                style={{
                  marginBottom: 14,
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'rgba(92, 189, 185, 0.14)',
                  border: '1px solid rgba(92, 189, 185, 0.5)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                  flexShrink: 0,
                }}
              >
                <div style={{ fontSize: 13, color: 'var(--teal)' }}>
                  📩 <strong>{editingTestObj.edit_requested_by || 'User'}</strong> requested approval to edit price/parameters
                  {editingTestObj.edit_request_reason ? `: "${editingTestObj.edit_request_reason}"` : '.'}
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 700, padding: '7px 14px', fontSize: 12.5 }}
                  onClick={() => handleApproveTestEdit(editingTestObj.id, true)}
                >
                  🔓 Approve Edit for User
                </button>
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, marginBottom: 14, flexShrink: 0 }}>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>
                  {t('forms.test_name', 'Test Name')}
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Complete Blood Count (CBC)"
                  style={{ width: '100%', marginTop: 5 }}
                  value={modal.name}
                  onChange={(e) => setModal((m) => ({ ...m, name: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>
                  {t('forms.sample_type', 'Sample Type')}
                </label>
                <input
                  type="text"
                  placeholder="e.g. Serum, EDTA Blood..."
                  required
                  style={{ width: '100%', marginTop: 5 }}
                  value={modal.sampleType}
                  onChange={(e) => setModal((m) => ({ ...m, sampleType: e.target.value }))}
                />
              </div>
              <div>
                <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase' }}>
                  {t('forms.price', 'Price (EGP)')} {isModalPriceAndParamsFrozen && <span style={{ color: '#f59e0b' }}>🔒 Frozen</span>}
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  disabled={isModalPriceAndParamsFrozen}
                  placeholder="0.00"
                  style={{ width: '100%', marginTop: 5, opacity: isModalPriceAndParamsFrozen ? 0.6 : 1 }}
                  value={modal.price}
                  onChange={(e) => setModal((m) => ({ ...m, price: e.target.value }))}
                />
              </div>
            </div>

            {/* Inline Result Parameters Section — expands to fill full-screen modal */}
            <div
              style={{
                padding: 14,
                borderRadius: 10,
                border: '1px solid rgba(45, 212, 191, 0.25)',
                background: 'rgba(255, 255, 255, 0.025)',
                marginBottom: 14,
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong style={{ color: 'var(--teal)', fontSize: 14 }}>
                  🧬 {t('modals.parameters_title', 'Result Parameters')} ({modalParams.filter((r) => r.name.trim()).length})
                </strong>
              </div>
              {loadingModalParams ? (
                <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)' }}>Loading parameters…</div>
              ) : (
                <div style={isModalPriceAndParamsFrozen ? { pointerEvents: 'none', opacity: 0.6 } : undefined}>
                  <ParametersTableEditor
                    rows={modalParams}
                    onChangeRows={setModalParams}
                    onDeleteExistingId={(id) => modalDeletedParamIdsRef.current.push(id)}
                    compactHints
                  />
                </div>
              )}
            </div>

            <div style={{ textAlign: 'right', flexShrink: 0, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
              <button type="button" className="btn ghost" onClick={closeModal}>
                {t('actions.cancel', 'Cancel')}
              </button>
              <button
                type="submit"
                className="btn"
                style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold', marginLeft: 10 }}
                disabled={savingTest}
              >
                {savingTest
                  ? 'Saving…'
                  : modalParams.some((r) => r.name.trim())
                    ? t('actions.save_test_and_params', 'Save Test & Parameters')
                    : t('actions.save_test', 'Save Test')}
              </button>
            </div>
          </form>
        </div>
      </div>

      <div id="panels-modal" className="modal" style={{ display: panelsModalOpen ? 'block' : 'none' }}>
        <div className="modal-content glass-panel" style={{ maxWidth: 780 }}>
          <span className="close" onClick={closePanelsModal}>
            &times;
          </span>
          <h2 style={{ marginBottom: 5, color: 'var(--text)' }}>Test Panels</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 15 }}>
            Bundle tests that are commonly ordered together (e.g. "Lipid Profile") with a custom color for quick-select while booking.
            Purely a shortcut — the technician can still add/remove individual tests afterward.
          </p>

          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 210 }}>
              <h4 style={{ color: 'var(--muted)', marginBottom: 8, fontSize: 12, textTransform: 'uppercase' }}>Existing Panels</h4>
              <div style={{ maxHeight: 360, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {panels.length === 0 ? (
                  <p style={{ color: 'var(--muted)', fontSize: 13 }}>
                    {t('alerts.empty_no_panels', 'No panels yet — create one on the right.')}
                  </p>
                ) : (
                  panels.map((p) => {
                    const pColor = p.color || DEFAULT_PANEL_COLOR;
                    const isEditing = panelForm.editingId === p.id;
                    return (
                      <div
                        key={p.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '8px 10px',
                          borderRadius: 8,
                          borderLeft: `4px solid ${pColor}`,
                          border: `1px solid ${isEditing ? pColor : `${pColor}44`}`,
                          borderLeftWidth: 4,
                          background: isEditing ? `${pColor}22` : `${pColor}10`,
                          cursor: 'pointer',
                        }}
                        onClick={() => editPanelForm(p)}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <span
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: '50%',
                              background: pColor,
                              flexShrink: 0,
                              boxShadow: `0 0 0 2px ${pColor}33`,
                            }}
                          />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            <strong>{p.name}</strong>{' '}
                            <span style={{ color: 'var(--muted)', fontSize: 11 }}>({p.tests.length} tests)</span>
                          </span>
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                          <span style={{ cursor: 'pointer' }} onClick={() => editPanelForm(p)} title="Edit">
                            ✏️
                          </span>
                          <span style={{ cursor: 'pointer', color: 'var(--danger)' }} onClick={() => handleDeletePanel(p.id)} title="Delete">
                            🗑️
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <button type="button" className="btn ghost" style={{ marginTop: 12, width: '100%' }} onClick={startNewPanelForm}>
                + New Panel
              </button>
            </div>
            <div style={{ flex: 1.5, minWidth: 290, background: 'var(--subpanel-bg)', padding: 15, borderRadius: 8, border: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase', display: 'block', marginBottom: 5 }}>
                    Panel Name
                  </label>
                  <input
                    type="text"
                    id="panel-name-input"
                    placeholder="e.g. Lipid Profile"
                    style={{ width: '100%' }}
                    value={panelForm.name}
                    onChange={(e) => setPanelForm((f) => ({ ...f, name: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase', display: 'block', marginBottom: 5 }}>
                    Color
                  </label>
                  <input
                    type="color"
                    id="panel-color-input"
                    aria-label="Panel custom color"
                    value={panelForm.color || DEFAULT_PANEL_COLOR}
                    onChange={(e) => setPanelForm((f) => ({ ...f, color: e.target.value }))}
                    style={{ height: 38, width: 48, padding: 2, cursor: 'pointer', borderRadius: 6 }}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {PANEL_COLOR_PRESETS.map((preset) => {
                    const active = (panelForm.color || DEFAULT_PANEL_COLOR).toLowerCase() === preset.toLowerCase();
                    return (
                      <button
                        key={preset}
                        type="button"
                        title={`Use color ${preset}`}
                        onClick={() => setPanelForm((f) => ({ ...f, color: preset }))}
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: preset,
                          border: active ? '2px solid var(--text)' : '2px solid transparent',
                          boxShadow: active ? `0 0 0 2px ${preset}66` : 'none',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      />
                    );
                  })}
                </div>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: `${panelForm.color || DEFAULT_PANEL_COLOR}22`,
                    color: panelForm.color || DEFAULT_PANEL_COLOR,
                    border: `1px solid ${panelForm.color || DEFAULT_PANEL_COLOR}88`,
                  }}
                >
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: panelForm.color || DEFAULT_PANEL_COLOR }} />
                  {panelForm.name.trim() || 'Panel Preview'}
                </span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <label style={{ color: 'var(--muted)', fontSize: 12, textTransform: 'uppercase', margin: 0 }}>
                  Member Tests
                </label>
                <span style={{ fontSize: 11, color: 'var(--teal)', fontWeight: 600 }}>
                  Selected: {panelForm.selectedTestIds.size}
                </span>
              </div>

              <div className="search-box" style={{ margin: '0 0 10px 0', width: '100%', maxWidth: '100%' }}>
                <span className="search-icon">⌕</span>
                <input
                  id="panel-tests-search"
                  type="text"
                  placeholder={t('tests.panel_search_placeholder', 'Search tests by name or sample type...')}
                  value={panelTestSearch}
                  onChange={(e) => setPanelTestSearch(e.target.value)}
                  style={{ paddingRight: panelTestSearch ? 28 : undefined }}
                />
                {panelTestSearch && (
                  <button
                    type="button"
                    aria-label="Clear test search"
                    onClick={() => setPanelTestSearch('')}
                    style={{
                      position: 'absolute',
                      right: 8,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--muted)',
                      cursor: 'pointer',
                      fontSize: 14,
                      padding: 2,
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>

              <div
                style={{
                  maxHeight: 220,
                  overflowY: 'auto',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 6,
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                  padding: 10,
                  borderRadius: 6,
                }}
              >
                {filteredPanelTests.length === 0 ? (
                  <div style={{ gridColumn: '1 / -1', textAlign: 'center', color: 'var(--muted)', fontSize: 12, padding: 12 }}>
                    No tests match &ldquo;{panelTestSearch.trim()}&rdquo;.
                  </div>
                ) : (
                  filteredPanelTests.map((test) => {
                    const checked = panelForm.selectedTestIds.has(test.id);
                    const pColor = panelForm.color || DEFAULT_PANEL_COLOR;
                    return (
                      <label
                        key={test.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 13,
                          cursor: 'pointer',
                          padding: '4px 6px',
                          borderRadius: 6,
                          background: checked ? `${pColor}22` : 'transparent',
                          border: checked ? `1px solid ${pColor}66` : '1px solid transparent',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => togglePanelTestId(test.id, e.target.checked)}
                          style={{ accentColor: pColor }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {test.name}
                          {test.sample_type ? (
                            <span style={{ display: 'block', fontSize: 10, color: 'var(--muted)' }}>{test.sample_type}</span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>

              <div style={{ textAlign: 'right', marginTop: 15 }}>
                <button type="button" className="btn" style={{ background: 'var(--teal)', color: '#04121d' }} onClick={handleSavePanel}>
                  {panelForm.editingId ? 'Update Panel' : 'Save Panel'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {(() => {
        const pmTest = paramsModal.testId != null ? tests.find((x) => x.id === paramsModal.testId) || null : null;
        const pmLocked = Boolean(pmTest && !isAdmin && pmTest.is_locked !== false && !pmTest.edit_approved);
        return (
          <ParametersModal
            open={paramsModal.open}
            testId={paramsModal.testId}
            testName={paramsModal.testName}
            locked={pmLocked}
            editRequested={Boolean(pmTest?.edit_requested)}
            isAdmin={isAdmin}
            onRequestApproval={pmTest ? () => handleRequestTestEditApproval(pmTest.id, pmTest.name) : undefined}
            onApproveEdit={pmTest ? () => handleApproveTestEdit(pmTest.id, true) : undefined}
            onAfterSave={() => {
              if (pmTest && !isAdmin && pmTest.edit_approved) {
                apiFetch(`/api/tests/${pmTest.id}/lock`, { method: 'POST' }).then(() => refetch()).catch(() => {});
              } else {
                refetch();
              }
            }}
            onClose={() => setParamsModal({ open: false, testId: null, testName: '' })}
          />
        );
      })()}
      <RecordDetailModal detail={detail} onClose={() => setDetail(null)} />
    </>
  );
}
