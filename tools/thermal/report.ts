// Report for a thermal trajectory (roadmap milestone 1.5): what the detector
// finds, how often, and, with --models, how many of the model's names make
// claims the checker can test.
//
//   npx tsx tools/thermal/report.ts <trajectory.dump> <out dir> [--fs-per-frame 10] [--models a,b] [--endpoint URL] [--reuse-names]
//
// Writes <out dir>/report.md and report.json. report.json keeps every model
// name, so --reuse-names re-scores the names from the last run (for example
// after a change to the claim checker) without asking the models again.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { suggestChapterLabels } from "../../src/chapterAI";
import { claimContext, localGraph } from "../../src/chapterChemistry";
import { checkClaims } from "../../src/chapterClaims";
import { DEFAULT_DETECT_OPTIONS, detectBondEvents } from "../../src/chapterDetect";
import { toChapters, type Chapter } from "../../src/chapterStore";
import { parseLammpsDump } from "../../src/lammpsDump";

function parseArgs(argv: string[]) {
  const args = { input: "", out: "", fsPerFrame: 10, models: [] as string[], endpoint: "http://localhost:11434", reuse: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fs-per-frame") args.fsPerFrame = Number(argv[++i]);
    else if (a === "--models") args.models = argv[++i].split(",").map((m) => m.trim()).filter(Boolean);
    else if (a === "--endpoint") args.endpoint = argv[++i];
    else if (a === "--reuse-names") args.reuse = true;
    else rest.push(a);
  }
  [args.input, args.out] = rest;
  if (!args.input || !args.out) {
    console.error("Usage: npx tsx tools/thermal/report.ts <trajectory.dump> <out dir> [--fs-per-frame 10] [--models a,b] [--endpoint URL]");
    process.exit(1);
  }
  return args;
}

const count = <T extends string>(items: T[]) => {
  const out: Record<string, number> = {};
  for (const x of items) out[x] = (out[x] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = readFileSync(args.input);
  const t = await parseLammpsDump(new Blob([args.input.endsWith(".gz") ? gunzipSync(raw) : raw]));
  const started = performance.now();
  const events = detectBondEvents(t);
  const seconds = (performance.now() - started) / 1000;
  const ps = ((t.numFrames - 1) * args.fsPerFrame) / 1000;
  const pairType = ([a, b]: [number, number]) => [t.symbols[a], t.symbols[b]].sort().join("-");
  const durationFs = events.map((e) => (e.endFrame - e.startFrame) * args.fsPerFrame);

  type SavedName = { id: string; label: string; artifact: boolean; confidence: number } | null;
  const previous = join(args.out, "report.json");
  const saved: Record<string, SavedName[]> =
    args.reuse && existsSync(previous) ? (JSON.parse(readFileSync(previous, "utf8")).names ?? {}) : {};
  if (args.reuse) {
    if (!Object.keys(saved).length) throw new Error(`--reuse-names: no saved names in ${previous}`);
    if (!args.models.length) args.models = Object.keys(saved);
  }
  const contexts = new Map<number, ReturnType<typeof claimContext>>();
  const contextOf = (c: Chapter, i: number) =>
    contexts.get(i) ?? contexts.set(i, claimContext(t, c, localGraph(t, c, DEFAULT_DETECT_OPTIONS.minPersistFrames))).get(i)!;

  const models: Record<string, {
    named: number; checkable: number; correct: number; flagged: number; artifacts: number; vague: number; unchecked: number; seconds: number | null; reused: boolean;
  }> = {};
  const names: Record<string, SavedName[]> = {};
  const misses: Record<string, string[]> = {};
  for (const model of args.models) {
    const chapters = toChapters(events);
    const t0 = performance.now();
    if (args.reuse) {
      const byId = new Map((saved[model] ?? []).filter((n): n is NonNullable<SavedName> => !!n).map((n) => [n.id, n]));
      if (!byId.size) throw new Error(`--reuse-names: no saved names for ${model}`);
      for (const c of chapters) {
        const n = byId.get(c.id);
        if (n) c.ai = { label: n.label, artifact: n.artifact, confidence: n.confidence, rationale: "", model, at: "" };
      }
    } else {
      await suggestChapterLabels({ endpoint: args.endpoint, model }, t, chapters, () => {}, new AbortController().signal).catch(() => null);
    }
    names[model] = chapters.map((c) => (c.ai ? { id: c.id, label: c.ai.label, artifact: c.ai.artifact, confidence: c.ai.confidence } : null));
    const checked = chapters
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.ai)
      .map(({ c, i }) => ({ c, check: checkClaims(c.ai!.label, c.formed, c.broken, contextOf(c, i)) }));
    const unchecked = checked.filter(({ check }) => check.claims === 0 && !check.vague);
    misses[model] = unchecked.slice(0, 8).map(({ c }) => c.ai!.label);
    models[model] = {
      named: checked.length,
      checkable: checked.filter(({ check }) => check.claims > 0).length,
      correct: checked.filter(({ check }) => check.claims > 0 && check.wrong.length === 0).length,
      flagged: checked.filter(({ check }) => check.wrong.length > 0).length,
      artifacts: checked.filter(({ c }) => c.ai!.artifact).length,
      vague: checked.filter(({ check }) => check.vague).length,
      unchecked: unchecked.length,
      seconds: args.reuse ? null : (performance.now() - t0) / 1000,
      reused: args.reuse,
    };
  }

  // How the count depends on how long a change must last before it counts.
  const persistence = [3, 5, 10, 20].map((frames) => {
    const list = frames === DEFAULT_DETECT_OPTIONS.minPersistFrames ? events : detectBondEvents(t, { ...DEFAULT_DETECT_OPTIONS, minPersistFrames: frames });
    return { frames, fs: frames * args.fsPerFrame, events: list.length, transient: list.filter((e) => e.category === "transient").length };
  });

  const categories = count(events.map((e) => e.category));
  const bonds = count(events.flatMap((e) => [...e.formed, ...e.broken].map(pairType)));
  const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "n/a");
  const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
  const lines = [
    `# Thermal run: ${args.input.split("/").pop()}`,
    ``,
    `${t.numAtoms} atoms, ${t.numFrames} frames, ${ps.toFixed(1)} ps (a frame every ${args.fsPerFrame} fs).`,
    `Detector: persistence ${DEFAULT_DETECT_OPTIONS.minPersistFrames} frames (${DEFAULT_DETECT_OPTIONS.minPersistFrames * args.fsPerFrame} fs), ` +
      `${seconds.toFixed(1)} s (${Math.round((t.numAtoms * t.numFrames) / seconds).toLocaleString("en-US")} atom-frames/s).`,
    ``,
    `| Measure | Value |`,
    `|---|---|`,
    `| Events | ${events.length} |`,
    `| Events per ps | ${(events.length / ps).toFixed(2)} |`,
    `| Event duration, median | ${median(durationFs)} fs |`,
    ``,
    `| Category | Events |`,
    `|---|---|`,
    ...Object.entries(categories).map(([k, n]) => `| ${k} | ${n} (${pct(n, events.length)}) |`),
    ``,
    `| Bond type changed | Changes |`,
    `|---|---|`,
    ...Object.entries(bonds).map(([k, n]) => `| ${k} | ${n} |`),
    ``,
    `How long a change must last before it counts (the default is ${DEFAULT_DETECT_OPTIONS.minPersistFrames} frames):`,
    ``,
    `| Persistence | Events | Events per ps | Transient |`,
    `|---|---|---|---|`,
    ...persistence.map((p) => `| ${p.frames} frames (${p.fs} fs) | ${p.events} | ${(p.events / ps).toFixed(2)} | ${pct(p.transient, p.events)} |`),
    ``,
    `Examples, one per category:`,
    ``,
    ...Object.keys(categories).map((c) => {
      const e = events.find((x) => x.category === c)!;
      return `- ${c}, frames ${e.startFrame}–${e.endFrame}: "${e.label}"`;
    }),
  ];
  for (const [model, m] of Object.entries(models)) {
    lines.push(
      ``,
      `## Names from ${model}`,
      ``,
      `| Measure | Value |`,
      `|---|---|`,
      `| Events named | ${m.named} of ${events.length} |`,
      `| Names with claims the checker can test | ${pct(m.checkable, m.named)} (${m.checkable}) |`,
      `| Checkable names with no false claim (against the detected bonds) | ${pct(m.correct, m.checkable)} |`,
      `| Names with a false claim | ${m.flagged} |`,
      `| Names that name atoms but make no claim the checker reads | ${m.unchecked} |`,
      `| Names without atom names | ${m.vague} |`,
      `| Called possible artifacts | ${m.artifacts} |`,
      `| Time | ${m.reused ? "names reused from the previous run" : `${(m.seconds! / 60).toFixed(1)} min`} |`,
    );
    if (misses[model].length) lines.push(``, `Names the checker can't test yet (first ${misses[model].length}):`, ``, ...misses[model].map((l) => `- "${l}"`));
  }
  lines.push(``);
  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, "report.md"), lines.join("\n"));
  writeFileSync(
    join(args.out, "report.json"),
    JSON.stringify(
      {
        atoms: t.numAtoms, frames: t.numFrames, ps, fsPerFrame: args.fsPerFrame, seconds, categories, bonds, persistence, models,
        events: events.map((e) => ({ startFrame: e.startFrame, endFrame: e.endFrame, category: e.category, label: e.label, formed: e.formed, broken: e.broken })),
        names,
      },
      null,
      1,
    ),
  );
  console.log(lines.join("\n"));
}

void main();
