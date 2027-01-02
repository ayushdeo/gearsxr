// Machine review (roadmap 1.3 and 1.7): evidence, controls, the bond-order
// reviewer, the model's answers and the exports the agreement tool reads.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectBondEvents } from "../src/chapterDetect";
import type { ChaptersExport } from "../src/chapterStore";
import type { ReviewSet } from "../src/reviewSet";
import type { Trajectory } from "../src/xyzParser";
import { agreementReport } from "../tools/review/agreement";
import {
  bondOrderDecision,
  buildItem,
  CONTROL_HOVER,
  describeEvidence,
  hoverTwin,
  isClearAccept,
  parseLlmAnswer,
  writeReviewer,
  type Decision,
  type Evidence,
  type EvidenceItem,
} from "../tools/review/machine_review";

/** Ca and O along x at the given distances (Å), one frame each. */
function caO(distances: number[]): Trajectory {
  const positions = new Float32Array(distances.length * 6);
  distances.forEach((d, f) => (positions[f * 6 + 3] = d));
  return {
    numFrames: distances.length,
    numAtoms: 2,
    symbols: ["Ca", "O"],
    frameSymbols: distances.flatMap(() => ["Ca", "O"]),
    positions,
    comments: distances.map(() => ""),
  };
}

const rep = (d: number, n: number) => Array<number>(n).fill(d);

// O leaves Ca for good at frame 20, at 10 fs per frame: bonded at 2.5 Å, then 3.6 Å.
const leaves = caO([...rep(2.5, 20), ...rep(3.6, 30)]);
const leaveEvent = detectBondEvents(leaves)[0];
const leaveItem = buildItem(leaves, leaveEvent, 10, null);

test("evidence: the changed pair's distances and the ion's coordination around the event", () => {
  assert.equal(leaveItem.startFrame, 20);
  assert.equal(leaveItem.from, 10);
  assert.equal(leaveItem.to, leaveItem.endFrame + 10);
  assert.equal(leaveItem.pairs.length, 1);
  const p = leaveItem.pairs[0];
  assert.deepEqual(p.symbols, ["Ca", "O"]);
  assert.equal(p.cutoff, 3.1);
  assert.equal(p.distances[0], 2.5);
  assert.equal(p.distances.at(-1), 3.6);
  assert.deepEqual(leaveItem.coordination.map((c) => [c.symbol, c.counts[0], c.counts.at(-1)]), [["Ca", 1, 0]]);
});

test("evidence text: numbers and the cutoff, not the detector's name or category", () => {
  const text = describeEvidence(leaveItem, 10);
  assert.match(text, /Pair Ca0–O1/);
  assert.match(text, /Cutoff 3\.10 Å/);
  assert.match(text, /Lowest 2\.50 Å, highest 3\.60 Å/);
  assert.match(text, /values every 20 fs from -100 to/);
  assert.ok(!text.includes(leaveItem.label), "no detector name");
  assert.ok(!text.includes(leaveItem.category), "no detector category");
});

test("controls: a clear swing is a clear accept; its twin hovers at the cutoff", () => {
  assert.ok(isClearAccept(leaveItem.pairs));
  assert.ok(!isClearAccept([{ cutoff: 3.1, distances: [3.0, 3.05, 3.2, 3.25] }]));
  const twin = hoverTwin({ ...leaveItem, control: "accepted" });
  assert.equal(twin.id, `${leaveItem.id}#hover`);
  assert.equal(twin.control, "rejected");
  assert.equal(twin.synthetic, true);
  const s = twin.pairs[0].distances.map((d) => d - 3.1);
  assert.ok(s.every((x) => Math.abs(x) <= CONTROL_HOVER + 1e-9));
  // Same shape: each distance stays on the same side of the cutoff.
  leaveItem.pairs[0].distances.forEach((d, k) => assert.equal(Math.sign(d - 3.1), Math.sign(s[k])));
  assert.ok(!isClearAccept(twin.pairs));
});

/** A one-pair item over frames 0..n-1 with the event at [start, end]. */
function item(start: number, end: number, n: number): EvidenceItem {
  return {
    ...leaveItem,
    startFrame: start,
    endFrame: end,
    from: 0,
    to: n - 1,
    pairs: [{ ...leaveItem.pairs[0], a: 0, b: 1, distances: rep(3, n) }],
  };
}
const orders = (series: number[]) => new Map([["0-1", series]]);

test("bond orders: a lasting break is accepted as a coordination change", () => {
  const d = bondOrderDecision(item(10, 10, 21), orders([...rep(0.3, 10), ...rep(0, 11)]), 10);
  assert.equal(d.status, "accepted");
  assert.equal(d.category, "coordination-change");
  assert.match(d.note, /bond order 0–0\.3/);
});

test("bond orders: an excursion that holds 30 fs and returns is accepted as transient", () => {
  const d = bondOrderDecision(item(10, 13, 24), orders([...rep(0.3, 10), ...rep(0, 3), ...rep(0.3, 11)]), 10);
  assert.equal(d.status, "accepted");
  assert.equal(d.category, "transient");
});

test("bond orders: a 20 fs dip, or one that never reaches 0.01, is rejected", () => {
  assert.equal(bondOrderDecision(item(10, 12, 23), orders([...rep(0.3, 10), ...rep(0, 2), ...rep(0.3, 11)]), 10).status, "rejected");
  assert.equal(bondOrderDecision(item(10, 10, 21), orders([...rep(0.3, 10), ...rep(0.03, 11)]), 10).status, "rejected");
});

test("bond orders: a pair with no bond order on either side of a 3.10 Å crossing is rejected", () => {
  const d = bondOrderDecision(item(10, 10, 21), orders(rep(0, 21)), 10);
  assert.equal(d.status, "rejected");
  assert.match(d.note, /no sustained change/);
});

test("bond orders: the threshold can be changed", () => {
  const series = [...rep(0.08, 10), ...rep(0, 11)];
  assert.equal(bondOrderDecision(item(10, 10, 21), orders(series), 10, 0.05).status, "accepted");
  assert.equal(bondOrderDecision(item(10, 10, 21), orders(series), 10, 0.1).status, "rejected");
});

test("model answers: JSON, JSON inside text, and answers that are not usable", () => {
  assert.deepEqual(parseLlmAnswer('{"decision":"accept","category":"transient","reason":"x"}'), { status: "accepted", category: "transient", note: "x" });
  assert.deepEqual(parseLlmAnswer('Sure: {"decision":"Reject","category":"coordination-change","reason":"hovers"} done'), {
    status: "rejected",
    category: "coordination-change",
    note: "hovers",
  });
  assert.equal(parseLlmAnswer('{"decision":"maybe","category":"transient"}'), null);
  assert.equal(parseLlmAnswer('{"decision":"accept","category":"vibration"}'), null);
  assert.equal(parseLlmAnswer("no"), null);
});

test("exports: set events only, the category only when it differs, and the agreement tool reads them", () => {
  const set: ReviewSet = {
    format: "gearsxr-review-set",
    version: 1,
    name: "unit",
    createdAt: "",
    trajectory: { name: "t.dump", sha256: null, numAtoms: 2, numFrames: 50 },
    detector: { name: "bond-diff", version: 6, options: {} as ReviewSet["detector"]["options"] },
    sampling: "one event",
    events: [leaveItem.id],
  };
  const control = { ...leaveItem, id: "ctl", control: "accepted" as const };
  const ev: Evidence = {
    format: "gearsxr-machine-review",
    version: 1,
    set,
    trajectory: { name: "t.dump", sha256: null, sizeBytes: 1, numFrames: 50, numAtoms: 2 },
    fsPerFrame: 10,
    windowFs: 100,
    controls: "",
    items: [leaveItem, control],
  };
  const dir = mkdtempSync(join(tmpdir(), "machine-review-"));
  const same: Decision = { status: "accepted", category: leaveItem.category, note: "a" };
  const other: Decision = { status: "rejected", category: "transient", note: "b" };
  writeReviewer(dir, ev, "one", new Map([[leaveItem.id, same], ["ctl", same]]));
  writeReviewer(dir, ev, "two", new Map([[leaveItem.id, other]]));
  const one = JSON.parse(readFileSync(join(dir, "exports", "one.chapters.json"), "utf8")) as ChaptersExport;
  const two = JSON.parse(readFileSync(join(dir, "exports", "two.chapters.json"), "utf8")) as ChaptersExport;
  assert.deepEqual(one.events.map((e) => e.id), [leaveItem.id]);
  assert.equal(one.events[0].humanCategory, null);
  assert.equal(two.events[0].humanCategory, "transient");
  assert.equal(one.reviewSet, "unit");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "controls", "one.json"), "utf8")).decisions.ctl.status, "accepted");
  const toReviewer = (doc: ChaptersExport) => ({ name: doc.annotator, events: new Map(doc.events.map((e) => [e.id, e])) });
  const { reviewedSet } = agreementReport(set, [toReviewer(one), toReviewer(two)]);
  assert.equal(reviewedSet.events[0].consensus, "disagree");
});
