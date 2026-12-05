# **Signal Identification Rulebook (DWG & PDF)**

**Implemented Rules:**

### **Rule 1: Signals Must Have Recognizable Signal Shapes**

* **Main Signals** must be drawn using one of these lamp shapes:

  * **Round circles** or rounded rings.

  * **6-to-12-sided octagons** (drawn either as one closed shape or connected short lines).

  * **One long stretched bar** (if multiple lamps are drawn joined together as one bar, the system splits it evenly into **2 to 6** lamp circles).

  * **Dark hollow rings** (on scanned picture PDFs).

  * **Dashed circles** (in PDFs, small dash pieces close together are joined into **1 to 6** dashed lamps to identify neighboring station signals).

* Overlapping circles sitting at the same spot are merged into one lamp.

 

### **Rule 2: Signal Lamps Must Have Aspect Lines Inside (Light Colors)**

The short lines drawn inside each lamp circle decide the light color (aspect):

* **Horizontal line** (—) inside the circle → **Green**

* **Vertical line** (\|) inside the circle → **Red**

* **Two or more parallel slanted lines** (// or \\\\) → **Double Yellow**

* **One slanted line or cross** (/, \\, ) → **Yellow**

 

### **Rule 3: Signal Lamps Must Match Standard Size & Group Together**

* **Standard Lamp Size**: The system checks neat rows of matching lamps on the drawing to learn the normal lamp size.

* **Size Filter**: Any circle much smaller than half that size, or much larger than roughly one-and-three-quarter times that size, is ignored as a main signal lamp.

* **Grouping Into One Signal Head**: **1 to 6** matching lamps lined up side by side (or stacked up and down) are grouped together as one **Signal Head**.

* **Signal Post Stem**: A short vertical line next to the lamps is noted as the signal post so the system knows where the signal stands.

### **Rule 4: Shunt Signals Have Quarter-Dome Shapes With Tiny Dots**

* Very tiny circles (much smaller than main signal lamps) are treated as **miniature/shunt dots**.

* When **1 to 4** tiny dots sit inside a **quarter-circle wedge** or an **L-shaped corner**, that symbol is identified as a **Shunt Signal**.

* Shunt symbols are always kept separate from main signal heads so they are never mixed up.

 **Need to Work on:**

### **Rule 5: Signal Text Cleanup & How Brackets (1) / (2) Behave**

* **Automatic Spelling Fixes (When Reading From Pictures)**:

  * \$ at the start is fixed to S (example: \$01 → S01).

  * 1D at the start or end is fixed to ID (Inner Distant).

  * O or Q right after signal letters (S, SH, GS, IB, ID, C, D) is fixed to zero 0 (example: SO3 → S03).

  * /10 at the end of a combined signal is fixed to /ID (and trailing 0 after / becomes D).

  * Blurry, low-confidence short readings from images are dropped.

* **Joining Split Names**:

  * Signal names split across two pieces (like S \+ 04, 101 \+ ID, 201 \+ ID02) are joined back into one name (S04, 101 ID, 201/ID02).

* **Brackets Like (1) and (2) (Example: 2119(1))**:

  * **In PDF full-page image scans**: Any ) at the very end of a scanned word is trimmed off during cleanup, turning 2119(1) into 2119(1, which fails to match unless typed text is present or the close-up Round 3 PDF scan recovers it.

  * **In DWG drawings with line-drawn text**: Round 2's close-up word scanner only allows letters, numbers, /, and \- (no brackets ( or )), so 2119(1) gets read without brackets (like 21191) or cut off; Round 3's stroke scanner can also miss brackets if stroke size or spacing does not match tightly.

 

### **Rule 6: Accepted Signal Name Formats**

A label is only accepted as a Signal if it matches one of these valid formats:

 

1\. **Combined Two-Signal Post (/ format)**

* Names like 101/ID, S101/ID02, 201/D, or S1/C1 are split into **two** signals on the same post: the left part as the **Main Signal** (S101) and the right part as the **Distant / Inner Distant / Calling-On Signal** (101 ID or ID02).

2\. **Standard Letter Prefixes (S, SH, GS, C, IB, ID, D, SIG, HOME, STARTER)**

* Followed by 1 to 4 digits and optional endings (ID, D, A, B, C, S, CO, or N on a signal head; D \+ A is not allowed).

  * S\-numbers above 499 need a lamp head or circle right nearby; other letter prefixes above 499 are rejected.

3\. **Number \+ Signal Ending**

* 1 to 3 digits followed by ID, D, A, S, or CO (examples: 105 ID, 12D, 42A). Scanned numbers ending in S need a real circle nearby unless attached to a signal head.

4\. **4-Digit Automatic Block Signals (Including (1) or (2))**

* Numbers from 1000 to 9999 (with optional (1) or (2), such as 2109, 2119(1)).

  * **Must sit right next to a detected Signal Head** (never accepted from floating text alone). Once matched, S is added in front (S2109, S2119(1)).

5\. **Stacked or Spaced S Labels**

* Extra trailing digits like S01 3 keep only S01; spaced S 04 becomes S04.

 

### **Rule 7: What Is Never Counted as a Signal (Exclusions)**

* **Non-Track Zones**: Anything inside title blocks, signature strips ("Prepared By", "Checked By", "Approved By", "Drg. No.", "Sign.", "Name."), legend boxes, notes, or revision/allotment tables (unless sitting right on an active track line).

* **Drawing Codes & Stop Boards**: Numbers near drawing/file codes (IPU., ALT-, DRG.NO, FILE.NO) or right beside a STOP board / buffer stop.

* **Sentences & General Words**: Multi-word notes and keywords like UP, DN, DOWN, KM, CH, REV, ALT, FM, BSLB, GATE, LINE, LOOP, STATION, RFID, TIN, DRG, PLAN, SCALE, DATE, STOP.

* **Kilometer Numbers**: Plain numbers matching a nearby track distance label (like 251 next to 251.500), unless clearly typed as S251 or SH251.

* **Other Railway Equipment**: Labels already claimed as RFID tags, TINs, Track Circuits, Detection Points, Gates, Fouling Marks, BSLBs, or Points.

  * *Signal Protection*: 3- and 4-digit numbers right next to a 2+ lamp head cannot be stolen as RFID tags, and labels near signal heads, shunt domes, signal-foot tags, or Calling-On labels (101A) cannot be stolen as Points.

* **Single Octagon Next to an RFID Tag**: A lone 1-lamp octagon right next to an RFID tag is skipped so an RFID symbol is never mistaken for a signal.

* **Invalid Shapes/Text**: Decimals (254.120), 5+ digit numbers, text longer than 18 characters, and 4-digit numbers with no visual signal head nearby.


### **Rule 8: How Every Signal Is Classified & Component Combinations (Partially Implemented)**

Every identified signal gets its **Signal Type**, **Section Type**, and attached **Component / Aspect Combinations** in this strict order:

1\. **Shunt** (Station Section) — Name starts with SH, or comes from a Shunt Quarter-Dome *(kept out of the main Entry/Exit Signal route table)*:

* **Independent Shunt**: Standalone Shunt Quarter-Dome on its own post (`|- [Quarter-Dome]`) with no main signal lamps.
* **Dependent Shunt**: Shunt Quarter-Dome mounted on the same post stem ahead of a main signal (`|- [Quarter-Dome] - ...`), which can combine with Calling-On (`(C)` \+ `o`), a **3-Aspect** or **4-Aspect** main head, and an optional **Route Indicator (`<`)**.

2\. **Inner Distant** (Absolute Block) — Name ends with ID (including /ID...), or starts with ID \+ numbers *(always checked before D)*.

3\. **Distant / Permissive** (Absolute Block) — Name ends with D (not ID, including /D...), starts with D \+ numbers (not DP), or carries an inline **`(P)`** Permissive marker on the stem with **2 lamps (2-Aspect)** or **3 lamps (3-Aspect)** (`|- (P) - OO` or `|- (P) - OOO`).

4\. **Intermediate Block (`(IB)`)** (Absolute Block) — Carries an inline **`(IB)`** marker on the post stem (or IB label) with **2 lamps (2-Aspect)**, **3 lamps (3-Aspect)**, or **4 lamps (4-Aspect)** (`|- (IB) - OO` / `OOO` / `OOOO`).

5\. **Automatic Signal (`(A)` inline)** (Automatic Section) — Carries an inline **`(A)`** marker on the main post stem with **4 lamps (4-Aspect)** (`|- (A) - OOOO`), or matches 4-digit automatic block signal numbering.

6\. **Semi-Automatic Signals (Offset `(A)` above stem)** (Station / Automatic Section) — Identified by an **offset/elevated `(A)` marker** branched above the main post stem, supporting these combinations:

* **Semi-Auto (Normal or Dotted)**: Offset `(A)` above stem \+ **4 solid lamps** or **4 dashed/dotted lamps** (**4-Aspect**).
* **Semi-Auto Calling Home**: Offset `(A)` above stem \+ inline Calling-On (`(C)` \+ `o`) \+ **4 solid or dashed/dotted lamps** (**4-Aspect**).
* **Semi-Auto Gate**: Offset `(A)` above stem \+ inline **`(G)`** Gate marker \+ **4 lamps** (**4-Aspect**).
* **Semi-Auto with Auto Gate (`(AG)`)**:
  * Offset `(A)` above stem \+ inline **`(AG)`** marker \+ **4 lamps** (**4-Aspect**).
  * Offset **`(AG)` connected with `(A)`** above stem \+ inline Calling-On (`(C)` \+ `o`) \+ **4 lamps** \+ **Route Indicator (`<`)** (**4-Aspect**).

7\. **Gate Signal (`(G)`)** (Station Section / Block Section) — Carries an inline **`(G)`** Gate marker on the main post stem with **2 lamps (2-Aspect)**, **3 lamps (3-Aspect)**, or **4 lamps (4-Aspect)** (`|- (G) - OO` / `OOO` / `OOOO`), or GS/Gate labeling.

8\. **Calling-on (`(C)` \+ `o`)** (Station Section) — Name ends with A or starts with C \+ numbers, or is drawn inline on a main post stem as a **`(C)` marker followed by a single small lamp `o`** (`|- (C) - o - ...`) co-located with a Home, Semi-Auto Home, or Dependent Shunt post.

9\. **Starter / LSS / Advance Starter** (Station Section) — Remaining plain signal heads (no inline marker plate) at starter positions:

* **Loop Line Starter**: Remaining signal on a **Loop line**, drawn with **2 lamps (2-Aspect)** (`|- OO`).
* **Main Line Starter**: Remaining signal on a **Main line** starter position, drawn with **3 lamps (3-Aspect)** or **4 lamps (4-Aspect)** (`|- OOO` / `|- OOOO`).
* **LSS / Adv Starter**: Marked **Adv Starter** when indicated as Advance Starter / Last Stop Signal, appearing in **2-Aspect**, **3-Aspect**, or **4-Aspect** (`|- OO` / `OOO` / `OOOO`).

10\. **Home Signal** (Station Section) — Any remaining signal on a **Main line** (entry/home position), drawn in **3-Aspect** (`OOO`) or **4-Aspect** (`OOOO`), and supporting these co-located component combinations on the same post:

* **Route Indicator (`<`)**: Diverging fork/prongs at the front tip of a 3-Aspect or 4-Aspect head (Home Signal with Route Indicator).
* **Calling-On (`(C)` \+ `o`)**: Co-located on the stem ahead of the main lamps.
* **Dependent Shunt**: Shunt Quarter-Dome on the same stem ahead of `(C)` / main lamps (with or without `<` Route Indicator).

**Summary of Visual Component & Marker Combinations:**

* **Inline Stem Markers** (sitting directly on the main signal stem): `(A)` Automatic (4A), `(P)` Inner/Outer/Permissive (2A/3A), `(IB)` Intermediate Block (2A/3A/4A), `(G)` Gate (2A/3A/4A), `(AG)` Auto Gate (4A), and `(C)` \+ small `o` Calling-On.
* **Offset Upper-Bracket Markers** (branched above the main stem): `(A)` alone or `(AG)` \+ `(A)` for Semi-Automatic combinations (solid or dotted/dashed 4-Aspect lamps, Calling Home, Gate, Auto Gate).
* **Head & Base Attachments**: `<` diverging tip for Route Indicators (3A/4A), and Quarter-Dome for Independent Shunt (standalone) or Dependent Shunt (combined with Calling-On, 3A/4A head, and optional `<` Route Indicator).

