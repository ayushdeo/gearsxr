# Decoy test

200 Transition1x reactions, each with 40 extra frames of the product held still and decoys
on bonds and atoms the reaction does not touch. Written by tools/benchmark/decoys.ts.

## Decoys that should produce no event

| Decoy | Rejected | What it is |
|---|---|---|
| flicker-1 | 100.0% (191 of 191) | A bond stretched to 1.3x its cutoff for 1 frame |
| flicker-2 | 100.0% (191 of 191) | The same for 2 frames |
| jump | 100.0% (200 of 200) | An atom displaced 6 Å and left there |
| wrap | 100.0% (200 of 200) | The molecule drifts through the walls of a 24 Å periodic box; events identical to the same run without the box |
| **All** | **100.0%** (782 of 782) | |

Controls, to show each decoy would fool a detector without the matching filter:

| Filter switched off | Same decoy rejected |
|---|---|
| Persistence (1 frame instead of 3): flicker-1 | 0.0% |
| Persistence: flicker-2 | 0.0% |
| Jump rule: jump | 0.0% |
| Periodic cell: wrap | 48.5% |

## Real chemistry with the decoys present

| Measure | Value |
|---|---|
| Real bond changes found | 100.0% (542 of 542) |
| Reactions recovered exactly | 100.0% |

## The decoy that passes the filter

A bond held at 1.1x its cutoff for 5 frames, then restored.

| Measure | Value |
|---|---|
| Reported as an event | 100.0% |
| Reported as one "transient" event | 100.0% |
