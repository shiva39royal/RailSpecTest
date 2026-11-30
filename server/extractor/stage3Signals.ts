import { classifySignalByStrictRules } from '../../src/engine/kavachEngine';
import type {
  AnnotatedText,
  DetectedRfidTag,
  DetectedSignal,
  ReviewSignalCandidate,
} from './types';
import type { Stage1Structure } from './stage1Structure';
import type { Stage2Anchors } from './stage2Anchors';

export interface ParsedSignalSpec {
  normalizedLabel: string;
  isCallingOn: boolean;
  compoundRole?: 'stop' | 'distant';
}

export interface Stage3SignalsResult {
  signals: DetectedSignal[];
  reviewCandidates: ReviewSignalCandidate[];
  usedSignalTexts: Set<string>;
  yBandTol: number;
  extractBaseSignalNum: (lbl: string) => string | null;
}

export function classifySignalType(
  label: string,
  blockSource: string | undefined,
  line: string
): {
  signalType: string;
  sectionType: 'Absolute Block' | 'Station Section';
  isShunt: boolean;
  isCallingOn: boolean;
  isLss: boolean;
} {
  const upper = label.toUpperCase();
  const blk = (blockSource || '').toUpperCase();
  const isAdvHint = blk.includes('ADVANCE STARTER') || blk.includes('LSS') || /\bLSS\b|ADV/i.test(upper);

  if (/^SH[\s-]?\d+/i.test(upper) || blk.includes('SHUNT')) {
    return {
      signalType: 'Shunt',
      sectionType: 'Station Section',
      isShunt: true,
      isCallingOn: false,
      isLss: false,
    };
  }

  const strict = classifySignalByStrictRules(
    label,
    line,
    isAdvHint ? 'Adv Starter' : undefined
  );

  return {
    signalType: strict.signalType,
    sectionType: strict.sectionType,
    isShunt: strict.kind === 'shunt',
    isCallingOn: strict.kind === 'calling_on',
    isLss: isAdvHint || strict.signalType === 'Adv Starter',
  };
}

/**
 * Stage 3: Dedicated Signals-Only Extraction & Compound '/' Splitting.
 * Operates exclusively on unclaimed track-zone texts, Stage 1 signal chambers & rails,
 * and Stage 2 foot tags. Resolves S, D, ID, A, C, SH, 4-digit Auto signals, and splits
 * combined posts (e.g. S07/D206 -> S07 + D206) sharing postGroupId.
 */
export function runStage3Signals(
  s1: Stage1Structure,
  s2: Stage2Anchors,
  cadWidth: number
): Stage3SignalsResult {
  const {
    allTexts,
    textGrid,
    layoutMidX,
    scaleFactor,
    localScale,
    medianLampR,
    leftAdjStation,
    rightAdjStation,
    isProseNoteText,
    isInNonTrackZone,
    isNearDrawingNumber,
    isNearTurnoutJunction,
    detectedCircles,
    circleAspects,
    signalClusters,
    quarterDomes,
    measuredTrackGapY,
    findNearestLine,
    marginArrowVotes,
  } = s1;

  const {
    rfidTags,
    rfidGrid,
    kmIncreasesRight,
    claimedNonSignalTextIds,
    isPairedSwitchLabel,
  } = s2;

  const signals: DetectedSignal[] = [];
  const reviewCandidates: ReviewSignalCandidate[] = [];
  const usedSignalTexts = new Set<string>();
  const claimedMainLabels = new Set<string>();
  let postSeq = 1;

  const maxFootTagDy = Math.min(28 * localScale, measuredTrackGapY * 0.55);
  const findNearestFootTag = (x: number, y: number): DetectedRfidTag | undefined => {
    const cands = rfidGrid
      .queryRadius(x, y, 75 * localScale)
      .filter((rt) => Math.abs(rt.y - y) <= maxFootTagDy && Math.hypot(rt.x - x, rt.y - y) <= 75 * localScale)
      .map((rt) => ({
        rt,
        score: Math.hypot(rt.x - x, (rt.y - y) * 2.2) - (rt.roleCode === 'S' ? 14 * localScale : 0),
      }))
      .sort((a, b) => a.score - b.score);
    return cands[0]?.rt;
  };

  const usesExplicitSPrefix = allTexts.filter(
    (t) =>
      !claimedNonSignalTextIds.has(t.id) &&
      !isInNonTrackZone(t.x, t.y) &&
      !isProseNoteText(t.clean) &&
      /^S[-]?\d{1,2}(?:\/(?:ID|D|C).*)?$/i.test(t.clean)
  ).length;
  const zeroPaddedSCount = allTexts.filter(
    (t) =>
      !claimedNonSignalTextIds.has(t.id) &&
      !isInNonTrackZone(t.x, t.y) &&
      !isProseNoteText(t.clean) &&
      /^S[-]?0[1-9](?:\/.*)?$/i.test(t.clean)
  ).length;
  const stationUsesSPrefix = usesExplicitSPrefix >= 3;
  const stationUsesZeroPadS = zeroPaddedSCount >= 2;

  const ensureStationSPrefix = (lbl: string): string => {
    const trimmed = lbl.trim();
    const m = trimmed.match(/^(0?\d{1,3})$/);
    if (!m) return lbl;
    const rawNum = m[1];
    const val = Number(rawNum);
    if (val < 1 || val > 499) return lbl;
    if (val < 10 && (rawNum.startsWith('0') || stationUsesZeroPadS)) {
      return `S0${val}`;
    }
    return `S${rawNum}`;
  };

  const tryParseSignalTokens = (
    t: AnnotatedText,
    fromGeometricCluster = false
  ): ParsedSignalSpec[] | null => {
    if (claimedNonSignalTextIds.has(t.id)) return null;
    const clean = t.clean.trim();
    const { x, y, id: selfId, layer } = t;
    const conf = t.confidence;
    const isOcr = layer === 'OCR_TEXT' || layer === 'SIG_OCR';

    if (!clean || clean.length > 18 || isProseNoteText(clean) || isNearDrawingNumber(x, y)) return null;
    if (
      /^(?:UP|DN|DOWN|NO|ALT|REV|KM|CH|REF|VER|PU|IN|PT|N|FM|DP|BSLB|SLB|CLASS|GATE|LINE|LOOP|STATION|BUILDING|RFID|TIN|DRG|PLAN|SCALE|DATE|REV\.NO|STOP)/i.test(
        clean
      )
    ) {
      return null;
    }
    if (/^\d{4,}$/.test(clean) || /^\d+\.\d+$/.test(clean)) return null;
    if (/^(?:R-?\d+[A-Z0-9-]*|P-?\d+[A-Z]?|DP-?\d+[A-Z]?|\d+(?:[-\/]\d+)?[A-Z]{0,2}T|C\d+T|\d+AC)$/i.test(clean)) {
      return null;
    }

    // Drop low-confidence OCR specks for short C/A/D tokens
    if (isOcr && typeof conf === 'number' && conf < 45 && /^(?:C\d|\d{1,3}A|D\d[A-Z]?)$/i.test(clean)) {
      return null;
    }

    // Stacked or spaced S-prefix tokens: "S\n03" -> "S 03" -> "S03", "SO 3" -> "S03", "S01\n3" -> "S01"
    const stackedMultiSigMatch = clean.match(/^(S[-]?\d{1,4})\s+[1-9]\d?$/i);
    if (stackedMultiSigMatch) {
      return [{ normalizedLabel: stackedMultiSigMatch[1].replace(/-/g, '').toUpperCase(), isCallingOn: false }];
    }
    const spacedSMatch = clean.match(/^(?:S[O0Q]?|5O)\s+(0?[1-9]|[1-4]?\d{2})$/i);
    if (spacedSMatch) {
      const d = spacedSMatch[1];
      const dVal = Number(d);
      const normS = dVal >= 1 && dVal < 10 ? `S0${dVal}` : `S${d}`;
      return [{ normalizedLabel: normS, isCallingOn: false }];
    }

    // 0. Compound slash signal post (e.g. S07/D206, 206/D09, 201/ID02, S09/D01, 52/102D, 101/ID)
    // Split cleanly into TWO distinct co-located signals sharing postGroupId!
    const compoundMatch = clean.match(
      /^((?:S|D|ID)?\d{1,4}|[1-9]\d{0,2})\/((?:ID|D|S|C)[0-9]\d{0,3}[A-D]?|\d{1,4}\s*(?:ID|D)|ID)$/i
    );
    if (compoundMatch) {
      const rawLeft = compoundMatch[1].toUpperCase();
      const rawRight = compoundMatch[2].toUpperCase().replace(/\s+/, ' ');
      const leftLabel = /^\d{1,3}$/.test(rawLeft) ? ensureStationSPrefix(rawLeft) : rawLeft;
      const leftDigits = rawLeft.match(/\d+/)?.[0] || rawLeft;
      const rightLabel = rawRight === 'ID' ? `${leftDigits} ID` : rawRight;
      return [
        { normalizedLabel: leftLabel, isCallingOn: /^C\d/i.test(leftLabel), compoundRole: 'stop' },
        { normalizedLabel: rightLabel, isCallingOn: /^C\d/i.test(rightLabel), compoundRole: 'distant' },
      ];
    }

    // 1. Explicit Signal Prefixes (up to 4 digits for Auto/IBS signals S3329..S8490 when backed by cluster)
    const explicitMatch = clean.match(
      /^(S|SH|GS|C|IB|ID|D|SIG|HOME|STARTER)[-]?(\d{1,4})(?:\s*(ID|D|A|B|C|S|CO)|\s*10)?$/i
    );
    if (explicitMatch) {
      const prefix = explicitMatch[1].toUpperCase();
      const num = explicitMatch[2];
      let suffix = (explicitMatch[3] || '').toUpperCase();
      if (/10$/.test(clean) && !suffix) suffix = 'ID';
      if (prefix === 'D' && suffix === 'A') return null;
      if (prefix === 'SH' && Number(num) > 199 && num.endsWith('0')) {
        const baseSh = `SH${num.slice(0, -1)}`;
        if (allTexts.some((other) => other.id !== selfId && other.clean.toUpperCase().replace(/^SH[-\s]?/, 'SH') === baseSh)) {
          return null;
        }
      }
      if (prefix === 'S' && Number(num) > 499 && !fromGeometricCluster) {
        const hasChamberNear = detectedCircles.some((c) => Math.hypot(c.x - x, c.y - y) <= 28 * localScale);
        if (!hasChamberNear) return null;
      }
      if (prefix !== 'S' && Number(num) > 499) return null;
      const norm = `${prefix}${num}${suffix ? (suffix === 'ID' ? ' ID' : suffix) : ''}`;
      const isCo = prefix === 'C' || suffix === 'A' || suffix === 'CO';
      return [{ normalizedLabel: norm, isCallingOn: isCo }];
    }

    // 2. Numeric with Signal Suffix: 1D, 1ID, 101 ID, 1011D -> 101 ID, 60A, 1A, 30D (exclude point switches like 24B/2C)
    const suffixMatch = clean.match(/^(\d{1,3})(?:\s*(ID|D|A|S|CO)|10|1D)$/i);
    if (suffixMatch) {
      const num = suffixMatch[1];
      let suffix = suffixMatch[2] ? suffixMatch[2].toUpperCase() : 'ID';
      if (suffix === 'S') suffix = '';
      if (isOcr && (suffix === 'A' || suffix === 'CO') && Number(num) > 199) {
        return null;
      }
      const norm = suffix
        ? `${num}${suffix === 'ID' ? ' ID' : suffix}`
        : ensureStationSPrefix(num);
      const isCo = suffix === 'A' || suffix === 'CO';
      return [{ normalizedLabel: norm, isCallingOn: isCo }];
    }

    // 3. Standalone numeric signal number (1-499, never 0), e.g., 1, 2, 3, 4, 7, 206
    const numMatch = clean.match(/^([1-9]\d{0,2})$/);
    if (numMatch) {
      const num = numMatch[1];
      if (!fromGeometricCluster && isOcr && stationUsesSPrefix) return null;
      if (isPairedSwitchLabel(clean, x, y, selfId)) return null;
      if (
        textGrid
          .queryRadius(x, y, 36 * localScale)
          .some((other) => other.clean.toUpperCase().replace(/^SH[-\s]?/, 'SH') === `SH${num}`)
      ) {
        return null;
      }
      const clusterRadius = Math.max(18 * localScale, medianLampR * 7);
      const hasMultiLampClusters = signalClusters.some((grp) => grp.length >= 2);
      const matchingCluster = signalClusters.find((grp) => {
        const cx = grp.reduce((acc, g) => acc + g.x, 0) / grp.length;
        const cy = grp.reduce((acc, g) => acc + g.y, 0) / grp.length;
        return Math.hypot(cx - x, (cy - y) * 1.4) <= clusterRadius;
      });
      if (Number(num) > 99 && !matchingCluster && !fromGeometricCluster) return null;
      const nearTurnout = isNearTurnoutJunction(x, y, Math.max(14 * localScale, 8));
      const hasStrongSignalEvidence =
        Boolean(matchingCluster && matchingCluster.length >= 2) ||
        rfidGrid.queryRadius(x, y, 35 * localScale).some((rt) => rt.roleCode === 'S' && Math.hypot(rt.x - x, rt.y - y) <= 35 * localScale) ||
        textGrid.queryRadius(x, y, 32 * localScale).some((other) => other.clean.toUpperCase() === `${num}A`);
      if (nearTurnout && !hasStrongSignalEvidence) return null;
      const hasSOrTwinEvidence = hasStrongSignalEvidence || !hasMultiLampClusters;
      const hasCircle = Boolean(matchingCluster) || (!hasMultiLampClusters && detectedCircles.some((c) => Math.hypot(c.x - x, (c.y - y) * 1.4) <= clusterRadius));
      if (hasCircle && hasSOrTwinEvidence) {
        return [{ normalizedLabel: ensureStationSPrefix(num), isCallingOn: false }];
      }
    }

    return null;
  };

  // -------------------------------------------------------------------------
  // 3A. Match Signal-Head Clusters (multi-aspect first)
  // -------------------------------------------------------------------------
  const sortedSignalClusters = [...signalClusters].sort((a, b) => b.length - a.length || a[0].x - b[0].x);
  const maxLabelDy = Math.min(28 * localScale, measuredTrackGapY * 0.45);
  const maxLabelRadius = Math.max(medianLampR * 28, 72 * localScale);

  const labelSpecificityScore = (clean: string): number => {
    if (/\//.test(clean)) return 18;
    if (/^(?:ID|D|GS|IB|SH)/i.test(clean)) return 14;
    if (/^S\d/i.test(clean)) return 12;
    if (/^\d+\s*(?:ID|D|A|CO)$/i.test(clean)) return 10;
    return 0;
  };

  for (const grp of sortedSignalClusters) {
    const cx = grp.reduce((acc, g) => acc + g.x, 0) / grp.length;
    const cy = grp.reduce((acc, g) => acc + g.y, 0) / grp.length;
    const avgR = grp.reduce((acc, g) => acc + g.r, 0) / grp.length;
    const headMinX = Math.min(...grp.map((g) => g.x - g.r));
    const headMaxX = Math.max(...grp.map((g) => g.x + g.r));
    const headMinY = Math.min(...grp.map((g) => g.y - g.r));
    const headMaxY = Math.max(...grp.map((g) => g.y + g.r));
    const blockSource = grp.find((g) => g.blockSource)?.blockSource;
    const layer = grp[0].layer;

    if (isInNonTrackZone(cx, cy)) continue;

    const searchR = Math.max(avgR * 26, maxLabelRadius);
    const nearbyRaw = textGrid
      .queryRadius(cx, cy, searchR)
      .filter(
        (t) =>
          !claimedNonSignalTextIds.has(t.id) &&
          !isInNonTrackZone(t.x, t.y) &&
          !isProseNoteText(t.clean) &&
          Math.abs(t.y - cy) <= maxLabelDy &&
          Math.hypot(t.x - cx, t.y - cy) <= searchR
      );
    const nearbyCoBases = new Set(
      nearbyRaw
        .map((t) => t.clean.trim().toUpperCase().match(/^(\d{1,3})(?:A|CO)$/i)?.[1])
        .filter((v): v is string => Boolean(v))
    );
    const nearby = nearbyRaw.sort((a, b) => {
      const coA = nearbyCoBases.has(a.clean.trim().replace(/^S/i, '').toUpperCase()) ? 16 : 0;
      const coB = nearbyCoBases.has(b.clean.trim().replace(/^S/i, '').toUpperCase()) ? 16 : 0;
      const confA = typeof a.confidence === 'number' ? (a.confidence < 55 ? -10 : a.confidence >= 80 ? 4 : 0) : 4;
      const confB = typeof b.confidence === 'number' ? (b.confidence < 55 ? -10 : b.confidence >= 80 ? 4 : 0) : 4;
      const sA = Math.hypot(a.x - cx, (a.y - cy) * 2.0) - labelSpecificityScore(a.clean) - coA - confA;
      const sB = Math.hypot(b.x - cx, (b.y - cy) * 2.0) - labelSpecificityScore(b.clean) - coB - confB;
      return sA - sB;
    });

    let primaryMatch: { token: AnnotatedText; specs: ParsedSignalSpec[] } | null = null;
    let callingOnMatch: { token: AnnotatedText; norm: string } | null = null;

    for (const t of nearby) {
      if (usedSignalTexts.has(t.id)) continue;
      const specs = tryParseSignalTokens(t, true);
      if (!specs || specs.length === 0) continue;
      if (specs.length === 1 && specs[0].isCallingOn && !callingOnMatch) {
        callingOnMatch = { token: t, norm: specs[0].normalizedLabel };
      } else if (!primaryMatch) {
        primaryMatch = { token: t, specs };
      }
    }

    const footTag = findNearestFootTag(cx, cy);

    if (!primaryMatch && grp.length >= 2) {
      const specialLabel = nearby.find(
        (t) =>
          !usedSignalTexts.has(t.id) &&
          !/T$/i.test(t.clean) &&
          !/^\d{1,2}$/.test(t.clean) &&
          /^(?:SH\s*\d+[A-D]?|(?:S|D|ID)?\d{1,4}\/(?:ID|D|S|C)[0-9]\d{0,3}[A-D]?|S[-]?\d{1,4}(?:\s*(?:ID|D|[A-C]|CO))?)$/i.test(
            t.clean
          )
      );
      if (specialLabel) {
        const fallbackSpecs = tryParseSignalTokens(specialLabel, true);
        if (fallbackSpecs) {
          primaryMatch = { token: specialLabel, specs: fallbackSpecs };
        } else {
          primaryMatch = {
            token: specialLabel,
            specs: [{ normalizedLabel: specialLabel.clean.toUpperCase(), isCallingOn: false }],
          };
        }
      } else {
        reviewCandidates.push({
          id: `rev_${reviewCandidates.length + 1}`,
          x: cx,
          y: cy,
          minX: headMinX,
          maxX: headMaxX,
          minY: headMinY,
          maxY: headMaxY,
          isShunt: false,
          reasonCodes: ['MISSING_LABEL'],
        });
        continue;
      }
    }

    if (!primaryMatch) continue;
    const firstSpec = primaryMatch.specs[0];
    if (grp.length === 1 && /^SH[-]?\d+/i.test(firstSpec.normalizedLabel)) continue;

    const isDotted = Boolean((blockSource || '').toLowerCase().includes('doted'));
    const yellowCount = grp.filter((g) => g.aspect === 'Yellow').length;
    const aspectSet = new Set<string>();
    for (const g of grp) aspectSet.add(g.aspect);
    if (yellowCount >= 2) aspectSet.add('Double Yellow');
    const orderedAspects = ['Green', 'Double Yellow', 'Yellow', 'Red'].filter((a) => aspectSet.has(a));
    const line = findNearestLine(cx, cy, blockSource);
    const facing = footTag ? footTag.facing : 'UNKNOWN';
    const directionLabel = footTag ? footTag.directionLabel : 'Unknown';

    let stationTag: string | undefined;
    if (isDotted) {
      if (leftAdjStation && Math.abs(cx - leftAdjStation.x) < 220 * scaleFactor) stationTag = leftAdjStation.name;
      else if (rightAdjStation && Math.abs(cx - rightAdjStation.x) < 220 * scaleFactor) stationTag = rightAdjStation.name;
    }

    const postGroupId = `post_${postSeq++}`;
    let emittedAny = false;
    for (const sp of primaryMatch.specs) {
      const claimKey = isDotted
        ? `${sp.normalizedLabel.toUpperCase()}@DOTTED@${Math.round(cy / Math.max(10, measuredTrackGapY * 0.6))}`
        : sp.normalizedLabel.toUpperCase();
      if (claimedMainLabels.has(claimKey)) continue;
      claimedMainLabels.add(claimKey);
      emittedAny = true;

      const cls = classifySignalType(sp.normalizedLabel, blockSource, line);
      const effectiveSection =
        sp.compoundRole === 'stop'
          ? 'Station Section'
          : sp.compoundRole === 'distant'
            ? 'Absolute Block'
            : cls.sectionType;

      signals.push({
        id: `sig_${signals.length + 1}`,
        label: sp.normalizedLabel,
        rawLabel: sp.normalizedLabel,
        postGroupId,
        compoundRole: sp.compoundRole,
        x: cx,
        y: cy,
        layer,
        blockSource,
        aspects: orderedAspects,
        aspectPatternText: grp.map((g) => g.rawPattern).join(' + '),
        facing,
        directionLabel,
        line,
        sectionType: effectiveSection,
        signalType: cls.signalType,
        footTag,
        callingOnLabel: sp.compoundRole !== 'distant' ? callingOnMatch?.norm : undefined,
        isDotted,
        isShunt: cls.isShunt,
        isCallingOn: cls.isCallingOn,
        isLss: cls.isLss,
        stationTag,
        confidence: 0.94,
      });
    }

    if (!emittedAny) continue;
    if (primaryMatch.token.id) usedSignalTexts.add(primaryMatch.token.id);
    if (callingOnMatch) usedSignalTexts.add(callingOnMatch.token.id);

    if (callingOnMatch && !isDotted) {
      const coClaimKey = callingOnMatch.norm.toUpperCase();
      if (!claimedMainLabels.has(coClaimKey)) {
        claimedMainLabels.add(coClaimKey);
        signals.push({
          id: `sig_${signals.length + 1}`,
          label: callingOnMatch.norm,
          rawLabel: callingOnMatch.token.clean,
          postGroupId,
          x: callingOnMatch.token.x,
          y: callingOnMatch.token.y,
          layer: callingOnMatch.token.layer,
          blockSource: 'CALLING-ON',
          aspects: ['Miniature'],
          aspectPatternText: 'Calling-on Miniature (C)',
          facing,
          directionLabel,
          line,
          sectionType: 'Station Section',
          signalType: 'Calling-on',
          footTag,
          isDotted: false,
          isShunt: false,
          isCallingOn: true,
          isLss: false,
          confidence: 0.9,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3B. Quarter-Circle Position-Light Shunt Signals
  // -------------------------------------------------------------------------
  const smallOpenCircles = detectedCircles.filter(
    (c) =>
      c.r >= 0.2 &&
      c.r <= 1.65 * Math.max(scaleFactor, 0.8) &&
      !circleAspects.some((ca) => Math.hypot(ca.x - c.x, ca.y - c.y) < c.r * 0.6)
  );
  const visitedSmall = new Array(smallOpenCircles.length).fill(false);

  for (let i = 0; i < smallOpenCircles.length; i++) {
    if (visitedSmall[i]) continue;
    visitedSmall[i] = true;
    const grp = [smallOpenCircles[i]];
    const queue = [i];
    while (queue.length > 0) {
      const cur = smallOpenCircles[queue.shift()!];
      for (let j = 0; j < smallOpenCircles.length; j++) {
        if (visitedSmall[j]) continue;
        const other = smallOpenCircles[j];
        if (Math.hypot(cur.x - other.x, cur.y - other.y) <= Math.max(cur.r, other.r) * 7.5) {
          visitedSmall[j] = true;
          queue.push(j);
          grp.push(other);
        }
      }
    }
    if (grp.length < 2 || grp.length > 4) continue;

    const sx = grp.reduce((a, g) => a + g.x, 0) / grp.length;
    const sy = grp.reduce((a, g) => a + g.y, 0) / grp.length;
    const hasDome = quarterDomes.some((d) => Math.hypot(d.cx - sx, d.cy - sy) <= d.size * 1.1);
    const nearbyShText = textGrid
      .queryRadius(sx, sy, 25 * Math.max(scaleFactor, 0.8))
      .filter((t) => !usedSignalTexts.has(t.id) && !claimedNonSignalTextIds.has(t.id) && Math.hypot(t.x - sx, t.y - sy) <= 25 * Math.max(scaleFactor, 0.8))
      .sort((a, b) => Math.hypot(a.x - sx, a.y - sy) - Math.hypot(b.x - sx, b.y - sy))
      .find((t) => /^SH[-]?\d+[A-D]?$/i.test(t.clean));

    if (!hasDome && !nearbyShText) continue;
    if (isInNonTrackZone(sx, sy)) continue;
    if (signals.some((s) => Math.hypot(s.x - sx, s.y - sy) < 4 * Math.max(scaleFactor, 0.8))) continue;

    if (!nearbyShText) {
      reviewCandidates.push({
        id: `rev_sh_${reviewCandidates.length + 1}`,
        x: sx,
        y: sy,
        minX: Math.min(...grp.map((g) => g.x - g.r)),
        maxX: Math.max(...grp.map((g) => g.x + g.r)),
        minY: Math.min(...grp.map((g) => g.y - g.r)),
        maxY: Math.max(...grp.map((g) => g.y + g.r)),
        isShunt: true,
        reasonCodes: ['MISSING_SHUNT_LABEL'],
      });
      continue;
    }

    usedSignalTexts.add(nearbyShText.id);
    const label = nearbyShText.clean.toUpperCase().replace(/^SH[-]?/, 'SH');
    const footTag = findNearestFootTag(sx, sy);
    const line = findNearestLine(sx, sy, grp[0].blockSource);
    signals.push({
      id: `sig_${signals.length + 1}`,
      label,
      rawLabel: nearbyShText.clean,
      x: sx,
      y: sy,
      layer: grp[0].layer,
      blockSource: grp[0].blockSource || 'SHUNT_QUARTER_CIRCLE',
      aspects: ['Position Light'],
      aspectPatternText: `Shunt Quarter-Circle (${grp.length} lights)`,
      facing: footTag ? footTag.facing : 'UNKNOWN',
      directionLabel: footTag ? footTag.directionLabel : 'Unknown',
      line,
      sectionType: 'Station Section',
      signalType: 'Shunt',
      footTag,
      isDotted: false,
      isShunt: true,
      isCallingOn: false,
      isLss: false,
      confidence: 0.85,
    });
  }

  // -------------------------------------------------------------------------
  // 3C. Verified Signal Text Fallback (e.g. filled/non-chord heads, compound labels)
  // -------------------------------------------------------------------------
  const chamberTotal = detectedCircles.length + quarterDomes.length;
  for (const t of allTexts) {
    if (usedSignalTexts.has(t.id) || claimedNonSignalTextIds.has(t.id)) continue;
    if (t.layer === 'SIG_OCR') continue;
    if (isInNonTrackZone(t.x, t.y) || isProseNoteText(t.clean)) continue;
    const specs = tryParseSignalTokens(t, false);
    if (!specs || specs.length === 0) continue;

    const isOcrSource = t.layer === 'OCR_TEXT';
    const nearbyPostOccupied = signals.some(
      (s) => !s.isCallingOn && !s.isShunt && Math.hypot(s.x - t.x, s.y - t.y) <= 24 * localScale
    );
    const hasNearbyChamberOrTag =
      !nearbyPostOccupied &&
      (detectedCircles.some((c) => Math.hypot(c.x - t.x, c.y - t.y) <= 28 * localScale) ||
        quarterDomes.some((d) => Math.hypot(d.cx - t.x, d.cy - t.y) <= 28 * localScale) ||
        rfidGrid.queryRadius(t.x, t.y, 35 * localScale).some((rt) => rt.roleCode === 'S' && Math.hypot(rt.x - t.x, rt.y - t.y) <= 35 * localScale));
    if (isOcrSource && chamberTotal > 0 && !hasNearbyChamberOrTag) continue;
    if (!isOcrSource && specs.every((sp) => sp.isCallingOn) && chamberTotal > 0 && !hasNearbyChamberOrTag) continue;

    const isDotted = Boolean((t.blockSource || '').toLowerCase().includes('doted'));
    const fbPostGroupId = `post_${postSeq++}`;
    let emitted = false;

    for (const sp of specs) {
      const fbClaimKey = isDotted
        ? `${sp.normalizedLabel.toUpperCase()}@DOTTED@${Math.round(t.y / Math.max(10, measuredTrackGapY * 0.6))}`
        : sp.normalizedLabel.toUpperCase();
      if (claimedMainLabels.has(fbClaimKey)) continue;

      if (
        signals.some(
          (s) =>
            (s.label.toUpperCase() === sp.normalizedLabel.toUpperCase() &&
              Math.hypot(s.x - t.x, s.y - t.y) < 45 * localScale) ||
            (s.postGroupId !== fbPostGroupId &&
              s.isCallingOn === sp.isCallingOn &&
              !s.isShunt &&
              Math.hypot(s.x - t.x, s.y - t.y) < 16 * localScale)
        )
      ) {
        continue;
      }

      const line = findNearestLine(t.x, t.y, t.blockSource);
      const cls = classifySignalType(sp.normalizedLabel, t.blockSource, line);
      const effectiveSection =
        sp.compoundRole === 'stop'
          ? 'Station Section'
          : sp.compoundRole === 'distant'
            ? 'Absolute Block'
            : cls.sectionType;
      if (cls.isCallingOn && isDotted) continue;

      const footTag = findNearestFootTag(t.x, t.y);
      const fallbackAspects = cls.isCallingOn
        ? ['Miniature']
        : effectiveSection === 'Absolute Block'
          ? ['Green', 'Double Yellow', 'Yellow']
          : line.includes('LOOP')
            ? ['Yellow', 'Red']
            : ['Green', 'Double Yellow', 'Yellow', 'Red'];

      claimedMainLabels.add(fbClaimKey);
      emitted = true;

      signals.push({
        id: `sig_${signals.length + 1}`,
        label: sp.normalizedLabel,
        rawLabel: sp.normalizedLabel,
        postGroupId: fbPostGroupId,
        compoundRole: sp.compoundRole,
        x: t.x,
        y: t.y,
        layer: t.layer,
        blockSource: t.blockSource,
        aspects: fallbackAspects,
        aspectPatternText: cls.isCallingOn ? 'Calling-on Miniature (C)' : 'Detected from layout label',
        facing: footTag ? footTag.facing : 'UNKNOWN',
        directionLabel: footTag ? footTag.directionLabel : 'Unknown',
        line,
        sectionType: effectiveSection,
        signalType: cls.signalType,
        footTag,
        isDotted,
        isShunt: cls.isShunt,
        isCallingOn: cls.isCallingOn,
        isLss: cls.isLss,
        confidence: hasNearbyChamberOrTag ? 0.85 : 0.78,
      });
    }
    if (emitted) usedSignalTexts.add(t.id);
  }

  // Also capture standalone Shunt labels (SH9, SH10, SH23)
  for (const t of allTexts) {
    if (usedSignalTexts.has(t.id) || claimedNonSignalTextIds.has(t.id)) continue;
    if (isInNonTrackZone(t.x, t.y) || isProseNoteText(t.clean)) continue;
    if (/^SH[-\s]?\d+[A-D]?$/i.test(t.clean)) {
      const normSh = t.clean.toUpperCase().replace(/^SH[-\s]?/, 'SH');
      const shDigits = normSh.match(/^SH(\d+)$/)?.[1];
      if (shDigits && Number(shDigits) > 199 && shDigits.endsWith('0')) {
        const baseSh = `SH${shDigits.slice(0, -1)}`;
        if (allTexts.some((other) => other.id !== t.id && other.clean.toUpperCase().replace(/^SH[-\s]?/, 'SH') === baseSh)) {
          continue;
        }
      }
      if (signals.some((s) => s.label.toUpperCase() === normSh && Math.hypot(s.x - t.x, s.y - t.y) < 35 * localScale)) {
        continue;
      }
      usedSignalTexts.add(t.id);
      const line = findNearestLine(t.x, t.y, t.blockSource);
      const nearestTag = rfidGrid
        .queryRadius(t.x, t.y, 65 * localScale)
        .filter((rt) => Math.hypot(rt.x - t.x, rt.y - t.y) <= 65 * localScale)
        .sort((a, b) => Math.hypot(a.x - t.x, a.y - t.y) - Math.hypot(b.x - t.x, b.y - t.y))[0];
      signals.push({
        id: `sig_${signals.length + 1}`,
        label: normSh,
        rawLabel: t.clean,
        x: t.x,
        y: t.y,
        layer: t.layer,
        blockSource: t.blockSource || 'SHUNT',
        aspects: ['Miniature'],
        aspectPatternText: 'Shunt Signal',
        facing: nearestTag?.facing || 'UNKNOWN',
        directionLabel: nearestTag?.directionLabel || 'Unknown',
        line,
        sectionType: 'Station Section',
        signalType: 'Shunt',
        footTag: nearestTag,
        isDotted: false,
        isShunt: true,
        isCallingOn: false,
        isLss: false,
        confidence: 0.85,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 3D. Per-Track Traffic Facing Resolution (Margin Arrows + Foot Tags + D->Home Order)
  // -------------------------------------------------------------------------
  const yBandTol = Math.max(4 * localScale, Math.min(Math.max(s1.effectiveHeight * 0.11, 10), measuredTrackGapY * 0.55));
  const trackVoteKey = (lineName: string, y: number): string =>
    lineName === 'MAIN LINE'
      ? `MAIN@${Math.round(y / Math.max(12 * localScale, measuredTrackGapY * 0.85))}`
      : lineName;
  const lineFacingVotes = new Map<string, { right: number; left: number }>();
  const addLineVote = (lineName: string, y: number, dir: 'RIGHT' | 'LEFT', weight = 1) => {
    const vk = trackVoteKey(lineName, y);
    const entry = lineFacingVotes.get(vk) || { right: 0, left: 0 };
    if (dir === 'RIGHT') entry.right += weight;
    else entry.left += weight;
    lineFacingVotes.set(vk, entry);
  };

  for (const [mLine, mv] of marginArrowVotes.entries()) {
    if (mv.right !== mv.left) {
      const entry = lineFacingVotes.get(mLine) || { right: 0, left: 0 };
      entry.right += mv.right;
      entry.left += mv.left;
      lineFacingVotes.set(mLine, entry);
    }
  }

  for (const s of signals) {
    if (s.facing !== 'UNKNOWN' && !s.isShunt && !s.isCallingOn && !s.isDotted && !s.line.includes('LOOP')) {
      addLineVote(s.line, s.y, s.facing, s.footTag?.roleCode === 'S' ? 2 : 1);
    }
  }

  const extractBaseSignalNum = (lbl: string): string | null => {
    const u = lbl.trim().toUpperCase();
    const slash = u.match(/\/(?:ID|D|S|C)?(\d{1,4})[A-D]?$/i);
    if (slash) return slash[1].replace(/^0+/, '') || slash[1];
    const lead = u.match(/^(?:S[-]?|ID[-]?|D[-]?|GS[-]?)(\d{1,4})/i);
    if (lead) return lead[1].replace(/^0+/, '') || lead[1];
    const trail = u.match(/^(\d{1,4})\s*(?:ID|D|S)?$/i);
    if (trail) return trail[1].replace(/^0+/, '') || trail[1];
    return null;
  };

  // Strong Indian Railways directional rule: Distant (D<n>) strictly precedes Inner Distant (ID<n>)
  for (const distSig of signals) {
    if (distSig.signalType !== 'Distant') continue;
    const distNum = extractBaseSignalNum(distSig.label || distSig.rawLabel);
    if (!distNum) continue;
    const innerSig = signals.find(
      (s) =>
        s.id !== distSig.id &&
        s.signalType === 'Inner Distant' &&
        Math.abs(s.y - distSig.y) <= yBandTol * 1.2 &&
        extractBaseSignalNum(s.label || s.rawLabel) === distNum &&
        Math.abs(s.x - distSig.x) > 10
    );
    if (innerSig) {
      const inferred: 'RIGHT' | 'LEFT' = innerSig.x > distSig.x ? 'RIGHT' : 'LEFT';
      addLineVote(distSig.line, distSig.y, inferred, 6);
      addLineVote(innerSig.line, innerSig.y, inferred, 6);
    }
  }

  for (const distSig of signals) {
    if (distSig.sectionType !== 'Absolute Block') continue;
    const distNum = extractBaseSignalNum(distSig.label || distSig.rawLabel);
    if (!distNum) continue;
    const homeSig = signals
      .filter(
        (s) =>
          s.id !== distSig.id &&
          s.postGroupId !== distSig.postGroupId &&
          s.sectionType === 'Station Section' &&
          !s.isCallingOn &&
          !s.isShunt &&
          Math.abs(s.y - distSig.y) <= yBandTol * 1.2 &&
          extractBaseSignalNum(s.label || s.rawLabel) === distNum
      )
      .sort((a, b) => Math.abs(a.y - distSig.y) - Math.abs(b.y - distSig.y))[0];
    if (homeSig && Math.abs(homeSig.x - distSig.x) > 10) {
      const inferred: 'RIGHT' | 'LEFT' = homeSig.x > distSig.x ? 'RIGHT' : 'LEFT';
      addLineVote(homeSig.line, homeSig.y, inferred, 4);
      addLineVote(distSig.line, distSig.y, inferred, 4);
    }
  }

  const lineFacingMap = new Map<string, 'RIGHT' | 'LEFT'>();
  for (const [vk, v] of lineFacingVotes.entries()) {
    if (v.right !== v.left) {
      lineFacingMap.set(vk, v.right > v.left ? 'RIGHT' : 'LEFT');
    }
  }

  // For main-line tracks lacking foot-tag/margin votes, resolve a coherent single direction
  // per (line, yBand) using Distant-vs-Home / yard entry side rather than splitting mid-track around layoutMidX!
  for (const s of signals) {
    if (s.facing !== 'UNKNOWN') continue;
    const vk = trackVoteKey(s.line, s.y);
    if (lineFacingMap.has(vk)) continue;
    const isBidirectionalLoop = s.line.includes('LOOP');
    if (isBidirectionalLoop) continue;

    const bandSignals = signals.filter(
      (c) => !c.isShunt && !c.isDotted && Math.abs(c.y - s.y) <= yBandTol
    );
    const bandDist = bandSignals.find((c) => c.sectionType === 'Absolute Block');
    const bandStops = bandSignals.filter((c) => c.sectionType === 'Station Section' && !c.isCallingOn);
    if (bandDist && bandStops.length > 0) {
      const stopMeanX = bandStops.reduce((a, b) => a + b.x, 0) / bandStops.length;
      if (Math.abs(stopMeanX - bandDist.x) > 15) {
        const dir: 'RIGHT' | 'LEFT' = stopMeanX > bandDist.x ? 'RIGHT' : 'LEFT';
        lineFacingMap.set(vk, dir);
        continue;
      }
    }
    const bandMeanX =
      bandSignals.length > 0 ? bandSignals.reduce((a, b) => a + b.x, 0) / bandSignals.length : s.x;
    // Standard IR strip diagram convention: upper UP line moves LEFT (or from right->left), lower DN line moves RIGHT;
    // fallback using band centroid side relative to layoutMidX
    if (s.line.includes('DN') || s.line.includes('DOWN')) {
      lineFacingMap.set(vk, kmIncreasesRight ? 'RIGHT' : 'LEFT');
    } else if (s.line.includes('UP')) {
      lineFacingMap.set(vk, kmIncreasesRight ? 'LEFT' : 'RIGHT');
    } else if (bandSignals.length >= 2) {
      const distCountLeft = bandSignals.filter((c) => c.x < layoutMidX && (c.sectionType === 'Absolute Block' || /^S\d{3,4}/.test(c.label))).length;
      const distCountRight = bandSignals.filter((c) => c.x > layoutMidX && (c.sectionType === 'Absolute Block' || /^S\d{3,4}/.test(c.label))).length;
      if (distCountLeft !== distCountRight) {
        lineFacingMap.set(vk, distCountLeft > distCountRight ? 'RIGHT' : 'LEFT');
      } else {
        lineFacingMap.set(vk, bandMeanX < layoutMidX ? 'RIGHT' : 'LEFT');
      }
    }
  }

  for (const s of signals) {
    if (s.facing === 'UNKNOWN') {
      let inferred = lineFacingMap.get(trackVoteKey(s.line, s.y));
      if (!inferred) {
        if (s.signalType === 'Distant' || s.signalType === 'Inner Distant') {
          inferred = s.x < layoutMidX ? 'RIGHT' : 'LEFT';
        } else {
          const rightCand = signals.find((c) => c.id !== s.id && c.x > s.x + 10 && Math.abs(c.y - s.y) <= yBandTol);
          const leftCand = signals.find((c) => c.id !== s.id && c.x < s.x - 10 && Math.abs(c.y - s.y) <= yBandTol);
          if (rightCand && !leftCand) inferred = 'RIGHT';
          else if (leftCand && !rightCand) inferred = 'LEFT';
          else inferred = s.x < layoutMidX ? 'RIGHT' : 'LEFT';
        }
      }
      if (inferred) {
        s.facing = inferred;
        s.directionLabel =
          inferred === 'RIGHT'
            ? kmIncreasesRight
              ? 'Nominal'
              : 'Reverse'
            : kmIncreasesRight
              ? 'Reverse'
              : 'Nominal';
      }
    }
  }

  for (const tag of rfidTags) {
    if (tag.facing === 'UNKNOWN') {
      const tagLine = findNearestLine(tag.x, tag.y, tag.blockSource);
      const inferred =
        lineFacingMap.get(trackVoteKey(tagLine, tag.y)) ||
        (tagLine.includes('DN') ? (kmIncreasesRight ? 'RIGHT' : 'LEFT') : tagLine.includes('UP') ? (kmIncreasesRight ? 'LEFT' : 'RIGHT') : undefined) ||
        (tag.x < layoutMidX ? 'RIGHT' : 'LEFT');
      if (inferred) {
        tag.facing = inferred;
        tag.directionLabel =
          inferred === 'RIGHT'
            ? kmIncreasesRight
              ? 'Nominal'
              : 'Reverse'
            : kmIncreasesRight
              ? 'Reverse'
              : 'Nominal';
      }
    }
  }

  // Disambiguate dotted adjacent-station signal labels that collide with main-station signal IDs
  const mainLabelSet = new Set(signals.filter((s) => !s.isDotted).map((s) => s.rawLabel.toUpperCase()));
  for (const s of signals) {
    if (s.isDotted && mainLabelSet.has(s.rawLabel.toUpperCase())) {
      s.label = s.stationTag ? `${s.rawLabel} (${s.stationTag})` : `${s.rawLabel} (Adj)`;
    }
  }

  void cadWidth;

  return {
    signals,
    reviewCandidates,
    usedSignalTexts,
    yBandTol,
    extractBaseSignalNum,
  };
}
