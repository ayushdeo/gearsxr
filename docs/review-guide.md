# Reviewing a set of events

This is how two or more people in the group review the same events independently (or, below,
how machine reviewers do it when people cannot), so that their
agreement can be measured (Cohen's κ) and the reviewed events released as a labelled data set
(roadmap milestone 1.7, and later 2.7 and P4).

The first set is `bench/review/tobermorite-300K/review-set.json`: 120 events from the 100 ps
ReaxFF tobermorite run at 300 K (72 transient, 48 coordination changes, drawn at random with a
fixed seed by `tools/review/make_set.ts`).

## What each reviewer needs

1. This repository on the `gearsxr-chapters` branch, with `npm install` done.
2. The trajectory `tobermorite-300K.dump.gz` (54 MB; ask Ayush, or make it with
   `python tools/thermal/run_tobermorite.py`, 2.4 h). The set records the file's SHA-256, and the
   viewer warns if you load a different file.
3. The set file `bench/review/tobermorite-300K/review-set.json`.

## Steps

1. Start the viewer: `npm run dev:http` and open <http://localhost:5174>.
2. Load the trajectory (Choose File, or drag it onto the page). `.gz` is fine. Reading and
   detection take a minute or two for this file.
3. Load `review-set.json` the same way (before or after the trajectory). The Chapters panel now
   lists the 120 set events and says `Review set "tobermorite-300K-v1": 120 events`.
4. Review every event (below). `A` accepts, `R` rejects, `]` and `[` move between events,
   `Play this event` replays it. Decisions save in the browser as you go.
5. Click **Export**, type your name when asked, and send the downloaded
   `tobermorite-300K.tobermorite-300K-v1.<your-name>.chapters.json` to Ayush.

Work on your own. Don't discuss events with the other reviewers until everyone has exported:
the point is to measure how far independent judgements agree.

Turn model suggestions off for this review (or leave Ollama stopped), so the model's names don't
steer the decision. The test is whether people agree on the detector's events.

## Accept or reject

The question for each event is: **did the bonding around these atoms really change, as the
detector's name says?**

**Accept** when:

- the bond table shows the distance clearly crossing the cutoff, ending at least about 0.2 Å
  past it, and the playback shows the atom actually arriving or leaving, not vibrating in place;
- for a coordination change ("Ca611 goes from 7 to 5 neighbors"): the counts are right and the
  ligands named (water, hydroxyl, framework O) are the ones that move;
- for "breaks and re-forms" or "forms and breaks again": the atom really leaves (or arrives) and
  comes back, a visible excursion of the ligand, not a wobble at the cutoff.

**Reject** when:

- the distances stay within about 0.2 Å of the cutoff before and after (for example 3.11 → 3.31 Å
  against 3.10 Å): the atoms are vibrating across the line, not changing their bonding;
- the name is wrong: wrong atoms, wrong counts, or a ligand called water that is a framework
  oxygen.

If you can't decide, choose the one you think more likely and write why in the Note. Notes on
disagreements are kept in the data set.

**Category**: the detector's category is shown under the event name. If it is wrong (for
example a coordination change labelled transient, or the other way round), pick the right one
in the Category field before deciding. Leave it alone otherwise. This measures roadmap 1.3:
reviewers should keep the detector's category on at least 85% of accepted events.

Ca–O cutoff for reference: 3.10 Å, the first minimum of the Ca–O radial distribution. Si–O,
O–H and the other covalent cutoffs are 1.2 × the sum of covalent radii.

## Combining the reviews

```
npx tsx tools/review/agreement.ts bench/review/tobermorite-300K/review-set.json \
  bench/review/tobermorite-300K reviewer-a.json reviewer-b.json [more.json]
```

This checks each export belongs to the set (same set name, detector version and trajectory
file) and writes:

- `report.md`: the three pass tests (at least 100 events with two decisions; κ ≥ 0.6 on accept or
  reject, Cohen's for two reviewers and Fleiss' for three or more; the detector's category kept
  on at least 85% of accepted events), agreement for each pair, the consensus counts and a table
  of every disagreement with the reviewers' notes;
- `reviewed-set.json`: every event with its bonds, the detector's name and category, each
  reviewer's decision, category, name and note, and the consensus (accepted, rejected,
  disagree). This is the exported set for 1.7.

## Machine review (when the group cannot review)

Reviewers that never see the detector's name or category can stand in for people:
`tools/review/machine_review.ts`. They write the same export files as the viewer, so the
agreement step is the same. Run it where the trajectory and Ollama are (about an hour in all):

```
D=bench/review/tobermorite-300K/machine
npx tsx tools/review/machine_review.ts prepare tobermorite-300K.dump.gz bench/review/tobermorite-300K/review-set.json $D
python tools/review/bond_orders.py tobermorite-300K.dump.gz $D           # about 6 min, 0.5 GB temporary disk
npx tsx tools/review/machine_review.ts bond-orders $D
npx tsx tools/review/machine_review.ts llm $D --model gemma2:9b          # resumes if stopped
npx tsx tools/review/machine_review.ts llm $D --model qwen2.5:7b
npx tsx tools/review/machine_review.ts report $D
```

- **prepare** runs the detector with the set's settings and writes `evidence.json`: for each
  event, the distance of every changed pair and the ion's number of neighbors, from 100 fs
  before the event to 100 fs after. It also adds 20 **control events** with a known answer:
  10 clear accepts from outside the set (every changed distance at least 0.3 Å past the
  cutoff on each side for 10% of the window), and for each a reject twin, the same motion with
  the distances scaled toward the cutoff so they stay within 0.15 Å of it. The twins' distances
  are made up; they test whether a reviewer judges the size of the change.
- **bond_orders.py** reads the dump again with LAMMPS and writes the ReaxFF bond order of each
  changed pair in every frame (`bond-orders.json`). The bond order is the force field's own
  measure of bonding, separate from our distance cutoffs.
- **bond-orders** is the first reviewer. A pair is bonded at a bond order of 0.05 or more and
  apart at 0.01 or less. It really changes when, from the event's start, it holds the state
  opposite to its state before the event for 30 fs. The event is accepted when every changed
  pair does. Its category is transient when every pair ends as it started, and otherwise a
  coordination change (for an ion).
- **llm** is a local model given the evidence and the accept or reject rules above, but not the
  detector's name or category. It answers accept or reject, a category and a reason. Answers
  are saved as they come in `answers/<model>.json`.
- **report** writes `report.md`: how often each reviewer gets the controls right, how the
  bond-order verdicts change with the threshold, and the agreement (Cohen's κ for each pair,
  Fleiss' κ over all, the 1.3 category check). It also writes `reviewed-set.json`.

`bench/` is ignored by git, so commit the results with `git add -f $D`.

## Making a new set

```
npx tsx tools/review/make_set.ts <trajectory> <out.json> --name <name> [--size 120] [--seed 1]
```

The events are named by chapter id, which depends on the file, the detector version and its
settings. A set therefore stays valid only for the detector version it was made with (6 for the
tobermorite set). The viewer reports how many set events it could not find.
