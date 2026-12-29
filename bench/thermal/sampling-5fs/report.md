# Saving interval test: tobermorite-300K.dump

352 atoms, 50.0 ps. The run was saved every 5 fs (10001 frames); the 10 fs version
keeps every second frame (5001 frames). Written by tools/thermal/sampling.ts.

Settings in fs: a new bond state must hold 30 fs, changes on a shared atom within 100 fs
merge, an atom's break and next formation link within 300 fs. That is 6/20/60 frames at 5 fs
and 3/10/30 at 10 fs. The old settings in frames (3/10/30 frames whatever the interval) are
shown for comparison. With two cutoffs, a bond forms at its cutoff and breaks only past the cutoff times the factor.

Pass test: the event count changes by less than 5% between 5 fs and 10 fs.

| Settings | Events at 5 fs | Events at 10 fs | Change | Events per ps (10 fs) | Bond changes at 5 / 10 fs | Pass |
|---|---|---|---|---|---|---|
| frames (old settings), one cutoff | 2134 | 1094 | −48.7% | 21.88 | 3813 / 3366 | no |
| fs, one cutoff | 1097 | 1094 | −0.3% | 21.88 | 3291 / 3366 | yes |
| fs, break at 1.05x the cutoff | 988 | 979 | −0.9% | 19.58 | 3071 / 3129 | yes |
| fs, break at 1.1x the cutoff | 1007 | 1000 | −0.7% | 20.00 | 2459 / 2549 | yes |
| fs, break at 1.15x the cutoff | 132 | 162 | +22.7% | 3.24 | 220 / 278 | no |

By category (5 fs / 10 fs):

| Settings | coordination-change | transient |
|---|---|---|
| frames (old settings), one cutoff | 1155 / 280 | 979 / 814 |
| fs, one cutoff | 285 / 280 | 812 / 814 |
| fs, break at 1.05x the cutoff | 279 / 269 | 709 / 710 |
| fs, break at 1.1x the cutoff | 529 / 513 | 478 / 487 |
| fs, break at 1.15x the cutoff | 54 / 60 | 78 / 102 |
