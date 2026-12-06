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
    source: 'theorem add_zero (n : Nat) : n + 0 = n := rfl',
  },
  {
    id: 'calculation',
    title: 'Calculation',
    description: 'Explore a concrete example in SageMath.',
    kind: 'sage',
    source: '# Try a small computation\nfor n in range(1, 6):\n    print(n, "squared is", n^2)',
  },
  {
    id: 'ideal',
    title: 'Ideal',
    description: 'Compute a Gröbner basis in Macaulay2.',
    kind: 'macaulay2',
    source: 'R = QQ[x,y]\nI = ideal(x^2 - y, y^3)\ngens gb I',
  },
  {
    id: 'polytope',
    title: 'Polytope',
    description: 'Inspect a cube in Polymake.',
    kind: 'polymake',
    source: '$c = cube(3);\nprint $c->F_VECTOR;',
  },
  {
    id: 'oscar',
    title: 'Oscar',
    description: 'Work with polynomials in Oscar.',
    kind: 'oscar',
    source:
      'using Oscar\nR, (x, y) = polynomial_ring(QQ, ["x", "y"])\nprintln("gcd = ", gcd(x^2 - y, x * y))',
  },
  {
    id: 'smt',
    title: 'SMT solver',
    description: 'Solve integer constraints with Z3.',
    kind: 'z3',
    source:
      '(declare-const x Int)\n(assert (> x 3))\n(assert (< x 6))\n(check-sat)\n(get-model)',
  },
  {
    id: 'dafny',
    title: 'Verified method',
    description: 'Prove a method contract with Dafny.',
    kind: 'dafny',
    source:
      'method Inc(x: int) returns (y: int)\n  ensures y == x + 1\n{\n  y := x + 1;\n}',
  },
  {
    id: 'verilog',
    title: 'Hardware simulation',
    description: 'Simulate a small Verilog module with Icarus.',
    kind: 'verilog',
    source:
      'module adder;\n  reg a, b;\n  wire sum = a ^ b;\n  wire carry = a & b;\n\n  initial begin\n    {a, b} = 2\'b00; #1 $display("%b + %b = %b, carry %b", a, b, sum, carry);\n    {a, b} = 2\'b01; #1 $display("%b + %b = %b, carry %b", a, b, sum, carry);\n    {a, b} = 2\'b10; #1 $display("%b + %b = %b, carry %b", a, b, sum, carry);\n    {a, b} = 2\'b11; #1 $display("%b + %b = %b, carry %b", a, b, sum, carry);\n    $finish;\n  end\nendmodule',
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
