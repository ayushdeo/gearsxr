// Saving interval test (roadmap milestone 2.2): does the event count depend on
// how often the trajectory was saved? Reads a run saved every 5 fs, makes the
// 10 fs version by keeping every second frame, and detects events in both with
// the settings in femtoseconds, for one cutoff and for several break factors
// (two cutoffs). The old settings in frames are run too, for comparison.
// Pass test: saving every 10 fs instead of 5 changes the event count by less than 5%.
//
//   npx tsx tools/thermal/sampling.ts <run saved every 5 fs .dump[.gz]> <out dir> [--fs-per-frame 5] [--factors 1,1.05,1.1,1.15]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DEFAULT_DETECT_OPTIONS, detectBondEvents, frameOptions, type DetectOptions, type DetectedEvent } from "../../src/chapterDetect";
import { parseLammpsDump } from "../../src/lammpsDump";
import type { Trajectory } from "../../src/xyzParser";

const PASS = 0.05;

function parseArgs(argv: string[]) {
  const args = { input: "", out: "", fsPerFrame: 5, factors: [1, 1.05, 1.1, 1.15] };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--fs-per-frame") args.fsPerFrame = Number(argv[++i]);
    else if (argv[i] === "--factors") args.factors = argv[++i].split(",").map(Number);
    else rest.push(argv[i]);
  }
  [args.input, args.out] = rest;
  if (!args.input || !args.out) {
    console.error("Usage: npx tsx tools/thermal/sampling.ts <run.dump[.gz]> <out dir> [--fs-per-frame 5] [--factors 1,1.05,1.1]");
    process.exit(1);
  }
  return args;
}

/** Every `step`-th frame, as if the run had been saved that much less often. */
function everyNth(t: Trajectory, step: number): Trajectory {
  const keep = Array.from({ length: Math.ceil(t.numFrames / step) }, (_, i) => i * step);
  const n = t.numAtoms;
  const positions = new Float32Array(keep.length * n * 3);
  keep.forEach((f, i) => positions.set(t.positions.subarray(f * n * 3, (f + 1) * n * 3), i * n * 3));
  return {
    ...t,
    numFrames: keep.length,
    positions,
    frameSymbols: keep.flatMap((f) => t.frameSymbols.slice(f * n, (f + 1) * n)),
    comments: keep.map((f) => t.comments[f]),
    cells: t.cells ? keep.map((f) => t.cells![f]) : undefined,
  };
}

const counts = (events: DetectedEvent[]) => {
  const byCategory: Record<string, number> = {};
  for (const e of events) byCategory[e.category] = (byCategory[e.category] ?? 0) + 1;
  return { events: events.length, changes: events.reduce((s, e) => s + e.formed.length + e.broken.length, 0), byCategory };
};
const change = (a: number, b: number) => (a ? (b - a) / a : 0);
const signed = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = readFileSync(args.input);
  const fine = await parseLammpsDump(new Blob([args.input.endsWith(".gz") ? gunzipSync(raw) : raw]));
  const coarse = everyNth(fine, 2);
  const dt = args.fsPerFrame;
  const ps = ((fine.numFrames - 1) * dt) / 1000;
  console.log(`${fine.numAtoms} atoms, ${fine.numFrames} frames every ${dt} fs (${ps.toFixed(1)} ps); ${coarse.numFrames} frames every ${2 * dt} fs`);

  interface Row { name: string; breakFactor: number; inFs: boolean; fine: ReturnType<typeof counts>; coarse: ReturnType<typeof counts>; seconds: number }
  const rows: Row[] = [];
  const run = (name: string, breakFactor: number, inFs: boolean) => {
    const t0 = Date.now();
    const options = (fsPerFrame: number): DetectOptions => ({ ...DEFAULT_DETECT_OPTIONS, breakFactor, ...(inFs ? { fsPerFrame } : {}) });
    const row = {
      name, breakFactor, inFs,
      fine: counts(detectBondEvents(fine, options(dt))),
      coarse: counts(detectBondEvents(coarse, options(2 * dt))),
      seconds: (Date.now() - t0) / 1000,
    };
    rows.push(row);
    console.log(`${name}: ${row.fine.events} events at ${dt} fs, ${row.coarse.events} at ${2 * dt} fs (${signed(change(row.fine.events, row.coarse.events))}), ${row.seconds.toFixed(0)} s`);
  };
  run("frames (old settings), one cutoff", 1, false);
  for (const f of args.factors) run(f === 1 ? "fs, one cutoff" : `fs, break at ${f}x the cutoff`, f, true);

  const at = (fsPerFrame: number) => frameOptions({ ...DEFAULT_DETECT_OPTIONS, fsPerFrame });
  const categories = [...new Set(rows.flatMap((r) => [...Object.keys(r.fine.byCategory), ...Object.keys(r.coarse.byCategory)]))].sort();
  const lines = [
    `# Saving interval test: ${args.input.split("/").pop()}`,
    ``,
    `${fine.numAtoms} atoms, ${ps.toFixed(1)} ps. The run was saved every ${dt} fs (${fine.numFrames} frames); the ${2 * dt} fs version`,
    `keeps every second frame (${coarse.numFrames} frames). Written by tools/thermal/sampling.ts.`,
    ``,
    `Settings in fs: a new bond state must hold ${DEFAULT_DETECT_OPTIONS.minPersistFs} fs, changes on a shared atom within ${DEFAULT_DETECT_OPTIONS.groupWindowFs} fs`,
    `merge, an atom's break and next formation link within ${DEFAULT_DETECT_OPTIONS.transferWindowFs} fs. That is ${at(dt).minPersistFrames}/${at(dt).groupWindowFrames}/${at(dt).transferWindowFrames} frames at ${dt} fs`,
    `and ${at(2 * dt).minPersistFrames}/${at(2 * dt).groupWindowFrames}/${at(2 * dt).transferWindowFrames} at ${2 * dt} fs. The old settings in frames (${DEFAULT_DETECT_OPTIONS.minPersistFrames}/${DEFAULT_DETECT_OPTIONS.groupWindowFrames}/${DEFAULT_DETECT_OPTIONS.transferWindowFrames} frames whatever the interval) are`,
    `shown for comparison. With two cutoffs, a bond forms at its cutoff and breaks only past the cutoff times the factor.`,
    ``,
    `Pass test: the event count changes by less than ${PASS * 100}% between ${dt} fs and ${2 * dt} fs.`,
    ``,
    `| Settings | Events at ${dt} fs | Events at ${2 * dt} fs | Change | Events per ps (${2 * dt} fs) | Bond changes at ${dt} / ${2 * dt} fs | Pass |`,
    `|---|---|---|---|---|---|---|`,
    ...rows.map((r) => {
      const c = change(r.fine.events, r.coarse.events);
      return `| ${r.name} | ${r.fine.events} | ${r.coarse.events} | ${signed(c)} | ${(r.coarse.events / ps).toFixed(2)} | ${r.fine.changes} / ${r.coarse.changes} | ${Math.abs(c) < PASS ? "yes" : "no"} |`;
    }),
    ``,
    `By category (${dt} fs / ${2 * dt} fs):`,
    ``,
    `| Settings | ${categories.join(" | ")} |`,
    `|---|${categories.map(() => "---").join("|")}|`,
    ...rows.map((r) => `| ${r.name} | ${categories.map((k) => `${r.fine.byCategory[k] ?? 0} / ${r.coarse.byCategory[k] ?? 0}`).join(" | ")} |`),
    ``,
  ];
  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, "report.md"), lines.join("\n"));
  writeFileSync(join(args.out, "report.json"), JSON.stringify({ atoms: fine.numAtoms, ps, fsPerFrame: dt, rows }, null, 1));
  console.log(lines.join("\n"));
}

void main();
