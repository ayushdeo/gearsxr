// Checks what a model's label claims against a set of bond changes: the
// detector's evidence in the viewer, or the answer key in the benchmark.
// "Atoms named" only asks whether the right atoms appear; this reads the
// label and checks each claim, so "N1 swaps C0 for C2" is caught as wrong
// when C0 really bonded to O3.
//
// Claim shapes (atom names like "H7", "C12"; unnamed "hydrogen"/"proton" too):
//   transfers   X [moves|transfers|proton transfer|...] from A to B,
//               proton transfer from A-H / H on A to B, hydrogen moves from A to B,
//               B accepts a proton from A|H, X transfers to B
//   swaps       X swaps|exchanges|switches (bonding partner) (from) A for|to B
//   bonding     X binds|bonds (to|with) Y, X forms bond(s) with Y (and Z),
//               X and Y form H2|a bond, X breaks its bond(s) with Y (and Z)
//   pairs       any other "A-B" takes the nearest verb: break/cleave/open/lose
//               means broken, form/close means formed
//   coordination (with a CoordinationContext, for ions such as Ca):
//               X goes from 7 to 5 neighbors / coordination drops from 7 to 5,
//               X becomes 8-coordinate,
//               X gains|loses|picks up|releases (N) water|hydroxyl|framework O|O|neighbor(s),
//               "loses 3 O (1 hydroxyl, 2 framework O)" (each count checked),
//               X loses (and regains) O286, O286 leaves|detaches from|joins Ca81,
//   flickers    X-Y bond flickers, X and Y briefly bond and separate, the bond between
//               X and Y forms and breaks, X oscillates with Y (breaks and re-forms in the event)
// Labels without any atom name are "vague"; labels with names but no
// recognizable claim are "unchecked". Neither counts as correct.

/**
 * What the checker needs to test coordination claims, from the bond graphs
 * around the event (chapterChemistry.claimContext).
 */
export interface CoordinationContext {
  /** Element of an atom, e.g. "Ca". */
  symbol(atom: number): string;
  /** What a neighbor is: "water", "hydroxyl", "framework O", or its element; before the event for lost neighbors, after it for gained ones. */
  ligand(atom: number, when: "before" | "after"): string;
  /** Bonded neighbors of an atom just before the event. */
  neighborsBefore(atom: number): number;
}

export interface ClaimResult {
  claims: number;
  correct: number;
  /** The false claims, for reading the misses. */
  wrong: string[];
  /** No atom names at all (e.g. "Nitrogen gains hydrogen"). */
  vague: boolean;
}

const A = String.raw`([A-Z][a-z]?\d+)`;
const H = String.raw`(H\d+)`;
const SEP = String.raw`\s*-\s*`;
const TRANSFER_VERB = String.raw`(?:proton\s+transfer|hydrogen\s+transfer|transfers?|moves?|migrates?|shifts?|hops?|jumps?)`;

const num = (name: string) => Number(name.replace(/^[A-Za-z]+/, ""));
const isH = (name: string) => /^H\d+$/.test(name);

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const NUM = String.raw`(\d+|an?|one|single|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;
const toNumber = (word: string) => (/^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word.toLowerCase()]);
/** Ligand words and the kind each names; "O" is any oxygen, "any" any neighbor. */
const KINDS: Array<[RegExp, string]> = [
  [/^(?:water(?:\s+molecules?)?s?|H2O|aqua)$/i, "water"],
  [/^(?:hydroxyl(?:\s+groups?)?s?|hydroxides?|OH(?:\s+groups?)?)$/i, "hydroxyl"],
  [/^(?:(?:framework|bridging|lattice|silicate|structural)\s+(?:O|oxygens?)(?:\s+atoms?)?)$/i, "framework O"],
  [/^(?:O|oxygens?)(?:\s+atoms?)?$/i, "O"],
  [/^(?:neighbou?rs?|ligands?|coordinating\s+atoms?)$/i, "any"],
];
const KIND = String.raw`(water(?:\s+molecules?)?s?|H2O|aqua|hydroxyl(?:\s+groups?)?s?|hydroxides?|OH(?:\s+groups?)?|(?:framework|bridging|lattice|silicate|structural)\s+(?:O|oxygens?)(?:\s+atoms?)?|O(?:\s+atoms?)?|oxygens?(?:\s+atoms?)?|neighbou?rs?|ligands?|coordinating\s+atoms?)`;
/** KIND without its capture group, for patterns that only allow a kind word. */
const KIND_NC = `(?:${KIND.slice(1)}`;
const kindOf = (word: string) => KINDS.find(([re]) => re.test(word.trim()))?.[1] ?? null;
const GAIN = String.raw`(?:gains|gained|gaining|picks\s+up|picking\s+up|acquires|acquiring|captures|capturing|takes\s+on|regains|regaining|recaptures|re-?gains|adds|adding|accepts)`;
const LOSE = String.raw`(?:loses|lost|losing|releases|releasing|sheds|shedding|gives\s+up|giving\s+up|drops|dropping|expels|ejects|lets\s+go\s+of)`;

export function checkClaims(
  rawLabel: string,
  formed: [number, number][],
  broken: [number, number][],
  context?: CoordinationContext,
): ClaimResult {
  const label = rawLabel.replace(/[–—−]/g, "-").replace(/→/g, " to ").replace(/\s+/g, " ").trim();
  const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const formedSet = new Set(formed.map(([a, b]) => key(a, b)));
  const brokenSet = new Set(broken.map(([a, b]) => key(a, b)));
  const isFormed = (x: string, y: string) => formedSet.has(key(num(x), num(y)));
  const isBroken = (x: string, y: string) => brokenSet.has(key(num(x), num(y)));
  // An unnamed H moved from donor to acceptor.
  const someHMoved = (from: string, to: string) => {
    for (const k of brokenSet) {
      const [a, b] = k.split("-").map(Number);
      const h = a === num(from) ? b : b === num(from) ? a : null;
      if (h !== null && formedSet.has(key(h, num(to)))) return true;
    }
    return false;
  };

  const result: ClaimResult = { claims: 0, correct: 0, wrong: [], vague: !/[A-Z][a-z]?\d+/.test(label) };
  const consumed: Array<[number, number]> = [];
  const claim = (m: RegExpMatchArray, ok: boolean) => {
    result.claims++;
    if (ok) result.correct++;
    else result.wrong.push(m[0].trim());
    consumed.push([m.index!, m.index! + m[0].length]);
  };
  const each = (re: string, fn: (m: RegExpMatchArray) => boolean) => {
    for (const m of label.matchAll(new RegExp(re, "gi"))) {
      if (consumed.some(([s, e]) => m.index! < e && m.index! + m[0].length > s)) continue;
      claim(m, fn(m));
    }
  };
  const list = (text: string) => [...text.matchAll(/[A-Z][a-z]?\d+/g)].map((m) => m[0]);

  // Transfers with the donor written as a pair: "from N1-H9 to C0", "from H9 on O4 to C1".
  each(`from\\s+${A}${SEP}${A}\\s+to\\s+${A}`, (m) => {
    const [x, y, to] = [m[1], m[2], m[3]];
    const [h, donor] = isH(y) ? [y, x] : [x, y];
    return isBroken(donor, h) && isFormed(to, h);
  });
  each(`from\\s+${H}\\s+on\\s+${A}\\s+to\\s+${A}`, (m) => isBroken(m[2], m[1]) && isFormed(m[3], m[1]));
  // Named mover, optional verb: "H7 moves from C1 to N6", "H8 from C3 to C4", "H7 proton transfer from N0 to N2".
  each(`${A}\\s+(?:${TRANSFER_VERB}\\s+)?from\\s+${A}\\s+to\\s+${A}`, (m) => isBroken(m[2], m[1]) && isFormed(m[3], m[1]));
  // Detector style: "H11 transfer C4 to N6" (arrow already rewritten).
  // "C0 transfers H7 to C1" reads the other way round: the H is the mover.
  each(`${A}\\s+${TRANSFER_VERB}\\s+${A}\\s+to\\s+${A}`, (m) => {
    const [mover, donor] = isH(m[2]) && !isH(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
    return isBroken(donor, mover) && isFormed(m[3], mover);
  });
  // "C1 transfers a proton to C6".
  each(`${A}\\s+(?:transfers|donates|gives|passes)\\s+(?:a\\s+)?(?:proton|hydrogen)\\s+to\\s+${A}`, (m) => someHMoved(m[1], m[2]));
  // Unnamed H: "Hydrogen moves from C4 to C3", "proton transfer from C1 to N6".
  each(`(?:hydrogen|proton|\\bH\\b)(?:\\s+${TRANSFER_VERB})?\\s+from\\s+${A}\\s+to\\s+${A}`, (m) => someHMoved(m[1], m[2]));
  // "N6 accepts a proton from C1" / "from H6".
  each(`${A}\\s+accepts\\s+(?:a\\s+)?(?:proton|hydrogen)\\s+from\\s+${A}`, (m) =>
    isH(m[2]) ? isFormed(m[1], m[2]) : someHMoved(m[2], m[1]),
  );
  // "H7 transfers to C2".
  each(`${A}\\s+${TRANSFER_VERB}\\s+to\\s+${A}`, (m) => isFormed(m[1], m[2]));
  // Flickers: the bond both breaks and forms within the event. "Ca81-O286 bond flickers",
  // "O298 and Ca351 briefly bond and then separate", "the bond between X and Y forms and
  // breaks repeatedly", "X and Y vibrate across the cutoff", "X-Y transient bond", "X oscillates with Y".
  const FLICKER = `(?:flicker\\w*|oscillat\\w*|fluctuat\\w*|vibrat\\w*|rattl\\w*|toggl\\w*|transient\\w*|bonds?\\s+(?:and\\s+(?:then\\s+)?)?(?:separat\\w*|break\\w*|repeatedly|again)|(?:form|forms|forming)\\s+and\\s+(?:then\\s+)?(?:break\\w*|separat\\w*)|break\\w*\\s+and\\s+(?:then\\s+)?(?:re-?)?forms?\\w*|re-?forms?\\b|bonds?\\s+and\\s+unbond\\w*|(?:bonds?|forms?\\s+a\\s+bond),?\\s+(?:briefly,?\\s+)?then\\s+(?:it\\s+)?break\\w*|bonds?\\s+briefly,?\\s+then\\s+break\\w*)`;
  const PAIR_WORDS = `(?:the\\s+(?:${KIND_NC}\\s+)?bond\\s+between\\s+)?${A}(?:\\s+(?:and|with)\\s+|\\s+bond\\s+with\\s+|${SEP})${A}`;
  const flickerOk = (m: RegExpMatchArray) => isBroken(m[1], m[2]) && isFormed(m[1], m[2]);
  each(`${A}\\s+(?:oscillates|fluctuates|vibrates|flickers|rattles)\\s+(?:with|against|near|around)\\s+${A}`, flickerOk);
  each(`${PAIR_WORDS}(?:(?![A-Z][a-z]?\\d)[^.;]){0,30}?\\b${FLICKER}`, flickerOk);
  each(`transient\\s+bond\\s+(?:formation\\s+and\\s+breakage|breakage\\s+and\\s+(?:re-?)?formation)\\s+(?:between|of)\\s+${A}\\s+and\\s+${A}`, flickerOk);
  // Swaps: "X swaps A for B", "X exchanges bonding partner from A to B".
  each(`${A}\\s+(?:swaps|exchanges|switches|trades)\\s+(?:its\\s+)?(?:bonding\\s+)?(?:partners?\\s+)?(?:from\\s+)?(?:(?:a|an|its)\\s+)?(?:${KIND_NC}\\s+)?${A}\\s+(?:for|to|with)\\s+(?:(?:a|an)\\s+)?(?:${KIND_NC}\\s+)?${A}`, (m) =>
    isBroken(m[1], m[2]) && isFormed(m[1], m[3]),
  );
  // "X and Y form H2 / a bond".
  each(`${A}\\s+and\\s+${A}\\s+form\\s+(?:H2|an?\\s+(?:new\\s+)?bond|a\\s+molecule)`, (m) => isFormed(m[1], m[2]));
  // "X binds to Y", "X bonds C4", "X forms (new) bond(s) with A and B".
  each(`${A}\\s+(?:binds|bonds)\\s+(?:to\\s+|with\\s+)?${A}`, (m) => isFormed(m[1], m[2]));
  for (const m of label.matchAll(new RegExp(`${A}\\s+forms?\\s+(?:an?\\s+)?(?:new\\s+)?bonds?\\s+(?:to|with)\\s+(${A.slice(1, -1)}(?:\\s+and\\s+${A.slice(1, -1)})*)`, "gi"))) {
    for (const partner of list(m[2])) claim(Object.assign([`${m[1]} forms bond with ${partner}`], { index: m.index! }) as RegExpMatchArray, isFormed(m[1], partner));
    consumed.push([m.index!, m.index! + m[0].length]);
  }
  // "X breaks its bond(s) with Y (and Z)" and "..., breaking its/their bond(s) with Y".
  for (const m of label.matchAll(new RegExp(`(?:${A}\\s+)?(?:breaks|breaking|loses|losing)\\s+(?:its|their)\\s+bonds?\\s+(?:to|with)\\s+(${A.slice(1, -1)}(?:\\s+and\\s+${A.slice(1, -1)})*)`, "gi"))) {
    const subjects = m[1] ? [m[1]] : list(label.slice(0, m.index!).split(/[.;]/).pop() ?? "").slice(0, /their/i.test(m[0]) ? 2 : 1);
    for (const partner of list(m[2])) {
      for (const s of subjects) claim(Object.assign([`${s} breaks bond with ${partner}`], { index: m.index! }) as RegExpMatchArray, isBroken(s, partner));
    }
    consumed.push([m.index!, m.index! + m[0].length]);
  }

  // --- Coordination ---------------------------------------------------------
  // Partners an atom gained or lost in this event. A bond that flips several
  // times appears once per flip in the lists, so it can be counted three ways:
  // every flip (as the detector's names do), distinct partners, or the net change.
  const partners = (atom: number, list: [number, number][]) =>
    list.filter(([a, b]) => a === atom || b === atom).map(([a, b]) => (a === atom ? b : a));
  const lostOf = (atom: number) => [...new Set(partners(atom, broken))];
  const gainedOf = (atom: number) => [...new Set(partners(atom, formed))];
  /** Net change in an atom's neighbor count: bonds formed minus bonds broken. */
  const netChange = (atom: number) => partners(atom, formed).length - partners(atom, broken).length;
  /** Every count a reader could fairly give for the partners in `subset` that `atom` gained or lost. */
  const readings = (atom: number, gain: boolean, subset: number[]) => {
    const mine = partners(atom, gain ? formed : broken).filter((p) => subset.includes(p));
    const other = partners(atom, gain ? broken : formed);
    const distinct = [...new Set(mine)];
    const net = distinct.reduce((sum, p) => sum + Math.max(0, mine.filter((x) => x === p).length - other.filter((x) => x === p).length), 0);
    return new Set([mine.length, distinct.length, net]);
  };
  /** Partners of a kind, or null when the kind can't be told without context. */
  const ofKind = (list: number[], kind: string, when: "before" | "after"): number[] | null => {
    if (kind === "any") return list;
    if (!context) return null;
    if (kind === "O") return list.filter((p) => context.symbol(p) === "O");
    return list.filter((p) => context.ligand(p, when) === kind);
  };
  const overlaps = (start: number, end: number) => consumed.some(([s, e]) => start < e && end > s);
  const add = (text: string, at: number, end: number, ok: boolean) => {
    claim(Object.assign([text], { index: at }) as RegExpMatchArray, ok);
    consumed.pop();
    consumed.push([at, end]);
  };

  // "Ca349 goes from 7 to 8 neighbors", "Ca349 coordination drops from 7 to 5", "from 7-coordinate to 8-coordinate".
  for (const m of label.matchAll(new RegExp(`${A}(?:'s)?((?:(?![A-Z][a-z]?\\d)[^.;]){0,40}?)\\bfrom\\s+${NUM}(?:-\\w+)?\\s+to\\s+${NUM}\\b(?:-\\w+)?(?:\\s+(?:neighbou?rs?|ligands?|coordinat\\w*|O\\b|oxygens?|bonds?))?`, "gi"))) {
    if (overlaps(m.index!, m.index! + m[0].length)) continue;
    // "Ca349 gains O39, going from 7 to 8 neighbors": after a comma or colon
    // the count belongs to the sentence's subject, not the atom just before it.
    // So does "Ca259 gains an O13 neighbor, going ..." and "loses 1 framework O (O277), reducing ...":
    // an atom that is the object of a gain or loss doesn't own the count.
    let name = m[1];
    const sentenceStart = Math.max(label.lastIndexOf(".", m.index!), label.lastIndexOf(";", m.index!)) + 1;
    const head = label.slice(sentenceStart, m.index!);
    const isObject = new RegExp(`\\b(?:${GAIN}|${LOSE})\\b`, "i").test(head) && !/^(?:'s)?\s*(?:goes|went|coordination)\b/i.test(m[2]);
    if (/^\s*[,:]/.test(m[2]) || isObject) name = head.match(/[A-Z][a-z]?\d+/)?.[0] ?? name;
    const atom = num(name);
    const [from, to] = [toNumber(m[3]), toNumber(m[4])];
    const delta = netChange(atom);
    const ok = to - from === delta && (!context || context.neighborsBefore(atom) === from);
    const actual = context ? `${context.neighborsBefore(atom)} to ${context.neighborsBefore(atom) + delta}` : `a change of ${delta >= 0 ? "+" : ""}${delta}`;
    // Only "from N to M" is used up, so verbs in the filler ("loses 3 O, gains 2 O, going ...") are still read.
    const fromAt = m.index! + m[0].indexOf(m[2], m[1].length) + m[2].length;
    add(`${name} goes from ${from} to ${to} neighbors (evidence: ${actual})`, fromAt, m.index! + m[0].length, ok);
  }
  // "Ca349 becomes 8-coordinate" needs the starting count.
  if (context) {
    for (const m of label.matchAll(new RegExp(`${A}\\s+(?:becomes|is\\s+now|ends\\s+up)\\s+${NUM}-?\\s*(?:coordinate[d]?|fold)`, "gi"))) {
      if (overlaps(m.index!, m.index! + m[0].length)) continue;
      const atom = num(m[1]);
      const after = context.neighborsBefore(atom) + netChange(atom);
      add(`${m[1]} becomes ${toNumber(m[2])}-coordinate (evidence: ${after})`, m.index!, m.index! + m[0].length, toNumber(m[2]) === after);
    }
  }

  // Gains and losses, with the ion as subject. Each verb's object runs to the
  // next gain/loss verb or the end of the sentence; "loses and regains O286"
  // gives both verbs the same object.
  const verbRe = new RegExp(`\\b(?:(?:briefly|temporarily|transiently|momentarily)\\s+)?(${GAIN}|${LOSE})\\b`, "gi");
  const verbsFound = [...label.matchAll(verbRe)].filter((v) => !overlaps(v.index!, v.index! + v[0].length));
  verbsFound.forEach((v, i) => {
    const sentenceStart = Math.max(label.lastIndexOf(".", v.index!), label.lastIndexOf(";", v.index!)) + 1;
    const subjects = list(label.slice(sentenceStart, v.index!));
    if (!subjects.length) return;
    // The atom right before the verb ("..., O189 gains Ca83"), else the sentence's first atom.
    const subject = (() => {
      const head = label.slice(sentenceStart, v.index!);
      const near = head.match(/([A-Z][a-z]?\d+)\s*$/);
      if (near) return near[1];
      const first = head.match(/[A-Z][a-z]?\d+/);
      return first ? first[0] : subjects[0];
    })();
    const gain = new RegExp(`^(?:(?:briefly|temporarily|transiently|momentarily)\\s+)?${GAIN}$`, "i").test(v[0]);
    const ion = num(subject);
    let objectEnd = label.slice(v.index! + v[0].length).search(/[.;]/);
    objectEnd = objectEnd < 0 ? label.length : v.index! + v[0].length + objectEnd;
    const next = verbsFound[i + 1];
    let segmentEnd = next && next.index! < objectEnd ? next.index! : objectEnd;
    let segment = label.slice(v.index! + v[0].length, segmentEnd);
    if (/^\s*(?:and|then|but|,|and\s+then)\s*$/i.test(segment) && next) {
      const after = label.slice(next.index! + next[0].length).search(/[.;]/);
      segmentEnd = after < 0 ? label.length : next.index! + next[0].length + after;
      const nextNext = verbsFound[i + 2];
      if (nextNext && nextNext.index! < segmentEnd) segmentEnd = nextNext.index!;
      segment = label.slice(next.index! + next[0].length, segmentEnd);
    }
    // Stop at a clause about something else ("..., forming X-Y").
    // "gains O101, Ca347 loses O101": the atom before the next verb is that verb's subject.
    if (next && segmentEnd === next.index!) segment = segment.replace(/[A-Z][a-z]?\d+\s*$/, "");
    // The neighbor count is its own claim: "..., going from 7 to 8 neighbors", ": goes from 8 to 7".
    const cut = segment.search(new RegExp(`,\\s*(?:forming|breaking|while|as|and\\s+(?:the|a)\\b)|[,:]?\\s*\\b(?:going|goes|changing|changes|moving|for\\s+a\\s+total)\\b|\\bfrom\\s+${NUM}\\s+to\\b`, "i"));
    if (cut >= 0) segment = segment.slice(0, cut);
    const all = gain ? gainedOf(ion) : lostOf(ion);
    const when = gain ? "after" : "before";
    const verbText = gain ? "gains" : "loses";
    let found = false;
    // Named partners: "loses O286", "gains water O39".
    for (const m of segment.matchAll(new RegExp(`(?:(?:its|the|a|an)\\s+)?(?:${KIND}\\s+)?(?:atom\\s+)?${A}`, "gi"))) {
      if (m[2] === subject) continue;
      found = true;
      const partner = num(m[2]);
      const kind = m[1] ? kindOf(m[1]) : null;
      const kindOk = !kind || !context || (ofKind([partner], kind, when) ?? [partner]).length === 1;
      add(`${subject} ${verbText} ${m[2]}${kind && context ? ` (${kind})` : ""}`, v.index!, v.index! + v[0].length, all.includes(partner) && kindOk);
    }
    if (found) return;
    // Counted kinds: "3 O (1 hydroxyl, 2 framework O)", "a water", "two neighbors".
    // Counts of the same kind add up: "(1 water, 1 water)" claims 2 water.
    const totals = new Map<string, number>();
    for (const m of segment.matchAll(new RegExp(`\\b${NUM}\\s+(?:new\\s+|more\\s+|additional\\s+|extra\\s+)?${KIND}\\b`, "gi"))) {
      const kind = kindOf(m[2]);
      if (kind) totals.set(kind, (totals.get(kind) ?? 0) + toNumber(m[1]));
    }
    for (const [kind, n] of totals) {
      const matching = ofKind(all, kind, when);
      if (matching === null) continue;
      found = true;
      const counts = readings(ion, gain, matching);
      add(`${subject} ${verbText} ${n} ${kind === "any" ? "neighbor" : kind} (evidence: ${[...counts].sort().join(" or ")})`, v.index!, v.index! + v[0].length, counts.has(n));
    }
    if (found) return;
    // Uncounted: "gains water", "loses oxygen neighbors".
    const bare = segment.match(new RegExp(`^\\s*(?:(?:some|its|their|new|more)\\s+)?${KIND}\\b`, "i"));
    if (bare) {
      const kind = kindOf(bare[1]);
      const matching = kind ? ofKind(all, kind, when) : null;
      if (matching !== null) add(`${subject} ${verbText} ${kind === "any" ? "neighbors" : kind} (evidence: ${matching.length})`, v.index!, v.index! + v[0].length, matching.length > 0);
    }
  });

  // The ligand as subject: "O286 leaves Ca81", "water O39 joins Ca349".
  const LEAVE = String.raw`(?:leaves|leaving|detaches\s+from|detaching\s+from|dissociates\s+from|departs(?:\s+from)?|unbinds\s+from|moves\s+away\s+from|drifts\s+away\s+from|is\s+released\s+(?:from|by)|exits)`;
  const JOIN = String.raw`(?:joins|joining|rejoins|attaches\s+to|re-?attaches\s+to|coordinates\s+(?:to\s+|with\s+)?|re-?binds\s+(?:to\s+)?|returns\s+to|approaches|enters\s+the\s+(?:coordination\s+)?(?:shell|sphere)\s+of)`;
  for (const [verb, formedClaim] of [[LEAVE, false], [JOIN, true]] as const) {
    each(`(?:${KIND}\\s+)?${A}\\s+(?:(?:briefly|temporarily|transiently|momentarily)\\s+)?${verb}\\s+(?:the\\s+)?(?:coordination\\s+(?:shell|sphere)\\s+of\\s+)?${A}`, (m) => {
      const [kindWord, ligand, ion] = [m[1], m[2], m[3]];
      const pairOk = formedClaim ? isFormed(ligand, ion) : isBroken(ligand, ion);
      const kind = kindWord ? kindOf(kindWord) : null;
      const kindOk = !kind || !context || (ofKind([num(ligand)], kind, formedClaim ? "after" : "before") ?? [0]).length === 1;
      return pairOk && kindOk;
    });
  }

  // Remaining "A-B" pairs take the polarity of the nearest verb.
  const verbs = [...label.matchAll(/\b(break\w*|broken|cleav\w*|open\w*|dissociat\w*|los\w*|form\w*|clos\w*)/gi)].map((m) => ({
    at: m.index!,
    broken: !/^(form|clos)/i.test(m[1]),
    ing: /ing$/i.test(m[1]),
  }));
  const PAIR = String.raw`[A-Z][a-z]?\d+\s*-\s*[A-Z][a-z]?\d+`;
  for (const m of label.matchAll(new RegExp(`${A}${SEP}${A}`, "g"))) {
    if (consumed.some(([s, e]) => m.index! < e && m.index! + m[0].length > s)) continue;
    const start = m.index!;
    const end = start + m[0].length;
    // Ring paths like "C1-C4-O5-C1" are not bond claims.
    if (/^\s*-\s*[A-Z][a-z]?\d+/.test(label.slice(end)) || /[A-Z][a-z]?\d+\s*-\s*$/.test(label.slice(0, start))) continue;
    const sentenceStart = Math.max(label.lastIndexOf(".", start), label.lastIndexOf(";", start));
    const clauseEnd = label.slice(end).search(/[,.;]/);
    const limit = clauseEnd < 0 ? label.length : end + clauseEnd;
    // Precedence: "A-B (bond) breaks" > "breaking (the) A-B, C-D and A-B"
    // > a later verb in the clause ("A-B and C-D break") > an earlier verb in the sentence.
    const following = verbs.find((v) => v.at >= end && /^\s*(?:bonds?\s+)?$/i.test(label.slice(end, v.at)));
    const preceding = [...verbs].reverse().find(
      // Only "-ing" verbs lead a list ("breaking A-B, C-D"); "A-B forms, C-D ..." doesn't.
      (v) => v.ing && v.at < start && v.at > sentenceStart &&
        new RegExp(`^\\w*\\s*(?:(?:the|a|an|new|bonds?|and|,|\\s|${PAIR})\\s*)*$`, "i").test(label.slice(v.at, start)),
    );
    const verb =
      following ??
      preceding ??
      verbs.find((v) => v.at >= end && v.at < limit) ??
      [...verbs].reverse().find((v) => v.at < start && v.at > sentenceStart) ??
      verbs.find((v) => v.at >= end);
    if (!verb) continue;
    const ok = verb.broken ? isBroken(m[1], m[2]) : isFormed(m[1], m[2]);
    // Say what was claimed and what the bond actually did.
    const actual = isFormed(m[1], m[2]) ? "formed" : isBroken(m[1], m[2]) ? "broke" : "did not change";
    const text = `${m[1]}–${m[2]} ${verb.broken ? "breaks" : "forms"} (evidence: ${actual})`;
    claim(Object.assign([text], { index: m.index! }) as RegExpMatchArray, ok);
    consumed.pop();
    consumed.push([start, end]);
  }
  return result;
}
