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
  TrackRail,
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
  const entrySet = new Set(entry.aspects.length > 0 ? entry.aspects : ['Blank']);
  const exitSet = new Set(exit && exit.aspects.length > 0 ? exit.aspects : ['Blank']);
  const normalOs = entry.isCallingOn
    ? String(settings.multiTurnoutSpeedKmph || 15)
    : isTurnoutRoute
      ? String(settings.singleTurnoutSpeedKmph || 30)
      : 'MPS';
  const isLoopRoute = entry.line.toUpperCase().includes('LOOP') || (exit?.line.toUpperCase().includes('LOOP') ?? false);

  if (entry.isCallingOn || entry.signalType.toLowerCase().includes('calling')) {
    return [
      {
        aspectEntry: 'Miniature',
        aspectExit: exitSet.has('Red') ? 'Red' : 'Nil',
        ma: deriveMovementAuthorityFromExitAspect(exitSet.has('Red') ? 'Red' : 'Nil'),
        osSpeed: String(settings.multiTurnoutSpeedKmph || 15),
      },
    ];
  }

  const isDistantEntry = entry.signalType.toLowerCase().includes('distant');
  const isDivergingHomeRoute =
    isTurnoutRoute || (entry.signalType.toLowerCase().includes('home') && isLoopRoute);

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

  if (entryHas('Green') && !isDivergingHomeRoute) {
    if (exitHas('Green')) addPair('Green', 'Green', normalOs);
    if (exitHas('Double Yellow')) addPair('Green', 'Double Yellow', normalOs);
    if (!exitHas('Green') && !exitHas('Double Yellow')) {
      addPair('Green', exitHas('Yellow') ? 'Yellow' : 'Nil', normalOs);
    }
  }

  if (entryHas('Double Yellow') && !isDivergingHomeRoute) {
    if (exitHas('Double Yellow')) addPair('Double Yellow', 'Double Yellow', normalOs);
    if (exitHas('Yellow')) addPair('Double Yellow', 'Yellow', normalOs);
    if (!exitHas('Double Yellow') && !exitHas('Yellow')) {
      addPair('Double Yellow', exitHas('Green') ? 'Green' : 'Nil', normalOs);
    }
  }

  if (entryHas('Yellow')) {
    if (exit?.isLss) {
      addPair('Yellow', 'Red', isLoopRoute ? '30' : normalOs);
    } else if (isDivergingHomeRoute) {
      if (exitHas('Yellow')) addPair('Yellow', 'Yellow', isLoopRoute ? '30' : normalOs);
      if (exitHas('Red')) addPair('Yellow', 'Red', isLoopRoute ? '30' : normalOs);
      if (pairs.filter((p) => p.aspectEntry === 'Yellow').length === 0) {
        addPair('Yellow', exitHas('Red') ? 'Red' : 'Nil', isLoopRoute ? '30' : normalOs);
      }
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

  if (entryHas('Red') && !isDistantEntry) {
    addPair('Red', 'Nil', '15');
  }

  if (
    pairs.length === 0 &&
    (entryHas('Blank') || (!entryHas('Green') && !entryHas('Double Yellow') && !entryHas('Yellow') && !entryHas('Red')))
  ) {
    const exitAsp = exitHas('Red') ? 'Red' : 'Nil';
    pairs.push({
      aspectEntry: 'Blank',
      aspectExit: exitAsp,
      ma: '1',
      osSpeed: normalOs,
    });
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
    trackRails,
    localGapY,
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
      coordinates: { x: s.x, y: s.y },
      properties: {
        signalType: s.signalType,
        sectionType: s.sectionType,
        line: s.line,
        aspects: s.aspects.join(', '),
        aspectPattern: s.aspectPatternText,
        footTag: s.footTag?.label || '',
        facing: s.facing,
        postGroupId: s.postGroupId || '',
        ...(s.hostRailId ? { hostRailId: String(s.hostRailId) } : {}),
        ...(s.postFacing ? { postFacing: s.postFacing } : {}),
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
        ...(r.hostRailId ? { hostRailId: String(r.hostRailId) } : {}),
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
    if (u.includes('MMTS') && (u.includes('DN') || u.includes('DOWN'))) return 1;
    if (u.includes('MMTS') && u.includes('UP')) return 5;
    if (u.includes('MMTS')) return 6;
    if ((u.includes('DN') || u.includes('DOWN')) && u.includes('LOOP')) return 2;
    if (u.includes('DN') || u.includes('DOWN')) return 0;
    if (u.includes('COMMON') && u.includes('LOOP')) return 3;
    if (u.includes('UP') && u.includes('LOOP')) return 7;
    if (u.includes('UP')) return 4;
    if (u.includes('LOOP')) return 8;
    return 9;
  };
  const postRoleRank = (s: DetectedSignal): number => {
    if (s.isCallingOn) return 2;
    if (s.sectionType === 'Absolute Block') return 1;
    return 0;
  };

  const railById = new Map<number, TrackRail>();
  const logicalRailIdMap = new Map<number, number>();
  const parentOfRail = new Map<number, number>();
  for (const tr of trackRails) {
    railById.set(tr.railId, tr);
    parentOfRail.set(tr.railId, tr.railId);
  }
  const findLogicalRoot = (id: number): number => {
    let cur = id;
    while (parentOfRail.get(cur) !== cur) {
      cur = parentOfRail.get(cur) ?? cur;
    }
    return cur;
  };
  for (let i = 0; i < trackRails.length; i++) {
    for (let j = i + 1; j < trackRails.length; j++) {
      const rA = trackRails[i];
      const rB = trackRails[j];
      const midX = (Math.max(rA.minX, rB.minX) + Math.min(rA.maxX, rB.maxX)) * 0.5;
      const gap = Math.max(localGapY(midX, rA.y), localGapY(midX, rB.y), 16);
      const overlapX = Math.min(rA.maxX, rB.maxX) - Math.max(rA.minX, rB.minX);
      const minSpan = Math.min(rA.maxX - rA.minX, rB.maxX - rB.minX);
      if (Math.abs(rA.y - rB.y) <= Math.max(4 * localScale, gap * 0.24) && overlapX < minSpan * 0.35) {
        const ra = findLogicalRoot(rA.railId);
        const rb = findLogicalRoot(rB.railId);
        if (ra !== rb) parentOfRail.set(Math.max(ra, rb), Math.min(ra, rb));
      }
    }
  }
  for (const tr of trackRails) logicalRailIdMap.set(tr.railId, findLogicalRoot(tr.railId));

  const resolveRailY = (item: { y: number; hostRailId?: number }): number =>
    (item.hostRailId ? railById.get(item.hostRailId)?.y : undefined) ?? item.y;

  const isSameLogicalRail = (
    a: { x: number; y: number; hostRailId?: number },
    b: { x: number; y: number; hostRailId?: number }
  ): boolean => {
    const midX = (a.x + b.x) * 0.5;
    const gap = Math.max(localGapY(midX, a.y), localGapY(midX, b.y), 16);
    if (a.hostRailId && b.hostRailId) {
      return (
        (logicalRailIdMap.get(a.hostRailId) ?? a.hostRailId) ===
        (logicalRailIdMap.get(b.hostRailId) ?? b.hostRailId)
      );
    }
    return Math.abs(a.y - b.y) <= Math.min(yBandTol * 0.9, Math.max(8 * localScale, gap * 0.56));
  };

  // Always key tracks by physical logical rail so N parallel UP / DOWN lines stay strictly isolated
  const flowGroupKey = (s: DetectedSignal): string => {
    if (s.hostRailId) {
      return `RAIL#${logicalRailIdMap.get(s.hostRailId) ?? s.hostRailId}`;
    }
    return `${s.line}@${Math.round(s.y / Math.max(12 * localScale, localGapY(s.x, s.y) * 0.65))}`;
  };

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
    const bandLimit = Math.min(yBandTol, Math.max(10 * localScale, localGapY(routeX, routeY) * 0.58));
    const sameTrack = pool
      .filter((bt) => Math.abs(bt.y - routeY) <= bandLimit)
      .sort((a, b) => Math.abs(a.x - routeX) - Math.abs(b.x - routeX))[0];
    const oppCands = pool.filter((bt) => Math.abs(bt.y - routeY) > bandLimit);
    const localGap = Math.max(localGapY(routeX, routeY), 16);
    const nearbyOppCands = oppCands.filter((bt) => Math.abs(bt.y - routeY) <= Math.max(localGap * 2.2, bandLimit * 2.8));
    const oppPool = nearbyOppCands.length > 0 ? nearbyOppCands : oppCands;
    const oppositeTrack = oppPool.sort(
      (a, b) =>
        Math.abs(a.y - routeY) * 1.5 +
        Math.abs(a.x - (sameTrack?.x ?? routeX)) -
        (Math.abs(b.y - routeY) * 1.5 + Math.abs(b.x - (sameTrack?.x ?? routeX)))
    )[0];
    return {
      blockTin: sameTrack?.label || '',
      adjacentTin: oppositeTrack?.label || '',
    };
  };

  interface TurnoutBridge {
    bridgeX: number;
    entryBridgeX: number;
    exitBridgeX: number;
    strongGeomAndPoint: boolean;
  }

  interface CorridorRoute {
    entry: DetectedSignal;
    exit: DetectedSignal;
    enRouteTags: DetectedRfidTag[];
    oppEnRouteTags: DetectedRfidTag[];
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
    bridge?: TurnoutBridge;
  }

  const forwardRoutes: CorridorRoute[] = [];
  const seenRouteKeys = new Set<string>();

  const buildRouteBetween = (
    entry: DetectedSignal,
    exit: DetectedSignal,
    isCrossoverOrLoopTurnout: boolean,
    bridge?: TurnoutBridge
  ) => {
    if (entry.label.trim().toUpperCase() === exit.label.trim().toUpperCase()) return;
    if (entry.postGroupId && exit.postGroupId && entry.postGroupId === exit.postGroupId) return;
    const minConf = (settings as any).minSignalConfidence ?? 0.65;
    if ((entry.confidence ?? 1) < minConf || (exit.confidence ?? 1) < minConf) return;
    const routeKey = `${entry.label.trim().toUpperCase()}->${exit.label.trim().toUpperCase()}`;
    if (seenRouteKeys.has(routeKey)) return;
    seenRouteKeys.add(routeKey);

    const dirSign = entry.facing === 'RIGHT' ? 1 : -1;
    const invertedFacing: 'RIGHT' | 'LEFT' = entry.facing === 'RIGHT' ? 'LEFT' : 'RIGHT';
    const yEntry = resolveRailY(entry);
    const yExit = resolveRailY(exit);
    const midX = (entry.x + exit.x) * 0.5;
    const routeGap = Math.max(
      localGapY(entry.x, yEntry),
      localGapY(midX, (yEntry + yExit) * 0.5),
      localGapY(exit.x, yExit),
      16
    );
    const straightBand = Math.min(yBandTol, Math.max(8 * localScale, routeGap * 0.44));
    const trackNarrowTol = Math.min(yBandTol * 0.95, Math.max(7 * localScale, routeGap * 0.42));

    const startAnchorX = entry.footTag
      ? dirSign > 0
        ? Math.min(entry.x, entry.footTag.x)
        : Math.max(entry.x, entry.footTag.x)
      : entry.x;
    const endAnchorX = exit.footTag
      ? dirSign > 0
        ? Math.max(exit.x, exit.footTag.x)
        : Math.min(exit.x, exit.footTag.x)
      : exit.x;

    const onEntryRail = (item: { x: number; y: number; hostRailId?: number }): boolean => {
      if (entry.hostRailId && item.hostRailId) {
        return isSameLogicalRail({ x: item.x, y: item.y, hostRailId: item.hostRailId }, entry);
      }
      return Math.abs(item.y - yEntry) <= trackNarrowTol;
    };
    const onExitRail = (item: { x: number; y: number; hostRailId?: number }): boolean => {
      if (exit.hostRailId && item.hostRailId) {
        return isSameLogicalRail({ x: item.x, y: item.y, hostRailId: item.hostRailId }, exit);
      }
      return Math.abs(item.y - yExit) <= trackNarrowTol;
    };

    const bridgeSegSlackX = Math.max(10 * localScale, routeGap * 0.38);
    const bridgeBoxPadX = Math.max(14 * localScale, routeGap * 0.55);
    const bridgeYMin = Math.min(yEntry, yExit) - Math.min(trackNarrowTol * 0.55, routeGap * 0.28);
    const bridgeYMax = Math.max(yEntry, yExit) + Math.min(trackNarrowTol * 0.55, routeGap * 0.28);
    const bridgeXMin = bridge
      ? Math.min(bridge.entryBridgeX, bridge.exitBridgeX) - bridgeBoxPadX
      : Math.min(entry.x, exit.x);
    const bridgeXMax = bridge
      ? Math.max(bridge.entryBridgeX, bridge.exitBridgeX) + bridgeBoxPadX
      : Math.max(entry.x, exit.x);

    const isInBridgeBox = (px: number, py: number): boolean =>
      Boolean(bridge) && px >= bridgeXMin && px <= bridgeXMax && py >= bridgeYMin && py <= bridgeYMax;

    const isAlongCorridorRail = (
      item: { x: number; y: number; hostRailId?: number },
      startSlack = 6 * localScale,
      endSlack = 6 * localScale
    ): boolean => {
      const fwdFromStart = dirSign * (item.x - startAnchorX);
      const fwdFromEnd = dirSign * (item.x - endAnchorX);
      if (fwdFromStart < -startSlack || fwdFromEnd > endSlack) return false;
      if (!isCrossoverOrLoopTurnout || !bridge) {
        return onEntryRail(item);
      }
      const inSeg1 = onEntryRail(item) && dirSign * (item.x - bridge.entryBridgeX) <= bridgeSegSlackX;
      const inSeg2 = onExitRail(item) && dirSign * (item.x - bridge.exitBridgeX) >= -bridgeSegSlackX;
      return inSeg1 || inSeg2;
    };

    const rawRouteTags = rfidTags
      .filter((rt) => {
        if (rt.isDotted) return false;
        if (rt.id === entry.footTag?.id || rt.id === exit.footTag?.id) return false;
        if (rt.roleCode === 'T') {
          if (!isCrossoverOrLoopTurnout || !bridge) return false;
          if (rt.facing !== 'UNKNOWN' && rt.facing !== entry.facing) return false;
          return isInBridgeBox(rt.x, rt.y);
        }
        if (rt.facing !== 'UNKNOWN') {
          if (rt.facing !== entry.facing) return false;
        } else if (rt.roleCode !== 'A' && rt.directionLabel !== 'Unknown' && rt.directionLabel !== entry.directionLabel) {
          return false;
        }
        const startSlack = 3 * localScale;
        const endSlack = 3 * localScale;
        if (dirSign * (rt.x - startAnchorX) <= -startSlack) return false;
        if (dirSign * (rt.x - endAnchorX) >= endSlack) return false;
        return isAlongCorridorRail(rt, startSlack, endSlack);
      })
      .sort((a, b) => (entry.facing === 'RIGHT' ? a.x - b.x : b.x - a.x));

    // Keep at most the closest T-tag inside a multi-track bridge zone if multiple unrelated T-tags exist near one X
    let routeTags = rawRouteTags;
    if (isCrossoverOrLoopTurnout && bridge) {
      const tTags = rawRouteTags.filter((rt) => rt.roleCode === 'T');
      if (tTags.length > 1) {
        const bMidX = (bridge.entryBridgeX + bridge.exitBridgeX) * 0.5;
        const bMidY = (yEntry + yExit) * 0.5;
        const bestT = [...tTags].sort(
          (a, b) => Math.hypot(a.x - bMidX, a.y - bMidY) - Math.hypot(b.x - bMidX, b.y - bMidY)
        )[0];
        routeTags = rawRouteTags.filter((rt) => rt.roleCode !== 'T' || rt.id === bestT.id);
      }
    }

    // Filter opposite-direction (TSL) tags along the same traversed 2-rail corridor
    const oppEnRouteTags = rfidTags
      .filter((rt) => {
        if (rt.isDotted) return false;
        if (rt.roleCode === 'T') {
          if (!isCrossoverOrLoopTurnout || !bridge) return false;
          if (rt.facing !== 'UNKNOWN' && rt.facing !== invertedFacing) return false;
          return isInBridgeBox(rt.x, rt.y);
        }
        if (rt.facing !== invertedFacing) return false;
        return isAlongCorridorRail(rt, 10 * localScale, 10 * localScale);
      })
      .sort((a, b) => (entry.facing === 'RIGHT' ? b.x - a.x : a.x - b.x));

    const preOrderedTags: DetectedRfidTag[] = [];
    if (entry.footTag) preOrderedTags.push(entry.footTag);
    for (const rt of routeTags) {
      if (!preOrderedTags.some((o) => o.id === rt.id)) preOrderedTags.push(rt);
    }
    if (exit.footTag && !preOrderedTags.some((o) => o.id === exit.footTag!.id)) {
      preOrderedTags.push(exit.footTag);
    }

    // Sanitize monotonic chainage for intermediate non-A tags when no A adjustment tag resets chainage on this corridor
    const hasATag = preOrderedTags.some((t) => t.roleCode === 'A');
    const startM = entry.footTag?.absMeters;
    const endM = exit.footTag?.absMeters;
    const orderedTags =
      !hasATag && typeof startM === 'number' && typeof endM === 'number' && Math.abs(endM - startM) > 50
        ? preOrderedTags.filter((t) => {
            if (t.id === entry.footTag?.id || t.id === exit.footTag?.id || typeof t.absMeters !== 'number') return true;
            const loM = Math.min(startM, endM) - 55;
            const hiM = Math.max(startM, endM) + 55;
            return t.absMeters >= loM && t.absMeters <= hiM;
          })
        : preOrderedTags;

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

    const straightPerpLimit = Math.min(yBandTol * 1.05, Math.max(8 * localScale, routeGap * 0.46));

    const routePointsWithMeta: Array<{ label: string; distAlong: number; position: 'Normal' | 'Reverse' }> = [];
    const seenRoutePtLabels = new Set<string>();
    const bridgePtBaseNums = new Set<string>();

    const pointMatchesCorridor = (p: SimpleItem): boolean => {
      if (isCrossoverOrLoopTurnout && bridge && isInBridgeBox(p.x, p.y)) return true;
      return isAlongCorridorRail(p, 8 * localScale, 8 * localScale);
    };

    for (const p of points) {
      if (!pointMatchesCorridor(p)) continue;
      if (isCrossoverOrLoopTurnout && bridge && isInBridgeBox(p.x, p.y)) {
        const b = pointBaseNum(p.label);
        if (b) bridgePtBaseNums.add(b);
      }
    }

    for (const p of points) {
      if (!pointMatchesCorridor(p)) continue;
      const vx = p.x - entry.x;
      const vy = p.y - entry.y;
      const distAlong = vx * Lx + vy * Ly;
      const normLabel = normalizePointLabel(p.label);
      if (normLabel === '-' || seenRoutePtLabels.has(normLabel)) continue;
      seenRoutePtLabels.add(normLabel);

      let position: 'Normal' | 'Reverse' = 'Normal';
      if (isCrossoverOrLoopTurnout) {
        if (bridge) {
          const base = pointBaseNum(p.label);
          if (isInBridgeBox(p.x, p.y) || (base && bridgePtBaseNums.has(base))) {
            position = 'Reverse';
          }
        } else {
          position = 'Reverse';
        }
      }
      routePointsWithMeta.push({ label: normLabel, distAlong, position });
    }

    routePointsWithMeta.sort((a, b) => a.distAlong - b.distAlong);
    const normalPoints = routePointsWithMeta.filter((pt) => pt.position === 'Normal').map((pt) => pt.label);
    const reversePoints = routePointsWithMeta.filter((pt) => pt.position === 'Reverse').map((pt) => pt.label);

    let resolvedTrackCircuits: string[] = [];
    if (entry.isCallingOn) {
      const facingDir = entry.facing === 'LEFT' ? -1 : entry.facing === 'RIGHT' ? 1 : (Lx >= 0 ? 1 : -1);
      const approachTcs = trackCircuits
        .filter((tc) => {
          if (tc.subType === 'Axle Counter Detection Point (DP)') return false;
          const vx = tc.x - entry.x;
          const vy = tc.y - entry.y;
          const distAlong = vx * facingDir;
          const perpDist = Math.abs(vy);
          return distAlong <= 20 * scaleFactor && distAlong >= -120 * scaleFactor && perpDist <= straightPerpLimit * 1.25;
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
          return isAlongCorridorRail(tc, 10 * localScale, 10 * localScale) || (isCrossoverOrLoopTurnout && bridge && isInBridgeBox(tc.x, tc.y));
        })
        .map((tc) => ({ label: tc.label, distAlong: (tc.x - entry.x) * Lx + (tc.y - entry.y) * Ly }));

      const berthingKeyword = entry.line.includes('MMTS')
        ? ''
        : entry.line.includes('DN') || entry.line.includes('DOWN')
          ? (entry.line.includes('LOOP') ? 'DLT' : 'DMT')
          : entry.line.includes('UP') && entry.line.includes('LOOP')
            ? 'ULT'
            : entry.line.includes('UP')
              ? 'UMT'
              : entry.line.includes('COMMON') || entry.line.includes('LOOP')
                ? 'CLT'
                : '';
      const matchedBerthingTc =
        berthingKeyword && entry.sectionType === 'Station Section'
          ? trackCircuits.find(
              (tc) =>
                tc.label.toUpperCase() === berthingKeyword &&
                Math.abs(tc.y - yExit) <= trackNarrowTol * 1.15
            )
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
          return isAlongCorridorRail(tin, 8 * localScale, 8 * localScale) || (isCrossoverOrLoopTurnout && bridge && isInBridgeBox(tin.x, tin.y));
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
        return distAlong > rLen && distAlong <= rLen + overlapDistance && perpDist <= straightPerpLimit * 1.4;
      });
      const overlapTins = tins
        .filter((tin) => {
          if (blockTinSet.has(tin.label.toUpperCase())) return false;
          const vx = tin.x - entry.x;
          const vy = tin.y - entry.y;
          const distAlong = vx * Lx + vy * Ly;
          const perpDist = Math.abs(-Ly * vx + Lx * vy);
          return distAlong > rLen && distAlong <= rLen + overlapDistance && perpDist <= Math.max(yBandTol * 1.8, routeGap * 1.0);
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
      (fm) => isAlongCorridorRail(fm, 6 * localScale, 6 * localScale) || (isCrossoverOrLoopTurnout && bridge && isInBridgeBox(fm.x, fm.y))
    );

    const physDist = Math.hypot(exit.x - entry.x, exit.y - entry.y);
    if (
      entry.sectionType === 'Station Section' &&
      !entry.isCallingOn &&
      orderedTags.length < 2 &&
      distanceMeters === 0 &&
      physDist > 15 * localScale
    ) {
      return;
    }

    forwardRoutes.push({
      entry,
      exit,
      enRouteTags: orderedTags,
      oppEnRouteTags,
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
      bridge,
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

  const pointBaseNum = (lbl: string): string => normalizePointLabel(lbl).replace(/[A-Z]+$/i, '');

  const findTurnoutBridge = (
    entry: DetectedSignal,
    cand: DetectedSignal
  ): TurnoutBridge | null => {
    const railA = entry.hostRailId ? railById.get(entry.hostRailId) : undefined;
    const railB = cand.hostRailId ? railById.get(cand.hostRailId) : undefined;
    const yA = railA?.y ?? entry.y;
    const yB = railB?.y ?? cand.y;
    const yLow = Math.min(yA, yB);
    const yHigh = Math.max(yA, yB);
    const dyRails = yHigh - yLow;
    const midX = (entry.x + cand.x) * 0.5;
    const gap = Math.max(localGapY(midX, yA), localGapY(midX, yB), 16);
    if (dyRails < gap * 0.42 || dyRails > Math.max(gap * 3.8, yBandTol * 4.5)) return null;

    const dirSign = entry.facing === 'RIGHT' ? 1 : -1;
    const entryAnchorX = entry.footTag
      ? dirSign > 0
        ? Math.min(entry.x, entry.footTag.x)
        : Math.max(entry.x, entry.footTag.x)
      : entry.x;
    const minEntryFwdSlack = Math.max(3 * localScale, 3.0);
    const xMin = Math.min(entryAnchorX, cand.x) - 10 * scaleFactor;
    const xMax = Math.max(entryAnchorX, cand.x) + 10 * scaleFactor;

    const corridorDiags = turnoutJunctions
      .filter((tj) => {
        if (tj.mx < xMin || tj.mx > xMax) return false;
        if (Math.abs(tj.y2 - tj.y1) < Math.max(2.8 * localScale, gap * 0.14)) return false;
        const dMinY = Math.min(tj.y1, tj.y2);
        const dMaxY = Math.max(tj.y1, tj.y2);
        const yOverlap = Math.min(dMaxY, yHigh) - Math.max(dMinY, yLow);
        return yOverlap >= Math.min(Math.abs(tj.y2 - tj.y1) * 0.4, gap * 0.22);
      })
      .sort((a, b) => a.mx - b.mx);

    const corridorPoints = points.filter(
      (p) => p.x >= xMin && p.x <= xMax && p.y >= yLow - gap * 0.55 && p.y <= yHigh + gap * 0.55
    );

    const diagForwardStep = (tj: typeof corridorDiags[number]): number => {
      const xAtLowY = tj.y1 <= tj.y2 ? tj.x1 : tj.x2;
      const xAtHighY = tj.y1 <= tj.y2 ? tj.x2 : tj.x1;
      const dxAB = yB >= yA ? xAtHighY - xAtLowY : xAtLowY - xAtHighY;
      return dirSign * dxAB;
    };
    const diagEndOnRail = (tj: typeof corridorDiags[number], targetY: number): number =>
      Math.abs(tj.y1 - targetY) <= Math.abs(tj.y2 - targetY) ? tj.x1 : tj.x2;

    const extractDiagBridgeXs = (diags: typeof corridorDiags): { entryBridgeX: number; exitBridgeX: number } => {
      const yBucket = Math.max(2 * localScale, gap * 0.16);
      const sortedA = [...diags].sort((a, b) => {
        const dA = Math.min(Math.abs(a.y1 - yA), Math.abs(a.y2 - yA));
        const dB = Math.min(Math.abs(b.y1 - yA), Math.abs(b.y2 - yA));
        const bucketDiff = Math.round(dA / yBucket) - Math.round(dB / yBucket);
        if (bucketDiff !== 0) return bucketDiff;
        return dirSign * (diagEndOnRail(a, yA) - diagEndOnRail(b, yA));
      });
      const sortedB = [...diags].sort((a, b) => {
        const dA = Math.min(Math.abs(a.y1 - yB), Math.abs(a.y2 - yB));
        const dB = Math.min(Math.abs(b.y1 - yB), Math.abs(b.y2 - yB));
        const bucketDiff = Math.round(dA / yBucket) - Math.round(dB / yBucket);
        if (bucketDiff !== 0) return bucketDiff;
        return dirSign * (diagEndOnRail(b, yB) - diagEndOnRail(a, yB));
      });
      return {
        entryBridgeX: diagEndOnRail(sortedA[0], yA),
        exitBridgeX: diagEndOnRail(sortedB[0], yB),
      };
    };

    // 1. Contiguous forward diagonal turnout chain spanning yLow <-> yHigh in travel order
    const maxClusterStepX =
      dyRails > gap * 1.48
        ? Math.max(95 * localScale, gap * 3.6)
        : Math.max(45 * localScale, gap * 1.45);
    const verifyOrderedLadder = (fwdDiags: typeof corridorDiags): boolean => {
      if (dyRails <= gap * 1.48) return true;
      const ordered = [...fwdDiags].sort((a, b) => dirSign * (a.mx - b.mx));
      const goingDown = yB > yA;
      const touchTolY = gap * 0.62;
      let curY = yA;
      let lastMx = -Infinity;
      let started = false;
      for (const d of ordered) {
        const dMin = Math.min(d.y1, d.y2);
        const dMax = Math.max(d.y1, d.y2);
        const touchesCur =
          (goingDown && dMin <= curY + touchTolY && dMax >= curY - touchTolY * 0.45 && dMax > curY) ||
          (!goingDown && dMax >= curY - touchTolY && dMin <= curY + touchTolY * 0.45 && dMin < curY);
        if (!touchesCur) continue;
        const xDirMx = dirSign * d.mx;
        if (started && xDirMx < lastMx - gap * 0.25) continue;
        started = true;
        lastMx = Math.max(lastMx, xDirMx);
        curY = goingDown ? Math.max(curY, dMax) : Math.min(curY, dMin);
        if (goingDown ? curY >= yB - touchTolY : curY <= yB + touchTolY) {
          return true;
        }
      }
      return false;
    };

    let idx = 0;
    while (idx < corridorDiags.length) {
      let j = idx + 1;
      while (j < corridorDiags.length && corridorDiags[j].mx - corridorDiags[j - 1].mx <= maxClusterStepX) {
        j++;
      }
      const fwdClusterDiags = corridorDiags.slice(idx, j).filter((d) => diagForwardStep(d) >= -gap * 0.05);
      if (fwdClusterDiags.length === 0) {
        idx = j;
        continue;
      }

      const cMinX = Math.min(...fwdClusterDiags.map((d) => Math.min(d.x1, d.x2)));
      const cMaxX = Math.max(...fwdClusterDiags.map((d) => Math.max(d.x1, d.x2)));
      const yIntervals: Array<[number, number]> = fwdClusterDiags
        .map((d): [number, number] => [Math.min(d.y1, d.y2), Math.max(d.y1, d.y2)])
        .sort((a, b) => a[0] - b[0]);
      const cMinY = yIntervals[0][0];
      const cMaxY = Math.max(...yIntervals.map((iv) => iv[1]));

      if (cMinY <= yLow + gap * 0.58 && cMaxY >= yHigh - gap * 0.58) {
        let curCoverY = yLow + gap * 0.45;
        let maxUnbridged = 0;
        for (const [sY, eY] of yIntervals) {
          if (sY > curCoverY) maxUnbridged = Math.max(maxUnbridged, sY - curCoverY);
          curCoverY = Math.max(curCoverY, eY);
        }
        if (yHigh - gap * 0.45 > curCoverY) {
          maxUnbridged = Math.max(maxUnbridged, yHigh - gap * 0.45 - curCoverY);
        }
        if (maxUnbridged > gap * 0.48 || !verifyOrderedLadder(fwdClusterDiags)) {
          idx = j;
          continue;
        }
        const matchedPts = corridorPoints
          .filter((p) => p.x >= cMinX - gap * 1.4 && p.x <= cMaxX + gap * 1.4)
          .sort((a, b) => (entry.facing === 'RIGHT' ? a.x - b.x : b.x - a.x));
        const ptNearCluster = matchedPts.length > 0;
        if (points.length > 0 && !ptNearCluster) {
          idx = j;
          continue;
        }
        const { entryBridgeX, exitBridgeX } = extractDiagBridgeXs(fwdClusterDiags);
        if (
          dirSign * (entryBridgeX - entryAnchorX) < -minEntryFwdSlack ||
          dirSign * (cand.x - exitBridgeX) < -minEntryFwdSlack ||
          dirSign * (exitBridgeX - entryBridgeX) < -gap * 0.15
        ) {
          idx = j;
          continue;
        }
        if (dyRails <= gap * 1.48 || maxUnbridged <= gap * 0.48 || ptNearCluster) {
          return {
            bridgeX: entryBridgeX,
            entryBridgeX,
            exitBridgeX,
            strongGeomAndPoint: ptNearCluster,
          };
        }
      }
      idx = j;
    }

    // 2. Paired same-base crossover point labels (e.g. 30A/30B across adjacent track gap <= 1.55 * gap)
    if (dyRails <= gap * 1.55) {
      const maxPairDx = Math.max(120 * localScale, gap * 3.8);
      for (let a = 0; a < corridorPoints.length; a++) {
        for (let b = a + 1; b < corridorPoints.length; b++) {
          const pa = corridorPoints[a];
          const pb = corridorPoints[b];
          if (Math.abs(pa.x - pb.x) > maxPairDx) continue;
          const baseA = pointBaseNum(pa.label);
          const baseB = pointBaseNum(pb.label);
          if (!baseA || !baseB || baseA !== baseB) continue;
          const pLow = Math.min(pa.y, pb.y);
          const pHigh = Math.max(pa.y, pb.y);
          if (pLow > yLow + gap * 0.62 || pHigh < yHigh - gap * 0.62) continue;
          const pMinX = Math.min(pa.x, pb.x);
          const pMaxX = Math.max(pa.x, pb.x);
          const diagsBetween = corridorDiags.filter((d) => d.mx >= pMinX - gap * 1.8 && d.mx <= pMaxX + gap * 1.8);
          if (diagsBetween.length > 0) {
            const fwdBetween = diagsBetween.filter((d) => diagForwardStep(d) >= -gap * 0.05);
            if (fwdBetween.length === 0) continue;
            const { entryBridgeX, exitBridgeX } = extractDiagBridgeXs(fwdBetween);
            if (
              dirSign * (entryBridgeX - entryAnchorX) < -minEntryFwdSlack ||
              dirSign * (cand.x - exitBridgeX) < -minEntryFwdSlack ||
              dirSign * (exitBridgeX - entryBridgeX) < -gap * 0.15
            ) {
              continue;
            }
            return {
              bridgeX: entryBridgeX,
              entryBridgeX,
              exitBridgeX,
              strongGeomAndPoint: true,
            };
          }
          const ptNearA = Math.abs(pa.y - yA) <= Math.abs(pb.y - yA) ? pa : pb;
          const ptNearB = ptNearA === pa ? pb : pa;
          if (
            dirSign * (ptNearA.x - entryAnchorX) < -gap * 0.45 ||
            dirSign * (cand.x - ptNearB.x) < -gap * 0.45 ||
            dirSign * (ptNearB.x - ptNearA.x) < -gap * 0.65
          ) {
            continue;
          }
          return {
            bridgeX: ptNearA.x,
            entryBridgeX: ptNearA.x,
            exitBridgeX: ptNearB.x,
            strongGeomAndPoint: true,
          };
        }
      }
    }

    // 3. Adjacent rail single-point turnout (loop/siding/adjacent main with strictly interior forward diag or bounded rail end)
    if (dyRails <= gap * 1.48) {
      const sameCorridorSystem = entry.line.includes('MMTS') === cand.line.includes('MMTS');
      for (const p of corridorPoints) {
        if (p.y < yLow - gap * 0.48 || p.y > yHigh + gap * 0.48) continue;
        if (dirSign * (p.x - entryAnchorX) < -minEntryFwdSlack || dirSign * (cand.x - p.x) < -minEntryFwdSlack) continue;
        const nearbyDiags = corridorDiags.filter((d) => {
          if (Math.abs(d.mx - p.x) > Math.max(110 * localScale, gap * 2.6)) return false;
          const dMin = Math.min(d.y1, d.y2);
          const dMax = Math.max(d.y1, d.y2);
          return Math.min(dMax, yHigh) - Math.max(dMin, yLow) >= Math.min(Math.abs(d.y2 - d.y1) * 0.5, gap * 0.25);
        });
        const fwdNearbyDiags = nearbyDiags.filter((d) => diagForwardStep(d) >= -gap * 0.05);
        if (nearbyDiags.length > 0 && fwdNearbyDiags.length === 0) continue;
        const diagNearby = fwdNearbyDiags.length > 0;
        const finiteEndNearPoint =
          (railA && (Math.abs(railA.minX - p.x) <= gap * 3.2 || Math.abs(railA.maxX - p.x) <= gap * 3.2)) ||
          (railB && (Math.abs(railB.minX - p.x) <= gap * 3.2 || Math.abs(railB.maxX - p.x) <= gap * 3.2));
        if (diagNearby || (finiteEndNearPoint && sameCorridorSystem)) {
          const xs = diagNearby
            ? extractDiagBridgeXs(fwdNearbyDiags)
            : { entryBridgeX: p.x, exitBridgeX: p.x };
          if (
            dirSign * (xs.entryBridgeX - entryAnchorX) < -minEntryFwdSlack ||
            dirSign * (cand.x - xs.exitBridgeX) < -minEntryFwdSlack
          ) {
            continue;
          }
          return {
            bridgeX: xs.entryBridgeX,
            entryBridgeX: xs.entryBridgeX,
            exitBridgeX: xs.exitBridgeX,
            strongGeomAndPoint: diagNearby,
          };
        }
      }
    }

    return null;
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
      if (entry.isCallingOn && Math.abs(cand.x - entry.x) < 8 * localScale) return false;
      if (cand.facing !== entry.facing) return false;
      if (!isSameLogicalRail(cand, entry)) return false;
      // Verify same-rail RFID tag triangle direction agrees with entry->cand vector
      if (entry.footTag && entry.footTag.facing !== 'UNKNOWN' && entry.footTag.facing !== entry.facing) return false;
      return entry.facing === 'RIGHT' ? cand.x > entry.x + 8 : cand.x < entry.x - 8;
    });

    const selectExitSignals = (cand: DetectedSignal): DetectedSignal[] => {
      const exitSiblings = getCoLocatedExitSignals(cand);
      if (entry.isCallingOn || entry.sectionType === 'Station Section' || entry.signalType === 'Inner Distant') {
        const stopExit =
          exitSiblings.find((ex) => ex.compoundRole !== 'distant' && ex.sectionType === 'Station Section') ||
          exitSiblings.find((ex) => ex.compoundRole !== 'distant') ||
          exitSiblings[0];
        return stopExit ? [stopExit] : [];
      }
      return exitSiblings;
    };

    let straightExitX: number | undefined;
    if (downstreamCandidates.length > 0) {
      downstreamCandidates.sort((a, b) => {
        const linePenaltyA = a.line === entry.line ? 0 : 12 * localScale;
        const linePenaltyB = b.line === entry.line ? 0 : 12 * localScale;
        return Math.abs(a.x - entry.x) + linePenaltyA - (Math.abs(b.x - entry.x) + linePenaltyB);
      });
      straightExitX = downstreamCandidates[0].x;
      for (const exitSig of selectExitSignals(downstreamCandidates[0])) {
        buildRouteBetween(entry, exitSig, false);
      }
    } else if (entry.sectionType === 'Station Section' || entry.line.includes('LOOP')) {
      // Converging route off a finite loop / siding / stub rail onto an adjacent continuing rail via turnout bridge
      const railA = entry.hostRailId ? railById.get(entry.hostRailId) : undefined;
      const isLoopEntry = entry.line.includes('LOOP') || entry.line.includes('SIDING');
      const convergingPairs: Array<{ cand: DetectedSignal; bridge: TurnoutBridge }> = [];
      for (const cand of nonCallingSignals) {
        if (cand.id === entry.id || cand.isDotted) continue;
        if (entry.postGroupId && cand.postGroupId && cand.postGroupId === entry.postGroupId) continue;
        if (isSameLogicalRail(entry, cand)) continue;
        if (cand.facing !== entry.facing) continue;
        const ahead =
          entry.facing === 'RIGHT'
            ? cand.x > entry.x + Math.max(12 * localScale, 8)
            : cand.x < entry.x - Math.max(12 * localScale, 8);
        if (!ahead) continue;
        const bridge = findTurnoutBridge(entry, cand);
        if (!bridge) continue;
        const railTerminatesAhead = railA
          ? entry.facing === 'RIGHT'
            ? railA.maxX < Math.max(cand.x, yardMaxX - 18 * localScale)
            : railA.minX > Math.min(cand.x, yardMinX + 18 * localScale)
          : false;
        const allowConverge = isLoopEntry || railTerminatesAhead || bridge.strongGeomAndPoint;
        if (allowConverge && cand.signalType !== 'Distant' && cand.signalType !== 'Inner Distant') {
          convergingPairs.push({ cand, bridge });
        }
      }
      if (convergingPairs.length > 0) {
        convergingPairs.sort(
          (a, b) =>
            Math.hypot(a.cand.x - entry.x, a.cand.y - entry.y) -
            Math.hypot(b.cand.x - entry.x, b.cand.y - entry.y)
        );
        for (const exitSig of selectExitSignals(convergingPairs[0].cand)) {
          buildRouteBetween(entry, exitSig, true, convergingPairs[0].bridge);
        }
      }
    }

    if (entry.sectionType === 'Station Section') {
      // Diverging / crossover routes across connected rails via Turnout / Point bridge (nearest post per target rail)
      const bestByTargetRail = new Map<string, { cand: DetectedSignal; bridge: TurnoutBridge; distX: number }>();
      for (const cand of nonCallingSignals) {
        if (cand.id === entry.id || cand.isDotted) continue;
        if (cand.signalType === 'Distant' || cand.signalType === 'Inner Distant') continue;
        if (entry.postGroupId && cand.postGroupId && cand.postGroupId === entry.postGroupId) continue;
        if (isSameLogicalRail(entry, cand)) continue;
        if (cand.facing !== entry.facing) continue;
        const ahead =
          entry.facing === 'RIGHT'
            ? cand.x > entry.x + Math.max(15 * localScale, 15)
            : cand.x < entry.x - Math.max(15 * localScale, 15);
        if (!ahead) continue;
        const bridge = findTurnoutBridge(entry, cand);
        if (!bridge) continue;
        if (straightExitX !== undefined) {
          const tightBeforeSlack = Math.max(2.5 * localScale, 2.5);
          const beforeStraight =
            entry.facing === 'RIGHT'
              ? bridge.entryBridgeX <= straightExitX + tightBeforeSlack
              : bridge.entryBridgeX >= straightExitX - tightBeforeSlack;
          if (!beforeStraight) continue;
        }
        const candY = resolveRailY(cand);
        const candGap = Math.max(localGapY(cand.x, candY), 16);
        const railKey = cand.hostRailId
          ? `RAIL#${cand.hostRailId}`
          : `Y@${Math.round(candY / Math.max(12 * localScale, candGap * 0.48))}`;
        const distX = Math.abs(cand.x - entry.x);
        const prev = bestByTargetRail.get(railKey);
        if (!prev || distX < prev.distX) {
          bestByTargetRail.set(railKey, { cand, bridge, distX });
        }
      }
      for (const { cand, bridge } of bestByTargetRail.values()) {
        for (const exitSig of selectExitSignals(cand)) {
          buildRouteBetween(entry, exitSig, true, bridge);
        }
      }
    }
  }

  // Ensure every Calling-on signal also inherits any Station-Section routes of its matched host Stop signal
  const hostRouteSnapshots = [...forwardRoutes];
  for (const coEntry of runningSignals) {
    if (!coEntry.isCallingOn || coEntry.isDotted) continue;
    const coBase = extractBaseSignalNum(coEntry.label);
    const parentStop =
      (coEntry.postGroupId
        ? nonCallingSignals.find((p) => p.postGroupId === coEntry.postGroupId && p.sectionType === 'Station Section')
        : undefined) ||
      (coBase
        ? nonCallingSignals.find(
            (p) =>
              p.sectionType === 'Station Section' &&
              p.facing === coEntry.facing &&
              isSameLogicalRail(p, coEntry) &&
              extractBaseSignalNum(p.label) === coBase
          )
        : undefined);
    if (!parentStop) continue;
    const parentRoutes = hostRouteSnapshots.filter((r) => r.entry.id === parentStop.id);
    for (const pr of parentRoutes) {
      if (pr.exit.compoundRole === 'distant') {
        const hasStopSiblingOnExitPost = parentRoutes.some(
          (other) =>
            other.exit.id !== pr.exit.id &&
            other.exit.postGroupId &&
            other.exit.postGroupId === pr.exit.postGroupId &&
            other.exit.compoundRole !== 'distant'
        );
        if (hasStopSiblingOnExitPost) continue;
      }
      buildRouteBetween(coEntry, pr.exit, pr.isCrossoverOrLoopTurnout, pr.bridge);
    }
  }

  const entryOrder = new Map<string, number>();
  runningSignals.forEach((s, idx) => entryOrder.set(s.id, idx));
  forwardRoutes.sort(
    (a, b) => (entryOrder.get(a.entry.id) ?? 9999) - (entryOrder.get(b.entry.id) ?? 9999)
  );

  // Refine topological Signal Type & Section Type now that full route & turnout graph is built
  const routesByEntryId = new Map<string, CorridorRoute[]>();
  const incomingByExitId = new Map<string, CorridorRoute[]>();
  for (const r of forwardRoutes) {
    const eList = routesByEntryId.get(r.entry.id) || [];
    eList.push(r);
    routesByEntryId.set(r.entry.id, eList);
    const xList = incomingByExitId.get(r.exit.id) || [];
    xList.push(r);
    incomingByExitId.set(r.exit.id, xList);
  }
  for (const s of runningSignals) {
    if (s.isDotted) continue;
    if (s.isCallingOn) {
      s.signalType = 'Calling-on Signal';
      s.sectionType = 'Station Section';
      continue;
    }
    if (s.isSemiAuto) {
      if (s.stemMarker === 'AG') s.signalType = 'Semi-Automatic Auto Gate Signal';
      else if (s.isGateSignal) s.signalType = 'Semi-Automatic Gate Signal';
      else if (s.callingOnLabel && !s.signalType.includes('Calling-On')) {
        s.signalType = 'Semi-Automatic Calling-On Home';
      }
      continue;
    }
    if (s.stemMarker === 'AG') {
      s.signalType = 'Auto Gate Signal';
      s.sectionType = 'Automatic Section';
      continue;
    }
    if (s.isGateSignal) {
      s.signalType = 'Gate Stop Signal';
      s.sectionType = 'Absolute Block';
      continue;
    }
    if (s.isIbSignal) {
      s.sectionType = 'Absolute Block';
      continue;
    }
    if (s.isAutomaticMarker) {
      s.signalType = 'Automatic Signal';
      s.sectionType = 'Automatic Section';
      continue;
    }
    if (s.signalType === 'Distant' || s.signalType === 'Inner Distant') {
      s.sectionType = 'Absolute Block';
      continue;
    }
    const outRoutes = routesByEntryId.get(s.id) || [];
    const inRoutes = incomingByExitId.get(s.id) || [];
    const exitsToBlock = outRoutes.some(
      (r) =>
        r.exit.isDotted ||
        r.exit.signalType === 'Distant' ||
        r.exit.signalType === 'Inner Distant'
    );
    const hasApproachIn = inRoutes.some((r) => r.entry.signalType === 'Distant' || r.entry.signalType === 'Inner Distant');
    const isLoopLine = s.line.toUpperCase().includes('LOOP') || s.line.toUpperCase().includes('MMTS LINE');
    const hasDivergingOut = !isLoopLine && (outRoutes.length >= 2 || outRoutes.some((r) => r.isCrossoverOrLoopTurnout));

    if (s.isLss || (exitsToBlock && !hasApproachIn)) {
      s.signalType = 'Advanced Starter';
      s.sectionType = 'Absolute Block';
    } else if (hasApproachIn || s.hasJunctionRouteIndicator || hasDivergingOut) {
      s.signalType =
        s.hasJunctionRouteIndicator || hasDivergingOut
          ? 'Main Home with Junction Route Indicator'
          : 'Main Home without Junction Route Indicator';
      s.sectionType = 'Station Section';
    } else if (isLoopLine) {
      s.signalType = 'Loopline Starter';
      s.sectionType = 'Station Section';
    } else if (outRoutes.length > 0) {
      s.signalType = 'Mainline Starter';
      s.sectionType = 'Station Section';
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

  const rawLssRoutes = forwardRoutes.filter((r) => r.entry.isLss && !r.entry.isCallingOn);
  const pickLssForFacing = (facing: 'RIGHT' | 'LEFT'): CorridorRoute[] => {
    const facingLss = rawLssRoutes.filter((r) => r.entry.facing === facing);
    const chosen: CorridorRoute[] = [];
    const chosenCorridors = new Set<string>();
    const addRoute = (r: CorridorRoute) => {
      const fk = `${flowGroupKey(r.entry)}|${r.entry.facing}`;
      if (chosen.some((ex) => ex.entry.label.toUpperCase() === r.entry.label.toUpperCase())) return;
      chosenCorridors.add(fk);
      chosen.push(r);
    };

    if (facingLss.length > 0) {
      const stationLss = facingLss.filter((r) => r.entry.sectionType === 'Station Section');
      const pool = stationLss.length > 0 ? stationLss : facingLss;
      const straightMainLss = pool.filter(
        (r) => !r.isCrossoverOrLoopTurnout && !r.entry.line.includes('LOOP') && !r.entry.line.includes('SIDING')
      );
      const preferred = straightMainLss.length > 0 ? straightMainLss : pool.filter((r) => !r.isCrossoverOrLoopTurnout);
      for (const r of preferred.length > 0 ? preferred : pool) addRoute(r);
    }

    // Select per independent running main corridor exiting to a block section (handles multi-UP/multi-DOWN)
    const nonCalling = forwardRoutes.filter(
      (r) =>
        !r.entry.isCallingOn &&
        r.entry.facing === facing &&
        !r.isCrossoverOrLoopTurnout &&
        !r.entry.line.includes('LOOP') &&
        !r.entry.line.includes('SIDING')
    );
    const byCorridor = new Map<string, CorridorRoute[]>();
    for (const r of nonCalling) {
      const fk = `${flowGroupKey(r.entry)}|${r.entry.facing}`;
      if (chosenCorridors.has(fk)) continue;
      const list = byCorridor.get(fk) || [];
      list.push(r);
      byCorridor.set(fk, list);
    }
    if (chosen.length === 0 || byCorridor.size > 0) {
      for (const cRoutes of byCorridor.values()) {
        const exitingToBlock = cRoutes
          .filter(
            (r) =>
              r.entry.sectionType === 'Station Section' &&
              (r.exit.sectionType === 'Absolute Block' || r.exit.isDotted)
          )
          .sort((a, b) => (facing === 'LEFT' ? a.entry.x - b.entry.x : b.entry.x - a.entry.x));
        if (exitingToBlock.length > 0) {
          addRoute(exitingToBlock[0]);
        } else if (chosen.length === 0) {
          const sorted = [...cRoutes].sort((a, b) => (facing === 'LEFT' ? a.entry.x - b.entry.x : b.entry.x - a.entry.x));
          if (sorted.length > 0) addRoute(sorted[0]);
        }
      }
    }
    return chosen;
  };
  const lssRoutes: CorridorRoute[] = [...pickLssForFacing('LEFT'), ...pickLssForFacing('RIGHT')];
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
  const tagsByCorridor = new Map<string, DetectedRfidTag[]>();
  for (const t of stationRangeTags) {
    const corrKey = t.hostRailId
      ? `RAIL#${logicalRailIdMap.get(t.hostRailId) ?? t.hostRailId}|${t.directionLabel}`
      : `DIR#${t.directionLabel}@${Math.round(t.y / Math.max(12 * localScale, localGapY(t.x, t.y) * 0.7))}`;
    const list = tagsByCorridor.get(corrKey) || [];
    list.push(t);
    tagsByCorridor.set(corrKey, list);
  }
  for (const corridorList of tagsByCorridor.values()) {
    if (corridorList.length === 0) continue;
    boundaryTags.push({ tag: corridorList[0], adjName: leftAdjStation?.name || 'Adjacent Station (Left)' });
    if (corridorList.length > 1) {
      boundaryTags.push({ tag: corridorList[corridorList.length - 1], adjName: rightAdjStation?.name || 'Adjacent Station (Right)' });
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
    const oheKey = `${flowGroupKey(r.entry)}|${oheLine}`;
    if (!lineStartTagMap.has(oheKey) && r.entry.footTag) {
      lineStartTagMap.set(oheKey, r.entry.footTag.label);
    }
    const startTag = lineStartTagMap.get(oheKey) || r.entry.footTag?.label || '';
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
      let tslEntryFoot: DetectedRfidTag | undefined = reversedTags[0];
      let tslEnRoute: DetectedRfidTag[] = reversedTags.filter((t) => t.id !== r.entry.footTag?.id);

      if (r.oppEnRouteTags.length >= 2) {
        const exitGap = Math.max(localGapY(r.exit.x, resolveRailY(r.exit)), 16);
        const nearExitOpp = r.oppEnRouteTags.find(
          (t) => Math.abs(t.x - r.exit.x) <= Math.max(18 * localScale, exitGap * 0.65)
        );
        const oppEntryFoot = nearExitOpp || r.exit.footTag || r.oppEnRouteTags[0];
        const oppList: DetectedRfidTag[] = [];
        if (oppEntryFoot) oppList.push(oppEntryFoot);
        for (const t of r.oppEnRouteTags) {
          if (t.id !== oppEntryFoot?.id && t.id !== r.entry.footTag?.id && !oppList.some((o) => o.id === t.id)) {
            oppList.push(t);
          }
        }
        let oppTotalDist = 0;
        let oppValid = oppList.length >= 2;
        for (let k = 1; k < oppList.length; k++) {
          const { segMeters } = computeConsecutiveTagDistance(oppList[k - 1], oppList[k]);
          if (segMeters === null || segMeters > 1050) {
            oppValid = false;
            break;
          }
          oppTotalDist += segMeters;
        }
        if (oppValid && (r.distanceMeters === null || oppTotalDist >= r.distanceMeters * 0.45)) {
          tslEntryFoot = oppEntryFoot;
          tslEnRoute = oppList;
        }
      }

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
