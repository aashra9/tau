import {
  AlignLeft,
  Atom,
  BookOpen,
  CheckCircle2,
  Code2,
  Hexagon,
  Scale,
  Shapes,
  ShieldCheck,
  Sigma,
  Terminal,
  Waves,
} from 'lucide-react';
import type { CellKind } from '../types';

export function CellIcon({ kind, size = 15 }: { kind: CellKind; size?: number }) {
  if (kind === 'text') return <AlignLeft size={size} />;
  if (kind === 'latex') return <Sigma size={size} />;
  if (kind === 'sage') return <Terminal size={size} />;
  if (kind === 'python') return <Code2 size={size} />;
  if (kind === 'macaulay2') return <Shapes size={size} />;
  if (kind === 'polymake') return <Hexagon size={size} />;
  if (kind === 'oscar') return <Atom size={size} />;
  if (kind === 'z3') return <Scale size={size} />;
  if (kind === 'lean') return <CheckCircle2 size={size} />;
  if (kind === 'dafny') return <ShieldCheck size={size} />;
  if (kind === 'verilog') return <Waves size={size} />;
  return <BookOpen size={size} />;
}
