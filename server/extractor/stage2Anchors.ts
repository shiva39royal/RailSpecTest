import { normalizePointLabel } from '../../src/engine/kavachEngine';
import {
  type AnnotatedText,
  type DetectedRfidTag,
  type SimpleItem,
  SpatialGrid,
} from './types';
import type { Stage1Structure } from './stage1Structure';

export interface Stage2Anchors {
  rfidTags: DetectedRfidTag[];
  rfidGrid: SpatialGrid<DetectedRfidTag>;
  kmIncreasesRight: boolean;
  points: SimpleItem[];
  tins: SimpleItem[];
  trackCircuits: SimpleItem[];
  lcGates: SimpleItem[];
  foulingMarks: SimpleItem[];
  claimedNonSignalTextIds: Set<string>;
  isPairedSwitchLabel: (label: string, x: number, y: number, selfId: string) => boolean;
}

/**
 * Stage 2: Extract Non-Signal Anchors FIRST (RFID Tags, Track Circuits/DPs,
 * TINs, LC Gates, FM/SLB, Unambiguous & Paired Turnout Points) and claim their
 * text IDs so Stage 3 (Signals Only) never collides on tokens like C01T or 56BT.
 */
export function runStage2Anchors(s1: Stage1Structure, cadHeight: number): Stage2Anchors {
  const {
    allTexts,
    textGrid,
    scaleFactor,
    localScale,
    medianLampR,
    triangles,
    triGrid,
    isInNonTrackZone,
    isProseNoteText,
    isNearTurnoutJunction,
    circleAspects,
    detectedCircles,
    signalClusters,
    quarterDomes,
    localGapY,
    findHostRail,
  } = s1;

  void cadHeight;
  const claimedNonSignalTextIds = new Set<string>();

  const isPairedSwitchLabel = (label: string, x: number, y: number, selfId: string): boolean =>
    /^\d{1,2}[A-Z]?$/i.test(label) &&
    textGrid.queryRadius(x, y, 60 * Math.max(localScale, 0.7)).some(
      (other) =>
        other.id !== selfId &&
        other.clean.toUpperCase() === label.toUpperCase() &&
        Math.abs(other.x - x) >= 5 * localScale &&
        Math.abs(other.x - x) <= 55 * Math.max(localScale, 0.7) &&
        Math.abs(other.y - y) >= 2 &&
        Math.abs(other.y - y) <= 30 * Math.max(localScale, 0.7)
    );

  // -------------------------------------------------------------------------
  // 2A. RFID Tags + Triangle Facing + Role Code + Chainage + A-Tag LOC.1/LOC.2
  // -------------------------------------------------------------------------
  const rfidRoleNames: Record<string, string> = {
    S: 'Signal Foot Tag (S)',
    N: 'Normal Tag (N)',
    T: 'Turnout / TIN Tag (T)',
    G: 'Gate Tag (G)',
    L: 'Adjacent Line Tag (L)',
    A: 'Adjustment / Junction Tag (A)',
    X: 'Territory Exit Tag (X)',
    U: 'RFID Tag',
  };

  const triSizes = triangles.map((tr) => tr.size).sort((a, b) => a - b);
  const dominantTriSize = triSizes.length >= 4 ? triSizes[Math.floor(triSizes.length * 0.65)] : (triSizes[0] || 0);
  const rfidExplicitTexts = allTexts.filter(
    (t) => !isInNonTrackZone(t.x, t.y) && !isProseNoteText(t.clean) && /^(?:R[-\s]?\d+[A-Z0-9-]*|IR-\d{2,4}[A-Z0-9-]*)$/i.test(t.clean)
  );
  const rfidExplicitGrid = new SpatialGrid(rfidExplicitTexts, Math.max(40, 60 * scaleFactor));

  const rfidTags: DetectedRfidTag[] = [];
  const seenRfid = new Set<string>();

  for (const t of allTexts) {
    if (isInNonTrackZone(t.x, t.y) || isProseNoteText(t.clean)) continue;
    const tagGapY = localGapY(t.x, t.y);
    const maxTriDy = Math.max(8 * localScale, tagGapY * 0.48);
    const maxTriDx = Math.max(24 * localScale, medianLampR * 18);
    const searchRadius = Math.max(maxTriDx, maxTriDy);

    const cleanRfidToken = t.clean.replace(/^IR-(\d{2,4}[A-Z0-9-]*)$/i, 'R-$1');
    const m = cleanRfidToken.match(/^(R[-\s]?\d+[A-Z0-9-]*)$/i);
    let rawTag = '';
    let preMatchedTri: (typeof triangles)[0] | null = null;
    if (m) {
      rawTag = m[1].toUpperCase().replace(/\s+/g, '-').replace(/^R(\d)/, 'R-$1');
    } else if (/^\d{3,4}(?:-?F)?$/i.test(t.clean)) {
      // Never hijack bare 3-4 digit automatic/stop signal numbers sitting beside a signal head
      const sigHeadReach = Math.max(16 * localScale, medianLampR * 12);
      const nearSignalHead = signalClusters.some((grp) => {
        if (grp.length < 2) return false;
        const gx = grp.reduce((acc, g) => acc + g.x, 0) / grp.length;
        const gy = grp.reduce((acc, g) => acc + g.y, 0) / grp.length;
        return Math.hypot(gx - t.x, (gy - t.y) * 1.4) <= sigHeadReach;
      });
      if (nearSignalHead) continue;

      let bestT: (typeof triangles)[0] | null = null;
      let bestTD = Infinity;
      const smallReach = Math.max(14 * localScale, medianLampR * 8);
      for (const tri of triGrid.queryRadius(t.x, t.y, smallReach)) {
        if (dominantTriSize > 0 && tri.size < dominantTriSize * 0.60) continue;
        const dx = Math.abs(tri.cx - t.x);
        const dy = Math.abs(tri.cy - t.y);
        if (dy > maxTriDy || dx > smallReach) continue;
        const d = Math.hypot(dx, dy * 2.5);
        if (d < bestTD && d <= Math.max(tri.size * 4.5, smallReach)) {
          bestTD = d;
          bestT = tri;
        }
      }
      if (!bestT) continue;
      const hasExplicitNearTri = textGrid
        .queryRadius(bestT.cx, bestT.cy, Math.max(30 * localScale, tagGapY * 0.48))
        .some((cand) => cand.id !== t.id && /^R[-\s]?\d{2,4}/i.test(cand.clean));
      if (hasExplicitNearTri) continue;
      preMatchedTri = bestT;
      rawTag = `R-${t.clean.toUpperCase()}`;
    } else {
      continue;
    }

    claimedNonSignalTextIds.add(t.id);
    const dedupKey = `${rawTag}@${Math.round(t.x / (5 * scaleFactor))}_${Math.round(t.y / (5 * scaleFactor))}`;
    if (seenRfid.has(dedupKey)) continue;
    seenRfid.add(dedupKey);

    let roleCode: DetectedRfidTag['roleCode'] = 'U';
    let bestRoleScore = Infinity;
    let bestRoleCand: AnnotatedText | null = null;
    const roleDx = Math.max(16 * localScale, medianLampR * 12);
    const roleDy = maxTriDy;
    for (const cand of textGrid.queryBox(t.x - roleDx, t.y - roleDy, t.x + roleDx, t.y + roleDy)) {
      let normRole = cand.clean.trim().toUpperCase();
      if (normRole === 'SE' || normRole === '5') normRole = 'S';
      else if (normRole === 'IN' || normRole === 'NL') normRole = 'N';
      else if (normRole === 'TI') normRole = 'T';
      if (!/^[SNTGLAX]$/i.test(normRole)) continue;
      const dx = Math.abs(cand.x - t.x);
      const dy = Math.abs(cand.y - t.y);
      if (dx > roleDx || dy > roleDy) continue;
      const dist = Math.hypot(dx, dy * 2.2);
      const isOcr = cand.layer === 'OCR_TEXT' || cand.layer === 'SIG_OCR';
      const code = normRole as DetectedRfidTag['roleCode'];
      const effectiveScore = dist + (isOcr ? 6 * localScale : 0) - (code === 'S' ? 2 * localScale : 0);
      if (effectiveScore < bestRoleScore) {
        bestRoleScore = effectiveScore;
        roleCode = code;
        bestRoleCand = cand;
      }
    }
    void searchRadius;
    if (bestRoleCand) claimedNonSignalTextIds.add(bestRoleCand.id);

    const approxHostRail = findHostRail(t.x, t.y, t.blockSource);
    let bestTri = preMatchedTri;
    let bestTriScore = Infinity;
    if (!bestTri) {
      for (const tri of triGrid.queryBox(t.x - maxTriDx, t.y - maxTriDy, t.x + maxTriDx, t.y + maxTriDy)) {
        const dx = Math.abs(tri.cx - t.x);
        const dy = Math.abs(tri.cy - t.y);
        if (dy > maxTriDy || dx > maxTriDx) continue;
        // Turnout [T] boxes lack directional triangles — only accept a full-sized centered triangle not owned elsewhere
        const subSizePen = dominantTriSize > 0 && tri.size < dominantTriSize * 0.62 ? 60 * localScale : 0;
        if (roleCode === 'T') {
          if (subSizePen > 0 || dx > Math.max(8 * localScale, medianLampR * 5)) continue;
        }
        const railDy = approxHostRail ? Math.abs(tri.cy - approxHostRail.y) : dy;
        const crossRailPen =
          approxHostRail && railDy > Math.max(4 * localScale, tagGapY * 0.35) ? 45 * localScale : 0;
        const myDist = Math.hypot(dx, dy * 0.5);
        const closerOther = rfidExplicitGrid
          .queryRadius(tri.cx, tri.cy, maxTriDx)
          .some((other) => other.id !== t.id && Math.hypot(tri.cx - other.x, (tri.cy - other.y) * 0.5) < myDist * 0.65);
        const ownerPen = closerOther ? 40 * localScale : 0;
        const score = dx * 1.3 + railDy * 2.0 + dy * 0.35 + subSizePen + crossRailPen + ownerPen;
        if (score < bestTriScore) {
          bestTriScore = score;
          bestTri = tri;
        }
      }
      if (bestTri && dominantTriSize > 0 && bestTri.size < dominantTriSize * 0.55) {
        bestTri = null;
      }
    }

    if (roleCode === 'U' && bestTri) {
      for (const cand of textGrid.queryRadius(bestTri.cx, bestTri.cy, Math.max(12 * localScale, medianLampR * 8))) {
        if (/^[SNTGLAX]$/i.test(cand.clean)) {
          roleCode = cand.clean.toUpperCase() as DetectedRfidTag['roleCode'];
          claimedNonSignalTextIds.add(cand.id);
          break;
        }
      }
    }
    if (roleCode === 'U' && bestTri?.blockSource) {
      const bm = bestTri.blockSource.match(/RFID\s*-\s*([SNTGLAX])\b/i);
      if (bm) roleCode = bm[1].toUpperCase() as DetectedRfidTag['roleCode'];
    }

    let loc1Km: string | undefined;
    let loc2Km: string | undefined;
    let loc1Meters: number | undefined;
    let loc2Meters: number | undefined;
    let directionResetNote: string | undefined;
    const maxLocRadius = (roleCode === 'A' ? 24 : roleCode === 'U' ? 18 : 0) * scaleFactor;
    if (maxLocRadius > 0) {
      let bestLoc1Dist = maxLocRadius;
      let bestLoc2Dist = maxLocRadius;
      for (const cand of textGrid.queryRadius(t.x, t.y, maxLocRadius)) {
        const dist = Math.hypot(cand.x - t.x, cand.y - t.y);
        if (dist > maxLocRadius) continue;
        const m1 = cand.clean.match(/(?:LOC\.?\s*1|ABS\.?\s*1)\s*[:=-]?\s*(\d{1,4}\.\d{2,3})/i);
        if (m1 && dist < bestLoc1Dist) {
          bestLoc1Dist = dist;
          loc1Km = m1[1];
          const v = Number.parseFloat(m1[1]);
          if (Number.isFinite(v)) loc1Meters = Math.round(v * 1000);
        }
        const m2 = cand.clean.match(/(?:LOC\.?\s*2|ABS\.?\s*2)\s*[:=-]?\s*(\d{1,4}\.\d{2,3})/i);
        if (m2 && dist < bestLoc2Dist) {
          bestLoc2Dist = dist;
          loc2Km = m2[1];
          const v = Number.parseFloat(m2[1]);
          if (Number.isFinite(v)) loc2Meters = Math.round(v * 1000);
        }
        const dirNote = cand.clean.match(/(Nominal\s+to\s+Reverse|Reverse\s+to\s+Nominal)/i);
        if (dirNote && !directionResetNote) directionResetNote = dirNote[1];
      }
      if ((loc1Meters !== undefined || loc2Meters !== undefined) && roleCode === 'U') {
        roleCode = 'A';
      }
    }

    let chainageKm: string | undefined;
    let absMeters: number | undefined;
    if (loc1Km && loc2Km) {
      chainageKm = `${loc1Km} / ${loc2Km}`;
      absMeters = loc1Meters;
    } else {
      let bestKmDist = 34 * scaleFactor;
      for (const cand of textGrid.queryRadius(t.x, t.y, bestKmDist)) {
        if (!/^\d{1,4}\.\d{2,3}$/.test(cand.clean)) continue;
        const dist = Math.hypot(cand.x - t.x, cand.y - t.y);
        if (dist < bestKmDist) {
          bestKmDist = dist;
          chainageKm = cand.clean;
          const kmNum = Number.parseFloat(cand.clean);
          if (Number.isFinite(kmNum)) absMeters = Math.round(kmNum * 1000);
        }
      }
    }

    const hasFmNear = textGrid
      .queryRadius(t.x, t.y, 38 * scaleFactor)
      .some(
        (cand) =>
          /^FM$/i.test(cand.clean) &&
          Math.abs(cand.y - t.y) <= tagGapY * 0.55 &&
          Math.hypot(cand.x - t.x, cand.y - t.y) < 38 * scaleFactor
      );
    const isFoulingMark = rawTag.endsWith('-F') || hasFmNear;
    const finalLabel = isFoulingMark && !rawTag.endsWith('-F') ? `${rawTag}-F` : rawTag;
    const isDotted = Boolean(
      (t.blockSource || '').toLowerCase().includes('doted') ||
      (bestTri?.blockSource || '').toLowerCase().includes('doted')
    );

    const tagHostRail = findHostRail(bestTri?.cx ?? t.x, bestTri?.cy ?? t.y, bestTri?.blockSource || t.blockSource);
    rfidTags.push({
      id: `rfid_${rfidTags.length + 1}`,
      label: finalLabel,
      x: t.x,
      y: t.y,
      layer: t.layer,
      facing: bestTri ? bestTri.facing : 'UNKNOWN',
      directionLabel: 'Unknown',
      roleCode,
      roleName: rfidRoleNames[roleCode] || 'RFID Tag',
      chainageKm,
      absMeters,
      loc1Meters,
      loc2Meters,
      loc1Km,
      loc2Km,
      directionResetNote,
      isFoulingMark,
      isDotted,
      hostRailId: tagHostRail?.railId,
      blockSource: bestTri?.blockSource || t.blockSource,
    });
  }

  const plainKmTags = rfidTags
    .filter((t) => t.roleCode !== 'A' && typeof t.absMeters === 'number')
    .sort((a, b) => a.x - b.x);
  let incVotes = 0;
  let decVotes = 0;
  for (let i = 1; i < plainKmTags.length; i++) {
    const prev = plainKmTags[i - 1];
    const cur = plainKmTags[i];
    const sameRailOrBand =
      prev.hostRailId && cur.hostRailId
        ? prev.hostRailId === cur.hostRailId
        : Math.abs(cur.y - prev.y) < Math.max(35 * scaleFactor, s1.measuredTrackGapY * 0.48);
    if (!sameRailOrBand) continue;
    const dm = cur.absMeters! - prev.absMeters!;
    if (Math.abs(dm) > 0 && Math.abs(dm) < 5000) {
      if (dm > 0) incVotes++;
      else decVotes++;
    }
  }
  const kmIncreasesRight =
    incVotes > decVotes ||
    (incVotes === decVotes &&
      (() => {
        let rightTri = 0, leftTri = 0;
        for (const tri of triangles) {
          if (tri.facing === 'RIGHT') rightTri++;
          else leftTri++;
        }
        return rightTri !== leftTri ? rightTri > leftTri : true;
      })());

  for (const tag of rfidTags) {
    if (tag.facing === 'RIGHT') {
      tag.directionLabel = kmIncreasesRight ? 'Nominal' : 'Reverse';
    } else if (tag.facing === 'LEFT') {
      tag.directionLabel = kmIncreasesRight ? 'Reverse' : 'Nominal';
    }
  }

  const rfidGrid = new SpatialGrid(rfidTags, Math.max(40, 80 * scaleFactor));

  // -------------------------------------------------------------------------
  // 2B. Extract Unambiguous Track Circuits / DPs, TINs, LC Gates, FM/SLB & Turnout Points
  // -------------------------------------------------------------------------
  const points: SimpleItem[] = [];
  const tins: SimpleItem[] = [];
  const trackCircuits: SimpleItem[] = [];
  const lcGates: SimpleItem[] = [];
  const foulingMarks: SimpleItem[] = [];
  const seenMisc = new Set<string>();

  for (const t of allTexts) {
    if (claimedNonSignalTextIds.has(t.id)) continue;
    const c = t.clean;

    // 1. TIN: N-46, (N-46), N-205, TIN-12, or parenthesized (53)
    const tinMatch = c.match(/^\(?((?:TIN|N)[-\s]?\d+[A-Z0-9]*)\)?$/i);
    const parenTinMatch = !tinMatch ? c.match(/^\((\d{1,3}[A-Z]?)\)$/i) : null;
    if (
      (tinMatch || (parenTinMatch && !isNearTurnoutJunction(t.x, t.y, 20 * scaleFactor))) &&
      !/^NOMINAL/i.test(c) &&
      !/^NO\b/i.test(c) &&
      !/^NOT\b/i.test(c) &&
      !/^NONE/i.test(c)
    ) {
      let normTin = tinMatch ? tinMatch[1].toUpperCase() : `N-${parenTinMatch![1].toUpperCase()}`;
      if (/^N\d+/i.test(normTin)) normTin = `N-${normTin.slice(1)}`;
      else if (/^TIN\d+/i.test(normTin)) normTin = `TIN-${normTin.slice(3)}`;
      claimedNonSignalTextIds.add(t.id);
      const key = `tin:${normTin}`;
      if (!seenMisc.has(key)) {
        seenMisc.add(key);
        tins.push({ id: `tin_${tins.length + 1}`, label: normTin, x: t.x, y: t.y, layer: t.layer, subType: 'Track Identification Number' });
      }
      continue;
    }

    // 2. Axle Counter Detection Point (DP2A, DP4B)
    if (/^DP[-\s]?\d+[A-Z]?$/i.test(c)) {
      claimedNonSignalTextIds.add(t.id);
      const key = `dp:${c.toUpperCase()}`;
      if (!seenMisc.has(key)) {
        seenMisc.add(key);
        trackCircuits.push({
          id: `tc_${trackCircuits.length + 1}`,
          label: c.toUpperCase(),
          x: t.x,
          y: t.y,
          layer: t.layer,
          subType: 'Axle Counter Detection Point (DP)',
        });
      }
      continue;
    }

    // 3. Track Circuit / Axle Counter: 08T, C01T, C02T, 56BT, 08AC, UP_BPAC-1, DMT, UMAT, 3/4T, TC-101
    if (
      /^(?:\d+(?:[-\/]\d+)?[A-Z]{0,2}T|C\d+T|\d+AC|(?:UP|DN)[_-]?BPAC[-\s]?\d+|(?:DM|UM|CL|UL|ML|LL|RM|LM|CM)[AB]?T|TC[-\s]?\d+[A-Z0-9]*|\d+[A-Z]*\s*TC)$/i.test(
        c
      ) &&
      !/^NOMINAL/i.test(c)
    ) {
      claimedNonSignalTextIds.add(t.id);
      const cleanTc = c.toUpperCase().replace(/\s+/g, '');
      const key = `tc:${cleanTc}`;
      if (!seenMisc.has(key)) {
        seenMisc.add(key);
        trackCircuits.push({
          id: `tc_${trackCircuits.length + 1}`,
          label: cleanTc,
          x: t.x,
          y: t.y,
          layer: t.layer,
          subType: /AC|BPAC/i.test(c) ? 'Axle Counter Section' : 'Track Circuit',
        });
      }
      continue;
    }

    // 4. LC Gate labels
    if (/\bLC[\s.-]*(?:NO\.?|GATE)?[\s.-]*\d+/i.test(c) || (t.layer.toLowerCase().includes('lc') && /\d+/.test(c))) {
      claimedNonSignalTextIds.add(t.id);
      const key = `lc:${c.toUpperCase()}`;
      if (!seenMisc.has(key)) {
        seenMisc.add(key);
        lcGates.push({ id: `lc_${lcGates.length + 1}`, label: c, x: t.x, y: t.y, layer: t.layer, subType: 'Level Crossing Gate' });
      }
      continue;
    }

    // 5. Fouling Mark / Shunting Limit Board
    if (/^(?:FM|BSLB|SLB)$/i.test(c)) {
      claimedNonSignalTextIds.add(t.id);
      const nearestTag = rfidGrid
        .queryRadius(t.x, t.y, 45)
        .filter((rt) => Math.hypot(rt.x - t.x, rt.y - t.y) < 45)
        .sort((a, b) => Math.hypot(a.x - t.x, a.y - t.y) - Math.hypot(b.x - t.x, b.y - t.y))[0];
      const uniqueLabel = nearestTag ? `${c.toUpperCase()} (${nearestTag.label})` : `${c.toUpperCase()}-${foulingMarks.length + 1}`;
      const key = `fm:${uniqueLabel}`;
      if (!seenMisc.has(key)) {
        seenMisc.add(key);
        foulingMarks.push({
          id: `fm_${foulingMarks.length + 1}`,
          label: uniqueLabel,
          x: t.x,
          y: t.y,
          layer: t.layer,
          subType: /^FM$/i.test(c) ? 'Fouling Mark' : 'Shunting Limit Board',
        });
      }
      continue;
    }

    // 6. Turnout Points (explicit OR paired/junction bare numbers, never stealing multi-lamp/S-tag/<num>A signals)
    const isExplicitPoint =
      /^(?:P-[A-Z0-9]{1,4}|PT[-\s]?\d{1,3}[A-Z0-9]*|P\d{1,3}[A-Z]?|IN[-\s]?\d{1,3}[A-Z0-9]*)$/i.test(c) ||
      /^\d{1,3}[A-Z]?\s*(?:A|B)?\s*PT$/i.test(c);
    const hasMultiLampOrStrongSignalNear =
      signalClusters.some((grp) => {
        const cx = grp.reduce((acc, g) => acc + g.x, 0) / grp.length;
        const cy = grp.reduce((acc, g) => acc + g.y, 0) / grp.length;
        const nearCluster = Math.hypot(cx - t.x, cy - t.y) <= Math.max(18 * localScale, 12);
        return nearCluster && grp.length >= 2;
      }) ||
      (/^\d{1,2}$/.test(c) &&
        (rfidGrid.queryRadius(t.x, t.y, 30 * localScale).some((rt) => rt.roleCode === 'S' && Math.hypot(rt.x - t.x, rt.y - t.y) <= 30 * localScale) ||
          textGrid.queryRadius(t.x, t.y, 28 * localScale).some((o) => o.clean.toUpperCase() === `${c.toUpperCase()}A`)));
    const nearQuarterDome = quarterDomes.some(
      (qd) => Math.hypot(qd.cx - t.x, qd.cy - t.y) <= Math.max(qd.size * 2.8, medianLampR * 10, 12 * localScale)
    );
    const nearAnyCircle =
      nearQuarterDome ||
      hasMultiLampOrStrongSignalNear ||
      circleAspects.some((ca) => Math.hypot(ca.x - t.x, ca.y - t.y) <= Math.max(16 * localScale, 12)) ||
      detectedCircles.some((dc) => Math.hypot(dc.x - t.x, dc.y - t.y) <= Math.max(16 * localScale, 12));
    const matchesNearbyRfidNum = /^\d{1,4}$/i.test(c) && rfidGrid.queryRadius(t.x, t.y, Math.max(24 * localScale, 20)).some(
      (rt) => rt.label.replace(/^R-/i, '').replace(/-F$/i, '').toUpperCase() === c.toUpperCase()
    );
    const isPairedSwitchNum = isPairedSwitchLabel(c, t.x, t.y, t.id);
    const nearTurnout = isNearTurnoutJunction(t.x, t.y, 24 * Math.max(localScale, 0.7));
    const isLargeUnpaired = /^\d{3}$/.test(c) && Number(c) >= 200 && !isPairedSwitchNum;
    const isSigOcrNonAnchor = t.layer === 'SIG_OCR' && !t.id.includes('anc_pt_');
    const isBareTurnoutPoint =
      !isExplicitPoint &&
      !isSigOcrNonAnchor &&
      !matchesNearbyRfidNum &&
      !isLargeUnpaired &&
      /^\d{1,3}[A-D]?$/i.test(c) &&
      !/(?:M|KM)$/i.test(c) &&
      !hasMultiLampOrStrongSignalNear &&
      !nearAnyCircle &&
      ((t.layer === 'OCR_TEXT' && /^\d$/.test(c) && !nearTurnout) ? false : nearTurnout || isPairedSwitchNum);

    if ((isExplicitPoint || isBareTurnoutPoint) && !/^DP/i.test(c) && !/^NOMINAL/i.test(c) && !/^NO\b/i.test(c)) {
      claimedNonSignalTextIds.add(t.id);
      const cleanPt = normalizePointLabel(c);
      if (cleanPt !== '-') {
        const key = `pt:${cleanPt}`;
        if (!seenMisc.has(key)) {
          seenMisc.add(key);
          points.push({ id: `pt_${points.length + 1}`, label: cleanPt, x: t.x, y: t.y, layer: t.layer, subType: 'Pointer (Point)' });
        }
      }
    }
  }

  return {
    rfidTags,
    rfidGrid,
    kmIncreasesRight,
    points,
    tins,
    trackCircuits,
    lcGates,
    foulingMarks,
    claimedNonSignalTextIds,
    isPairedSwitchLabel,
  };
}
