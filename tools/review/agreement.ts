// Agreement between reviewers on a review set, and the reviewed set itself
// (roadmap milestone 1.7; the category check is the second half of 1.3).
//
//   npx tsx tools/review/agreement.ts <review-set.json> <out dir> <export.json> <export.json> [...]
//
// Each export is what one reviewer downloads from the Chapters panel after
// loading the set (Export button). Writes:
//   <out dir>/report.md        agreement, pass tests, disagreements
//   <out dir>/reviewed-set.json  every event with each reviewer's decision and the consensus
//
// Pass tests: at least 100 events decided by at least 2 reviewers; Cohen's
// kappa >= 0.6 on accept/reject (Fleiss' kappa when 3 or more reviewed the same
// events); and, for 1.3, reviewers keep the detector's category on at least 85%
// of the events they accept.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChaptersExport } from "../../src/chapterStore";
import { parseReviewSet, type ReviewSet } from "../../src/reviewSet";
import { cohenKappa, fleissKappa, kappaWords } from "./kappa";

type ExportEvent = ChaptersExport["events"][number];
type Decision = "accepted" | "rejected";

export interface Reviewer {
  name: string;
  events: Map<string, ExportEvent>;
}

/** Checks an export against the set; returns the reviewer or throws with the reason. */
export function readReviewer(set: ReviewSet, doc: ChaptersExport, file: string): Reviewer {
  if (doc.format !== "gearsxr-chapters") throw new Error(`${file}: not a Chapters export`);
  if (doc.reviewSet !== set.name) throw new Error(`${file}: made for review set "${doc.reviewSet ?? "(none)"}", not "${set.name}"`);
  if (doc.detector.version !== set.detector.version) throw new Error(`${file}: detector version ${doc.detector.version}, the set uses ${set.detector.version}`);
  if (set.trajectory.sha256 && doc.trajectory.sha256 && doc.trajectory.sha256 !== set.trajectory.sha256) {
    throw new Error(`${file}: reviewed a different trajectory file than the set was made from`);
  }
  const ids = new Set(set.events);
  const events = new Map(doc.events.filter((e) => ids.has(e.id)).map((e) => [e.id, e]));
  return { name: doc.annotator || file, events };
}

const decided = (e: ExportEvent | undefined): Decision | null => (e && e.status !== "pending" ? e.status : null);

export function analyse(set: ReviewSet, reviewers: Reviewer[]) {
  const names = reviewers.map((r) => r.name);
  if (new Set(names).size !== names.length) throw new Error(`Two exports have the same reviewer name: ${names.join(", ")}`);

  const pairs: Array<{ a: string; b: string; n: number; observed: number; kappa: number }> = [];
  for (let i = 0; i < reviewers.length; i++) {
    for (let j = i + 1; j < reviewers.length; j++) {
      const both = set.events.filter((id) => decided(reviewers[i].events.get(id)) && decided(reviewers[j].events.get(id)));
      const k = cohenKappa(
        both.map((id) => decided(reviewers[i].events.get(id))),
        both.map((id) => decided(reviewers[j].events.get(id))),
      );
      pairs.push({ a: reviewers[i].name, b: reviewers[j].name, ...k });
    }
  }
  const decidedByAll = set.events.filter((id) => reviewers.every((r) => decided(r.events.get(id))));
  const fleiss =
    reviewers.length >= 3 && decidedByAll.length
      ? fleissKappa(decidedByAll.map((id) => {
          const acc = reviewers.filter((r) => decided(r.events.get(id)) === "accepted").length;
          return [acc, reviewers.length - acc];
        }))
      : null;

  const events = set.events.map((id) => {
    const reviews = reviewers
      .map((r) => ({ reviewer: r.name, event: r.events.get(id) }))
      .filter((x): x is { reviewer: string; event: ExportEvent } => !!x.event && x.event.status !== "pending");
    const base = reviewers.map((r) => r.events.get(id)).find(Boolean);
    const statuses = new Set(reviews.map((r) => r.event.status));
    const consensus = reviews.length < 2 ? "too few reviews" : statuses.size === 1 ? [...statuses][0] : "disagree";
    return {
      id,
      found: !!base,
      category: base?.category ?? null,
      startFrame: base?.startFrame ?? null,
      endFrame: base?.endFrame ?? null,
      atoms: base?.atoms ?? [],
      formed: base?.formed ?? [],
      broken: base?.broken ?? [],
      detectorLabel: base?.detectorLabel ?? null,
      reviews: reviews.map(({ reviewer, event }) => ({
        reviewer,
        status: event.status,
        category: event.humanCategory ?? event.category,
        name: event.humanLabel,
        note: event.note,
        reviewedAt: event.reviewedAt,
      })),
      consensus,
    };
  });

  // 1.3: of the events a reviewer accepts, how often they keep the detector's category.
  const accepted = events.flatMap((e) => e.reviews.filter((r) => r.status === "accepted").map((r) => ({ e, r })));
  const categoryKept = accepted.filter(({ e, r }) => r.category === e.category).length;
  const categoryByReviewer = reviewers.map((rv) => {
    const mine = accepted.filter(({ r }) => r.reviewer === rv.name);
    return { reviewer: rv.name, accepted: mine.length, kept: mine.filter(({ e, r }) => r.category === e.category).length };
  });

  const twoOrMore = events.filter((e) => e.reviews.length >= 2).length;
  const headlineKappa = fleiss ? fleiss.kappa : pairs.length === 1 ? pairs[0].kappa : Math.min(...pairs.map((p) => p.kappa));
  const pass = {
    events: { value: twoOrMore, need: 100, ok: twoOrMore >= 100 },
    kappa: { value: headlineKappa, need: 0.6, ok: Number.isFinite(headlineKappa) && headlineKappa >= 0.6 },
    category: { value: accepted.length ? categoryKept / accepted.length : NaN, need: 0.85, ok: accepted.length > 0 && categoryKept / accepted.length >= 0.85 },
  };
  return { names, pairs, fleiss, decidedByAll: decidedByAll.length, events, categoryKept, acceptedReviews: accepted.length, categoryByReviewer, pass };
}

/** The report lines and the reviewed set for a set and its reviewers. */
export function agreementReport(set: ReviewSet, reviewers: Reviewer[]) {
  const a = analyse(set, reviewers);

  const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "n/a");
  const mark = (ok: boolean) => (ok ? "pass" : "not yet");
  const count = (key: string) => a.events.filter((e) => e.consensus === key).length;
  const lines = [
    `# Review agreement: ${set.name}`,
    ``,
    `${set.events.length} events from ${set.trajectory.name}. ${set.sampling}`,
    `Reviewers: ${a.names.join(", ")}.`,
    ``,
    `| Pass test | Value | Needed | |`,
    `|---|---|---|---|`,
    `| Events with decisions from at least 2 reviewers | ${a.pass.events.value} | ≥ ${a.pass.events.need} | ${mark(a.pass.events.ok)} |`,
    `| ${a.fleiss ? "Fleiss'" : "Cohen's"} κ, accept or reject | ${a.pass.kappa.value.toFixed(2)} (${kappaWords(a.pass.kappa.value)}) | ≥ 0.6 | ${mark(a.pass.kappa.ok)} |`,
    `| Detector's category kept on accepted events (1.3) | ${pct(a.pass.category.value)} (${a.categoryKept} of ${a.acceptedReviews}) | ≥ 85% | ${mark(a.pass.category.ok)} |`,
    ``,
    `| Reviewers | Events both decided | Agreement | Cohen's κ |`,
    `|---|---|---|---|`,
    ...a.pairs.map((p) => `| ${p.a}, ${p.b} | ${p.n} | ${pct(p.observed)} | ${p.kappa.toFixed(2)} |`),
    ...(a.fleiss ? [``, `Fleiss' κ over the ${a.fleiss.n} events all ${a.fleiss.raters} reviewers decided: ${a.fleiss.kappa.toFixed(2)}.`] : []),
    ``,
    `| Consensus | Events |`,
    `|---|---|`,
    `| All accept | ${count("accepted")} |`,
    `| All reject | ${count("rejected")} |`,
    `| Disagree | ${count("disagree")} |`,
    `| Fewer than 2 decisions | ${count("too few reviews")} |`,
    ``,
    `| Reviewer | Accepted | Detector's category kept |`,
    `|---|---|---|`,
    ...a.categoryByReviewer.map((r) => `| ${r.reviewer} | ${r.accepted} | ${r.kept} (${pct(r.kept / r.accepted)}) |`),
  ];
  const disagreements = a.events.filter((e) => e.consensus === "disagree");
  if (disagreements.length) {
    lines.push(``, `## Disagreements`, ``, `| Event | Category | Detector's name | Decisions |`, `|---|---|---|---|`);
    for (const e of disagreements) {
      const who = e.reviews.map((r) => `${r.reviewer}: ${r.status}${r.note ? ` ("${r.note.replace(/\|/g, "/")}")` : ""}`).join("; ");
      lines.push(`| frames ${e.startFrame}–${e.endFrame} | ${e.category} | ${e.detectorLabel} | ${who} |`);
    }
  }
  const reviewedSet = {
    format: "gearsxr-reviewed-set",
    version: 1,
    reviewSet: set.name,
    trajectory: set.trajectory,
    detector: set.detector,
    sampling: set.sampling,
    reviewers: a.names,
    agreement: { pairs: a.pairs, fleiss: a.fleiss, pass: a.pass },
    events: a.events,
  };
  return { lines, reviewedSet };
}

function main() {
  const [setPath, outDir, ...exports] = process.argv.slice(2);
  if (!setPath || !outDir || exports.length < 2) {
    console.error("Usage: npx tsx tools/review/agreement.ts <review-set.json> <out dir> <export.json> <export.json> [...]");
    process.exit(1);
  }
  const set = parseReviewSet(readFileSync(setPath, "utf8"));
  if (!set) throw new Error(`${setPath} is not a review set`);
  const reviewers = exports.map((f) => readReviewer(set, JSON.parse(readFileSync(f, "utf8")) as ChaptersExport, f));
  const { lines, reviewedSet } = agreementReport(set, reviewers);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "report.md"), lines.join("\n") + "\n");
  writeFileSync(join(outDir, "reviewed-set.json"), JSON.stringify(reviewedSet, null, 1) + "\n");
  console.log(lines.join("\n"));
}

if (process.argv[1]?.endsWith("agreement.ts")) main();
