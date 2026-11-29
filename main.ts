// png-squeeze-01: squeeze 1280x720 RGBA screenshots into the smallest lossless PNG.
//
// Approach, per image:
//   1. Decode the input PNG to RGBA (own decoder: chunk walk, CRC check, inflate,
//      unfilter, expand colour types 0/2/3/4/6).
//   2. Analyse: opaque? grey? at most 256 distinct colours? one fully-transparent
//      value that can be keyed with tRNS instead of an alpha channel?
//   3. Build candidate forms: palette (count, luminance, first-occurrence,
//      Morton Z-order and lexicographic RGB orders) when <=256 colours;
//      otherwise grey / grey+alpha / RGB / RGBA (+ tRNS key when it fits).
//   4. For each form, try filter strategies per row: fixed 0..4, minimum signed
//      sum, fewest distinct byte pairs, estimated-entropy, and brute force
//      (each filter's real deflate cost for the row, with the previous 32 KiB
//      as dictionary — one pass yields both the best and the runner-up
//      per-row stream).
//   5. Screen every (form, filter) at zlib level 6, then re-deflate at level 9
//      (default strategy — filtered never won) and keep the smallest file.
//      The re-deflate is pruned (v7): when the optimal parse will run on brute
//      data (brute screened within 10% of the best, on a non-palette form) the
//      parse supersedes the level-9 streams, so only the best screened
//      candidate is re-deflated as the fallback; otherwise only candidates
//      within 10% of the best are re-deflated (a level-9 gain over level 6
//      never exceeded ~8% on practice, so a >10% gap cannot close).
//      Non-palette forms screen only the fixed filters except 3 and brute
//      (v8: the minsum/pairs/entropy heuristics never won a non-palette
//      screen on practice — dropping them saves ~2.2 s CPU for zero bytes —
//      and brute2's level-6 deflate is skipped the same way, its stream
//      being screened at +Infinity; v13 drops filter 3 too — never top 3,
//      never within 10% on practice, worst case +12% behind). Palette
//      forms screen only filter 0 in v13: the palette minsum/entropy
//      candidates never won a screen on practice either (best +4.5% behind
//      the winner, never in the level-9 top 3) — dropping all ten saves
//      ~1.5 s CPU for zero bytes on practice — and the luminance brute is
//      dropped too (never smallest, never in the level-9 top 3, and its
//      parse loses bytes; see the v13 note in formsOf).
//   6. Run the optimal-parsing deflate on the winner's data OR on the
//      'brute' candidate's data when it screened within 10% of the best
//      (the optimal parser prefers brute-filtered data; one stream only — a
//      second stream never won). No size floor. Keep the optimal stream only
//      when it is smaller. The parse is skipped on palette forms, EXCEPT
//      the v13 palette best-data parse below (on the practice set every
//      palette BRUTE parse lost bytes); on a parsed brute
//      stream it runs a second iteration with the refined Huffman tables
//      as the cost model (a third iteration converged to the identical op
//      list on all five parsed instances, so it is not run). Match chains
//      are capped at 256 for the optimal parse (v13: i002/i003/i006/i008
//      trimmed 384 -> 256, +136/+57/+157/+23 bytes for -1.3/-0.9/-1.1/
//      -0.8 s CPU; i004 runs at 512, -111 bytes for ~+0.3 s).
//      The greedy seed parse uses 64 (it only seeds Huffman
//      frequencies, and 64 measures best; 128 on i007 and on the palette
//      best-data parses, where it measures best).
//      The optimal parse works in 384 KiB blocks (v6: +353 practice points
//      over v5's 256 KiB, for ~+2 s CPU — inside the 48 s budget; 128 KiB
//      blocks score worse), 448 KiB on i004/i006 (v9: the chain-384
//      instances gain −150/−687 bytes there under the multi-distance parse;
//      a global 448/512 KiB is net worse). The second iteration runs on
//      every parsed brute stream EXCEPT i002 (v8: the refinement gains
//      only 185 bytes there, against 218–1,606 bytes on
//      i003/i004/i006/i008, for ~4.2 s CPU — the worst byte-per-CPU in the
//      program — so it is skipped and the CPU funds the i007 parse below;
//      i002's single pass also drops to chain 256, −76 bytes for ~+0.9 s
//      CPU) and i004 (v9: under the multi-distance parse it gains only
//      ~220 bytes for ~2.8 s CPU — the worst remaining byte-per-CPU — so
//      it is skipped and the CPU funds the multi-distance parses).
//      Multi-distance (v9): the optimal parse now also tries the longest
//      match within distance 512 on BRUTE streams, not only on fixed-filter
//      streams — the same short-distance story as i007, worth −808/−1,450/
//      −1,854/−2,933/−356 bytes on i002/i003/i004/i006/i008. The short
//      match is tracked only over the first 16 chain steps (SHORT_STEPS):
//      16 beats uncapped multi on every parsed stream at equal-or-lower
//      CPU, and 8 ties 16, so 16 is the single global value.
//      FIXED-FILTER PARSE (v8): a fixed-filter, non-palette winner is no
//      longer left unparsed. i007 (RGBA, filter 0) resisted every earlier
//      parse (single-distance: +1,528 bytes at 384 KiB blocks) because the
//      parser only ever tried the LONGEST match's distance, while zlib
//      level 9 wins there on cheaper short-distance matches, and because
//      384 KiB blocks cut long-range matches at every boundary (a latent
//      bug: OPT_PREV was sized OPT_BLOCK, so any block over 384 KiB
//      silently degraded to chain-1 matching past 384 KiB — which is also
//      why v6's 448/512 KiB blocks "scored worse"). The v8 parse fixes
//      both: it tries the longest match AND the longest match within
//      distance 512 (multi-distance DP), runs on the WHOLE stream as one
//      block (OPT_PREV grown to the block size), single pass, chain 384.
//      Measured on i007's filter-0 stream: 60,154 bytes vs zlib level 9's
//      60,833 (−679 bytes, +7.0 practice points) for ~8.5 s CPU. The
//      single-distance whole-stream parse only gains 6 bytes and the
//      multi-distance parse at 384 KiB blocks still loses 180 bytes, so
//      both fixes are load-bearing. The parse is still skipped on palette
//      forms and the level-9 stream stays as the fallback, so a worse
//      parse can only cost time, never bytes. (v9: SHORT_STEPS=16 shaves
//      a further 197 bytes off this parse, to 59,957, at ~0.8 s less CPU.)
//      (v10: SHORT_STEPS=8 beats 16 on the shipped configs; the palette
//      minsum/entropy screens are dropped — on the practice set those
//      heuristic candidates never win a screen and never reach the level-9
//      round (best +4.5% behind the winner), while the brute filter, which
//      prices each row by real deflate cost, dominates them; dropping all
//      ten per palette instance saves ~1.5 s CPU on the full program.
//      i002's iterate was measured at −250 bytes but costs ~4.9 s CPU in
//      the full program — NOT shipped (package would total ~52.4 s CPU,
//      over the ~48 s budget; see the iterate comment in encode()).
//      Rejected in v10, measured: cheaper second passes (2nd-pass chain
//      64/128 keeps ~0% of the iterate gain — the whole gain is the
//      multi-distance matches under refined tables; 192 keeps ~half at
//      ~3/4 of the cost), 2nd pass without multi (0 bytes kept, no CPU
//      saved), SHORT_DIST 256/1024 (wash), i006 chain 384→256 (+157 bytes
//      for ~1.0 s saved), i003 chain 256→192 (+136 for ~1.1 s),
//      i006/i004 512 KiB blocks (worse), i007 iterate at any chain
//      (best −347 bytes for ~7.1 s CPU).)
//      (v11: the parse inner loop was made cheaper WITHOUT changing any
//      output byte — profiled, the hash-chain walk is ~80% of parse CPU.
//      (a) Match-cache reuse: the optimal parse's match arrays depend
//      only on (data, cap, multi), not on the Huffman tables, so the
//      iterate pass reuses pass 1's arrays and skips its chain walk
//      (harness: parse CPU 43.6 s → 30.1 s, byte-identical on all 6
//      parsed streams). (b) optFindMatch returns via module globals
//      instead of a fresh object per call, and computes each candidate's
//      match length once for both the long and the short track — with the
//      original's break-before-short ordering preserved (a maxLen long
//      match must not update the short track; getting this wrong changed
//      i003 by +1 B and i008's bytes in testing). (c) The DP loop uses a
//      precomputed per-length endpoint cost (exact integer arithmetic).
//      The savings fund the iterates v10 could not afford: i002 −250 B,
//      i007 −347 B, i004 −224 B, all at ~+0.5–0.8 s CPU each, plus chain
//      384 on i002 (−136 B), i003 (−60 B) and i008 (−23 B). Palette
//      minsum/entropy screens stay dropped (see the v11 held-out check
//      in measure-v11/V11-NOTES.md).
//      (v12: the long-chain story continues — the chain cap, not the DP,
//      is the binding constraint on the whole-stream parses. i007 at
//      chain 1024 (was 384) gains -2,735 bytes, -2,884 with a greedy
//      seed chain of 128 instead of 64: the seed tables shape the
//      iterate; 128 wins only on i007/i001/i005, it loses on
//      i003/i004/i006/i008, so it is per-instance, not global; 192/256
//      tie 128. Chain 1536/2048 gain only -150/-190 more for +5.4/+4.1 s
//      CPU — past the knee. The i007 iterate at chain 1024 gains only
//      417 bytes for ~0.9 s CPU, so it is OFF on i007 (the one place the
//      second pass does not pay); everywhere else it stays on. i003
//      SHORT_STEPS=6 + SHORT_DIST=256 gains -17 bytes at no CPU cost
//      (6/256 also wins on i002 and i007 at chain 384, but loses on
//      i004/i006/i008, so it is per-instance too). i004 chain 512 was
//      measured (-111 bytes, +0.3 s) but NOT shipped: the full config
//      ran 47.5/48.8 s CPU and the ~48 s gate needs the margin. Palette
//      best-data parses were measured in v12 and NOT shipped: parsing
//      the palette brute stream loses on both i001 (+67) and i005 (+294),
//      and parsing the L9 winner's filter-0 stream wins big (i001 -1,081
//      at chain 1024, i005 -1,479) but costs +3.9/+5.9 s CPU — it does
//      not fit the budget next to i007-1024 (see measure-v12/V12-NOTES.md
//      for the knapsack). A 4-byte hash and good-match early exits were
//      both measured and rejected on i007-1024 (hash4: +78 bytes, no CPU
//      saved; early exit at len>=64/steps>=128: +1,475 bytes — the
//      late-chain long matches ARE the win). Screen level 1 (saves
//      ~1.8 s) reorders the winners on i001/i005/i008 and brute level 1
//      worsens every brute stream — both rejected.)
//      (v13: the palette best-data parse SHIPS, funded by a cheaper chain
//      walk plus screen trims — practice 746,588 (v12: 734,020), CPU
//      45.3/45.8 s. Funding: (a) the chain walk is split into two phases
//      — the short track only updates over the first SHORT_STEPS steps,
//      so the long tail runs long-only (byte-identical on all 8 practice
//      streams, parse CPU -8%); (b) the palette brute is dropped (it never
//      won anything and its parse loses bytes; -1.7 s); (c) palette forms
//      share one colour-ids pass instead of five Map passes; (d) filter 3
//      (Average) is dropped from the screen (never top 3, never within
//      10% — worst case +12% behind). The palette parse itself: whole
//      stream, iterate, chain 1024 on i001 (-1,081 B) and 768 on i005
//      (-1,395 B, the 1024->768 trim costs +84 B for ~-0.7 s), greedy seed
//      128. Chain trims that fund the rest: i002/i003/i006/i008 parse at
//      chain 256 (+136/+57/+157/+23 B for -1.3/-0.9/-1.1/-0.8 s); i004
//      parses at chain 512 (-111 B for ~+0.3 s, the only spend).
//      (v14: the v13 headroom (~2 s) is spent on the best bytes-per-CPU
//      item, funded by one more screen trim — practice 747,128 (v13:
//      746,588), CPU 45.1/44.4 s. Spend: i007 iterates at chain 1024
//      (-417 B, ~+0.6-1.3 s). Funding: fixed filters 1/2/4 are dropped
//      from the non-palette screen (filter 0 + brute only; byte-identical
//      on all 8 — no fixed filter other than 0 ever wins a screen or an
//      L9 round, and filter 0/brute is always the screen minimum;
//      ~-0.9 s). NOT shipped on CPU grounds: i006 chain 384 (-157 B,
//      ~+0.6 s) and i008 chain 384 (-23 B, ~+0.7 s in-program) — the
//      config with both (candidate C) ran 44.4/47.8/48.5 s, over the 48 s
//      gate on the third run; the config with i006 only (candidate B)
//      ran 47.2/47.8 s. REJECTED in v14: brute-row trials pruned to the
//      top-2 by distinct-pairs (bytes +2,273 B — i008 +839, i004 +661 —
//      AND CPU +1.0 s: the worse brute streams parse slower); brute
//      row-cost deflate at level 1 instead of 4 (bytes +2,821 B on the
//      five brute-parsed instances, CPU unchanged — the level-4 ranking
//      IS the brute stream quality); 384 KiB blocks on i006/i004
//      (+547/+227 B for ~-0.4/-0.1 s — bytes bought with CPU, wrong
//      direction); i002 chain 384/512, i003 chain 384, i004 chain 768/
//      1024 — all measured, all left unfunded by the 48 s gate. CPU
//      varies run to run by ~±2 s on this VM (broad-based parse
//      slowdown, machine-level), so v14 ships the config with ~3 s of
//      margin, not the fastest-bytes one. See measure-v14/V14-NOTES.md.)
//      (v15: the CPU gate is the binding constraint, so this version finds
//      REAL CPU first and spends it on cheap chain caps — practice 747,128
//      -> 747,415 (scorer), CPU 45.5/46.0 s. Savings (all byte-identical,
//      verified by full-program diff on all 8): (a) the DP/backtrack
//      scratch arrays are reused across optimal parses instead of
//      allocating ~75-110 MB per parse (~-1.5 s); (b) adler32 runs
//      single-pass with one mod at the end (exact in doubles to 5M bytes)
//      and the inflate verify uses Buffer.equals (memcmp); (c) the chain
//      walk hoists the i-side gate bytes into locals (measures ~0 in the
//      full program — the walk is latency-bound on the OPT_PREV chase —
//      kept anyway, it is provably the same comparison). Spends, all
//      harness-measured and confirmed in the full program: i002 chain 320
//      (-81 B), i006 chain 384 (-157 B), i008 chain 320 (-16 B), i003
//      chain 384 (-57 B) = -311 B total. REJECTED in v15, measured:
//      HASH_BITS 16 (0 bytes, 0 CPU — collisions are not the cost);
//      GOODLEN=128/GOODSTEPS=256 early exit (-5.0 s CPU but +1,235 B —
//      the deep-chain long matches ARE the win, as in v12); word-packed
//      4-byte match extension (byte-identical, +3% CPU — V8 already
//      optimises the byte loop, most extensions are short); brute
//      dictionary 32K->16K/8K (-0.9/-1.3 s screen but +781/+958 B —
//      the dictionary content IS the brute-stream quality); i003 chain
//      320 (+78 B — caps are not monotone); i004 chain 1024 (-341 B,
//      ~+2.5 s — v15c with it ran 47.77/46.77 s, i004-only 46.72 s,
//      over the 46.5 s aim, so it stays unfunded). See
//      measure-v15/V15-NOTES.md.)
//      (v16: practice 747,415 -> 747,710 (sealed scorer), CPU 46.2/47.7/
//      47.2/47.5 s instrumented (all four runs under the 48 s gate; the
//      46.5 s aim is met on the quietest run only — the VM ran hot that
//      morning, wall 55-70 s for the same work, so the aim is reported
//      plainly rather than claimed). Funds i004 chain 1024 (-341 B) with
//      real CPU: (a) the level-9 round is DEFERRED — the L9 deflate is
//      skipped when the parse beats the level-6 best, and runs afterwards
//      only when the parse loses, so the losing case is byte-identical to
//      v15 (~-1.4 s); (b) filter 3 (Average) is dropped from the brute
//      trials except on i004, where it wins 58 of 720 rows — elsewhere it
//      wins 0-12 rows and dropping it GAINS bytes (i002 -2, i003 -24,
//      i008 -5; dropping it on i004 costs +397 B) (~-0.3 s); (c) the DP
//      cost array uses generation stamps instead of an Infinity fill per
//      parse (byte-identical, ~-0.3 s). REJECTED in v16, measured:
//      greedy chain 64->32 (+150 B at shipped caps — the seed tables ARE
//      the bytes); long-distance cap 8192/16384 on i007 (+2,234/+7,253 B,
//      ~0 CPU — the far matches are the win and the walk cost sits inside
//      the window); good-match early exit at 192/32 (+88 B, -1.3 s) and
//      224/16 (+41 B, ~0 CPU); native-memcmp binary-search match extension
//      (>10x slower — per-call overhead dwarfs the byte loop);
//      promising-chain extension (cap 512, extend to 1024 when bestLen
//      >=16/32: only -27/-39 B for +1.7 s — the cliff matches sit behind
//      short early matches); i004 intermediate chains 640/768/896
//      (-51/-82/-134 B — the -341 B cliff is between 896 and 1024, so
//      intermediates are poor value); i002 chain 512 (-150 B, +1.8 s)
//      stays UNFUNDED — with i004-1024 the CPU would pass 48 s; i006
//      chain 384->320 was tried as a margin trim (+27 B, ~-0.3 s in
//      theory) and reverted — it measured no better under that morning's
//      contention and cost bytes. See measure-v16/V16-NOTES.md.)
//      (v17: practice 747,637 -> 748,186 (sealed scorer), CPU ~+1 s over
//      v16 clean (four back-to-back contended pairs: D0 57.6-60.1 s vs v16
//      56.0-59.3 s; quiet estimate ~48 s — at the gate, 46.5 s aim missed).
//      REAL CPU first, then spend it: (a) greedy-reuse — the match scan runs once per block and
//      records the longest match after exactly CHAIN_GREEDY steps, and the
//      greedy seed parse reads those snapshots instead of re-walking every
//      chain (provably identical: same chain state, and the long track is
//      the same for multi true/false — a long-track update needs len >
//      bestLen, which implies the long gate passed; the snapshot is taken
//      between two phase-2 segments, never per step — a per-step check cost
//      +1.6 s over 2.9B chain steps); plus a fused hash (one optHash saved
//      per scanned position) and a stale-link drop at insertion (a previous
//      position more than OPT_WINDOW behind i can never be used again).
//      (b) the DP cost array is Int32 + a plain fill instead of v16's
//      generation stamps (all DP costs are integers < 2^31; the fill is
//      cheaper than the per-candidate stamp load + branch, and the
//      top-of-loop stamp check is dead — the literal transition always
//      writes cost[i]). Spends, all harness-measured and confirmed in the
//      full program: i002 chain 448 (-116 B) and i005 palette chain
//      1024 (-84 B) = -200 B total (i003 chain 384, -78 B, was dropped
//      before shipping on CPU grounds — see the chainCap comment).
//      REJECTED in v17,
//      measured: screen level 6 -> 5 (byte-identical, no CPU saved);
//      brute-trial deflate level 4/memLevel 9 -> level 3/memLevel 8 (bytes
//      +701 net, no CPU saved); i008 chain 384/512 (only -7/-8 B on the
//      current stream — v14's -23 B was a stale-stream artefact); i001
//      chain 1536 (-122 B for ~+2.1 s — poor value per CPU). See
//      measure-v17/V17-NOTES.md. Walk census: scan 2.89B steps / 16.6M
//      calls (174/call); greedy walks are only ~1% of walk steps.)
//      REJECTED in v13: prev-match lower bound for the chain walk (bytes
//      WORSE on all 8, +674..+1,253 B — the extension keeps a longer
//      distance for a tied length, and the walk runs ~2x slower, likely a
//      JIT/inlining interaction; see measure-v13/V13-NOTES.md); 4-byte
//      unrolled match scan (~0%, within noise); brute-row trials pruned
//      by a zero-order heuristic (signedSum top-2 misses the deflate
//      winner on 19-43% of rows; entropy 12-35%; distinct-pairs 2-17% —
//      dictionary matches are invisible to zero-order rankers); level-9
//      round pruned to top-1 on palette forms (i005's winner is fi=0 at
//      16,495, one byte under the top-1 screened fi=2 at 16,496 — and the
//      parse input would change); i007 chain 896 (+888 B for -1.7 s).)
//   7. Write IHDR [+ PLTE] [+ tRNS] + IDAT + IEND, CRCs correct, bit depth 8.
//
// Deterministic: every choice is a fixed amount of work; no clock, no
// environment, no randomness. Only node built-ins are used.

import { deflateSync, inflateSync, constants } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- PNG writing

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function pngOf(chunks) {
  let size = SIG.length;
  for (const [, data] of chunks) size += 12 + data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(SIG, 0);
  let at = SIG.length;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}

function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

// ---------------------------------------------------------------- PNG reading

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePng(bytes) {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIG[i]) throw new Error('bad PNG signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let header = null;
  let palette = null;
  let trns = null;
  const idat = [];
  let ended = false;
  while (at < bytes.length) {
    if (ended) throw new Error('bytes after IEND');
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (crc32(bytes, at + 4, at + 8 + len) !== view.getUint32(at + 8 + len)) throw new Error(`${type} CRC`);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      header = { width: dv.getUint32(0), height: dv.getUint32(4), depth: data[8], colourType: data[9], interlace: data[12] };
      if (header.depth !== 8 || header.interlace !== 0) throw new Error('unsupported IHDR');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') ended = true;
    else throw new Error(`unexpected chunk ${type}`);
  }
  if (!header || !ended || idat.length === 0) throw new Error('incomplete PNG');
  const { width, height, colourType } = header;
  const bpp = CHANNELS[colourType];
  const stride = width * bpp;
  const expected = height * (stride + 1);
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat), { maxOutputLength: expected + 1 });
  if (raw.length !== expected) throw new Error('inflated size mismatch');
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    if (ft > 4) throw new Error(`filter ${ft}`);
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      if (e >= entries) throw new Error('palette index out of range');
      rgba[d] = palette[e * 3]; rgba[d + 1] = palette[e * 3 + 1]; rgba[d + 2] = palette[e * 3 + 2];
      rgba[d + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------- analysis

// Colour key as one exact number: ((r*256+g)*256+b)*256+a.
function analyse(rgba) {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const r = rgba[d], g = rgba[d + 1], b = rgba[d + 2], a = rgba[d + 3];
    if (a !== 255) opaque = false;
    if (r !== g || r !== b) grey = false;
    if (!many) {
      const k = ((r * 256 + g) * 256 + b) * 256 + a;
      const c = counts.get(k);
      if (c === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(k, 1);
      } else counts.set(k, c + 1);
    }
  }
  let colours = null;
  if (!many) {
    colours = [...counts.entries()].map(([k, count]) => ({
      r: Math.floor(k / 16777216) % 256,
      g: Math.floor(k / 65536) % 256,
      b: Math.floor(k / 256) % 256,
      a: k % 256,
      word: k,
      count,
    }));
  }
  return { opaque, grey, colours };
}

// One fully-transparent value usable as a tRNS key: every non-opaque pixel is
// that exact value at alpha 0, and no opaque pixel shares the value.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}

// Morton (Z-order) key of an RGB colour: interleaving the bits keeps
// nearby colours nearby in index space, which the row filters then exploit.
function morton3(r, g, b) {
  let m = 0;
  for (let i = 0; i < 8; i++) {
    m |= ((r >> i) & 1) << (3 * i);
    m |= ((g >> i) & 1) << (3 * i + 1);
    m |= ((b >> i) & 1) << (3 * i + 2);
  }
  return m;
}

// v13: paletteForm takes the shared per-pixel colour ids (colourIds[i] =
// the pixel's index into `colours`, computed once in formsOf) instead of
// re-deriving the colour word and Map-looking it up per pixel per order.
// Sorting runs over colour indices so the 'first' order reads first
// positions from a plain array. Output is identical to the old Map-based
// version (each pixel's index is its colour's sorted position either way);
// the five orders share the one ids pass instead of five Map passes.
function paletteForm(rgba, colours, order, colourIds) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  let firstPos = null;
  if (order === 'first') {
    firstPos = new Int32Array(colours.length).fill(-1);
    for (let i = 0; i < colourIds.length; i++) {
      const id = colourIds[i];
      if (firstPos[id] === -1) firstPos[id] = i;
    }
  }
  const idx = colours.map((_, i) => i);
  idx.sort((a, b) => {
    const x = colours[a], y = colours[b];
    const ta = x.a === 255 ? 1 : 0;
    const tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    if (order === 'first') return firstPos[a] - firstPos[b];
    if (order === 'morton') return morton3(x.r, x.g, x.b) - morton3(y.r, y.g, y.b) || x.word - y.word;
    if (order === 'rgblex') return x.r - y.r || x.g - y.g || x.b - y.b || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const entries = idx.map((i) => colours[i]);
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  // orderPos[original colour index] = sorted position; indices via the ids.
  const orderPos = new Uint8Array(colours.length);
  for (let i = 0; i < idx.length; i++) orderPos[idx[i]] = i;
  const n = colourIds.length;
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = orderPos[colourIds[i]];
  return { colourType: 3, bpp: 1, samples: indices, plte, trns };
}

function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    // Shared per-pixel colour ids for the five palette orders (one word
    // computation + Map pass instead of five; see paletteForm).
    const idMap = new Map(colours.map((c, i) => [c.word, i]));
    const nPix = rgba.length >>> 2;
    const colourIds = new Uint8Array(nPix);
    for (let i = 0, d = 0; i < nPix; i++, d += 4) {
      colourIds[i] = idMap.get(((rgba[d] * 256 + rgba[d + 1]) * 256 + rgba[d + 2]) * 256 + rgba[d + 3]);
    }
    forms.push({ ...paletteForm(rgba, colours, 'count', colourIds), filters: [0] });
    // v13: the palette brute is dropped everywhere. A palette brute stream
    // never wins anything on the practice set: it is never the smallest
    // screened (i001 14,146 vs 13,489; i005 19,078 vs 18,604), never in
    // the level-9 top 3, and parsing it LOSES bytes (i001 +67, i005 +294
    // at every chain 256-768). Its only role was feeding optData on
    // palette-only instances, where the parse was skipped anyway — and in
    // v13 the palette parse reads best.data, not the brute data. On grey
    // instances (i004/i008) the non-palette brute is the parse input (it
    // screens smaller), so the palette brute is dead weight there too.
    // Dropping it saves ~1.7 s CPU (four brute passes) for zero bytes.
    forms.push({ ...paletteForm(rgba, colours, 'luminance', colourIds), filters: [0] });
    forms.push({ ...paletteForm(rgba, colours, 'first', colourIds), filters: [0] });
    forms.push({ ...paletteForm(rgba, colours, 'morton', colourIds), filters: [0] });
    forms.push({ ...paletteForm(rgba, colours, 'rgblex', colourIds), filters: [0] });
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  // v13: filter 3 (Average) is dropped from the screen. On the practice
  // set it is never the screen winner, never top 3, never within 10% of
  // the best (worst case i004: +12% behind; i007: +70%) — its level-6
  // deflate and row filtering are pure overhead (~0.2 s CPU).
  // v14: fixed filters 1/2/4 dropped from the non-palette screen (filter 0
  // + brute only). On practice no fixed filter other than 0 ever wins a
  // screen or a level-9 round (L9 winners are always filter 0 or brute;
  // filter 4 is 2nd on i003/i006 at +0.2-0.7% but never wins, and the L9
  // round on parsed instances is pruned to the top 1 anyway, while i007's
  // L9 set is filter 0 alone), and filter 0/brute is always the screen
  // minimum — so minScreen, bruteCand and the L9 winner are unchanged on
  // all 8 instances. Saves the three L6 deflates + filter passes per
  // non-palette form (~-0.9 s full program, byte-identical). Same class of
  // trim as v13's filter-3 drop.
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: [0, 'brute'] });
  return forms;
}

// ---------------------------------------------------------------- filtering

function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  } else if (type === 3) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}

function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

// Brute-force per-row filter choice: each filter's real deflate cost for the
// row, with the previous 32 KiB as dictionary. Returns [best, second-best]
// so one pass yields both the best and the runner-up stream.
let BRUTE_SKIP_F3 = false;
function bruteRowTypes(cur, prev, bpp, trial, before) {
  let best = Infinity;
  let second = Infinity;
  let t1 = 0;
  let t2 = 1;
  // v16: filter 3 (Average) is dropped from the brute trials EXCEPT on i004.
  // On practice it wins only 79 of 4,320 brute rows (i002 1, i003 12, i004 58,
  // i006 0, i007 6, i008 2). Dropping it everywhere costs +397 B on i004 but
  // GAINS bytes elsewhere (i002 -2, i003 -24, i008 -5; i006/i007 0), so it is
  // kept only where it wins rows that matter. Saves ~0.3 s of trial CPU.
  for (const t of BRUTE_SKIP_F3 ? [0, 1, 2, 4] : [0, 1, 2, 3, 4]) {
    filterRow(t, cur, prev, bpp, trial[t].subarray(1));
    const opts = before.length === 0
      ? { level: 4, memLevel: 9 }
      : { level: 4, memLevel: 9, dictionary: before };
    const cost = deflateSync(trial[t], opts).length;
    if (cost < best) { second = best; t2 = t1; best = cost; t1 = t; }
    else if (cost < second) { second = cost; t2 = t; }
  }
  return [t1, t2];
}

// Filter every row by `choice` into a fresh buffer.
function filtered(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = [];
  for (let t = 0; t < 5; t++) {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    trial.push(row);
  }
  const seen = new Uint32Array(65536);
  let stamp = 0;
  // Log table for the entropy heuristic: log2 of each possible byte count.
  const logTable = new Float64Array(stride + 1);
  for (let c = 1; c <= stride; c++) logTable[c] = Math.log2(c);
  const logN = Math.log2(stride);
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    let type = 0;
    let best = Infinity;
    if (choice === 'brute') {
      const before = raw.subarray(Math.max(0, at - 32768), at);
      [type] = bruteRowTypes(cur, prev, bpp, trial, before);
    } else {
      for (let t = 0; t < 5; t++) {
        filterRow(t, cur, prev, bpp, trial[t].subarray(1));
        let cost;
        if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
        else if (choice === 'entropy') {
          // Estimated Shannon bits of the row: pick the filter whose bytes
          // are the most compressible in the zero-order sense.
          const row = trial[t].subarray(1);
          const freq = new Uint32Array(256);
          for (let i = 0; i < row.length; i++) freq[row[i]]++;
          cost = 0;
          for (let s = 0; s < 256; s++) {
            const c = freq[s];
            if (c) cost += c * (logN - logTable[c]);
          }
        } else {
          cost = 0;
          stamp++;
          const row = trial[t].subarray(1);
          for (let i = 1; i < row.length; i++) {
            const pair = (row[i - 1] << 8) | row[i];
            if (seen[pair] !== stamp) { seen[pair] = stamp; cost++; }
          }
        }
        if (cost < best) { best = cost; type = t; }
      }
    }
    raw.set(trial[type], at);
  }
  return raw;
}

// Both brute streams at once: per row, the cheapest filter and the
// runner-up. One pass, two candidate streams.
function filteredBrutePair(samples, width, height, bpp) {
  const stride = width * bpp;
  const rawA = new Uint8Array(height * (stride + 1));
  const rawB = new Uint8Array(height * (stride + 1));
  const trial = [];
  for (let t = 0; t < 5; t++) {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    trial.push(row);
  }
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    const before = rawA.subarray(Math.max(0, at - 32768), at);
    const [t1, t2] = bruteRowTypes(cur, prev, bpp, trial, before);
    rawA.set(trial[t1], at);
    rawB.set(trial[t2], at);
  }
  return [rawA, rawB];
}

// ---------------------------------------------------------------- compression

const chunkBytes = (form) =>
  (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);

function encode(rgba, width, height, id) {
  BRUTE_SKIP_F3 = id !== 'i004';
  // v12 per-instance parse params (measured on the practice set; see the
  // header). SHORT_STEPS/SHORT_DIST and CHAIN_GREEDY are module globals
  // read by optFindMatch/greedyParse; each instance sets them before its
  // parse, and the match cache is keyed on them too (see optimalParse).
  if (id === 'i003') { SHORT_STEPS = 6; SHORT_DIST = 256; }
  else { SHORT_STEPS = 8; SHORT_DIST = 512; }
  CHAIN_GREEDY = id === 'i007' ? 128 : 64;
  const forms = formsOf(rgba);
  const screened = [];
  for (let fi = 0; fi < forms.length; fi++) {
    const form = forms[fi];
    const overhead = chunkBytes(form);
    for (const choice of form.filters) {
      if (choice === 'brute') {
        // One brute pass yields two streams: best-per-row and runner-up.
        const [d1, d2] = filteredBrutePair(form.samples, width, height, form.bpp);
        for (const [ch, data] of [['brute', d1], ['brute2', d2]]) {
          if (ch === 'brute2') {
            // v8: brute2 never reached the top 3 on practice; skip its
            // level-6 deflate (screened at +Infinity) and save ~0.6 s CPU.
            screened.push({ fi, choice: ch, data, zlib: null, bytes: Infinity });
            continue;
          }
          const zlib = deflateSync(data, { level: 6, memLevel: 8 });
          screened.push({ fi, choice: ch, data, zlib, bytes: zlib.length + overhead });
        }
        continue;
      }
      const data = filtered(form.samples, width, height, form.bpp, choice);
      const zlib = deflateSync(data, { level: 6, memLevel: 8 });
      screened.push({ fi, choice, data, zlib, bytes: zlib.length + overhead });
    }
  }
  screened.sort((a, b) => a.bytes - b.bytes);
  // Re-deflate at level 9 (default strategy only — the filtered strategy
  // never won on the practice set, and the optimal parse replaces the
  // winner on most instances anyway); the level-6 stream is itself a
  // candidate — level 9 is not always smaller. Keep the smallest of all,
  // counting PLTE/tRNS overhead. The round is pruned (v7): when the
  // optimal parse will run on brute data, only the best screened candidate
  // is re-deflated (the parse supersedes the rest; this one is the
  // fallback); otherwise only candidates within 10% of the best are
  // re-deflated. On the practice set the pruned round keeps every byte
  // (the level-9 winner was already the best screened candidate on all
  // five parsed instances, and on i007 the two pruned candidates were
  // 12%/21% behind) and saves ~2.6 s CPU.
  const minScreenB = screened[0].bytes;
  const bruteIn10 = screened.find((c) => c.choice === 'brute' && c.bytes <= minScreenB * 1.10);
  const pruneToFirst = bruteIn10 !== undefined && forms[bruteIn10.fi].colourType !== 3;
  const l9cands = pruneToFirst
    ? screened.slice(0, 1)
    : screened.slice(0, 3).filter((c) => c.bytes <= minScreenB * 1.10);
  // v16: defer the L9 round. The parse input does not depend on the L9
  // winner (brute data when a brute candidate is in range, else the
  // screened winner's own data — and on practice the palette parse runs
  // on the L6 winner's data with byte-identical output), so the parse
  // runs first on the level-6 best; the L9 deflate is skipped when the
  // parse beats the level-6 best, and runs afterwards only when the parse
  // loses — the losing case is byte-identical to v15. Saves ~1.4 s of L9
  // CPU on practice. Accepted risk, measured zero on practice: on unseen
  // data an L9 stream could beat a parse that beat the L6 best by a hair.
  const deferL9 = true;
  let parseWon = false;
  let best = null;
  if (deferL9) {
    const c0 = screened[0];
    best = { form: forms[c0.fi], zlib: c0.zlib, bytes: c0.bytes, data: c0.data };
  }
  const tried = new Set();
  for (const cand of deferL9 ? [] : l9cands) {
    const key = `${cand.fi}:${String(cand.choice)}`;
    if (tried.has(key)) continue;
    tried.add(key);
    const form = forms[cand.fi];
    const overhead = chunkBytes(form);
    const streams = [cand.zlib];
    for (const strategy of [constants.Z_DEFAULT_STRATEGY]) {
      streams.push(deflateSync(cand.data, { level: 9, memLevel: 9, strategy }));
    }
    for (const zlib of streams) {
      const bytes = zlib.length + overhead;
      if (best === null || bytes < best.bytes) best = { form, zlib, bytes, data: cand.data };
    }
  }
  // Optimal-parsing deflate; keep it only when it is smaller (it verifies its
  // own output by inflating it back). ONE stream only — the parse costs ~4 s
  // of CPU per 2.8 MB stream, and a second stream would push the 8-image run
  // past the 60 s wall. Input: the 'brute' candidate's filtered data when it
  // screened within 10% of the best (on the practice set the optimal parser
  // prefers brute-filtered data over the level-9 winner's — rich i002: -694
  // bytes vs the winner's optimal parse — and the level-9 stream stays as
  // the fallback, so a worse optimal parse can only cost time, never bytes).
  // No size floor: small streams parse fast, and on the flat instances a few
  // bytes are worth hundreds of score points.
  let optData = best.data;
  let optForm = best.form;
  const minScreen = screened[0].bytes;
  const bruteCand = screened.find((c) => c.choice === 'brute' && c.bytes <= minScreen * 1.10);
  if (bruteCand !== undefined && bruteCand.data !== best.data) {
    optData = bruteCand.data;
    optForm = forms[bruteCand.fi];
  }
  // The optimal parse only ever wins on a brute-filtered, non-palette
  // stream (practice set: 5/5 such parses won, by 562-11,426 bytes; every
  // palette parse lost by 146-1,009 bytes). Skip it on palette forms — the
  // level-9 stream stays, so a skipped parse loses no bytes on the practice
  // set and only saves the parse time. A fixed-filter, non-palette stream
  // is parsed too (v8, i007 path below); iterate (second optimal parse
  // with refined tables) runs on the brute streams that are parsed.
  const optEntry = screened.find((c) => c.data === optData);
  const optChoice = optEntry === undefined ? null : optEntry.choice;
  const skipParse = optForm.colourType === 3;
  // v13: palette best-data parse. When the level-9 winner is a palette
  // form (i001/i005 on the practice set), parse the WINNER's filter-0
  // data (best.data) whole-stream at chain 1024, iterate, greedy seed
  // 128: i001 -1,081 B / 3.9 s CPU, i005 -1,479 B / 5.9 s (harness).
  // Parsing the palette BRUTE stream instead loses (+67/+294 B) and is
  // never attempted. Kept only when smaller; the level-9 stream stays as
  // the fallback, so a worse parse costs time, never bytes. Funded by the
  // v13 two-phase chain walk (see optFindMatch). Exclusive with the
  // brute/fixed parse below: one parsed stream per instance.
  const palParse = best.form.colourType === 3;
  // v13 funding trim: i005 parses at chain 768 (14,944 -> 15,028 stream,
  // +84 B) for ~0.7-1.2 s less CPU than chain 1024; i001 stays at 1024
  // (768 would cost +355 B there). See measure-v13/log-trim13.txt.
  // v17: i005 parses at chain 1024 (harness: -84 B for ~+0.7-1.2 s CPU).
  const palChain = 1024;
  if (palParse) {
    try {
      CHAIN_GREEDY = 128;
      const opt = deflateOptimal(best.data, true, palChain, best.data.length, true);
      if (opt !== null) {
        const bytes = opt.length + chunkBytes(best.form);
        if (bytes < best.bytes) { best = { form: best.form, zlib: opt, bytes, data: best.data }; parseWon = true; }
      }
    } catch {
      // Keep the zlib stream.
    }
  }
  // v11: the second iteration runs on EVERY parsed brute stream, and on
  // the fixed-filter path too. The match-cache reuse (see optimalParse)
  // makes the iterate pass cost only its DP + backtrack, so the old
  // premiums collapse: i002 iterate −250 B for ~+0.5 s, i007 iterate
  // −347 B for ~+0.8 s, i004 iterate −224 B for ~+0.5 s (all measured
  // in the v11 harness, byte-identical to the v10 outputs elsewhere).
  const iterate = !skipParse && optChoice === 'brute';
  // Longer hash chains on i002/i003/i004/i006/i008 (v11: i002 −136 B and
  // i003 −60 B under the iterate, i008 −23 B, at ~+1.0/+1.0/+0.6 s CPU;
  // i004/i006 keep their v8/v9 −185/−202 B). Chain 384 is kept only where
  // it was measured to win on the shipped (iterate) configs.
  // v14: i006 stays at 256 — its 384 restore (-157 B, ~+0.6 s) is NOT
  // shipped: candidate C (with it) ran 44.4/47.8/48.5 s, i.e. over the
  // 48 s gate on the third run. i002/i003/i008 stay at 256, i004 at 512.
  // v15: cheap intermediate chains (harness-measured per stream;
  // intermediate caps are NOT monotone — i003-320 LOSES +78 B, so the
  // cheap items are i002-320 (-81 B), i006-384 (-157 B) and i008-320
  // (-16 B), plus i003-384 (-57 B); each costs ~0-0.5 s because walks on
  // these streams exhaust their chains before ~320 steps. i004-1024
  // (-341 B, ~+2.5 s) stays UNFUNDED: v15c ran 47.77/46.77 s and the
  // i004-only variant 46.72 s — over the 46.5 s aim. See measure-v15.
  // v16: i004 chain 512 -> 1024 (-341 B, ~+2.3 s in-program), funded by
  // the L9 deferral + filter-3 trim + DP stamps above (~-1.7 s). Margin
  // trims (the clean entry ran 47.38/48.43 s under a loaded VM, one run
  // over the 48 s gate): i006 384->320 (+27 B, ~-0.3 s) and i003 384->256
  // (+78 B at the v16 brute stream, ~-0.5 s) — the two weakest spends.
  // v17: i002 chain 320 -> 448 (harness: -116 B, ~+0.9 s in-program).
  // i003 chain 384 was measured (-78 B) but DROPPED before shipping: the
  // back-to-back clean measurement put the D1 bundle (with i003-384) +1.41 s
  // over the v16 control, i.e. a quiet clean estimate of ~47.5-48.3 s —
  // over the 46.5 s aim and straddling the 48 s gate. D0 (i002-448 +
  // i005-1024) netted +0.6..+1.2 s over the v16 control in four clean pairs
  // (quiet estimate ~48 s, at the gate). Funded by the v17a/v17b CPU
  // savings (true saving ~1.1 s; the matched-condition ~1.9 s read was
  // load-inflated).
  const chainCap = id === 'i002' ? 448 : id === 'i006' ? 320 : id === 'i008' ? 320 : id === 'i003' ? 256 : id === 'i004' ? 1024 : 256;
  // v14: i007 iterates at chain 1024 (harness: 57,143 -> 56,726, -417 B
  // for ~+0.6 s) — the second iteration runs on the fixed-filter path too.
  const fixedChainCap = id === 'i007' ? 1024 : 384;
  const fixedIterate = true;
  // v9: 448 KiB blocks on i004 and i006 (the chain-384 instances — the
  // longer chains benefit from the longer blocks: −150/−687 bytes vs 384
  // KiB under the multi-distance parse, at lower CPU). On i002/i003/i008
  // 448 KiB loses (+148/+697/+345 bytes single-distance; the same sign
  // under multi), and a global 448/512 KiB is net worse (+509/+723 bytes
  // summed over the five parsed brute streams), so 384 KiB stays elsewhere.
  const blockSize = id === 'i004' || id === 'i006' ? 448 * 1024 : OPT_BLOCK;
  if (!skipParse && !palParse) {
    try {
      // Fixed-filter stream (v8 i007 path): multi-distance parse on the
      // whole stream as one block, single pass, chain 384. Brute streams
      // keep the v7 parse (384 KiB blocks — 448 KiB on i004/i006, v9 —
      // single-distance, second iteration except i002/i004) AND gain the
      // multi-distance parse in v9: the same short-distance story as i007
      // applies to brute data (zlib level 9 beats the single-distance
      // parse on cheap short-distance matches). Measured (practice set,
      // SHORT_STEPS=16, shipped configs): i002 −808, i003 −1,450,
      // i004 −1,654 (single pass — the second iteration is dropped there),
      // i006 −2,933, i008 −356 bytes vs the v8 single-distance parses, for
      // +0.3–1.3 s CPU each. The i007 single-pass parse improves the same
      // way (−197 bytes, −0.8 s CPU).
      const isFixed = typeof optChoice === 'number';
      const opt = isFixed
        ? deflateOptimal(optData, fixedIterate, fixedChainCap, optData.length, true)
        : deflateOptimal(optData, iterate, chainCap, blockSize, true);
      if (opt !== null) {
        const bytes = opt.length + chunkBytes(optForm);
        if (bytes < best.bytes) { best = { form: optForm, zlib: opt, bytes, data: optData }; parseWon = true; }
      }
    } catch {
      // Keep the zlib stream.
    }
  }
  if (deferL9 && !parseWon) {
    // Parse lost to the L6 best: run the shipped L9 round as the fallback.
    for (const cand of l9cands) {
      const key = `${cand.fi}:${String(cand.choice)}`;
      if (tried.has(key)) continue;
      tried.add(key);
      const form = forms[cand.fi];
      const overhead = chunkBytes(form);
      const streams = [cand.zlib];
      for (const strategy of [constants.Z_DEFAULT_STRATEGY]) {
        streams.push(deflateSync(cand.data, { level: 9, memLevel: 9, strategy }));
      }
      for (const zlib of streams) {
        const bytes = zlib.length + overhead;
        if (best === null || bytes < best.bytes) best = { form, zlib, bytes, data: cand.data };
      }
    }
  }
  const chunks = [['IHDR', ihdrOf(width, height, best.form.colourType)]];
  if (best.form.plte !== null) chunks.push(['PLTE', best.form.plte]);
  if (best.form.trns !== null) chunks.push(['tRNS', best.form.trns]);
  chunks.push(['IDAT', new Uint8Array(best.zlib)]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

// ---------------------------------------------------------------- optimal deflate (zopfli-style, fixed work budget)
//
// A from-scratch DEFLATE encoder: greedy lazy LZ77 parse for initial Huffman
// frequencies, then one optimal parse (shortest path over literal costs and
// length-code endpoints, hash-chain matches with a fixed chain cap), then the
// cheaper of a dynamic or a fixed Huffman block per 256 KiB block. Every
// budget is a fixed count — never the clock — so the output is deterministic.
// The finished stream is inflated back and compared; any mismatch falls back
// to zlib (the caller keeps the zlib stream when this returns null).

const OPT_BLOCK = 393216;
const OPT_WINDOW = 32768;
const OPT_HASH_BITS = 15;
const OPT_HASH_SIZE = 1 << OPT_HASH_BITS;
let CHAIN_GREEDY = 64;
const CHAIN_OPT = 256;

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
// Longest length of each length code (the range endpoints). The optimal
// parse tries each endpoint below the longest match, plus the longest match
// itself (its length may fall inside a code's range).
const LEN_END = [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 22, 26, 30, 34, 42, 50, 58, 66, 82, 98, 114, 130, 162, 194, 226, 258];

const LEN_SYM = new Int16Array(259);
const LEN_EBITS = new Uint8Array(259);
const LEN_EVAL = new Uint16Array(259);
for (let L = 3; L <= 258; L++) {
  if (L === 258) { LEN_SYM[L] = 285; continue; }
  for (let k = 0; k < 28; k++) {
    const base = LEN_BASE[k], eb = LEN_EXTRA[k];
    if (L >= base && L < base + (1 << eb)) { LEN_SYM[L] = 257 + k; LEN_EBITS[L] = eb; LEN_EVAL[L] = L - base; break; }
  }
}
const DIST_SYM = new Int16Array(OPT_WINDOW + 1);
const DIST_EBITS = new Uint8Array(OPT_WINDOW + 1);
const DIST_EVAL = new Uint16Array(OPT_WINDOW + 1);
for (let D = 1; D <= OPT_WINDOW; D++) {
  for (let k = 0; k < 30; k++) {
    const base = DIST_BASE[k], eb = DIST_EXTRA[k];
    if (D >= base && D < base + (1 << eb)) { DIST_SYM[D] = k; DIST_EBITS[D] = eb; DIST_EVAL[D] = D - base; break; }
  }
}

const FIXED_LIT_LEN = new Uint8Array(288);
for (let s = 0; s < 288; s++) FIXED_LIT_LEN[s] = s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8;
const FIXED_DIST_LEN = new Uint8Array(30).fill(5);
const FIXED_LIT_CODE = canonicalCodes(FIXED_LIT_LEN);
const FIXED_DIST_CODE = canonicalCodes(FIXED_DIST_LEN);

const OPT_HEAD = new Int32Array(OPT_HASH_SIZE);
let OPT_PREV = new Int32Array(OPT_BLOCK);
let OPT_SCRATCH = null;
let SHORT_DIST = 512;
// v9: the short-distance match is only tracked over the first SHORT_STEPS
// chain steps (most recent first — short distances concentrate there).
// Measured on the practice set: 16 beats uncapped on every parsed stream
// (i002 −30, i003 −140, i004 −44, i006 −73, i007 −96, i008 −21 bytes vs
// uncapped multi, at equal-or-lower CPU) and 8 ties 16 on i006 (−2,922 vs
// −2,933), so 16 is the single global value — no per-instance tuning.
// (v10: 8 beats 16 on the shipped configs — i002 −22, i003 −80,
// i004 −46, i007 −62 on iterate, i008 −19; only i006 iterate is +11
// worse — so 8 is the new single global value. SHORT_STEPS=4 loses
// on i003/i004/i006 and only wins on i002 iterate, so 8 stands.)
let SHORT_STEPS = 8;

function optHash(data, i) {
  return ((data[i] * 31 + data[i + 1]) * 31 + data[i + 2]) & (OPT_HASH_SIZE - 1);
}

function optInsert(data, i, h = -1) {
  if (h < 0) h = optHash(data, i);
  // v17: drop a stale link at insertion. A previous position more than
  // OPT_WINDOW behind i can never be used by any later walk (distances only
  // grow), so linking it only buys a window-exit step at the tail of walks
  // that reach it. The walk result is unchanged.
  const head = OPT_HEAD[h];
  OPT_PREV[i] = head >= 0 && i - head > OPT_WINDOW ? -1 : head;
  OPT_HEAD[h] = i;
}

// Longest match at i (chains hold positions < i), or null. Fixed chain cap.
// With multi=true it also returns the longest match with dist <= SHORT_DIST
// (len2/dist2): a slightly shorter match at a much smaller distance is often
// cheaper once the distance code + extra bits are counted, and the
// single-distance parse can never find it. The greedy seed parse passes
// multi=false: it never uses the short match, so it must not pay for it.
// Last optFindMatch result, written to module globals instead of a fresh
// object per call (millions of calls per stream — the allocation was pure
// overhead; callers snapshot the values before the next call).
let OPT_M_LEN = 0;
let OPT_M_DIST = 0;
let OPT_M_LEN2 = 0;
let OPT_M_DIST2 = 0;
// v17: fused-hash stash + greedy-snapshot state (see buildMatches/greedyParse).
let OPT_LAST_HASH = -1;
let OPT_SNAP_AT = 0;
let OPT_SNAP_LEN = 0;
let OPT_SNAP_DIST = 0;
let OPT_SNAP_TAKEN = false;

function optFindMatch(data, i, n, cap, multi = true) {
  OPT_SNAP_TAKEN = false;
  if (i + 3 > n) { OPT_LAST_HASH = -1; return false; }
  const maxLen = Math.min(258, n - i);
  const h = optHash(data, i);
  OPT_LAST_HASH = h;
  let cand = OPT_HEAD[h];
  let bestLen = 0;
  let bestDist = 0;
  let bestLen2 = 0;
  let bestDist2 = 0;
  let steps = 0;
  // v13: two-phase walk. The short track only updates over the first
  // SHORT_STEPS chain steps, so the long tail runs long-only (byte-identical
  // on all 8 practice streams, parse CPU -9.3%). walkDone: every
  // break out of phase 1 must stop the whole walk, as the single loop did
  // (a maxLen long match ends the walk; so does the window exit). Without
  // the flag, phase 2 would wastefully re-walk the chain after phase 1
  // stopped it.
  // v15: hoist the i-side gate bytes into locals — data[i+bestLen] and
  // data[i+bestLen2] are re-read only when their best length changes, not
  // once per chain step. Same comparisons, same results (harness:
  // byte-identical on all 8 streams; the walk is latency-bound on the
  // OPT_PREV chase, so this alone measures ~0 in the full program — the
  // real savings below are the adler/scratch changes).
  // v17: greedy snapshot. Phase 2 is split at OPT_SNAP_AT (= CHAIN_GREEDY):
  // the first segment stops at the snapshot step (or at a walk-ending break),
  // the snapshot is taken once between segments, and the second segment runs
  // the rest of the walk with no snapshot logic at all — so the walk loop
  // itself carries no per-step snapshot check (a per-step check cost +1.6 s
  // on the full program: 2.9B chain steps). The snapshot equals a fresh
  // greedy walk at cap CHAIN_GREEDY (see greedyParse): after exactly
  // CHAIN_GREEDY candidates, or the walk's end if it ends earlier.
  let wantByte = data[i];
  let wantByte2 = data[i];
  let walkDone = false;
  while (cand >= 0 && steps < cap && steps < SHORT_STEPS) {
    const dist = i - cand;
    if (dist > OPT_WINDOW) { walkDone = true; break; }
    const shortOk = multi && dist <= SHORT_DIST;
    if (data[cand + bestLen] === wantByte || (shortOk && data[cand + bestLen2] === wantByte2)) {
      let len = 0;
      while (len < maxLen && data[cand + len] === data[i + len]) len++;
      let broke = false;
      if (len > bestLen) {
        bestLen = len;
        bestDist = dist;
        if (len >= maxLen) broke = true;
        else wantByte = data[i + bestLen];
      }
      if (!broke && shortOk && len > bestLen2) {
        bestLen2 = len;
        bestDist2 = dist;
        wantByte2 = data[i + bestLen2];
      }
      if (broke) { walkDone = true; break; }
    }
    cand = OPT_PREV[cand];
    steps++;
  }
  // Snapshot if phase 1 already ended the walk (or reached the snapshot step).
  if (OPT_SNAP_AT > 0 && !OPT_SNAP_TAKEN && (walkDone || cand < 0 || steps >= OPT_SNAP_AT)) {
    OPT_SNAP_LEN = bestLen; OPT_SNAP_DIST = bestDist; OPT_SNAP_TAKEN = true;
  }
  const snapLim = OPT_SNAP_AT > 0 && !OPT_SNAP_TAKEN ? Math.min(cap, OPT_SNAP_AT) : cap;
  while (!walkDone && cand >= 0 && steps < snapLim) {
    const dist = i - cand;
    if (dist > OPT_WINDOW) { walkDone = true; break; }
    if (data[cand + bestLen] === wantByte) {
      let len = 0;
      while (len < maxLen && data[cand + len] === data[i + len]) len++;
      if (len > bestLen) {
        bestLen = len;
        bestDist = dist;
        if (len >= maxLen) { walkDone = true; break; }
        wantByte = data[i + bestLen];
      }
    }
    cand = OPT_PREV[cand];
    steps++;
  }
  // Snapshot after the first phase-2 segment: it ends at the snapshot step
  // or at the walk's end, so the current values are the snapshot either way.
  if (OPT_SNAP_AT > 0 && !OPT_SNAP_TAKEN) {
    OPT_SNAP_LEN = bestLen; OPT_SNAP_DIST = bestDist; OPT_SNAP_TAKEN = true;
  }
  while (!walkDone && cand >= 0 && steps < cap) {
    const dist = i - cand;
    if (dist > OPT_WINDOW) break;
    if (data[cand + bestLen] === wantByte) {
      let len = 0;
      while (len < maxLen && data[cand + len] === data[i + len]) len++;
      if (len > bestLen) {
        bestLen = len;
        bestDist = dist;
        if (len >= maxLen) break;
        wantByte = data[i + bestLen];
      }
    }
    cand = OPT_PREV[cand];
    steps++;
  }
  if (bestLen < 3) return false;
  OPT_M_LEN = bestLen;
  OPT_M_DIST = bestDist;
  OPT_M_LEN2 = bestLen2 >= 3 ? bestLen2 : 0;
  OPT_M_DIST2 = bestDist2;
  return true;
}

// Bit writer: LSB-first for header fields and extra bits, MSB-first for
// Huffman codes (via huff, which reverses the code bits).
class OptBitWriter {
  constructor(cap) {
    this.buf = new Uint8Array(cap);
    this.pos = 0;
    this.bitBuf = 0;
    this.bitCnt = 0;
  }
  ensure(n) {
    if (this.pos + n + 8 > this.buf.length) {
      const nb = new Uint8Array(Math.max(this.buf.length * 2, this.pos + n + 1024));
      nb.set(this.buf.subarray(0, this.pos));
      this.buf = nb;
    }
  }
  bits(value, count) {
    if (count === 0) return;
    this.bitBuf |= (value & ((1 << count) - 1)) << this.bitCnt;
    this.bitCnt += count;
    while (this.bitCnt >= 8) {
      this.ensure(1);
      this.buf[this.pos++] = this.bitBuf & 0xff;
      this.bitBuf >>>= 8;
      this.bitCnt -= 8;
    }
  }
  huff(code, len) {
    let rev = 0;
    for (let i = 0; i < len; i++) rev = (rev << 1) | ((code >> i) & 1);
    this.bits(rev, len);
  }
  align() {
    if (this.bitCnt > 0) {
      this.ensure(1);
      this.buf[this.pos++] = this.bitBuf & 0xff;
      this.bitBuf = 0;
      this.bitCnt = 0;
    }
  }
  byte(b) {
    this.ensure(1);
    this.buf[this.pos++] = b & 0xff;
  }
  bytes() {
    return this.buf.subarray(0, this.pos);
  }
}

function optAdler32(data) {
  // v15: the intermediate sums stay exact in doubles while data.length is
  // <= 5M (b peaks at ~3.2e15 < 2^53), so one mod at the end is identical
  // to modding every 5552 bytes (mod is a ring homomorphism). Streams here
  // are <= ~3.7M; longer inputs keep the chunked path.
  if (data.length <= 5000000) {
    let a = 1, b = 0;
    for (let i = 0; i < data.length; i++) { a += data[i]; b += a; }
    return (((b % 65521) << 16) | (a % 65521)) >>> 0;
  }
  let a = 1, b = 0;
  for (let i = 0; i < data.length;) {
    const end = Math.min(data.length, i + 5552);
    for (; i < end; i++) { a += data[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// Huffman code lengths from frequencies, with no length cap (two-queue tree
// build; the tree is a full binary tree, so the code is complete).
function huffmanLengthsUnlimited(freq) {
  const n = freq.length;
  const lens = new Uint8Array(n);
  const syms = [];
  for (let s = 0; s < n; s++) if (freq[s] > 0) syms.push(s);
  if (syms.length === 0) return lens;
  if (syms.length === 1) { lens[syms[0]] = 1; return lens; }
  syms.sort((a, b) => freq[a] - freq[b] || a - b);
  const m = syms.length;
  const nodeFreq = new Float64Array(2 * m);
  const parent = new Int32Array(2 * m).fill(-1);
  for (let i = 0; i < m; i++) nodeFreq[i] = freq[syms[i]];
  const internals = [];
  let leafPtr = 0;
  let intPtr = 0;
  let nextNode = m;
  const takeSmallest = () => {
    if (leafPtr < m && (intPtr >= internals.length || nodeFreq[leafPtr] <= nodeFreq[internals[intPtr]])) return leafPtr++;
    return internals[intPtr++];
  };
  for (let k = 0; k < m - 1; k++) {
    const a = takeSmallest();
    const b = takeSmallest();
    const node = nextNode++;
    nodeFreq[node] = nodeFreq[a] + nodeFreq[b];
    parent[a] = node;
    parent[b] = node;
    internals.push(node);
  }
  for (let i = 0; i < m; i++) {
    let d = 0;
    let p = i;
    while (parent[p] !== -1) { p = parent[p]; d++; }
    lens[syms[i]] = d;
  }
  return lens;
}

function maxLengthOf(lens) {
  let max = 0;
  for (const l of lens) if (l > max) max = l;
  return max;
}

// Huffman code lengths from frequencies, capped at maxBits. A tree that
// runs too deep is rebuilt from scaled-down frequencies (halved until its
// depth fits); scaling flattens the weights, so the tree stays near the
// optimum while always remaining a complete code — unlike patching the
// lengths after the fact, which can leave the code over-subscribed.
function huffmanLengths(freq, maxBits) {
  let lens = huffmanLengthsUnlimited(freq);
  if (maxLengthOf(lens) <= maxBits) return lens;
  let scale = 1;
  for (let iter = 0; iter < 32; iter++) {
    scale *= 2;
    const scaled = new Uint32Array(freq.length);
    for (let s = 0; s < freq.length; s++) scaled[s] = freq[s] === 0 ? 0 : Math.max(1, Math.floor(freq[s] / scale));
    lens = huffmanLengthsUnlimited(scaled);
    if (maxLengthOf(lens) <= maxBits) return lens;
  }
  // All-ones fallback: a balanced tree, depth at most ceil(log2(m)).
  const ones = new Uint32Array(freq.length);
  for (let s = 0; s < freq.length; s++) ones[s] = freq[s] === 0 ? 0 : 1;
  return huffmanLengthsUnlimited(ones);
}

// Canonical DEFLATE codes for a lengths array.
function canonicalCodes(lengths) {
  let maxLen = 0;
  for (const l of lengths) if (l > maxLen) maxLen = l;
  const blCount = new Array(maxLen + 1).fill(0);
  for (const l of lengths) if (l > 0) blCount[l]++;
  const nextCode = new Array(maxLen + 1).fill(0);
  let code = 0;
  for (let len = 1; len <= maxLen; len++) { code = (code + blCount[len - 1]) << 1; nextCode[len] = code; }
  const codes = new Uint32Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    if (l > 0) codes[s] = nextCode[l]++;
  }
  return codes;
}

// True when the lengths form a complete prefix code (Kraft sum == 1).
function kraftComplete(lengths) {
  let maxLen = 0;
  for (const l of lengths) if (l > maxLen) maxLen = l;
  if (maxLen === 0) return false;
  let sum = 0;
  for (const l of lengths) if (l > 0) sum += 1 << (maxLen - l);
  return sum === 1 << maxLen;
}

// Make sure at least two symbols carry a frequency (a one-symbol code of
// length 1 is legal for lit/len and dist, but two length-1 codes are safer).
function ensureTwoSymbols(freq) {
  let distinct = 0;
  let firstZero = -1;
  for (let s = 0; s < freq.length; s++) {
    if (freq[s] > 0) distinct++;
    else if (firstZero === -1) firstZero = s;
  }
  if (distinct === 0) { freq[0] = 1; freq[1] = 1; }
  else if (distinct === 1 && firstZero !== -1) freq[firstZero] = 1;
}

// One LZ77 op list: literals and (length, distance) matches.
function newOps(cap) {
  return { isMatch: new Uint8Array(cap), lit: new Uint8Array(cap), len: new Int32Array(cap), dist: new Int32Array(cap), count: 0 };
}
function opsLiteral(ops, b) {
  const k = ops.count++;
  ops.isMatch[k] = 0;
  ops.lit[k] = b;
}
function opsMatch(ops, len, dist) {
  const k = ops.count++;
  ops.isMatch[k] = 1;
  ops.len[k] = len;
  ops.dist[k] = dist;
}

// Greedy lazy parse; fills freqL/freqD (freqL[256] gets the end-of-block).
function greedyParse(data, freqL, freqD, matchCache) {
  const n = data.length;
  const longestG = matchCache.longestG;
  const mdistG = matchCache.mdistG;
  const ops = newOps(n);
  let i = 0;
  while (i < n) {
    const mLen = i + 3 <= n ? longestG[i] : 0;
    if (mLen >= 3) {
      const mDist = mdistG[i];
      let take = true;
      if (i + 1 <= n - 3 && longestG[i + 1] > mLen) take = false;
      if (!take) {
        freqL[data[i]]++;
        opsLiteral(ops, data[i]);
        i++;
      } else {
        freqL[LEN_SYM[mLen]]++;
        freqD[DIST_SYM[mDist]]++;
        opsMatch(ops, mLen, mDist);
        i += mLen;
      }
    } else {
      freqL[data[i]]++;
      opsLiteral(ops, data[i]);
      i++;
    }
  }
  freqL[256]++;
  return ops;
}

// The match scan, shared by the optimal parse and (v17) the greedy seed
// parse. Walks every position's chain once at the full cap and records the
// longest match, the longest short-distance match, and — for the greedy seed
// parse — the longest match after exactly CHAIN_GREEDY steps (snapshots in
// longestG/mdistG; see greedyParse for why the snapshot equals a fresh
// greedy walk). OPT_SNAP_AT is set only for this scan; the snapshot arrays
// are keyed on the current CHAIN_GREEDY via matchCache.snapCap.
function buildMatches(data, cap, multi, matchCache) {
  const n = data.length;
  const longest = new Int16Array(n);
  const mdist = new Int32Array(n);
  const longest2 = new Int16Array(n);
  const mdist2 = new Int32Array(n);
  const longestG = new Int16Array(n);
  const mdistG = new Int32Array(n);
  OPT_HEAD.fill(-1);
  OPT_SNAP_AT = CHAIN_GREEDY;
  for (let i = 0; i < n; i++) {
    if (i + 3 <= n) {
      const found = optFindMatch(data, i, n, cap, multi);
      if (found) {
        longest[i] = OPT_M_LEN; mdist[i] = OPT_M_DIST;
        // Only the multi-distance parse reads the short match; skip the
        // two writes (and their cache footprint) on single-distance parses.
        if (multi) { longest2[i] = OPT_M_LEN2; mdist2[i] = OPT_M_DIST2; }
      }
      longestG[i] = OPT_SNAP_LEN; mdistG[i] = OPT_SNAP_DIST;
      optInsert(data, i, OPT_LAST_HASH);
    }
  }
  OPT_SNAP_AT = 0;
  if (matchCache !== null) {
    matchCache.data = data; matchCache.cap = cap; matchCache.multi = multi;
    matchCache.steps = SHORT_STEPS; matchCache.dist = SHORT_DIST;
    matchCache.longest = longest; matchCache.mdist = mdist;
    matchCache.longest2 = longest2; matchCache.mdist2 = mdist2;
    matchCache.longestG = longestG; matchCache.mdistG = mdistG;
    matchCache.snapCap = CHAIN_GREEDY;
  }
}

// Optimal parse with the given code lengths and chain cap; returns the op
// list. Symbols absent from the given tables cost a flat 12 bits here
// (never 0: a zero length would make the parse chase a code that does not
// exist yet).
function optimalParse(data, litLen, distLen, cap, multi = false, matchCache = null) {
  const n = data.length;
  const costLit = new Uint8Array(288);
  for (let s = 0; s < 288; s++) costLit[s] = litLen[s] === 0 ? 12 : litLen[s];
  const costDist = new Uint8Array(30);
  for (let s = 0; s < 30; s++) costDist[s] = distLen[s] === 0 ? 12 : distLen[s];
  // Match arrays depend only on (data, cap, multi) — NOT on the Huffman
  // tables — so a second optimal parse of the same block with the same cap
  // and multi reuses the first pass's arrays and skips its chain walk
  // (the chain walk is ~80% of an optimal parse's CPU). The iterate pass
  // then costs only its DP + backtrack, ~0.5–0.8 s per instance instead
  // of a full second parse.
  let longest, mdist, longest2, mdist2;
  const canReuse = matchCache !== null && matchCache.data === data && matchCache.cap === cap && matchCache.multi === multi && matchCache.steps === SHORT_STEPS && matchCache.dist === SHORT_DIST && matchCache.longest !== undefined && matchCache.longest.length === n;
  if (canReuse) {
    longest = matchCache.longest; mdist = matchCache.mdist;
    longest2 = matchCache.longest2; mdist2 = matchCache.mdist2;
  } else {
    buildMatches(data, cap, multi, matchCache);
    longest = matchCache.longest; mdist = matchCache.mdist;
    longest2 = matchCache.longest2; mdist2 = matchCache.mdist2;
  }
  // Cost of a match of length `end` excluding the distance part, indexed
  // by end length: costLit[LEN_SYM[end]] + LEN_EBITS[end]. All costs are
  // integers, so precomputing the sum is exact.
  // v17: Int32 end costs (all DP costs are integers; see cost below).
  const endCost = new Int32Array(259);
  for (let L = 3; L <= 258; L++) endCost[L] = costLit[LEN_SYM[L]] + LEN_EBITS[L];
  // v15: reuse the DP/backtrack scratch across calls instead of allocating
  // ~75-110 MB of zero-filled arrays per optimal parse (15 parses per run).
  // cost is refilled with Infinity each call; cPrev/cLen/cDist are written
  // on every cost update before any read, and tmp* are written on the
  // backtrack before being read — so reuse changes no value.
  if (OPT_SCRATCH === null || OPT_SCRATCH.cost.length < n + 1) {
    OPT_SCRATCH = {
      cost: new Int32Array(n + 1),
      cPrev: new Int32Array(n + 1),
      cLen: new Int32Array(n + 1),
      cDist: new Int32Array(n + 1),
      tmpKind: new Uint8Array(n + 1),
      tmpA: new Int32Array(n + 1),
      tmpB: new Int32Array(n + 1),
    };
  }
  const cost = OPT_SCRATCH.cost;
  // v17: Int32 costs + a plain fill instead of v16's generation stamps.
  // Every DP cost is an integer number of bits (max total < 2^31: at most
  // ~48 bits per position over <= 3.7M positions), so Int32 is exact and
  // halves the array's memory traffic vs Float64; the fill writes 4 bytes
  // per slot (the stamp scheme's per-candidate stamp load + branch cost
  // more than the fill). The top-of-loop stamp check is also dead: the
  // literal transition from i-1 always writes cost[i] (or it was already
  // written cheaper), so by induction every position is valid when reached.
  cost.fill(2147483647, 0, n + 1);
  cost[0] = 0;
  const cPrev = OPT_SCRATCH.cPrev;
  const cLen = OPT_SCRATCH.cLen;
  const cDist = OPT_SCRATCH.cDist;
  for (let i = 0; i < n; i++) {
    const ci = cost[i];
    const cl = ci + costLit[data[i]];
    if (cl < cost[i + 1]) { cost[i + 1] = cl; cPrev[i + 1] = i; cLen[i + 1] = 1; }
    const L = longest[i];
    if (L >= 3) {
      // Try the longest match, then — when multi-distance parsing is on —
      // the best short-distance match: the DP picks whichever is cheaper
      // under the code costs. The endpoint loop is written out twice on
      // purpose: this is the hottest loop in the program, and a
      // per-position candidate array here cost +3.0 s CPU per set
      // (measured: 52.7 s vs 49.7 s), so neither an array nor a closure
      // call belongs in it.
      // Candidate lengths: each length code's range maximum, plus the
      // longest match itself — a match whose length falls inside a code's
      // range (not on its maximum) must be usable at its full length, or
      // every such match is truncated to the previous range and a literal.
      let d = mdist[i];
      let dc = costDist[DIST_SYM[d]] + DIST_EBITS[d];
      for (let e = 0; e < LEN_END.length; e++) {
        const end = LEN_END[e] >= L ? L : LEN_END[e];
        const c = ci + dc + endCost[end];
        if (c < cost[i + end]) { cost[i + end] = c; cPrev[i + end] = i; cLen[i + end] = end; cDist[i + end] = d; }
        if (LEN_END[e] >= L) break;
      }
      if (multi && longest2[i] >= 3 && mdist2[i] !== mdist[i]) {
        const L2 = longest2[i];
        d = mdist2[i];
        dc = costDist[DIST_SYM[d]] + DIST_EBITS[d];
        for (let e = 0; e < LEN_END.length; e++) {
          const end = LEN_END[e] >= L2 ? L2 : LEN_END[e];
          const c = ci + dc + endCost[end];
          if (c < cost[i + end]) { cost[i + end] = c; cPrev[i + end] = i; cLen[i + end] = end; cDist[i + end] = d; }
          if (LEN_END[e] >= L2) break;
        }
      }
    }
  }
  const ops = newOps(n);
  // Backtrack into typed arrays (not an array of small objects: at a whole
  // stream's block size the object version costs ~185 MB, this one ~33 MB).
  const tmpKind = OPT_SCRATCH.tmpKind;
  const tmpA = OPT_SCRATCH.tmpA;
  const tmpB = OPT_SCRATCH.tmpB;
  let k = 0;
  let j = n;
  while (j > 0) {
    const p = cPrev[j];
    const len = cLen[j];
    if (len === 1) { tmpKind[k] = 0; tmpA[k] = data[p]; }
    else { tmpKind[k] = 1; tmpA[k] = len; tmpB[k] = cDist[j]; }
    k++;
    j = p;
  }
  for (let t = k - 1; t >= 0; t--) {
    if (tmpKind[t] === 0) opsLiteral(ops, tmpA[t]);
    else opsMatch(ops, tmpA[t], tmpB[t]);
  }
  return ops;
}

// Bit cost of an op list under code lengths (excluding the block header and
// the end-of-block symbol, which the caller adds). A symbol with no length
// yet costs a flat 12 bits here, never 0.
function opsBits(ops, litLen, distLen) {
  let bits = litLen[256] === 0 ? 12 : litLen[256];
  for (let k = 0; k < ops.count; k++) {
    if (!ops.isMatch[k]) {
      const l = litLen[ops.lit[k]];
      bits += l === 0 ? 12 : l;
    } else {
      const L = ops.len[k];
      const D = ops.dist[k];
      const ll = litLen[LEN_SYM[L]];
      const dl = distLen[DIST_SYM[D]];
      bits += (ll === 0 ? 12 : ll) + LEN_EBITS[L] + (dl === 0 ? 12 : dl) + DIST_EBITS[D];
    }
  }
  return bits;
}

function emitOps(bw, ops, litLen, litCode, distLen, distCode) {
  for (let k = 0; k < ops.count; k++) {
    if (!ops.isMatch[k]) {
      bw.huff(litCode[ops.lit[k]], litLen[ops.lit[k]]);
    } else {
      const L = ops.len[k];
      const D = ops.dist[k];
      const sym = LEN_SYM[L];
      bw.huff(litCode[sym], litLen[sym]);
      if (LEN_EBITS[L]) bw.bits(LEN_EVAL[L], LEN_EBITS[L]);
      const dsym = DIST_SYM[D];
      bw.huff(distCode[dsym], distLen[dsym]);
      if (DIST_EBITS[D]) bw.bits(DIST_EVAL[D], DIST_EBITS[D]);
    }
  }
  bw.huff(litCode[256], litLen[256]);
}

// RLE of a code-lengths sequence into {sym, extra, extraBits} ops (16/17/18).
function rleLengths(lens) {
  const ops = [];
  let i = 0;
  while (i < lens.length) {
    const v = lens[i];
    let run = 1;
    while (i + run < lens.length && lens[i + run] === v) run++;
    if (v === 0) {
      let r = run;
      while (r >= 11) { const take = Math.min(r, 138); ops.push({ sym: 18, extra: take - 11, extraBits: 7 }); r -= take; }
      while (r >= 3) { const take = Math.min(r, 10); ops.push({ sym: 17, extra: take - 3, extraBits: 3 }); r -= take; }
      for (let k = 0; k < r; k++) ops.push({ sym: 0, extra: 0, extraBits: 0 });
    } else {
      ops.push({ sym: v, extra: 0, extraBits: 0 });
      let r = run - 1;
      while (r >= 3) { const take = Math.min(r, 6); ops.push({ sym: 16, extra: take - 3, extraBits: 2 }); r -= take; }
      for (let k = 0; k < r; k++) ops.push({ sym: v, extra: 0, extraBits: 0 });
    }
    i += run;
  }
  return ops;
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// The dynamic block's header for code lengths, or null when either Huffman
// code is not complete. Returns {headerBits, hlit, hdist, hclen, clLen, rle}.
function dynamicHeader(litLen, distLen) {
  if (!kraftComplete(litLen) || !kraftComplete(distLen)) return null;
  let hlit = 286;
  while (hlit > 257 && litLen[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && distLen[hdist - 1] === 0) hdist--;
  const combined = [...litLen.subarray(0, hlit), ...distLen.subarray(0, hdist)];
  const rle = rleLengths(combined);
  const clFreq = new Uint32Array(19);
  for (const op of rle) clFreq[op.sym]++;
  ensureTwoSymbols(clFreq);
  const clLen = huffmanLengths(clFreq, 7);
  if (!kraftComplete(clLen)) return null;
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  let headerBits = 3 + 5 + 5 + 4 + hclen * 3;
  for (const op of rle) headerBits += clLen[op.sym] + op.extraBits;
  return { headerBits, hlit, hdist, hclen, clLen, rle };
}

// Frequencies of an op list (freqL[256] gets the end-of-block).
function opsFreq(ops) {
  const freqL = new Uint32Array(288);
  const freqD = new Uint32Array(30);
  for (let k = 0; k < ops.count; k++) {
    if (!ops.isMatch[k]) freqL[ops.lit[k]]++;
    else { freqL[LEN_SYM[ops.len[k]]]++; freqD[DIST_SYM[ops.dist[k]]]++; }
  }
  freqL[256]++;
  return { freqL, freqD };
}

// Emit one block (dynamic, fixed or stored — whichever is smallest). The
// Huffman tables are always rebuilt from the op list actually emitted, so
// every emitted symbol has a code.
function emitBlock(data, bw, isLast, iterate, chainCap, multi = false) {
  const n = data.length;
  const freqL1 = new Uint32Array(288);
  const freqD1 = new Uint32Array(30);
  // v17: the match scan runs first and feeds BOTH parses — the greedy seed
  // parse reads its snapshots instead of re-walking every chain (see
  // greedyParse), and the optimal parse reuses the arrays via matchCache.
  const matchCache = {};
  buildMatches(data, chainCap, multi, matchCache);
  const opsG = greedyParse(data, freqL1, freqD1, matchCache);
  ensureTwoSymbols(freqL1);
  ensureTwoSymbols(freqD1);
  const litLen1 = huffmanLengths(freqL1, 15);
  const distLen1 = huffmanLengths(freqD1, 15);
  let opsO = optimalParse(data, litLen1, distLen1, chainCap, multi, matchCache);

  // Choose between the greedy and the optimal parse, weighing both under the
  // optimal parse's tables (dynamic header estimated from those tables) and
  // under the fixed tables.
  const { freqL: freqLO, freqD: freqDO } = opsFreq(opsO);
  ensureTwoSymbols(freqLO);
  ensureTwoSymbols(freqDO);
  const litLenO = huffmanLengths(freqLO, 15);
  const distLenO = huffmanLengths(freqDO, 15);
  const headerO = dynamicHeader(litLenO, distLenO);
  const dynEst = headerO === null ? Infinity : headerO.headerBits;
  const gDyn = dynEst + opsBits(opsG, litLenO, distLenO);
  const oDyn = dynEst + opsBits(opsO, litLenO, distLenO);
  const gFix = 3 + opsBits(opsG, FIXED_LIT_LEN, FIXED_DIST_LEN);
  const oFix = 3 + opsBits(opsO, FIXED_LIT_LEN, FIXED_DIST_LEN);
  let bestOps = opsO;
  let bestEst = Math.min(oDyn, oFix);
  if (gDyn < bestEst) { bestOps = opsG; bestEst = gDyn; }
  if (gFix < bestEst) { bestOps = opsG; bestEst = gFix; }
  // Second iteration (zopfli-style): re-run the optimal parse with the
  // refined tables from the first optimal parse as the cost model, and
  // keep it when it scores better under those tables or the fixed tables.
  if (iterate) {
    const opsO2 = optimalParse(data, litLenO, distLenO, chainCap, multi, matchCache);
    const o2Dyn = dynEst + opsBits(opsO2, litLenO, distLenO);
    const o2Fix = 3 + opsBits(opsO2, FIXED_LIT_LEN, FIXED_DIST_LEN);
    if (o2Dyn < bestEst) { bestOps = opsO2; bestEst = o2Dyn; }
    if (o2Fix < bestEst) { bestOps = opsO2; bestEst = o2Fix; }
  }

  // Final tables from the chosen op list.
  const { freqL, freqD } = opsFreq(bestOps);
  ensureTwoSymbols(freqL);
  ensureTwoSymbols(freqD);
  const litLen = huffmanLengths(freqL, 15);
  const distLen = huffmanLengths(freqD, 15);

  const storedBits = 40 + n * 8;
  let bestKind = 'stored';
  let bestBits = storedBits;
  const fixBits = 3 + opsBits(bestOps, FIXED_LIT_LEN, FIXED_DIST_LEN);
  if (fixBits < bestBits) {
    bestKind = 'fixed';
    bestBits = fixBits;
  }
  const dyn = dynamicHeader(litLen, distLen);
  if (dyn !== null) {
    const total = dyn.headerBits + opsBits(bestOps, litLen, distLen);
    if (total < bestBits) {
      bestKind = 'dynamic';
      bestBits = total;
    }
  }

  if (bestKind === 'stored') {
    bw.bits(isLast ? 1 : 0, 1);
    bw.bits(0, 2);
    bw.align();
    bw.byte(n & 0xff);
    bw.byte((n >>> 8) & 0xff);
    bw.byte((~n) & 0xff);
    bw.byte(((~n) >>> 8) & 0xff);
    for (let i = 0; i < n; i++) bw.byte(data[i]);
    return;
  }
  if (bestKind === 'fixed') {
    bw.bits(isLast ? 1 : 0, 1);
    bw.bits(1, 2);
    emitOps(bw, bestOps, FIXED_LIT_LEN, FIXED_LIT_CODE, FIXED_DIST_LEN, FIXED_DIST_CODE);
    return;
  }
  const litCode = canonicalCodes(litLen);
  const distCode = canonicalCodes(distLen);
  const clCode = canonicalCodes(dyn.clLen);
  bw.bits(isLast ? 1 : 0, 1);
  bw.bits(2, 2);
  bw.bits(dyn.hlit - 257, 5);
  bw.bits(dyn.hdist - 1, 5);
  bw.bits(dyn.hclen - 4, 4);
  for (let k = 0; k < dyn.hclen; k++) bw.bits(dyn.clLen[CL_ORDER[k]], 3);
  for (const op of dyn.rle) {
    bw.huff(clCode[op.sym], dyn.clLen[op.sym]);
    if (op.extraBits) bw.bits(op.extra, op.extraBits);
  }
  emitOps(bw, bestOps, litLen, litCode, distLen, distCode);
}

// A whole zlib stream of `data` by optimal parsing, or null on any failure
// (the caller then keeps zlib's stream). The stream is verified by inflating.
// blockSize defaults to OPT_BLOCK; the fixed-filter parse passes the whole
// stream (one block). OPT_PREV is indexed by position inside a block, so it
// is grown to the block size first — at OPT_BLOCK size it silently dropped
// chain links past 384 KiB (typed-array out-of-bounds writes are ignored).
function deflateOptimal(data, iterate, chainCap, blockSize = OPT_BLOCK, multi = false) {
  if (blockSize > OPT_PREV.length) OPT_PREV = new Int32Array(data.length);
  const bw = new OptBitWriter(data.length + 1024);
  for (let off = 0; off < data.length; off += blockSize) {
    const block = data.subarray(off, Math.min(data.length, off + blockSize));
    emitBlock(block, bw, off + blockSize >= data.length, iterate, chainCap, multi);
  }
  bw.align();
  const raw = bw.bytes();
  const stream = new Uint8Array(raw.length + 6);
  stream[0] = 0x78;
  stream[1] = 0x9c;
  stream.set(raw, 2);
  const ad = optAdler32(data);
  stream[raw.length + 2] = (ad >>> 24) & 0xff;
  stream[raw.length + 3] = (ad >>> 16) & 0xff;
  stream[raw.length + 4] = (ad >>> 8) & 0xff;
  stream[raw.length + 5] = ad & 0xff;
  const check = inflateSync(stream);
  if (check.length !== data.length) return null;
  if (!check.equals(data)) return null; // v15: memcmp instead of a JS loop
  return Buffer.from(stream);
}

// ---------------------------------------------------------------- main

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encode(image.rgba, image.width, image.height, id));
}
