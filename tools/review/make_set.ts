// Makes a review set (roadmap milestone 1.7): a fixed, reproducible sample of
// the events the detector finds in one trajectory, for several people to review.
//
//   npx tsx tools/review/make_set.ts <trajectory.dump|.dump.gz|.xyz> <out.json> [--name NAME] [--size 120] [--seed 1]
//
// The sample is stratified by category: each category gets a share of the set
// proportional to the square root of its count (so a rare category still gets a
// few events), at least 1, and events within a category are drawn at random with
// a fixed seed. The set lists chapter ids, which the viewer matches after running
// the same detector version with the same options on the same file.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { gunzipSync } from "node:zlib";
import { DEFAULT_DETECT_OPTIONS, DETECTOR_NAME, DETECTOR_VERSION, detectBondEvents, type DetectedEvent } from "../../src/chapterDetect";
import { chapterId } from "../../src/chapterStore";
import { parseLammpsDump } from "../../src/lammpsDump";
import type { ReviewSet } from "../../src/reviewSet";
import { parseExtendedXYZ } from "../../src/xyzParser";

/** Small seeded generator (mulberry32), so a set can be rebuilt exactly. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How many events each category gets: proportional to sqrt(count), at least 1, summing to `size`. */
export function allocate(counts: Record<string, number>, size: number): Record<string, number> {
  const cats = Object.keys(counts).filter((c) => counts[c] > 0);
  const total = cats.reduce((s, c) => s + counts[c], 0);
  if (size >= total) return Object.fromEntries(cats.map((c) => [c, counts[c]]));
  const weight = (c: string) => Math.sqrt(counts[c]);
  const wsum = cats.reduce((s, c) => s + weight(c), 0);
  const out: Record<string, number> = {};
  for (const c of cats) out[c] = Math.min(counts[c], Math.max(1, Math.floor((size * weight(c)) / wsum)));
  // Hand out what rounding left over to the categories with room, largest weight first.
  let left = size - Object.values(out).reduce((s, n) => s + n, 0);
  const order = [...cats].sort((x, y) => weight(y) - weight(x));
  while (left > 0) {
    let gave = false;
    for (const c of order) {
      if (left > 0 && out[c] < counts[c]) {
        out[c]++;
        left--;
        gave = true;
      }
    }
    if (!gave) break;
  }
  while (left < 0) {
    for (const c of order) {
      if (left < 0 && out[c] > 1) {
        out[c]--;
        left++;
      }
    }
  }
  return out;
}

export function sampleEvents(events: DetectedEvent[], size: number, seed: number): DetectedEvent[] {
  const byCategory: Record<string, DetectedEvent[]> = {};
  for (const e of events) (byCategory[e.category] ??= []).push(e);
  const quota = allocate(Object.fromEntries(Object.entries(byCategory).map(([c, list]) => [c, list.length])), size);
  const random = seeded(seed);
  const chosen: DetectedEvent[] = [];
  for (const c of Object.keys(byCategory).sort()) {
    const list = [...byCategory[c]];
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    chosen.push(...list.slice(0, quota[c] ?? 0));
  }
  return chosen.sort((a, b) => a.startFrame - b.startFrame || chapterId(a).localeCompare(chapterId(b)));
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name: string, fallback: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  const [input, output] = argv.filter((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--"));
  if (!input || !output) {
    console.error("Usage: npx tsx tools/review/make_set.ts <trajectory> <out.json> [--name NAME] [--size 120] [--seed 1]");
    process.exit(1);
  }
  const size = Number(opt("--size", "120"));
  const seed = Number(opt("--seed", "1"));
  const raw = readFileSync(input);
  const bytes = input.endsWith(".gz") ? gunzipSync(raw) : raw;
  const fileName = basename(input).replace(/\.gz$/, "");
  const blob = new Blob([bytes]);
  const t = /\.xyz$/i.test(fileName) ? await parseExtendedXYZ(blob) : await parseLammpsDump(blob);
  const events = detectBondEvents(t);
  const chosen = sampleEvents(events, size, seed);
  const count = (list: DetectedEvent[]) => {
    const out: Record<string, number> = {};
    for (const e of list) out[e.category] = (out[e.category] ?? 0) + 1;
    return out;
  };
  const describe = (c: Record<string, number>) => Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(", ");
  const set: ReviewSet = {
    format: "gearsxr-review-set",
    version: 1,
    name: opt("--name", fileName.replace(/\.[^.]+$/, "")),
    createdAt: new Date().toISOString(),
    trajectory: { name: fileName, sha256: createHash("sha256").update(bytes).digest("hex"), numAtoms: t.numAtoms, numFrames: t.numFrames },
    detector: { name: DETECTOR_NAME, version: DETECTOR_VERSION, options: DEFAULT_DETECT_OPTIONS },
    sampling:
      `${chosen.length} of ${events.length} events (${describe(count(events))}), stratified by category with shares ` +
      `proportional to the square root of each category's count, drawn at random with seed ${seed}: ${describe(count(chosen))}.`,
    events: chosen.map(chapterId),
  };
  writeFileSync(output, JSON.stringify(set, null, 1) + "\n");
  console.log(set.sampling);
}

if (process.argv[1]?.endsWith("make_set.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
