// Claim checker for coordination (roadmap 1.5: model names on solids must be
// checkable). Two parts: the detector's own names on the tobermorite tensile
// test must all be checkable and correct, and altered copies must be caught;
// then hand-written model-style names against a small fixed event.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkClaims, type CoordinationContext } from "../src/chapterClaims";
import { claimContext, localGraph } from "../src/chapterChemistry";
import { DEFAULT_DETECT_OPTIONS, detectBondEvents } from "../src/chapterDetect";
import { loadXyz } from "./helpers";

test("the detector's coordination names are checkable and correct; altered ones are caught", async () => {
  const t = await loadXyz("public/samples/tobe.xyz");
  const events = detectBondEvents(t);
  let altered = 0;
  for (const e of events) {
    const context = claimContext(t, e, localGraph(t, e, DEFAULT_DETECT_OPTIONS.minPersistFrames));
    const r = checkClaims(e.label, e.formed, e.broken, context);
    assert.ok(r.claims > 0, `not checkable: ${e.label}`);
    assert.deepEqual(r.wrong, [], e.label);
    if (e.category !== "coordination-change") continue;
    // One more neighbor at the start, one fewer lost, a kind swapped: each is wrong.
    const m = e.label.match(/goes from (\d+) to (\d+)/)!;
    const starts = e.label.replace(`from ${m[1]} to`, `from ${Number(m[1]) + 1} to`);
    assert.ok(checkClaims(starts, e.formed, e.broken, context).wrong.length > 0, starts);
    const ends = e.label.replace(`to ${m[2]} neighbors`, `to ${Number(m[2]) + 1} neighbors`);
    assert.ok(checkClaims(ends, e.formed, e.broken, context).wrong.length > 0, ends);
    const swapped = e.label.includes("framework O")
      ? e.label.replace("framework O", "water")
      : e.label.replace(/\bwater\b/, "framework O");
    if (swapped !== e.label) assert.ok(checkClaims(swapped, e.formed, e.broken, context).wrong.length > 0, swapped);
    altered++;
  }
  assert.ok(altered > 20, `${altered} coordination events altered`);
});

// Ca1 loses water O2 and framework O3, gains hydroxyl O4; it had 7 neighbors.
// Ca1-O5 breaks and re-forms (O5 is framework O) and so appears in both lists.
const kinds: Record<number, string> = { 2: "water", 3: "framework O", 4: "hydroxyl", 5: "framework O" };
const context: CoordinationContext = {
  symbol: (a) => (a === 1 ? "Ca" : "O"),
  ligand: (a) => kinds[a] ?? "O",
  neighborsBefore: (a) => (a === 1 ? 7 : 2),
};
type P = [number, number];
const formed: P[] = [[1, 4], [1, 5]];
const broken: P[] = [[1, 2], [1, 3], [1, 5]];

const cases: Array<[string, string]> = [
  // [label, "correct/claims"]
  ["Ca1 goes from 7 to 6 neighbors", "1/1"],
  ["Ca1 coordination drops from 7 to 6", "1/1"],
  ["Ca1 goes from 8 to 7 neighbors", "0/1"],
  ["Ca1 goes from 7 to 5 neighbors", "0/1"],
  ["Ca1 changes from 7-coordinate to 6-coordinate", "1/1"],
  ["Ca1 becomes 6-coordinate", "1/1"],
  ["Ca1 becomes six-fold coordinated", "1/1"],
  ["Ca1 loses a water and a framework oxygen, gains a hydroxyl", "3/3"],
  ["Ca1 loses 3 O (1 water, 2 framework O), gains 2 O", "4/4"],
  ["Ca1 loses two water molecules", "0/1"],
  ["Ca1 gains a water", "0/1"],
  ["Ca1 releases water and picks up a hydroxyl group", "2/2"],
  ["Ca1 loses O2 and O3, gains O4", "3/3"],
  ["Ca1 loses O4", "0/1"],
  ["Ca1 loses water O3", "0/1"],
  ["Ca1 briefly loses and regains O5", "2/2"],
  ["Ca1 loses three neighbors and gains two", "1/1"],
  ["Water O2 leaves Ca1", "1/1"],
  ["O2 detaches from Ca1 while hydroxyl O4 joins Ca1", "2/2"],
  ["Hydroxyl O3 leaves Ca1", "0/1"],
  ["O4 leaves Ca1", "0/1"],
  ["Ca1-O5 bond flickers", "1/1"],
  ["Ca1-O2 bond flickers", "0/1"],
  ["Ca1-O5 bond breaks and re-forms", "1/1"],
  // Flicker wordings from gemma2:9b and qwen2.5:7b on the thermal run.
  ["O5 and Ca1 briefly bond and then separate.", "1/1"],
  ["Ca1 and O5 repeatedly form and break a bond within this range.", "1/1"],
  ["The bond between O5 and Ca1 forms and breaks repeatedly.", "1/1"],
  ["The bond between O5 and Ca1 breaks and forms again.", "1/1"],
  ["O5 and Ca1 vibrate across the cutoff distance, forming and breaking their bond repeatedly.", "1/1"],
  ["Ca1 and O5 bond repeatedly within cutoff distance", "1/1"],
  ["Ca1 and O5 bond briefly, then break again", "1/1"],
  ["Transient bond formation and breakage between Ca1 and O5.", "1/1"],
  ["Ca1–O5 transient bond fluctuation", "1/1"],
  ["Ca1 oscillates with O5", "1/1"],
  ["Ca1 with O5 bond fluctuates", "1/1"],
  ["O2 and Ca1 briefly bond and then separate.", "0/1"],
  ["Ca1 and O4 repeatedly form and break a bond", "0/1"],
  ["Ca1 swaps water O2 for hydroxyl O4", "1/1"],
  // The neighbor count belongs to the subject, not the partner just before it (gemma2:9b style).
  ["Ca1 loses water O2, going from 7 to 6 neighbors", "2/2"],
  ["Ca1 loses an O2 neighbor, going from 7 to 6 neighbors", "2/2"],
  ["Ca1 loses 1 water (O2), reducing its coordination from 7 to 6", "2/2"],
  ["Ca1 loses water O2, going from 8 to 7 neighbors", "1/2"],
  ["Ca1 loses 3 O, gains 2 O: goes from 7 to 6 neighbors", "3/3"],
  ["Ca1 loses 3 O, gains 2 O, going from 7 to 5 neighbors", "2/3"],
  // An atom right before a verb is that verb's subject (qwen2.5:7b style).
  ["Ca1 loses O2, O4 gains Ca1", "2/2"],
  ["Ca1 loses O2, O3 gains Ca1", "1/2"],
];

for (const [label, want] of cases) {
  test(`coordination claims: ${label}`, () => {
    const r = checkClaims(label, formed, broken, context);
    assert.equal(`${r.correct}/${r.claims}`, want, `wrong: ${r.wrong.join("; ")}`);
  });
}

test("without a context, only claims that need no element or ligand kind are checked", () => {
  assert.equal(checkClaims("Ca1 loses O2 and O3", formed, broken).claims, 2);
  assert.equal(checkClaims("Ca1 loses a water", formed, broken).claims, 0);
  const r = checkClaims("Ca1 goes from 7 to 6 neighbors", formed, broken);
  assert.equal(`${r.correct}/${r.claims}`, "1/1");
});
