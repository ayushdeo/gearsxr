// Roadmap milestone 1.3: categories for solids. Pass test: fewer than 10% of
// tobermorite events are still called "ring change". (The second half,
// agreement with reviewers on at least 85% of events, needs the reviewed set
// of milestone 1.7.)

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkClaims } from "../src/chapterClaims";
import { detectBondEvents } from "../src/chapterDetect";
import type { Trajectory } from "../src/xyzParser";
import { loadXyz } from "./helpers";

/** A non-periodic trajectory from per-frame coordinates. */
function trajectory(symbols: string[], frames: number[][][]): Trajectory {
  return {
    numFrames: frames.length,
    numAtoms: symbols.length,
    symbols,
    frameSymbols: frames.flatMap(() => symbols),
    positions: new Float32Array(frames.flat(2)),
    comments: frames.map(() => ""),
  };
}

const ramp = (frame: number, from: number, to: number) => Math.min(Math.max((frame - from) / (to - from), 0), 1);

test("the tobermorite tensile test: every event is one Ca changing neighbors", async () => {
  const t = await loadXyz("public/samples/tobe.xyz");
  const events = detectBondEvents(t);
  assert.ok(events.length > 50, `${events.length} events`);
  const ring = events.filter((e) => e.category === "ring-change").length;
  assert.ok(ring / events.length < 0.1, `${ring} of ${events.length} still "ring change"`);
  // Ions that end with different neighbors are coordination changes; ions
  // that lose and regain the same oxygens are transient.
  assert.ok(events.every((e) => e.category === "coordination-change" || e.category === "transient"));
  const ions = events.map((e) => e.atoms.filter((a) => t.symbols[a] === "Ca"));
  assert.ok(ions.every((list) => list.length === 1), "one ion per event");
  for (const e of events) {
    assert.deepEqual(checkClaims(e.label, e.formed, e.broken).wrong, [], e.label);
    if (e.category !== "coordination-change") continue;
    // The neighbor counts in the name add up: after = before - lost + gained.
    const m = e.label.match(/goes from (\d+) to (\d+) neighbors/)!;
    assert.equal(Number(m[1]) - e.broken.length + e.formed.length, Number(m[2]), e.label);
  }
});

test("tobe.xyz keeps atom identity: its IDs sit in the last column, after undeclared extra columns", async () => {
  const t = await loadXyz("public/samples/tobe.xyz");
  for (let f = 1; f < t.numFrames; f++) {
    for (let i = 0; i < t.numAtoms; i++) {
      assert.equal(t.frameSymbols[f * t.numAtoms + i], t.symbols[i], `frame ${f} atom ${i}`);
    }
  }
});

test("a water molecule leaving a Ca ion is a coordination change", () => {
  // Ca with six waters at 2.4 Å; the +x water drifts out to 4.4 Å over frames 10-30.
  const directions = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const symbols = ["Ca", ...directions.flatMap(() => ["O", "H", "H"])];
  const frames = Array.from({ length: 40 }, (_, f) => {
    const atoms = [[0, 0, 0]];
    directions.forEach((dir, k) => {
      const r = 2.4 + (k === 0 ? 2 * ramp(f, 10, 30) : 0);
      const o = dir.map((c) => c * r);
      const side = dir[0] !== 0 ? [0, 1, 0] : [1, 0, 0];
      atoms.push(o, o.map((c, i) => c + 0.59 * dir[i] + 0.76 * side[i]), o.map((c, i) => c + 0.59 * dir[i] - 0.76 * side[i]));
    });
    return atoms;
  });
  const events = detectBondEvents(trajectory(symbols, frames));
  assert.equal(events.length, 1);
  assert.equal(events[0].category, "coordination-change");
  assert.equal(events[0].label, "Ca0 goes from 6 to 5 neighbors: loses 1 water");
});

test("a Si-O-Si bridge breaking is a bridge change", () => {
  // Two SiO4 units sharing O1; the second unit pulls away by 2 Å over frames 10-30.
  const symbols = ["Si", "O", "O", "O", "O", "Si", "O", "O", "O"];
  const frames = Array.from({ length: 40 }, (_, f) => {
    const dx = 2 * ramp(f, 10, 30);
    return [
      [0, 0, 0], [1.62, 0, 0], [-1.62, 0, 0], [0, 1.62, 0], [0, -1.62, 0],
      [3.24 + dx, 0, 0], [4.86 + dx, 0, 0], [3.24 + dx, 1.62, 0], [3.24 + dx, -1.62, 0],
    ];
  });
  const events = detectBondEvents(trajectory(symbols, frames));
  assert.equal(events.length, 1);
  assert.equal(events[0].category, "bridge-change");
  assert.deepEqual(events[0].broken, [[1, 5]]);
});

test("a bond that breaks and re-forms is transient, named in the order it happened", () => {
  const symbols = ["O", "H", "H"];
  // O0-H1 stretched past its cutoff for frames 10-15; H2 stays bonded.
  const breaks = Array.from({ length: 30 }, (_, f) => [[0, 0, 0], [f >= 10 && f < 16 ? 1.4 : 0.96, 0, 0], [0, 0.96, 0]]);
  const [first] = detectBondEvents(trajectory(symbols, breaks));
  assert.equal(first.category, "transient");
  assert.equal(first.label, "O0–H1 bond breaks and re-forms");
  // O0 and H1 start apart, touch for frames 10-15, then part again.
  const touches = Array.from({ length: 30 }, (_, f) => [[0, 0, 0], [f >= 10 && f < 16 ? 0.96 : 1.6, 0, 0], [0, 0.96, 0]]);
  const [second] = detectBondEvents(trajectory(symbols, touches));
  assert.equal(second.category, "transient");
  assert.equal(second.label, "O0–H1 bond forms and breaks again");
});
