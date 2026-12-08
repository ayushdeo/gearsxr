# Reviewing a set of events

This is how two or more people in the group review the same events independently, so that their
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

## Making a new set

```
npx tsx tools/review/make_set.ts <trajectory> <out.json> --name <name> [--size 120] [--seed 1]
```

The events are named by chapter id, which depends on the file, the detector version and its
settings. A set therefore stays valid only for the detector version it was made with (6 for the
tobermorite set). The viewer reports how many set events it could not find.
