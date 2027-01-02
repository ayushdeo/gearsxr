// Machine review of a review set (roadmap 1.3 and 1.7): reviewers that do not
// see the detector's answer stand in for the group's reviews.
//
//   1. npx tsx tools/review/machine_review.ts prepare <trajectory> <review-set.json> <review dir> [--fs-per-frame 10] [--controls 10] [--seed 1]
//   2. python tools/review/bond_orders.py <trajectory> <review dir>
//   3. npx tsx tools/review/machine_review.ts bond-orders <review dir>
//   4. npx tsx tools/review/machine_review.ts llm <review dir> --model gemma2:9b [--endpoint http://localhost:11434] [--fresh]
//      (once per model)
//   5. npx tsx tools/review/machine_review.ts report <review dir>
//
// prepare runs the detector with the set's settings, finds the set's events,
// and writes evidence.json: for each event, the distance over time of every
// pair whose bond changed and the coordination of the ions involved, from 100
// fs before the event to 100 fs after. It adds control events whose answer is
// not in doubt, so each reviewer's accuracy can be measured: clear accepts from
// outside the set (every changed distance at least 0.3 Å past the cutoff on
// each side for 10% of the window), and for each a reject twin, the same motion
// scaled toward the cutoff to stay within 0.15 Å of it.
//
// The reviewers:
// - ReaxFF bond orders (step 3): the force field's own measure of bonding.
//   A pair is bonded at a bond order of 0.05 or more and apart at 0.01 or
//   less. It really changes when, from the event's start, it holds the state
//   opposite to its state before the event for 30 fs; the event is accepted
//   when every changed pair does. Its category follows from the states before
//   and after the event.
// - Local models through Ollama (step 4): given the evidence and the accept or
//   reject rules of docs/review-guide.md, but not the detector's name or
//   category. Each answer is saved as it comes, so a stopped run resumes.
//
// Each reviewer becomes a Chapters export in <review dir>/exports, the same file
// the viewer writes, and step 5 measures agreement with tools/review/agreement.ts.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { bondCutoff, isIonicCation } from "../../src/bonds";
import { pairDistance } from "../../src/cell";
import { CHAPTER_CATEGORIES, type ChapterCategory } from "../../src/chapterChemistry";
import { DETECTOR_NAME, DETECTOR_VERSION, detectBondEvents, type BondPair, type DetectedEvent } from "../../src/chapterDetect";
import { chapterId, type ChaptersExport, type TrajectoryInfo } from "../../src/chapterStore";
import { parseLammpsDump } from "../../src/lammpsDump";
import { parseReviewSet, type ReviewSet } from "../../src/reviewSet";
import type { Trajectory } from "../../src/xyzParser";
import { parseExtendedXYZ } from "../../src/xyzParser";
import { agreementReport, type Reviewer } from "./agreement";
import { seeded } from "./make_set";

export const WINDOW_FS = 100;
export const PERSIST_FS = 30;
/** Bond-order states: bonded at or above HIGH, not bonded at or below HIGH / 5. */
export const BOND_ORDER_HIGH = 0.05;
export const CONTROL_SWING = 0.3;
export const CONTROL_HOVER = 0.15;

export interface PairEvidence {
  a: number;
  b: number;
  symbols: [string, string];
  cutoff: number;
  /** Distance (Å) in every frame of the window. */
  distances: number[];
  /** What kind of oxygen (or other partner) b is, in words, when it helps. */
  partner: string | null;
}

export interface CoordinationEvidence {
  atom: number;
  symbol: string;
  /** Bonded neighbors (detector's cutoffs) in every frame of the window. */
  counts: number[];
}

export interface EvidenceItem {
  id: string;
  /** Known answer for a control event; null for a set event. */
  control: "accepted" | "rejected" | null;
  /** A reject twin with made-up distances (see hoverTwin). */
  synthetic?: boolean;
  kind: DetectedEvent["kind"];
  category: ChapterCategory;
  label: string;
  startFrame: number;
  endFrame: number;
  atoms: number[];
  formed: BondPair[];
  broken: BondPair[];
  /** First and last frame of the window. */
  from: number;
  to: number;
  pairs: PairEvidence[];
  coordination: CoordinationEvidence[];
}

export interface Evidence {
  format: "gearsxr-machine-review";
  version: 1;
  set: ReviewSet;
  trajectory: TrajectoryInfo;
  fsPerFrame: number;
  windowFs: number;
  controls: string;
  items: EvidenceItem[];
}

export interface Decision {
  status: "accepted" | "rejected";
  category: ChapterCategory;
  note: string;
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

export function quantile(values: number[], q: number): number {
  const s = [...values].sort((x, y) => x - y);
  if (!s.length) return NaN;
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
}

/** A clear accept: every changed distance is at least CONTROL_SWING past its cutoff on each side for 10% of the window. */
export function isClearAccept(pairs: Array<{ distances: number[]; cutoff: number }>): boolean {
  return (
    pairs.length > 0 &&
    pairs.every((p) => {
      const s = p.distances.map((d) => d - p.cutoff);
      return quantile(s, 0.1) <= -CONTROL_SWING && quantile(s, 0.9) >= CONTROL_SWING;
    })
  );
}

/**
 * The reject twin of a clear accept: the same motion with each changed distance
 * scaled toward its cutoff so it stays within CONTROL_HOVER of it. The positions
 * are made up, so the bond-order reviewer cannot judge it.
 */
export function hoverTwin(item: EvidenceItem): EvidenceItem {
  return {
    ...item,
    id: `${item.id}#hover`,
    control: "rejected",
    synthetic: true,
    pairs: item.pairs.map((p) => {
      const widest = Math.max(...p.distances.map((d) => Math.abs(d - p.cutoff)));
      const k = widest > 0 ? CONTROL_HOVER / widest : 1;
      return { ...p, distances: p.distances.map((d) => round(p.cutoff + (d - p.cutoff) * k)) };
    }),
  };
}

function describePartner(t: Trajectory, frame: number, atom: number): string | null {
  const symbols = t.frameSymbols.slice(frame * t.numAtoms, (frame + 1) * t.numAtoms);
  if (symbols[atom] !== "O") return null;
  let h = 0;
  let si = 0;
  for (let j = 0; j < t.numAtoms; j++) {
    if (j === atom) continue;
    const cut = bondCutoff("O", symbols[j]);
    if (!cut || (symbols[j] !== "H" && symbols[j] !== "Si")) continue;
    if (pairDistance(t, frame, atom, j) <= cut) symbols[j] === "H" ? h++ : si++;
  }
  if (h === 2 && si === 0) return "water oxygen (2 H)";
  if (h === 1 && si === 0) return "hydroxide oxygen (1 H, no Si)";
  if (h === 1) return `silanol oxygen (1 H, ${si} Si)`;
  if (h === 0 && si > 0) return `framework oxygen (${si} Si, no H)`;
  return `oxygen with ${h} H and ${si} Si`;
}

export function buildItem(t: Trajectory, e: DetectedEvent, windowFrames: number, control: EvidenceItem["control"]): EvidenceItem {
  const from = Math.max(0, e.startFrame - windowFrames);
  const to = Math.min(t.numFrames - 1, e.endFrame + windowFrames);
  const symbols = t.frameSymbols.slice(e.startFrame * t.numAtoms, (e.startFrame + 1) * t.numAtoms);
  const seen = new Map<string, BondPair>();
  for (const [a, b] of [...e.formed, ...e.broken]) seen.set(pairKey(a, b), a < b ? [a, b] : [b, a]);
  const frames = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const pairs = [...seen.values()].map(([x, y]) => {
    // The ion or the heavier partner first, so "Ca12–O200" reads naturally.
    const [a, b] = isIonicCation(symbols[y]) && !isIonicCation(symbols[x]) ? [y, x] : [x, y];
    return {
      a,
      b,
      symbols: [symbols[a], symbols[b]] as [string, string],
      cutoff: bondCutoff(symbols[a], symbols[b]),
      distances: frames.map((f) => round(pairDistance(t, f, a, b))),
      partner: describePartner(t, e.startFrame, b),
    };
  });
  const ions = [...new Set(pairs.flatMap((p) => [p.a, p.b]).filter((i) => isIonicCation(symbols[i])))];
  const coordination = ions.map((atom) => ({
    atom,
    symbol: symbols[atom],
    counts: frames.map((f) => {
      let n = 0;
      for (let j = 0; j < t.numAtoms; j++) {
        const cut = j === atom ? 0 : bondCutoff(symbols[atom], symbols[j]);
        if (cut && pairDistance(t, f, atom, j) <= cut) n++;
      }
      return n;
    }),
  }));
  return {
    id: chapterId(e),
    control,
    kind: e.kind,
    category: e.category,
    label: e.label,
    startFrame: e.startFrame,
    endFrame: e.endFrame,
    atoms: e.atoms,
    formed: e.formed,
    broken: e.broken,
    from,
    to,
    pairs,
    coordination,
  };
}

/** Control events from outside the set: up to `perSide` clear accepts, each with its reject twin. */
export function pickControls(t: Trajectory, events: DetectedEvent[], inSet: Set<string>, windowFrames: number, perSide: number, seed: number) {
  const random = seeded(seed);
  const order = events.filter((e) => !inSet.has(chapterId(e))).map((e) => ({ e, r: random() })).sort((x, y) => x.r - y.r).map((x) => x.e);
  const accepts: EvidenceItem[] = [];
  for (const e of order) {
    if (accepts.length >= perSide) break;
    const item = buildItem(t, e, windowFrames, null);
    if (!isClearAccept(item.pairs)) continue;
    item.control = "accepted";
    accepts.push(item);
  }
  // Interleaved, so a run stopped early still has both kinds.
  return accepts.flatMap((a) => [a, hoverTwin(a)]);
}

// ---------- ReaxFF bond-order reviewer ----------

type BondState = "bonded" | "apart" | null;
const stateOf = (bo: number, high: number): BondState => (bo >= high ? "bonded" : bo <= high / 5 ? "apart" : null);

/** Longest run of consecutive frames in a state. */
function longestRun(states: BondState[], want: BondState): number {
  let best = 0;
  let run = 0;
  for (const s of states) {
    run = s === want ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

/** The state most of these frames are in; null when neither wins. */
function majority(states: BondState[]): BondState {
  const bonded = states.filter((s) => s === "bonded").length;
  const apart = states.filter((s) => s === "apart").length;
  return bonded === apart ? null : bonded > apart ? "bonded" : "apart";
}

/**
 * The bond-order verdict. For each changed pair: its state before the event
 * (the window's frames before startFrame); the pair really changes when it
 * holds the other state for at least PERSIST_FS from the event's start to the
 * end of the window. With no clear state before (no frames, or a bond order
 * between the two limits), it must hold both states for PERSIST_FS. The event
 * is accepted when every changed pair really changes; it is a net change when
 * some pair's state after the event differs from its state before.
 */
export function bondOrderDecision(
  item: EvidenceItem,
  orders: Map<string, number[]>,
  fsPerFrame: number,
  high = BOND_ORDER_HIGH,
): Decision {
  const persist = Math.max(1, Math.ceil(PERSIST_FS / fsPerFrame - 1e-9));
  const notes: string[] = [];
  let allReal = true;
  let netChange = false;
  for (const p of item.pairs) {
    const series = orders.get(pairKey(p.a, p.b));
    if (!series) throw new Error(`no bond orders for pair ${p.a}-${p.b}; run bond_orders.py on this review folder`);
    const window = series.slice(item.from, item.to + 1);
    const states = window.map((bo) => stateOf(bo, high));
    const startAt = item.startFrame - item.from;
    const before = majority(states.slice(0, startAt));
    const after = majority(states.slice(item.endFrame - item.from + 1));
    const other: BondState = before === "bonded" ? "apart" : "bonded";
    const real = before
      ? longestRun(states.slice(startAt), other) >= persist
      : longestRun(states, "bonded") >= persist && longestRun(states, "apart") >= persist;
    if (before && after && before !== after) netChange = true;
    allReal &&= real;
    notes.push(`${p.symbols[0]}${p.a}–${p.symbols[1]}${p.b} bond order ${round(Math.min(...window), 2)}–${round(Math.max(...window), 2)}${real ? "" : " (no sustained change)"}`);
  }
  const ionic = item.pairs.some((p) => isIonicCation(p.symbols[0]) || isIonicCation(p.symbols[1]));
  const category: ChapterCategory = !netChange
    ? "transient"
    : ionic
      ? "coordination-change"
      : item.category === "transient"
        ? "other"
        : item.category;
  return { status: allReal ? "accepted" : "rejected", category, note: notes.join("; ") };
}

// ---------- LLM reviewer ----------

export const LLM_SYSTEM = `You review events that an automatic bond detector found in a molecular dynamics trajectory. For each event you get, for every atom pair whose bond the detector says changed, the pair's distance over time and its bonding cutoff, plus the coordination number of any ion involved. Decide whether the bonding really changed.

Accept when:
- a distance clearly crosses the cutoff and reaches at least about 0.2 Å past it on the other side, and stays there for a while (several consecutive values, not one spike): the atom actually arrives or leaves;
- for an event that goes out and back (breaks and re-forms, or forms and breaks again): the partner really leaves (or arrives) and comes back, an excursion reaching at least about 0.2 Å past the cutoff.
Reject when the distances stay within about 0.2 Å of the cutoff on both sides: the atoms are vibrating across the line, not changing their bonding.
If unsure, choose the more likely answer.

Also give the event's category:
- transient: the bonds change and change back within the event, so at the end the bonding is as at the start;
- coordination-change: an ion such as Ca or Na ends with more or fewer neighbors (water, hydroxide or framework oxygen) than at the start;
- proton-transfer: an H moves from one partner to another;
- h2-elimination: two H atoms leave their partners and form H2;
- bridge-change: a bond between Si (or another network former) and an oxygen linking two formers breaks or forms;
- ring-change: a ring of bonded atoms forms or opens;
- ligand-exchange: an atom swaps one bonding partner for another;
- bond-formation / bond-cleavage: bonds only form / only break (not an ion);
- other: none of these.

Answer in JSON: {"decision": "accept" or "reject", "category": one of the names above, "reason": at most 25 words}.`;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    decision: { type: "string", enum: ["accept", "reject"] },
    category: { type: "string", enum: [...CHAPTER_CATEGORIES] },
    reason: { type: "string" },
  },
  required: ["decision", "category", "reason"],
};

/** The evidence for one event in words and numbers: no detector name or category. */
export function describeEvidence(item: EvidenceItem, fsPerFrame: number, stepFs = 20): string {
  const step = Math.max(1, Math.round(stepFs / fsPerFrame));
  const frames: number[] = [];
  for (let f = item.from; f <= item.to; f += step) frames.push(f);
  const t = (f: number) => Math.round((f - item.startFrame) * fsPerFrame);
  const lines = [
    `Times are in fs from the start of the event (negative = before). ${item.endFrame > item.startFrame ? `The event spans 0 to ${t(item.endFrame)} fs` : "The change happens at 0 fs"}; values every ${step * fsPerFrame} fs from ${t(item.from)} to ${t(frames[frames.length - 1])} fs.`,
  ];
  for (const p of item.pairs) {
    const d = frames.map((f) => p.distances[f - item.from]);
    lines.push(
      ``,
      `Pair ${p.symbols[0]}${p.a}–${p.symbols[1]}${p.b}${p.partner ? ` (${p.symbols[1]}${p.b} is a ${p.partner} at the start)` : ""}. Cutoff ${p.cutoff.toFixed(2)} Å (bonded at or below it).`,
      `Distance (Å): ${d.map((x) => x.toFixed(2)).join(" ")}`,
      `Lowest ${Math.min(...p.distances).toFixed(2)} Å, highest ${Math.max(...p.distances).toFixed(2)} Å.`,
    );
  }
  for (const c of item.coordination) {
    lines.push(``, `Neighbors of ${c.symbol}${c.atom}: ${frames.map((f) => c.counts[f - item.from]).join(" ")}`);
  }
  return lines.join("\n");
}

export function parseLlmAnswer(text: string): Decision | null {
  let doc: { decision?: unknown; category?: unknown; reason?: unknown };
  try {
    doc = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      doc = JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
  const decision = String(doc.decision ?? "").toLowerCase();
  const category = String(doc.category ?? "").toLowerCase() as ChapterCategory;
  if (decision !== "accept" && decision !== "reject") return null;
  if (!CHAPTER_CATEGORIES.includes(category)) return null;
  return { status: decision === "accept" ? "accepted" : "rejected", category, note: String(doc.reason ?? "").slice(0, 300) };
}

async function askModel(endpoint: string, model: string, prompt: string): Promise<Decision> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = await fetch(`${endpoint.replace(/\/+$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        format: RESPONSE_SCHEMA,
        options: { temperature: 0, seed: 1, num_predict: 300 },
        messages: [
          { role: "system", content: LLM_SYSTEM },
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!response.ok) throw new Error(`Ollama /api/chat returned HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    const body = (await response.json()) as { message?: { content?: string } };
    const answer = parseLlmAnswer(body.message?.content ?? "");
    if (answer) return answer;
  }
  throw new Error("the model gave no usable answer twice");
}

// ---------- files ----------

const safeName = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, "_");

function readEvidence(dir: string): Evidence {
  const path = join(dir, "evidence.json");
  if (!existsSync(path)) throw new Error(`${path} not found: run "machine_review.ts prepare" first`);
  return JSON.parse(readFileSync(path, "utf8")) as Evidence;
}

/** A reviewer's set decisions as a Chapters export, and its control decisions beside it. */
export function writeReviewer(dir: string, ev: Evidence, name: string, decisions: Map<string, Decision>) {
  const setItems = ev.items.filter((i) => !i.control);
  const at = new Date().toISOString();
  const events: ChaptersExport["events"] = setItems
    .filter((i) => decisions.has(i.id))
    .map((i) => {
      const d = decisions.get(i.id)!;
      return {
        id: i.id,
        kind: i.kind,
        category: i.category,
        startFrame: i.startFrame,
        endFrame: i.endFrame,
        atoms: i.atoms,
        formed: i.formed,
        broken: i.broken,
        detectorLabel: i.label,
        ai: null,
        humanLabel: null,
        humanCategory: d.category === i.category ? null : d.category,
        status: d.status,
        note: d.note,
        reviewedAt: at,
      };
    });
  const summary = { pending: setItems.length - events.length, accepted: 0, rejected: 0 };
  for (const e of events) summary[e.status as "accepted" | "rejected"]++;
  const doc: ChaptersExport = {
    format: "gearsxr-chapters",
    version: 1,
    exportedAt: at,
    annotator: name,
    reviewSet: ev.set.name,
    trajectory: ev.trajectory,
    detector: ev.set.detector,
    summary,
    events,
  };
  mkdirSync(join(dir, "exports"), { recursive: true });
  mkdirSync(join(dir, "controls"), { recursive: true });
  writeFileSync(join(dir, "exports", `${safeName(name)}.chapters.json`), JSON.stringify(doc, null, 1) + "\n");
  const controls = Object.fromEntries(ev.items.filter((i) => i.control && decisions.has(i.id)).map((i) => [i.id, decisions.get(i.id)!]));
  writeFileSync(join(dir, "controls", `${safeName(name)}.json`), JSON.stringify({ reviewer: name, decisions: controls }, null, 1) + "\n");
}

function readBondOrders(dir: string, ev: Evidence): Map<string, number[]> {
  const path = join(dir, "bond-orders.json");
  if (!existsSync(path)) throw new Error(`${path} not found: run "python tools/review/bond_orders.py <trajectory> ${dir}" first`);
  const doc = JSON.parse(readFileSync(path, "utf8")) as { trajectory: { sha256: string }; numFrames: number; pairs: BondPair[]; bondOrders: number[][] };
  if (ev.trajectory.sha256 && doc.trajectory.sha256 !== ev.trajectory.sha256) throw new Error(`${path} was computed for a different trajectory file`);
  if (doc.numFrames !== ev.trajectory.numFrames) throw new Error(`${path} has ${doc.numFrames} frames, the trajectory ${ev.trajectory.numFrames}`);
  return new Map(doc.pairs.map(([a, b], k) => [pairKey(a, b), doc.bondOrders[k]]));
}

// ---------- commands ----------

function args(argv: string[]) {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags.set(argv[i], "true");
      else flags.set(argv[i], argv[++i]);
    } else positional.push(argv[i]);
  }
  return { flags, positional };
}

async function prepare(trajectoryPath: string, setPath: string, dir: string, flags: Map<string, string>) {
  const set = parseReviewSet(readFileSync(setPath, "utf8"));
  if (!set) throw new Error(`${setPath} is not a review set`);
  if (set.detector.version !== DETECTOR_VERSION || set.detector.name !== DETECTOR_NAME) {
    throw new Error(`the set was made with detector ${set.detector.name} ${set.detector.version}; this is ${DETECTOR_NAME} ${DETECTOR_VERSION}`);
  }
  const fsPerFrame = Number(flags.get("--fs-per-frame") ?? 10);
  const perSide = Number(flags.get("--controls") ?? 10);
  const seed = Number(flags.get("--seed") ?? 1);
  const raw = readFileSync(trajectoryPath);
  const bytes = trajectoryPath.endsWith(".gz") ? gunzipSync(raw) : raw;
  const name = basename(trajectoryPath).replace(/\.gz$/, "");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (set.trajectory.sha256 && set.trajectory.sha256 !== sha256) {
    throw new Error(`${trajectoryPath} is not the file the set was made from (SHA-256 differs)`);
  }
  console.log(`Reading ${name} ...`);
  const blob = new Blob([bytes]);
  const t = /\.xyz$/i.test(name) ? await parseExtendedXYZ(blob) : await parseLammpsDump(blob);
  console.log(`Detecting events (${t.numFrames} frames) ...`);
  const events = detectBondEvents(t, set.detector.options);
  const byId = new Map(events.map((e) => [chapterId(e), e]));
  const missing = set.events.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`${missing.length} set events were not found (first: ${missing[0]})`);
  const windowFrames = Math.round(WINDOW_FS / fsPerFrame);
  const items = set.events.map((id) => buildItem(t, byId.get(id)!, windowFrames, null));
  const picked = pickControls(t, events, new Set(set.events), windowFrames, perSide, seed);
  const accepts = picked.length / 2;
  const ev: Evidence = {
    format: "gearsxr-machine-review",
    version: 1,
    set,
    trajectory: { name, sha256, sizeBytes: bytes.length, numFrames: t.numFrames, numAtoms: t.numAtoms },
    fsPerFrame,
    windowFs: WINDOW_FS,
    controls:
      `${accepts} clear accepts, drawn with seed ${seed} from the ${events.length - set.events.length} events outside the set: every changed ` +
      `distance is at least ${CONTROL_SWING} Å past its cutoff on each side for 10% of the window. Each has a reject twin: the same ` +
      `motion with the changed distances scaled toward the cutoff so they stay within ${CONTROL_HOVER} Å of it (made-up distances).`,
    items: [...items, ...picked],
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "evidence.json"), JSON.stringify(ev) + "\n");
  const pairs = new Map<string, BondPair>();
  for (const i of ev.items) for (const p of i.pairs) pairs.set(pairKey(p.a, p.b), p.a < p.b ? [p.a, p.b] : [p.b, p.a]);
  writeFileSync(join(dir, "pairs.json"), JSON.stringify({ sha256, pairs: [...pairs.values()] }) + "\n");
  console.log(`${items.length} set events and ${picked.length} controls (${ev.controls}) written to ${join(dir, "evidence.json")}; ${pairs.size} pairs in pairs.json.`);
}

function bondOrders(dir: string) {
  const ev = readEvidence(dir);
  const orders = readBondOrders(dir, ev);
  const decisions = new Map(ev.items.filter((i) => !i.synthetic).map((i) => [i.id, bondOrderDecision(i, orders, ev.fsPerFrame)]));
  writeReviewer(dir, ev, "ReaxFF bond orders", decisions);
  const set = ev.items.filter((i) => !i.control);
  const acc = set.filter((i) => decisions.get(i.id)!.status === "accepted").length;
  console.log(`ReaxFF bond orders: accepts ${acc} of ${set.length} set events.`);
}

async function llm(dir: string, flags: Map<string, string>) {
  const model = flags.get("--model");
  if (!model || model === "true") throw new Error("give --model, e.g. --model gemma2:9b");
  const endpoint = flags.get("--endpoint") ?? "http://localhost:11434";
  const ev = readEvidence(dir);
  const answersPath = join(dir, "answers", `${safeName(model)}.json`);
  mkdirSync(join(dir, "answers"), { recursive: true });
  const saved: Record<string, Decision & { ms: number }> =
    !flags.has("--fresh") && existsSync(answersPath) ? JSON.parse(readFileSync(answersPath, "utf8")) : {};
  const todo = ev.items.filter((i) => !saved[i.id]);
  if (todo.length) {
    let tags: Response;
    try {
      tags = await fetch(`${endpoint.replace(/\/+$/, "")}/api/tags`);
    } catch {
      throw new Error(`Ollama is not answering at ${endpoint}. Start it (ollama serve) or pass --endpoint.`);
    }
    const installed = ((await tags.json()) as { models?: Array<{ name: string }> }).models?.map((m) => m.name) ?? [];
    if (!installed.some((n) => n === model || n === `${model}:latest`)) {
      throw new Error(`${model} is not installed in Ollama (installed: ${installed.join(", ") || "none"}). Run: ollama pull ${model}`);
    }
  }
  const started = Date.now();
  let failed = 0;
  for (const [k, item] of todo.entries()) {
    const t0 = Date.now();
    try {
      const d = await askModel(endpoint, model, describeEvidence(item, ev.fsPerFrame));
      saved[item.id] = { ...d, ms: Date.now() - t0 };
      writeFileSync(answersPath, JSON.stringify(saved, null, 1) + "\n");
    } catch (error) {
      failed++;
      console.error(`\n${item.id}: ${(error as Error).message}`);
    }
    const per = (Date.now() - started) / (k + 1);
    process.stdout.write(`\r${model}: ${k + 1}/${todo.length} events, about ${Math.ceil((per * (todo.length - k - 1)) / 60000)} min left   `);
  }
  if (todo.length) process.stdout.write("\n");
  const decisions = new Map(Object.entries(saved).map(([id, d]) => [id, { status: d.status, category: d.category, note: d.note }]));
  writeReviewer(dir, ev, model, decisions);
  const left = ev.items.length - decisions.size;
  console.log(`${model}: ${decisions.size} of ${ev.items.length} events decided${failed ? `, ${failed} failed this time (run again to retry them)` : ""}${left && !failed ? `, ${left} left` : ""}.`);
}

function report(dir: string) {
  const ev = readEvidence(dir);
  const files = existsSync(join(dir, "exports")) ? readdirSync(join(dir, "exports")).filter((f) => f.endsWith(".chapters.json")) : [];
  if (files.length < 2) throw new Error(`need at least 2 reviewers in ${join(dir, "exports")}; found ${files.length}`);
  const ids = new Set(ev.set.events);
  const reviewers: Reviewer[] = files.map((f) => {
    const doc = JSON.parse(readFileSync(join(dir, "exports", f), "utf8")) as ChaptersExport;
    return { name: doc.annotator, events: new Map(doc.events.filter((e) => ids.has(e.id)).map((e) => [e.id, e])) };
  });
  const controls = ev.items.filter((i) => i.control);
  const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(0)}%` : "n/a");
  const controlRows = reviewers.map((r) => {
    const path = join(dir, "controls", `${safeName(r.name)}.json`);
    const got: Record<string, Decision> = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).decisions : {};
    const acc = controls.filter((i) => i.control === "accepted");
    const rej = controls.filter((i) => i.control === "rejected");
    const okAcc = acc.filter((i) => got[i.id]?.status === "accepted").length;
    const okRej = rej.filter((i) => got[i.id]?.status === "rejected").length;
    const judged = rej.filter((i) => got[i.id]).length;
    if (!judged) return `| ${r.name} | ${okAcc} of ${acc.length} | cannot judge made-up distances | ${pct(okAcc, acc.length)} |`;
    return `| ${r.name} | ${okAcc} of ${acc.length} | ${okRej} of ${rej.length} | ${pct(okAcc + okRej, acc.length + rej.length)} |`;
  });

  // How the bond-order verdicts depend on the threshold.
  let sensitivity: string[] = [];
  if (existsSync(join(dir, "bond-orders.json"))) {
    const orders = readBondOrders(dir, ev);
    const setItems = ev.items.filter((i) => !i.control);
    sensitivity = [
      ``,
      `Bond-order reviewer at other thresholds (bonded at or above the value, apart at or below a fifth of it):`,
      ``,
      `| Threshold | Set events accepted | Clear accepts accepted |`,
      `|---|---|---|`,
      ...[0.02, 0.05, 0.1, 0.2].map((h) => {
        const acc = setItems.filter((i) => bondOrderDecision(i, orders, ev.fsPerFrame, h).status === "accepted").length;
        const real = controls.filter((i) => !i.synthetic);
        const right = real.filter((i) => bondOrderDecision(i, orders, ev.fsPerFrame, h).status === i.control).length;
        return `| ${h}${h === BOND_ORDER_HIGH ? " (used)" : ""} | ${acc} of ${setItems.length} | ${right} of ${real.length} |`;
      }),
    ];
  }

  const { lines, reviewedSet } = agreementReport(ev.set, reviewers);
  const out = [
    `# Machine review: ${ev.set.name}`,
    ``,
    `Reviewers that do not see the detector's name or category (tools/review/machine_review.ts).`,
    `Evidence: each changed pair's distance and the ions' coordination from ${ev.windowFs} fs before to ${ev.windowFs} fs after each event, at ${ev.fsPerFrame} fs per frame.`,
    ``,
    `## Control events`,
    ``,
    `${ev.controls}`,
    ``,
    `| Reviewer | Clear accepts accepted | Clear rejects rejected | Right |`,
    `|---|---|---|---|`,
    ...controlRows,
    ...sensitivity,
    ``,
    `## Agreement`,
    ``,
    ...lines.slice(2),
  ];
  writeFileSync(join(dir, "report.md"), out.join("\n") + "\n");
  writeFileSync(join(dir, "reviewed-set.json"), JSON.stringify(reviewedSet, null, 1) + "\n");
  console.log(out.join("\n"));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = args(rest);
  if (command === "prepare" && positional.length === 3) return prepare(positional[0], positional[1], positional[2], flags);
  if (command === "bond-orders" && positional.length === 1) return bondOrders(positional[0]);
  if (command === "llm" && positional.length === 1) return llm(positional[0], flags);
  if (command === "report" && positional.length === 1) return report(positional[0]);
  console.error(
    [
      "Usage:",
      "  npx tsx tools/review/machine_review.ts prepare <trajectory> <review-set.json> <review dir> [--fs-per-frame 10] [--controls 10] [--seed 1]",
      "  python tools/review/bond_orders.py <trajectory> <review dir>",
      "  npx tsx tools/review/machine_review.ts bond-orders <review dir>",
      "  npx tsx tools/review/machine_review.ts llm <review dir> --model gemma2:9b [--endpoint URL] [--fresh]",
      "  npx tsx tools/review/machine_review.ts report <review dir>",
    ].join("\n"),
  );
  process.exit(1);
}

if (process.argv[1]?.endsWith("machine_review.ts")) {
  main().catch((error) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
