// Two cutoffs and femtosecond settings (roadmap milestone 2.2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { bondCutoff } from "../src/bonds";
import { DEFAULT_DETECT_OPTIONS, detectBondEvents, frameOptions } from "../src/chapterDetect";
import type { Trajectory } from "../src/xyzParser";

/** Two atoms along x, at the given distances (Å), one frame each. */
function pair(a: string, b: string, distances: number[]): Trajectory {
  const positions = new Float32Array(distances.length * 6);
  distances.forEach((d, f) => (positions[f * 6 + 3] = d));
  return {
    numFrames: distances.length,
    numAtoms: 2,
    symbols: [a, b],
    frameSymbols: distances.flatMap(() => [a, b]),
    positions,
    comments: distances.map(() => ""),
  };
}

const cut = bondCutoff("Ca", "O"); // 3.10 Å
// Bonded, then hovering just past the cutoff for 4-frame stretches, then far away.
const hovering = [
  ...Array(10).fill(2.6),
  ...Array(4).fill(cut * 1.03),
  ...Array(4).fill(cut * 0.98),
  ...Array(4).fill(cut * 1.04),
  ...Array(4).fill(cut * 0.97),
  ...Array(10).fill(cut * 1.3),
];

test("one cutoff: every hover past the cutoff that lasts is a break and a re-formation", () => {
  const events = detectBondEvents(pair("Ca", "O", hovering));
  const changes = events.flatMap((e) => [...e.formed, ...e.broken]).length;
  assert.equal(changes, 5, events.map((e) => e.label).join("; "));
});

test("two cutoffs: the hovering is ignored and only the real break counts, where it starts", () => {
  const events = detectBondEvents(pair("Ca", "O", hovering), { ...DEFAULT_DETECT_OPTIONS, breakFactor: 1.1 });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].broken, [[0, 1]]);
  assert.deepEqual(events[0].formed, []);
  assert.equal(events[0].startFrame, 26);
});

test("two cutoffs: a bond forms only within the lower cutoff", () => {
  const between = [...Array(10).fill(cut * 1.5), ...Array(10).fill(cut * 1.05), ...Array(10).fill(cut * 0.9)];
  const events = detectBondEvents(pair("Ca", "O", between), { ...DEFAULT_DETECT_OPTIONS, breakFactor: 1.1 });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].formed, [[0, 1]]);
  assert.equal(events[0].startFrame, 20);
});

test("femtosecond settings convert to frames at the saving interval", () => {
  const at = (fsPerFrame: number) => {
    const o = frameOptions({ ...DEFAULT_DETECT_OPTIONS, fsPerFrame });
    return [o.minPersistFrames, o.groupWindowFrames, o.transferWindowFrames];
  };
  assert.deepEqual(at(10), [3, 10, 30]); // the frame defaults are these at 10 fs
  assert.deepEqual(at(5), [6, 20, 60]);
  assert.deepEqual(at(7), [5, 14, 43]); // persistence rounds up: 5 x 7 fs >= 30 fs
  assert.deepEqual(at(50), [1, 2, 6]);
  // Without a time step the frame counts are used as given.
  assert.deepEqual(frameOptions(DEFAULT_DETECT_OPTIONS), DEFAULT_DETECT_OPTIONS);
});

test("the same motion saved every 5 fs and every 10 fs gives the same events", () => {
  // A C-H bond that stretches past its cutoff for 15 fs (too short), comes back,
  // then breaks for good at 400 fs. Distance as a function of time in fs.
  const ch = bondCutoff("C", "H");
  const distance = (t: number) => (t >= 400 ? ch * 1.4 : t >= 200 && t < 215 ? ch * 1.2 : ch * 0.85);
  const sampled = (dt: number) => pair("C", "H", Array.from({ length: 600 / dt }, (_, f) => distance(f * dt)));
  const run = (dt: number) =>
    detectBondEvents(sampled(dt), { ...DEFAULT_DETECT_OPTIONS, fsPerFrame: dt }).map((e) => [e.startFrame * dt, e.label]);
  assert.deepEqual(run(5), [[400, "C0–H1 bond breaks"]]);
  assert.deepEqual(run(10), run(5));
  // A duration is only known to within a frame: 3 samples 10 fs apart pass a 30 fs rule even if
  // the state lasted just over 20 fs. In frames, 3 frames at 5 fs is 15 fs, so the stretch counts
  // (one event: the bond breaks and re-forms), then the real break.
  assert.equal(detectBondEvents(sampled(5)).length, 2);
});
