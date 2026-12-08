// Agreement statistics for the reviewed sets (roadmap milestones 1.7, 2.7, P4).

/**
 * Cohen's kappa for two raters on the same items, any number of labels.
 * kappa = (po - pe) / (1 - pe), po the observed agreement, pe the agreement
 * expected by chance from each rater's label frequencies. 1 when both raters
 * use a single identical label throughout (no disagreement possible or seen).
 */
export function cohenKappa<T>(a: T[], b: T[]): { n: number; observed: number; kappa: number } {
  if (a.length !== b.length) throw new Error("Both raters must label the same items");
  const n = a.length;
  if (n === 0) return { n, observed: NaN, kappa: NaN };
  const labels = [...new Set([...a, ...b])];
  const observed = a.filter((x, i) => x === b[i]).length / n;
  const expected = labels.reduce((sum, l) => sum + (a.filter((x) => x === l).length / n) * (b.filter((x) => x === l).length / n), 0);
  const kappa = expected === 1 ? 1 : (observed - expected) / (1 - expected);
  return { n, observed, kappa };
}

/**
 * Fleiss' kappa for any number of raters. `counts[i][j]` is how many raters
 * gave item i label j; every item must have the same number of ratings.
 */
export function fleissKappa(counts: number[][]): { n: number; raters: number; kappa: number } {
  const n = counts.length;
  if (n === 0) return { n, raters: 0, kappa: NaN };
  const raters = counts[0].reduce((s, c) => s + c, 0);
  if (raters < 2 || counts.some((row) => row.reduce((s, c) => s + c, 0) !== raters)) {
    throw new Error("Every item needs the same number of ratings, at least 2");
  }
  const k = counts[0].length;
  const p = Array.from({ length: k }, (_, j) => counts.reduce((s, row) => s + row[j], 0) / (n * raters));
  const pBar = counts.reduce((s, row) => s + (row.reduce((t, c) => t + c * c, 0) - raters) / (raters * (raters - 1)), 0) / n;
  const pe = p.reduce((s, x) => s + x * x, 0);
  return { n, raters, kappa: pe === 1 ? 1 : (pBar - pe) / (1 - pe) };
}

/** Landis and Koch's words for a kappa value. */
export function kappaWords(kappa: number): string {
  if (!Number.isFinite(kappa)) return "n/a";
  if (kappa < 0) return "poor";
  if (kappa <= 0.2) return "slight";
  if (kappa <= 0.4) return "fair";
  if (kappa <= 0.6) return "moderate";
  if (kappa <= 0.8) return "substantial";
  return "almost perfect";
}
