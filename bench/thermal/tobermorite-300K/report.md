# Thermal run: tobermorite-300K.dump

352 atoms, 10001 frames, 100.0 ps (a frame every 10 fs).
Detector: persistence 3 frames (30 fs), 14.0 s (251,956 atom-frames/s).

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
| Events named | 2076 of 2090 |
| Names with claims the checker can test | 38.3% (795) |
| Checkable names with no false claim (against the detected bonds) | 74.2% |
| Names with a false claim | 205 |
| Names that name atoms but make no claim the checker reads | 1281 |
| Names without atom names | 0 |
| Called possible artifacts | 111 |
| Time | 104.0 min |

Names the checker can't test yet (first 8):

- "The bond between O298 and Ca351 repeatedly breaks and forms."
- "The bond between O303 and Ca350 repeatedly breaks and forms."
- "O198 and Ca258 bond repeatedly within the cutoff distance."
- "O207 and Ca348 bond repeatedly within the cutoff distance."
- "Ca83 and O189 bond repeatedly within the cutoff distance."
- "O13 and Ca168 bond repeatedly within the cutoff distance."
- "The bond between Ca256 and O277 forms and breaks within this frame range."
- "The bond between O39 and Ca86 forms and breaks within this frame range."

## Names from qwen2.5:7b

| Measure | Value |
|---|---|
| Events named | 1943 of 2090 |
| Names with claims the checker can test | 81.5% (1584) |
| Checkable names with no false claim (against the detected bonds) | 99.4% |
| Names with a false claim | 10 |
| Names that name atoms but make no claim the checker reads | 359 |
| Names without atom names | 0 |
| Called possible artifacts | 0 |
| Time | 49.7 min |

Names the checker can't test yet (first 8):

- "O13 with Ca168 bond fluctuates"
- "O110 with Ca170 bond fluctuates"
- "Ca80 with O101 bond fluctuates"
- "Ca350 coordination changes"
- "Ca173 coordination changes"
- "Ca348 coordination changes"
- "Ca263 coordination changes"
- "Ca172 coordination changes"
