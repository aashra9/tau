import { useCallback, useRef, useState } from 'react';
import { FolderOpen, RefreshCw, X } from 'lucide-react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type { CellLayout, RuntimeSettings, ToolStatus } from '../types';
import { useModalFocus } from '../lib/modalFocus';

export type SettingsTab = 'runtimes' | 'lean' | 'latex' | 'advanced';

interface SettingsModalProps {
  settings: RuntimeSettings;
  tools: ToolStatus;
  initialTab?: SettingsTab;
  onChange: (patch: Partial<RuntimeSettings>) => void;
  onReset: () => void;
  onRecheck: () => void;
  defaultCellLayout: CellLayout | 'auto';
  onDefaultCellLayoutChange: (layout: CellLayout | 'auto') => void;
  onClose: () => void;
}

const IN_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'runtimes', label: 'Runtimes' },
  { id: 'lean', label: 'Lean' },
  { id: 'latex', label: 'LaTeX' },
  { id: 'advanced', label: 'Advanced' },
];

function ToolState({
  label,
  available,
  detail,
  hint,
}: {
  label: string;
  available: boolean;
  detail?: string;
  hint?: string;
}) {
  return (
    <span className={available ? 'ok' : 'err'} title={hint}>
      <i className={available ? 'dot green' : 'dot'} />
      {label} {available ? 'detected' : 'not detected'}
      {available && detail ? <small className="tool-detail">{detail}</small> : null}
    </span>
  );
}

interface PathFieldProps {
  label: string;
  value: string;
  placeholder: string;
  directory?: boolean;
  onChange: (value: string) => void;
}

function PathField({ label, value, placeholder, directory = false, onChange }: PathFieldProps) {
  const browse = async () => {
    if (!IN_TAURI) return;
    try {
      const selection = await openDialog({
        title: directory ? `Choose ${label}` : `Choose ${label} executable`,
        directory,
        multiple: false,
      });
      if (typeof selection === 'string' && selection) onChange(selection);
    } catch {
      // The native picker is unavailable; the path can still be typed by hand.
    }
  };

  return (
    <label>
      {label}
      <div className="input-row">
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          spellCheck={false}
        />
        <button
          type="button"
          className="icon-only"
          onClick={() => void browse()}
          title={directory ? 'Choose a folder' : 'Choose an executable'}
          aria-label={directory ? `Choose ${label} folder` : `Choose ${label} executable`}
          disabled={!IN_TAURI}
        >
          <FolderOpen size={15} />
        </button>
      </div>
    </label>
  );
}

export function SettingsModal({
  settings,
  tools,
  initialTab = 'runtimes',
  onChange,
  onReset,
  onRecheck,
  defaultCellLayout,
  onDefaultCellLayoutChange,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [checking, setChecking] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  useModalFocus(dialogRef, close);

  const hasProject = settings.leanProject.trim().length > 0;

  const recheck = () => {
    setChecking(true);
    onRecheck();
    window.setTimeout(() => setChecking(false), 600);
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <div
        ref={dialogRef}
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-title">
          <div>
            <h2 id="settings-title">Runtime settings</h2>
            <p>Configure local executables on this Mac. Settings are remembered on this device.</p>
          </div>
          <button type="button" className="icon-only" onClick={close} aria-label="Close settings">
            <X size={17} />
          </button>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="Settings sections">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={tab === item.id ? 'active' : ''}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="settings-body" role="tabpanel">
          {tab === 'runtimes' && (
            <>
              <PathField
                label="SageMath executable"
                value={settings.sagePath}
                placeholder="/opt/homebrew/bin/sage"
                onChange={(sagePath) => onChange({ sagePath })}
              />
              <PathField
                label="Python executable"
                value={settings.pythonPath}
                placeholder="python3"
                onChange={(pythonPath) => onChange({ pythonPath })}
              />
              <PathField
                label="Macaulay2 executable"
                value={settings.macaulay2Path}
                placeholder="/opt/homebrew/bin/M2"
                onChange={(macaulay2Path) => onChange({ macaulay2Path })}
              />
              <PathField
                label="Polymake executable"
                value={settings.polymakePath}
                placeholder="/opt/homebrew/bin/polymake"
                onChange={(polymakePath) => onChange({ polymakePath })}
              />
              <PathField
                label="Julia (Oscar) executable"
                value={settings.juliaPath}
                placeholder="/opt/homebrew/bin/julia"
                onChange={(juliaPath) => onChange({ juliaPath })}
              />
              <PathField
                label="Z3 executable"
                value={settings.z3Path}
                placeholder="/opt/homebrew/bin/z3"
                onChange={(z3Path) => onChange({ z3Path })}
              />
              <PathField
                label="Lean executable"
                value={settings.leanPath}
                placeholder="/Users/you/.elan/bin/lean"
                onChange={(leanPath) => onChange({ leanPath })}
              />
              <PathField
                label="LaTeX engine"
                value={settings.latexPath}
                placeholder="/Library/TeX/texbin/pdflatex"
                onChange={(latexPath) => onChange({ latexPath })}
              />

              <div className="runtime-checks">
                <ToolState
                  label="SageMath"
                  available={tools.sage}
                  detail={tools.versions?.sage}
                  hint={tools.paths?.sage}
                />
                <ToolState
                  label="Python"
                  available={tools.python}
                  detail={tools.versions?.python}
                  hint={tools.paths?.python}
                />
                <ToolState
                  label="Macaulay2"
                  available={tools.macaulay2}
                  detail={tools.versions?.macaulay2}
                  hint={tools.paths?.macaulay2}
                />
                <ToolState
                  label="Polymake"
                  available={tools.polymake}
                  detail={tools.versions?.polymake}
                  hint={tools.paths?.polymake}
                />
                <ToolState
                  label="Oscar (Julia)"
                  available={tools.oscar}
                  detail={tools.versions?.oscar}
                  hint={tools.paths?.oscar}
                />
                <ToolState
                  label="Z3"
                  available={tools.z3}
                  detail={tools.versions?.z3}
                  hint={tools.paths?.z3}
                />
                <ToolState
                  label="Lean"
                  available={tools.lean}
                  detail={tools.versions?.lean}
                  hint={tools.paths?.lean}
                />
                <ToolState
                  label="LaTeX"
                  available={tools.pdflatex}
                  detail={tools.versions?.pdflatex}
                  hint={tools.paths?.pdflatex}
                />
              </div>

              <button type="button" className="ghost recheck" onClick={recheck} disabled={checking}>
                <RefreshCw size={13} className={checking ? 'spin' : ''} />
                {checking ? 'Checking…' : 'Recheck runtimes'}
              </button>
            </>
          )}

          {tab === 'lean' && (
            <>
              <PathField
                label="Lean project directory (optional)"
                value={settings.leanProject}
                placeholder="/path/to/your/mathlib-project"
                directory
                onChange={(leanProject) => onChange({ leanProject })}
              />
              <p className="lean-mode">
                <i className={hasProject ? 'dot green' : 'dot'} />
                {hasProject
                  ? tools.mathlib
                    ? 'Lake project with Mathlib detected'
                    : 'Lake project configured · Mathlib not detected'
                  : 'Core Lean mode · no Lake project'}
              </p>
              <p className="hint">
                For Mathlib imports, point this at a Lake project with Mathlib installed. Tau runs
                `lake env lean` from that directory and checks for `.lake/packages/mathlib`. Leave
                it blank for core Lean.
              </p>
              <div className="runtime-checks">
                <ToolState label="Lean" available={tools.lean} />
                <ToolState label="Mathlib project" available={tools.mathlib} />
              </div>
            </>
          )}

          {tab === 'latex' && (
            <>
              <PathField
                label="LaTeX engine"
                value={settings.latexPath}
                placeholder="/Library/TeX/texbin/pdflatex"
                onChange={(latexPath) => onChange({ latexPath })}
              />
              <div className="runtime-checks">
                <ToolState label="LaTeX" available={tools.pdflatex} />
              </div>
              <p className="hint">
                LaTeX cells compile with this engine. Use **Compile** on a single cell or **Compile
                PDF** in the top bar to combine every LaTeX cell.
              </p>
            </>
          )}

          {tab === 'advanced' && (
            <>
              <label>
                Execution timeout (seconds)
                <input
                  type="number"
                  min={1}
                  max={3600}
                  value={settings.timeoutSecs}
                  onChange={(event) =>
                    onChange({ timeoutSecs: Number.parseInt(event.target.value, 10) || 1 })
                  }
                />
              </label>
              <p className="hint">
                Every SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Lean, and LaTeX
                subprocess is stopped after this many seconds. Individual cells can also be
                cancelled while they run.
              </p>

              <label>
                Default layout for new cells
                <select
                  value={defaultCellLayout}
                  onChange={(event) =>
                    onDefaultCellLayoutChange(event.target.value as CellLayout | 'auto')
                  }
                >
                  <option value="auto">Automatic (side by side on wide windows)</option>
                  <option value="side-by-side">Side by side</option>
                  <option value="stacked">Stacked (editor above preview)</option>
                </select>
              </label>
              <p className="hint">
                Applies to new cells. Each cell can override this from the layout button in its
                header.
              </p>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={settings.showValues}
                  onChange={(event) => onChange({ showValues: event.target.checked })}
                />
                Show expression values in Macaulay2 and Oscar cells
              </label>
              <p className="hint">
                When off, those cells show only what they print explicitly (`print` or `&lt;&lt;`).
                Z3 always prints the solver’s responses.
              </p>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={settings.restrictedNetwork}
                  onChange={(event) =>
                    onChange({ restrictedNetwork: event.target.checked })
                  }
                />
                Restricted mode: block network access for code cells
              </label>
              <p className="hint">
                macOS only. Code cells still run with your file permissions, but cannot make
                network connections. Some packages may fail to import in this mode.
              </p>

              <div className="modal-actions inline-actions">
                <button type="button" className="ghost" onClick={onReset}>
                  Reset defaults
                </button>
                <button type="button" className="run save-settings" onClick={close}>
                  Done
                </button>
              </div>
            </>
          )}
        </div>

        {tab !== 'advanced' && (
          <div className="modal-actions">
            <button type="button" className="ghost" onClick={onReset}>
              Reset defaults
            </button>
            <button type="button" className="run save-settings" onClick={close}>
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
