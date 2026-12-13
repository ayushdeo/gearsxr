// Structural facts about a chapter, computed from geometry rather than asked
// of a language model: the bond graph around the event before and after it,
// and a reaction category from fixed rules. Small local models scored 5-33%
// on categories when asked to infer them from raw bond lists, while the rules
// below are the same ones the Transition1x answer key uses
// (tools/benchmark/t1x_to_benchmark.py), so the model is left to name and
// explain events, which is where it adds value. Two categories are for
// solids and have no counterpart in that gas-phase key: coordination-change
// (an ion such as Ca gains or loses neighbors) and bridge-change (a bond to
// an oxygen linking two network formers such as Si breaks or forms). They are
// checked before ring-change, because in a fully bonded crystal almost any
// bond change alters a ring count. "transient" (bonds that break and re-form
// within one event, so nothing changes in the end) comes first of all; the
// key has no such category because it compares only the end points.

import type { CoordinationContext } from "./chapterClaims";
import { computeBonds, isIonicCation } from "./bonds";
import { separation } from "./cell";
import type { BondPair } from "./chapterDetect";
import type { Trajectory } from "./xyzParser";

export const CHAPTER_CATEGORIES = [
  "transient",
  "h2-elimination",
  "proton-transfer",
  "coordination-change",
  "bridge-change",
  "ring-change",
  "bond-formation",
  "bond-cleavage",
  "ligand-exchange",
  "other",
] as const;

export type ChapterCategory = (typeof CHAPTER_CATEGORIES)[number];

/** Atoms that build oxide networks by sharing bridging oxygens (silicates, aluminosilicates, borates, phosphates). */
const NETWORK_FORMERS = new Set(["Si", "Al", "B", "P", "Ge"]);

/** Radius (Å) around event atoms used for local graphs; covers rings up to ~8 atoms. */
const LOCAL_RADIUS = 6;

export interface LocalGraph {
  /** Global atom indices in the neighborhood (fixed from the "before" frame). */
  atoms: number[];
  before: BondPair[];
  after: BondPair[];
}

export interface ChapterGeometry {
  startFrame: number;
  endFrame: number;
  atoms: number[];
  formed: BondPair[];
  broken: BondPair[];
}

function symbolAt(trajectory: Trajectory, frame: number, atom: number) {
  return trajectory.frameSymbols[frame * trajectory.numAtoms + atom] ?? trajectory.symbols[atom] ?? "X";
}

/** Frames bracketing the event: the last frame before it and one where it has settled. */
export function bracketFrames(trajectory: Trajectory, event: ChapterGeometry, settleFrames: number) {
  return {
    before: Math.max(event.startFrame - 1, 0),
    after: Math.min(event.endFrame + Math.max(settleFrames - 1, 0), trajectory.numFrames - 1),
  };
}

/**
 * Bonds among a few nearby atoms in one frame. Positions are taken relative
 * to `center` at their minimum image, so a neighborhood split by a periodic
 * cell wall is reassembled before bonding (the radius is far below any cell
 * size, so no cell is needed afterwards).
 */
function bondsAmong(trajectory: Trajectory, frame: number, atoms: number[], center: number): BondPair[] {
  const sub = new Float32Array(atoms.length * 3);
  atoms.forEach((atom, i) => {
    const [x, y, z] = separation(trajectory, frame, center, atom);
    sub[i * 3] = x;
    sub[i * 3 + 1] = y;
    sub[i * 3 + 2] = z;
  });
  const symbols = atoms.map((atom) => symbolAt(trajectory, frame, atom));
  return computeBonds(sub, 0, atoms.length, symbols).map(({ a, b }): BondPair => [atoms[a], atoms[b]]);
}

export function localGraph(trajectory: Trajectory, event: ChapterGeometry, settleFrames: number): LocalGraph {
  const { before, after } = bracketFrames(trajectory, event, settleFrames);
  const limitSq = LOCAL_RADIUS * LOCAL_RADIUS;
  const atoms: number[] = [];
  for (let i = 0; i < trajectory.numAtoms; i++) {
    const near = event.atoms.some((c) => {
      const [dx, dy, dz] = separation(trajectory, before, c, i);
      return dx * dx + dy * dy + dz * dz <= limitSq;
    });
    if (near) atoms.push(i);
  }
  const center = event.atoms[0];
  return {
    atoms,
    before: bondsAmong(trajectory, before, atoms, center),
    after: bondsAmong(trajectory, after, atoms, center),
  };
}

/** Independent ring count of a graph: edges - vertices + connected components. */
function cyclomatic(atoms: number[], bonds: BondPair[]): number {
  const parent = new Map(atoms.map((a) => [a, a]));
  const find = (x: number): number => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x)!;
    }
    return x;
  };
  for (const [a, b] of bonds) parent.set(find(a), find(b));
  const components = new Set(atoms.map(find)).size;
  return bonds.length - atoms.length + components;
}

/** Category rules, in priority order; mirrors categorize() in t1x_to_benchmark.py. */
export function classifyChapter(
  trajectory: Trajectory,
  event: ChapterGeometry,
  graph: LocalGraph,
): ChapterCategory {
  const { formed, broken } = event;
  const symbol = (atom: number) => symbolAt(trajectory, event.startFrame, atom);
  const brokenAtoms = new Set(broken.flat());

  // Every bond that broke also re-formed (or the reverse): nothing changed in
  // the end. Usually vibration across the cutoff rather than chemistry.
  const key = ([a, b]: BondPair) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const brokenKeys = new Set(broken.map(key));
  if (formed.length && formed.length === broken.length && formed.every((p) => brokenKeys.has(key(p)))) return "transient";

  // Two H atoms leave their partners and bond to each other.
  if (formed.some(([a, b]) => symbol(a) === "H" && symbol(b) === "H" && brokenAtoms.has(a) && brokenAtoms.has(b))) {
    return "h2-elimination";
  }
  for (const [a, b] of broken) {
    for (const h of [a, b]) {
      if (symbol(h) !== "H") continue;
      const donor = h === a ? b : a;
      if (formed.some(([c, d]) => (c === h || d === h) && (c === h ? d : c) !== donor)) return "proton-transfer";
    }
  }
  const changed = [...formed, ...broken];
  if (changed.length && changed.every(([a, b]) => isIonicCation(symbol(a)) || isIonicCation(symbol(b)))) {
    return "coordination-change";
  }
  // A former-O bond where the O links two formers: before the bond breaks, or once it has formed.
  const bridges = (pairs: BondPair[], bonds: BondPair[]) =>
    pairs.some(([a, b]) => {
      const former = NETWORK_FORMERS.has(symbol(a)) ? a : NETWORK_FORMERS.has(symbol(b)) ? b : null;
      const oxygen = former === a ? b : a;
      if (former === null || symbol(oxygen) !== "O") return false;
      return bonds.filter(([c, d]) => (c === oxygen || d === oxygen) && NETWORK_FORMERS.has(symbol(c === oxygen ? d : c))).length >= 2;
    });
  if (bridges(broken, graph.before) || bridges(formed, graph.after)) return "bridge-change";
  if (cyclomatic(graph.atoms, graph.before) !== cyclomatic(graph.atoms, graph.after)) return "ring-change";
  if (formed.length && !broken.length) return "bond-formation";
  if (broken.length && !formed.length) return "bond-cleavage";
  if (formed.some(([a, b]) => brokenAtoms.has(a) || brokenAtoms.has(b))) return "ligand-exchange";
  return "other";
}

/** Bonded neighbors of each event atom before and after, as names like "C3". */
export function neighborContext(trajectory: Trajectory, event: ChapterGeometry, graph: LocalGraph) {
  const name = (atom: number) => `${symbolAt(trajectory, event.startFrame, atom)}${atom}`;
  const neighbors = (bonds: BondPair[], atom: number) =>
    bonds.filter(([a, b]) => a === atom || b === atom).map(([a, b]) => name(a === atom ? b : a)).sort();
  return event.atoms.map((atom) => ({
    atom: name(atom),
    bonded_before: neighbors(graph.before, atom),
    bonded_after: neighbors(graph.after, atom),
  }));
}

/** What the claim checker needs to test coordination claims about this event. */
export function claimContext(trajectory: Trajectory, event: ChapterGeometry, graph: LocalGraph): CoordinationContext {
  const frame = event.startFrame;
  return {
    symbol: (atom) => symbolAt(trajectory, frame, atom),
    ligand: (atom, when) => ligandKind(trajectory, frame, atom, when === "before" ? graph.before : graph.after),
    neighborsBefore: (atom) => graph.before.filter(([a, b]) => a === atom || b === atom).length,
  };
}

/** What a neighbor is in a bond graph: water (O with 2 H), hydroxyl (1 H), framework O, or its element. */
function ligandKind(trajectory: Trajectory, frame: number, atom: number, bonds: BondPair[]): string {
  if (symbolAt(trajectory, frame, atom) !== "O") return symbolAt(trajectory, frame, atom);
  const hydrogens = bonds.filter(
    ([a, b]) => (a === atom || b === atom) && symbolAt(trajectory, frame, a === atom ? b : a) === "H",
  ).length;
  return hydrogens >= 2 ? "water" : hydrogens === 1 ? "hydroxyl" : "framework O";
}

/** "5 O (2 water, 3 framework O)" or "1 water O". */
function ligandSummary(kinds: string[]): string {
  const counts = new Map<string, number>();
  for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
  const oxygens = kinds.filter((k) => k === "water" || k === "hydroxyl" || k === "framework O").length;
  const order = (k: string) => ["water", "hydroxyl", "framework O"].indexOf(k) >>> 0; // unknown kinds last
  const parts = [...counts].sort((x, y) => order(x[0]) - order(y[0]) || x[0].localeCompare(y[0])).map(([kind, n]) => `${n} ${kind}`);
  if (oxygens === kinds.length && counts.size > 1) return `${kinds.length} O (${parts.join(", ")})`;
  return parts.join(", ");
}

/**
 * Detector name for a coordination change, per ion: neighbor counts before
 * and after, and what it lost and gained, e.g.
 * "Ca59 goes from 7 to 3 neighbors: loses 5 O (2 water, 3 framework O), gains 1 water".
 */
export function coordinationLabel(trajectory: Trajectory, event: ChapterGeometry, graph: LocalGraph): string {
  const frame = event.startFrame;
  const ions = event.atoms.filter((atom) => isIonicCation(symbolAt(trajectory, event.startFrame, atom)));
  const partner = ([a, b]: BondPair, ion: number) => (a === ion ? b : b === ion ? a : null);
  const count = (bonds: BondPair[], ion: number) => bonds.filter(([a, b]) => a === ion || b === ion).length;
  return ions
    .map((ion) => {
      const lost = event.broken.map((p) => partner(p, ion)).filter((x): x is number => x !== null);
      const gained = event.formed.map((p) => partner(p, ion)).filter((x): x is number => x !== null);
      const changes = [
        lost.length ? `loses ${ligandSummary(lost.map((o) => ligandKind(trajectory, frame, o, graph.before)))}` : "",
        gained.length ? `gains ${ligandSummary(gained.map((o) => ligandKind(trajectory, frame, o, graph.after)))}` : "",
      ].filter(Boolean);
      const name = `${symbolAt(trajectory, event.startFrame, ion)}${ion}`;
      // Counted from this event's own changes, so the numbers add up even if
      // other bonds of the ion flicker in the meantime.
      const before = count(graph.before, ion);
      return `${name} goes from ${before} to ${before - lost.length + gained.length} neighbors: ${changes.join(", ")}`;
    })
    .join("; ");
}
