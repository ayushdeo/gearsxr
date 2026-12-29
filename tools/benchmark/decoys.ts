// Decoy test (roadmap milestone 1.4): things that look like bond changes but
// are not chemistry, injected at known frames into the Transition1x
// benchmark reactions, whose real changes are known.
//
//   npm run decoys -- bench/                                # detector and rules
//   npm run decoys -- bench/ --models gemma2:9b,qwen2.5:7b  # plus the model's artifact flag
//   npm run decoys -- bench/ --check                        # CI: thresholds only, no reports
//
// With --models, every name is saved to bench/decoys/names.json after each
// reaction. A run that stops (Ctrl+C, a crash, the laptop sleeping) picks up
// where it left off when started again, and a finished run re-scores in
// seconds from the saved names. --fresh asks the models again from the start.
//
// Each reaction's 40 frames get 40 more frames of the product held still,
// so the decoys sit well after the reaction. Decoys use bonds and atoms the
// reaction does not touch:
//   flicker-1   a bond stretched to 1.3x its cutoff for 1 frame (frame 46)
//   flicker-2   the same for 2 frames (52-53)
//   jump        an atom displaced 6 Å and left there, like a restart glitch (70)
//   wrap        the whole molecule drifts through the walls of a 24 Å
//               periodic box for all 80 frames, wrapped every frame
// and one decoy that is meant to pass the persistence filter:
//   sustained   a bond stretched to 1.1x its cutoff for 5 frames (58-62),
//               which should come out as a "transient" event, and is what
//               the model's "possible artifact" flag is scored on.
// Pass test: at least 95% of decoys (the first four) produce no event, and at
// least 95% of the real bond changes are still found.

import { existsSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bondCutoff, computeBonds } from "../../src/bonds";
import { makeCell } from "../../src/cell";
import { suggestChapterLabels } from "../../src/chapterAI";
import { DEFAULT_DETECT_OPTIONS, DETECTOR_VERSION, detectBondEvents, type DetectedEvent } from "../../src/chapterDetect";
import { toChapters } from "../../src/chapterStore";
import { parseExtendedXYZ, type Trajectory } from "../../src/xyzParser";

interface Answer {
  id: string;
  file: string;
  formed: [number, number][];
  broken: [number, number][];
  ambiguous: [number, number][];
}

const HOLD_EXTRA = 40;
const BOX = 24;
const DRIFT = [0.37, 0.29, 0.23]; // Å per frame; crosses the box walls several times
const SLOTS = { "flicker-1": [46, 1], "flicker-2": [52, 2], sustained: [58, 5], jump: [70, 0] } as const;
const STRETCH = 1.3;
const SUSTAINED_STRETCH = 1.1;
const JUMP = 6;
const CHECKS = { rejected: 0.95, recall: 0.95 };

const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

interface Decoys {
  flicker: [number, number] | null; // [fixed, moving] for flicker-1, flicker-2
  sustained: [number, number] | null;
  jump: number | null;
}

/** The reaction's frames plus HOLD_EXTRA copies of the last, as float64 for editing. */
function extend(t: Trajectory): Float64Array {
  const n = t.numAtoms * 3;
  const out = new Float64Array((t.numFrames + HOLD_EXTRA) * n);
  out.set(t.positions);
  const last = t.positions.subarray((t.numFrames - 1) * n, t.numFrames * n);
  for (let f = t.numFrames; f < t.numFrames + HOLD_EXTRA; f++) out.set(last, f * n);
  return out;
}

/** Bonds and atoms the reaction does not touch, in the product geometry. */
function chooseDecoys(t: Trajectory, answer: Answer): Decoys {
  const symbols = t.symbols;
  const reacting = new Set([...answer.formed, ...answer.broken, ...answer.ambiguous].flat());
  const bonds = computeBonds(t.positions, t.numFrames - 1, t.numAtoms, symbols)
    .filter(({ a, b }) => !reacting.has(a) && !reacting.has(b))
    .map(({ a, b }): [number, number] => (symbols[b] === "H" || symbols[a] !== "H" ? [a, b] : [b, a])) // move the H
    .sort((x, y) => Number(symbols[y[1]] === "H") - Number(symbols[x[1]] === "H"));
  const flicker = bonds[0] ?? null;
  const sustained = bonds.find((p) => !flicker || (p[0] !== flicker[0] && p[1] !== flicker[1])) ?? flicker;
  const used = new Set([...(flicker ?? []), ...(sustained ?? [])]);
  const free = [...Array(t.numAtoms).keys()].filter((i) => !reacting.has(i));
  const jump = free.find((i) => !used.has(i)) ?? free[0] ?? null;
  return { flicker, sustained, jump };
}

function stretch(pos: Float64Array, numAtoms: number, frame: number, [fixed, moving]: [number, number], length: number) {
  const o = frame * numAtoms * 3;
  const d = [0, 1, 2].map((c) => pos[o + moving * 3 + c] - pos[o + fixed * 3 + c]);
  const r = Math.hypot(d[0], d[1], d[2]);
  for (let c = 0; c < 3; c++) pos[o + moving * 3 + c] = pos[o + fixed * 3 + c] + (d[c] / r) * length;
}

/** The reaction with every decoy injected; `wrapped` adds the drift through a periodic box. */
function build(t: Trajectory, decoys: Decoys, wrapped: boolean, withCell = true): Trajectory {
  const pos = extend(t);
  const n = t.numAtoms;
  const frames = t.numFrames + HOLD_EXTRA;
  const symbols = t.symbols;
  if (decoys.flicker) {
    const [fixed, moving] = decoys.flicker;
    const length = bondCutoff(symbols[fixed], symbols[moving]) * STRETCH;
    for (const slot of ["flicker-1", "flicker-2"] as const) {
      const [start, count] = SLOTS[slot];
      for (let f = start; f < start + count; f++) stretch(pos, n, f, decoys.flicker, length);
    }
  }
  if (decoys.sustained) {
    const [fixed, moving] = decoys.sustained;
    const [start, count] = SLOTS.sustained;
    for (let f = start; f < start + count; f++) {
      stretch(pos, n, f, decoys.sustained, bondCutoff(symbols[fixed], symbols[moving]) * SUSTAINED_STRETCH);
    }
  }
  if (decoys.jump !== null) {
    const j = decoys.jump;
    for (let f = SLOTS.jump[0]; f < frames; f++) {
      const o = f * n * 3;
      const centroid = [0, 1, 2].map((c) => [...Array(n).keys()].reduce((s, i) => s + pos[o + i * 3 + c], 0) / n);
      const away = [0, 1, 2].map((c) => pos[o + j * 3 + c] - centroid[c]);
      const r = Math.hypot(...away) || 1;
      if (f === SLOTS.jump[0]) for (let c = 0; c < 3; c++) pos[o + j * 3 + c] += (away[c] / r) * JUMP;
      else for (let c = 0; c < 3; c++) pos[o + j * 3 + c] = pos[o - n * 3 + j * 3 + c]; // stays where it jumped to
    }
  }
  if (wrapped) {
    for (let f = 0; f < frames; f++) {
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) {
          const x = pos[(f * n + i) * 3 + c] + BOX / 2 + DRIFT[c] * f;
          pos[(f * n + i) * 3 + c] = x - Math.floor(x / BOX) * BOX;
        }
      }
    }
  }
  const cell = makeCell([BOX, 0, 0, 0, BOX, 0, 0, 0, BOX]);
  return {
    numFrames: frames,
    numAtoms: n,
    symbols,
    frameSymbols: Array.from({ length: frames }, () => symbols).flat(),
    positions: new Float32Array(pos),
    comments: new Array(frames).fill(""),
    ...(wrapped && withCell ? { cells: new Array(frames).fill(cell) } : {}),
  };
}

const summary = (events: DetectedEvent[]) =>
  events.map((e) => `${e.startFrame}-${e.endFrame} ${e.category} ${e.label}`).join("\n");

/** Events that touch an atom within a frame window. */
const touching = (events: DetectedEvent[], atoms: number[], from: number, to: number) =>
  events.filter((e) => e.startFrame <= to && e.endFrame >= from && e.atoms.some((a) => atoms.includes(a)));

function netChanges(events: DetectedEvent[]) {
  const net = new Map<string, "formed" | "broken">();
  for (const e of [...events].sort((x, y) => x.startFrame - y.startFrame)) {
    for (const [list, kind] of [[e.formed, "formed"], [e.broken, "broken"]] as const) {
      for (const [a, b] of list) {
        const key = pairKey(a, b);
        if (net.has(key) && net.get(key) !== kind) net.delete(key);
        else net.set(key, kind);
      }
    }
  }
  return net;
}

interface Result {
  id: string;
  decoys: Decoys;
  rejected: Record<"flicker-1" | "flicker-2" | "jump" | "wrap", boolean | null>;
  wrapWithoutCell: boolean;
  /** The same decoys with the filter that should catch them switched off. */
  controls: { flicker1: boolean | null; flicker2: boolean | null; jump: boolean | null };
  tp: number;
  fn: number;
  exact: boolean;
  sustainedFound: boolean | null;
  sustainedTransient: boolean | null;
  /** `flip`: real events in which a bond breaks and re-forms (or forms and breaks), the harder control. */
  artifact: Record<string, { decoy: boolean | null; real: boolean[]; flip: boolean[] }>;
}

function parseArgs(argv: string[]) {
  const args = { dir: "", models: [] as string[], endpoint: "http://localhost:11434", limit: Infinity, check: false, fresh: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--models") args.models = argv[++i].split(",").map((m) => m.trim()).filter(Boolean);
    else if (a === "--endpoint") args.endpoint = argv[++i];
    else if (a === "--limit") args.limit = Number(argv[++i]);
    else if (a === "--check") args.check = true;
    else if (a === "--fresh") args.fresh = true;
    else if (!a.startsWith("--")) args.dir = a;
  }
  if (!args.dir) {
    console.error("Usage: npm run decoys -- <benchmark dir> [--models a,b] [--endpoint URL] [--limit N] [--fresh] [--check]");
    process.exit(1);
  }
  return args;
}

const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "n/a");

interface SavedName {
  label: string;
  artifact: boolean;
  confidence: number;
}
/** model -> reaction id -> chapter id -> name. A reaction is saved only once it was named. */
interface NamesFile {
  detectorVersion: number;
  models: Record<string, Record<string, Record<string, SavedName>>>;
}

/** Stop before a long run if Ollama is not there or a model is not pulled. */
async function checkOllama(endpoint: string, models: string[]) {
  let tags: { models?: { name: string }[] };
  try {
    const response = await fetch(`${endpoint}/api/tags`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    tags = await response.json();
  } catch (err) {
    throw new Error(`Ollama is not answering at ${endpoint} (${(err as Error).message}). Start it with "ollama serve".`);
  }
  const have = new Set((tags.models ?? []).flatMap((m) => [m.name, m.name.replace(/:latest$/, "")]));
  const missing = models.filter((m) => !have.has(m));
  if (missing.length) throw new Error(`Not pulled in Ollama: ${missing.join(", ")}. Run "ollama pull ${missing[0]}".`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const answers: Answer[] = JSON.parse(readFileSync(join(args.dir, "answers.json"), "utf8")).reactions.slice(0, args.limit);
  const results: Result[] = [];

  const namesPath = join(args.dir, "decoys", "names.json");
  let saved: NamesFile = { detectorVersion: DETECTOR_VERSION, models: {} };
  if (args.models.length && !args.check) {
    if (!args.fresh && existsSync(namesPath)) {
      const previous: NamesFile = JSON.parse(readFileSync(namesPath, "utf8"));
      if (previous.detectorVersion === DETECTOR_VERSION) saved = previous;
      else console.log(`names.json is from detector version ${previous.detectorVersion}; asking the models again.`);
    }
    // Ollama is needed only for models with reactions still to name.
    const toAsk = args.models.filter((m) => answers.some((a) => !saved.models[m]?.[a.id]));
    if (toAsk.length) await checkOllama(args.endpoint, toAsk);
    mkdirSync(join(args.dir, "decoys"), { recursive: true });
  }
  const stats = Object.fromEntries(args.models.map((m) => [m, { asked: 0, reused: 0, failed: 0, seconds: 0 }]));
  const started = Date.now();

  for (const [index, answer] of answers.entries()) {
    const t = await parseExtendedXYZ(new Blob([readFileSync(join(args.dir, answer.file))]));
    const decoys = chooseDecoys(t, answer);
    const plain = build(t, decoys, false);
    const wrapped = build(t, decoys, true);
    const plainEvents = detectBondEvents(plain);
    const events = detectBondEvents(wrapped);
    const noCell = detectBondEvents(build(t, decoys, true, false));

    const truth = new Map<string, "formed" | "broken">();
    for (const [a, b] of answer.formed) truth.set(pairKey(a, b), "formed");
    for (const [a, b] of answer.broken) truth.set(pairKey(a, b), "broken");
    const ambiguous = new Set(answer.ambiguous.map(([a, b]) => pairKey(a, b)));
    let tp = 0, fp = 0;
    for (const [key, kind] of netChanges(events)) {
      if (ambiguous.has(key)) continue;
      if (truth.get(key) === kind) tp++;
      else fp++;
    }

    const slotEvents = (slot: keyof typeof SLOTS, atoms: number[], list = events) => {
      const [start, count] = SLOTS[slot];
      return touching(list, atoms, start - 1, start + count + 3);
    };
    // Controls: without persistence a 1-frame flicker is a change; without the
    // jump rule a displaced atom's lost bonds are changes.
    const noPersistence = detectBondEvents(wrapped, { ...DEFAULT_DETECT_OPTIONS, minPersistFrames: 1 });
    const noJumpRule = detectBondEvents(wrapped, { ...DEFAULT_DETECT_OPTIONS, jumpThreshold: Infinity });
    const sustained = decoys.sustained ? slotEvents("sustained", decoys.sustained) : null;
    results.push({
      id: answer.id,
      decoys,
      rejected: {
        "flicker-1": decoys.flicker ? slotEvents("flicker-1", decoys.flicker).length === 0 : null,
        "flicker-2": decoys.flicker ? slotEvents("flicker-2", decoys.flicker).length === 0 : null,
        jump: decoys.jump !== null ? touching(events, [decoys.jump], SLOTS.jump[0] - 1, Infinity).length === 0 : null,
        wrap: summary(events) === summary(plainEvents),
      },
      wrapWithoutCell: summary(noCell) === summary(plainEvents),
      controls: {
        flicker1: decoys.flicker ? slotEvents("flicker-1", decoys.flicker, noPersistence).length === 0 : null,
        flicker2: decoys.flicker ? slotEvents("flicker-2", decoys.flicker, noPersistence).length === 0 : null,
        jump: decoys.jump !== null ? touching(noJumpRule, [decoys.jump], SLOTS.jump[0] - 1, Infinity).length === 0 : null,
      },
      tp,
      fn: truth.size - tp,
      exact: fp === 0 && tp === truth.size,
      sustainedFound: sustained ? sustained.length > 0 : null,
      sustainedTransient: sustained ? sustained.length === 1 && sustained[0].category === "transient" : null,
      artifact: {},
    });

    // The model's artifact flag: on the sustained decoy (should be true) and
    // on events that share bonds with the real reaction (should be false).
    const decoyIndex = sustained?.length ? events.indexOf(sustained[0]) : -1;
    for (const model of args.models) {
      const chapters = toChapters(events); // chapters[i] is events[i]
      const mine = (saved.models[model] ??= {});
      const stat = stats[model];
      if (mine[answer.id]) {
        stat.reused++;
        for (const c of chapters) {
          const n = mine[answer.id][c.id];
          if (n) c.ai = { ...n, rationale: "", model, at: "" };
        }
      } else if (chapters.length) {
        const t0 = Date.now();
        const run = await suggestChapterLabels({ endpoint: args.endpoint, model }, wrapped, chapters, () => {}, new AbortController().signal).catch(
          (err: Error) => ({ named: 0, failedBatches: 1, lastError: err }),
        );
        stat.seconds += (Date.now() - t0) / 1000;
        stat.asked++;
        if (run.failedBatches > 0) {
          // Not saved, so the next run asks again.
          stat.failed++;
          console.log(`\n${model} on ${answer.id}: ${run.lastError?.message ?? "no answer"}`);
        } else {
          mine[answer.id] = Object.fromEntries(
            chapters.filter((c) => c.ai).map((c) => [c.id, { label: c.ai!.label, artifact: c.ai!.artifact, confidence: c.ai!.confidence }]),
          );
          writeFileSync(namesPath, JSON.stringify(saved));
        }
      }
      const real = chapters.filter(
        (c, i) => i !== decoyIndex && c.ai && [...c.formed, ...c.broken].some(([a, b]) => truth.has(pairKey(a, b))),
      );
      results[results.length - 1].artifact[model] = {
        decoy: decoyIndex >= 0 ? (chapters[decoyIndex].ai?.artifact ?? null) : null,
        real: real.map((c) => c.ai!.artifact),
        flip: real
          .filter((c) => c.formed.some(([a, b]) => c.broken.some(([x, y]) => pairKey(a, b) === pairKey(x, y))))
          .map((c) => c.ai!.artifact),
      };
    }
    if (!args.check) {
      const elapsed = (Date.now() - started) / 60000;
      const eta = args.models.length ? `, ${elapsed.toFixed(0)} min so far, about ${((elapsed / (index + 1)) * (answers.length - index - 1)).toFixed(0)} min left` : "";
      process.stdout.write(`\rdecoys ${index + 1}/${answers.length} reactions${eta}   `);
    }
  }
  if (!args.check) process.stdout.write("\n");

  const kinds = ["flicker-1", "flicker-2", "jump", "wrap"] as const;
  const rejectedOf = (k: (typeof kinds)[number]) => {
    const applicable = results.filter((r) => r.rejected[k] !== null);
    return { n: applicable.filter((r) => r.rejected[k]).length, of: applicable.length };
  };
  const all = kinds.map(rejectedOf).reduce((s, x) => ({ n: s.n + x.n, of: s.of + x.of }), { n: 0, of: 0 });
  const tp = results.reduce((s, r) => s + r.tp, 0);
  const fn = results.reduce((s, r) => s + r.fn, 0);
  const recall = tp / Math.max(tp + fn, 1);
  const rejectedShare = all.n / Math.max(all.of, 1);

  if (args.check) {
    const ok = rejectedShare >= CHECKS.rejected && recall >= CHECKS.recall;
    console.log(`${rejectedShare >= CHECKS.rejected ? "PASS" : "FAIL"} decoys rejected ${pct(all.n, all.of)} (minimum ${CHECKS.rejected * 100}%)`);
    console.log(`${recall >= CHECKS.recall ? "PASS" : "FAIL"} real bond changes found ${pct(tp, tp + fn)} (minimum ${CHECKS.recall * 100}%)`);
    process.exit(ok ? 0 : 1);
  }

  const sustained = results.filter((r) => r.sustainedFound !== null);
  const controlPct = (k: keyof Result["controls"]) => {
    const applicable = results.filter((r) => r.controls[k] !== null);
    return pct(applicable.filter((r) => r.controls[k]).length, applicable.length);
  };
  const lines = [
    `# Decoy test`,
    ``,
    `${results.length} Transition1x reactions, each with ${HOLD_EXTRA} extra frames of the product held still and decoys`,
    `on bonds and atoms the reaction does not touch. Written by tools/benchmark/decoys.ts.`,
    ``,
    `## Decoys that should produce no event`,
    ``,
    `| Decoy | Rejected | What it is |`,
    `|---|---|---|`,
    `| flicker-1 | ${pct(rejectedOf("flicker-1").n, rejectedOf("flicker-1").of)} (${rejectedOf("flicker-1").n} of ${rejectedOf("flicker-1").of}) | A bond stretched to ${STRETCH}x its cutoff for 1 frame |`,
    `| flicker-2 | ${pct(rejectedOf("flicker-2").n, rejectedOf("flicker-2").of)} (${rejectedOf("flicker-2").n} of ${rejectedOf("flicker-2").of}) | The same for 2 frames |`,
    `| jump | ${pct(rejectedOf("jump").n, rejectedOf("jump").of)} (${rejectedOf("jump").n} of ${rejectedOf("jump").of}) | An atom displaced ${JUMP} Å and left there |`,
    `| wrap | ${pct(rejectedOf("wrap").n, rejectedOf("wrap").of)} (${rejectedOf("wrap").n} of ${rejectedOf("wrap").of}) | The molecule drifts through the walls of a ${BOX} Å periodic box; events identical to the same run without the box |`,
    `| **All** | **${pct(all.n, all.of)}** (${all.n} of ${all.of}) | |`,
    ``,
    `Controls, to show each decoy would fool a detector without the matching filter:`,
    ``,
    `| Filter switched off | Same decoy rejected |`,
    `|---|---|`,
    `| Persistence (1 frame instead of 3): flicker-1 | ${controlPct("flicker1")} |`,
    `| Persistence: flicker-2 | ${controlPct("flicker2")} |`,
    `| Jump rule: jump | ${controlPct("jump")} |`,
    `| Periodic cell: wrap | ${pct(results.filter((r) => r.wrapWithoutCell).length, results.length)} |`,
    ``,
    `## Real chemistry with the decoys present`,
    ``,
    `| Measure | Value |`,
    `|---|---|`,
    `| Real bond changes found | ${pct(tp, tp + fn)} (${tp} of ${tp + fn}) |`,
    `| Reactions recovered exactly | ${pct(results.filter((r) => r.exact).length, results.length)} |`,
    ``,
    `## The decoy that passes the filter`,
    ``,
    `A bond held at ${SUSTAINED_STRETCH}x its cutoff for ${SLOTS.sustained[1]} frames, then restored.`,
    ``,
    `| Measure | Value |`,
    `|---|---|`,
    `| Reported as an event | ${pct(sustained.filter((r) => r.sustainedFound).length, sustained.length)} |`,
    `| Reported as one "transient" event | ${pct(sustained.filter((r) => r.sustainedTransient).length, sustained.length)} |`,
  ];
  for (const model of args.models) {
    const flagged = results.filter((r) => r.artifact[model]?.decoy === true).length;
    const decoysSeen = results.filter((r) => r.artifact[model]?.decoy !== null && r.artifact[model]?.decoy !== undefined).length;
    const realFlags = results.flatMap((r) => r.artifact[model]?.real ?? []);
    const falseFlags = realFlags.filter(Boolean).length;
    const flipFlags = results.flatMap((r) => r.artifact[model]?.flip ?? []);
    lines.push(
      ``,
      `## Artifact flag: ${model}`,
      ``,
      `| Measure | Value |`,
      `|---|---|`,
      `| Recall: sustained decoys flagged as possible artifacts | ${pct(flagged, decoysSeen)} (${flagged} of ${decoysSeen}) |`,
      `| Precision: flagged events that were decoys | ${pct(flagged, flagged + falseFlags)} (${flagged} of ${flagged + falseFlags}) |`,
      `| Real reaction events flagged | ${pct(falseFlags, realFlags.length)} (${falseFlags} of ${realFlags.length}) |`,
      `| ... of them, a bond breaks and re-forms (looks like the decoy) | ${pct(flipFlags.filter(Boolean).length, flipFlags.length)} (${flipFlags.filter(Boolean).length} of ${flipFlags.length}) |`,
      `| Reactions named | ${stats[model].asked + stats[model].reused - stats[model].failed} of ${results.length} (${stats[model].reused} from names.json) |`,
      ...(stats[model].failed ? [`| Reactions the model failed on (asked again next run) | ${stats[model].failed} |`] : []),
      `| Time asking the model | ${stats[model].asked ? `${(stats[model].seconds / 60).toFixed(1)} min` : "none: every name came from names.json"} |`,
    );
  }
  lines.push(``);
  const out = join(args.dir, "decoys");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.md"), lines.join("\n"));
  writeFileSync(join(out, "report.json"), JSON.stringify({ models: args.models, results }, null, 1));
  console.log(lines.join("\n"));
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
