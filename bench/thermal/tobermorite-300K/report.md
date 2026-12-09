# Thermal run: tobermorite-300K.dump

352 atoms, 10001 frames, 100.0 ps (a frame every 10 fs).
Detector: persistence 3 frames (30 fs), 14.0 s (251,925 atom-frames/s).

| Measure | Value |
|---|---|
| Events | 2090 |
| Events per ps | 20.90 |
| Event duration, median | 220 fs |

| Category | Events |
|---|---|
| transient | 1518 (72.6%) |
| coordination-change | 572 (27.4%) |

| Bond type changed | Changes |
|---|---|
| Ca-O | 7004 |

How long a change must last before it counts (the default is 3 frames):

| Persistence | Events | Events per ps | Transient |
|---|---|---|---|
| 3 frames (30 fs) | 2090 | 20.90 | 72.6% |
| 5 frames (50 fs) | 2059 | 20.59 | 70.3% |
| 10 frames (100 fs) | 1943 | 19.43 | 66.1% |
| 20 frames (200 fs) | 1553 | 15.53 | 25.9% |

Examples, one per category:

- transient, frames 1–6: "O298–Ca351 bond breaks and re-forms"
- coordination-change, frames 1–1: "Ca349 goes from 7 to 8 neighbors: gains 1 framework O"

## Names from gemma2:9b

| Measure | Value |
|---|---|
| Events named | 2073 of 2090 |
| Names with claims the checker can test | 10.4% (215) |
| Checkable names with no false claim (against the detected bonds) | 99.5% |
| Flagged by the self-check | 1 |
| Called possible artifacts | 77 |
| Time | 108.4 min |

## Names from qwen2.5:7b

| Measure | Value |
|---|---|
| Events named | 1954 of 2090 |
| Names with claims the checker can test | 6.0% (118) |
| Checkable names with no false claim (against the detected bonds) | 100.0% |
| Flagged by the self-check | 0 |
| Called possible artifacts | 0 |
| Time | 51.9 min |
