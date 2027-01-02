# Known-answer benchmark

This measures how well Chapters works without anyone labeling events by hand.

It uses reactions from **Transition1x** (Schreiner et al., *Scientific Data* 2022), a public
set of about 10,000 small-molecule reactions. Each reaction comes with reactant,
transition-state and product geometries. Comparing the reactant and product bond graphs gives
the true answer, so the benchmark can score:

- **The detector:** did it find the bonds that really formed and broke (precision, recall,
  F1)? Did it show each reaction as one chapter?
- **The category rules** (`src/chapterChemistry.ts`): did each chapter get the right
  reaction type? The report includes a confusion table.
- **Each local model:** how often did it dismiss a real reaction as an "artifact"? Does its
  label name the atoms that actually changed? How confident was it?

## Run it on your laptop

1. **Get the dataset.** Download `Transition1x.h5` using the instructions in the official
   Transition1x repository (search "Transition1x Schreiner GitHub"). It's a multi-GB HDF5
   file. Keep it outside the repo; `*.h5` is git-ignored.
2. **Build the benchmark** (about 1 minute):
   ```bash
   pip install h5py numpy
   python tools/benchmark/t1x_to_benchmark.py path/to/Transition1x.h5 bench/ --limit 200
   ```
   This writes `bench/reactions/*.xyz` (one trajectory per reaction) and `bench/answers.json`
   (the answer key). Each trajectory holds the reactant, moves through the transition state
   to the product, then holds the product. Any of these files can also be opened in the
   viewer.
3. **Score it:**
   ```bash
   npm run bench -- bench/                                   # detector only, seconds
   npm run bench -- bench/ --models qwen2.5:7b,gemma2:9b     # plus models via Ollama
   ```
   The results go to `bench/report.md` (summary tables) and `bench/report.json` (every
   reaction, with each model's label, for digging into mistakes). `bench/` is git-ignored.

Options:
- `--limit N` scores only the first N reactions, for a quick check.
- `--persist N` changes the detector's persistence filter.
- `--endpoint URL` points at a different Ollama server.

## How the answer key works

- Bonds are covalent-radius based, with hysteresis. A pair is **bonded** below 1.15× the
  radius sum and **unbonded** above 1.25×.
- Pairs that end up between those bounds are recorded as *ambiguous* and not scored. This way
  borderline geometry can't make the detector look right or wrong.
- The category (proton-transfer, ring-change, bond-formation, bond-cleavage, ligand-exchange,
  other) is derived from the bond changes, with the same names the models are asked to use.
- Reactions with no unambiguous bond change are skipped.

## Caveats

- The path between geometries is a **linear interpolation**, not real dynamics. This tests
  the detector's logic (persistence, grouping, transfers) on clean data, not its robustness
  to thermal noise. A later step is to run short real-dynamics trajectories of the same
  reactions.
- The detector draws bonds at 1.2× the radius sum, which sits inside the answer key's
  1.15–1.25 band. Clear-cut changes are scored and borderline ones are ignored.
- Transition1x reactions are elementary steps in small gas-phase molecules (C, N, O, H). Good
  scores here don't automatically carry over to condensed-phase simulations like tobermorite.
- Category accuracy is only as good as the taxonomy. A model might give a correct chemical
  description under a different category.

## What it already caught

On a hand-made test set, the first run showed an H transfer split into two chapters: the H
broke from its donor, then bound to its acceptor 15 frames later, outside the 5-frame
grouping window. The detector now links an atom's bond break to its next bond formation
within 30 frames (`transferWindowFrames`). This is the kind of fix the benchmark is meant to
drive.

## First real run (200 reactions, Oct 2026)

| | Result |
|---|---|
| Bond-change recall / precision | 100% / 99.2% |
| Reactions found exactly | 98% |
| Reactions as a single chapter | 73.5% |
| Category accuracy, qwen2.5:7b / gemma2:9b | 5% / 32.5% |
| False-artifact rate, qwen2.5:7b / gemma2:9b | 13.5% / 2.0% |

What we changed in response:

- **Categories come from rules now, not the model.** The confusion tables showed the models
  mostly echoing whether a bond formed or broke, which they were shown as a hint. They also
  had no way to see rings, and scored 0% on ring changes. `chapterChemistry.ts` now computes
  the category from the local bond graph, using the same rules as the answer key. The model
  receives that category plus each atom's neighbors before and after, and only writes the
  label, the rationale and the artifact call.
- **Exchanges link in either order.** A bond forming first and the old one breaking later
  (associative substitution) used to split into two chapters. Opposite-direction changes on
  the same atom now link within `transferWindowFrames`.
- **Split diagnostics.** The report now shows how far apart split chapters are and whether
  they share atoms. That tells us whether the remaining splits are concerted changes on
  different atoms, or a frame-spacing effect of the interpolated path.

The category accuracy in the next run measures the rules, not a model. Since the rules
mirror the answer key, expect it to be high. Misses point to detector or grouping errors
(a split reaction leaves the main chapter with only part of the change), not to the rules.

## Second run (same 200 reactions, detector + rules)

| | First run | Second run |
|---|---|---|
| Bond-change recall / precision | 100% / 99.2% | **100% / 100%** |
| Reactions found exactly | 98% | **100%** |
| Reactions as a single chapter | 73.5% | **98%** |
| Category accuracy | 5% / 32.5% (models) | **99%** (rules) |

What the inputs showed, and what changed:

- **The answer key missed H₂ eliminations.** The 10 "bond-cleavage" reactions were really
  two H atoms leaving and bonding to each other. The H–H bond (0.74 Å) fell in the key's
  ambiguous band, and a converter bug skipped pairs moving from unbonded into that band.
  Fixed: H–H pairs use 0.80 / 1.00 Å bounds, any change into or out of the band counts as
  ambiguous, and there's a new `h2-elimination` category (14 reactions). `--rekey` rebuilds
  `answers.json` from the `.xyz` files, so this didn't need the dataset again.
- **The viewer never drew H₂ properly.** The generic rule (1.2 × radius sum = 0.744 Å) sits
  exactly at H₂'s bond length. `bonds.ts` now uses a fixed 0.85 Å H–H cutoff. This affects
  the 3D view too.
- **Concerted changes on neighboring atoms split.** Split chapters were almost always one
  bond apart, not sharing an atom. Changes on bonded neighbors now link within the group
  window, now 10 frames (sweep: 5 → 92.5%, 8 → 95.5%, 10 → 98%, 15 → 98.5% single
  chapter).
- **Over-merging check.** The benchmark has one reaction per file, so it rewards merging.
  So we also built 180 files with two different reactions on molecules 3 Å apart, at several
  time offsets. At windows of 5, 10 and 15 frames, no chapter mixed the two molecules,
  because linking follows bonds, not distance.
- **"O0 swaps H7 for H7"** is now labeled as a transient break and re-form.

Still open:

- 4 reactions still split. Their changes are two bonds apart and 6–14 frames apart in time.
- In a fully bonded network such as a crystal, every bond change counts as a ring change,
  and the generic distance rule bonds metal pairs like Ca–Ca. The rules are validated on
  small gas-phase molecules. Solids need their own bonding rules. (Since fixed for Ca–Ca:
  see "Bonding rules for ionic solids" below. Ring changes in crystals are milestone 1.3.)

## Third run: models with bonding context (Oct 2026)

With the rule category and each atom's neighbors in the prompt:

| | gemma2:9b | qwen2.5:7b |
|---|---|---|
| False-artifact rate (was 2.0% / 13.5%) | 0% | 0% |
| Atoms named in label (was 84.1% / 80.5%) | 91.0% | 84.3% |
| **Labels fully correct** (new check, scored offline from this run) | **96.7%** (147/152) | 77.0% (147/191) |
| Ligand exchanges described correctly | 20/21 | 7/36 |
| Seconds per reaction | 15.9 | 5.5 |

- "Atoms named" was too generous. A label can name the right atoms in the wrong roles.
  `tools/benchmark/claims.ts` now reads each label's claims ("X moves from A to B",
  "A-B breaks", "X binds to Y", "X swaps A for B", "X and Y form H2") and checks every one
  against the answer key. gemma is clearly more accurate. qwen mostly fails on exchanges,
  writing "X swaps A for B" with the wrong atoms; that wording came from an example in
  the prompt.
- Changes: the prompt now includes the detector's own summary, which names the exact roles
  for single transfers and swaps. The copyable example is gone, and the model is told to
  claim only bonds that appear in the formed / broken lists.
- gemma's 9 errors were Ollama dropping the connection, not model failures. Requests now
  retry twice (after 2 s and 5 s) on a dropped connection or a 5xx.
- **Caveats.** The benchmark has no real artifacts, so a 0% false-artifact rate only shows
  the models don't dismiss real chemistry. It doesn't show they can spot an artifact; that
  needs decoy events. Confidence is ~0.95 on everything, so it says nothing yet.

## Fourth run: role summary in the prompt (Oct 2026)

The claim checker was widened (transfers written as "proton transfer from N1-H9 to C0",
"N6 accepts a proton from C1", "C0 transfers H7 to C1", swaps written as "exchanges bonding
partner from A to B", bond lists after "breaking"/"forming", ring paths skipped). It's now
covered by 27 test cases, and spot checks against the answer key confirmed the flagged
labels. Both runs were re-scored with it:

| | gemma2:9b run 3 | gemma2:9b run 4 | qwen2.5:7b run 3 | qwen2.5:7b run 4 |
|---|---|---|---|---|
| Labels fully correct | 90.2% (166/184) | 87.3% (110/126) | 76.8% (149/194) | 86.9% (133/153) |
| Labels with a false claim | 18 | 16 | 45 | 20 |
| Vague (no atom names) | 0 | 0 | 0 | 16 |
| Ligand exchanges correct | 25/33 | 18/18 | 7/36 | 24/28 |
| Errors | 9 | 72 | 0 | 0 |

On the 123 reactions gemma labeled in both runs, it was correct 104 → 106 times and wrong
14 → 15 times, so the prompt change made no difference to gemma. qwen's false claims more
than halved, mostly on exchanges, but it got vaguer: 47 labels had nothing checkable, up
from 6.

Why gemma had 72 errors and took 51 s per reaction: the evaluator alternated models on every
reaction. On an 8 GB GPU the two models don't fit together, so Ollama reloaded one on every
call and some requests passed the 120 s limit. The retry inherited the already-expired
timer, so it couldn't help, and the error wrongly said "Can't reach Ollama".

Fixes:
- `npm run bench` now runs each model over every reaction before starting the next.
- Each attempt gets its own time limit, and a timeout says so.
- The prompt requires atom names (H7, C2) rather than "hydrogen" or "nitrogen".
- The report has a "Vague" column.

## Fifth run: models one at a time (Oct 2026)

| | gemma2:9b | qwen2.5:7b |
|---|---|---|
| Labels fully correct | 85.8% (139/162) | 77.3% (102/132) |
| Labels with a false claim | 23 | 30 |
| Vague (no atom names) | 0 | 33 |
| Errors | 31 (timeouts) | 0 |
| Seconds / reaction | 125.8 | 1.9 |

On the 163 reactions gemma labeled in both run 3 and this run, it was correct 140 vs 134 times.
That's within run-to-run noise at temperature 0.2, so gemma is steady at roughly 86–90%.

What the timings showed: a normal gemma request took about 8 s, but some hung until the
120 s limit. 128 s means one hang and a retry, 253 s two, and 367 s three, which became an
error. With a JSON schema, gemma2 on Ollama can keep emitting whitespace with nothing to
stop it. qwen ignored the new "name atoms" instruction and got vaguer: 33 labels such as
"Nitrogen gains hydrogen, loses carbon bond".

Fixes in the model client (`src/chapterAI.ts`):

- Output is capped at `num_predict` = 64 + 160 tokens per event. An answer that hits the cap,
  or isn't valid JSON, is retried, so it doesn't hang.
- Suggestions must be grounded. A label has to name at least one atom that changed, and only
  atoms in the event or bonded to it. Others are dropped and counted; the report's column is
  "Dropped as ungrounded".
- A failed batch no longer ends a run. Three failures in a row stop it, keeping what was
  named. The panel reports how many requests failed and why.

## Sixth run: bounded output (Oct 2026)

| | gemma2:9b | qwen2.5:7b |
|---|---|---|
| Labels fully correct | 85.6% (119/139) | 77.6% (90/116) |
| Dropped as ungrounded | 8 | 42 |
| Errors | 46 | 0 |
| Seconds / reaction | 19.2 (was 125.8) | 1.9 |

The output cap ended the 2-minute hangs, and gemma's median request is now 18 s. All 46 of its
errors are the same: three attempts, each hitting the cap (224 tokens for one event, when an
answer needs about 80). So gemma isn't being verbose. Schema-constrained decoding lets it
emit whitespace indefinitely, and the same request reproduces the loop.

Fix (`src/chapterAI.ts`):
- Once a reply is cut off, the rest of the run uses plain decoding. The prompt states the
  JSON shape, and the reply is parsed leniently: code fences are tolerated, and complete
  suggestion objects are recovered from a reply that stopped part-way.
- If a cut-off reply still recovered some suggestions, the missing ones are requested again
  without the schema, and the more complete answer is kept.

Accuracy is unchanged at about 86% for gemma and 78% for qwen. qwen's 42 drops are labels
with no atom names.

## Seventh run: no errors, and a self-check (Oct 2026)

| | gemma2:9b | qwen2.5:7b |
|---|---|---|
| Errors | 0 (was 46) | 0 |
| Seconds / reaction | 3.9 (was 19.2) | 1.9 |
| Reactions with a suggestion | 192 | 177 |
| Labels fully correct | 83.7% (144/172) | 77.2% (112/145) |
| Dropped as ungrounded | 8 | 23 |

Switching to plain decoding after a loop removed every error. On the 144 reactions gemma
labeled in both run 6 and this one, it was correct 117 vs 112 times and wrong 20 vs 21 times,
so accuracy didn't change; the plain-decoded labels are just longer.

The remaining wrong labels follow two patterns. One is an H transfer described in reverse
("N0 transfers H7 to C2" when H7 moved from C2 to N0). The other is an extra bond invented in
multi-bond events ("breaking O0-C1 and C1-C5" when C1-C5 never changed). Both contradict the
detector's own evidence, so the viewer now checks them.

**Self-check.** The claim checker moved into the app (`src/chapterClaims.ts`). Each
suggestion's claims are checked against the event's detected bond changes. A contradiction is
flagged in the list and in the inspector, for example "Si3–Ca58 breaks (evidence: formed)".
Flagged suggestions stay visible rather than being removed. Applied offline to this run's
labels:

| | gemma2:9b | qwen2.5:7b |
|---|---|---|
| Flagged | 23, all really wrong | 29, all really wrong |
| Wrong labels caught | 23 of 28 | 29 of 33 |
| Fully correct among unflagged | **96.6%** | **96.6%** |

On this benchmark the detector's evidence equals the answer key, so the check is as good as
it can be. On real simulations it's only as reliable as the detector.

`npm run bench` now reports this as "Self-check against the detector's evidence".

## Note before the next run: H₂ names were being dropped

The grounding filter read "H2" in "H6 and H8 form H2" as an atom named H2. That atom wasn't in
the event, so every correct H₂-elimination name was discarded as ungrounded. That explains
gemma's low H₂ counts (3 of 6 checkable in run 7). Molecule formulas (H2, O2, N2, …) that
aren't atom names in the event are now ignored by the filter. The detector's own names are
also in plain language now ("H11 moves from C4 to O0", "12 bonds change around Si9: 9 form,
3 break"), and all 166 checkable ones agree with their bonds under the claim checker.

## Eighth run: H₂ fix confirmed (17 Oct 2026, commit 21f809e)

| | gemma2:9b | qwen2.5:7b |
|---|---|---|
| Labels fully correct | 82.3% (149 of 181 checkable) | 82.8% (135 of 163) |
| Dropped as ungrounded | 1 (was 8) | 9 (was 23) |
| H₂-elimination names correct | 12/12 (was 3/6) | 11/13 (was 4/9) |
| Self-check: flagged and really wrong | 25 of 25 | 24 of 24 |
| Wrong labels caught | 25 of 32 | 24 of 28 |
| Fully correct among unflagged | **95.5%** | **97.1%** |
| Seconds per reaction, median (95th pct.) | 3.5 (5.8) | 1.7 (2.1) |
| Errors | 0 | 0 |

The fix worked. gemma's percentage dipped slightly, but more of its labels are now kept and
checked (181 vs 172), so it got more names right in total (149 vs 144). qwen gained the most
(112 → 135 correct) and now matches gemma's accuracy at twice the speed. gemma still gives a
usable name for more events, so it stays the default.

## Bonding rules for ionic solids (Dec 2026, roadmap milestone 1.2)

On the tobermorite crystal (`public/samples/tobermorite.xyz`, tobermorite 11 Å,
Ca4Si6O15(OH)2·5H2O), the covalent-radius rule alone produced 352 Ca–Ca "bonds" up to 4.2 Å
apart and 128 Ca–Si "bonds" at 3.2 Å, and its Ca–O cutoff (2.90 Å) sat on the outer edge of
the first Ca–O shell (2.3–2.9 Å). Two rules in `src/bonds.ts` fix this:

- **Alkali and alkaline-earth metals bond only to anions** (N, O, F, S, Cl, Se, Br, I). They
  are ions in silicates, cements, clays and electrolytes. Metallic Ca or Na would need this
  rule relaxed.
- **Ca–O cutoff 3.10 Å**, the minimum of the Ca–O distance distribution over the 30-frame
  trajectory (`tobe.xyz`). 32% fewer Ca–O pair-frames sit within 0.05 Å of 3.10 Å than of
  2.90 Å, so thermal motion crosses it less often.

| Tobermorite crystal frame | Radius rule | With the pair rules |
|---|---|---|
| Si with exactly 4 O | 192 of 192 | 192 of 192 |
| Ca with 7 O (the crystal's sevenfold coordination) | 128 of 128 | 128 of 128 |
| Ca–Ca bonds | 352 | 0 |
| Ca–Si bonds | 128 | 0 |
| Ca–Ca or Ca–Si bonds anywhere in the 30-frame trajectory | present | none |

Silicon crystals keep their Si–Si bonds (diamond-cubic Si is fourfold), and C, H, N, O are
unchanged, so the Transition1x numbers above still hold (CI checks this on every push). Tests:
`tests/bonding.test.ts`.

Correction: event counts first reported here for `tobe.xyz` (3 events before, 2 after) were
measured with its atoms shuffled between frames; see the next section.

## Coordination and bridge categories (Dec 2026, roadmap milestone 1.3)

**First, a broken sample.** `public/samples/tobe.xyz` declares 7 number columns after the
element (`pos`, `charge`, `forces`) but each line has 10, so its declared `id` column pointed
at a force value. The parser found no valid IDs and kept atoms in file order, which changes
every frame: up to 1,344 of 1,408 atoms seemed to jump between frames, and every event found
on this sample until now was an artifact. The parser now takes the ID from the last column
when the ID is declared last and a line has extra columns. With that, no atom changes element
or jumps. The file is a **tensile test**: the cell is stretched along the layer-stacking axis
from 23.42 to 26.92 Å (+15%), two frames per strain step.

**What the detector now finds in it.** 426 Ca–O bonds change as the layers are pulled apart.
Grouping by shared atoms chained them into 3 events of up to 237 bonds, because neighboring
Ca ions share oxygens. Groups made only of bonds to ionic cations are now split per ion, so
each event is one ion's change: 128 events with 1 to 12 bond changes each.

**Two categories for solids**, checked before "ring change" (which fires on almost anything
in a fully bonded crystal):

- `coordination-change`: every changed bond joins an ionic cation (Ca, Na, Mg, ...) to a
  neighbor. Named by the ion's neighbor count and what it lost and gained, e.g. "Ca611 goes
  from 7 to 5 neighbors: loses 3 O (1 hydroxyl, 2 framework O), gains 1 hydroxyl". Oxygens
  are water (2 H), hydroxyl (1 H) or framework O.
- `bridge-change`: a bond between a network former (Si, Al, B, P, Ge) and an oxygen that links
  two formers breaks or forms, i.e. a silicate chain splitting or joining.

| Tobermorite tensile test | Before 1.3 | After |
|---|---|---|
| Events called "ring change" | all (on shuffled atoms) | 0 of 128 |
| Events called "coordination change" | 0 | 128 of 128, one Ca each |
| Neighbor counts in the names add up (after = before − lost + gained) | | 128 of 128 |
| False claims in the detector's names (claim checker) | | 0 |

Also fixed: in a cell that changes between frames, atom motion for the jump check is now
measured in fractional coordinates. Cartesian minimum images add the cell's change to any atom
that wraps through a wall (3 Å for a 100 Å cell stretched 3% per frame), enough to pass the
2.5 Å jump threshold and silently drop a real bond change.

Still open for 1.3: agreement with reviewers on at least 85% of categories needs the reviewed
tobermorite set (milestone 1.7). Tests: `tests/coordination.test.ts`. Molecules are unchanged:
the Transition1x check still passes.

## Decoy test (Dec 2026, roadmap milestone 1.4)

`npm run decoys -- bench/` (`tools/benchmark/decoys.ts`) adds 40 frames of the product held
still to each of the 200 reactions, then injects decoys on bonds and atoms the reaction does
not touch, at known frames. Results in [bench/decoys/report.md](../bench/decoys/report.md).

| Decoy | Rejected | Same decoy with its filter off |
|---|---|---|
| A bond stretched to 1.3× its cutoff for 1 frame | 191 of 191 | 0% rejected (persistence 1 frame) |
| The same for 2 frames | 191 of 191 | 0% (persistence 1 frame) |
| An atom displaced 6 Å and left there | 200 of 200 | 0% (no jump rule) |
| The molecule drifting through the walls of a 24 Å periodic box | 200 of 200 | 48.5% (cell ignored) |
| **All** | **782 of 782 (100%)** | |

With the decoys present, all 542 real bond changes are still found and all 200 reactions are
recovered exactly. (Nine reactions have no bond the reaction leaves alone, so they get no
flicker decoy.)

**A decoy that passes on purpose.** A bond held just past its cutoff (1.1×) for 5 frames
lasts longer than the 3-frame persistence rule, so it is reported, in 200 of 200 cases as one
event. Such events, where every bond that breaks re-forms (or the reverse), now have their own
category, `transient`, named for example "C2–H7 bond breaks and re-forms". This also covers the
methane baseline's C–H vibrations and 61 of the 128 Ca events in the tobermorite tensile test
(Ca ions that lose and regain the same oxygens).

What this does and doesn't show:

- The 1–2 frame flickers are rejected by construction (persistence 3 frames). The controls show
  the filters are what does it. The harder noise is flicker that lasts longer, as in the
  methane run; persistence in femtoseconds and two cutoffs are milestone 2.2.
- **The model's "possible artifact" flag (1.4 passes; commit c76a0c4, run on the 4070).** The
  flag is scored on the sustained decoy, a bond held at 1.1x its cutoff for 5 frames. It passes
  the persistence filter, so the detector reports it as a "transient" event, and only the model
  can say it is not chemistry. Real reaction events should not be flagged.

  | Model | Decoys flagged (recall) | Flags that were decoys (precision) | Real events flagged | Real events where a bond breaks and re-forms, flagged | Time |
  |---|---|---|---|---|---|
  | gemma2:9b | 99.0% (189 of 191) | 100% (189 of 189) | 0 of 203 | 0 of 24 | 44.3 min |
  | qwen2.5:7b | 1.7% (3 of 180) | 100% (3 of 3) | 0 of 185 | 0 of 21 | 32.4 min |

  The last column is the harder control. Those real events have the same bond in both lists, like
  the decoy, so a model that flagged every "breaks and re-forms" event would fail it. gemma2
  flagged none of them, so it is telling the decoys apart, not just flagging every transient
  event. qwen2.5 describes the decoys correctly ("C5–H9 bond fluctuates near cutoff") but almost
  never sets the flag. Use gemma2:9b when the artifact flag matters. qwen2.5 named 180 of the 191
  decoys; its other 11 names were dropped by the grounding check.

  The run saved its names in `bench/decoys/names.json`, so the report can be rebuilt without
  Ollama: `npm run decoys -- bench/ --models gemma2:9b,qwen2.5:7b`. Before it starts, the run
  checks that Ollama answers and that the models are pulled, but only if some reactions still need
  names. A stopped run resumes where it left off. Reactions a model fails on are not saved, so they
  are asked again. `--fresh` starts over.

## Thermal tobermorite run (Dec 2026, roadmap milestone 1.5)

`tools/thermal/run_tobermorite.py` builds a 352-atom repeating cell of tobermorite (a quarter
of the tensile-test example, 32 Ca, 48 Si, 39 water molecules) and runs it with LAMMPS ReaxFF.
The ReaxFF Ca/Si/O/H force field is by Manzano, Pellenq, Ulm, Buehler and van Duin (J. Am.
Chem. Soc. 2012). The script downloads it from a public repository at a fixed commit and does
not commit it.

The run: minimization, then 10 ps NPT (triclinic) at 300 K and 1 atm, then 100 ps NVT
production at 300 K with a 0.25 fs step and a frame every 10 fs (10,001 frames). It took
2.4 h on 4 OpenMP threads. Over production the mean temperature is 299.7 K. ReaxFF shrinks
the cell by 11% (4,231 → 3,778 Å³). The mean pressure is +0.38 GPa (standard deviation 1.36 GPa,
which is normal for a 352-atom cell).
Report: `npx tsx tools/thermal/report.ts <dump> bench/thermal/tobermorite-300K`, results in
[bench/thermal/tobermorite-300K/report.md](../bench/thermal/tobermorite-300K/report.md).
The dump (129 MB) is not committed.

| Measure | Value |
|---|---|
| Events | 2,071 (20.7 per ps) |
| Bond type changed | Ca–O only (7,834 bond changes); no Si–O bond breaks at 300 K |
| Categories | transient 69%, coordination change 31% |
| Event duration, median | 280 fs |
| Detector time | 23 s for 10,001 frames (153,000 atom-frames per second) |

Only Ca–O bonds change, which is the right chemistry: the silicate chains stay whole at room
temperature, and Ca ions trade oxygens with their neighbors and with water. LAMMPS's own
`fix reaxff/species` (written to `species.out` in the same run, the baseline for 1.6) agrees:
the framework stays one molecule all run, and it shows water joining and leaving it.

**The noise is long-lived.** Changing how long a bond change must last before it counts:

| Persistence | Events per ps | Transient |
|---|---|---|
| 3 frames (30 fs, the default) | 20.7 | 69% |
| 5 frames (50 fs) | 20.9 | 66% |
| 10 frames (100 fs) | 20.7 | 62% |
| 20 frames (200 fs) | 17.6 | 25% |

Most events are Ca–O distances that cross the 3.10 Å cutoff and come back within a few hundred
femtoseconds. Persistence alone hardly removes them until 200 fs, and by then it also merges
real events. The fix is two cutoffs (a bond breaks above one distance and forms below a smaller
one), milestone 2.2. This run is now its test case.

**1.5 passes.** The pass test is that at least 80% of the model names are checkable against
the detected bonds. With the extended checker, gemma2:9b is 99.0% checkable and qwen2.5:7b
95.4% (details below). The models run on the laptop, because they need Ollama:
`npx tsx tools/thermal/report.ts <dump> bench/thermal/tobermorite-300K --models gemma2:9b,qwen2.5:7b`.
The report reads the dump gzipped, so the 54 MB `.gz` can be copied in instead of rerunning
LAMMPS (`python tools/thermal/run_tobermorite.py`, 2.4 h on 4 threads).

### Claim checker for coordination (Dec 2026, for 1.5)

The first `--models` run on the 4070 named 2,073 events (gemma2:9b) and 1,954 (qwen2.5:7b). Only
10.4% and 6.0% of the names made a claim the checker could test, against the 80% the pass test
needs. When a name was testable it was almost always right (99.5% and 100%). The checker was
built for molecular reactions and read only bond pairs, transfers and swaps. It had no way to
read how ions are described. It now reads:

| Claim | Example | Checked against |
|---|---|---|
| Neighbor counts | "Ca349 goes from 7 to 8 neighbors", "coordination drops from 7 to 5", "becomes 6-coordinate" | count before the event, and the net change (bonds formed − broken) |
| Gains and losses | "loses 3 O (1 hydroxyl, 2 framework O), gains a water", "releases water" | the ion's lost or gained partners of that kind (water, hydroxyl, framework O, any O, any neighbor) |
| Named partners | "Ca81 loses O286", "briefly loses and regains O286", "swaps water O2 for hydroxyl O4" | that bond broke or formed, and its kind when one is named |
| The ligand as subject | "O286 leaves Ca81", "hydroxyl O4 joins Ca1" | that bond broke or formed, and its kind |
| Flicker | "Ca81–O286 bond flickers / oscillates" | the bond both broke and formed in the event |

The ligand kinds come from the bond graphs around the event (`claimContext` in
`src/chapterChemistry.ts`, the same ones the detector's names use). A bond that flips several
times in one event appears once per flip, so a count of losses is accepted if it matches any of
three readings: every flip (as the detector counts), distinct partners, or the net change.
Counts of the same kind add up, so "(1 water, 1 water)" claims two waters. Before/after
neighbor counts must be exact.

Tests (`tests/coordclaims.test.ts`): all 128 detector names on the tobermorite tensile test are
checkable and correct. Every coordination name with its starting count, final count or a ligand
kind changed is caught. 25 model-style names are checked against a fixed event. The 28 molecule
cases from real model output still give the same results.

`tools/thermal/report.ts` now saves every model name in `report.json`. It also reports names
without atom names and names the checker still can't read, with examples.
`--reuse-names` re-scores the saved names without asking the models again. The earlier run did
not save its names, so the next step is one more `--models` run on the laptop; after that,
checker changes can be scored in a minute.

**Second models run (commit 40cc5f6).** This run saved the names. gemma2:9b: 38.3% checkable,
74.2% of those correct. qwen2.5:7b: 81.5% checkable, 99.4% correct. Reading the saved names
showed two gaps in the checker, not in the models:

- A count after a partner was given to the partner. In "Ca349 gains O39, going from 7 to 8
  neighbors", O39 was read as going from 7 to 8. This was most of gemma2's 205 false claims.
  A count after a comma or colon, or after the object of a gain or loss, now belongs to the
  sentence's first atom. The neighbor count is no longer read as a kind count either ("gains
  1 framework O: goes from 7 to 8 neighbors" was read as "gains 8 neighbors"). In "Ca1 loses
  O2, O4 gains Ca1", the atom right before a verb is that verb's subject.
- Most unread names were flicker wordings: "O298 and Ca351 briefly bond and then separate",
  "repeatedly form and break a bond", "the bond between X and Y forms and breaks", "vibrate
  across the cutoff", "X-Y transient bond fluctuation", "X oscillates with Y". All are read
  now and checked as a bond that both broke and formed.

Re-scored with `--reuse-names` on the laptop (commit 821b550), on the same trajectory:

| Model | Named | Checkable | Correct, of checkable | False claims | Unread |
|---|---|---|---|---|---|
| gemma2:9b | 2,076 of 2,090 | 99.0% (2,055) | 97.0% | 61 | 21 |
| qwen2.5:7b | 1,943 of 2,090 | 95.4% (1,853) | 99.3% | 13 | 90 |

Most of the false claims left are real: gemma2 lists partner atoms that are not in the event.
Most unread names make no testable claim ("Ca350 coordination changes") or say only part of a
flicker ("O189 and Ca344 briefly form a bond").

This run's trajectory is a separate LAMMPS run from the one in the docs above (2,090 events
against 2,071; same script and settings). The 1.7 review set is tied to the first run's dump by
its sha256.

## Species baseline on the thermal run (Dec 2026, roadmap milestone 1.6)

The same 100 ps tobermorite run, read by LAMMPS's `fix reaxff/species` and by Chapters, with a
reason for every difference. Results in
[bench/thermal/species-baseline/report.md](../bench/thermal/species-baseline/report.md).

`fix reaxff/species` only writes molecule counts. To see which atoms a species change involves,
`tools/thermal/rerun_bonds.py` re-reads the dump with LAMMPS `rerun` and writes ReaxFF's own
bonds (bond order ≥ 0.3, the cutoff `fix reaxff/species` uses) for every frame (8 min).
`tools/thermal/species_baseline.ts` then compares the two bond graphs. A species change is a
bond that joins two molecules or splits one. It is lasting if the old state held for 3 frames
and the new one holds for 3 frames, the same rule as Chapters' persistence.

**Check first: are the per-atom bonds the ones `fix reaxff/species` used?** The rebuilt counts
equal `species.out` on 9,835 of 10,001 frames. The other 166 come from timing.
`tools/thermal/species_offset.py` continues the run for 8,000 steps and saves every step.
`species.out` at step N equals the species recomputed from the positions at step N−1 in 200 of 200
cases, but those at step N in only 195. So the counts are one MD step (0.25 fs) behind the dump.
ReaxFF's species change 5,721 times in 400,000 steps (1.4% of steps), in line with the 1.7% of
frames that differ.

| | fix reaxff/species | Chapters |
|---|---|---|
| What a bond is | ReaxFF bond order ≥ 0.3 | distance rules (Ca–O up to 3.10 Å) |
| Usual species list | framework + 40 H₂O | framework with 16 waters attached + 24 H₂O |
| Lasting species changes | 1,569 (15.7 per ps), all Ca–O | 16 (0.16 per ps), all Ca–O |
| Events of any kind | | 2,071 (20.7 per ps) |

Every difference has a reason:

- **1,561 of 1,569 ReaxFF species changes (99.5%)** are Ca–O bonds whose bond order crosses 0.3
  (at a median of 2.60 Å) while the atoms stay inside Chapters' 3.10 Å cutoff. ReaxFF counts
  such a water as part of the framework at one moment and free at the next, so the framework's
  formula changes about 16 times per ps. Chapters keeps that water
  bonded throughout. The other 8 are matched by Chapters events on the same bond.
- **2,063 of 2,071 Chapters events (99.6%)** cannot change a species in ReaxFF's view: both
  atoms belong to the one framework molecule before and after. Species tracking cannot see these at all. They are the Ca
  coordination changes that milestone 1.3 names. Of the other 8, 3 match a lasting ReaxFF
  species change. In 3, ReaxFF's bond changes too but for under 3 frames. The last 2 are bonded
  by distance only (the bond order never reaches 0.3).
- All 16 of Chapters' own lasting species changes are part of a Chapters event.
- ReaxFF also gives bond orders ≥ 0.3 between Ca ions (3 bonds in the first frame, 22,714
  changes over the run). Chapters' rules never bond metal to metal. These bonds join Ca that are
  already in the framework, so no species changes come from them.

So for a solid with ionic bonds the two tools measure different things. Species counts depend
on where the bond-order cutoff falls inside the Ca–O coordination shell, and they miss events
inside the framework entirely. Chapters tracks coordination. For gases, where nearly every
reaction changes species, the comparison is milestone 3.2.

Run it: `python tools/thermal/rerun_bonds.py`, `python tools/thermal/species_offset.py`, then
`npx tsx tools/thermal/species_baseline.ts tools/thermal/work bench/thermal/species-baseline`.
Parser tests: `tests/species.test.ts`.

## Reviewed tobermorite set (Dec 2026, roadmap milestone 1.7): ready for reviewers

Pass test: at least 100 events, each reviewed by at least 2 people from the group, Cohen's
κ ≥ 0.6 on accept or reject, and the set exported. The tools are done. The reviews themselves
are the group's to do: see [review-guide.md](review-guide.md).

- **The set:** [bench/review/tobermorite-300K/review-set.json](../bench/review/tobermorite-300K/review-set.json),
  120 of the 2,071 events from the 100 ps run (72 transient, 48 coordination changes). It is
  stratified by category, with shares proportional to the square root of each category's count,
  and drawn with seed 1 (`tools/review/make_set.ts`). It records the trajectory's SHA-256 and the
  detector version and settings.
- **The viewer:** loading a set's `.json` limits the Chapters panel to its events. Export then
  writes the set's name and asks for the reviewer's name. Reviewers can correct the category,
  which gives the second half of 1.3. The viewer also opens `.gz` trajectories now.
- **The agreement:** `tools/review/agreement.ts` reads the reviewers' exports and gives Cohen's κ
  for each pair (Fleiss' κ for three or more), the 1.3 category check, and a table of
  disagreements. It writes `reviewed-set.json`, the data set with every decision and the
  consensus.

Checked: `tests/review.test.ts` tests κ on textbook examples (Cohen 0.40, Fleiss 0.210), the
sampler (stratified, reproducible) and the agreement on two synthetic reviewers. In a browser
(Playwright), the gzipped dump loads with the set in either order, all 120 set events are
found, and the export carries the decisions, a corrected category and the reviewer's name.

## Two cutoffs and settings in femtoseconds (Dec 2026, roadmap milestone 2.2)

Pass test: the event count changes by less than 5% when the same run is saved every 5 fs
instead of every 10 fs.

The run: the same 352-atom tobermorite cell at 300 K (`run_tobermorite.py --ps 50 --dump-fs 5`),
10 ps equilibration, then 50 ps saved every 5 fs (10,001 frames, 1.5 h on 4 threads). The
10 fs version keeps every second frame. Tool: `npx tsx tools/thermal/sampling.ts <dump>
bench/thermal/sampling-5fs --fs-per-frame 5`, results in
[bench/thermal/sampling-5fs/report.md](../bench/thermal/sampling-5fs/report.md).

| Settings | Events at 5 fs | Events at 10 fs | Change | Pass |
|---|---|---|---|---|
| frames (3/10/30 frames, old), one cutoff | 2,134 | 1,094 | −48.7% | no |
| **fs (30/100/300 fs), one cutoff** | **1,097** | **1,094** | **−0.3%** | **yes** |
| fs, break at 1.05× the cutoff | 988 | 979 | −0.9% | yes |
| fs, break at 1.1× the cutoff | 1,007 | 1,000 | −0.7% | yes |
| fs, break at 1.15× the cutoff | 132 | 162 | +22.7% | no |

**It passes with the settings in fs.** With settings in frames, halving the saving interval
halves every time window. More short Ca–O stretches then count, and the 5 fs run finds twice
the events. With settings in fs, the windows stay the same length of time, and the count
changes by 0.3%.

**The second cutoff is not the default.** Every event in this run is a Ca–O bond; no covalent
bond changes at 300 K. So the break factor only moves the Ca–O break distance: 3.26, 3.41 and
3.57 Å for 1.05, 1.1 and 1.15. A Ca–O distance histogram over the run (every 20th frame) shows why
the results depend so much on the factor:

| Ca–O distance (Å) | Population |
|---|---|
| < 2.9 | first shell |
| 2.95–3.05 | gap (fewest) |
| 3.1–3.4 | a small group, peak near 3.3 |
| 3.45–3.55 | gap |
| 3.6–4.1 | second shell |

The 3.10 Å cutoff sits on the rising edge of the 3.3 Å group, so those oxygens cross it often.
A break past 1.05× or 1.1× cuts bond changes by 7% and 24% but does not change the event
count much. At 1.1× many transients become coordination changes (487 and 513 at 10 fs, against
814 and 280 with one cutoff), because a bond made by the 3.3 Å group is held. At 1.15× the
break distance is past the 3.5 Å gap, so a bond almost never breaks: 162 events, and the test fails.
The count measures where the break distance falls in this distribution, not a better answer,
so the default stays at one cutoff (factor 1). The setting is in the viewer under "Detection
sensitivity" for anyone who wants it.

**For 1.2 (bonding rules):** the gap in the Ca–O distribution is at about 3.0 Å, not 3.10 Å. A
Ca–O cutoff of 3.0 Å would sit in the gap and probably remove most of the transient flicker by
itself. That changes events, so it would need a new detector version and a new review set. It
is not done here.

**Default unchanged.** Without the time between frames, the detector uses the frame settings as
before. At 10 fs per frame the fs settings are the same 3/10/30 frames, so the 100 ps run, its
reports and the 1.7 review set are unchanged (DETECTOR_VERSION stays 6). To get the fs
settings, give the time between frames: `fsPerFrame` in code, or the "time between saved
frames" field in the viewer.

Checked: `tests/hysteresis.test.ts` covers one cutoff against two on a Ca–O distance that hovers
at the cutoff, the frame conversions (5, 7, 10 and 50 fs), and the same motion saved at 5 and
10 fs giving the same events. All 118 tests, the benchmark check and the decoy check pass with
the defaults.

## Machine review (Jan 2027, roadmap 1.3 and 1.7)

The group cannot review the 120-event set, so the pass tests for 1.3, 1.7 and P4 now accept
reviewers that are not people. They have to be independent of the detector: none of them sees the
detector's name or category. How to run them: [review-guide.md](review-guide.md#machine-review-when-the-group-cannot-review).

- **ReaxFF bond orders.** LAMMPS reads the dump again (`rerun`) and gives the force field's bond
  order for each changed pair in every frame. The bond order is ReaxFF's own measure of bonding,
  so this reviewer does not use our cutoffs.
- **Two local models** (gemma2:9b and qwen2.5:7b through Ollama). Each gets the distance of every
  changed pair and the ion's number of neighbors, from 100 fs before the event to 100 fs after,
  with the accept or reject rules of the review guide.
- **Control events** with a known answer go to every reviewer with the set: 10 clear accepts,
  and for each a reject twin with the same motion scaled toward the cutoff. They measure each
  reviewer's accuracy.

**Ca–O bond order and distance** (the 34 review pairs of the test below, every frame of their windows; median in each 0.1 Å bin):

| Ca–O distance (Å) | 2.3 | 2.5 | 2.6 | 2.7 | 2.8 | 2.9 | 3.0 | 3.1 | 3.2 and up |
|---|---|---|---|---|---|---|---|---|---|
| Bond order | 0.52 | 0.32 | 0.21 | 0.14 | 0.07 | 0.03 | 0.01 | 0.00 | 0.00 |

By ReaxFF's measure, the Ca–O bond is gone at about 3.0 Å, where the distance histogram of 2.2
has its gap. A pair that only moves between 3.0 and 3.4 Å crosses our 3.10 Å cutoff with no bond
order on either side, and this reviewer rejects it. The rule: a pair is bonded at a bond order of
0.05 or more (about 2.85 Å) and apart at 0.01 or less (about 3.0 Å). It really changes when, from
the event's start, it holds the state opposite to its state before the event for 30 fs.

**Test of the tools** on the 50 ps run saved every 5 fs (the 10 fs version, 5,001 frames): a set
of 120 of its 1,094 events made with `make_set.ts`, 34 distinct pairs. The rerun took 3.0 min on
4 threads. The bond-order reviewer got all 10 clear accepts right and accepted 89 of the 120 set
events. How that depends on the threshold:

| Bond order for "bonded" | 0.02 | **0.05** | 0.1 | 0.2 |
|---|---|---|---|---|
| Set events accepted | 102 | **89** | 62 | 22 |
| Clear accepts accepted | 10 of 10 | 10 of 10 | 10 of 10 | 2 of 10 |

At 0.2 (about 2.6 Å) the rule asks for a pair to reach the inner first shell, which even clear
accepts often do not. 0.05 is the highest threshold that gets all clear accepts right. The model
step was tested with a stand-in server, so there are no model numbers yet. The real run uses the
100 ps dump and the models on the laptop.

Checked: `tests/machinereview.test.ts` (evidence, controls, bond-order verdicts and thresholds,
model answers, exports read by the agreement tool). The bond orders match the distances frame by
frame (the table above, recomputed from the review pairs).
