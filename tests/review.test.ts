import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { DetectedEvent } from "../src/chapterDetect";
import { buildExport, toChapters, type ChaptersExport } from "../src/chapterStore";
import { parseReviewSet, type ReviewSet } from "../src/reviewSet";
import { analyse, readReviewer } from "../tools/review/agreement";
import { cohenKappa, fleissKappa } from "../tools/review/kappa";
import { allocate, sampleEvents } from "../tools/review/make_set";

test("Cohen's kappa: 50 items, 20 yes/yes, 5 yes/no, 10 no/yes, 15 no/no gives 0.4", () => {
  const a = [...Array(25).fill("y"), ...Array(25).fill("n")];
  const b = [...Array(20).fill("y"), ...Array(5).fill("n"), ...Array(10).fill("y"), ...Array(15).fill("n")];
  const k = cohenKappa(a, b);
  assert.equal(k.n, 50);
  assert.ok(Math.abs(k.observed - 0.7) < 1e-12);
  assert.ok(Math.abs(k.kappa - 0.4) < 1e-12);
  assert.equal(cohenKappa(["y", "y"], ["y", "y"]).kappa, 1);
});

test("Fleiss' kappa: the 10-item, 14-rater textbook example gives 0.210", () => {
  const counts = [
    [0, 0, 0, 0, 14], [0, 2, 6, 4, 2], [0, 0, 3, 5, 6], [0, 3, 9, 2, 0], [2, 2, 8, 1, 1],
    [7, 7, 0, 0, 0], [3, 2, 6, 3, 0], [2, 5, 3, 2, 2], [6, 5, 2, 1, 0], [0, 2, 2, 3, 7],
  ];
  assert.ok(Math.abs(fleissKappa(counts).kappa - 0.21) < 0.001);
  // Every item needs the same number of ratings.
  assert.throws(() => fleissKappa([[1, 0], [2, 0]]));
});

const fakeEvent = (startFrame: number, category: string, a: number): DetectedEvent =>
  ({ kind: "bond-break", startFrame, endFrame: startFrame + 2, atoms: [a, a + 1], formed: [], broken: [[a, a + 1]], label: `e${a}`, category }) as unknown as DetectedEvent;

test("sampling is stratified, sized, reproducible and in frame order", () => {
  const events = [
    ...Array.from({ length: 900 }, (_, i) => fakeEvent(i, "transient", i * 2)),
    ...Array.from({ length: 400 }, (_, i) => fakeEvent(i, "coordination-change", 5000 + i * 2)),
    ...Array.from({ length: 4 }, (_, i) => fakeEvent(i, "bridge-change", 9000 + i * 2)),
  ];
  const quota = allocate({ transient: 900, "coordination-change": 400, "bridge-change": 4 }, 120);
  assert.equal(Object.values(quota).reduce((s, n) => s + n, 0), 120);
  assert.ok(quota["bridge-change"] >= 1 && quota.transient > quota["coordination-change"]);
  const one = sampleEvents(events, 120, 1);
  assert.equal(one.length, 120);
  assert.deepEqual(one, sampleEvents(events, 120, 1));
  assert.notDeepEqual(one, sampleEvents(events, 120, 2));
  assert.ok(one.every((e, i) => i === 0 || e.startFrame >= one[i - 1].startFrame));
  assert.equal(sampleEvents(events.slice(0, 10), 120, 1).length, 10);
});

test("the committed tobermorite set is a valid set of at least 100 events", () => {
  const set = parseReviewSet(readFileSync("bench/review/tobermorite-300K/review-set.json", "utf8"));
  assert.ok(set);
  assert.ok(set.events.length >= 100);
  assert.equal(new Set(set.events).size, set.events.length);
  assert.equal(parseReviewSet('{"format":"gearsxr-chapters"}'), null);
});

test("agreement: kappa, consensus and the category check from two reviewers' exports", () => {
  const events = Array.from({ length: 120 }, (_, i) => fakeEvent(i * 5, i % 2 ? "transient" : "coordination-change", i * 2));
  const chapters = toChapters(events);
  const set: ReviewSet = {
    format: "gearsxr-review-set", version: 1, name: "test-set", createdAt: "", sampling: "",
    trajectory: { name: "t.dump", sha256: "abc", numAtoms: 300, numFrames: 700 },
    detector: { name: "bond-diff", version: 6, options: { minPersistFrames: 3, groupWindowFrames: 10, transferWindowFrames: 30, jumpThreshold: 2.5 } },
    events: chapters.map((c) => c.id),
  };
  const info = { name: "t.dump", sha256: "abc", sizeBytes: 1, numFrames: 700, numAtoms: 300 };
  const review = (who: string, decide: (i: number) => "accepted" | "rejected", recategorize: (i: number) => boolean) => {
    const mine = toChapters(events).map((c, i) => ({
      ...c, status: decide(i), humanCategory: recategorize(i) ? ("other" as const) : null,
    }));
    return buildExport(info, set.detector.options, mine, who, "test-set");
  };
  // Alice accepts the coordination changes; Bob does too, except 6 of them.
  const alice = review("alice", (i) => (i % 2 ? "rejected" : "accepted"), () => false);
  const bob = review("bob", (i) => (i % 2 || i < 12 ? "rejected" : "accepted"), (i) => i === 20);
  const a = analyse(set, [readReviewer(set, alice, "a.json"), readReviewer(set, bob, "b.json")]);
  assert.equal(a.pass.events.value, 120);
  assert.equal(a.pairs[0].n, 120);
  assert.ok(Math.abs(a.pairs[0].observed - 114 / 120) < 1e-12);
  assert.ok(a.pass.kappa.ok && a.pass.kappa.value > 0.85 && a.pass.kappa.value < 0.95);
  assert.equal(a.events.filter((e) => e.consensus === "disagree").length, 6);
  assert.equal(a.acceptedReviews, 60 + 54);
  assert.equal(a.categoryKept, 60 + 53);
  assert.throws(() => readReviewer({ ...set, name: "other" }, alice, "a.json"), /review set/);
  assert.throws(() => readReviewer(set, { ...alice, trajectory: { ...info, sha256: "zzz" } } as ChaptersExport, "a.json"), /different trajectory/);
});
