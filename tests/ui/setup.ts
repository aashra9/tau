import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom does not implement scrolling; the palette calls it for keyboard navigation.
Element.prototype.scrollIntoView = vi.fn();

// Testing Library only auto-cleans when globals are enabled.
afterEach(cleanup);
