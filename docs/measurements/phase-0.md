# Phase 0 measurements

Release builds, measured inside the running app with `npm run bench`. See `docs/playbook.md`.

## Windows

December 27, 2026. Intel Core i7-12700K, 32 GB, NVMe SSD, Windows 11 Pro build 26300, WebView2 159, 180 Hz display.

### Against the targets

| Measure | Target | Result | |
|---|---|---|---|
| Warm start (10 runs) | under 1 s | 0.45 s median, 0.64 s slowest | Met |
| Cold start (1 run after a restart) | under 1 s | 0.47 s | Met |
| Open a 10 MB file | under 1 s | 0.14 s | Met |
| Typing, 10 MB, highlighting off (p95) | under 16 ms | 1.4 ms | Met |
| Typing, 10 MB, highlighting on (p95) | under 16 ms | 23.3 ms | **Missed** |
| Installer | under 20 MB | 2.0 MB | Met |

### Opening and saving

Median of 3 runs. The file is already in the operating system's cache.

| File | Open | Save | Private memory |
|---|---|---|---|
| 10 MB JSON, highlighted | 0.14 s | 0.17 s | 317 MB |
| 10 MB, plain | 0.13 s | 0.18 s | 259 MB |
| 10 MB on one line, highlighted | 0.10 s | 0.17 s | 241 MB |
| 50 MB, plain | 0.60 s | 0.90 s | 549 MB |
| 100 MB, plain | 1.50 s | 1.53 s | 1,018 MB |

Memory covers the app and its five WebView2 processes. Private memory is about 10 times the file size at 100 MB. Peak working sets added together reached 4.2 GB there, which counts shared memory more than once.

### Typing

Time the main thread spends per character, in ms, as median / p95. 200 characters at each place, one per frame.

| File | Start | Middle | End |
|---|---|---|---|
| 2 MB JSON, highlighted | 1.2 / 1.7 | 1.9 / 2.3 | 2.0 / 2.5 |
| 5 MB JSON, highlighted | 1.2 / 1.7 | 1.8 / **22.3** | **22.3 / 23.1** |
| 10 MB JSON, highlighted | 1.1 / 1.5 | 2.9 / **22.5** | **22.4 / 23.3** |
| 10 MB on one line, highlighted | 2.9 / **23.7** | 4.7 / 5.3 | 4.8 / 7.3 |
| 10 MB on one line, plain | 1.5 / 2.6 | 1.5 / 2.4 | 1.7 / 2.5 |
| 10 MB, plain | 0.8 / 1.1 | 1.0 / 1.3 | 1.1 / 1.4 |
| 50 MB, plain | 0.8 / 1.1 | 1.0 / 1.3 | 1.1 / 1.4 |
| 100 MB, plain | 0.9 / 1.3 | 1.1 / 1.3 | 1.2 / 1.6 |

### What this shows

- **The editor handles large files well. Highlighting is the limit.** CodeMirror gives its parser up to 20 ms on every edit until it has reached the cursor. That is a fixed budget in `@codemirror/language`, so the delay is capped at about 25 ms and does not grow with the file.
- **At 5 MB and up, the parser never caught up** while typing at the end of the file, even at 30 characters a second.
- **Parsing the whole file in advance does not help.** It took 1.1 s for 10 MB, and typing at the end still cost 23 ms.
- **Long lines are not a problem** on Windows. This needs checking on macOS, which uses a different engine.

**Decision:** highlighting is off by default above 2 MB, which meets the typing target at every size tested. The harness build still highlights up to 20 MB, so these results can be repeated.

### Limits of these numbers

- Typing is simulated. Keyboard, operating system and display delay are not included, and neither is the final drawing step.
- Only JSON highlighting was tested. Other languages may be slower.
- Word wrap was off.
- Cold start is a single run on each machine. Two more runs on each were as fast as warm starts, so they are not counted.

## macOS

December 29, 2026. Apple M4, 24 GB, macOS 27.2.1 (26B131), 60 Hz display.

### Against the targets

| Measure | Target | Result | |
|---|---|---|---|
| Warm start (10 runs) | under 1 s | 0.28 s median, 0.58 s slowest | Met |
| Cold start (1 run after a restart) | under 1 s | 0.74 s | Met |
| Open a 10 MB file | under 1 s | 0.04 s | Met |
| Typing, 10 MB, highlighting off (p95) | under 16 ms | 4 ms | Met |
| Typing, 10 MB, highlighting on (p95) | under 16 ms | 23 ms | **Missed** |
| Installer | under 20 MB | Not measured yet | |

### Opening and saving

Median of 3 runs. The file is already in the operating system's cache.

| File | Open | Save | Memory |
|---|---|---|---|
| 10 MB JSON, highlighted | 0.04 s | 0.04 s | 384 MB |
| 10 MB, plain | 0.04 s | 0.04 s | 357 MB |
| 10 MB on one line, highlighted | 0.03 s | 0.03 s | 352 MB |
| 50 MB, plain | 0.14 s | 0.17 s | 1,069 MB |
| 100 MB, plain | 0.26 s | 0.31 s | 1,911 MB |

Memory covers the app and its three WebKit processes, as Activity Monitor counts it. At 100 MB it is almost twice the Windows figure, but the two systems count memory differently.

### Typing

Same method as on Windows, as median / p95 in ms. WebKit rounds its clock to whole milliseconds.

| File | Start | Middle | End |
|---|---|---|---|
| 2 MB JSON, highlighted | 2 / 4 | 2 / 4 | 2 / 5 |
| 5 MB JSON, highlighted | 2 / 4 | 3 / 7 | **22 / 24** |
| 10 MB JSON, highlighted | 2 / 4 | 4 / **21** | **21 / 23** |
| 10 MB on one line, highlighted | 2 / **23** | 7 / 8 | 7 / 8 |
| 10 MB on one line, plain | 2 / 4 | 2 / 3 | 0 / 1 |
| 10 MB, plain | 2 / 4 | 2 / 4 | 2 / 3 |
| 50 MB, plain | 2 / 4 | 3 / 4 | 2 / 3 |
| 100 MB, plain | 2 / 4 | 3 / 4 | 2 / 3 |

### What this shows

- **The 2 MB highlighting limit suits macOS too.** The slow cases are the same as on Windows, for the same reason.
- **Long lines are not a problem in WebKit either.**
- **Memory is the limit to watch.** A 100 MB file needs almost 2 GB.

These runs used the build without the sandbox. The sandboxed build's start time has not been measured.

### Sandbox check

Passed on the same Mac, with the file picked in the real open dialog. The full report is in `phase-0-mac-sandbox.txt`, with the home folder shortened to `~`.
