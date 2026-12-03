import { classifySignalByStrictRules } from '../../src/engine/kavachEngine';
import type {
  AnnotatedText,
  CircleAspect,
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
  sectionType: 'Absolute Block' | 'Station Section' | 'Automatic Section';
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
    smallDotCircles,
    circleAspects,
    signalClusters,
    quarterDomes,
    postStems,
    trackRails,
    measuredTrackGapY,
    localGapY,
    findHostRail,
    findNearestLine,
    marginArrowVotes,
    marginRailVotes,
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

  const trackRailMap = new Map<number, (typeof trackRails)[0]>();
  for (const tr of trackRails) trackRailMap.set(tr.railId, tr);

  const extractAspectsFromChambers = (
    chambers: CircleAspect[],
    isCallingOn: boolean,
    excludeRed: boolean
  ): { aspects: string[]; aspectPatternText: string } => {
    if (isCallingOn) {
      return { aspects: ['Miniature'], aspectPatternText: 'Calling-on Miniature (C)' };
    }
    if (chambers.length === 0) {
      return { aspects: ['Blank'], aspectPatternText: 'No chamber geometry detected' };
    }
    const maxGrpR = Math.max(...chambers.map((g) => g.r), medianLampR);
    const largeStroked = chambers.filter((g) => !g.isBlanked && g.hasStrokes && g.r >= maxGrpR * 0.74);
    const stroked = largeStroked.length > 0 ? largeStroked : chambers.filter((g) => !g.isBlanked && g.hasStrokes);
    const patternText = chambers.map((g) => g.rawPattern).join(' + ');
    if (stroked.length === 0) {
      return { aspects: ['Blank'], aspectPatternText: patternText || 'Blank(No Strokes)' };
    }
    const aspectSet = new Set<string>();
    for (const g of stroked) {
      if (g.aspect !== 'Blank') aspectSet.add(g.aspect);
    }
    const yellowCount = stroked.filter((g) => g.aspect === 'Yellow').length;
    if (yellowCount >= 2) aspectSet.add('Double Yellow');
    const ordered = ['Green', 'Double Yellow', 'Yellow', 'Red'].filter(
      (a) => aspectSet.has(a) && !(excludeRed && a === 'Red')
    );
    return {
      aspects: ordered.length > 0 ? ordered : ['Blank'],
      aspectPatternText: patternText,
    };
  };

  const totalSRoleTags = rfidTags.filter((rt) => rt.roleCode === 'S').length;

  const findNearestFootTag = (
    x: number,
    y: number,
    expectedRailId?: number,
    expectedFacing?: 'RIGHT' | 'LEFT',
    isShuntSig = false,
    isDottedSig = false
  ): DetectedRfidTag | undefined => {
    const gY = localGapY(x, y);
    const maxDyDefault = Math.max(6 * localScale, gY * (totalSRoleTags < 3 ? 0.62 : 0.48));
    const maxDySameRail = Math.max(8 * localScale, gY * 0.88);
    const maxDx = Math.max(24 * localScale, medianLampR * 22);
    const expRail = expectedRailId ? trackRailMap.get(expectedRailId) : undefined;
    const isShortSubRail = Boolean(expRail && expRail.maxX - expRail.minX < cadWidth * 0.25);
    const initialRaw = rfidGrid
      .queryBox(x - maxDx, y - maxDySameRail, x + maxDx, y + maxDySameRail)
      .filter((rt) => {
        if (Math.abs(rt.x - x) > maxDx) return false;
        const sameRail = Boolean(expectedRailId && rt.hostRailId && rt.hostRailId === expectedRailId);
        return Math.abs(rt.y - y) <= (sameRail ? maxDySameRail : maxDyDefault);
      });
    const hasSameRailNonT = Boolean(
      expectedRailId && initialRaw.some((rt) => rt.roleCode !== 'T' && rt.hostRailId === expectedRailId)
    );
    const rawCands =
      isShortSubRail && !hasSameRailNonT
        ? rfidGrid
            .queryBox(x - maxDx, y - gY * 0.95, x + maxDx, y + gY * 0.95)
            .filter((rt) => Math.abs(rt.x - x) <= maxDx && Math.abs(rt.y - y) <= gY * 0.95)
        : initialRaw;
    const nonTCands = !isShuntSig ? rawCands.filter((rt) => rt.roleCode !== 'T') : rawCands;
    const filteredCands = nonTCands.length > 0 ? nonTCands : rawCands;
    const cands = filteredCands
      .map((rt) => {
        const sameRail = Boolean(expectedRailId && rt.hostRailId && rt.hostRailId === expectedRailId);
        const railPenalty =
          expectedRailId && rt.hostRailId && rt.hostRailId !== expectedRailId && (!isShortSubRail || hasSameRailNonT)
            ? 65 * localScale
            : 0;
        const roleBonus =
          rt.roleCode === 'S'
            ? 42 * localScale
            : rt.roleCode === 'T' && !isShuntSig
              ? -68 * localScale
              : rt.roleCode === 'X' || rt.roleCode === 'A'
                ? -8 * localScale
                : 0;
        const facingBonus =
          expectedFacing && rt.facing !== 'UNKNOWN'
            ? rt.facing === expectedFacing
              ? 16 * localScale
              : -120 * localScale
            : 0;
        const dottedPenalty = rt.isDotted !== isDottedSig ? 55 * localScale : 0;
        const yTerm =
          sameRail && expRail
            ? Math.abs(rt.y - expRail.y) * 1.4 + Math.abs(rt.y - y) * 0.25
            : Math.abs(rt.y - y) * 2.4;
        return {
          rt,
          score: Math.hypot(rt.x - x, yTerm) + railPenalty + dottedPenalty - roleBonus - facingBonus,
        };
      })
      .sort((a, b) => a.score - b.score);
    const best = cands[0]?.rt;
    if (
      best &&
      expectedFacing &&
      best.facing !== 'UNKNOWN' &&
      best.facing !== expectedFacing
    ) {
      return undefined;
    }
    return best;
  };

  const resolveStemAndHostRail = (
    cx: number,
    cy: number,
    blockSource?: string
  ): { stem?: (typeof postStems)[0]; hostRail?: (typeof trackRails)[0] } => {
    const stemReachX = Math.max(12 * localScale, medianLampR * 18);
    const headAlignY = Math.max(3.5 * localScale, medianLampR * 3.0);
    const maxStemGapY = Math.max(8 * localScale, medianLampR * 6.5);
    const touchTol = Math.max(5 * localScale, medianLampR * 4.5);
    let bestTouchStem: (typeof postStems)[0] | undefined;
    let bestTouchRail: (typeof trackRails)[0] | undefined;
    let bestTouchScore = Infinity;
    let bestPlainStem: (typeof postStems)[0] | undefined;
    let bestPlainScore = Infinity;

    for (const st of postStems) {
      const dx = Math.abs(st.x - cx);
      if (dx > stemReachX) continue;
      const dy =
        cy >= st.minY - headAlignY && cy <= st.maxY + headAlignY
          ? 0
          : Math.min(Math.abs(cy - st.minY), Math.abs(cy - st.maxY));
      if (dy > maxStemGapY) continue;
      const score = dx + dy * 3.5;
      const touched = trackRails
        .filter(
          (r) =>
            st.x >= r.minX - 50 * localScale &&
            st.x <= r.maxX + 50 * localScale &&
            (Math.abs(st.minY - r.y) <= touchTol || Math.abs(st.maxY - r.y) <= touchTol)
        )
        .sort((a, b) => {
          const majorSpanThresh = Math.max(50 * localScale, s1.effectiveWidth * 0.11);
          const spanBonusA = a.maxX - a.minX >= majorSpanThresh ? -4 * localScale : 0;
          const spanBonusB = b.maxX - b.minX >= majorSpanThresh ? -4 * localScale : 0;
          const namedPenA = a.lineName ? 0 : 3 * localScale;
          const namedPenB = b.lineName ? 0 : 3 * localScale;
          const dA = Math.min(Math.abs(st.minY - a.y), Math.abs(st.maxY - a.y)) + namedPenA + spanBonusA;
          const dB = Math.min(Math.abs(st.minY - b.y), Math.abs(st.maxY - b.y)) + namedPenB + spanBonusB;
          return dA - dB;
        })[0];
      if (touched) {
        if (score < bestTouchScore) {
          bestTouchScore = score;
          bestTouchStem = st;
          bestTouchRail = touched;
        }
      } else if (score < bestPlainScore) {
        bestPlainScore = score;
        bestPlainStem = st;
      }
    }

    if (bestTouchStem && bestTouchRail) {
      return { stem: bestTouchStem, hostRail: bestTouchRail };
    }
    return { stem: bestPlainStem, hostRail: findHostRail(cx, cy, blockSource) };
  };

  const usesExplicitSPrefix = allTexts.filter(
    (t) =>
      !claimedNonSignalTextIds.has(t.id) &&
      !isInNonTrackZone(t.x, t.y) &&
      !isProseNoteText(t.clean) &&
      /^S[-]?\d+(?:\/(?:ID|D|C).*)?$/i.test(t.clean)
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
    const m = trimmed.match(/^(0?\d+)$/);
    if (!m) return lbl;
    const rawNum = m[1];
    const val = Number(rawNum);
    if (val < 1 || val > 499) return lbl;
    if (val < 10 && (rawNum.startsWith('0') || stationUsesZeroPadS)) {
      return `S0${val}`;
    }
    return `S${rawNum}`;
  };

  const chainageIntTokens: Array<{ kmInt: string; x: number; y: number }> = [];
  for (const t of allTexts) {
    const cm = t.clean.match(/\b(\d{2,4})\.\d{2,3}\b/);
    if (cm) chainageIntTokens.push({ kmInt: cm[1], x: t.x, y: t.y });
  }
  const isNearChainagePrefix = (numStr: string, px: number, py: number): boolean => {
    if (numStr.length < 2) return false;
    const rad = Math.max(55 * localScale, medianLampR * 25);
    return chainageIntTokens.some(
      (c) => Math.hypot(c.x - px, c.y - py) <= rad && (c.kmInt === numStr || c.kmInt.startsWith(numStr))
    );
  };

  const extractBaseSignalNum = (lbl: string): string | null => {
    const u = lbl.trim().toUpperCase();
    const slash = u.match(/\/(?:ID|D|S|C)?(\d+)[A-D]?$/i);
    if (slash) return slash[1].replace(/^0+/, '') || slash[1];
    const lead = u.match(/^(?:S[-]?|ID[-]?|D[-]?|GS[-]?|C[-]?)(\d+)[A-D]?$/i);
    if (lead) return lead[1].replace(/^0+/, '') || lead[1];
    const trail = u.match(/^(?:S[-]?)?(\d+)\s*(?:ID|D|S|A|B|CO)?$/i);
    if (trail) return trail[1].replace(/^0+/, '') || trail[1];
    return null;
  };

  // Pre-merge adjacent slash fraction + ID/D tokens (e.g. "101/1" + "ID" -> "101/1 ID")
  const rawFractionToks = allTexts.filter((t) => /^\d+\/\d+$/.test(t.clean.trim()));
  for (let i = 0; i < rawFractionToks.length; i++) {
    const a = rawFractionToks[i];
    const dyTol = Math.max(4, 6 * localScale);
    const dxTol = Math.max(22, 34 * localScale);
    const suf = textGrid
      .queryBox(a.x, a.y - dyTol, a.x + dxTol, a.y + dyTol)
      .find(
        (b) =>
          b.id !== a.id &&
          /^(?:ID|D)$/i.test(b.clean.trim()) &&
          b.x > a.x &&
          b.x - a.x <= dxTol &&
          Math.abs(b.y - a.y) <= dyTol
      );
    if (suf) {
      const mergedClean = `${a.clean.trim()} ${suf.clean.trim().toUpperCase()}`;
      if (!allTexts.some((ex) => ex.clean.toUpperCase() === mergedClean && Math.hypot(ex.x - a.x, ex.y - a.y) <= 25 * localScale)) {
        const mergedTok: AnnotatedText = {
          id: `merged_slash_${i}`,
          text: mergedClean,
          clean: mergedClean,
          x: (a.x + suf.x) * 0.5,
          y: (a.y + suf.y) * 0.5,
          height: a.height,
          layer: a.layer,
          blockSource: a.blockSource,
          confidence: typeof a.confidence === 'number' && typeof suf.confidence === 'number' ? Math.min(a.confidence, suf.confidence) : a.confidence ?? suf.confidence,
        };
        allTexts.push(mergedTok);
        textGrid.insert(mergedTok);
      }
    }
  }

  const tryParseSignalTokens = (
    t: AnnotatedText,
    fromGeometricCluster = false
  ): ParsedSignalSpec[] | null => {
    if (claimedNonSignalTextIds.has(t.id)) return null;
    const clean = t.clean.trim();
    const { x, y, id: selfId, layer } = t;
    const conf = t.confidence;
    const isOcr = layer === 'OCR_TEXT' || layer === 'SIG_OCR' || layer === 'DWG_OCR';

    if (!clean || clean.length > 18 || isProseNoteText(clean) || isNearDrawingNumber(x, y)) return null;
    if (
      /^(?:UP|DN|DOWN|NO|ALT|REV|KM|CH|REF|VER|PU|IN|PT|N|FM|DP|BSLB|SLB|BS|SB|CLASS|GATE|LINE|LOOP|STATION|BUILDING|RFID|TIN|DRG|PLAN|SCALE|DATE|REV\.NO|STOP)/i.test(
        clean
      )
    ) {
      return null;
    }
    if (isOcr && !fromGeometricCluster) {
      const overlapsNativeNonSig = textGrid
        .queryRadius(x, y, Math.max(8, 12 * localScale))
        .some(
          (other) =>
            other.layer !== 'OCR_TEXT' &&
            other.layer !== 'SIG_OCR' &&
            other.layer !== 'DWG_OCR' &&
            /^(?:BS|SB|FM|SLB|LC|GL|BOOM)$/i.test(other.clean.trim())
        );
      if (overlapsNativeNonSig) return null;
    }
    if (/^\d{5,}$/.test(clean) || /^\d+\.\d+$/.test(clean)) return null;
    if (/AC$/i.test(clean)) return null;
    if (!fromGeometricCluster && /^\d{4}$/.test(clean)) return null;
    if (/^(?:R-?\d+[A-Z0-9-]*|P-?\d+[A-Z]?|DP-?\d+[A-Z]?|\d+(?:[-\/]\d+)?[A-Z]{0,2}T|C\d+T|\d+AC)$/i.test(clean)) {
      return null;
    }

    // Drop low-confidence OCR specks for short single-digit / C / D tokens (keep \d+A when >= 34 for Stage 3E host validation)
    if (isOcr && typeof conf === 'number') {
      if (/^\d+A$/i.test(clean)) {
        if (conf < 34) return null;
      } else if (conf < 48 && /^(?:C\d|\d{1,2}|D\d[A-Z]?)$/i.test(clean)) {
        return null;
      }
    }

    // Stacked or spaced S-prefix tokens: "S\n03" -> "S 03" -> "S03", "SO 3" -> "S03", "S01\n3" -> "S01"
    const stackedMultiSigMatch = clean.match(/^(S[-]?\d+)\s+[1-9]\d?$/i);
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
      /^((?:S|D|ID)?\d+|[1-9]\d*)\/((?:ID|D|S|C)\d+[A-D]?|\d+\s*(?:ID|D)|ID)$/i
    );
    if (compoundMatch) {
      const rawLeft = compoundMatch[1].toUpperCase();
      const rawRight = compoundMatch[2].toUpperCase().replace(/\s+/, ' ');
      const leftLabel = /^\d+$/.test(rawLeft) ? ensureStationSPrefix(rawLeft) : rawLeft;
      const leftDigits = rawLeft.match(/\d+/)?.[0] || rawLeft;
      const rightLabel = rawRight === 'ID' ? `${leftDigits} ID` : rawRight;
      return [
        { normalizedLabel: leftLabel, isCallingOn: /^C\d/i.test(leftLabel), compoundRole: 'stop' },
        { normalizedLabel: rightLabel, isCallingOn: /^C\d/i.test(rightLabel), compoundRole: 'distant' },
      ];
    }

    // 1. Explicit Signal Prefixes (arbitrary digit length for Auto/IBS/Station signals when backed by cluster)
    const explicitMatch = clean.match(
      /^(S|SH|GS|C|IB|ID|D|SIG|HOME|STARTER)[-]?(\d+)(?:\s+(ID|D|A|B|C|S|CO)|\s+10|(N))?$/i
    );
    if (explicitMatch) {
      const prefix = explicitMatch[1].toUpperCase();
      const num = explicitMatch[2];
      let suffix = (explicitMatch[3] || '').toUpperCase();
      if (explicitMatch[4] && prefix === 'S') {
        const hasCluster =
          fromGeometricCluster ||
          signalClusters.some((grp) => grp.some((g) => Math.hypot(g.x - x, g.y - y) <= Math.max(28 * localScale, medianLampR * 10)));
        if (!hasCluster) return null;
        suffix = '';
      }
      if (/\s+10$/i.test(clean) && !suffix) suffix = 'ID';
      if (prefix === 'D' && suffix === 'A') return null;
      if ((isOcr || fromGeometricCluster) && (prefix === 'S' || prefix === 'SH') && isNearChainagePrefix(num, x, y)) {
        const hasExplicitVectorSig = textGrid
          .queryRadius(x, y, 28 * localScale)
          .some((other) => other.id !== selfId && other.layer !== 'OCR_TEXT' && other.layer !== 'SIG_OCR' && new RegExp(`^${prefix}[-]?${num}$`, 'i').test(other.clean.trim()));
        if (!hasExplicitVectorSig) return null;
      }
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

    // 2. Numeric with Signal Suffix: 1D, 1ID, 101 ID, 12345D, 123456688A (arbitrary length)
    const suffixMatch = clean.match(/^(\d+)(?:\s*(ID|D|A|S|CO)|\s+10|1D)$/i);
    if (suffixMatch) {
      const num = suffixMatch[1];
      let suffix = suffixMatch[2] ? suffixMatch[2].toUpperCase() : 'ID';
      if (suffix === 'S') {
        if (isOcr && !fromGeometricCluster) {
          const hasCircle = detectedCircles.some((c) => Math.hypot(c.x - x, c.y - y) <= Math.max(14 * localScale, medianLampR * 6));
          if (!hasCircle) return null;
        }
        suffix = '';
      }
      if (isOcr && suffix === 'ID' && /^\d{2,}\s+ID$/i.test(clean)) {
        const hasMergedDistant = textGrid
          .queryRadius(x, y, Math.max(18 * localScale, medianLampR * 8))
          .some((other) => other.id !== selfId && other.clean.trim().toUpperCase() === `${num}1D`);
        if (hasMergedDistant) return null;
      }
      const norm = suffix
        ? `${num}${suffix === 'ID' ? ' ID' : suffix}`
        : ensureStationSPrefix(num);
      const isCo = suffix === 'A' || suffix === 'CO';
      return [{ normalizedLabel: norm, isCallingOn: isCo }];
    }

    // 3. Automatic Block 4-digit signals (2097, 2107, 2110(2), 2120(1)) including OCR-unclosed "2119(2" or wrapped "(2119(2))"
    const cleanUnwrapped =
      /^\([^()]+\)$/.test(clean) ? clean.slice(1, -1).trim() : /^\(.+\)\)$/.test(clean) ? clean.slice(1, -1).trim() : clean;
    const auto4Match = cleanUnwrapped.match(/^([1-9]\d{3})(?:\(([12])\)?)?$/);
    if (auto4Match && (fromGeometricCluster || auto4Match[2])) {
      const autoNorm = auto4Match[2] ? `${auto4Match[1]}(${auto4Match[2]})` : auto4Match[1];
      const nearStationIdLabel = textGrid
        .queryRadius(x, y, 45 * localScale)
        .some((other) => /\bSTATION\b|\bSTN\b|\bID\b/i.test(other.clean));
      if (!nearStationIdLabel || Boolean(auto4Match[2])) {
        return [{ normalizedLabel: `S${autoNorm.toUpperCase()}`, isCallingOn: false }];
      }
    }

    // 4. Standalone numeric signal number (1-499, never >499 without 'S' prefix like decimal ".570")
    const numMatch = clean.match(/^([1-9]\d{0,2})$/);
    if (numMatch) {
      const num = numMatch[1];
      if (Number(num) > 499) return null;
      if (isNearChainagePrefix(num, x, y)) return null;
      if (!fromGeometricCluster && isOcr && stationUsesSPrefix) return null;
      if (!fromGeometricCluster && isPairedSwitchLabel(clean, x, y, selfId)) return null;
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
      const isPureRasterNoCircles = detectedCircles.length === 0 && signalClusters.length === 0;
      const onRailScan =
        isPureRasterNoCircles &&
        trackRails.some(
          (r) =>
            x >= r.minX - 20 * localScale &&
            x <= r.maxX + 20 * localScale &&
            Math.abs(y - r.y) <= localGapY(x, y) * 0.45
        );
      const hasRasterAnchor =
        onRailScan &&
        (rfidGrid.queryRadius(x, y, 36 * localScale).some((rt) => rt.roleCode === 'S' && Math.hypot(rt.x - x, rt.y - y) <= 36 * localScale) ||
          postStems.some((st) => Math.abs(st.x - x) <= 22 * localScale && Math.abs(st.midY - y) <= 35 * localScale) ||
          textGrid.queryRadius(x, y, 32 * localScale).some((other) => other.clean.toUpperCase() === `${num}A`));
      if ((hasCircle && hasSOrTwinEvidence) || hasRasterAnchor) {
        return [{ normalizedLabel: ensureStationSPrefix(num), isCallingOn: false }];
      }
    }

    return null;
  };

  // -------------------------------------------------------------------------
  // 3A. Quarter-Dome Position-Light Shunt Signals FIRST (protects 15, 16, 18, 20, 39 from leaking into Home Signals)
  // -------------------------------------------------------------------------
  const clusterCenters = signalClusters.map((grp) => ({
    grp,
    cx: grp.reduce((acc, g) => acc + g.x, 0) / grp.length,
    cy: grp.reduce((acc, g) => acc + g.y, 0) / grp.length,
  }));

  for (const qd of quarterDomes) {
    if (isInNonTrackZone(qd.cx, qd.cy)) continue;
    const gY = localGapY(qd.cx, qd.cy);
    const companionMain = clusterCenters
      .filter((mc) => Math.abs(mc.cy - qd.cy) <= Math.max(medianLampR * 5.5, qd.size * 1.8) && Math.abs(mc.cx - qd.cx) <= Math.max(medianLampR * 24, qd.size * 7.5))
      .sort((a, b) => Math.hypot(a.cx - qd.cx, a.cy - qd.cy) - Math.hypot(b.cx - qd.cx, b.cy - qd.cy))[0];

    const domeDx = Math.max(qd.size * 2.2, medianLampR * 6.5);
    const domeDy = Math.min(Math.max(qd.size * 2.1, medianLampR * 6.0), gY * 0.42);
    const shCands = textGrid
      .queryBox(qd.cx - domeDx, qd.cy - domeDy, qd.cx + domeDx, qd.cy + domeDy)
      .filter((t) => {
        if (usedSignalTexts.has(t.id) || claimedNonSignalTextIds.has(t.id)) return false;
        if (isInNonTrackZone(t.x, t.y) || isProseNoteText(t.clean) || isNearDrawingNumber(t.x, t.y)) return false;
        const c = t.clean.trim();
        if (!/^SH[-\s]?[1-9]\d{0,2}[A-D]?$/i.test(c) && !/^[1-9]\d?$/.test(c)) return false;
        const shDigits = c.replace(/^SH[-\s]?/i, '').replace(/[A-D]$/i, '');
        if (isNearChainagePrefix(shDigits, t.x, t.y)) return false;
        const distToDome = Math.hypot((t.x - qd.cx) * 1.5, t.y - qd.cy);
        if (companionMain && !/^SH/i.test(c)) {
          const distToMain = Math.hypot((t.x - companionMain.cx) * 1.5, t.y - companionMain.cy);
          if (distToMain < distToDome * 0.78) return false;
          // Exclude tokens centered in the Calling-On middle gap strictly closer to midpoint
          const midCoX = (companionMain.cx + qd.cx) * 0.5;
          if (Math.abs(t.x - midCoX) < Math.abs(t.x - qd.cx) * 0.65 && Math.abs(t.x - qd.cx) > qd.size * 1.2) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const shBoostA = /^SH/i.test(a.clean) ? -14 * localScale : /^\d{2,3}$/.test(a.clean.trim()) && a.layer !== 'OCR_TEXT' ? -8 * localScale : /^\d{2,3}$/.test(a.clean.trim()) ? -4 * localScale : 0;
        const shBoostB = /^SH/i.test(b.clean) ? -14 * localScale : /^\d{2,3}$/.test(b.clean.trim()) && b.layer !== 'OCR_TEXT' ? -8 * localScale : /^\d{2,3}$/.test(b.clean.trim()) ? -4 * localScale : 0;
        const dA = Math.hypot((a.x - qd.cx) * 2.0, a.y - qd.cy) + shBoostA;
        const dB = Math.hypot((b.x - qd.cx) * 2.0, b.y - qd.cy) + shBoostB;
        return dA - dB;
      });

    const shTok = shCands[0];
    if (!shTok) {
      reviewCandidates.push({
        id: `rev_sh_${reviewCandidates.length + 1}`,
        x: qd.cx,
        y: qd.cy,
        minX: qd.minX,
        maxX: qd.maxX,
        minY: qd.minY,
        maxY: qd.maxY,
        isShunt: true,
        reasonCodes: ['MISSING_SHUNT_LABEL'],
      });
      continue;
    }

    // Queue Pass-2 zoomed verification if coarse sheet OCR only yielded a 1-digit label (e.g. "8" truncated from "18")
    if (shTok.layer === 'OCR_TEXT' && /^\d$/.test(shTok.clean.trim())) {
      reviewCandidates.push({
        id: `rev_sh_${reviewCandidates.length + 1}`,
        x: qd.cx,
        y: qd.cy,
        minX: qd.minX,
        maxX: qd.maxX,
        minY: qd.minY,
        maxY: qd.maxY,
        isShunt: true,
        reasonCodes: ['TRUNCATED_SHUNT_OCR'],
      });
    }

    const rawClean = shTok.clean.trim().toUpperCase();
    const normSh = rawClean.startsWith('SH') ? rawClean.replace(/^SH[-\s]?/, 'SH') : `SH${rawClean}`;
    if (signals.some((s) => s.isShunt && s.label.toUpperCase() === normSh && Math.hypot(s.x - qd.cx, s.y - qd.cy) < 24 * localScale)) {
      usedSignalTexts.add(shTok.id);
      continue;
    }

    usedSignalTexts.add(shTok.id);
    const { stem, hostRail } = resolveStemAndHostRail(qd.cx, qd.cy, qd.blockSource);
    const postFacing: 'RIGHT' | 'LEFT' | undefined = companionMain
      ? companionMain.cx > qd.cx
        ? 'RIGHT'
        : 'LEFT'
      : stem && Math.abs(qd.cx - stem.x) >= medianLampR * 0.8
        ? qd.cx > stem.x
          ? 'RIGHT'
          : 'LEFT'
        : typeof qd.cornerX === 'number' && Math.abs(qd.cx - qd.cornerX) >= medianLampR * 0.4
          ? qd.cx > qd.cornerX
            ? 'RIGHT'
            : 'LEFT'
          : undefined;
    const footTag = findNearestFootTag(qd.cx, qd.cy, hostRail?.railId, postFacing, true, false);
    const line = hostRail?.lineName ? hostRail.lineName : findNearestLine(qd.cx, qd.cy, qd.blockSource);
    signals.push({
      id: `sig_${signals.length + 1}`,
      label: normSh,
      rawLabel: rawClean,
      x: qd.cx,
      y: qd.cy,
      layer: qd.layer,
      blockSource: qd.blockSource || 'SHUNT_QUARTER_DOME',
      aspects: ['Position Light'],
      aspectPatternText: `Shunt Quarter-Dome (${qd.dotCount || 2} lights)`,
      facing: postFacing || footTag?.facing || 'UNKNOWN',
      directionLabel: footTag ? footTag.directionLabel : 'Unknown',
      postFacing,
      hostRailId: hostRail?.railId,
      line,
      sectionType: 'Station Section',
      signalType: 'Shunt',
      footTag,
      isDotted: false,
      isShunt: true,
      isCallingOn: false,
      isLss: false,
      confidence: 0.9,
    });
  }

  // Fallback for open 2-4 dot clusters lacking a polygon quarter-dome
  const visitedSmall = new Array(smallDotCircles.length).fill(false);
  for (let i = 0; i < smallDotCircles.length; i++) {
    if (visitedSmall[i]) continue;
    visitedSmall[i] = true;
    const grp = [smallDotCircles[i]];
    const queue = [i];
    while (queue.length > 0) {
      const cur = smallDotCircles[queue.shift()!];
      for (let j = 0; j < smallDotCircles.length; j++) {
        if (visitedSmall[j]) continue;
        const other = smallDotCircles[j];
        if (Math.hypot(cur.x - other.x, cur.y - other.y) <= Math.max(cur.r, other.r, medianLampR * 0.35) * 8.0) {
          visitedSmall[j] = true;
          queue.push(j);
          grp.push(other);
        }
      }
    }
    if (grp.length < 1 || grp.length > 6) continue;
    const sx = grp.reduce((a, g) => a + g.x, 0) / grp.length;
    const sy = grp.reduce((a, g) => a + g.y, 0) / grp.length;
    if (isInNonTrackZone(sx, sy)) continue;
    if (quarterDomes.some((qd) => Math.hypot(qd.cx - sx, qd.cy - sy) <= qd.size * 1.4)) continue;
    if (
      clusterCenters.some(
        (mc) => mc.grp.length >= 2 && Math.hypot(mc.cx - sx, mc.cy - sy) <= Math.max(medianLampR * 4.5, 6 * localScale)
      )
    ) {
      continue;
    }
    if (signals.some((s) => Math.hypot(s.x - sx, s.y - sy) < medianLampR * 5)) continue;

    const nearbyShText = textGrid
      .queryRadius(sx, sy, Math.max(20 * localScale, medianLampR * 8))
      .filter((t) => !usedSignalTexts.has(t.id) && !claimedNonSignalTextIds.has(t.id) && Math.hypot(t.x - sx, t.y - sy) <= Math.max(20 * localScale, medianLampR * 8))
      .sort((a, b) => Math.hypot(a.x - sx, a.y - sy) - Math.hypot(b.x - sx, b.y - sy))
      .find((t) => /^SH[-\s]?\d+[A-D]?$/i.test(t.clean));
    if (!nearbyShText) continue;
    usedSignalTexts.add(nearbyShText.id);
    const label = nearbyShText.clean.toUpperCase().replace(/^SH[-]?/, 'SH');
    const { stem: dotStem, hostRail } = resolveStemAndHostRail(sx, sy, grp[0].blockSource);
    const dotFacing: 'RIGHT' | 'LEFT' | undefined =
      dotStem && Math.abs(sx - dotStem.x) >= medianLampR * 0.8
        ? sx > dotStem.x
          ? 'RIGHT'
          : 'LEFT'
        : undefined;
    const footTag = findNearestFootTag(sx, sy, hostRail?.railId, dotFacing, true, false);
    const line = hostRail?.lineName ? hostRail.lineName : findNearestLine(sx, sy, grp[0].blockSource);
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
      hostRailId: hostRail?.railId,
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

  // Fallback for explicit SH labels whose position-light dots are filled or merged into a CAD block
  for (const t of allTexts) {
    if (usedSignalTexts.has(t.id) || claimedNonSignalTextIds.has(t.id)) continue;
    if (isInNonTrackZone(t.x, t.y) || isProseNoteText(t.clean) || isNearDrawingNumber(t.x, t.y)) continue;
    const cleanSh = t.clean.trim();
    if (!/^SH[-\s]?[1-9]\d{0,2}[A-D]?$/i.test(cleanSh)) continue;
    const shDigits = cleanSh.replace(/^SH[-\s]?/i, '').replace(/[A-D]$/i, '');
    if (isNearChainagePrefix(shDigits, t.x, t.y)) continue;
    const normSh = cleanSh.toUpperCase().replace(/^SH[-\s]?/, 'SH');
    if (signals.some((s) => s.isShunt && (s.label.toUpperCase() === normSh || Math.hypot(s.x - t.x, s.y - t.y) <= medianLampR * 6))) {
      continue;
    }
    if (
      clusterCenters.some(
        (mc) => mc.grp.length >= 2 && Math.hypot(mc.cx - t.x, mc.cy - t.y) <= Math.max(medianLampR * 5.0, 7 * localScale)
      )
    ) {
      continue;
    }
    const { stem: shStem, hostRail: shRail } = resolveStemAndHostRail(t.x, t.y);
    const onTrackOrStem =
      Boolean(shStem) ||
      (shRail && Math.abs(t.y - shRail.y) <= localGapY(t.x, t.y) * 0.45) ||
      rfidGrid.queryRadius(t.x, t.y, 35 * localScale).some((rt) => rt.roleCode === 'S' || rt.roleCode === 'X' || rt.roleCode === 'N');
    if (!onTrackOrStem) continue;

    usedSignalTexts.add(t.id);
    const shFacing: 'RIGHT' | 'LEFT' | undefined =
      shStem && Math.abs(t.x - shStem.x) >= medianLampR * 0.8
        ? t.x > shStem.x
          ? 'RIGHT'
          : 'LEFT'
        : undefined;
    const footTag = findNearestFootTag(t.x, t.y, shRail?.railId, shFacing, true, false);
    const line = shRail?.lineName ? shRail.lineName : findNearestLine(t.x, t.y);
    signals.push({
      id: `sig_${signals.length + 1}`,
      label: normSh,
      rawLabel: cleanSh,
      x: t.x,
      y: t.y,
      layer: t.layer,
      blockSource: 'SHUNT_EXPLICIT_LABEL',
      aspects: ['Position Light'],
      aspectPatternText: 'Shunt Position Light (Explicit Label)',
      facing: shFacing || footTag?.facing || 'UNKNOWN',
      directionLabel: footTag ? footTag.directionLabel : 'Unknown',
      postFacing: shFacing,
      hostRailId: shRail?.railId,
      line,
      sectionType: 'Station Section',
      signalType: 'Shunt',
      footTag,
      isDotted: false,
      isShunt: true,
      isCallingOn: false,
      isLss: false,
      confidence: 0.78,
    });
  }

  // -------------------------------------------------------------------------
  // 3B. Match Main Signal-Head Clusters (multi-aspect first, with PostStem + QuarterDome assembly facing)
  // -------------------------------------------------------------------------
  const sortedSignalClusters = [...signalClusters].sort((a, b) => b.length - a.length || a[0].x - b[0].x);

  const labelSpecificityScore = (clean: string): number => {
    const c = clean.trim();
    if (/^(?:S?[1-9]\d{3}\([12]\)?)$/i.test(c)) return 40;
    if (/^(?:S?[1-9]\d{3})$/i.test(c)) return 26;
    if (/\//.test(c)) return 22;
    if (/^(?:ID|D|GS|IB|SH)/i.test(c)) return 16;
    if (/^S\d/i.test(c)) return 14;
    if (/^\d+\s*(?:ID|D|A|CO)$/i.test(c)) return 10;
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
    if (
      grp.length === 1 &&
      ((grp[0].blockSource === 'LINE_OCTAGON' &&
        rfidGrid.queryRadius(cx, cy, Math.max(12 * localScale, avgR * 4.5)).length > 0) ||
        textGrid
          .queryRadius(cx, cy, Math.max(20 * localScale, avgR * 4.5))
          .some((t) => /^\d{2,}(?:\([12]\))?AC$/i.test(t.clean.trim())))
    ) {
      continue;
    }

    const gY = localGapY(cx, cy);
    const maxLabelDy = Math.min(medianLampR * 12, gY * 0.44);
    const companionQd = quarterDomes
      .filter((qd) => Math.abs(qd.cy - cy) <= Math.max(medianLampR * 5.5, qd.size * 1.8) && Math.abs(qd.cx - cx) <= Math.max(medianLampR * 24, qd.size * 7.5))
      .sort((a, b) => Math.hypot(a.cx - cx, a.cy - cy) - Math.hypot(b.cx - cx, b.cy - cy))[0];
    const headStemRes = resolveStemAndHostRail(cx, cy, blockSource);
    const qdStemRes = companionQd ? resolveStemAndHostRail(companionQd.cx, companionQd.cy, companionQd.blockSource || blockSource) : undefined;
    const stem =
      qdStemRes?.stem && qdStemRes.hostRail && (!headStemRes.stem || Math.abs(qdStemRes.stem.midY - cy) <= Math.max(12 * localScale, gY * 0.48))
        ? qdStemRes.stem
        : headStemRes.stem;
    const hostRail =
      qdStemRes?.stem && qdStemRes.hostRail && (!headStemRes.stem || Math.abs(qdStemRes.stem.midY - cy) <= Math.max(12 * localScale, gY * 0.48))
        ? qdStemRes.hostRail
        : headStemRes.hostRail;

    // Geometric post facing: lamps extend outward from Quarter-Dome / Calling-On / Mast Stem toward traffic direction
    const maxLampR = Math.max(...grp.map((g) => g.r));
    const largeLamps = grp.filter((g) => g.r >= maxLampR * 0.78);
    const smallCoLamps = grp.filter((g) => g.r <= maxLampR * 0.72);
    let postFacing: 'RIGHT' | 'LEFT' | undefined;
    if (companionQd && Math.abs(cx - companionQd.cx) >= medianLampR * 1.4) {
      postFacing = cx > companionQd.cx ? 'RIGHT' : 'LEFT';
    } else if (largeLamps.length >= 1 && smallCoLamps.length >= 1) {
      const lCx = largeLamps.reduce((a, b) => a + b.x, 0) / largeLamps.length;
      const sCx = smallCoLamps.reduce((a, b) => a + b.x, 0) / smallCoLamps.length;
      if (Math.abs(lCx - sCx) >= maxLampR * 1.0) {
        postFacing = lCx > sCx ? 'RIGHT' : 'LEFT';
      }
    } else if (stem && Math.abs(cx - stem.x) >= medianLampR * 1.1) {
      postFacing = cx > stem.x ? 'RIGHT' : 'LEFT';
    }

    const searchR = Math.max(
      avgR * 18,
      medianLampR * 15,
      companionQd ? Math.min(medianLampR * 26, Math.abs(cx - companionQd.cx) * 0.95) : 0
    );
    const nearbyRaw = textGrid
      .queryBox(cx - searchR, cy - maxLabelDy, cx + searchR, cy + maxLabelDy)
      .filter(
        (t) =>
          !usedSignalTexts.has(t.id) &&
          !claimedNonSignalTextIds.has(t.id) &&
          !isInNonTrackZone(t.x, t.y) &&
          !isProseNoteText(t.clean) &&
          Math.abs(t.y - cy) <= maxLabelDy &&
          Math.hypot(t.x - cx, t.y - cy) <= searchR
      );
    const nearbyCoBases = new Set(
      nearbyRaw
        .map((t) => t.clean.trim().toUpperCase().match(/^(\d+)(?:A|CO)$/i)?.[1])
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
      if (specs.length === 1 && specs[0].isCallingOn) continue;
      // Recover OCR-split 'I' + 'D01' -> 'ID01' when adjacent on the same text baseline
      let effectiveSpecs = specs;
      if (specs.length === 1 && /^D\d+[A-Z]?$/i.test(specs[0].normalizedLabel)) {
        const adjI = nearby.find(
          (nt) =>
            nt.id !== t.id &&
            !usedSignalTexts.has(nt.id) &&
            /^[I1]$/i.test(nt.clean.trim()) &&
            Math.abs(nt.y - t.y) <= Math.max(4 * localScale, 3.0) &&
            t.x - nt.x > 0 &&
            t.x - nt.x <= Math.max(14 * localScale, 12.0)
        );
        if (adjI) {
          effectiveSpecs = [{ normalizedLabel: `ID${specs[0].normalizedLabel.slice(1)}`, isCallingOn: false }];
        }
      }
      const notDottedBlock = !/doted/i.test(blockSource || '');
      const distantFromHead = Math.hypot(t.x - cx, t.y - cy) > Math.max(25 * localScale, medianLampR * 8);
      const allAlreadyClaimed =
        notDottedBlock &&
        distantFromHead &&
        effectiveSpecs.every((sp) => claimedMainLabels.has(sp.normalizedLabel.toUpperCase()));
      if (!allAlreadyClaimed) {
        primaryMatch = { token: t, specs: effectiveSpecs };
        break;
      }
    }

    const isDottedHead = Boolean((blockSource || '').toLowerCase().includes('doted'));
    const anchorX = stem ? stem.x : companionQd ? companionQd.cx : cx;
    const footTag = findNearestFootTag(anchorX, cy, hostRail?.railId, postFacing, false, isDottedHead);

    if (!primaryMatch && grp.length >= 2) {
      const specialLabel = nearby.find(
        (t) =>
          !usedSignalTexts.has(t.id) &&
          !/T$/i.test(t.clean) &&
          !/^\d{1,2}$/.test(t.clean) &&
          /^(?:SH\s*\d+[A-D]?|(?:S|D|ID)?\d+\/(?:ID|D|S|C)\d+[A-D]?|S[-]?\d+(?:\s*(?:ID|D|[A-C]|CO))?)$/i.test(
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
        const fallbackCoTok = nearby.find((t) => {
          if (usedSignalTexts.has(t.id)) return false;
          const sp = tryParseSignalTokens(t, true);
          return Boolean(sp && sp.length === 1 && sp[0].isCallingOn && Math.abs(t.y - cy) <= Math.max(medianLampR * 5.2, gY * 0.48));
        });
        const fallbackCoNorm = fallbackCoTok ? tryParseSignalTokens(fallbackCoTok, true)?.[0]?.normalizedLabel : undefined;
        if (fallbackCoTok && fallbackCoNorm && (footTag || hostRail || grp.length >= 3)) {
          const coBaseNum = fallbackCoNorm.replace(/^S/i, '').match(/^(\d{1,3})(?:A|CO)$/i)?.[1];
          if (coBaseNum) {
            const parentLbl = ensureStationSPrefix(coBaseNum);
            if (!claimedMainLabels.has(parentLbl.toUpperCase())) {
              callingOnMatch = { token: fallbackCoTok, norm: fallbackCoNorm };
              primaryMatch = {
                token: fallbackCoTok,
                specs: [{ normalizedLabel: parentLbl, isCallingOn: false, compoundRole: 'stop' }],
              };
            }
          }
        }
      }
      if (!primaryMatch) {
        const dupReview =
          reviewCandidates.some((rc) => !rc.isShunt && Math.hypot(rc.x - cx, rc.y - cy) <= Math.max(5 * medianLampR, 8 * localScale)) ||
          signals.some((sg) => !sg.isShunt && Math.hypot(sg.x - cx, sg.y - cy) <= Math.max(5 * medianLampR, 8 * localScale));
        if (!dupReview) {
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
        }
        continue;
      }
    }

    if (!primaryMatch) continue;
    // Match Calling-on token ONLY if on the same vertical track band and numeric base-compatible with primaryMatch
    if (!callingOnMatch && !isDottedHead) {
      const hostBase = extractBaseSignalNum(primaryMatch.specs[0].normalizedLabel);
      const coYLimit = Math.max(medianLampR * 5.5, gY * 0.48);
      for (const t of nearby) {
        if (usedSignalTexts.has(t.id)) continue;
        if (Math.abs(t.y - cy) > coYLimit) continue;
        const specs = tryParseSignalTokens(t, true);
        if (!specs || specs.length !== 1 || !specs[0].isCallingOn) continue;
        const coNorm = specs[0].normalizedLabel;
        const coBase = extractBaseSignalNum(coNorm);
        const ocrTruncatedMatch = Boolean(hostBase && coBase && (hostBase === coBase || hostBase === `5${coBase}`));
        if (hostBase && coBase && !ocrTruncatedMatch) continue;
        callingOnMatch = { token: t, norm: coNorm };
        break;
      }
    }
    const firstSpec = primaryMatch.specs[0];
    if (grp.length === 1 && /^SH[-]?\d+/i.test(firstSpec.normalizedLabel)) continue;

    const isDotted = isDottedHead;
    const hasJri = grp.some((g) => g.hasJunctionRouteIndicator);
    const jriDir = grp.find((g) => g.junctionRouteDirection)?.junctionRouteDirection;
    const isAutoMarker =
      Boolean(blockSource && /\bAUTO\b/i.test(blockSource)) ||
      /^[1-9]\d{3}(?:\([12]\))?$/i.test(firstSpec.normalizedLabel.replace(/^S/, ''));
    const line = hostRail?.lineName ? hostRail.lineName : findNearestLine(cx, cy, blockSource);
    const facing = postFacing || (footTag && footTag.roleCode !== 'T' ? footTag.facing : 'UNKNOWN');
    const directionLabel =
      facing !== 'UNKNOWN'
        ? facing === 'RIGHT'
          ? kmIncreasesRight
            ? 'Nominal'
            : 'Reverse'
          : kmIncreasesRight
            ? 'Reverse'
            : 'Nominal'
        : footTag
          ? footTag.directionLabel
          : 'Unknown';

    let stationTag: string | undefined;
    if (isDotted) {
      if (leftAdjStation && Math.abs(cx - leftAdjStation.x) < 220 * scaleFactor) stationTag = leftAdjStation.name;
      else if (rightAdjStation && Math.abs(cx - rightAdjStation.x) < 220 * scaleFactor) stationTag = rightAdjStation.name;
    }

    if (callingOnMatch && primaryMatch.specs.length > 0) {
      const mainBase = primaryMatch.specs[0].normalizedLabel.match(/^S(\d{1,3})$/i)?.[1];
      const coSm = callingOnMatch.norm.match(/^S(\d{1,2}A)$/i);
      if (coSm && mainBase) {
        if (mainBase === `5${coSm[1].replace(/A$/i, '')}`) {
          callingOnMatch.norm = `5${coSm[1]}`;
        } else if (mainBase === coSm[1].replace(/A$/i, '')) {
          callingOnMatch.norm = coSm[1];
        }
      }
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
            : isAutoMarker
              ? 'Automatic Section'
              : cls.sectionType;
      const excludeRed = sp.compoundRole === 'distant' || effectiveSection === 'Absolute Block';
      const extracted = extractAspectsFromChambers(grp, false, excludeRed);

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
        aspects: extracted.aspects,
        aspectPatternText: extracted.aspectPatternText,
        hasJunctionRouteIndicator: hasJri,
        junctionRouteDirection: jriDir,
        isAutomaticMarker: isAutoMarker,
        facing,
        directionLabel,
        postFacing,
        hostRailId: hostRail?.railId,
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
          postFacing,
          hostRailId: hostRail?.railId,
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
    } else if (!callingOnMatch && !isDotted && primaryMatch.specs.length === 1) {
      // Recover Calling-On <N>A on compound horizontal posts when (C) ring + Calling-On lamp exist on the arm
      const stopBaseNum = primaryMatch.specs[0].normalizedLabel.match(/^S(\d{1,3})$/i)?.[1];
      if (stopBaseNum) {
        const armMinX = Math.min(cx, anchorX, headMinX) - medianLampR * 2;
        const armMaxX = Math.max(cx, anchorX, headMaxX) + medianLampR * 2;
        const cMarker = textGrid
          .queryBox(armMinX, cy - maxLabelDy * 0.45, armMaxX, cy + maxLabelDy * 0.45)
          .find(
            (t) =>
              t.layer !== 'OCR_TEXT' &&
              t.layer !== 'SIG_OCR' &&
              t.layer !== 'DWG_OCR' &&
              t.clean.trim().toUpperCase() === 'C' &&
              Math.hypot(t.x - cx, t.y - cy) <= Math.max(22 * localScale, medianLampR * 12)
          );
        const garbledCoTok = nearbyRaw.find(
          (t) => !usedSignalTexts.has(t.id) && /^[S35\$]?A$/i.test(t.clean.trim()) && t.clean.trim().length === 2
        );
        const hasCoCircleEvidence =
          (grp.length >= 3 && (smallCoLamps.length >= 1 || (cMarker && grp.some((g) => Math.hypot(g.x - cMarker.x, g.y - cMarker.y) <= medianLampR * 4.5)))) ||
          (cMarker && detectedCircles.some((c) => c !== undefined && Math.abs(c.y - cy) <= medianLampR * 2.5 && Math.hypot(c.x - cMarker.x, c.y - cMarker.y) <= medianLampR * 4.5 && c.r >= medianLampR * 0.55));
        if ((cMarker || garbledCoTok) && hasCoCircleEvidence) {
          const coLabel = `${stopBaseNum}A`;
          if (!claimedMainLabels.has(coLabel.toUpperCase())) {
            claimedMainLabels.add(coLabel.toUpperCase());
            if (garbledCoTok) usedSignalTexts.add(garbledCoTok.id);
            signals.push({
              id: `sig_${signals.length + 1}`,
              label: coLabel,
              rawLabel: coLabel,
              postGroupId,
              x: garbledCoTok?.x ?? cMarker?.x ?? cx,
              y: garbledCoTok?.y ?? cy,
              layer: garbledCoTok?.layer || layer,
              blockSource: 'CALLING-ON',
              aspects: ['Miniature'],
              aspectPatternText: 'Calling-on Miniature (C)',
              facing,
              directionLabel,
              postFacing,
              hostRailId: hostRail?.railId,
              line,
              sectionType: 'Station Section',
              signalType: 'Calling-on',
              footTag,
              isDotted: false,
              isShunt: false,
              isCallingOn: true,
              isLss: false,
              confidence: 0.88,
            });
          }
        } else if (!claimedMainLabels.has(`${stopBaseNum}A`)) {
          // If a main stop signal has smaller companion Calling-on lamp circles on its arm but no text hit yet, queue a targeted arm OCR crop
          const armLamps = [
            ...smallCoLamps.map((g) => ({ x: g.x, y: g.y, r: g.r })),
            ...detectedCircles.filter(
              (c) =>
                c.r >= medianLampR * 0.46 &&
                c.r <= medianLampR * 0.78 &&
                Math.abs(c.y - cy) <= medianLampR * 2.2 &&
                Math.abs(c.x - cx) >= medianLampR * 1.6 &&
                Math.abs(c.x - cx) <= medianLampR * 12 &&
                !quarterDomes.some((qd) => c.x >= qd.minX - 1 && c.x <= qd.maxX + 1 && c.y >= qd.minY - 1 && c.y <= qd.maxY + 1)
            ),
          ];
          if (armLamps.length >= 1) {
            const armX = armLamps.reduce((a, b) => a + b.x, 0) / armLamps.length;
            const armY = armLamps.reduce((a, b) => a + b.y, 0) / armLamps.length;
            const coDup =
              reviewCandidates.some((rc) => Math.hypot(rc.x - armX, rc.y - armY) <= Math.max(5 * medianLampR, 8 * localScale)) ||
              signals.some((sg) => sg.isCallingOn && Math.hypot(sg.x - armX, sg.y - armY) <= Math.max(8 * medianLampR, 12 * localScale));
            if (!coDup && reviewCandidates.filter((rc) => rc.id.startsWith('rev_co_')).length < 16) {
              reviewCandidates.push({
                id: `rev_co_${reviewCandidates.length + 1}`,
                x: armX,
                y: armY,
                minX: Math.min(armX - medianLampR * 2, ...armLamps.map((a) => a.x - a.r)),
                maxX: Math.max(armX + medianLampR * 2, ...armLamps.map((a) => a.x + a.r)),
                minY: Math.min(armY - medianLampR * 2, ...armLamps.map((a) => a.y - a.r)),
                maxY: Math.max(armY + medianLampR * 2, ...armLamps.map((a) => a.y + a.r)),
                isShunt: false,
                reasonCodes: ['MISSING_CALLING_ON_LABEL'],
              });
            }
          }
        }
      }
    }

    // Align co-located Stage 3A shunt on the same horizontal arm onto the Main head's stem rail/line
    if (companionQd && hostRail) {
      const coShunt = signals.find(
        (sg) => sg.isShunt && Math.hypot(sg.x - companionQd.cx, sg.y - companionQd.cy) <= Math.max(4 * localScale, medianLampR * 3)
      );
      if (coShunt) {
        coShunt.hostRailId = hostRail.railId;
        coShunt.line = line;
        if (!coShunt.footTag && footTag) coShunt.footTag = footTag;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3C. Verified Signal Text Fallback (e.g. filled/non-chord heads, compound labels)
  // -------------------------------------------------------------------------
  const chamberTotal = detectedCircles.length + quarterDomes.length;
  for (const t of allTexts) {
    if (usedSignalTexts.has(t.id) || claimedNonSignalTextIds.has(t.id)) continue;
    if (isInNonTrackZone(t.x, t.y) || isProseNoteText(t.clean)) continue;
    const specs = tryParseSignalTokens(t, false);
    if (!specs || specs.length === 0) continue;

    const isOcrSource = t.layer === 'OCR_TEXT' || t.layer === 'SIG_OCR';
    const fbGapY = localGapY(t.x, t.y);
    const nearShuntSignalOrDome =
      quarterDomes.some((d) => Math.hypot(d.cx - t.x, d.cy - t.y) <= Math.max(18 * localScale, d.size * 3.2)) ||
      signals.some((s) => s.isShunt && Math.hypot(s.x - t.x, s.y - t.y) <= 26 * localScale);
    const hasMainClusterHere = signalClusters.some((grp) => {
      if (grp.length < 2) return false;
      const gcx = grp.reduce((a, g) => a + g.x, 0) / grp.length;
      const gcy = grp.reduce((a, g) => a + g.y, 0) / grp.length;
      return Math.hypot(gcx - t.x, gcy - t.y) <= Math.max(16 * localScale, medianLampR * 10);
    });
    const isAllCallingOn = specs.every((sp) => sp.isCallingOn);
    const coFallbackBase = isAllCallingOn ? extractBaseSignalNum(specs[0].normalizedLabel) : null;
    const hostNearCallingOn = isAllCallingOn
      ? signals.find(
          (s) =>
            !s.isCallingOn &&
            !s.isShunt &&
            Math.abs(s.y - t.y) <= Math.max(medianLampR * 6.5, fbGapY * 0.5) &&
            Math.hypot(s.x - t.x, s.y - t.y) <= Math.max(24 * localScale, medianLampR * 18) &&
            (!coFallbackBase || extractBaseSignalNum(s.label) === coFallbackBase)
        )
      : undefined;

    // Hard Shunt Halo Lock: never promote bare/OCR text near a Quarter-Dome/Shunt into Home/Starter unless a 2+ lamp main cluster exists (still allow Calling-on backed by its host signal)
    if (
      nearShuntSignalOrDome &&
      !hasMainClusterHere &&
      !hostNearCallingOn &&
      specs.every((sp) => !sp.normalizedLabel.startsWith('SH'))
    ) {
      continue;
    }

    const nearbyPostOccupied = signals.some(
      (s) => !s.isCallingOn && !s.isShunt && Math.abs(s.y - t.y) <= fbGapY * 0.45 && Math.hypot(s.x - t.x, s.y - t.y) <= Math.max(22 * localScale, medianLampR * 10)
    );
    const hasCircleEvidence = detectedCircles.some(
      (c) => Math.hypot(c.x - t.x, c.y - t.y) <= Math.max(22 * localScale, medianLampR * 12)
    );
    const hasSRfidEvidence = rfidGrid
      .queryRadius(t.x, t.y, Math.max(26 * localScale, medianLampR * 14))
      .some((rt) => rt.roleCode === 'S' && Math.abs(rt.y - t.y) <= fbGapY * 0.55);
    const hasNearbyChamberOrTag = Boolean(hostNearCallingOn) || (!nearbyPostOccupied && (hasCircleEvidence || hasSRfidEvidence));
    if (isOcrSource && chamberTotal > 0 && !hasNearbyChamberOrTag) continue;
    if (!isOcrSource && isAllCallingOn && chamberTotal > 0 && !hasNearbyChamberOrTag) continue;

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
            (sp.isCallingOn && s.isCallingOn && Math.hypot(s.x - t.x, s.y - t.y) < 28 * localScale) ||
            (s.postGroupId !== fbPostGroupId &&
              s.isCallingOn === sp.isCallingOn &&
              !s.isShunt &&
              Math.hypot(s.x - t.x, s.y - t.y) < 16 * localScale)
        )
      ) {
        continue;
      }

      const { stem: fbStem, hostRail: fbHostRail } = resolveStemAndHostRail(t.x, t.y, t.blockSource);
      const fbCompanionQd = quarterDomes
        .filter((qd) => Math.abs(qd.cy - t.y) <= Math.max(medianLampR * 5.0, qd.size * 2.0) && Math.abs(qd.cx - t.x) <= Math.max(medianLampR * 22, qd.size * 7.5))
        .sort((a, b) => Math.hypot(a.cx - t.x, a.cy - t.y) - Math.hypot(b.cx - t.x, b.cy - t.y))[0];
      const fbPostFacing: 'RIGHT' | 'LEFT' | undefined =
        fbCompanionQd && Math.abs(t.x - fbCompanionQd.cx) >= medianLampR * 1.4
          ? t.x > fbCompanionQd.cx
            ? 'RIGHT'
            : 'LEFT'
          : fbStem && Math.abs(t.x - fbStem.x) >= medianLampR * 1.1
            ? t.x > fbStem.x
              ? 'RIGHT'
              : 'LEFT'
            : undefined;
      const line = fbHostRail?.lineName ? fbHostRail.lineName : findNearestLine(t.x, t.y, t.blockSource);
      const cls = classifySignalType(sp.normalizedLabel, t.blockSource, line);
      const effectiveSection =
        sp.compoundRole === 'stop'
          ? 'Station Section'
          : sp.compoundRole === 'distant'
            ? 'Absolute Block'
            : cls.sectionType;
      if (cls.isCallingOn && isDotted) continue;

      const footTag = findNearestFootTag(t.x, t.y, fbHostRail?.railId, fbPostFacing, cls.isShunt, isDotted);
      // Gate text-only running signals lacking graphic post evidence (circle, stem, or native S-tag on same rail)
      if (
        !cls.isShunt &&
        !isDotted &&
        chamberTotal > 0 &&
        !hasCircleEvidence &&
        !fbStem &&
        (isOcrSource || footTag?.roleCode !== 'S')
      ) {
        continue;
      }
      const fbFacing = fbPostFacing || (footTag && footTag.roleCode !== 'T' ? footTag.facing : 'UNKNOWN');
      const fbDirection =
        fbFacing !== 'UNKNOWN'
          ? fbFacing === 'RIGHT'
            ? kmIncreasesRight
              ? 'Nominal'
              : 'Reverse'
            : kmIncreasesRight
              ? 'Reverse'
              : 'Nominal'
          : footTag
            ? footTag.directionLabel
            : 'Unknown';
      const nearbyChambers = circleAspects.filter(
        (c) =>
          Math.abs(c.y - t.y) <= Math.max(12 * localScale, medianLampR * 5) &&
          Math.abs(c.x - t.x) <= Math.max(28 * localScale, medianLampR * 12)
      );
      const excludeRedFb = sp.compoundRole === 'distant' || effectiveSection === 'Absolute Block';
      const fbExtracted = extractAspectsFromChambers(nearbyChambers, cls.isCallingOn, excludeRedFb);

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
        aspects: fbExtracted.aspects,
        aspectPatternText: fbExtracted.aspectPatternText,
        facing: fbFacing,
        directionLabel: fbDirection,
        postFacing: fbPostFacing,
        hostRailId: fbHostRail?.railId,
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
      const shDigits = normSh.match(/^SH(\d+)/)?.[1];
      if (shDigits && isNearChainagePrefix(shDigits, t.x, t.y)) continue;
      if (shDigits && Number(shDigits) > 199 && shDigits.endsWith('0')) {
        const baseSh = `SH${shDigits.slice(0, -1)}`;
        if (allTexts.some((other) => other.id !== t.id && other.clean.toUpperCase().replace(/^SH[-\s]?/, 'SH') === baseSh)) {
          continue;
        }
      }
      if (
        clusterCenters.some(
          (mc) => mc.grp.length >= 2 && Math.hypot(mc.cx - t.x, mc.cy - t.y) <= Math.max(medianLampR * 5.0, 7 * localScale)
        )
      ) {
        continue;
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
  // 3D. Rail-Locked Traffic Facing Resolution (Post Geometry + Same-Rail Arrows/Tags + D->Home Physics)
  // -------------------------------------------------------------------------
  const yBandTol = Math.max(4 * localScale, Math.min(Math.max(s1.effectiveHeight * 0.11, 10), measuredTrackGapY * 0.55));
  const trackVoteKey = (lineName: string, y: number, hostRailId?: number): string =>
    hostRailId
      ? `RAIL_${hostRailId}`
      : lineName === 'MAIN LINE'
        ? `MAIN@${Math.round(y / Math.max(12 * localScale, measuredTrackGapY * 0.85))}`
        : lineName;
  const lineFacingVotes = new Map<string, { right: number; left: number }>();
  const addSigVote = (sig: DetectedSignal, dir: 'RIGHT' | 'LEFT', weight = 1) => {
    const vk = trackVoteKey(sig.line, sig.y, sig.hostRailId);
    const entry = lineFacingVotes.get(vk) || { right: 0, left: 0 };
    if (dir === 'RIGHT') entry.right += weight;
    else entry.left += weight;
    lineFacingVotes.set(vk, entry);
  };

  for (const [railId, mv] of marginRailVotes.entries()) {
    if (mv.right === mv.left) continue;
    const vk = `RAIL_${railId}`;
    const entry = lineFacingVotes.get(vk) || { right: 0, left: 0 };
    entry.right += mv.right;
    entry.left += mv.left;
    lineFacingVotes.set(vk, entry);
  }
  for (const [mLine, mv] of marginArrowVotes.entries()) {
    if (mv.right === mv.left) continue;
    const lineEntry = lineFacingVotes.get(mLine) || { right: 0, left: 0 };
    lineEntry.right += mv.right;
    lineEntry.left += mv.left;
    lineFacingVotes.set(mLine, lineEntry);
  }

  for (const s of signals) {
    if (s.isShunt || s.isCallingOn || s.isDotted || s.line.includes('LOOP')) continue;
    if (s.postFacing) {
      addSigVote(s, s.postFacing, 5);
    } else if (s.facing !== 'UNKNOWN') {
      const sameRailTag = !s.hostRailId || !s.footTag?.hostRailId || s.hostRailId === s.footTag.hostRailId;
      addSigVote(s, s.facing, sameRailTag && s.footTag?.roleCode === 'S' ? 2 : 1);
    }
  }

  const sameTrack = (a: DetectedSignal, b: DetectedSignal): boolean => {
    if (a.hostRailId && b.hostRailId) {
      if (a.hostRailId === b.hostRailId) return true;
      const rA = trackRailMap.get(a.hostRailId);
      const rB = trackRailMap.get(b.hostRailId);
      if (rA && rB) {
        const overlapX = Math.min(rA.maxX, rB.maxX) - Math.max(rA.minX, rB.minX);
        const minSpan = Math.min(rA.maxX - rA.minX, rB.maxX - rB.minX);
        return Math.abs(rA.y - rB.y) <= Math.max(4 * localScale, localGapY(a.x, a.y) * 0.24) && overlapX < minSpan * 0.35;
      }
      return false;
    }
    return Math.abs(a.y - b.y) <= localGapY(a.x, a.y) * 0.56;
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
        sameTrack(s, distSig) &&
        extractBaseSignalNum(s.label || s.rawLabel) === distNum &&
        Math.abs(s.x - distSig.x) > 10
    );
    if (innerSig) {
      const inferred: 'RIGHT' | 'LEFT' = innerSig.x > distSig.x ? 'RIGHT' : 'LEFT';
      addSigVote(distSig, inferred, 6);
      addSigVote(innerSig, inferred, 6);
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
          sameTrack(s, distSig) &&
          extractBaseSignalNum(s.label || s.rawLabel) === distNum
      )
      .sort((a, b) => Math.abs(a.y - distSig.y) - Math.abs(b.y - distSig.y))[0];
    if (homeSig && Math.abs(homeSig.x - distSig.x) > 10) {
      const inferred: 'RIGHT' | 'LEFT' = homeSig.x > distSig.x ? 'RIGHT' : 'LEFT';
      addSigVote(homeSig, inferred, 4);
      addSigVote(distSig, inferred, 4);
    }
  }

  const lineFacingMap = new Map<string, 'RIGHT' | 'LEFT'>();
  const strongRailConsensus = new Map<string, 'RIGHT' | 'LEFT'>();
  for (const [vk, v] of lineFacingVotes.entries()) {
    if (v.right !== v.left) {
      const win: 'RIGHT' | 'LEFT' = v.right > v.left ? 'RIGHT' : 'LEFT';
      lineFacingMap.set(vk, win);
      if (Math.abs(v.right - v.left) >= 4) {
        strongRailConsensus.set(vk, win);
      }
    }
  }

  // Fallback inference for rails without strong geometric/tag consensus
  for (const s of signals) {
    if (s.facing !== 'UNKNOWN') continue;
    const vk = trackVoteKey(s.line, s.y, s.hostRailId);
    if (lineFacingMap.has(vk) || s.line.includes('LOOP')) continue;

    const bandSignals = signals.filter(
      (c) => !c.isShunt && !c.isDotted && sameTrack(c, s)
    );
    const bandDist = bandSignals.find((c) => c.sectionType === 'Absolute Block');
    const bandStops = bandSignals.filter((c) => c.sectionType === 'Station Section' && !c.isCallingOn);
    if (bandDist && bandStops.length > 0) {
      const stopMeanX = bandStops.reduce((a, b) => a + b.x, 0) / bandStops.length;
      if (Math.abs(stopMeanX - bandDist.x) > 15) {
        lineFacingMap.set(vk, stopMeanX > bandDist.x ? 'RIGHT' : 'LEFT');
        continue;
      }
    }
    if (/\b(?:DN|DOWN)\b/i.test(s.line)) {
      lineFacingMap.set(vk, kmIncreasesRight ? 'RIGHT' : 'LEFT');
    } else if (/\bUP\b/i.test(s.line)) {
      lineFacingMap.set(vk, kmIncreasesRight ? 'LEFT' : 'RIGHT');
    } else if (bandSignals.length >= 2) {
      const bandMeanX = bandSignals.reduce((a, b) => a + b.x, 0) / bandSignals.length;
      const distCountLeft = bandSignals.filter((c) => c.x < layoutMidX && (c.sectionType === 'Absolute Block' || /^S\d{3,4}/.test(c.label))).length;
      const distCountRight = bandSignals.filter((c) => c.x > layoutMidX && (c.sectionType === 'Absolute Block' || /^S\d{3,4}/.test(c.label))).length;
      lineFacingMap.set(vk, distCountLeft !== distCountRight ? (distCountLeft > distCountRight ? 'RIGHT' : 'LEFT') : (bandMeanX < layoutMidX ? 'RIGHT' : 'LEFT'));
    }
  }

  const updateDirLabel = (f: 'RIGHT' | 'LEFT'): 'Nominal' | 'Reverse' =>
    f === 'RIGHT' ? (kmIncreasesRight ? 'Nominal' : 'Reverse') : (kmIncreasesRight ? 'Reverse' : 'Nominal');

  for (const s of signals) {
    const vk = trackVoteKey(s.line, s.y, s.hostRailId);
    const votes = lineFacingVotes.get(vk);
    const strongCons = !s.line.includes('LOOP') && !s.isShunt && !s.isDotted ? strongRailConsensus.get(vk) : undefined;
    const minSideVotes = votes ? Math.min(votes.right, votes.left) : 0;
    const maxSideVotes = votes ? Math.max(votes.right, votes.left) : 0;
    const overwhelmingConsensus = Boolean(
      strongCons && maxSideVotes >= 12 && minSideVotes <= Math.floor(maxSideVotes * 0.25)
    );
    // Align weak/cross-track RFID outliers ONLY when physical post geometry & S-tag do not provide a clear local direction
    if (
      strongCons &&
      s.facing !== 'UNKNOWN' &&
      s.facing !== strongCons &&
      !s.postFacing &&
      !(s.footTag && s.footTag.roleCode !== 'T' && s.footTag.facing === s.facing) &&
      overwhelmingConsensus
    ) {
      s.facing = strongCons;
      s.directionLabel = updateDirLabel(strongCons);
    }
    if (s.facing === 'UNKNOWN') {
      // Infer facing strictly from same-rail RFID triangle flow or same-rail neighbor topology (never blind layoutMidX)
      let inferred = lineFacingMap.get(vk);
      if (!inferred) {
        const bandCands = signals.filter((c) => c.id !== s.id && !c.isShunt && c.facing !== 'UNKNOWN' && sameTrack(c, s));
        const rightVotes = bandCands.filter((c) => c.facing === 'RIGHT').length;
        const leftVotes = bandCands.filter((c) => c.facing === 'LEFT').length;
        if (rightVotes > leftVotes && rightVotes >= 2) inferred = 'RIGHT';
        else if (leftVotes > rightVotes && leftVotes >= 2) inferred = 'LEFT';
      }
      if (inferred) {
        s.facing = inferred;
        s.directionLabel = updateDirLabel(inferred);
      }
    }
    // Re-sync footTag after signal facing stabilizes so S-role same-direction footTags never stay missing/inverted
    if (
      s.facing !== 'UNKNOWN' &&
      (!s.footTag ||
        s.footTag.roleCode === 'T' ||
        (s.footTag.facing !== 'UNKNOWN' && s.footTag.facing !== s.facing))
    ) {
      const lockedFt = findNearestFootTag(s.x, s.y, s.hostRailId, s.facing, s.isShunt, s.isDotted);
      if (lockedFt) {
        s.footTag = lockedFt;
      } else if (s.footTag && s.footTag.facing !== 'UNKNOWN' && s.footTag.facing !== s.facing) {
        s.footTag = undefined;
      }
    }
    // Only sync hostRailId to S-role footTag when no closer rail sits between signal head and footRail (no cross-track jumps)
    if (!s.isShunt && s.footTag?.roleCode === 'S' && s.footTag.hostRailId && s.footTag.hostRailId !== s.hostRailId) {
      const footRail = trackRailMap.get(s.footTag.hostRailId);
      const curRail = s.hostRailId ? trackRailMap.get(s.hostRailId) : undefined;
      const interveningRail = footRail
        ? trackRails.some(
            (r) =>
              r.railId !== footRail.railId &&
              r.railId !== s.hostRailId &&
              r.y > Math.min(s.y, footRail.y) + 1 &&
              r.y < Math.max(s.y, footRail.y) - 1
          )
        : false;
      if (
        footRail &&
        !interveningRail &&
        (!curRail || Math.abs(s.y - footRail.y) <= Math.max(12 * localScale, measuredTrackGapY * 0.55))
      ) {
        s.hostRailId = s.footTag.hostRailId;
        s.line = findNearestLine(s.x, footRail.y, s.blockSource) || footRail.lineName || s.line;
      }
    }
  }

  // Sync co-located compound Shunts onto their host post Main signal rail & line
  for (const s of signals) {
    if (!s.isShunt) continue;
    const hostMain = signals.find(
      (m) =>
        !m.isShunt &&
        !m.isCallingOn &&
        m.hostRailId &&
        Math.abs(m.y - s.y) <= Math.max(medianLampR * 3.5, 8 * localScale) &&
        Math.abs(m.x - s.x) <= Math.max(medianLampR * 14, 48 * localScale) &&
        (!s.footTag || !m.footTag || s.footTag.id === m.footTag.id)
    );
    if (hostMain && hostMain.hostRailId && hostMain.hostRailId !== s.hostRailId) {
      s.hostRailId = hostMain.hostRailId;
      s.line = hostMain.line;
    }
  }

  // Sync Calling-on signals (e.g. 60A on S60 post) onto their matched host Main signal's postGroupId, rail, facing, and foot tag
  for (const s of signals) {
    if (!s.isCallingOn) continue;
    const coBase = extractBaseSignalNum(s.label);
    const hostMain = signals
      .filter((m) => {
        if (m.isShunt || m.isCallingOn) return false;
        if (Math.abs(m.y - s.y) > Math.max(medianLampR * 8, 24 * localScale)) return false;
        if (Math.abs(m.x - s.x) > Math.max(medianLampR * 22, 85 * localScale)) return false;
        if (coBase) {
          const mBase = extractBaseSignalNum(m.label);
          if (mBase && mBase !== coBase) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const sameRailA = s.hostRailId && a.hostRailId === s.hostRailId ? 0 : 12 * localScale;
        const sameRailB = s.hostRailId && b.hostRailId === s.hostRailId ? 0 : 12 * localScale;
        return (
          Math.hypot(a.x - s.x, (a.y - s.y) * 2.0) + sameRailA -
          (Math.hypot(b.x - s.x, (b.y - s.y) * 2.0) + sameRailB)
        );
      })[0];
    if (hostMain) {
      for (const other of signals) {
        if (other.id !== hostMain.id && other.callingOnLabel?.toUpperCase() === s.label.toUpperCase()) {
          other.callingOnLabel = undefined;
        }
      }
      if (hostMain.postGroupId) s.postGroupId = hostMain.postGroupId;
      hostMain.callingOnLabel = s.label;
      s.hostRailId = hostMain.hostRailId;
      s.line = hostMain.line;
      if (hostMain.facing !== 'UNKNOWN') {
        s.facing = hostMain.facing;
        s.directionLabel = hostMain.directionLabel;
        s.postFacing = hostMain.postFacing;
      }
      if (hostMain.footTag) s.footTag = hostMain.footTag;
    }
  }

  // Sync Calling-On signal facing with its parent Main Stop signal on the same post
  for (const s of signals) {
    if (!s.isCallingOn || !s.postGroupId) continue;
    const parent = signals.find((p) => !p.isCallingOn && p.postGroupId === s.postGroupId);
    if (parent && parent.facing !== 'UNKNOWN') {
      s.facing = parent.facing;
      s.directionLabel = parent.directionLabel;
      if (parent.hostRailId && !s.hostRailId) s.hostRailId = parent.hostRailId;
      if (parent.footTag && !s.footTag) s.footTag = parent.footTag;
    }
  }

  for (const tag of rfidTags) {
    // Keep Turnout [T] boxes neutral until traversed along an actual Stage 4 route
    if (tag.facing === 'UNKNOWN' && tag.roleCode !== 'T') {
      const tagLine = findNearestLine(tag.x, tag.y, tag.blockSource);
      const inferred =
        lineFacingMap.get(trackVoteKey(tagLine, tag.y, tag.hostRailId)) ||
        (/\b(?:DN|DOWN)\b/i.test(tagLine) ? (kmIncreasesRight ? 'RIGHT' : 'LEFT') : /\bUP\b/i.test(tagLine) ? (kmIncreasesRight ? 'LEFT' : 'RIGHT') : undefined) ||
        (tag.x < layoutMidX ? 'RIGHT' : 'LEFT');
      if (inferred) {
        tag.facing = inferred;
        tag.directionLabel = updateDirLabel(inferred);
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
