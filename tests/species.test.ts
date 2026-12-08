import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalFormula, parseFormula, readReaxffBonds, readSpeciesOut } from "../tools/thermal/species_baseline";

test("formulas from fix reaxff/species and from Chapters compare equal", () => {
  assert.equal(canonicalFormula(parseFormula("H16O136Ca32Si48")), "Ca32H16O136Si48");
  assert.equal(canonicalFormula(parseFormula("H2O")), "H2O");
  assert.equal(canonicalFormula(new Map([["O", 1], ["H", 2]])), "H2O");
});

test("species.out is read per step, whatever the header order", () => {
  const text = [
    "#  Timestep    No_Moles    No_Specs H16O136Ca32Si48         H2O",
    "          0          41           2           1          40",
    "#  Timestep    No_Moles    No_Specs H2O H18O137Ca32Si48",
    "         40          40           2          39           1",
  ].join("\n");
  const s = readSpeciesOut(text);
  assert.equal(s.get(0), "Ca32H16O136Si48:1 H2O:40");
  assert.equal(s.get(40), "Ca32H18O137Si48:1 H2O:39");
});

test("reaxff-bonds.txt is read as frame-0 bonds plus changes, ids made 0-based", () => {
  const text = ["# header", "F 0 0", "+ 1 2 0.900", "+ 2 3 0.400", "F 1 40", "- 2 3", "+ 1 3 0.310", "F 2 80"].join("\n");
  const { history, steps } = readReaxffBonds(text, 3);
  assert.deepEqual(steps, [0, 40, 80]);
  assert.deepEqual([...history.initial].sort(), [0 * 3 + 1, 1 * 3 + 2]);
  assert.deepEqual(history.changes, [
    { frame: 1, key: 1 * 3 + 2, added: false },
    { frame: 1, key: 0 * 3 + 2, added: true },
  ]);
});
