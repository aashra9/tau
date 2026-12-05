import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { CellKind } from '../types';
import { CELL_LABELS } from '../lib/document';
import { CellIcon } from './CellIcon';

interface AddCellModalProps {
  onPick: (kind: CellKind) => void;
  onClose: () => void;
}

const OPTIONS: ReadonlyArray<{ kind: CellKind; description: string }> = [
  { kind: 'text', description: 'Plain notes without rendering' },
  { kind: 'markdown', description: 'Prose, lists, code and inline math' },
  { kind: 'latex', description: 'Rendered LaTeX and display math' },
  { kind: 'sage', description: 'Run SageMath locally' },
  { kind: 'python', description: 'Run Python 3 locally' },
  { kind: 'lean', description: 'Check Lean 4 proofs locally' },
];

export function AddCellModal({ onPick, onClose }: AddCellModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal add-cell-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-cell-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-title">
          <div>
            <h2 id="add-cell-title">Add a cell</h2>
            <p>Choose the kind of cell to append to the notebook.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close add cell dialog">
            <X size={17} />
          </button>
        </div>

        <div className="cell-picker">
          {OPTIONS.map(({ kind, description }) => (
            <button key={kind} type="button" className="cell-picker-option" onClick={() => onPick(kind)}>
              <span className={`kind-icon ${kind}`}>
                <CellIcon kind={kind} size={15} />
              </span>
              <span className="cell-picker-text">
                <b>{CELL_LABELS[kind]}</b>
                <small>{description}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
