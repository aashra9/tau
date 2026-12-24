import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { FolderOpen, RefreshCw, X } from 'lucide-react';
import { type KeyboardEvent, useCallback, useRef, useState } from 'react';
import { useModalFocus } from '../lib/modalFocus';
import { RUNTIMES, type RuntimeDescriptor } from '../lib/runtimes';
import type { CellLayout, RuntimeSettings, ToolStatus } from '../types';

/** One tab per executable cell kind, plus LaTeX and Advanced. */
export type SettingsTab = RuntimeDescriptor['kind'] | 'latex' | 'advanced';

interface SettingsModalProps {
  settings: RuntimeSettings;
  tools: ToolStatus;
  initialTab?: SettingsTab;
  onChange: (patch: Partial<RuntimeSettings>) => void;
  onReset: () => void;
  onRecheck: () => void | Promise<void>;
  defaultCellLayout: CellLayout | 'auto';
  onDefaultCellLayoutChange: (layout: CellLayout | 'auto') => void;
  editorFontSize?: number;
  onEditorFontSizeChange?: (size: number) => void;
  onClose: () => void;
}

const IN_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const TAB_GROUPS: ReadonlyArray<{
  label: string;
  items: ReadonlyArray<{ id: SettingsTab; label: string }>;
}> = [
  {
    label: 'Runtimes',
    items: [
      ...RUNTIMES.map((runtime) => ({ id: runtime.kind as SettingsTab, label: runtime.label })),
      { id: 'latex', label: 'LaTeX' },
    ],
  },
  {
    label: 'Documents & app',
    items: [{ id: 'advanced', label: 'Advanced' }],
  },
];
const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = TAB_GROUPS.flatMap(
  (group) => group.items,
);

/** The tab shown when Settings is opened without a specific runtime. */
export const DEFAULT_SETTINGS_TAB: SettingsTab = TABS[0]?.id ?? 'advanced';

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

function RecheckButton({ checking, onRecheck }: { checking: boolean; onRecheck: () => void }) {
  return (
    <button type="button" className="ghost recheck" onClick={onRecheck} disabled={checking}>
      <RefreshCw size={13} className={checking ? 'spin' : ''} />
      {checking ? 'Checking…' : 'Recheck runtimes'}
    </button>
  );
}

export function SettingsModal({
  settings,
  tools,
  initialTab = DEFAULT_SETTINGS_TAB,
  onChange,
  onReset,
  onRecheck,
  defaultCellLayout,
  onDefaultCellLayoutChange,
  editorFontSize = 12,
  onEditorFontSizeChange,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [checking, setChecking] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => onClose(), [onClose]);
  useModalFocus(dialogRef, close);

  const hasProject = settings.leanProject.trim().length > 0;
  const runtimeTab = RUNTIMES.find((runtime) => runtime.kind === tab);

  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      await onRecheck();
    } finally {
      setChecking(false);
    }
  }, [onRecheck]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((item) => item.id === tab);
    let next = index;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % TABS.length;
        break;
      case 'ArrowLeft':
        next = (index - 1 + TABS.length) % TABS.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = TABS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    setTab(TABS[next].id);
    tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next)?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside is a pointer convenience; the dialog is fully keyboard accessible.
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog via useModalFocus.
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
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

        <div className="settings-layout">
          <div
            ref={tabsRef}
            className="settings-tabs"
            role="tablist"
            aria-label="Settings sections"
            aria-orientation="vertical"
            onKeyDown={onTabKeyDown}
          >
            {TAB_GROUPS.map((group) => (
              <div className="settings-tab-group" key={group.label}>
                <span className="settings-tab-label">{group.label}</span>
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    id={`settings-tab-${item.id}`}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    aria-controls="settings-panel"
                    tabIndex={tab === item.id ? 0 : -1}
                    className={tab === item.id ? 'active' : ''}
                    onClick={() => setTab(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ))}
          </div>

          <div
            id="settings-panel"
            className="settings-body"
            role="tabpanel"
            aria-labelledby={`settings-tab-${tab}`}
          >
            {tab !== 'advanced' && tab !== 'latex' && runtimeTab && (
              <>
                {runtimeTab.kind === 'lean' ? (
                  <>
                    <PathField
                      label={runtimeTab.settingsLabel}
                      value={settings.leanPath}
                      placeholder={runtimeTab.settingsPlaceholder}
                      onChange={(leanPath) => onChange({ leanPath })}
                    />
                    <div className="runtime-checks">
                      <ToolState
                        label="Lean"
                        available={tools.lean}
                        detail={tools.versions?.lean}
                        hint={tools.paths?.lean}
                      />
                    </div>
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
                      For Mathlib imports, point this at a Lake project with Mathlib installed. Tau
                      runs `lake env lean` from that directory and checks for
                      `.lake/packages/mathlib`. Leave it blank for core Lean.
                    </p>
                    <div className="runtime-checks">
                      <ToolState label="Mathlib project" available={tools.mathlib} />
                    </div>
                  </>
                ) : (
                  <>
                    <PathField
                      label={runtimeTab.settingsLabel}
                      value={settings[runtimeTab.executableSetting]}
                      placeholder={runtimeTab.settingsPlaceholder}
                      onChange={(value) =>
                        onChange({
                          [runtimeTab.executableSetting]: value,
                        } as Partial<RuntimeSettings>)
                      }
                    />
                    <div className="runtime-checks">
                      <ToolState
                        label={runtimeTab.toolLabel}
                        available={tools[runtimeTab.tool]}
                        detail={tools.versions?.[runtimeTab.tool]}
                        hint={tools.paths?.[runtimeTab.tool]}
                      />
                    </div>
                    <p className="hint">{runtimeTab.settingsHint}</p>
                  </>
                )}
                <RecheckButton checking={checking} onRecheck={recheck} />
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
                  <ToolState
                    label="LaTeX"
                    available={tools.pdflatex}
                    detail={tools.versions?.pdflatex}
                    hint={tools.paths?.pdflatex}
                  />
                </div>
                <p className="hint">
                  LaTeX cells compile with this engine. Use **Compile** on a single cell or
                  **Compile PDF** in the top bar to combine every LaTeX cell.
                </p>
                <RecheckButton checking={checking} onRecheck={recheck} />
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
                  Every SageMath, Python, Macaulay2, Polymake, Oscar, Z3, Dafny, Verilog, Lean, and
                  LaTeX subprocess is stopped after this many seconds. Individual cells can also be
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
                  When off, those cells show only what they print explicitly (`print` or
                  `&lt;&lt;`). Z3 always prints the solver’s responses.
                </p>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={settings.restrictedNetwork}
                    onChange={(event) => onChange({ restrictedNetwork: event.target.checked })}
                  />
                  Restricted mode: block network access for code cells
                </label>
                <p className="hint">
                  macOS only. Code cells still run with your file permissions, but cannot make
                  network connections. Some packages may fail to import in this mode.
                </p>

                {onEditorFontSizeChange && (
                  <>
                    <label>
                      Editor font size ({editorFontSize}px)
                      <input
                        type="range"
                        min={9}
                        max={22}
                        step={1}
                        value={editorFontSize}
                        onChange={(event) =>
                          onEditorFontSizeChange(Number.parseInt(event.target.value, 10))
                        }
                      />
                    </label>
                    <p className="hint">
                      Also adjustable with ⌘+ / ⌘− while working, and ⌘0 to reset.
                    </p>
                  </>
                )}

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
