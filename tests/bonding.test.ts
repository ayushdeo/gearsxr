// Roadmap milestone 1.2: bonding rules per element pair. Pass test: on the
// equilibrium tobermorite frame, every Si has 4 O neighbors, Ca coordination
// matches the crystal (sevenfold in tobermorite 11 Å, Ca4Si6O15(OH)2·5H2O,
// the sample's composition), and there are no Ca-Ca or Si-Si bonds.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bondCutoff, computeBonds } from "../src/bonds";
import { makeCell } from "../src/cell";
import { loadXyz } from "./helpers";

async function tobermoriteBonds() {
  const t = await loadXyz("public/samples/tobermorite.xyz");
  const symbols = t.frameSymbols.slice(0, t.numAtoms);
  const bonds = computeBonds(t.positions, 0, t.numAtoms, symbols, t.cells![0]);
  const neighbors = symbols.map(() => [] as string[]);
  for (const { a, b } of bonds) {
    neighbors[a].push(symbols[b]);
    neighbors[b].push(symbols[a]);
  }
  const pairs = new Map<string, number>();
  for (const { a, b } of bonds) {
    const key = [symbols[a], symbols[b]].sort().join("-");
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  return { symbols, neighbors, pairs };
}

test("tobermorite: every Si has exactly 4 O neighbors", async () => {
  const { symbols, neighbors } = await tobermoriteBonds();
  const silicon = symbols.flatMap((s, i) => (s === "Si" ? [neighbors[i]] : []));
  assert.equal(silicon.length, 192);
  for (const n of silicon) assert.deepEqual(n, ["O", "O", "O", "O"]);
});

test("tobermorite: every Ca is sevenfold, bonded only to O", async () => {
  const { symbols, neighbors } = await tobermoriteBonds();
  const calcium = symbols.flatMap((s, i) => (s === "Ca" ? [neighbors[i]] : []));
  assert.equal(calcium.length, 128);
  for (const n of calcium) assert.deepEqual(n, new Array(7).fill("O"));
});

test("tobermorite: no bonds between cations or from Ca to H", async () => {
  const { pairs } = await tobermoriteBonds();
  for (const key of ["Ca-Ca", "Ca-Si", "Si-Si", "Ca-H"]) assert.equal(pairs.get(key) ?? 0, 0, key);
  // What is left: the silicate framework, Ca-O polyhedra and O-H.
  assert.deepEqual(Object.fromEntries([...pairs].sort()), { "Ca-O": 896, "H-O": 384, "O-Si": 768 });
});

test("covalent crystals keep their bonds: diamond-cubic silicon is fourfold", () => {
  const a = 5.431;
  const basis = [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]].flatMap(([x, y, z]) => [
    [x, y, z],
    [x + 0.25, y + 0.25, z + 0.25],
  ]);
  const positions = new Float32Array(basis.flat().map((f) => f * a));
  const symbols = basis.map(() => "Si");
  const bonds = computeBonds(positions, 0, 8, symbols, makeCell([a, 0, 0, 0, a, 0, 0, 0, a]));
  assert.equal(bonds.length, 16, "8 atoms x 4 neighbors / 2");
});

test("ionic metals bond only to anions", () => {
  for (const metal of ["Na", "Mg", "Ca", "K"]) {
    for (const other of ["Ca", "Na", "Si", "Al", "C", "H"]) assert.equal(bondCutoff(metal, other), 0, `${metal}-${other}`);
    for (const anion of ["O", "Cl", "F", "N"]) assert.ok(bondCutoff(metal, anion) > 0, `${metal}-${anion}`);
  }
});

test("molecular chemistry is unchanged by the pair rules", () => {
  // The Transition1x benchmark (C, H, N, O) depends on these staying as they were.
  assert.equal(bondCutoff("C", "H"), (0.76 + 0.31) * 1.2);
  assert.equal(bondCutoff("N", "O"), bondCutoff("O", "N"));
  assert.equal(bondCutoff("H", "H"), 0.85);
  assert.equal(bondCutoff("Ca", "O"), 3.1);
});
