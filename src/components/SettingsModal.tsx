import { X } from 'lucide-react';
import type { RuntimeSettings, ToolStatus } from '../types';

interface SettingsModalProps {
  settings: RuntimeSettings;
  tools: ToolStatus;
  onChange: (patch: Partial<RuntimeSettings>) => void;
  onReset: () => void;
  onClose: () => void;
}

function ToolState({ label, available }: { label: string; available: boolean }) {
  return (
    <span className={available ? 'ok' : 'err'}>
      <i className={available ? 'dot green' : 'dot'} />
      {label} {available ? 'detected' : 'not detected'}
    </span>
  );
}

export function SettingsModal({
  settings,
  tools,
  onChange,
  onReset,
  onClose,
}: SettingsModalProps) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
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
          <button type="button" onClick={onClose} aria-label="Close settings">
            <X size={17} />
          </button>
        </div>

        <label>
          SageMath executable
          <input
            value={settings.sagePath}
            onChange={(event) => onChange({ sagePath: event.target.value })}
            placeholder="/opt/homebrew/bin/sage"
            spellCheck={false}
          />
        </label>

        <label>
          Python executable
          <input
            value={settings.pythonPath}
            onChange={(event) => onChange({ pythonPath: event.target.value })}
            placeholder="python3"
            spellCheck={false}
          />
        </label>

        <label>
          Lean executable
          <input
            value={settings.leanPath}
            onChange={(event) => onChange({ leanPath: event.target.value })}
            placeholder="/Users/you/.elan/bin/lean"
            spellCheck={false}
          />
        </label>

        <label>
          Lean project directory (optional)
          <input
            value={settings.leanProject}
            onChange={(event) => onChange({ leanProject: event.target.value })}
            placeholder="/path/to/your/mathlib-project"
            spellCheck={false}
          />
        </label>

        <label>
          LaTeX engine
          <input
            value={settings.latexPath}
            onChange={(event) => onChange({ latexPath: event.target.value })}
            placeholder="/Library/TeX/texbin/pdflatex"
            spellCheck={false}
          />
        </label>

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
          For Mathlib imports, set the Lean project directory to a Lake project with Mathlib
          installed. Tau runs `lake env lean` from that directory, and the Mathlib check looks for
          `.lake/packages/mathlib` inside the project. Runaway cells are stopped after the timeout.
        </p>

        <div className="runtime-checks">
          <ToolState label="SageMath" available={tools.sage} />
          <ToolState label="Python" available={tools.python} />
          <ToolState label="Lean" available={tools.lean} />
          <ToolState label="Mathlib project" available={tools.mathlib} />
          <ToolState label="LaTeX" available={tools.pdflatex} />
        </div>

        <div className="modal-actions">
          <button type="button" className="ghost" onClick={onReset}>
            Reset defaults
          </button>
          <button type="button" className="run save-settings" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
