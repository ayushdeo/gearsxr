// Report for a thermal trajectory (roadmap milestone 1.5): what the detector
// finds, how often, and, with --models, how many of the model's names make
// claims the checker can test.
//
//   npx tsx tools/thermal/report.ts <trajectory.dump> <out dir> [--fs-per-frame 10] [--models a,b] [--endpoint URL]
//
// Writes <out dir>/report.md and report.json.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { suggestChapterLabels } from "../../src/chapterAI";
import { checkClaims } from "../../src/chapterClaims";
import { DEFAULT_DETECT_OPTIONS, detectBondEvents } from "../../src/chapterDetect";
import { toChapters } from "../../src/chapterStore";
import { parseLammpsDump } from "../../src/lammpsDump";

function parseArgs(argv: string[]) {
  const args = { input: "", out: "", fsPerFrame: 10, models: [] as string[], endpoint: "http://localhost:11434" };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fs-per-frame") args.fsPerFrame = Number(argv[++i]);
    else if (a === "--models") args.models = argv[++i].split(",").map((m) => m.trim()).filter(Boolean);
    else if (a === "--endpoint") args.endpoint = argv[++i];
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

  const models: Record<string, { named: number; checkable: number; correct: number; flagged: number; artifacts: number; seconds: number }> = {};
  for (const model of args.models) {
    const chapters = toChapters(events);
    const t0 = performance.now();
    await suggestChapterLabels({ endpoint: args.endpoint, model }, t, chapters, () => {}, new AbortController().signal).catch(() => null);
    const named = chapters.filter((c) => c.ai);
    const checks = named.map((c) => checkClaims(c.ai!.label, c.formed, c.broken));
    models[model] = {
      named: named.length,
      checkable: checks.filter((c) => c.claims > 0).length,
      correct: checks.filter((c) => c.claims > 0 && c.wrong.length === 0).length,
      flagged: named.filter((c) => (c.ai!.conflicts?.length ?? 0) > 0).length,
      artifacts: named.filter((c) => c.ai!.artifact).length,
      seconds: (performance.now() - t0) / 1000,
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
      `| Flagged by the self-check | ${m.flagged} |`,
      `| Called possible artifacts | ${m.artifacts} |`,
      `| Time | ${(m.seconds / 60).toFixed(1)} min |`,
    );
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
      },
      null,
      1,
    ),
  );
  console.log(lines.join("\n"));
}

void main();
