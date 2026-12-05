import type { CellKind } from '../types';

/** A first-run starting point shown when the notebook is empty. */
export interface StarterTemplate {
  id: string;
  title: string;
  description: string;
  kind: CellKind;
  source: string;
}

export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
  {
    id: 'proof',
    title: 'Proof sketch',
    description: 'State a theorem and close the goal in Lean.',
    kind: 'lean',
    source: 'theorem add_zero (n : ℕ) : n + 0 = n := by\n  simp',
  },
  {
    id: 'calculation',
    title: 'Calculation',
    description: 'Explore a concrete example in SageMath.',
    kind: 'sage',
    source: '# Try a small computation\nfor n in range(1, 6):\n    print(n, "squared is", n^2)',
  },
  {
    id: 'script',
    title: 'Script',
    description: 'Start a small Python program.',
    kind: 'python',
    source:
      'def main() -> None:\n    values = [k * k for k in range(5)]\n    print(values)\n\n\nif __name__ == "__main__":\n    main()',
  },
  {
    id: 'notes',
    title: 'Notes',
    description: 'Write prose, lists, and inline math.',
    kind: 'markdown',
    source:
      '## Notes\n\nStart writing here. Inline math such as $e^{i\\pi} + 1 = 0$ renders in the preview.',
  },
];
