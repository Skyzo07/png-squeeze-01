# PNG Squeezer — "Squeeze screenshots into the smallest PNG"

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/aji-saputra/png-squeeze-01/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/aji-saputra/png-squeeze-01/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Entry for make.fun `png-squeeze-01-run-20261127`: one Node 22 program (`main.ts`,
built-ins only, no network) that losslessly re-encodes eight 1280×720 RGBA
screenshots into the smallest PNGs it can, inside one 60-second wall budget.

## How it works

Per image, in order:

1. **Decode** the input PNG to RGBA with its own decoder (chunk walk, CRC
   check, inflate, unfilter, colour types 0/2/3/4/6).
2. **Analyse**: opaque? grey? at most 256 distinct colours? one
   fully-transparent value that can be keyed with `tRNS` instead of an alpha
   channel?
3. **Forms**: palette (count, luminance and first-occurrence orders) when the
   image has ≤ 256 colours; otherwise grey / grey+alpha / RGB / RGBA, with a
   `tRNS` key when one fits. A palette or grey form cuts the raw data to a
   third or a quarter of RGBA.
4. **Filters**: for each form, every row is tried under fixed filters 0–4, a
   minimum-signed-sum heuristic, a fewest-distinct-byte-pairs heuristic, and
   brute force (each filter's real deflate cost for the row, with the previous
   32 KiB as dictionary).
5. **Deflate, three ways, keep the smallest**: every (form, filter) is
   screened at zlib level 6; the best few are re-deflated at level 9 (default
   and filtered strategies); then the winner is re-encoded with a
   from-scratch optimal-parsing deflate (greedy lazy LZ77 parse for initial
   Huffman frequencies, then one shortest-path optimal parse over literal
   costs and length-code endpoints, hash chains capped at 256, dynamic or
   fixed Huffman blocks per 256 KiB, Huffman lengths capped by rebuilding
   from scaled-down frequencies). The optimal stream is inflated back and
   compared byte for byte; anything off falls back to zlib.
6. **Write** `IHDR [+ PLTE] [+ tRNS] + IDAT + IEND`, CRCs correct, bit depth
   8, one zlib stream.

Deterministic: every budget is a fixed amount of work — no clock, no
environment, no randomness — so two runs write byte-identical output.

## Measured (kit `grade-local`, `--driver process`, practice set)

- **Score 716,748** (baseline fixed-paeth 1.0.0: 420,399 on the same set)
- Per instance (points): i001 718.4, i002 706.8, i003 713.0, i004 721.2,
  i005 742.3, i006 713.8, i007 701.9, i008 716.8 — all 8 answered, passed
- Wall time ≈ 35 s for the full set of 8 on this machine (budget 60 s)
- Two executions reproduce byte for byte (L1 regrade)

## Run it

```sh
node main.ts
```

Reads `/input/<id>/image.png`, writes `/output/<id>/image.png`
(`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the directories, as in
the kit's starter).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
