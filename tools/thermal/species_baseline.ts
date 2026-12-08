// Baseline on the thermal run (roadmap milestone 1.6): LAMMPS fix reaxff/species
// against Chapters on the same trajectory, with a reason for every difference.
//
//   npx tsx tools/thermal/species_baseline.ts <work dir> <out dir> [--dump tobermorite-300K.dump]
//
// <work dir> holds what run_tobermorite.py and rerun_bonds.py write: the dump,
// species.out (fix reaxff/species counts per frame) and reaxff-bonds.txt (ReaxFF's
// own bonds per frame, bond order >= 0.3, the cutoff fix reaxff/species uses).
//
// Both tools define a molecule as a connected group of bonded atoms. They differ in
// what a bond is: ReaxFF uses its bond order, Chapters uses distance rules per
// element pair (src/bonds.ts). A species change is a bond that joins two molecules
// or splits one. The script:
//   1. rebuilds fix reaxff/species' counts from reaxff-bonds.txt (a check that the
//      per-atom bonds are the ones fix reaxff/species used),
//   2. counts species changes in both bond graphs, frame to frame and lasting at
//      least as long as Chapters' persistence rule,
//   3. matches every lasting ReaxFF species change to a Chapters event on the same
//      atom pair, or gives the reason there is none, and does the reverse for every
//      Chapters event.
// Writes <out dir>/report.md and report.json.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { bondCutoff, computeBonds } from "../../src/bonds";
import { frameCell, pairDistance } from "../../src/cell";
import { DEFAULT_DETECT_OPTIONS, detectBondEvents } from "../../src/chapterDetect";
import { parseLammpsDump } from "../../src/lammpsDump";
import type { Trajectory } from "../../src/xyzParser";

const PERSIST = DEFAULT_DETECT_OPTIONS.minPersistFrames;

/** Formula with elements in alphabetical order, e.g. Ca32H16O136Si48, so both tools compare. */
export function canonicalFormula(counts: Map<string, number>): string {
  return [...counts.keys()].sort().map((e) => `${e}${counts.get(e)! > 1 ? counts.get(e) : ""}`).join("");
}

export function parseFormula(formula: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [, el, n] of formula.matchAll(/([A-Z][a-z]?)(\d*)/g)) counts.set(el, (counts.get(el) ?? 0) + (n ? Number(n) : 1));
  return counts;
}

/** fix reaxff/species output: step -> "formula:count" sorted, joined by spaces. */
export function readSpeciesOut(text: string): Map<number, string> {
  const out = new Map<number, string>();
  let names: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("#")) {
      names = line.replace(/^#\s*/, "").split(/\s+/).slice(3);
      continue;
    }
    const v = line.trim().split(/\s+/);
    if (v.length < 3) continue;
    const parts = names.map((name, k) => `${canonicalFormula(parseFormula(name))}:${v[3 + k]}`);
    out.set(Number(v[0]), parts.sort().join(" "));
  }
  return out;
}

const lastingOursList = (list: SpeciesChange[]) => list.filter((c) => c.lasting);

type Change = { frame: number; key: number; added: boolean };

/** Bond graph over all frames as the frame-0 bonds plus a list of changes. */
interface BondHistory {
  initial: Set<number>;
  changes: Change[];
}

/** reaxff-bonds.txt (ids 1-based) as a history over atom indices (0-based). */
export function readReaxffBonds(text: string, numAtoms: number): { history: BondHistory; steps: number[] } {
  const history: BondHistory = { initial: new Set(), changes: [] };
  const steps: number[] = [];
  let frame = -1;
  for (const line of text.split("\n")) {
    if (line.startsWith("F ")) {
      frame++;
      steps.push(Number(line.split(" ")[2]));
      continue;
    }
    if (line[0] !== "+" && line[0] !== "-") continue;
    const v = line.split(" ");
    const key = (Number(v[1]) - 1) * numAtoms + (Number(v[2]) - 1);
    if (frame === 0) history.initial.add(key);
    else history.changes.push({ frame, key, added: line[0] === "+" });
  }
  return { history, steps };
}

function chaptersBonds(t: Trajectory): BondHistory {
  const n = t.numAtoms;
  const history: BondHistory = { initial: new Set(), changes: [] };
  let previous = new Set<number>();
  for (let f = 0; f < t.numFrames; f++) {
    const symbols = t.frameSymbols.slice(f * n, (f + 1) * n);
    const current = new Set(computeBonds(t.positions, f, n, symbols, frameCell(t, f)).map(({ a, b }) => Math.min(a, b) * n + Math.max(a, b)));
    if (f === 0) history.initial = current;
    else {
      for (const k of current) if (!previous.has(k)) history.changes.push({ frame: f, key: k, added: true });
      for (const k of previous) if (!current.has(k)) history.changes.push({ frame: f, key: k, added: false });
    }
    previous = current;
  }
  return history;
}

/**
 * Walks the history frame by frame. Calls `visit(frame, labels, changes)` with each
 * atom's molecule label (the smallest atom index in it) and that frame's changes.
 */
function walk(history: BondHistory, numAtoms: number, numFrames: number, visit: (frame: number, labels: Int32Array, changes: Change[]) => void) {
  const bonds = new Set(history.initial);
  let c = 0;
  for (let f = 0; f < numFrames; f++) {
    const changes: Change[] = [];
    while (c < history.changes.length && history.changes[c].frame === f) changes.push(history.changes[c++]);
    for (const ch of changes) (ch.added ? bonds.add(ch.key) : bonds.delete(ch.key));
    const parent = Int32Array.from({ length: numAtoms }, (_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    for (const k of bonds) {
      const a = find(Math.floor(k / numAtoms));
      const b = find(k % numAtoms);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
    const labels = new Int32Array(numAtoms);
    for (let i = 0; i < numAtoms; i++) labels[i] = find(i);
    visit(f, labels, changes);
  }
}

function speciesOf(labels: Int32Array, symbols: string[]): string {
  const members = new Map<number, Map<string, number>>();
  labels.forEach((root, i) => {
    const m = members.get(root) ?? members.set(root, new Map()).get(root)!;
    m.set(symbols[i], (m.get(symbols[i]) ?? 0) + 1);
  });
  const counts = new Map<string, number>();
  for (const m of members.values()) {
    const f = canonicalFormula(m);
    counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return [...counts].map(([f, n]) => `${f}:${n}`).sort().join(" ");
}

/** Frames at which each pair's bond appears or disappears, for state lookups. */
function pairTimeline(history: BondHistory) {
  const flips = new Map<number, number[]>();
  for (const c of history.changes) (flips.get(c.key) ?? flips.set(c.key, []).get(c.key)!).push(c.frame);
  return (key: number, frame: number): boolean => {
    let on = history.initial.has(key);
    for (const f of flips.get(key) ?? []) {
      if (f > frame) break;
      on = !on;
    }
    return on;
  };
}

interface SpeciesChange {
  frame: number;
  a: number;
  b: number;
  joins: boolean;
  lasting: boolean;
}

/** Bonds that join two molecules or split one, and whether the change is between two lasting states. */
function speciesChanges(history: BondHistory, t: Trajectory, symbols: string[], speciesPerFrame?: string[]): SpeciesChange[] {
  const n = t.numAtoms;
  const bonded = pairTimeline(history);
  const out: SpeciesChange[] = [];
  let previous: Int32Array | null = null;
  walk(history, n, t.numFrames, (frame, labels, changes) => {
    speciesPerFrame?.push(speciesOf(labels, symbols));
    for (const c of changes) {
      const a = Math.floor(c.key / n);
      const b = c.key % n;
      // A new bond joins molecules if they were apart before it; a lost bond splits one if they are apart after.
      const apart = c.added ? previous![a] !== previous![b] : labels[a] !== labels[b];
      if (!apart) continue;
      // Lasting: the old state held for PERSIST frames before, and the new one holds PERSIST frames.
      let lasting = frame - PERSIST >= 0 && frame + PERSIST - 1 < t.numFrames;
      for (let f = frame - PERSIST; lasting && f < frame + PERSIST; f++) if (bonded(c.key, f) !== (f >= frame ? c.added : !c.added)) lasting = false;
      out.push({ frame, a, b, joins: c.added, lasting });
    }
    previous = labels;
  });
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const dumpName = argv.includes("--dump") ? argv[argv.indexOf("--dump") + 1] : "tobermorite-300K.dump";
  const [work, outDir] = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--dump");
  if (!work || !outDir) {
    console.error("Usage: npx tsx tools/thermal/species_baseline.ts <work dir> <out dir> [--dump tobermorite-300K.dump]");
    process.exit(1);
  }
  const dumpPath = existsSync(join(work, dumpName)) ? join(work, dumpName) : join(work, `${dumpName}.gz`);
  const raw = readFileSync(dumpPath);
  const t = await parseLammpsDump(new Blob([dumpPath.endsWith(".gz") ? gunzipSync(raw) : raw]));
  const n = t.numAtoms;
  const symbols = t.frameSymbols.slice(0, n);
  const pairType = (a: number, b: number) => [symbols[a], symbols[b]].sort().join("–");
  const steps = t.comments.map((c) => Number(c.match(/Timestep=(\d+)/)![1]));
  const fsPerFrame = 10;
  const ps = ((t.numFrames - 1) * fsPerFrame) / 1000;

  // 1. ReaxFF's per-atom bonds rebuild fix reaxff/species' counts.
  const speciesOut = readSpeciesOut(readFileSync(join(work, "species.out"), "utf8"));
  const reax = readReaxffBonds(readFileSync(join(work, "reaxff-bonds.txt"), "utf8"), n);
  if (reax.steps.length !== t.numFrames || reax.steps.some((s, f) => s !== steps[f])) throw new Error("reaxff-bonds.txt and the dump have different frames");
  const reaxSpecies: string[] = [];
  const oursSpecies: string[] = [];
  const reaxChanges = speciesChanges(reax.history, t, symbols, reaxSpecies);
  const oursHistory = chaptersBonds(t);
  const oursChanges = speciesChanges(oursHistory, t, symbols, oursSpecies);
  const rebuilt = steps.filter((s, f) => speciesOut.get(s) === reaxSpecies[f]).length;
  const oursAgree = steps.filter((s, f) => speciesOut.get(s) === oursSpecies[f]).length;
  const speciesFrames = (list: string[]) => list.filter((s, f) => f > 0 && s !== list[f - 1]).length;
  const outFrames = steps.map((s) => speciesOut.get(s) ?? "");
  const offsetPath = join(work, "species-offset.json");
  const offset = existsSync(offsetPath) ? (JSON.parse(readFileSync(offsetPath, "utf8")) as { steps: number; offsets: Record<string, { agree: number; of: number }> }) : null;
  const mostCommon = (list: string[]) => {
    const c = new Map<string, number>();
    for (const s of list) c.set(s, (c.get(s) ?? 0) + 1);
    const [species, frames] = [...c].sort((a, b) => b[1] - a[1])[0];
    return { species: species.replace(/:(\d+)/g, " ×$1").replace(/ (?=[A-Z])/g, ", "), frames };
  };

  const events = detectBondEvents(t);
  const reaxBonded = pairTimeline(reax.history);
  const oursBonded = pairTimeline(oursHistory);
  const key = (a: number, b: number) => Math.min(a, b) * n + Math.max(a, b);

  // 2. Every lasting ReaxFF species change: a Chapters event on the same pair, or why not.
  const eventsByPair = new Map<number, { start: number; end: number; formed: boolean; index: number }[]>();
  events.forEach((e, index) => {
    for (const [list, formed] of [[e.formed, true], [e.broken, false]] as const) {
      for (const [a, b] of list) (eventsByPair.get(key(a, b)) ?? eventsByPair.set(key(a, b), []).get(key(a, b))!).push({ start: e.startFrame, end: e.endFrame, formed, index });
    }
  });
  const reaxReasons: Record<string, number> = {};
  const reaxReasonPairs: Record<string, Record<string, number>> = {};
  const reaxDistances: Record<string, number[]> = {};
  const matchedEvents = new Set<number>();
  const lastingReax = reaxChanges.filter((c) => c.lasting);
  for (const c of lastingReax) {
    const k = key(c.a, c.b);
    const pair = pairType(c.a, c.b);
    const hit = (eventsByPair.get(k) ?? []).find((e) => e.formed === c.joins && c.frame >= e.start - PERSIST && c.frame <= e.end + PERSIST);
    let reason: string;
    if (hit) {
      reason = "matched: a Chapters event changes the same bond";
      matchedEvents.add(hit.index);
    } else if (bondCutoff(symbols[c.a], symbols[c.b]) === 0) {
      reason = "ReaxFF bonds this pair; Chapters' rules never do (no metal–metal bonds)";
    } else {
      const window = Array.from({ length: 2 * PERSIST + 1 }, (_, i) => c.frame - PERSIST + i).filter((f) => f >= 0 && f < t.numFrames);
      const states = window.map((f) => oursBonded(k, f));
      const d = pairDistance(t, c.frame, c.a, c.b);
      (reaxDistances[pair] ??= []).push(d);
      if (states.every((s) => s)) reason = "bonded in Chapters before and after: the bond order crosses 0.3 inside Chapters' distance cutoff";
      else if (states.every((s) => !s)) reason = "never bonded in Chapters: the atoms stay beyond its distance cutoff";
      else reason = "Chapters' bond also changes, but not for long enough to count";
    }
    reaxReasons[reason] = (reaxReasons[reason] ?? 0) + 1;
    (reaxReasonPairs[reason] ??= {})[pair] = (reaxReasonPairs[reason][pair] ?? 0) + 1;
  }

  // Chapters' own lasting species changes should each be part of one of its events.
  const oursInEvents = lastingOursList(oursChanges).filter((c) =>
    (eventsByPair.get(key(c.a, c.b)) ?? []).some((e) => e.formed === c.joins && c.frame >= e.start - PERSIST && c.frame <= e.end + PERSIST),
  );
  const oursOutside = lastingOursList(oursChanges).filter((c) => !oursInEvents.includes(c));

  // 3. Every Chapters event: a ReaxFF species change, or why not.
  const reaxLabelsAt = new Map<number, Int32Array>();
  const wanted = new Set(events.flatMap((e) => [Math.max(e.startFrame - 1, 0), Math.min(e.endFrame + PERSIST - 1, t.numFrames - 1)]));
  walk(reax.history, n, t.numFrames, (frame, labels) => {
    if (wanted.has(frame)) reaxLabelsAt.set(frame, labels);
  });
  const eventReasons: Record<string, number> = {};
  const eventReasonCategories: Record<string, Record<string, number>> = {};
  events.forEach((e, index) => {
    let reason: string;
    if (matchedEvents.has(index)) reason = "matched: a lasting ReaxFF species change on the same bond";
    else {
      const before = reaxLabelsAt.get(Math.max(e.startFrame - 1, 0))!;
      const after = reaxLabelsAt.get(Math.min(e.endFrame + PERSIST - 1, t.numFrames - 1))!;
      const pairs = [...e.formed, ...e.broken];
      const sameMolecule = pairs.every(([a, b]) => before[a] === before[b] && after[a] === after[b]);
      if (sameMolecule) reason = "both atoms stay in one ReaxFF molecule, so no species changes";
      else {
        const constant = pairs.every(([a, b]) => {
          const s = reaxBonded(key(a, b), e.startFrame - 1);
          for (let f = Math.max(e.startFrame - 1, 0); f <= Math.min(e.endFrame + PERSIST - 1, t.numFrames - 1); f++) if (reaxBonded(key(a, b), f) !== s) return false;
          return true;
        });
        if (constant) reason = "the ReaxFF bond order stays on one side of 0.3 (the pair is bonded by distance only)";
        else reason = "ReaxFF's bond changes too, but does not last 3 frames";
      }
    }
    eventReasons[reason] = (eventReasons[reason] ?? 0) + 1;
    (eventReasonCategories[reason] ??= {})[e.category] = (eventReasonCategories[reason][e.category] ?? 0) + 1;
  });

  const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
  const byPair = (list: SpeciesChange[]) => {
    const out: Record<string, number> = {};
    for (const c of list) out[pairType(c.a, c.b)] = (out[pairType(c.a, c.b)] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  };
  const lastingOurs = oursChanges.filter((c) => c.lasting);
  const fmtPairs = (r: Record<string, number>) => Object.entries(r).sort((a, b) => b[1] - a[1]).map(([p, k]) => `${p} ${k}`).join(", ");

  const report = {
    atoms: n,
    frames: t.numFrames,
    ps,
    persistenceFrames: PERSIST,
    speciesOutRebuilt: { frames: rebuilt, of: t.numFrames },
    speciesOutOffset: offset,
    mostCommonSpecies: { speciesOut: mostCommon(outFrames), chapters: mostCommon(oursSpecies) },
    speciesAgreement: { frames: oursAgree, of: t.numFrames },
    speciesChangeFrames: { speciesOut: speciesFrames(outFrames), reaxffBonds: speciesFrames(reaxSpecies), chapters: speciesFrames(oursSpecies) },
    speciesChanges: {
      reaxff: { all: reaxChanges.length, lasting: lastingReax.length, byPair: byPair(lastingReax) },
      chapters: { all: oursChanges.length, lasting: lastingOurs.length, byPair: byPair(lastingOurs) },
    },
    events: events.length,
    chaptersLastingChangesInEvents: { inEvents: oursInEvents.length, of: lastingOurs.length },
    reaxffChangeReasons: reaxReasons,
    reaxffChangeReasonPairs: reaxReasonPairs,
    reaxffChangeDistanceMedian: Object.fromEntries(Object.entries(reaxDistances).map(([p, d]) => [p, median(d)])),
    eventReasons,
    eventReasonCategories,
  };

  const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "n/a");
  const rate = (k: number) => (k / ps).toFixed(2);
  const lines = [
    `# fix reaxff/species against Chapters: ${dumpName}`,
    ``,
    `${n} atoms, ${t.numFrames} frames, ${ps.toFixed(1)} ps. Same trajectory for both. A species change is a bond that joins two`,
    `molecules or splits one; "lasting" means the bond's old state held for ${PERSIST} frames before and the new one holds ${PERSIST} frames`,
    `after (${PERSIST * fsPerFrame} fs, Chapters' persistence rule), so a bond returning after a one-frame break is not a change.`,
    ``,
    `| Check | Result |`,
    `|---|---|`,
    `| Species counts rebuilt from ReaxFF's per-atom bonds (rerun) equal species.out | ${rebuilt} of ${t.numFrames} frames |`,
    ...(offset
      ? [`| species.out at step N equals ReaxFF's species recomputed at step N−1 / N / N+1 (species_offset.py, ${offset.steps} steps saved every step) | ${["-1", "0", "1"].map((k) => `${offset.offsets[k].agree} / ${offset.offsets[k].of}`).join(" · ")} |`]
      : []),
    `| Chapters' molecules equal species.out | ${oursAgree} of ${t.numFrames} frames (${pct(oursAgree, t.numFrames)}) |`,
    `| Most common species list, fix reaxff/species | ${report.mostCommonSpecies.speciesOut.species} (${report.mostCommonSpecies.speciesOut.frames} frames) |`,
    `| Most common species list, Chapters | ${report.mostCommonSpecies.chapters.species} (${report.mostCommonSpecies.chapters.frames} frames) |`,
    ``,
    `| | fix reaxff/species | Chapters |`,
    `|---|---|---|`,
    `| What a bond is | ReaxFF bond order ≥ 0.3 | distance rules per element pair |`,
    `| Frames where the species list changes | ${report.speciesChangeFrames.speciesOut} | ${report.speciesChangeFrames.chapters} |`,
    `| Species changes, frame to frame | ${reaxChanges.length} (${rate(reaxChanges.length)}/ps) | ${oursChanges.length} (${rate(oursChanges.length)}/ps) |`,
    `| Species changes lasting ${PERSIST} frames | ${lastingReax.length} (${rate(lastingReax.length)}/ps) | ${lastingOurs.length} (${rate(lastingOurs.length)}/ps) |`,
    `| Lasting changes by bond | ${fmtPairs(report.speciesChanges.reaxff.byPair)} | ${fmtPairs(report.speciesChanges.chapters.byPair)} |`,
    `| Events (any bond change, not only species) | | ${events.length} (${rate(events.length)}/ps) |`,
    `| Lasting species changes that are part of a Chapters event | | ${oursInEvents.length} of ${lastingOurs.length} |`,
    ``,
    `## Each lasting ReaxFF species change (${lastingReax.length})`,
    ``,
    `| Reason | Changes | By bond |`,
    `|---|---|---|`,
    ...Object.entries(reaxReasons).sort((a, b) => b[1] - a[1]).map(([r, k]) => `| ${r} | ${k} (${pct(k, lastingReax.length)}) | ${fmtPairs(reaxReasonPairs[r])} |`),
    ``,
    `Median distance when ReaxFF's bond order crosses 0.3: ${Object.entries(report.reaxffChangeDistanceMedian).map(([p, d]) => `${p} ${d.toFixed(2)} Å`).join(", ")}.`,
    ``,
    `## Each Chapters event (${events.length})`,
    ``,
    `| Reason | Events | By category |`,
    `|---|---|---|`,
    ...Object.entries(eventReasons).sort((a, b) => b[1] - a[1]).map(([r, k]) => `| ${r} | ${k} (${pct(k, events.length)}) | ${fmtPairs(eventReasonCategories[r])} |`),
    ``,
    `Each change and each event falls under exactly one of the reasons above.`,
  ];
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 1));
  writeFileSync(join(outDir, "report.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
}

if (process.argv[1]?.endsWith("species_baseline.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
