import type { CellKind, RuntimeSettings } from '../types';

/** One runtime's detection state, shown in the sidebar and starter panel. */
export interface RuntimeBadge {
  label: string;
  available: boolean;
  /** Settings tab opened when the badge is clicked. */
  tab: CellKind | 'latex';
}

/** Settings keys that hold an executable for a runnable runtime. */
export type RuntimeExecutableSetting =
  | 'sagePath'
  | 'pythonPath'
  | 'macaulay2Path'
  | 'polymakePath'
  | 'juliaPath'
  | 'z3Path'
  | 'leanPath'
  | 'dafnyPath'
  | 'iverilogPath';

/** One runnable cell type and everything the UI needs to know about it. */
export interface RuntimeDescriptor {
  kind: CellKind;
  /** Name shown in menus and the cell picker. */
  label: string;
  /** Subtitle above the source editor. */
  editorLabel: string;
  /** Seed text for a newly created cell. */
  defaultSource: string;
  /** Settings key holding the executable path. */
  executableSetting: RuntimeExecutableSetting;
  /** Executable used when the setting is unset. */
  executableDefault: string;
  /** Backend session name used by per-runtime restarts. */
  session?: string;
  /** Backend IPC command that runs this runtime. */
  command: string;
  /**
   * How earlier successful cells are supplied as context. `script` prepends
   * plain top-level code (Dafny/Verilog); `lean` hoists imports. Omit for
   * runtimes that keep their own persistent session.
   */
  context?: 'script' | 'lean';
  /** Whether the backend command accepts a `showValues` flag. */
  showValues?: boolean;
  /** `ToolStatus` flag that reports whether this runtime is installed. */
  tool:
    | 'sage'
    | 'python'
    | 'macaulay2'
    | 'polymake'
    | 'oscar'
    | 'z3'
    | 'lean'
    | 'dafny'
    | 'verilog';
  /** Shared-context group for stale markers (Python and Sage share one). */
  staleGroup: string;
  /** Markdown export fence language and metadata label. */
  fence: string;
  meta: string;
  /** Cell picker description and search keywords. */
  description: string;
  keywords: string;
  /** Label above the executable field in Settings. */
  settingsLabel: string;
  /** Placeholder for the executable field. */
  settingsPlaceholder: string;
  /** Label in the runtime detection list. */
  toolLabel: string;
  /** Short explanation shown on the runtime's settings tab. */
  settingsHint: string;
}

/** Every executable cell type, in the order shown in the UI. */
export const RUNTIMES: readonly RuntimeDescriptor[] = [
  {
    kind: 'sage',
    label: 'SageMath',
    editorLabel: 'SageMath · Python',
    defaultSource: 'print(2 + 2)',
    executableSetting: 'sagePath',
    executableDefault: 'sage',
    session: 'sage',
    command: 'run_sage',
    tool: 'sage',
    staleGroup: 'code',
    fence: 'python',
    meta: 'SageMath',
    description: 'Run SageMath locally',
    keywords: 'sage math python',
    settingsLabel: 'SageMath executable',
    settingsPlaceholder: '/opt/homebrew/bin/sage',
    toolLabel: 'SageMath',
    settingsHint:
      'Runs SageMath cells in a persistent session. Leave the default to use your PATH, or set the full executable path.',
  },
  {
    kind: 'python',
    label: 'Python',
    editorLabel: 'Python 3',
    defaultSource: 'from fractions import Fraction\n\nprint(Fraction(1, 2) + Fraction(1, 3))',
    executableSetting: 'pythonPath',
    executableDefault: 'python3',
    session: 'python',
    command: 'run_python',
    tool: 'python',
    staleGroup: 'code',
    fence: 'python',
    meta: 'Python',
    description: 'Run Python 3 locally',
    keywords: 'py code',
    settingsLabel: 'Python executable',
    settingsPlaceholder: 'python3',
    toolLabel: 'Python',
    settingsHint:
      'Runs Python cells in a persistent session. Leave the default to use your PATH, or set the full executable path.',
  },
  {
    kind: 'macaulay2',
    label: 'Macaulay2',
    editorLabel: 'Macaulay2',
    defaultSource: 'R = QQ[x,y]\nI = ideal(x^2 - y, y^3)\n<< "Ideal: " << I << endl',
    executableSetting: 'macaulay2Path',
    executableDefault: 'M2',
    session: 'macaulay2',
    command: 'run_macaulay2',
    showValues: true,
    tool: 'macaulay2',
    staleGroup: 'macaulay2',
    fence: 'macaulay2',
    meta: 'Macaulay2',
    description: 'Run Macaulay2 locally',
    keywords: 'm2 algebra ideal groebner',
    settingsLabel: 'Macaulay2 executable',
    settingsPlaceholder: '/opt/homebrew/bin/M2',
    toolLabel: 'Macaulay2',
    settingsHint:
      'Runs Macaulay2 cells in a persistent session. Leave the default to use your PATH, or set the full executable path.',
  },
  {
    kind: 'polymake',
    label: 'Polymake',
    editorLabel: 'Polymake',
    defaultSource: 'use application "polytope";\n$c = cube(3);\nprint $c->FACETS;',
    executableSetting: 'polymakePath',
    executableDefault: 'polymake',
    session: 'polymake',
    command: 'run_polymake',
    tool: 'polymake',
    staleGroup: 'polymake',
    fence: 'polymake',
    meta: 'Polymake',
    description: 'Run Polymake locally',
    keywords: 'polytope combinatorics perl',
    settingsLabel: 'Polymake executable',
    settingsPlaceholder: '/opt/homebrew/bin/polymake',
    toolLabel: 'Polymake',
    settingsHint:
      'Runs Polymake cells in a persistent session. Leave the default to use your PATH, or set the full executable path.',
  },
  {
    kind: 'oscar',
    label: 'Oscar',
    editorLabel: 'Oscar · Julia',
    defaultSource:
      'using Oscar\nR, (x, y) = polynomial_ring(QQ, ["x", "y"])\nf = x^2 - y\ng = x * y\nprintln("gcd = ", gcd(f, g))',
    executableSetting: 'juliaPath',
    executableDefault: 'julia',
    session: 'julia',
    command: 'run_oscar',
    showValues: true,
    tool: 'oscar',
    staleGroup: 'oscar',
    fence: 'julia',
    meta: 'Oscar',
    description: 'Run Oscar (Julia) locally',
    keywords: 'julia cas algebra',
    settingsLabel: 'Julia (Oscar) executable',
    settingsPlaceholder: '/opt/homebrew/bin/julia',
    toolLabel: 'Oscar (Julia)',
    settingsHint:
      'Oscar runs on Julia. Point this at the Julia executable with the Oscar package installed.',
  },
  {
    kind: 'z3',
    label: 'Z3',
    editorLabel: 'Z3 · SMT-LIB2',
    defaultSource:
      '(declare-const x Int)\n(declare-const y Int)\n(assert (= (+ x y) 10))\n(assert (> x y))\n(check-sat)\n(get-model)',
    executableSetting: 'z3Path',
    executableDefault: 'z3',
    session: 'z3',
    command: 'run_z3',
    tool: 'z3',
    staleGroup: 'z3',
    fence: 'smt2',
    meta: 'Z3',
    description: 'Solve SMT-LIB2 with Z3 locally',
    keywords: 'smt solver theorem prover',
    settingsLabel: 'Z3 executable',
    settingsPlaceholder: '/opt/homebrew/bin/z3',
    toolLabel: 'Z3',
    settingsHint:
      'Runs Z3 cells in a persistent SMT-LIB2 solver session. Leave the default to use your PATH, or set the full executable path.',
  },
  {
    kind: 'lean',
    label: 'Lean 4',
    editorLabel: 'Lean 4',
    defaultSource: 'example (n : Nat) : n + 0 = n := rfl',
    executableSetting: 'leanPath',
    executableDefault: 'lean',
    session: 'lean',
    command: 'run_lean',
    context: 'lean',
    tool: 'lean',
    staleGroup: 'lean',
    fence: 'lean',
    meta: 'Lean 4',
    description: 'Check Lean 4 proofs locally',
    keywords: 'proof theorem',
    settingsLabel: 'Lean executable',
    settingsPlaceholder: '/Users/you/.elan/bin/lean',
    toolLabel: 'Lean',
    settingsHint:
      'Lean runs through a language server. Set a Lake project below when your proofs import Mathlib.',
  },
  {
    kind: 'dafny',
    label: 'Dafny',
    editorLabel: 'Dafny',
    defaultSource:
      'method Abs(x: int) returns (y: int)\n  ensures y >= 0\n  ensures x < 0 ==> y == -x\n  ensures x >= 0 ==> y == x\n{\n  if x < 0 { y := -x; } else { y := x; }\n}',
    executableSetting: 'dafnyPath',
    executableDefault: 'dafny',
    tool: 'dafny',
    command: 'run_dafny',
    context: 'script',
    staleGroup: 'dafny',
    fence: 'dafny',
    meta: 'Dafny',
    description: 'Verify Dafny programs locally',
    keywords: 'verification formal proof',
    settingsLabel: 'Dafny executable',
    settingsPlaceholder: '/opt/homebrew/bin/dafny',
    toolLabel: 'Dafny',
    settingsHint:
      'Each run verifies the cell as a fresh Dafny program, with earlier successful cells as context.',
  },
  {
    kind: 'verilog',
    label: 'Verilog',
    editorLabel: 'Verilog · Icarus',
    defaultSource:
      'module half_adder;\n  reg a, b;\n  wire sum = a ^ b;\n  wire carry = a & b;\n\n  task check(input x, input y);\n    begin\n      a = x; b = y; #1;\n      $display("%b + %b = %b, carry %b", a, b, sum, carry);\n    end\n  endtask\n\n  initial begin\n    check(0, 0);\n    check(0, 1);\n    check(1, 0);\n    check(1, 1);\n    $finish;\n  end\nendmodule',
    executableSetting: 'iverilogPath',
    executableDefault: 'iverilog',
    tool: 'verilog',
    command: 'run_verilog',
    context: 'script',
    staleGroup: 'verilog',
    fence: 'verilog',
    meta: 'Verilog',
    description: 'Simulate Verilog locally (Icarus Verilog)',
    keywords: 'hdl hardware circuit simulation icarus systemverilog',
    settingsLabel: 'Icarus Verilog executable',
    settingsPlaceholder: '/opt/homebrew/bin/iverilog',
    toolLabel: 'Verilog (Icarus)',
    settingsHint:
      'Compiles with Icarus Verilog and simulates with vvp, which ships in the same directory.',
  },
];

const BY_KIND: Readonly<Partial<Record<CellKind, RuntimeDescriptor>>> = Object.fromEntries(
  RUNTIMES.map((runtime) => [runtime.kind, runtime]),
);

export function runtimeFor(kind: CellKind): RuntimeDescriptor | undefined {
  return BY_KIND[kind];
}

/** Executable defaults, spread into `DEFAULT_SETTINGS`. */
export const RUNTIME_EXECUTABLE_DEFAULTS: Readonly<
  Pick<RuntimeSettings, RuntimeExecutableSetting>
> = Object.fromEntries(
  RUNTIMES.map((runtime) => [runtime.executableSetting, runtime.executableDefault]),
) as Pick<RuntimeSettings, RuntimeExecutableSetting>;
