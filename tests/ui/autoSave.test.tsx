import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutoSave } from '../../src/hooks/useAutoSave';
import { writeDocumentText } from '../../src/lib/documentIO';
import type { TauDocument } from '../../src/types';

vi.mock('../../src/lib/documentIO', () => ({
  writeDocumentText: vi.fn(),
  isDiskConflict: (error: unknown) => String(error).includes('changed on disk'),
}));

const document: TauDocument = { format: 'tau', version: 1, title: 't', cells: [] };

function options(overrides: Partial<Parameters<typeof useAutoSave>[0]> = {}) {
  return {
    enabled: true,
    available: true,
    path: '/tmp/note.tau',
    dirty: true,
    busy: false,
    document,
    onSaved: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  };
}

describe('useAutoSave', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(writeDocumentText).mockReset();
  });

  it('writes after the debounce and reports the save', async () => {
    vi.mocked(writeDocumentText).mockResolvedValue(undefined);
    const props = options();
    renderHook(() => useAutoSave(props));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(writeDocumentText).toHaveBeenCalledTimes(1);
    expect(writeDocumentText).toHaveBeenCalledWith('/tmp/note.tau', expect.any(String), {
      guard: true,
    });
    expect(props.onSaved).toHaveBeenCalledTimes(1);
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('does not write while the document is busy or clean', async () => {
    vi.mocked(writeDocumentText).mockResolvedValue(undefined);
    renderHook(() => useAutoSave(options({ busy: true })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(writeDocumentText).not.toHaveBeenCalled();
  });

  it('stops retrying after a disk conflict instead of hammering the guard', async () => {
    vi.mocked(writeDocumentText).mockRejectedValue(
      new Error('This notebook changed on disk since it was last read or saved.'),
    );
    const props = options();
    const { rerender } = renderHook((current) => useAutoSave(current), {
      initialProps: props,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(writeDocumentText).toHaveBeenCalledTimes(1);
    expect(props.onError).toHaveBeenCalledTimes(1);

    // A later edit must not retry the same unwinnable write.
    rerender({ ...props, document: { ...document, title: 'edited' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(writeDocumentText).toHaveBeenCalledTimes(1);
  });
});
