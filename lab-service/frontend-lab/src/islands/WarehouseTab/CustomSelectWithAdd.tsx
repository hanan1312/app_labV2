import { useMemo, useState } from 'react';

interface Props {
  storageKey: string;
  defaultOptions: string[];
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  addPlaceholder?: string;
  inputType?: 'text' | 'number';
  disabled?: boolean;
}

const ADD_CUSTOM_SENTINEL = '__ADD_CUSTOM__';

function readStoredCustomOptions(storageKey: string): string[] {
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
  } catch {
    return [];
  }
}

export default function CustomSelectWithAdd({
  storageKey,
  defaultOptions,
  value,
  onChange,
  placeholder = 'Select option...',
  addPlaceholder = 'Type new value...',
  inputType = 'text',
  disabled = false,
}: Props) {
  const [customOptions, setCustomOptions] = useState<string[]>(() => readStoredCustomOptions(storageKey));
  const [addingCustom, setAddingCustom] = useState(false);
  const [customInput, setCustomInput] = useState('');

  const mergedOptions = useMemo(() => {
    const seen = new Map<string, string>();
    [...defaultOptions, ...customOptions, ...(value.trim() ? [value.trim()] : [])].forEach((opt) => {
      const clean = opt.trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!seen.has(key)) seen.set(key, clean);
    });
    return [...seen.values()];
  }, [defaultOptions, customOptions, value]);

  function handleSelectChange(next: string) {
    if (next === ADD_CUSTOM_SENTINEL) {
      setAddingCustom(true);
      setCustomInput('');
      return;
    }
    setAddingCustom(false);
    onChange(next);
  }

  function handleConfirmAdd() {
    const clean = customInput.trim();
    if (!clean) return;
    const nextCustom = customOptions.some((o) => o.toLowerCase() === clean.toLowerCase())
      ? customOptions
      : [...customOptions, clean];
    setCustomOptions(nextCustom);
    try {
      localStorage.setItem(storageKey, JSON.stringify(nextCustom));
    } catch {}
    onChange(clean);
    setAddingCustom(false);
    setCustomInput('');
  }

  return (
    <div style={{ marginTop: 4 }}>
      <select
        disabled={disabled}
        value={addingCustom ? ADD_CUSTOM_SENTINEL : value}
        onChange={(e) => handleSelectChange(e.target.value)}
        style={{
          width: '100%',
          padding: '8px 10px',
          borderRadius: 6,
          border: '1px solid var(--border-strong)',
          background: 'var(--bg-2)',
          color: 'var(--text)',
          fontSize: 13,
        }}
      >
        <option value="">{placeholder}</option>
        {mergedOptions.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
        <option value={ADD_CUSTOM_SENTINEL}>➕ Add new option...</option>
      </select>

      {addingCustom && (
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <input
            type={inputType}
            autoFocus
            placeholder={addPlaceholder}
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleConfirmAdd();
              }
            }}
            style={{
              flex: 1,
              padding: '6px 9px',
              borderRadius: 6,
              border: '1px solid var(--teal)',
              background: 'var(--bg-2)',
              color: 'var(--text)',
              fontSize: 12.5,
            }}
          />
          <button
            type="button"
            className="btn"
            style={{ padding: '5px 10px', fontSize: 12, background: 'var(--teal)', color: '#04121d', fontWeight: 700 }}
            onClick={handleConfirmAdd}
          >
            Add
          </button>
          <button
            type="button"
            className="btn ghost"
            style={{ padding: '5px 8px', fontSize: 12 }}
            onClick={() => setAddingCustom(false)}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
