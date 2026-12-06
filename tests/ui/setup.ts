import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom does not implement scrolling; the palette calls it for keyboard navigation.
Element.prototype.scrollIntoView = vi.fn();

// jsdom does not implement object URLs; rich HTML output uses them for iframes.
if (typeof URL.createObjectURL !== 'function') {
  URL.createObjectURL = () => 'blob:tau-test';
  URL.revokeObjectURL = () => {};
}

// Testing Library only auto-cleans when globals are enabled.
afterEach(cleanup);
