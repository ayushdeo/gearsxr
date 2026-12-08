# fix reaxff/species against Chapters: tobermorite-300K.dump

352 atoms, 10001 frames, 100.0 ps. Same trajectory for both. A species change is a bond that joins two
molecules or splits one; "lasting" means the bond's old state held for 3 frames before and the new one holds 3 frames
after (30 fs, Chapters' persistence rule), so a bond returning after a one-frame break is not a change.

| Check | Result |
|---|---|
| Species counts rebuilt from ReaxFF's per-atom bonds (rerun) equal species.out | 9835 of 10001 frames |
| species.out at step N equals ReaxFF's species recomputed at step N−1 / N / N+1 (species_offset.py, 8000 steps saved every step) | 200 / 200 · 195 / 200 · 191 / 199 |
| Chapters' molecules equal species.out | 0 of 10001 frames (0.0%) |
| Most common species list, fix reaxff/species | Ca32H16O136Si48 ×1, H2O ×40 (5513 frames) |
| Most common species list, Chapters | Ca32H48O152Si48 ×1, H2O ×24 (9936 frames) |

| | fix reaxff/species | Chapters |
|---|---|---|
| What a bond is | ReaxFF bond order ≥ 0.3 | distance rules per element pair |
| Frames where the species list changes | 3977 | 31 |
| Species changes, frame to frame | 5721 (57.21/ps) | 32 (0.32/ps) |
| Species changes lasting 3 frames | 1569 (15.69/ps) | 16 (0.16/ps) |
| Lasting changes by bond | Ca–O 1569 | Ca–O 16 |
| Events (any bond change, not only species) | | 2071 (20.71/ps) |
| Lasting species changes that are part of a Chapters event | | 16 of 16 |

## Each lasting ReaxFF species change (1569)

| Reason | Changes | By bond |
|---|---|---|
| bonded in Chapters before and after: the bond order crosses 0.3 inside Chapters' distance cutoff | 1561 (99.5%) | Ca–O 1561 |
| matched: a Chapters event changes the same bond | 8 (0.5%) | Ca–O 8 |

Median distance when ReaxFF's bond order crosses 0.3: Ca–O 2.60 Å.

## Each Chapters event (2071)

| Reason | Events | By category |
|---|---|---|
| both atoms stay in one ReaxFF molecule, so no species changes | 2063 (99.6%) | transient 1425, coordination-change 638 |
| ReaxFF's bond changes too, but does not last 3 frames | 3 (0.1%) | transient 3 |
| matched: a lasting ReaxFF species change on the same bond | 3 (0.1%) | transient 3 |
| the ReaxFF bond order stays on one side of 0.3 (the pair is bonded by distance only) | 2 (0.1%) | transient 2 |

Each change and each event falls under exactly one of the reasons above.
