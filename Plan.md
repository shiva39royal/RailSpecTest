# Signal, Aspect & Exit-Aspect Extraction Audit and Remediation Plan

This document details every missing signal, wrong aspect, and routing/classification gap identified by comparing the three original layouts against their tool-generated Table of Control PDFs (focusing on columns up to **Requires Aspects of Exit Signal**), along with a concrete implementation plan to achieve 100% recall and accuracy across both DWG and PDF layouts.

---

## 1. Summary of Root Causes Found

| Layout Pair | Key Issues Observed in Generated TOC PDF | Root Causes in Extraction Pipeline |
| :--- | :--- | :--- |
| [0_RFIDtag_TIN_Layout_Model_Stations_AESPL_C.dwg](file:///c:/Users/user/Desktop/Work/railspectest/Reference/0_RFIDtag_TIN_Layout_Model_Stations_AESPL_C.dwg) → [Aespl.pdf](file:///c:/Users/user/Desktop/Work/railspectest/Reference/Aespl.pdf) | • `D01` (from `S09/D01`) typed as `Advanced Starter` instead of `Distant` (Row 17)<br>• Spurious `rev_co_1` Calling-On candidate queued on `S08` (`A` Auto marker) | • `classifySignalType()` propagates `ADVANCE STARTER` block hint to the `distant` half of a compound `/` post<br>• Stage 3B mistakes `(A)` semi-auto marker circles for missing Calling-On lamps |
| [GT_BT.pdf](file:///c:/Users/user/Desktop/Work/railspectest/Reference/GT_BT.pdf) / [GT-BT.dwg](file:///c:/Users/user/Desktop/Work/railspectest/Reference/GT-BT.dwg) → [G_tool.pdf](file:///c:/Users/user/Desktop/Work/railspectest/Reference/G_tool.pdf) | • Missing signals: `S2099` (`R-847`), `S2097` (`R-833` in DWG), `101D -> 101 ID` route<br>• Missing `Yellow` aspect on `S2109`, `S2107`, `101D` (only `Double Yellow` reported)<br>• `51D`, `S2090`, `S2088` missing chambers/aspects (`Exit = Nil`) | • Double-stroked diagonal Yellow symbols (`//` in 1 lamp) hit `diagPos >= 2` → `Double Yellow` without `Yellow`<br>• Dashed signal circles (`51D`, `S2099`, `S2097`, `S2090`, `S2088`) split into short arc polylines; DWG lacks dashed-circle reconstruction and Stage 1 rejects dashed chord strokes `< 0.55 * r`<br>• `101D` (`R-573`) inside red comm-box fails tag facing lock |
| [WP_BT.pdf](file:///c:/Users/user/Desktop/Work/railspectest/Reference/WP_BT.pdf) / [WP_BT.dwg](file:///c:/Users/user/Desktop/Work/railspectest/Reference/WP_BT.dwg) → [W_tool'.pdf](file:///c:/Users/user/Desktop/Work/railspectest/Reference/W_tool'.pdf) | • `WP_BT.pdf` extraction fails `pdfOcrWorker.py` at 240s timeout → `0 signals` fallback<br>• `WP_BT.dwg`: Missing `S08` (`R-031`), `SH56`, `S10` (`R-019`), `D12` (`R-161`), and all UP Loop / `S06->S10->D12` routes<br>• `D01` & `ID206` missing `Yellow`; `ID09` has `Blank` aspect (`Exit = Nil`); `S206` false JRI; `S05` typed `Advanced Starter` | • `titleBlockZones` spans full drawing width (`minX = -414` to `maxX = 876`, `maxY = 661`), erasing `S08` & `SH56`<br>• `noteBoxZones` swallows `S10`'s OCR label (`y = 676.4`) just below `UP MAIN`<br>• `D12` & `ID09` dashed arc segments (`r ~ 0.56`) not reconstructed in DWG<br>• Sequential `RapidOCR` in `pdfOcrWorker.py` exceeds 240s timeout |

---

## 2. Detailed Technical Gap Breakdown

### Gap 1 — Single Yellow Lamps Drawn with Double-Line CAD Strokes Misclassified as `Double Yellow` Only
- **Where:** [stage1Structure.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage1Structure.ts#L1051-L1070) and `extractAspectsFromChambers()` in [stage3Signals.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage3Signals.ts#L122-L153).
- **Evidence:** In `WP_BT` (`D01`, `ID206`) and `GT_BT` (`S2109`, `S2107`, `101D`), CAD blocks draw **each single Yellow chamber** with two close parallel diagonal lines (`//`, ~`0.26r–0.45r` apart), matching how Red (`||`) and Green (`=`) are double-stroked.
- **Bug:** While `horiz >= 2` maps to `Green` and `vert >= 2` maps to `Red`, `diagPos >= 2 || diagNeg >= 2` maps to `Double Yellow` **instead of** `Yellow`. Consequently:
  - A 2-aspect `Green / Yellow` signal (`ID206`) becomes `[Green, Double Yellow]` (impossible in Indian Railways signalling).
  - 3-aspect Distant (`D01`, `101D`) and 4-aspect (`S2109`, `S2107`) signals with two Yellow chambers become `[Green, Double Yellow]` / `[Green, Double Yellow, Red]` — completely dropping `Yellow`.
- **Fix:**
  1. Treat any stroked diagonal chamber (`horiz=0, vert=0, diagTotal >= 1`) as a **Yellow-family lamp** (keeping `Double-Diagonal` as a pattern note, or distinguishing true wide-spaced double-diagonal only as a fallback when needed).
  2. In `extractAspectsFromChambers()`, apply the universal Indian Railways signal invariant:
     - **1 yellow-family chamber** in a signal head → **`Yellow`** (never `Double Yellow` alone without `Yellow`).
     - **2+ yellow-family chambers** in a signal head → **both `Yellow` and `Double Yellow`**.

### Gap 2 — Non-Track Exclusion Zones (`titleBlockZones` / `noteBoxZones`) Swallowing Active Track Signals (`S08`, `SH56`, `S10`)
- **Where:** [stage1Structure.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage1Structure.ts#L574-L647).
- **Evidence:**
  - In `WP_BT.dwg`, `titleMarkers` matched `ALT.NO` in the bottom-left Revision History (`x = -234.8`) and `KAVACH` in the bottom-right Title Block (`x = 822.8`), then built one single bounding box from `minTMX - 180` (`-414`) to `activeMaxX` (`876.8`) up to `y = 661`. That full-width rectangle blacklisted `S08` (`16.2, 651.1`) and `SH56` (`28.0, 650.0`) on `UP LOOP`.
  - `noteBoxZones` extended `maxY` up to `t.y + 8 * scaleFactor` and `maxX` up to `t.x + 280 * scaleFactor`, only exempting points within `4 * scaleFactor` of a rail centerline. That swallowed the `"S10"` OCR label at `(-116.7, 676.4)` (`18` units below the `UP MAIN` rail at `y = 694.4`), even though `dwgRasterOcr.py` detected `"S10"` at `99.9%` confidence!
- **Fix:**
  1. **Cluster `titleMarkers` spatially by X-proximity** (e.g., left revision table vs right title block) instead of spanning one giant box across `activeMaxX`.
  2. **Clamp every `titleBlockZone` / `excludedTableBox` / `noteBoxZone` below active yard geometry:** Never allow a bottom non-track box to overlap any detected `trackRail`, `S`-role `rfidTag`, or `signalCluster` corridor (`gapY * 0.65` clearance below the lowest track rail / lowest `S`-tag).
  3. **Protect signal-head label search:** When matching a label around a verified signal cluster that is outside non-track zones, exempt text hits within the signal head's immediate label halo (`12 * localScale`) unless the text is a prose/revision sentence.

### Gap 3 — Dashed / Dotted Adjacent-Station Signals Missing Chambers or Aspect Strokes (`51D`, `S2099`, `S2097`, `S2090`, `S2088`, `D12`, `ID09`)
- **Where:** [stage1Structure.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage1Structure.ts#L654-L883), [stage1Structure.ts#L1014-L1023](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage1Structure.ts#L1014-L1023), and [pdfOcrWorker.py](file:///c:/Users/user/Desktop/Work/railspectest/server/pdfOcrWorker.py#L1272-L1375).
- **Evidence:**
  - In DWG (`GT-BT.dwg`, `WP_BT.dwg`), dashed circles (`51D`, `S2099`, `D12`, `ID09`) are exploded into 4–6 small arc polylines (`r ~ 0.52–0.66`), which `stage1Structure.ts` treats as small dots instead of reconstructing the `r ~ 1.7–1.9` dashed lamp circles.
  - In PDF (`GT_BT.pdf`, `WP_BT.pdf`), AutoCAD exports dashed circles and dashed aspect lines as unflagged short polyline arcs (`dashes: []`) and short dash chord segments (`len < 0.55 * c.r`), causing `51D` to get `0` circles (`Blank`) and `S2088`/`S2090` to miss dashed `/` and `|` aspect strokes.
- **Fix:**
  1. **Unified DWG + PDF dashed-circle reconstruction in `stage1Structure.ts`:** Group collinear/circular small arc/polyline clusters (`4+` short segments or small `r ~ 0.25–0.45 * medianLampR` arcs lying within an annulus around a shared center at `r ≈ medianLampR` ± 30%) into reconstructed `DOTED_SIGNAL` lamp circles—even when `dashes` metadata is stripped by PDF export.
  2. **Collinear dash-segment merging for aspect strokes (`L1014–L1023`):** Before testing `s.len >= c.r * 0.55`, merge/accumulate collinear short chord segments inside the same circle (`angleDiff <= 10°`, offset `<= 0.15 * c.r`) so a dashed `|`, `/`, or `-` aspect line counts cleanly as `Red`, `Yellow`, or `Green`.

### Gap 4 — `pdfOcrWorker.py` Timeout on Vector PDFs (`WP_BT.pdf` 240s Timeout → 0 Signals)
- **Where:** [pdfOcrWorker.py](file:///c:/Users/user/Desktop/Work/railspectest/server/pdfOcrWorker.py#L35-L55), [pdfOcrWorker.py#L796-L815](file:///c:/Users/user/Desktop/Work/railspectest/server/pdfOcrWorker.py#L796-L815).
- **Evidence:** `WP_BT.pdf` timed out at `240s` inside `pdfOcrWorker.py` (falling back to `pdfjs-dist` with `0` SHX OCR texts and `0` signals), because `pdfOcrWorker.py` still initializes a single global `RapidOCR(use_cls=False)` and runs all strip/crop OCR calls sequentially.
- **Fix:**
  1. Apply the same thread-local `RapidOCR(use_cls=False, intra_op_num_threads=2, inter_op_num_threads=1)` + `ThreadPoolExecutor` parallelization to `pdfOcrWorker.py` (and tighten strip/crop bounding boxes to active ink).
  2. Increase/log diagnostics cleanly so any worker fallback is immediately visible and never silently drops SHX OCR.

### Gap 5 — Signal Classification, Compound `/` Posts, Calling-On vs Auto `(A)` Markers & Exit-Aspect Matrix
- **Where:** [stage3Signals.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage3Signals.ts#L26-L64), [stage3Signals.ts#L1258-L1292](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage3Signals.ts#L1258-L1292), and [stage4Routing.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage4Routing.ts#L66-L172).
- **Evidence:**
  1. **`D01` on `S09/D01` (`AESPL_C`):** `classifySignalType()` inherits `blockSource` (`'Advance Starter cum Distant 4 Aspects'`), overriding `D01` to `Advanced Starter` instead of `Distant`.
  2. **`rev_co_1` on `S08` (`AESPL_C`):** A smaller `(A)` Automatic-marker circle on `S08` triggers `MISSING_CALLING_ON_LABEL`.
  3. **`101D` facing (`GT_BT`):** `R-573` inside a red dashed/solid communication rectangle fails S-tag matching / facing lock, causing `101D -> 101 ID` to be omitted from Table 1.
  4. **`S206` JRI false positive & `S05` classification (`WP_BT`):** `S206` (`206/D09`) got `Main Home with Junction Route Indicator` from non-JRI strokes; `S05` (`DOWN LOOP`) was promoted to `Advanced Starter` instead of `Loopline Starter` (`S05 -> S07`).
  5. **Exit-Aspect Pairing (`deriveDynamicAspectPairs`):** Needs strict aspect matrix handling for `Distant` / `Inner Distant` / `4-Aspect` / `3-Aspect` / `2-Aspect` / `Blank` signals once upstream aspects are 100% accurate.
- **Fix:**
  1. In `classifySignalType()`, ignore `ADVANCE STARTER` / `LSS` `blockSource` hints when `compoundRole === 'distant'` or the signal ID explicitly matches Distant/Inner Distant (`D<n>`, `ID<n>`, `<n>D`, `<n>ID`).
  2. In Stage 3B Calling-On arm detection (`L1258–L1292`), skip queuing `rev_co_*` when text `'A'` is centered inside/beside that smaller marker circle (`isAutoMarker`) or when `blockSource` contains `Auto` / `Semi Auto`.
  3. Improve RFID `S`-tag detection inside double/dashed red communication-boundary boxes (`R-573`, `R-679`, `R-368`, `R-161`, `R-847`, `R-833`, `R-828`, `R-838`) so border/distant signals always lock to their `S` foot tag and rail direction.
  4. Tighten JRI rim-leg detection in `stage1Structure.ts` (require symmetric/converging `<` or `>` branch legs rather than `(G)`/`(P)` marker circles or post stem intersections) and refine `Loopline Starter` vs `Advanced Starter` in Stage 4.

### Gap 6 — Universal Zero-Miss Safety Net (S-Tag & Unmatched Signal Audit Guard)
- **Where:** [stage3Signals.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage3Signals.ts) & [stage4Routing.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage4Routing.ts).
- **Principle:** On any KAVACH layout, every running signal corresponds to either a multi-lamp cluster or a Signal-Foot (`S`) RFID tag (excluding Buffer/Stop Boards `BS`/`SB`/`STOP` and Shunts).
- **Fix:**
  1. After Pass 1 + Pass 2/3 OCR, cross-check every unmatched `S`-role RFID tag that has nearby lamp circles (or dashed arc fragments) and is not a `BS`/`SB`/`STOP` board: trigger a targeted local OCR crop centered on that `S`-tag's signal head if not already covered by `reviewCandidates`.
  2. Emit explicit validation warnings in `validationIssues` whenever any non-stop-board `S`-role tag or multi-lamp signal head remains unlabeled or has `Blank` aspects, so silent signal drops can never go unnoticed.

---

## 3. Proposed Implementation Sequence

1. **Step 1 — Fix Aspect Stroke & Dashed-Circle Geometry ([stage1Structure.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage1Structure.ts), [stage3Signals.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage3Signals.ts)):**
   - Fix double-stroked single Yellow (`diagPos >= 2`) vs true 2-chamber `Double Yellow` logic.
   - Add collinear dash-stroke merging inside lamp circles and unified DWG+PDF dashed-circle reconstruction (`51D`, `S2099`, `S2097`, `S2090`, `S2088`, `D12`, `ID09`).
   - Fix `titleBlockZones` / `noteBoxZones` X-splitting and track-corridor protection so `S08`, `SH56`, and `S10` are never erased.
2. **Step 2 — Parallelize `pdfOcrWorker.py` ([pdfOcrWorker.py](file:///c:/Users/user/Desktop/Work/railspectest/server/pdfOcrWorker.py)):**
   - Add thread-local `RapidOCR` + `ThreadPoolExecutor` so `WP_BT.pdf` and `GT_BT.pdf` complete well under 60s without timeout.
3. **Step 3 — Fix Signal Classification, Calling-On `(A)` Filtering, `S`-Tag Fallback & Exit-Aspect Matrix ([stage3Signals.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage3Signals.ts), [stage4Routing.ts](file:///c:/Users/user/Desktop/Work/railspectest/server/extractor/stage4Routing.ts)):**
   - Fix `D01` on `S09/D01`, `(A)` marker exclusion, `S206` JRI false positive, `S05` Starter type, `101D` `S`-tag facing, and unmatched `S`-tag targeted OCR/audit warnings.
4. **Step 4 — Automated Regression Verification Across All 6 Reference Files:**
   - Build a regression verification script checking **100% signal inventory, Signal Type, Entry Aspects, and Requires Aspects of Exit Signal** on:
     - `0_RFIDtag_TIN_Layout_Model_Stations_AESPL_C.dwg`
     - `GT_BT.pdf` and `GT-BT.dwg`
     - `WP_BT.pdf` and `WP_BT.dwg`
   - Run `npm.cmd run lint`, `npm.cmd run build:server`, and verify end-to-end Table 1 output.
