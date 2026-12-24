import { BookOpen, Command, FileUp, History, Plus } from 'lucide-react';
import { useState } from 'react';
import { baseName } from '../lib/document';
import type { RecentDocument } from '../lib/recentDocs';
import type { RuntimeBadge } from '../lib/runtimes';
import type { StarterTemplate } from '../lib/templates';
import { CellIcon } from './CellIcon';
import type { SettingsTab } from './SettingsModal';

interface StarterPanelProps {
  templates: readonly StarterTemplate[];
  runtimes: RuntimeBadge[];
  recentDocs: RecentDocument[];
  /** Recent notebooks only exist in the desktop app. */
  showRecents: boolean;
  onApplyTemplate: (template: StarterTemplate) => void;
  onOpenDocument: () => void;
  onAddCell: () => void;
  onOpenCommandPalette: () => void;
  onLoadExample: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenRecent: (entry: RecentDocument) => void;
}

/**
 * The empty-notebook panel: starter templates, quick actions, runtime
 * detection, and recently opened notebooks.
 */
export function StarterPanel({
  templates,
  runtimes,
  recentDocs,
  showRecents,
  onApplyTemplate,
  onOpenDocument,
  onAddCell,
  onOpenCommandPalette,
  onLoadExample,
  onOpenSettings,
  onOpenRecent,
}: StarterPanelProps) {
  const [showMoreTemplates, setShowMoreTemplates] = useState(false);
  const visibleTemplates = showMoreTemplates ? templates : templates.slice(0, 4);
  return (
    <section className="starter-panel" aria-label="Start a notebook">
      <div className="starter-head">
        <span className="eyebrow">START</span>
        <p>Open a notebook, or start from a small template.</p>
      </div>
      {showRecents && recentDocs.length > 0 && (
        <div className="starter-recents starter-recents-first">
          <span className="eyebrow">RECENT</span>
          <div className="starter-recent-list">
            {recentDocs.slice(0, 5).map((entry) => (
              <button
                key={entry.path}
                type="button"
                className="starter-recent"
                title={entry.path}
                onClick={() => onOpenRecent(entry)}
              >
                <History size={12} />
                <span>{entry.title}</span>
                <small>{baseName(entry.path)}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="starter-actions">
        <button type="button" onClick={onOpenDocument}>
          <FileUp size={13} /> Open a .tau file
        </button>
        <button type="button" onClick={onAddCell}>
          <Plus size={13} /> Add a cell
        </button>
        <button type="button" onClick={onOpenCommandPalette}>
          <Command size={13} /> Command palette <kbd>⌘K</kbd>
        </button>
        <button type="button" onClick={onLoadExample}>
          <BookOpen size={13} /> Example notebook
        </button>
      </div>
      <div className="starter-grid">
        {visibleTemplates.map((template) => (
          <button
            key={template.id}
            type="button"
            className="starter-card"
            onClick={() => onApplyTemplate(template)}
          >
            <span className={`kind-icon ${template.kind}`}>
              <CellIcon kind={template.kind} size={15} />
            </span>
            <span className="starter-text">
              <b>{template.title}</b>
              <small>{template.description}</small>
            </span>
          </button>
        ))}
      </div>
      {templates.length > 4 && (
        <button
          type="button"
          className="starter-more"
          onClick={() => setShowMoreTemplates((v) => !v)}
        >
          {showMoreTemplates ? 'Show fewer templates' : `More templates (${templates.length - 4})`}
        </button>
      )}
      <div className="starter-runtimes">
        <span className="eyebrow">RUNTIMES</span>
        <div className="starter-runtime-list">
          {runtimes.map(({ label, available, tab }) => (
            <button
              key={label}
              type="button"
              className={available ? 'on' : ''}
              onClick={() => onOpenSettings(tab)}
              title={
                available
                  ? `${label} detected`
                  : `${label} not detected · open settings to set a path`
              }
            >
              <i className={available ? 'dot green' : 'dot'} /> {label}
            </button>
          ))}
        </div>
        <small>Detected automatically. Set custom executable paths in Settings.</small>
      </div>
    </section>
  );
}
