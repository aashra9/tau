/** Every localStorage key Tau writes, in one place so features cannot drift apart. */
export const STORAGE_KEYS = {
  draft: 'tau.draft.v1',
  runtimeSettings: 'tau.runtime-settings.v1',
  theme: 'tau.theme',
  sidebarCollapsed: 'tau.sidebar-collapsed',
  sidebarWidth: 'tau.sidebar-width',
  density: 'tau.density',
  readingMode: 'tau.reading-mode',
  collapsedCells: 'tau.collapsed-cells',
  defaultCellLayout: 'tau.default-cell-layout',
  outputWrap: 'tau.output-wrap',
  recentCommands: 'tau.recent-commands',
  recentDocuments: 'tau.recent-documents.v1',
  firstRunHint: 'tau.first-run-hint-dismissed',
  autoSave: 'tau.auto-save',
  lastCellKind: 'tau.last-cell-kind',
  editorFontSize: 'tau.editor-font-size',
} as const;
