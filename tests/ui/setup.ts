import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom does not implement scrolling; the palette calls it for keyboard navigation.
Element.prototype.scrollIntoView = vi.fn();

// jsdom does not implement matchMedia; the theme loader queries it.
if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// jsdom does not implement object URLs; rich HTML output uses them for iframes.
if (typeof URL.createObjectURL !== 'function') {
  URL.createObjectURL = () => 'blob:tau-test';
  URL.revokeObjectURL = () => {};
}

// Testing Library only auto-cleans when globals are enabled.
afterEach(cleanup);
