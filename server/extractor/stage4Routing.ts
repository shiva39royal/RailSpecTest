import {
  KAVACH_SPEC_TABLES,
  createEmptyMetadata,
  createEmptyTables,
} from '../../src/spec/kavachSpecSchema';
import {
  deriveMovementAuthorityFromExitAspect,
  isCellEmpty,
  normalizePointLabel,
} from '../../src/engine/kavachEngine';
import type {
  CadDocumentData,
  ComponentRelationship,
  DocumentMetadata,
  ExtractedComponent,
  ExtractionSettings,
  KavachTableId,
  TableRowRecord,
} from '../../src/types/project';
import type {
  ATagResetInfo,
  DetectedRfidTag,
  DetectedSignal,
  DeterministicCadExtraction,
  OcrAnchorHint,
  SimpleItem,
} from './types';
import type { Stage1Structure } from './stage1Structure';
import type { Stage2Anchors } from './stage2Anchors';
import type { Stage3SignalsResult } from './stage3Signals';

function makeTableRow(
  tableId: KavachTableId,
  rowIndex: number,
  values: Record<string, string>,
  calculatedKeys: Set<string>,
  sourceTrace: string
): TableRowRecord {
  const specDef = KAVACH_SPEC_TABLES.find((t) => t.id === tableId)!;
  const cells: Record<string, string> = {};
  const cellMeta: TableRowRecord['cellMeta'] = {};

  for (const col of specDef.columns) {
    const raw = (values[col.key] ?? '').trim();
    cells[col.key] = raw;
    if (isCellEmpty(raw)) {
      cellMeta[col.key] = { source: 'missing' };
    } else {
      cellMeta[col.key] = {
        source: calculatedKeys.has(col.key) ? 'calculated' : 'extracted',
        originalValue: raw,
        trace: sourceTrace,
      };
    }
  }

  return {
    rowId: `${tableId}_cad_r${rowIndex + 1}_${Date.now().toString(36)}`,
    cells,
    cellMeta,
    sourceTrace,
  };
}

function deriveDynamicAspectPairs(
  entry: DetectedSignal,
  exit: DetectedSignal | undefined,
  settings: ExtractionSettings,
  isTurnoutRoute = false
): Array<{ aspectEntry: string; aspectExit: string; ma: string; osSpeed: string }> {
  const entrySet = new Set(entry.aspects.length > 0 ? entry.aspects : ['Green', 'Yellow', 'Red']);
  const exitSet = new Set(exit && exit.aspects.length > 0 ? exit.aspects : ['Green', 'Double Yellow', 'Yellow', 'Red']);
  const normalOs = entry.isCallingOn
    ? String(settings.multiTurnoutSpeedKmph || 15)
    : isTurnoutRoute
      ? String(settings.singleTurnoutSpeedKmph || 30)
      : 'MPS';
  const isLoopRoute = entry.line.toUpperCase().includes('LOOP') || (exit?.line.toUpperCase().includes('LOOP') ?? false);

  if (entry.isCallingOn || entry.signalType === 'Calling-on') {
    return [
      {
        aspectEntry: 'Miniature',
        aspectExit: exitSet.has('Red') ? 'Red' : 'Nil',
        ma: deriveMovementAuthorityFromExitAspect(exitSet.has('Red') ? 'Red' : 'Nil'),
        osSpeed: String(settings.multiTurnoutSpeedKmph || 15),
      },
    ];
  }

  const pairs: Array<{ aspectEntry: string; aspectExit: string; ma: string; osSpeed: string }> = [];
  const seen = new Set<string>();
  const addPair = (eAsp: string, xAsp: string, speed: string) => {
    const k = `${eAsp}|${xAsp}`;
    if (seen.has(k)) return;
    seen.add(k);
    pairs.push({
      aspectEntry: eAsp,
      aspectExit: xAsp,
      ma: deriveMovementAuthorityFromExitAspect(xAsp),
      osSpeed: speed,
    });
  };

  const entryHas = (a: string) => entrySet.has(a);
  const exitHas = (a: string) => exitSet.has(a);

  if (entryHas('Green')) {
    if (exitHas('Green')) addPair('Green', 'Green', normalOs);
    if (exitHas('Double Yellow')) addPair('Green', 'Double Yellow', normalOs);
    if (!exitHas('Green') && !exitHas('Double Yellow')) {
      addPair('Green', exitHas('Yellow') ? 'Yellow' : 'Nil', normalOs);
    }
  }

  if (entryHas('Double Yellow')) {
    if (exitHas('Double Yellow')) addPair('Double Yellow', 'Double Yellow', normalOs);
    if (exitHas('Yellow')) addPair('Double Yellow', 'Yellow', normalOs);
    if (!exitHas('Double Yellow') && !exitHas('Yellow')) {
      addPair('Double Yellow', exitHas('Green') ? 'Green' : 'Nil', normalOs);
    }
  }

  if (entryHas('Yellow')) {
    if (exit?.isLss) {
      addPair('Yellow', 'Red', isLoopRoute ? '30' : normalOs);
    } else {
      if (exitHas('Yellow')) addPair('Yellow', 'Yellow', isLoopRoute ? '30' : normalOs);
      if (exitHas('Red')) addPair('Yellow', 'Red', isLoopRoute ? '30' : normalOs);
      if (exitHas('Double Yellow') && !exitHas('Yellow') && !exitHas('Red')) {
        addPair('Yellow', 'Double Yellow', normalOs);
      }
      if (pairs.filter((p) => p.aspectEntry === 'Yellow').length === 0) {
        addPair('Yellow', exitHas('Red') ? 'Red' : 'Nil', isLoopRoute ? '30' : normalOs);
      }
    }
  }

  if (entryHas('Red')) {
    addPair('Red', 'Nil', '15');
  }

  if (pairs.length === 0) {
    addPair('', '', normalOs);
  }

  return pairs;
}

function computeConsecutiveTagDistance(
  prev: DetectedRfidTag,
  cur: DetectedRfidTag
): { segMeters: number | null; usedPrevMeters?: number; usedCurMeters?: number } {
  const prevCands: number[] = [];
  if (typeof prev.loc2Meters === 'number') prevCands.push(prev.loc2Meters);
  if (typeof prev.loc1Meters === 'number') prevCands.push(prev.loc1Meters);
  if (prevCands.length === 0 && typeof prev.absMeters === 'number') prevCands.push(prev.absMeters);

  const curCands: number[] = [];
  if (typeof cur.loc1Meters === 'number') curCands.push(cur.loc1Meters);
  if (typeof cur.loc2Meters === 'number') curCands.push(cur.loc2Meters);
  if (curCands.length === 0 && typeof cur.absMeters === 'number') curCands.push(cur.absMeters);

  if (prevCands.length === 0 || curCands.length === 0) {
    return { segMeters: null };
  }

  let bestDiff = Infinity;
  let bestPrev = prevCands[0];
  let bestCur = curCands[0];
  for (const pm of prevCands) {
    for (const cm of curCands) {
      const diff = Math.abs(cm - pm);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestPrev = pm;
        bestCur = cm;
      }
    }
  }

  return {
    segMeters: Math.round(bestDiff),
    usedPrevMeters: bestPrev,
    usedCurMeters: bestCur,
  };
}

/**
 * Stage 4: Builds Start-to-End Arrow-Ordered Routes (expanding co-located compound
 * '/' signal posts into separate routes), Relationships, Metadata & All RDSO Tables.
 */
export function runStage4RoutingAndTables(
  cad: CadDocumentData,
  fileName: string,
  settings: ExtractionSettings,
  s1: Stage1Structure,
  s2: Stage2Anchors,
  s3: Stage3SignalsResult
): DeterministicCadExtraction {
  const {
    allTexts,
    layoutMidX,
    scaleFactor,
    localScale,
    mainStation,
    leftAdjStation,
    rightAdjStation,
    turnoutJunctions,
    isInNonTrackZone,
  } = s1;
  const { rfidTags, kmIncreasesRight, points, tins, trackCircuits, lcGates, foulingMarks } = s2;
  const { signals, reviewCandidates, yBandTol, extractBaseSignalNum } = s3;

  // 1. Complete Deduplicated ExtractedComponent List
  const components: ExtractedComponent[] = [];
  for (const s of signals) {
    components.push({
      id: s.id,
      label: s.label,
      category: 'signal',
      subType: s.signalType,
      direction: s.directionLabel,
      chainageKm: s.footTag?.chainageKm,
      absoluteLocationMeters: s.footTag?.absMeters,
      layer: s.layer,
      pageOrLayout: 'Model Space',
      properties: {
        signalType: s.signalType,
        sectionType: s.sectionType,
        line: s.line,
        aspects: s.aspects.join(', '),
        aspectPattern: s.aspectPatternText,
        footTag: s.footTag?.label || '',
        facing: s.facing,
        postGroupId: s.postGroupId || '',
        ...(s.callingOnLabel ? { callingOnSignal: s.callingOnLabel } : {}),
        ...(s.stationTag ? { adjacentStation: s.stationTag } : {}),
      },
      relatedIds: s.footTag ? [s.footTag.id] : [],
      confidence: s.confidence,
      sourceTrace: `${s.layer} (X:${Math.round(s.x)}, Y:${Math.round(s.y)})`,
    });
  }

  for (const r of rfidTags) {
    components.push({
      id: r.id,
      label: r.label,
      category: 'rfid_tag',
      subType: r.roleName,
      direction: r.directionLabel,
      chainageKm: r.chainageKm,
      absoluteLocationMeters: r.absMeters,
      layer: r.layer,
      pageOrLayout: 'Model Space',
      properties: {
        roleCode: r.roleCode,
        facing: r.facing,
        isFoulingMark: r.isFoulingMark ? 'Yes' : 'No',
        ...(typeof r.loc1Meters === 'number' ? { loc1Meters: String(r.loc1Meters) } : {}),
        ...(typeof r.loc2Meters === 'number' ? { loc2Meters: String(r.loc2Meters) } : {}),
      },
      relatedIds: [],
      confidence: 0.95,
      sourceTrace: `CAD (X:${Math.round(r.x)}, Y:${Math.round(r.y)})`,
    });
  }

  for (const p of points) {
    components.push({
      id: p.id,
      label: p.label,
      category: 'point',
      subType: p.subType,
      direction: 'Both',
      layer: p.layer,
      pageOrLayout: 'Model Space',
      properties: {},
      relatedIds: [],
      confidence: 0.92,
      sourceTrace: `CAD (X:${Math.round(p.x)}, Y:${Math.round(p.y)})`,
    });
  }

  for (const tin of tins) {
    components.push({
      id: tin.id,
      label: tin.label,
      category: 'tin',
      subType: tin.subType,
      direction: 'Unknown',
      layer: tin.layer,
      pageOrLayout: 'Model Space',
      properties: {},
      relatedIds: [],
      confidence: 0.92,
      sourceTrace: `CAD (X:${Math.round(tin.x)}, Y:${Math.round(tin.y)})`,
    });
  }

  for (const tc of trackCircuits) {
    components.push({
      id: tc.id,
      label: tc.label,
      category: 'track_circuit',
      subType: tc.subType,
      direction: 'Unknown',
      layer: tc.layer,
      pageOrLayout: 'Model Space',
      properties: {},
      relatedIds: [],
      confidence: 0.88,
      sourceTrace: `CAD (X:${Math.round(tc.x)}, Y:${Math.round(tc.y)})`,
    });
  }

  for (const lc of lcGates) {
    components.push({
      id: lc.id,
      label: lc.label,
      category: 'lc_gate',
      subType: lc.subType,
      direction: 'Both',
      layer: lc.layer,
      pageOrLayout: 'Model Space',
      properties: {},
      relatedIds: [],
      confidence: 0.88,
      sourceTrace: `CAD (X:${Math.round(lc.x)}, Y:${Math.round(lc.y)})`,
    });
  }

  for (const fm of foulingMarks) {
    components.push({
      id: fm.id,
      label: fm.label,
      category: 'shunting_limit',
      subType: fm.subType,
      direction: 'Both',
      layer: fm.layer,
      pageOrLayout: 'Model Space',
      properties: {},
      relatedIds: [],
      confidence: 0.9,
      sourceTrace: `CAD (X:${Math.round(fm.x)}, Y:${Math.round(fm.y)})`,
    });
  }

  // 2. Topological Start-to-End Ordering & Route Graph Construction
  const relationships: ComponentRelationship[] = [];
  const tables: Record<KavachTableId, TableRowRecord[]> = createEmptyTables();

  const rawRunning = signals.filter((s) => !s.isShunt);
  for (const s of rawRunning) {
    if (s.facing === 'UNKNOWN') {
      s.facing = s.x < layoutMidX ? 'RIGHT' : 'LEFT';
    }
  }

  // Determine canonical Start-to-End order per line using travel arrow direction (RIGHT: minX->maxX, LEFT: maxX->minX)
  const lineRank = (lineName: string): number => {
    const u = lineName.toUpperCase();
    if (u === 'DN MAIN LINE') return 0;
    if (u.includes('MMTS') && u.includes('D')) return 1;
    if (u.includes('DN') && u.includes('LOOP')) return 2;
    if (u.includes('COMMON') && u.includes('LOOP')) return 3;
    if (u === 'UP MAIN LINE') return 4;
    if (u.includes('MMTS') && u.includes('UP')) return 5;
    if (u.includes('UP') && u.includes('LOOP')) return 6;
    if (u.includes('LOOP')) return 7;
    return 8;
  };
  const postRoleRank = (s: DetectedSignal): number => {
    if (s.isCallingOn) return 2;
    if (s.sectionType === 'Absolute Block') return 1;
    return 0;
  };

  // Group key splits generic MAIN LINE by track Y-band so opposite directions order cleanly
  const flowGroupKey = (s: DetectedSignal): string =>
    s.line === 'MAIN LINE' ? `MAIN@${Math.round(s.y / Math.max(12 * localScale, yBandTol * 1.4))}` : s.line;

  const groupTravelDir = new Map<string, 'RIGHT' | 'LEFT'>();
  const dirVotes = new Map<string, { right: number; left: number }>();
  for (const s of rawRunning) {
    const k = flowGroupKey(s);
    const v = dirVotes.get(k) || { right: 0, left: 0 };
    if (s.facing === 'RIGHT') v.right++;
    else v.left++;
    dirVotes.set(k, v);
  }
  for (const [k, v] of dirVotes.entries()) {
    groupTravelDir.set(k, v.right >= v.left ? 'RIGHT' : 'LEFT');
  }

  const runningSignals = [...rawRunning].sort((a, b) => {
    const lr = lineRank(a.line) - lineRank(b.line);
    if (lr !== 0) return lr;
    const ga = flowGroupKey(a);
    const gb = flowGroupKey(b);
    if (ga !== gb) return ga.localeCompare(gb);
    const dir = groupTravelDir.get(ga) || a.facing;
    if (Math.abs(a.x - b.x) > 8 * localScale) {
      return dir === 'RIGHT' ? a.x - b.x : b.x - a.x;
    }
    return postRoleRank(a) - postRoleRank(b);
  });

  const nonCallingSignals = runningSignals.filter((s) => !s.isCallingOn);
  const yardSignals = runningSignals.filter((s) => !s.isDotted && s.sectionType === 'Station Section');
  const yardMinX = yardSignals.length > 0 ? Math.min(...yardSignals.map((s) => s.x)) - 20 : cad.bounds.minX;
  const yardMaxX = yardSignals.length > 0 ? Math.max(...yardSignals.map((s) => s.x)) + 20 : cad.bounds.maxX;
  const blockTins = tins.filter((tin) => tin.x < yardMinX || tin.x > yardMaxX);
  const blockTinSet = new Set(blockTins.map((t) => t.label.toUpperCase()));

  const findBlockAndAdjacentTin = (routeX: number, routeY: number): { blockTin: string; adjacentTin: string } => {
    const sideBlockTins = blockTins.filter((bt) =>
      routeX < yardMinX ? bt.x < yardMinX : routeX > yardMaxX ? bt.x > yardMaxX : true
    );
    const pool = sideBlockTins.length > 0 ? sideBlockTins : blockTins;
    const sameTrack = pool
      .filter((bt) => Math.abs(bt.y - routeY) <= yBandTol)
      .sort((a, b) => Math.abs(a.x - routeX) - Math.abs(b.x - routeX))[0];
    const oppositeTrack = pool
      .filter((bt) => Math.abs(bt.y - routeY) > yBandTol)
      .sort((a, b) => Math.abs(a.x - (sameTrack?.x ?? routeX)) - Math.abs(b.x - (sameTrack?.x ?? routeX)))[0];
    return {
      blockTin: sameTrack?.label || '',
      adjacentTin: oppositeTrack?.label || '',
    };
  };

  interface CorridorRoute {
    entry: DetectedSignal;
    exit: DetectedSignal;
    enRouteTags: DetectedRfidTag[];
    segmentDistances: Array<number | null>;
    tagSequenceStr: string;
    distanceMeters: number | null;
    aTagReset?: ATagResetInfo;
    inRoutePointsNormal: string[];
    inRoutePointsReverse: string[];
    inRouteTcs: string[];
    inRouteTins: string[];
    overlapTins: string;
    inRouteLc?: SimpleItem;
    inRouteFm?: SimpleItem;
    isCrossoverOrLoopTurnout: boolean;
  }

  const forwardRoutes: CorridorRoute[] = [];
  const seenRouteKeys = new Set<string>();

  const buildRouteBetween = (
    entry: DetectedSignal,
    exit: DetectedSignal,
    isCrossoverOrLoopTurnout: boolean
  ) => {
    if (entry.label.trim().toUpperCase() === exit.label.trim().toUpperCase()) return;
    if (entry.postGroupId && exit.postGroupId && entry.postGroupId === exit.postGroupId) return;
    const minConf = (settings as any).minSignalConfidence ?? 0.65;
    if ((entry.confidence ?? 1) < minConf || (exit.confidence ?? 1) < minConf) return;
    const routeKey = `${entry.label.toUpperCase()}->${exit.label.toUpperCase()}`;
    if (seenRouteKeys.has(routeKey)) return;
    seenRouteKeys.add(routeKey);

    const minX = Math.min(entry.x, exit.x) - 18 * scaleFactor;
    const maxX = Math.max(entry.x, exit.x) + 18 * scaleFactor;
    const minY = Math.min(entry.y, exit.y) - yBandTol;
    const maxY = Math.max(entry.y, exit.y) + yBandTol;

    const routeTags = rfidTags
      .filter((rt) => {
        if (rt.facing !== 'UNKNOWN' && rt.facing !== entry.facing) return false;
        if (rt.x < minX || rt.x > maxX || rt.y < minY || rt.y > maxY) return false;
        if (!isCrossoverOrLoopTurnout) return true;
        const dx = exit.x - entry.x;
        const frac = Math.abs(dx) > 1 ? Math.max(0, Math.min(1, (rt.x - entry.x) / dx)) : 0.5;
        const interpY = entry.y + (exit.y - entry.y) * frac;
        return Math.abs(rt.y - interpY) <= yBandTol * 1.15;
      })
      .sort((a, b) => (entry.facing === 'RIGHT' ? a.x - b.x : b.x - a.x));

    const orderedTags: DetectedRfidTag[] = [];
    if (entry.footTag) orderedTags.push(entry.footTag);
    for (const rt of routeTags) {
      if (!orderedTags.some((o) => o.id === rt.id)) orderedTags.push(rt);
    }
    if (exit.footTag && !orderedTags.some((o) => o.id === exit.footTag!.id)) {
      orderedTags.push(exit.footTag);
    }

    const seqParts: string[] = [];
    const segmentDistances: Array<number | null> = [];
    let totalDist = 0;
    let hasAllSegs = orderedTags.length >= 2;
    let aTagReset: ATagResetInfo | undefined;

    for (let i = 0; i < orderedTags.length; i++) {
      if (i === 0) {
        seqParts.push(`(0, ${orderedTags[i].label})`);
      } else {
        const prevTag = orderedTags[i - 1];
        const curTag = orderedTags[i];
        const { segMeters, usedCurMeters } = computeConsecutiveTagDistance(prevTag, curTag);
        segmentDistances.push(segMeters);
        if (segMeters !== null) {
          totalDist += segMeters;
          seqParts.push(`(${segMeters}, ${curTag.label})`);
          if (
            curTag.roleCode === 'A' &&
            typeof curTag.loc1Meters === 'number' &&
            typeof curTag.loc2Meters === 'number' &&
            !aTagReset
          ) {
            const incomingM = usedCurMeters ?? curTag.loc1Meters;
            const outgoingM = incomingM === curTag.loc1Meters ? curTag.loc2Meters : curTag.loc1Meters;
            const correction = Math.abs(outgoingM - incomingM);
            let dirAfter: 'Nominal' | 'Reverse' = entry.directionLabel === 'Reverse' ? 'Reverse' : 'Nominal';
            if (curTag.directionResetNote) {
              if (/to\s+Reverse/i.test(curTag.directionResetNote)) dirAfter = 'Reverse';
              else if (/to\s+Nominal/i.test(curTag.directionResetNote)) dirAfter = 'Nominal';
            } else if (i + 1 < orderedTags.length) {
              const nextTag = orderedTags[i + 1];
              if (typeof nextTag.absMeters === 'number') {
                dirAfter = nextTag.absMeters >= outgoingM ? 'Nominal' : 'Reverse';
              }
            }
            aTagReset = {
              tag: curTag,
              startDistMeters: totalDist,
              correctionMeters: correction,
              directionAfterAdj: dirAfter,
            };
          }
        } else {
          hasAllSegs = false;
          seqParts.push(`(?, ${curTag.label})`);
        }
      }
    }

    const directDist =
      typeof entry.footTag?.absMeters === 'number' && typeof exit.footTag?.absMeters === 'number'
        ? Math.abs(exit.footTag.absMeters - entry.footTag.absMeters)
        : null;
    const distanceMeters = hasAllSegs ? totalDist : directDist;

    const rdx = exit.x - entry.x;
    const rdy = exit.y - entry.y;
    const rLen = Math.hypot(rdx, rdy);
    const Lx = rLen > 1e-4 ? rdx / rLen : entry.facing === 'RIGHT' ? 1 : -1;
    const Ly = rLen > 1e-4 ? rdy / rLen : 0;

    const routePointsWithMeta: Array<{ label: string; distAlong: number; position: 'Normal' | 'Reverse' }> = [];
    const seenRoutePtLabels = new Set<string>();

    for (const p of points) {
      const vx = p.x - entry.x;
      const vy = p.y - entry.y;
      const distAlong = vx * Lx + vy * Ly;
      const perpDist = Math.abs(-Ly * vx + Lx * vy);
      if (distAlong < -10 * scaleFactor || distAlong > rLen + 10 * scaleFactor) continue;
      const maxPerp = isCrossoverOrLoopTurnout ? yBandTol * 2.2 : yBandTol * 1.3;
      if (perpDist > maxPerp) continue;
      const normLabel = normalizePointLabel(p.label);
      if (normLabel === '-' || seenRoutePtLabels.has(normLabel)) continue;
      seenRoutePtLabels.add(normLabel);

      let nearestTag: DetectedRfidTag | null = null;
      let minTagDist = Infinity;
      for (const rt of rfidTags) {
        const tagVx = rt.x - entry.x;
        const tagVy = rt.y - entry.y;
        if (Math.abs(-Ly * tagVx + Lx * tagVy) > yBandTol * 2.5) continue;
        const d = Math.hypot(rt.x - p.x, rt.y - p.y);
        if (d < minTagDist) {
          minTagDist = d;
          nearestTag = rt;
        }
      }

      let Tx = Lx;
      let Ty = Ly;
      if (nearestTag && minTagDist < 250 * scaleFactor) {
        if (nearestTag.facing === 'RIGHT') { Tx = 1; Ty = 0; }
        else if (nearestTag.facing === 'LEFT') { Tx = -1; Ty = 0; }
        else if (nearestTag.directionLabel === 'Nominal') { Tx = entry.facing === 'RIGHT' ? 1 : -1; Ty = 0; }
        else if (nearestTag.directionLabel === 'Reverse') { Tx = entry.facing === 'RIGHT' ? -1 : 1; Ty = 0; }
      } else {
        Tx = isCrossoverOrLoopTurnout ? -Lx : Lx;
        Ty = isCrossoverOrLoopTurnout ? -Ly : Ly;
      }
      const dot = Lx * Tx + Ly * Ty;
      routePointsWithMeta.push({ label: normLabel, distAlong, position: dot >= 0 ? 'Normal' : 'Reverse' });
    }

    routePointsWithMeta.sort((a, b) => a.distAlong - b.distAlong);
    const normalPoints = routePointsWithMeta.filter((pt) => pt.position === 'Normal').map((pt) => pt.label);
    const reversePoints = routePointsWithMeta.filter((pt) => pt.position === 'Reverse').map((pt) => pt.label);

    let resolvedTrackCircuits: string[] = [];
    if (entry.isCallingOn) {
      const approachTcs = trackCircuits
        .filter((tc) => {
          if (tc.subType === 'Axle Counter Detection Point (DP)') return false;
          const vx = tc.x - entry.x;
          const vy = tc.y - entry.y;
          const distAlong = vx * Lx + vy * Ly;
          const perpDist = Math.abs(-Ly * vx + Lx * vy);
          return distAlong <= 20 * scaleFactor && distAlong >= -120 * scaleFactor && perpDist <= yBandTol * 1.5;
        })
        .sort((a, b) => Math.hypot(a.x - entry.x, a.y - entry.y) - Math.hypot(b.x - entry.x, b.y - entry.y));
      if (approachTcs.length > 0) {
        resolvedTrackCircuits = [`${approachTcs[0].label} (Occupied)`];
      } else {
        const nearestTc = trackCircuits
          .filter((tc) => tc.subType !== 'Axle Counter Detection Point (DP)' && Math.hypot(tc.x - entry.x, tc.y - entry.y) < 140 * scaleFactor)
          .sort((a, b) => Math.hypot(a.x - entry.x, a.y - entry.y) - Math.hypot(b.x - entry.x, b.y - entry.y))[0];
        resolvedTrackCircuits = nearestTc ? [`${nearestTc.label} (Occupied)`] : [];
      }
    } else {
      const inRouteTcItems = trackCircuits
        .filter((tc) => {
          if (tc.subType === 'Axle Counter Detection Point (DP)') return false;
          const vx = tc.x - entry.x;
          const vy = tc.y - entry.y;
          const distAlong = vx * Lx + vy * Ly;
          const perpDist = Math.abs(-Ly * vx + Lx * vy);
          const maxPerp = isCrossoverOrLoopTurnout ? yBandTol * 2.2 : yBandTol * 1.3;
          return distAlong >= -15 * scaleFactor && distAlong <= rLen + 15 * scaleFactor && perpDist <= maxPerp;
        })
        .map((tc) => ({ label: tc.label, distAlong: (tc.x - entry.x) * Lx + (tc.y - entry.y) * Ly }));

      const berthingKeyword = entry.line.includes('DOWN')
        ? 'DMT'
        : entry.line.includes('UP') && entry.line.includes('LOOP')
          ? 'ULT'
          : entry.line.includes('UP')
            ? 'UMT'
            : entry.line.includes('COMMON') || entry.line.includes('LOOP')
              ? 'CLT'
              : '';
      const matchedBerthingTc = berthingKeyword
        ? trackCircuits.find((tc) => tc.label.toUpperCase() === berthingKeyword)
        : null;
      if (matchedBerthingTc && !inRouteTcItems.some((item) => item.label.toUpperCase() === matchedBerthingTc.label.toUpperCase())) {
        inRouteTcItems.push({ label: matchedBerthingTc.label, distAlong: rLen * 0.9 });
      }
      inRouteTcItems.sort((a, b) => a.distAlong - b.distAlong);
      const seenTcs = new Set<string>();
      for (const item of inRouteTcItems) {
        if (!seenTcs.has(item.label.toUpperCase())) {
          seenTcs.add(item.label.toUpperCase());
          resolvedTrackCircuits.push(item.label);
        }
      }
    }

    let resolvedRouteTins: string[] = [];
    if (!entry.isCallingOn && entry.sectionType !== 'Absolute Block') {
      const inRouteTinItems = tins
        .filter((tin) => {
          if (blockTinSet.has(tin.label.toUpperCase())) return false;
          const vx = tin.x - entry.x;
          const vy = tin.y - entry.y;
          const distAlong = vx * Lx + vy * Ly;
          const perpDist = Math.abs(-Ly * vx + Lx * vy);
          const maxPerp = isCrossoverOrLoopTurnout ? yBandTol * 2.2 : yBandTol * 1.3;
          return distAlong >= -10 * scaleFactor && distAlong <= rLen + 10 * scaleFactor && perpDist <= maxPerp;
        })
        .map((tin) => ({ label: tin.label, distAlong: (tin.x - entry.x) * Lx + (tin.y - entry.y) * Ly }));
      inRouteTinItems.sort((a, b) => a.distAlong - b.distAlong);
      const seenTins = new Set<string>();
      for (const item of inRouteTinItems) {
        if (!seenTins.has(item.label.toUpperCase())) {
          seenTins.add(item.label.toUpperCase());
          resolvedRouteTins.push(item.label);
        }
      }
    }

    let resolvedOverlapTins = '-';
    if (!entry.isCallingOn && entry.sectionType !== 'Absolute Block') {
      const overlapDistance = 180 * scaleFactor;
      const overlapPoints = points.filter((p) => {
        const vx = p.x - entry.x;
        const vy = p.y - entry.y;
        const distAlong = vx * Lx + vy * Ly;
        const perpDist = Math.abs(-Ly * vx + Lx * vy);
        return distAlong > rLen && distAlong <= rLen + overlapDistance && perpDist <= yBandTol * 1.8;
      });
      const overlapTins = tins
        .filter((tin) => {
          if (blockTinSet.has(tin.label.toUpperCase())) return false;
          const vx = tin.x - entry.x;
          const vy = tin.y - entry.y;
          const distAlong = vx * Lx + vy * Ly;
          const perpDist = Math.abs(-Ly * vx + Lx * vy);
          return distAlong > rLen && distAlong <= rLen + overlapDistance && perpDist <= yBandTol * 2.5;
        })
        .sort((a, b) => Math.hypot(a.x - exit.x, a.y - exit.y) - Math.hypot(b.x - exit.x, b.y - exit.y));

      if (overlapPoints.length > 0 && overlapTins.length >= 2) {
        const ptLabel = normalizePointLabel(overlapPoints[0].label);
        resolvedOverlapTins = `${ptLabel}(N): ${overlapTins[0].label}, ${ptLabel}(R): ${overlapTins[1].label}`;
      } else if (overlapTins.length > 0) {
        resolvedOverlapTins = overlapTins[0].label;
      }
    }

    const inRouteLc = lcGates.find((lc) => lc.x >= Math.min(entry.x, exit.x) && lc.x <= Math.max(entry.x, exit.x));
    const inRouteFm = foulingMarks.find(
      (fm) =>
        fm.x >= Math.min(entry.x, exit.x) &&
        fm.x <= Math.max(entry.x, exit.x) &&
        fm.y >= Math.min(entry.y, exit.y) - yBandTol &&
        fm.y <= Math.max(entry.y, exit.y) + yBandTol
    );

    forwardRoutes.push({
      entry,
      exit,
      enRouteTags: orderedTags,
      segmentDistances,
      tagSequenceStr: seqParts.join(', '),
      distanceMeters,
      aTagReset,
      inRoutePointsNormal: normalPoints,
      inRoutePointsReverse: reversePoints,
      inRouteTcs: resolvedTrackCircuits,
      inRouteTins: resolvedRouteTins,
      overlapTins: resolvedOverlapTins,
      inRouteLc,
      inRouteFm,
      isCrossoverOrLoopTurnout,
    });
  };

  // Expand routes along sorted Start-to-End signal order, splitting compound exit posts!
  const getCoLocatedExitSignals = (primaryExit: DetectedSignal): DetectedSignal[] => {
    const siblings = nonCallingSignals.filter(
      (cand) =>
        (primaryExit.postGroupId && cand.postGroupId === primaryExit.postGroupId) ||
        cand.id === primaryExit.id
    );
    return siblings.sort((a, b) => postRoleRank(a) - postRoleRank(b));
  };

  for (const entry of runningSignals) {
    if (entry.isDotted) continue;

    const entryNormLabel = entry.label.trim().toUpperCase();
    const entryBaseNum = extractBaseSignalNum(entryNormLabel);
    const coBase = entry.isCallingOn ? entryNormLabel.replace(/(?:A|B|C|CO)$/i, '').replace(/^C/i, '') : '';

    const downstreamCandidates = nonCallingSignals.filter((cand) => {
      if (cand.id === entry.id) return false;
      if (entry.postGroupId && cand.postGroupId && cand.postGroupId === entry.postGroupId) return false;
      const candNorm = cand.label.trim().toUpperCase();
      if (candNorm === entryNormLabel) return false;
      if (entry.isCallingOn && coBase && candNorm.replace(/^S/i, '') === coBase) return false;
      if (
        entry.sectionType === 'Station Section' &&
        cand.sectionType === 'Absolute Block' &&
        entryBaseNum &&
        extractBaseSignalNum(candNorm) === entryBaseNum
      ) {
        return false;
      }
      if (entry.isCallingOn && entry.footTag && cand.footTag && cand.footTag.id === entry.footTag.id) {
        return false;
      }
      if (entry.isCallingOn && Math.abs(cand.x - entry.x) < 25 * localScale) return false;
      if (cand.facing !== 'UNKNOWN' && cand.facing !== entry.facing) return false;
      if (Math.abs(cand.y - entry.y) > yBandTol) return false;
      return entry.facing === 'RIGHT' ? cand.x > entry.x + 8 : cand.x < entry.x - 8;
    });

    if (downstreamCandidates.length > 0) {
      downstreamCandidates.sort((a, b) => {
        const linePenaltyA = a.line === entry.line ? 0 : 12 * localScale;
        const linePenaltyB = b.line === entry.line ? 0 : 12 * localScale;
        return Math.abs(a.x - entry.x) + linePenaltyA - (Math.abs(b.x - entry.x) + linePenaltyB);
      });
      const exitSiblings = getCoLocatedExitSignals(downstreamCandidates[0]);
      if (entry.isCallingOn) {
        const stopExit = exitSiblings.find((ex) => ex.sectionType === 'Station Section') || exitSiblings[0];
        if (stopExit) buildRouteBetween(entry, stopExit, false);
      } else {
        for (const exitSig of exitSiblings) {
          buildRouteBetween(entry, exitSig, false);
        }
      }
    } else if (entry.line.includes('LOOP')) {
      const convergingCandidates = nonCallingSignals.filter((cand) => {
        if (cand.id === entry.id || cand.line.includes('LOOP')) return false;
        if (cand.facing !== 'UNKNOWN' && cand.facing !== entry.facing) return false;
        if (Math.abs(cand.y - entry.y) > yBandTol * 3.0) return false;
        const ahead = entry.facing === 'RIGHT' ? cand.x > entry.x + 8 : cand.x < entry.x - 8;
        if (!ahead) return false;
        return points.some(
          (p) =>
            p.x >= Math.min(entry.x, cand.x) - 10 &&
            p.x <= Math.max(entry.x, cand.x) + 10 &&
            p.y >= Math.min(entry.y, cand.y) - yBandTol &&
            p.y <= Math.max(entry.y, cand.y) + yBandTol
        );
      });
      if (convergingCandidates.length > 0) {
        convergingCandidates.sort((a, b) => Math.hypot(a.x - entry.x, a.y - entry.y) - Math.hypot(b.x - entry.x, b.y - entry.y));
        for (const exitSig of getCoLocatedExitSignals(convergingCandidates[0])) {
          buildRouteBetween(entry, exitSig, true);
        }
      }
    }

    if (!entry.line.includes('LOOP') && !entry.isCallingOn && entry.sectionType === 'Station Section') {
      const divergingLoopTargets = nonCallingSignals.filter((cand) => {
        if (cand.id === entry.id || !cand.line.includes('LOOP')) return false;
        if (cand.facing !== 'UNKNOWN' && cand.facing !== entry.facing) return false;
        if (Math.abs(cand.y - entry.y) > yBandTol * 3.0) return false;
        const ahead = entry.facing === 'RIGHT' ? cand.x > entry.x + 20 : cand.x < entry.x - 20;
        if (!ahead) return false;
        return points.some(
          (p) =>
            p.x >= Math.min(entry.x, cand.x) &&
            p.x <= Math.max(entry.x, cand.x) &&
            p.y >= Math.min(entry.y, cand.y) - yBandTol &&
            p.y <= Math.max(entry.y, cand.y) + yBandTol
        );
      });
      for (const loopTarget of divergingLoopTargets) {
        buildRouteBetween(entry, loopTarget, true);
      }
    }
  }

  // 3. Relationships
  let relIdx = 1;
  for (const route of forwardRoutes) {
    relationships.push({
      id: `rel_${relIdx++}`,
      type: 'signal_route',
      fromId: route.entry.id,
      fromLabel: route.entry.label,
      toId: route.exit.id,
      toLabel: route.exit.label,
      description: `Forward (${route.entry.directionLabel} / RFID ${route.entry.facing}) on ${route.entry.line}${route.isCrossoverOrLoopTurnout ? ' via Turnout (Reverse)' : ''}: ${route.enRouteTags.map((t) => t.label).join(' → ')}${route.distanceMeters !== null ? ` (${route.distanceMeters}m)` : ''}`,
    });

    if (!route.entry.isCallingOn) {
      const invertedFacing = route.entry.facing === 'RIGHT' ? 'LEFT' : 'RIGHT';
      const invertedDir = route.entry.directionLabel === 'Nominal' ? 'Reverse' : 'Nominal';
      relationships.push({
        id: `rel_${relIdx++}`,
        type: 'reverse_signal_route',
        fromId: route.exit.id,
        fromLabel: route.exit.label,
        toId: route.entry.id,
        toLabel: route.entry.label,
        description: `Reverse / TSL swapped (${invertedDir} / Inverted RFID ${invertedFacing}) on ${route.entry.line}: ${[...route.enRouteTags].reverse().map((t) => t.label).join(' → ')}`,
      });
    }
  }

  for (const s of runningSignals) {
    if (s.footTag) {
      relationships.push({
        id: `rel_${relIdx++}`,
        type: 'signal_to_foot_tag',
        fromId: s.id,
        fromLabel: s.label,
        toId: s.footTag.id,
        toLabel: s.footTag.label,
        description: `Signal Foot Tag (${s.footTag.roleCode}, ${s.footTag.directionLabel}, Facing ${s.footTag.facing})`,
      });
    }
  }

  // 4. Populate Tables 1..7 + 6B in Start-to-End Sequence
  let t1No = 1;
  let t1RowIdx = 0;
  for (const route of forwardRoutes) {
    const aspectRows = deriveDynamicAspectPairs(route.entry, route.exit, settings, route.isCrossoverOrLoopTurnout);
    const isBlockRoute = route.entry.sectionType === 'Absolute Block';
    for (const asp of aspectRows) {
      const calcSet = new Set<string>(['sNo', 'sectionType', 'signalType', 'distanceMeters', 'authorizedSpeedOs']);
      tables.table1_control.push(
        makeTableRow(
          'table1_control',
          t1RowIdx++,
          {
            sNo: String(t1No),
            entrySignal: route.entry.label,
            exitSignal: route.exit.label,
            sectionType: route.entry.sectionType,
            line: route.entry.line,
            signalType: route.entry.signalType,
            aspectEntry: asp.aspectEntry,
            aspectExit: asp.aspectExit,
            pointsNormal: route.inRoutePointsNormal.length > 0 ? route.inRoutePointsNormal.join(', ') : '-',
            pointsReverse: route.inRoutePointsReverse.length > 0 ? route.inRoutePointsReverse.join(', ') : '-',
            trackCircuitUp: route.inRouteTcs.length > 0 ? route.inRouteTcs.join(', ') : '-',
            tinsFree:
              route.entry.isCallingOn || isBlockRoute
                ? '-'
                : route.inRouteTins.length > 0
                  ? route.inRouteTins.join(', ')
                  : '-',
            tinsOverlap: route.overlapTins || '-',
            entryFootTag: route.entry.footTag?.label || '',
            enRouteTags: route.tagSequenceStr,
            distanceMeters: route.distanceMeters !== null ? String(route.distanceMeters) : '',
            movementAuthority: asp.ma,
            authorizedSpeedOs: route.isCrossoverOrLoopTurnout ? String(settings.singleTurnoutSpeedKmph) : asp.osSpeed,
          },
          calcSet,
          `Offline ${route.entry.label}→${route.exit.label}`
        )
      );
    }
    t1No++;
  }

  let lssRoutes = forwardRoutes.filter((r) => r.entry.isLss && !r.entry.isCallingOn);
  if (lssRoutes.length === 0) {
    const nonCalling = forwardRoutes.filter((r) => !r.entry.isCallingOn);
    const leftExits = nonCalling.filter((r) => r.entry.facing === 'LEFT').sort((a, b) => a.entry.x - b.entry.x);
    const rightExits = nonCalling.filter((r) => r.entry.facing === 'RIGHT').sort((a, b) => b.entry.x - a.entry.x);
    const candidates: CorridorRoute[] = [];
    if (leftExits.length > 0) candidates.push(leftExits[0]);
    if (rightExits.length > 0) candidates.push(rightExits[0]);
    lssRoutes = candidates;
  }
  for (let i = 0; i < lssRoutes.length; i++) {
    const r = lssRoutes[i];
    const movDir = r.entry.line.toUpperCase().includes('UP') ? 'UP' : 'Down';
    const lastTag = r.enRouteTags[r.enRouteTags.length - 1];
    const midX = (r.entry.x + r.exit.x) / 2;
    const { blockTin, adjacentTin } = findBlockAndAdjacentTin(midX, r.entry.y);
    const targetAdjStation = r.entry.facing === 'LEFT' ? leftAdjStation : rightAdjStation;

    tables.table2_block_section.push(
      makeTableRow(
        'table2_block_section',
        i,
        {
          lssSignal: r.entry.label,
          distanceMeters: r.distanceMeters !== null ? String(r.distanceMeters) : '',
          blockSectionTin: blockTin,
          movementDirection: movDir,
          adjacentLineTins: adjacentTin,
          nextStationId: targetAdjStation?.stationId || '',
          nextStationBorderRfid:
            lastTag && typeof lastTag.absMeters === 'number'
              ? `${lastTag.label} (${lastTag.absMeters}m)`
              : lastTag?.label || '',
          authorizedSpeed: 'MPS',
          startDistAbsReset: r.aTagReset ? String(r.aTagReset.startDistMeters) : '-',
          absLocationCorrection: r.aTagReset ? String(r.aTagReset.correctionMeters) : '-',
          locoDirectionAfterAdj: r.aTagReset ? r.aTagReset.directionAfterAdj : '-',
        },
        new Set(['distanceMeters', 'startDistAbsReset', 'absLocationCorrection']),
        `CAD LSS ${r.entry.label}`
      )
    );
  }

  const stationRangeTags = [...rfidTags].filter((t) => !t.isDotted && t.roleCode !== 'A').sort((a, b) => a.x - b.x);
  const boundaryTags: Array<{ tag: DetectedRfidTag; adjName: string }> = [];
  for (const dir of ['Nominal', 'Reverse'] as const) {
    const dirTags = stationRangeTags.filter((t) => t.directionLabel === dir);
    if (dirTags.length > 0) {
      boundaryTags.push({ tag: dirTags[0], adjName: leftAdjStation?.name || 'Adjacent Station (Left)' });
      if (dirTags.length > 1) {
        boundaryTags.push({ tag: dirTags[dirTags.length - 1], adjName: rightAdjStation?.name || 'Adjacent Station (Right)' });
      }
    }
  }
  if (boundaryTags.length === 0 && stationRangeTags.length > 0) {
    boundaryTags.push({ tag: stationRangeTags[0], adjName: leftAdjStation?.name || 'Adjacent Station (Left)' });
    if (stationRangeTags.length > 1) {
      boundaryTags.push({ tag: stationRangeTags[stationRangeTags.length - 1], adjName: rightAdjStation?.name || 'Adjacent Station (Right)' });
    }
  }
  const seenShunt = new Set<string>();
  let t3Idx = 0;
  for (const item of boundaryTags) {
    const bt = item.tag;
    if (seenShunt.has(bt.label)) continue;
    seenShunt.add(bt.label);
    const nearestTin = [...tins].sort((a, b) => Math.hypot(a.x - bt.x, a.y - bt.y) - Math.hypot(b.x - bt.x, b.y - bt.y))[0];
    tables.table3_shunting_limit.push(
      makeTableRow(
        'table3_shunting_limit',
        t3Idx++,
        {
          adjacentStationName: item.adjName,
          direction: bt.directionLabel === 'Unknown' ? 'Nominal' : bt.directionLabel,
          rfidTagNo: bt.label,
          tin: nearestTin?.label || '',
          absoluteLocationMeters:
            typeof bt.absMeters === 'number'
              ? String(bt.absMeters)
              : bt.chainageKm
                ? String(bt.chainageKm)
                : String(Math.round(bt.x)),
        },
        new Set(['absoluteLocationMeters']),
        `CAD Tag ${bt.label}`
      )
    );
  }

  const primaryRoutes = forwardRoutes.filter((r) => !r.entry.isCallingOn);
  for (let i = 0; i < primaryRoutes.length; i++) {
    const r = primaryRoutes[i];
    const isLoop =
      r.entry.line.toUpperCase().includes('LOOP') ||
      r.entry.signalType === 'Starter' ||
      r.entry.signalType === 'Adv Starter';
    tables.table4_track_profile.push(
      makeTableRow(
        'table4_track_profile',
        i,
        {
          sNo: String(i + 1),
          entrySignal: r.entry.label,
          exitSignal: r.exit.label,
          line: r.entry.line,
          turnoutSpeedKmph: isLoop ? String(settings.singleTurnoutSpeedKmph) : '-',
          turnoutStartDist: '-',
          turnoutLength: '-',
          psrTuples: '',
          engineeringGradient: '',
          averageGradient: '',
          gradientLength: '',
          lcDistance: '',
          lcId: r.inRouteLc?.label || '-',
          lcManningType: r.inRouteLc ? '' : '-',
          lcClass: r.inRouteLc ? '' : '-',
          lcAutoWhistling: r.inRouteLc ? 'Yes, Distance Based' : '-',
          trackConditionType: r.inRouteFm ? 'Fouling Mark' : '-',
          trackConditionStart: '-',
          trackConditionLength: '-',
        },
        new Set(['sNo']),
        `CAD ${r.entry.label}→${r.exit.label}`
      )
    );
  }

  const lineStartTagMap = new Map<string, string>();
  for (let i = 0; i < primaryRoutes.length; i++) {
    const r = primaryRoutes[i];
    const oheLine = mainStation?.name ? `${mainStation.name} ${r.entry.line}` : r.entry.line;
    if (!lineStartTagMap.has(oheLine) && r.entry.footTag) {
      lineStartTagMap.set(oheLine, r.entry.footTag.label);
    }
    const startTag = lineStartTagMap.get(oheLine) || r.entry.footTag?.label || '';
    const numericId = startTag.replace(/[^0-9]/g, '');
    tables.table5_tsr_route.push(
      makeTableRow(
        'table5_tsr_route',
        i,
        {
          sNo: String(i + 1),
          entrySignal: r.entry.label,
          exitSignal: r.exit.label,
          oheLine,
          oheStartRfidTag: startTag,
          tsrRouteId: numericId,
          entrySignalDistFromStart: '',
          lastPoleDistFromExit: '',
          ohePoleKmData: '',
        },
        new Set(['sNo', 'tsrRouteId']),
        `CAD ${r.entry.label}→${r.exit.label}`
      )
    );
  }

  if (settings.includeTslTables) {
    for (let i = 0; i < primaryRoutes.length; i++) {
      const r = primaryRoutes[i];
      const reversedTags = [...r.enRouteTags].reverse();
      const tslEntryFoot = reversedTags[0];
      const tslEnRoute = reversedTags.filter((t) => t.id !== r.entry.footTag?.id);
      const tslSeqParts: string[] = [];
      for (let k = 0; k < tslEnRoute.length; k++) {
        if (k === 0) {
          tslSeqParts.push(`(0, ${tslEnRoute[k].label})`);
        } else {
          const { segMeters } = computeConsecutiveTagDistance(tslEnRoute[k - 1], tslEnRoute[k]);
          tslSeqParts.push(`(${segMeters !== null ? segMeters : '?'}, ${tslEnRoute[k].label})`);
        }
      }

      tables.table6_tsl_control.push(
        makeTableRow(
          'table6_tsl_control',
          i,
          {
            tslEntrySignal: r.exit.label,
            tslExitSignal: r.entry.label,
            signalType: r.exit.signalType,
            aspectEntry: 'Red/Blank',
            aspectExit: 'Red',
            requiredRouteCommand: '',
            pointsNormal: r.inRoutePointsNormal.length > 0 ? r.inRoutePointsNormal.join(', ') : '-',
            pointsReverse: r.inRoutePointsReverse.length > 0 ? r.inRoutePointsReverse.join(', ') : '-',
            trackCircuitUp: r.inRouteTcs.length > 0 ? r.inRouteTcs.join(', ') : '',
            tinsFree:
              r.entry.sectionType === 'Absolute Block'
                ? '-'
                : r.inRouteTins.length > 0
                  ? r.inRouteTins.join(', ')
                  : '-',
            entryFootTag: tslEntryFoot?.label || '',
            enRouteTags: tslSeqParts.join(', '),
            distanceMeters: r.distanceMeters !== null ? String(r.distanceMeters) : '',
            movementAuthority: '1',
            authorizedSpeedOs: '25 / 15',
          },
          new Set(['aspectEntry', 'aspectExit', 'distanceMeters']),
          `Offline TSL ${r.exit.label}→${r.entry.label}`
        )
      );

      tables.table7_tsl_track_profile.push(
        makeTableRow(
          'table7_tsl_track_profile',
          i,
          {
            tslEntrySignal: r.exit.label,
            tslExitSignal: r.entry.label,
            turnoutSpeedKmph:
              r.isCrossoverOrLoopTurnout || r.entry.line.toUpperCase().includes('LOOP')
                ? String(settings.singleTurnoutSpeedKmph)
                : '-',
            turnoutStartDist: '-',
            turnoutLength: '-',
            psrTuples: '',
            engineeringGradient: '',
            averageGradient: '',
            gradientLength: '',
            lcDistance: '',
            lcId: r.inRouteLc?.label || '-',
            lcManningType: r.inRouteLc ? '' : '-',
            lcClass: r.inRouteLc ? '' : '-',
            lcAutoWhistling: r.inRouteLc ? 'Yes, Distance Based' : '-',
            trackConditionType: r.inRouteFm ? 'Fouling Mark' : '-',
            trackConditionStart: '-',
            trackConditionLength: '-',
          },
          new Set([]),
          `Offline TSL ${r.exit.label}→${r.entry.label}`
        )
      );
    }

    for (let i = 0; i < lssRoutes.length; i++) {
      const r = lssRoutes[i];
      const midX = (r.entry.x + r.exit.x) / 2;
      const { blockTin, adjacentTin } = findBlockAndAdjacentTin(midX, r.entry.y);
      const targetAdjStation = r.entry.facing === 'LEFT' ? leftAdjStation : rightAdjStation;
      const revStartDist =
        r.aTagReset && r.distanceMeters !== null
          ? Math.max(0, r.distanceMeters - r.aTagReset.startDistMeters)
          : null;

      tables.table6b_tsl_block.push(
        makeTableRow(
          'table6b_tsl_block',
          i,
          {
            signalForBlock: r.exit.label,
            tslBlockTin: blockTin,
            adjacentLineTins: adjacentTin,
            nextStationId: targetAdjStation?.stationId || '',
            nextStationBorderRfid: r.entry.footTag?.label || '----',
            startDistAbsReset: revStartDist !== null ? String(revStartDist) : '-',
            absLocationCorrection: r.aTagReset ? String(r.aTagReset.correctionMeters) : '-',
            locoDirectionAfterAdj: r.aTagReset
              ? r.aTagReset.directionAfterAdj === 'Nominal'
                ? 'Reverse'
                : 'Nominal'
              : '----',
          },
          new Set(['startDistAbsReset', 'absLocationCorrection']),
          `Offline TSL Block ${r.exit.label}`
        )
      );
    }
  }

  // 5. Metadata Hints & Companion Audits
  const metadataHints: Partial<DocumentMetadata> = {
    ...createEmptyMetadata(),
    rfidLayoutRef: fileName,
  };
  if (mainStation) {
    metadataHints.stationName = mainStation.name;
    metadataHints.stationCode = mainStation.code || mainStation.name;
    if (mainStation.stationId) metadataHints.stationId = mainStation.stationId;
    if (mainStation.stationKm) metadataHints.stationKm = mainStation.stationKm;
  }
  for (const t of allTexts) {
    const upper = t.clean.toUpperCase();
    const stnIdMatch = t.clean.match(/STATION\s*ID\s*[:=-]?\s*(\d{2,6})/i);
    if (stnIdMatch && !metadataHints.stationId) metadataHints.stationId = stnIdMatch[1];
    const spdMatch = t.clean.match(/(?:SECTION\s*SPEED|MPS)\s*[:=-]?\s*(\d{2,3})\s*(?:KMPH)?/i);
    if (spdMatch && !metadataHints.sectionSpeedKmph) metadataHints.sectionSpeedKmph = spdMatch[1];
    const drgMatch = t.clean.match(/(?:DRG\.?\s*NO\.?|DRAWING\s*NO\.?)\s*[:=-]?\s*([A-Z0-9/_-]{4,})/i);
    if (drgMatch && !metadataHints.drawingNo) metadataHints.drawingNo = drgMatch[1];
    const rfidRefMatch = t.clean.match(/\b(RFID[_-]TAG[_-]LAYOUT[_-][A-Z0-9._-]+)\b/i);
    if (rfidRefMatch) metadataHints.rfidLayoutRef = rfidRefMatch[1];
    if (upper.includes('DIVISION') && t.clean.length < 40 && !metadataHints.division) {
      metadataHints.division = t.clean.replace(/DIVISION\s*[:=-]?\s*/i, '').trim();
    }
    const secMatch = t.clean.match(/\bSECTION\s*[:=-]\s*([A-Z0-9\s-]{3,24})$/i);
    if (secMatch && !metadataHints.section && !/TOWARDS/i.test(t.clean)) {
      metadataHints.section = secMatch[1].trim();
    }
  }

  const missingCompanionInfo: string[] = [];
  const hasGradientText = allTexts.some((t) => /\b1\s+in\s+\d+\b|\bGRADIENT\b/i.test(t.clean));
  const hasOheMastText = allTexts.some((t) => /\bOHE\b|\bMAST\b|\bPOLE\b/i.test(t.clean));
  if (!hasGradientText) {
    missingCompanionInfo.push(
      'Engineering Gradient Index Plan not found in uploaded drawing — Engineering/Average Gradient columns in Tables 4 & 7 left empty for manual or companion-sheet entry.'
    );
  }
  if (!hasOheMastText) {
    missingCompanionInfo.push(
      'OHE Mast / Pole Layout data not found in uploaded drawing — Last Pole Distance & OHE Pole Km columns in Table 5 left empty for manual or companion-sheet entry.'
    );
  }
  if (!metadataHints.division || !metadataHints.section) {
    missingCompanionInfo.push(
      'Division / Section header fields were not printed in the drawing title block — update in Station Header Metadata before final export.'
    );
  }
  if (settings.includeTslTables) {
    missingCompanionInfo.push(
      'SIP / TOC Route Button Commands (Table 6 "Required Route Command") require the Station Interlocking Plan (SIP) companion sheet.'
    );
  }

  const corridorSummaryText = [
    `OFFLINE GEOMETRIC EXTRACTION SUMMARY (${components.length} unique components: ${signals.length} signals, ${rfidTags.length} directional RFID tags, ${points.length} turnout points, ${tins.length} TINs, ${trackCircuits.length} track circuits/axle counter DPs, ${lcGates.length} LC gates, ${foulingMarks.length} FM/SLB):`,
    `Detected Station: ${mainStation ? `${mainStation.name} (ID:${mainStation.stationId || '?'}, Km:${mainStation.stationKm || '?'})` : 'Unknown'} | Left Adj: ${leftAdjStation ? `${leftAdjStation.name} (ID:${leftAdjStation.stationId || '?'})` : '-'} | Right Adj: ${rightAdjStation ? `${rightAdjStation.name} (ID:${rightAdjStation.stationId || '?'})` : '-'}`,
    `Chainage Orientation: km ${kmIncreasesRight ? 'INCREASES left-to-right (+X = Nominal, -X = Reverse)' : 'DECREASES left-to-right (-X = Nominal, +X = Reverse)'}`,
    `SIGNALS (${signals.length}):`,
    ...signals.map(
      (s) =>
        `  - ${s.label} | Type:${s.signalType} | Section:${s.sectionType} | Line:${s.line} | Aspects:[${s.aspects.join(', ')}] | FootTag:${s.footTag?.label || 'none'} | Facing:${s.facing} (${s.directionLabel}) | Block:${s.blockSource || '-'} | X:${Math.round(s.x)},Y:${Math.round(s.y)}`
    ),
    `PRIMARY CORRIDOR ROUTES (${forwardRoutes.length} forward + ${forwardRoutes.filter((r) => !r.entry.isCallingOn).length} reverse):`,
    ...forwardRoutes.map(
      (r) =>
        `  - ${r.entry.label} -> ${r.exit.label} | Line:${r.entry.line} | Section:${r.entry.sectionType} | SigType:${r.entry.signalType} | Dist:${r.distanceMeters ?? '?'}m | Tags:${r.tagSequenceStr}${r.aTagReset ? ` | A-Tag:${r.aTagReset.tag.label} (Start:${r.aTagReset.startDistMeters}m, Corr:${r.aTagReset.correctionMeters}m, After:${r.aTagReset.directionAfterAdj})` : ''}`
    ),
  ].join('\n');

  const ocrAnchors: OcrAnchorHint[] = [];
  if (points.length === 0 && turnoutJunctions.length > 0) {
    for (const tj of turnoutJunctions.slice(0, 20)) {
      if (!isInNonTrackZone(tj.mx, tj.my)) {
        ocrAnchors.push({ id: `anc_pt_${ocrAnchors.length + 1}`, x: tj.mx, y: tj.my, kind: 'point' });
      }
    }
  }
  if (trackCircuits.length === 0 && runningSignals.length >= 2) {
    for (const r of forwardRoutes.slice(0, 20)) {
      ocrAnchors.push({
        id: `anc_tc_${ocrAnchors.length + 1}`,
        x: (r.entry.x + r.exit.x) * 0.5,
        y: (r.entry.y + r.exit.y) * 0.5,
        kind: 'track_circuit',
      });
    }
  }

  return {
    metadataHints,
    components,
    relationships,
    tables,
    corridorSummaryText,
    missingCompanionInfo,
    reviewCandidates,
    ocrAnchors,
  };
}
