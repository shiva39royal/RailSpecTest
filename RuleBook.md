# Signal Identification Rulebook (DWG & PDF)

This rulebook lists the exact **Signal Rules** in simple everyday English. Every rule applies to **Signals only** across both **DWG** and **PDF** drawings.

---

### Rule 1: Signals Must Have Recognizable Signal Shapes
- **Main Signals** must be drawn using one of these lamp shapes:
  - **Round circles** or rounded rings.
  - **6-to-12-sided octagons** (drawn either as one closed shape or connected short lines).
  - **One long stretched bar** (if multiple lamps are drawn joined together as one bar, the system splits it evenly into **2 to 6** lamp circles).
  - **Dark hollow rings** (on scanned picture PDFs).
  - **Dashed circles** (in PDFs, small dash pieces close together are joined into **1 to 6** dashed lamps to identify neighboring station signals).
- Overlapping circles sitting at the same spot are merged into one lamp.

---

### Rule 2: Signal Lamps Must Have Aspect Lines Inside (Light Colors)
The short lines drawn inside each lamp circle decide the light color (aspect):
- **Horizontal line** (`—`) inside the circle → **Green**
- **Vertical line** (`|`) inside the circle → **Red**
- **Two or more parallel slanted lines** (`//` or `\\`) → **Double Yellow**
- **One slanted line or cross** (`/`, `\`, ) → **Yellow**


---

### Rule 3: Signal Lamps Must Match Standard Size & Group Together
- **Standard Lamp Size**: The system checks neat rows of matching lamps on the drawing to learn the normal lamp size.
- **Size Filter**: Any circle much smaller than half that size, or much larger than roughly one-and-three-quarter times that size, is ignored as a main signal lamp.
- **Grouping Into One Signal Head**: **1 to 6** matching lamps lined up side by side (or stacked up and down) are grouped together as one **Signal Head**.
- **Signal Post Stem**: A short vertical line next to the lamps is noted as the signal post so the system knows where the signal stands.

---

### Rule 4: Shunt Signals Have Quarter-Dome Shapes With Tiny Dots
- Very tiny circles (much smaller than main signal lamps) are treated as **miniature/shunt dots**.
- When **1 to 4** tiny dots sit inside a **quarter-circle wedge** or an **L-shaped corner**, that symbol is identified as a **Shunt Signal**.
- Shunt symbols are always kept separate from main signal heads so they are never mixed up.

---

### Rule 5: How Signal Labels Are Read (DWG vs PDF)
- **In DWG Drawings**:
  1. First reads all shapes and typed text stored inside the CAD file.
  2. If too little text is found, fewer than 8 signals are found, points/track circuits are missing, or any signal head has no name, it takes zoomed-in pictures of the drawing (hiding long straight track lines) and checks all **4 sides (above, below, left, right)** around each unlabeled signal head.
  3. If any signal still has no name (up to 90 targets), it zooms tightly right above and below the signal and pieces character strokes together into words.
- **In PDF Drawings**:
  1. If a long strip PDF is saved sideways, it rotates it upright automatically so text reads normally left to right.
  2. Reads selectable text, shapes, and dashed circles directly (or spots hollow rings and zooms in on scanned picture PDFs). If the page has almost no selectable text or incomplete track labels, it scans the full sheet in strips (and uses a backup text reader if needed).
  3. For any signal still missing a name, it zooms tightly into **4 boxes (above, below, left, right)** around that signal and erases horizontal track lines passing through the letters.

---

### Rule 6: Signal Text Cleanup & How Brackets `(1)` / `(2)` Behave
- **Automatic Spelling Fixes (When Reading From Pictures)**:
  - `$` at the start is fixed to `S` (example: `$01` → `S01`).
  - `1D` at the start or end is fixed to `ID` (Inner Distant).
  - `O` or `Q` right after signal letters (`S`, `SH`, `GS`, `IB`, `ID`, `C`, `D`) is fixed to zero `0` (example: `SO3` → `S03`).
  - `/10` at the end of a combined signal is fixed to `/ID` (and trailing `0` after `/` becomes `D`).
  - Blurry, low-confidence short readings from images are dropped.
- **Joining Split Names**:
  - Signal names split across two pieces (like `S` + `04`, `101` + `ID`, `201` + `ID02`) are joined back into one name (`S04`, `101 ID`, `201/ID02`).
- **Brackets Like `(1)` and `(2)` (Example: `2119(1)`)**:
  - **In PDF full-page image scans**: Any `)` at the very end of a scanned word is trimmed off during cleanup, turning `2119(1)` into `2119(1`, which fails to match unless typed text is present or the close-up Round 3 PDF scan recovers it.
  - **In DWG drawings with line-drawn text**: Round 2's close-up word scanner only allows letters, numbers, `/`, and `-` (no brackets `(` or `)`), so `2119(1)` gets read without brackets (like `21191`) or cut off; Round 3's stroke scanner can also miss brackets if stroke size or spacing does not match tightly.

---

### Rule 7: Accepted Signal Name Formats
A label is only accepted as a Signal if it matches one of these valid formats:

1. **Combined Two-Signal Post (`/` format)**
   - Names like `101/ID`, `S101/ID02`, `201/D`, or `S1/C1` are split into **two** signals on the same post: the left part as the **Main Signal** (`S101`) and the right part as the **Distant / Inner Distant / Calling-On Signal** (`101 ID` or `ID02`).
2. **Standard Letter Prefixes (`S`, `SH`, `GS`, `C`, `IB`, `ID`, `D`, `SIG`, `HOME`, `STARTER`)**
   - Followed by 1 to 4 digits and optional endings (`ID`, `D`, `A`, `B`, `C`, `S`, `CO`, or `N` on a signal head; `D` + `A` is not allowed).
   - `S`-numbers above `499` need a lamp head or circle right nearby; other letter prefixes above `499` are rejected.
3. **Number + Signal Ending**
   - 1 to 3 digits followed by `ID`, `D`, `A`, `S`, or `CO` (examples: `105 ID`, `12D`, `42A`). Scanned numbers ending in `S` need a real circle nearby unless attached to a signal head.
4. **4-Digit Automatic Block Signals (Including `(1)` or `(2)`)**
   - Numbers from `1000` to `9999` (with optional `(1)` or `(2)`, such as `2109`, `2119(1)`).
   - **Must sit right next to a detected Signal Head** (never accepted from floating text alone). Once matched, `S` is added in front (`S2109`, `S2119(1)`).
5. **Plain Numbers (`1` to `499`)**
   - Only accepted when backed by a signal circle/head (or aligned on a track with a signal-foot tag, stem, or Calling-On anchor on pure image sheets).
   - Numbers above `99` require a matching signal head; numbers near turnouts require strong proof (2+ lamps, a Signal-Foot RFID tag, or a matching Calling-On label like `101A`).
   - Gets `S` placed in front automatically (and zero-padded like `S01` if the station uses zero-padded signal names).
6. **Stacked or Spaced `S` Labels**
   - Extra trailing digits like `S01 3` keep only `S01`; spaced `S 04` becomes `S04`.

---

### Rule 8: What Is Never Counted as a Signal (Exclusions)
- **Non-Track Zones**: Anything inside title blocks, signature strips ("Prepared By", "Checked By", "Approved By", "Drg. No.", "Sign.", "Name."), legend boxes, notes, or revision/allotment tables (unless sitting right on an active track line).
- **Drawing Codes & Stop Boards**: Numbers near drawing/file codes (`IPU.`, `ALT-`, `DRG.NO`, `FILE.NO`) or right beside a `STOP` board / buffer stop.
- **Sentences & General Words**: Multi-word notes and keywords like `UP`, `DN`, `DOWN`, `KM`, `CH`, `REV`, `ALT`, `FM`, `BSLB`, `GATE`, `LINE`, `LOOP`, `STATION`, `RFID`, `TIN`, `DRG`, `PLAN`, `SCALE`, `DATE`, `STOP`.
- **Kilometer Numbers**: Plain numbers matching a nearby track distance label (like `251` next to `251.500`), unless clearly typed as `S251` or `SH251`.
- **Other Railway Equipment**: Labels already claimed as RFID tags, TINs, Track Circuits, Detection Points, Gates, Fouling Marks, BSLBs, or Points.
  - *Signal Protection*: 3- and 4-digit numbers right next to a 2+ lamp head cannot be stolen as RFID tags, and labels near signal heads, shunt domes, signal-foot tags, or Calling-On labels (`101A`) cannot be stolen as Points.
- **Single Octagon Next to an RFID Tag**: A lone 1-lamp octagon right next to an RFID tag is skipped so an RFID symbol is never mistaken for a signal.
- **Invalid Shapes/Text**: Decimals (`254.120`), 5+ digit numbers, text longer than 18 characters, and 4-digit numbers with no visual signal head nearby.

---

### Rule 9: How Signals Are Matched & Connected
1. **Shunt Signals First**: Each Shunt Quarter-Dome searches closely around itself for `SH` (or a nearby 1–2 digit number not closer to a main signal head). Unmatched tiny dot groups and remaining `SH` labels along tracks/stems/tags are also collected.
2. **Main Signals (Largest Heads First)**: 4-lamp heads are matched first, then 3-lamp, then 2-lamp, then 1-lamp circles.
   - Looks nearby (tighter up and down so labels on parallel tracks above or below are not stolen) and prefers closer labels, fuller formats (`/` first, then clear letters, then 4-digit numbers), and higher scan confidence.
   - Keeps one **Main Signal** and, if present on the same post, one **Calling-On Signal** (`C1`, `101A`, or `(C)` mark beside a tiny dot).
   - If a 2+ lamp head has no main name, it checks if a Calling-On label (`101A`) can supply `S101` (with foot tag, track line, or 3+ lamp proof); otherwise it sends that head for close-up image scanning.
   - No duplicate main signals are allowed (dashed neighboring-station signals are tracked separately).
3. **Leftover Signal Text Check**: Any leftover signal text near a Shunt symbol cannot become a running signal unless a real 2+ lamp head sits there. Other leftover text still needs nearby lamp circle, stem, or Signal-Foot tag proof.
4. **Facing Direction (`Normal` vs `Reverse`) & Track Alignment**:
   - Facing direction is decided from how the lamps overhang relative to the signal post stem, Shunt Quarter-Dome, or Calling-On lamp, then checked across all signals on that same track line.
   - Each signal links to its nearest matching **Signal-Foot (`S`) RFID tag** facing the same way (and same solid/dashed style) and aligns onto that tag's track line. Co-located Shunts and Calling-On signals copy the Main signal's track line and facing direction.
   - If a dashed neighboring-station signal shares the exact same name as a main-station signal (like `S01`), its neighboring station tag is added in brackets (such as `S01 (Adj)`).

---

### Rule 10: How Every Signal Is Classified (Exact Priority Order)
Every identified signal gets its **Signal Type** and **Section Type** in this strict order:

1. **Shunt** (`Station Section`) — Name starts with `SH`, or comes from a Shunt Quarter-Dome *(kept out of the main Entry/Exit Signal route table)*.
2. **Inner Distant** (`Absolute Block`) — Name ends with `ID` (including `/ID...`), or starts with `ID` + numbers *(always checked before `D`)*.
3. **Distant** (`Absolute Block`) — Name ends with `D` (not `ID`, including `/D...`), or starts with `D` + numbers (not `DP`).
4. **Calling-on** (`Station Section`) — Name ends with `A` or starts with `C` + numbers.
5. **Starter / Adv Starter** (`Station Section`) — Any remaining signal on a **Loop line** (marked **Adv Starter** when indicated as Advance Starter / Last Stop Signal).
6. **Home Signal** (`Station Section`) — Any remaining signal on a **Main line**.

Finally, only signals confirmed by these rules are allowed in the Entry/Exit Signal routing table.
