# Thermal run: tobermorite-300K.dump

352 atoms, 10001 frames, 100.0 ps (a frame every 10 fs).
Detector: persistence 3 frames (30 fs), 23.0 s (153,068 atom-frames/s).

| Measure | Value |
|---|---|
| Events | 2071 |
| Events per ps | 20.71 |
| Event duration, median | 280 fs |

| Category | Events |
|---|---|
| transient | 1433 (69.2%) |
| coordination-change | 638 (30.8%) |

| Bond type changed | Changes |
|---|---|
| Ca-O | 7834 |

How long a change must last before it counts (the default is 3 frames):

| Persistence | Events | Events per ps | Transient |
|---|---|---|---|
| 3 frames (30 fs) | 2071 | 20.71 | 69.2% |
| 5 frames (50 fs) | 2092 | 20.92 | 65.9% |
| 10 frames (100 fs) | 2066 | 20.66 | 61.8% |
| 20 frames (200 fs) | 1758 | 17.58 | 24.6% |

Examples, one per category:

- transient, frames 5–17: "Ca81–O286 bond breaks and re-forms"
- coordination-change, frames 1–1: "Ca256 goes from 8 to 7 neighbors: loses 1 framework O"
