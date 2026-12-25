# Thermal run: .\tools\thermal\work\tobermorite-300K.dump

352 atoms, 10001 frames, 100.0 ps (a frame every 10 fs).
Detector: persistence 3 frames (30 fs), 13.5 s (261,130 atom-frames/s).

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
| Names with claims the checker can test | 99.0% (2055) |
| Checkable names with no false claim (against the detected bonds) | 97.0% |
| Names with a false claim | 61 |
| Names that name atoms but make no claim the checker reads | 21 |
| Names without atom names | 0 |
| Called possible artifacts | 111 |
| Time | names reused from the previous run |

Names the checker can't test yet (first 8):

- "O189 and Ca344 briefly form a bond."
- "Ca84 and O119 briefly form a bond."
- "Ca172 loses three bonds with framework oxygens and gains two new bonds with framework oxygens in frames 649-706."
- "Ca256 loses three bonds with framework oxygens and gains two in frames 1231-1277"
- "O31 and Ca172 briefly form a bond."
- "O198 and Ca258 briefly form a bond."
- "Ca344 rearranges its bonds with O189, gaining and losing bonds."
- "O110 forms a brief bond with Ca170, then breaks it."

## Names from qwen2.5:7b

| Measure | Value |
|---|---|
| Events named | 1943 of 2090 |
| Names with claims the checker can test | 95.4% (1853) |
| Checkable names with no false claim (against the detected bonds) | 99.3% |
| Names with a false claim | 13 |
| Names that name atoms but make no claim the checker reads | 90 |
| Names without atom names | 0 |
| Called possible artifacts | 0 |
| Time | names reused from the previous run |

Names the checker can't test yet (first 8):

- "Ca350 coordination changes"
- "Ca173 coordination changes"
- "Ca348 coordination changes"
- "Ca263 coordination changes"
- "Ca172 coordination changes"
- "Ca258 coordination changes"
- "Calcium 256 bonds with O277 transiently"
- "Calcium 171 bonds with O277 transiently"
