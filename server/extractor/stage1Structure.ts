import type { CadDocumentData, CadPoint } from '../../src/types/project';
import {
  type AnnotatedText,
  type CircleAspect,
  type PostStem,
  type QuarterDome,
  type StationAnchor,
  type TrackRail,
  type TriFeature,
  type TurnoutJunction,
  SpatialGrid,
  normalizeLineName,
} from './types';

export interface Stage1Structure {
  allTexts: AnnotatedText[];
  textGrid: SpatialGrid<AnnotatedText>;
  effMinX: number;
  effMinY: number;
  effMaxX: number;
  effMaxY: number;
  effectiveWidth: number;
  effectiveHeight: number;
  layoutMidX: number;
  scaleFactor: number;
  localScale: number;
  medianLampR: number;
  stationAnchors: StationAnchor[];
  mainStation?: StationAnchor;
  leftAdjStation?: StationAnchor;
  rightAdjStation?: StationAnchor;
  triangles: TriFeature[];
  triGrid: SpatialGrid<TriFeature & { x: number; y: number }>;
  turnoutJunctions: TurnoutJunction[];
  isNearTurnoutJunction: (px: number, py: number, maxDist?: number) => boolean;
  isProseNoteText: (raw: string) => boolean;
  titleBlockMaxY: number;
  isInNonTrackZone: (px: number, py: number) => boolean;
  isNearDrawingNumber: (px: number, py: number) => boolean;
  detectedCircles: Array<{ x: number; y: number; r: number; blockSource?: string; layer: string }>;
  smallDotCircles: Array<{ x: number; y: number; r: number; blockSource?: string; layer: string }>;
  circleAspects: CircleAspect[];
  signalClusters: CircleAspect[][];
  quarterDomes: QuarterDome[];
  postStems: PostStem[];
  lineLabels: AnnotatedText[];
  trackRails: TrackRail[];
  namedTrackRails: TrackRail[];
  measuredTrackGapY: number;
  localGapY: (x: number, y: number) => number;
  findHostRail: (x: number, y: number, blockSource?: string) => TrackRail | undefined;
  findNearestLine: (x: number, y: number, blockSource?: string) => string;
  marginArrowVotes: Map<string, { right: number; left: number }>;
  marginRailVotes: Map<number, { right: number; left: number }>;
}

/**
 * Stage 1: Sheet Structure, Station Anchors, Non-Track Zoning, Track Rails,
 * Geometric Direction Arrows, RFID Triangles, Turnouts & Signal Chambers.
 */
export function runStage1Structure(cad: CadDocumentData): Stage1Structure {
  const entityBlockMap = new Map<string, string>();
  for (const e of cad.entities) {
    if (e.blockSource) entityBlockMap.set(e.id, e.blockSource);
  }

  const allTexts: AnnotatedText[] = cad.textAnnotations.map((t) => ({
    ...t,
    clean: t.text.replace(/\s+/g, ' ').trim(),
    blockSource: entityBlockMap.get(t.id),
  }));

  let effMinX = Infinity, effMinY = Infinity, effMaxX = -Infinity, effMaxY = -Infinity;
  for (const t of allTexts) {
    if (t.x < effMinX) effMinX = t.x;
    if (t.x > effMaxX) effMaxX = t.x;
    if (t.y < effMinY) effMinY = t.y;
    if (t.y > effMaxY) effMaxY = t.y;
  }
  const effectiveWidth =
    Number.isFinite(effMinX) && effMaxX > effMinX ? effMaxX - effMinX : cad.bounds.width;
  const effectiveHeight =
    Number.isFinite(effMinY) && effMaxY > effMinY ? effMaxY - effMinY : cad.bounds.height;
  const layoutMidX =
    Number.isFinite(effMinX) && effMaxX > effMinX
      ? (effMinX + effMaxX) * 0.5
      : cad.bounds.minX + cad.bounds.width * 0.5;

  const scaleFactor = Math.max(
    0.45,
    Math.min(3.2, Math.max(effectiveWidth / 2100, effectiveHeight / 360))
  );
  const absMinLampR = Math.max(0.35, Math.min(0.95, Math.min(effectiveWidth, effectiveHeight) * 0.0022));

  const textGridCell = Math.max(25, Math.min(250, 40 * scaleFactor));
  const textGrid = new SpatialGrid(allTexts, textGridCell);

  // -------------------------------------------------------------------------
  // 0. Main Station & Left/Right Adjacent Station Anchors
  // -------------------------------------------------------------------------
  const parseStationNameCode = (raw: string): { name: string; code?: string } => {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    const paren = cleaned.match(/^([A-Z][A-Z0-9\s.'-]{1,32}?)\s*\(\s*([A-Z0-9-]{2,6})\s*\)\s*$/i);
    if (paren) {
      return { name: paren[1].trim().toUpperCase(), code: paren[2].trim().toUpperCase() };
    }
    const dashCode = cleaned.match(/^([A-Z][A-Z0-9\s.'-]{2,28}?)\s*[-:]\s*([A-Z]{2,5})$/i);
    if (dashCode) {
      return { name: dashCode[1].trim().toUpperCase(), code: dashCode[2].trim().toUpperCase() };
    }
    return { name: cleaned.toUpperCase() };
  };

  const isInvalidStationCandidate = (raw: string): boolean => {
    const c = raw.trim();
    if (c.length < 3 || c.length > 36) return true;
    if (/^(?:JN\.?|JUNCTION|STN\.?|CODE|NO\.?|BY|NAME|SIGN|SPL|SPECIAL|CLASS|STANDARD|ORDINARY|TYPE|BLOCK|PANEL|RRI|EI|PI)$/i.test(c)) {
      return true;
    }
    if (/\bCLASS\b|STATION|STAION|LINE|KM\b|LOC\.|COMM\.|RFID|SIGNALLING|BUILDING|FOG|MODE|AXLE|TOWARDS|FROM\b|ADJACENT|BORDER|FOULING|MARK|REV\.?NO|DRG\.?NO|PREPARED|CHECKED|APPROVED|LEGEND|SECTION|DIVISION|KAVACH|TRACK|POINT|SIGNAL|SHUNT|LOOP|SIDING|DEAD\s*END|MAIN|COLLISION|AVOIDANCE|TCAS|SYSTEM|NOTES?/i.test(c)) {
      return true;
    }
    if (/^(?:FM\d*|R-?\d+[A-Z0-9-]*|S\d+[A-Z]?|C\d+[A-Z]?|P-?\d+[A-Z]?|DP\d+[A-Z]?|N-?\d+|SH\d+[A-Z]?|CO\d+[A-Z]?|ID\d+[A-Z]?|D\d+[A-Z]?|\d+(?:\.\d+)?[A-Z]?|\d+m|[SNTGLAX]|DN|UP|STOP|LC|IB|BSL|LSS)$/i.test(c)) {
      return true;
    }
    const alphaCount = (c.match(/[A-Za-z]/g) || []).length;
    if (alphaCount < 3) return true;
    return !/^[A-Z][A-Z0-9\s.'()-]{2,34}$/i.test(c);
  };

  const mergeAdjacentParenCode = (cand: AnnotatedText) => {
    const parsed = parseStationNameCode(cand.clean);
    if (parsed.code) return parsed;
    const adjCodeTok = textGrid
      .queryRadius(cand.x + 25 * scaleFactor, cand.y, 90 * scaleFactor)
      .filter(
        (o) =>
          o.id !== cand.id &&
          Math.abs(o.y - cand.y) <= Math.max(4, 4 * scaleFactor) &&
          o.x > cand.x &&
          o.x - cand.x <= 100 * scaleFactor &&
          /^\([A-Z0-9-]{2,6}\)$/i.test(o.clean)
      )
      .sort((a, b) => a.x - b.x)[0];
    if (adjCodeTok) {
      return {
        name: parsed.name,
        code: adjCodeTok.clean.replace(/[()]/g, '').trim().toUpperCase(),
      };
    }
    return parsed;
  };

  const stationAnchors: StationAnchor[] = [];
  const stationBuildingText = allTexts.find((t) => /STATION\s+BUILDING|SM\s*OFFICE|STN\.?\s*BLDG/i.test(t.clean));
  const stationIdTexts = allTexts.filter((t) =>
    /(?:STATION|STAION|STN\.?|STATION\s*NO\.?|STN\s*NO\.?)\s*[I1]D?\s*[:=-]?\s*\d{2,6}/i.test(t.clean)
  );

  for (const stText of stationIdTexts) {
    const idMatch = stText.clean.match(/(?:STATION|STAION|STN\.?|STATION\s*NO\.?|STN\s*NO\.?)\s*[I1]D?\s*[:=-]?\s*(\d{2,6})/i);
    const kmMatch = stText.clean.match(/\bKM[\s.:=\-]*(\d{1,4}(?:\.\d{1,3})?)/i);
    const stationId = idMatch?.[1];
    let stationKm = kmMatch?.[1];

    const nameSearchRadius = 90 * scaleFactor;
    if (!stationKm) {
      const nearbyKm = textGrid
        .queryRadius(stText.x, stText.y, nameSearchRadius * 0.8)
        .filter((cand) => cand.id !== stText.id && /\bKM[\s.:=\-]*(\d{1,4}\.\d{1,3})/i.test(cand.clean))
        .sort((a, b) => Math.hypot(a.x - stText.x, a.y - stText.y) - Math.hypot(b.x - stText.x, b.y - stText.y))[0];
      const nKm = nearbyKm?.clean.match(/\bKM[\s.:=\-]*(\d{1,4}\.\d{1,3})/i);
      if (nKm) stationKm = nKm[1];
    }

    const nameCand = textGrid
      .queryRadius(stText.x, stText.y, nameSearchRadius)
      .map((cand) => {
        if (cand.id === stText.id || isInvalidStationCandidate(cand.clean)) return null;
        const parsed = mergeAdjacentParenCode(cand);
        if (isInvalidStationCandidate(parsed.name)) return null;
        const dist = Math.hypot(cand.x - stText.x, cand.y - stText.y);
        let score = 0;
        if (parsed.code) score += 120;
        if (parsed.name.length >= 5) score += 45;
        if (/\bJN\.?\b/i.test(parsed.name)) score -= 35;
        score -= dist / Math.max(1, scaleFactor);
        return { cand, parsed, score };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => b.score - a.score)[0];

    const isMain = Boolean(
      stationKm ||
      (stationBuildingText &&
        Math.hypot(stText.x - stationBuildingText.x, stText.y - stationBuildingText.y) < 150 * scaleFactor)
    );

    if (nameCand || stationId) {
      stationAnchors.push({
        name: nameCand?.parsed.name || `STN-${stationId}`,
        code: nameCand?.parsed.code,
        stationId,
        stationKm,
        x: stText.x,
        y: stText.y,
        isMain,
      });
    }
  }

  if (stationAnchors.length === 0 || !stationAnchors.some((a) => a.name && !a.name.startsWith('STN-'))) {
    const namedHeaders = allTexts
      .map((t) => {
        if (isInvalidStationCandidate(t.clean)) return null;
        const parsed = mergeAdjacentParenCode(t);
        if (!parsed.code || isInvalidStationCandidate(parsed.name)) return null;
        let score = 100;
        if (/\bJN\.?\b/i.test(parsed.name)) score -= 40;
        if (stationBuildingText) {
          score -= Math.hypot(t.x - stationBuildingText.x, t.y - stationBuildingText.y) * 0.15;
        } else {
          score -= Math.abs(t.x - layoutMidX) * 0.05;
        }
        return { t, parsed, score };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => b.score - a.score);

    if (namedHeaders.length > 0) {
      const best = namedHeaders[0];
      const nearbyKm = textGrid
        .queryRadius(best.t.x, best.t.y, 90 * scaleFactor)
        .map((c) => c.clean.match(/\bKM[\s.:=\-]*(\d{1,4}\.\d{1,3})/i)?.[1])
        .find(Boolean);
      const nearbyId = textGrid
        .queryRadius(best.t.x, best.t.y, 90 * scaleFactor)
        .map((c) => c.clean.match(/(?:STATION|STN\.?)\s*ID\s*[:=-]?\s*(\d{2,6})/i)?.[1])
        .find(Boolean);
      stationAnchors.unshift({
        name: best.parsed.name,
        code: best.parsed.code,
        stationId: nearbyId,
        stationKm: nearbyKm,
        x: best.t.x,
        y: best.t.y,
        isMain: true,
      });
    }
  }

  // Expand OCR-clipped station names (e.g. "NGAPALLI" -> "WANGAPALLI") when a full superstring station name exists on sheet
  for (const anc of stationAnchors) {
    if (!anc.name || anc.name.startsWith('STN-')) continue;
    const upperN = anc.name.toUpperCase();
    const fuller = stationAnchors.find(
      (o) => o !== anc && o.name && o.name.length > anc.name.length && o.name.toUpperCase().includes(upperN)
    );
    if (fuller) {
      anc.name = fuller.name;
      if (!anc.code && fuller.code) anc.code = fuller.code;
    } else {
      const fullTok = allTexts.find((t) => {
        if (isInvalidStationCandidate(t.clean)) return false;
        const p = parseStationNameCode(t.clean);
        return p.name.length > anc.name.length && p.name.toUpperCase().endsWith(upperN) && p.name.length <= 28;
      });
      if (fullTok) {
        const p = parseStationNameCode(fullTok.clean);
        anc.name = p.name;
        if (!anc.code && p.code) anc.code = p.code;
      }
    }
  }
  if (stationAnchors.length > 0 && !stationAnchors.some((a) => a.isMain)) {
    const sorted = [...stationAnchors].sort((a, b) => a.x - b.x);
    sorted[Math.floor(sorted.length / 2)].isMain = true;
  }

  const mainStation =
    stationAnchors.find((a) => a.isMain && !a.name.startsWith('STN-')) ||
    stationAnchors.find((a) => a.isMain);
  const leftAdjStation = stationAnchors
    .filter((a) => !a.isMain && (!mainStation || a.x < mainStation.x))
    .sort((a, b) => a.x - b.x)[0];
  const rightAdjStation = stationAnchors
    .filter((a) => !a.isMain && (!mainStation || a.x > mainStation.x))
    .sort((a, b) => b.x - a.x)[0];

  // -------------------------------------------------------------------------
  // 1. Detect Directional RFID Triangles & Diagonal Turnout Junctions
  // -------------------------------------------------------------------------
  let triangles: TriFeature[] = [];
  for (const e of cad.entities) {
    if (e.blockSource === 'PDF_QUARTER_DOME') continue;
    if (
      (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE' || e.type === 'SOLID') &&
      e.points &&
      e.points.length >= 3 &&
      e.points.length <= 6
    ) {
      const uniq: CadPoint[] = [];
      for (const p of e.points) {
        if (!uniq.some((u) => Math.hypot(u.x - p.x, u.y - p.y) < 1e-3)) uniq.push(p);
      }
      if (uniq.length !== 3) continue;

      // Reject unclosed 2-leg orthogonal L-corners (e.g. Shunt Quarter-Dome straight legs)
      const isClosedLoop =
        e.type === 'SOLID' ||
        e.points.length >= 4 && Math.hypot(e.points[0].x - e.points[e.points.length - 1].x, e.points[0].y - e.points[e.points.length - 1].y) <= 0.35;
      if (!isClosedLoop && e.points.length === 3) {
        const ax = e.points[1].x - e.points[0].x;
        const ay = e.points[1].y - e.points[0].y;
        const bx = e.points[2].x - e.points[1].x;
        const by = e.points[2].y - e.points[1].y;
        const la = Math.hypot(ax, ay);
        const lb = Math.hypot(bx, by);
        const legOrthoA = Math.abs(ax) <= 0.35 || Math.abs(ay) <= 0.35;
        const legOrthoB = Math.abs(bx) <= 0.35 || Math.abs(by) <= 0.35;
        const dotNorm = la > 0 && lb > 0 ? Math.abs(ax * bx + ay * by) / (la * lb) : 1;
        if (legOrthoA && legOrthoB && dotNorm <= 0.25) continue;
      }

      const d01 = Math.hypot(uniq[0].x - uniq[1].x, uniq[0].y - uniq[1].y);
      const d12 = Math.hypot(uniq[1].x - uniq[2].x, uniq[1].y - uniq[2].y);
      const d20 = Math.hypot(uniq[2].x - uniq[0].x, uniq[2].y - uniq[0].y);
      const maxEdge = Math.max(d01, d12, d20);
      const minEdge = Math.min(d01, d12, d20);
      if (maxEdge <= 0.1 || maxEdge > cad.bounds.width * 0.05 || minEdge / maxEdge < 0.15) continue;

      const cx = (uniq[0].x + uniq[1].x + uniq[2].x) / 3;
      const cy = (uniq[0].y + uniq[1].y + uniq[2].y) / 3;
      const pairs: Array<[number, number, number]> = [
        [0, 1, 2],
        [1, 2, 0],
        [2, 0, 1],
      ];
      // Prefer identifying a vertical/near-vertical base edge so skewed arrowheads never flip
      let apex: CadPoint | null = null;
      let baseMidX = cx;
      for (const [ia, ib, ic] of pairs) {
        const a = uniq[ia], b = uniq[ib], c = uniq[ic];
        const edgeDx = Math.abs(a.x - b.x);
        const edgeDy = Math.abs(a.y - b.y);
        if (edgeDx <= Math.max(0.35, maxEdge * 0.14) && edgeDy >= maxEdge * 0.38) {
          baseMidX = (a.x + b.x) * 0.5;
          if (Math.abs(c.x - baseMidX) >= maxEdge * 0.28) {
            apex = c;
            break;
          }
        }
      }
      if (!apex) {
        apex = uniq[0];
        let maxDx = Math.abs(uniq[0].x - cx);
        for (let i = 1; i < 3; i++) {
          const dx = Math.abs(uniq[i].x - cx);
          if (dx > maxDx) {
            maxDx = dx;
            apex = uniq[i];
          }
        }
        baseMidX = cx;
        if (maxDx < maxEdge * 0.18) continue;
      }

      triangles.push({
        cx,
        cy,
        facing: apex.x > baseMidX ? 'RIGHT' : 'LEFT',
        size: maxEdge,
        layer: e.layer,
        blockSource: e.blockSource,
      });
    }
  }
  let triGrid = new SpatialGrid(
    triangles.map((tri) => ({ ...tri, x: tri.cx, y: tri.cy })),
    Math.max(40, Math.max(effectiveHeight * 0.15, 80))
  );

  const turnoutJunctions: TurnoutJunction[] = [];
  for (const e of cad.entities) {
    if ((e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 2) {
      for (let i = 0; i < e.points.length - 1; i++) {
        const p1 = e.points[i];
        const p2 = e.points[i + 1];
        const dx = Math.abs(p2.x - p1.x);
        const dy = Math.abs(p2.y - p1.y);
        const len = Math.hypot(dx, dy);
        if (len < 3 * scaleFactor || len > 90 * scaleFactor || dy < 1.5) continue;
        const angDeg = Math.abs((Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI);
        const normAng = angDeg > 90 ? 180 - angDeg : angDeg;
        if (normAng >= 12 && normAng <= 72) {
          turnoutJunctions.push({
            mx: (p1.x + p2.x) / 2,
            my: (p1.y + p2.y) / 2,
            x1: p1.x,
            y1: p1.y,
            x2: p2.x,
            y2: p2.y,
            len,
          });
        }
      }
    }
  }
  const turnoutGrid = new SpatialGrid(
    turnoutJunctions.map((tj) => ({ ...tj, x: tj.mx, y: tj.my })),
    Math.max(30, 35 * scaleFactor)
  );
  const isNearTurnoutJunction = (px: number, py: number, maxDist = 28 * scaleFactor): boolean =>
    turnoutGrid.queryRadius(px, py, maxDist * 1.6).some(
      (tj) =>
        Math.hypot(tj.mx - px, tj.my - py) <= maxDist ||
        Math.hypot(tj.x1 - px, tj.y1 - py) <= maxDist * 0.8 ||
        Math.hypot(tj.x2 - px, tj.y2 - py) <= maxDist * 0.8
    );

  // -------------------------------------------------------------------------
  // 2. Non-Track Zoning, Structural Table Exclusion & Active Track Rail Floor
  // -------------------------------------------------------------------------
  const horizSegsAll: Array<{ y: number; x1: number; x2: number; len: number }> = [];
  const vertSegsAll: Array<{ x: number; minY: number; maxY: number; len: number }> = [];
  const minAnyHorizLen = Math.max(18 * scaleFactor, effectiveWidth * 0.025);
  const minVertDividerLen = Math.max(6 * scaleFactor, 4);
  const maxVertDividerLen = effectiveHeight * 0.48;
  for (const e of cad.entities) {
    if ((e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 2) {
      for (let i = 0; i < e.points.length - 1; i++) {
        const p1 = e.points[i];
        const p2 = e.points[i + 1];
        const dx = Math.abs(p2.x - p1.x);
        const dy = Math.abs(p2.y - p1.y);
        if (dy <= Math.max(0.8, dx * 0.008) && dx >= minAnyHorizLen) {
          horizSegsAll.push({ y: (p1.y + p2.y) * 0.5, x1: Math.min(p1.x, p2.x), x2: Math.max(p1.x, p2.x), len: dx });
        } else if (dx <= Math.max(0.6, dy * 0.025) && dy >= minVertDividerLen && dy <= maxVertDividerLen) {
          vertSegsAll.push({ x: (p1.x + p2.x) * 0.5, minY: Math.min(p1.y, p2.y), maxY: Math.max(p1.y, p2.y), len: dy });
        }
      }
    }
  }

  const isProseNoteText = (raw: string): boolean => {
    const c = raw.trim();
    if (!c) return true;
    if (
      /\b(?:NOTES?\s*:|LEGEND|REVISION|REV\.?\s*NO|PREPARED\s*BY|CHECKED\s*BY|APPROVED\s*BY|DRAWN\s*BY|VERIFIED\s*BY|SHIFTED\s+FROM|ADDED\s+\d+\s+MORE\s+TAGS|COMMUNICATION\s+MANDATORY|SHALL\s+BE|PROVIDED\s+AT|ACCORDANCE\s+WITH|REFER\s+DRG|TOWARDS\s+[A-Z]|FROM\s+[A-Z]|IB\s+BORDER|FOULING\s+MARK|KAVACH\s+EQUIPMENT)\b/i.test(
        c
      )
    ) {
      return true;
    }
    const words = c.split(/\s+/);
    if (words.length >= 5 && /[a-z]{3,}/.test(c)) return true;
    return false;
  };

  // Detect framed/tabular revision, signature, legend & RFID-allotment grids in any 2D region
  const tableKeywordRe =
    /\b(?:DATE|ALT\.?\s*NO|DESCRIPTION|OF\s+CHANGE|ALLOT(?:T)?ED|SPARE|BOARDER\s+LINE|PREPARED\s*BY|CHECKED\s*BY|APPROVED\s*BY|DRAWN\s*BY|VERIFIED\s*BY|REVISION|REV\.?\s*NO|VERSION|NOT\s+DRAWN\s+TO\s+SCALE|SIGNAL\s*&\s*TELECOMM|SHIFTED\s+FROM|REMOVED\s+SIGNAL|ADDED\s+\d+\s+MORE|ADDED\s+EXIT|MANDATORY\s+ZONE|REF\.?\s*SIP|LEGEND\s*:?|NOTES?\s*:?|S\.?\s*C\.?\s*RLY|DRAWN|CHECKED|APPROVED|PREPARED)\b/i;

  const vertGrid = new SpatialGrid(
    vertSegsAll.map((v) => ({ ...v, y: (v.minY + v.maxY) * 0.5 })),
    Math.max(40, 60 * scaleFactor)
  );
  const triGridRaw = new SpatialGrid(
    triangles.map((tri) => ({ ...tri, x: tri.cx, y: tri.cy })),
    Math.max(40, 60 * scaleFactor)
  );

  // Merge colinear/overlapping horizontal segments into distinct row spans for table-grid detection
  const sortedHForGrid = [...horizSegsAll]
    .filter((h) => h.len < effectiveWidth * 0.94 && h.len >= Math.max(25 * scaleFactor, 24))
    .sort((a, b) => a.y - b.y || a.x1 - b.x1);
  const tableCandidateRows: Array<{ y: number; x1: number; x2: number; hasTableWords: boolean; vertBridgeCount: number; triCount: number }> = [];
  for (const h of sortedHForGrid) {
    const bandHalfY = Math.max(9.5 * scaleFactor, 8);
    const wordsInBand = textGrid
      .queryBox(h.x1 - 4 * scaleFactor, h.y - bandHalfY, h.x2 + 4 * scaleFactor, h.y + bandHalfY)
      .filter((t) => t.x >= h.x1 - 4 * scaleFactor && t.x <= h.x2 + 4 * scaleFactor && Math.abs(t.y - h.y) <= bandHalfY);
    const kwHits = wordsInBand.filter((t) => tableKeywordRe.test(t.clean) || isProseNoteText(t.clean)).length;
    const standaloneRfidWords = wordsInBand.filter((t) => /^R[-–]?\d+/i.test(t.clean.trim())).length;
    const triNearRow = triGridRaw
      .queryBox(h.x1, h.y - 8 * scaleFactor, h.x2, h.y + 8 * scaleFactor)
      .filter((tr) => tr.cx >= h.x1 && tr.cx <= h.x2 && Math.abs(tr.cy - h.y) <= 8 * scaleFactor).length;
    if (triNearRow >= 1 && standaloneRfidWords >= 1) continue;
    const bridgedVertXs = new Set<number>();
    for (const v of vertGrid.queryBox(h.x1 - 2, h.y - 40 * scaleFactor, h.x2 + 2, h.y + 40 * scaleFactor)) {
      if (v.x >= h.x1 - 2 && v.x <= h.x2 + 2 && v.minY <= h.y + 2.0 && v.maxY >= h.y - 2.0 && v.len >= 12 * scaleFactor) {
        bridgedVertXs.add(Math.round(v.x / 2));
      }
    }
    const isRowTable =
      (kwHits >= 2 && (triNearRow === 0 || standaloneRfidWords === 0)) ||
      (kwHits >= 1 && bridgedVertXs.size >= 3 && triNearRow === 0);
    if (isRowTable) {
      tableCandidateRows.push({
        y: h.y,
        x1: h.x1,
        x2: h.x2,
        hasTableWords: kwHits >= 1,
        vertBridgeCount: bridgedVertXs.size,
        triCount: triNearRow,
      });
    }
  }

  // Group vertically stacked table candidate rows with overlapping X intervals into 2D excludedTableBoxes
  const excludedTableBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  const usedRowIdx = new Array(tableCandidateRows.length).fill(false);
  for (let i = 0; i < tableCandidateRows.length; i++) {
    if (usedRowIdx[i]) continue;
    const seed = tableCandidateRows[i];
    if (!seed.hasTableWords && seed.vertBridgeCount < 4) continue;
    usedRowIdx[i] = true;
    const stack = [seed];
    let minX = seed.x1, maxX = seed.x2, minY = seed.y, maxY = seed.y;
    let kwRows = seed.hasTableWords ? 1 : 0;
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < tableCandidateRows.length; j++) {
        if (usedRowIdx[j]) continue;
        const r = tableCandidateRows[j];
        const overlap = Math.min(maxX, r.x2) - Math.max(minX, r.x1);
        const minSpan = Math.min(maxX - minX, r.x2 - r.x1);
        if (overlap >= minSpan * 0.45 && r.y >= minY - 24 * scaleFactor && r.y <= maxY + 24 * scaleFactor) {
          usedRowIdx[j] = true;
          stack.push(r);
          minX = Math.min(minX, r.x1);
          maxX = Math.max(maxX, r.x2);
          minY = Math.min(minY, r.y);
          maxY = Math.max(maxY, r.y);
          if (r.hasTableWords) kwRows++;
          changed = true;
        }
      }
    }
    if (kwRows >= 1 && (stack.length >= 2 || maxY - minY >= 10 * scaleFactor)) {
      excludedTableBoxes.push({
        minX: minX - 4 * scaleFactor,
        minY: minY - 3.5 * scaleFactor,
        maxX: maxX + 4 * scaleFactor,
        maxY: maxY + 3.0 * scaleFactor,
      });
    }
  }

  const isHorizInExcludedTable = (x1: number, x2: number, y: number): boolean => {
    const span = Math.max(1e-3, x2 - x1);
    for (const tb of excludedTableBoxes) {
      if (y < tb.minY || y > tb.maxY) continue;
      const ov = Math.min(x2, tb.maxX) - Math.max(x1, tb.minX);
      if (ov >= span * 0.65) return true;
    }
    return false;
  };

  const rawRailYs: number[] = [];
  const minPreRailLen = Math.max(effectiveWidth * 0.08, 40);
  for (const h of horizSegsAll) {
    if (h.len < minPreRailLen) continue;
    if (isHorizInExcludedTable(h.x1, h.x2, h.y)) continue;
    rawRailYs.push(h.y);
  }
  rawRailYs.sort((a, b) => a - b);
  const longRailYsPre: number[] = [];
  for (const y of rawRailYs) {
    if (longRailYsPre.length === 0 || Math.abs(y - longRailYsPre[longRailYsPre.length - 1]) > 1.2) {
      longRailYsPre.push(y);
    }
  }

  const activeMinX = Number.isFinite(effMinX) && effMaxX > effMinX ? effMinX : cad.bounds.minX;
  const activeMaxX = Number.isFinite(effMaxX) && effMaxX > effMinX ? effMaxX : cad.bounds.maxX;
  const activeMinY = Number.isFinite(effMinY) && effMaxY > effMinY ? effMinY : cad.bounds.minY;
  const lowerQuarterY = activeMinY + effectiveHeight * 0.25;
  let titleBlockMaxY = activeMinY + effectiveHeight * (effectiveHeight > 400 ? 0.14 : 0.08);
  for (const t of allTexts) {
    if (
      t.y <= lowerQuarterY &&
      /(?:PREPARED\s*BY|CHECKED\s*BY|APPROVED\s*BY|DRG\.?\s*NO|SIGN\.|NAME\.)/i.test(t.clean)
    ) {
      if (t.y + 6 * scaleFactor > titleBlockMaxY) {
        titleBlockMaxY = t.y + 6 * scaleFactor;
      }
    }
  }
  const activeTrackRailYs = longRailYsPre.filter((y) => y > activeMinY + effectiveHeight * 0.08);
  const lowestTrackRailY = activeTrackRailYs.length >= 2 ? activeTrackRailYs[0] : undefined;
  if (lowestTrackRailY !== undefined) {
    if (titleBlockMaxY >= lowestTrackRailY - 1.5) {
      titleBlockMaxY = Math.max(activeMinY + effectiveHeight * 0.04, lowestTrackRailY - 2.0);
    }
  }

  // Helper to check if a point lies inside an active non-border track corridor (never erase real signals/labels on rails)
  const preRailSegs = horizSegsAll.filter((h) => {
    if (h.len < minPreRailLen) return false;
    if (isHorizInExcludedTable(h.x1, h.x2, h.y)) return false;
    if (h.y <= titleBlockMaxY) return false;
    if (h.len >= effectiveWidth * 0.88 && (h.y <= effMinY + effectiveHeight * 0.08 || h.y >= effMaxY - effectiveHeight * 0.08)) {
      const hasTrackFeatureNear =
        triGrid.queryBox(h.x1, h.y - 16 * scaleFactor, h.x2, h.y + 16 * scaleFactor).some((tr) => Math.abs(tr.cy - h.y) <= 14 * scaleFactor) ||
        textGrid
          .queryBox(h.x1, h.y - 18 * scaleFactor, h.x2, h.y + 18 * scaleFactor)
          .some((t) => /^R[-–]?\d+/i.test(t.clean) && Math.abs(t.y - h.y) <= 16 * scaleFactor);
      if (!hasTrackFeatureNear) return false;
    }
    return true;
  });
  const isNearLiveTrackCorridor = (px: number, py: number, tolY = 12 * Math.max(scaleFactor, 0.8)): boolean =>
    preRailSegs.some((r) => px >= r.x1 - 24 * scaleFactor && px <= r.x2 + 24 * scaleFactor && Math.abs(r.y - py) <= tolY);

  const noteBoxZones: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  const titleBlockZones: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [...excludedTableBoxes];
  for (const t of allTexts) {
    if (/(?:^\s*NOTES?\s*[:.-]?$|\bLEGEND\s*[:.-]?$|\bREVISION\s*HISTORY)/i.test(t.clean)) {
      if (isNearLiveTrackCorridor(t.x, t.y, 10 * scaleFactor)) continue;
      // Stop the note zone above any live track rail below t.y, or within a bounded corner-box height
      const belowRails = preRailSegs
        .filter((r) => t.x >= r.x1 - 24 * scaleFactor && t.x <= r.x2 + 24 * scaleFactor && r.y < t.y - 6 * scaleFactor)
        .map((r) => r.y);
      const nearestRailBelowY = belowRails.length > 0 ? Math.max(...belowRails) : -Infinity;
      const boxMinY = Math.max(
        activeMinY,
        t.y - Math.max(95 * scaleFactor, effectiveHeight * 0.24),
        Number.isFinite(nearestRailBelowY) ? nearestRailBelowY + 12 * scaleFactor : -Infinity
      );
      if (t.y + 8 * scaleFactor > boxMinY) {
        noteBoxZones.push({
          minX: Math.max(activeMinX, t.x - 30 * scaleFactor),
          minY: boxMinY,
          maxX: Math.min(activeMaxX, t.x + 280 * scaleFactor),
          maxY: t.y + 8 * scaleFactor,
        });
      }
    }
  }
  // Detect structured Title/Signature/Legend corner block(s) clustered by X-gap so left/right corner boxes never bridge across tracks
  const titleMarkers = allTexts
    .filter(
      (t) =>
        t.y <= activeMinY + effectiveHeight * 0.36 &&
        (lowestTrackRailY === undefined || t.y <= lowestTrackRailY + 14 * scaleFactor) &&
        (t.x >= activeMinX + effectiveWidth * 0.48 || /\b(?:REVISION\s*HISTORY|ALT\.?\s*NO)\b/i.test(t.clean)) &&
        /(?:\bCHECKED\b|\bDRAWN\b|\bREVISION\b|\bALT\.?\s*NO\b|\bS\.?C\.?RLY\.?DRG|\bSIGNAL\s*&\s*TELECOMM|\bREF:\s*SIG\.?PLAN|\bKAVACH\b|\bPREPARED\b)/i.test(
          t.clean
        )
    )
    .sort((a, b) => a.x - b.x);
  const titleClusters: AnnotatedText[][] = [];
  for (const tm of titleMarkers) {
    const last = titleClusters[titleClusters.length - 1];
    if (last && tm.x - last[last.length - 1].x <= Math.max(140 * scaleFactor, effectiveWidth * 0.16)) {
      last.push(tm);
    } else {
      titleClusters.push([tm]);
    }
  }
  for (const cluster of titleClusters) {
    if (cluster.length < 2) continue;
    const minTMX = Math.min(...cluster.map((t) => t.x));
    const maxTMX = Math.max(...cluster.map((t) => t.x));
    const maxTMY = Math.max(...cluster.map((t) => t.y));
    const tPad = Math.max(scaleFactor, 1.0);
    const nearRightEdge = maxTMX >= activeMaxX - effectiveWidth * 0.18;
    const clampedMaxY = Math.min(
      activeMinY + effectiveHeight * 0.34,
      maxTMY + 8 * tPad,
      lowestTrackRailY !== undefined ? lowestTrackRailY - 4 * tPad : Infinity
    );
    if (clampedMaxY > activeMinY) {
      titleBlockZones.push({
        minX: Math.max(activeMinX, minTMX - 65 * tPad),
        minY: activeMinY,
        maxX: nearRightEdge ? activeMaxX : Math.min(activeMaxX, maxTMX + 120 * tPad),
        maxY: clampedMaxY,
      });
    }
  }
  // Detect Legend line-style box (e.g. "1.DN Main" + "2.UP Main" / "MMTS Down", or standalone LEGEND heading with legend keywords)
  const legendMarkers = allTexts.filter(
    (t) =>
      t.y <= activeMinY + effectiveHeight * 0.38 &&
      (lowestTrackRailY === undefined || t.y <= lowestTrackRailY + 12 * scaleFactor) &&
      /^(?:[12]\.\s*(?:DN|UP)\s*MAIN|LEGEND\s*[:.-]?)$/i.test(t.clean.trim())
  );
  const singleLegendHeaders = allTexts.filter(
    (t) =>
      (lowestTrackRailY === undefined ? t.y <= activeMinY + effectiveHeight * 0.38 : t.y <= lowestTrackRailY - 10 * scaleFactor) &&
      /^LEGEND\s*[:.-]?$/i.test(t.clean.trim())
  );
  for (const lh of singleLegendHeaders) {
    const lPad = Math.max(scaleFactor, 1.0);
    const nearbyLegendWords = allTexts.filter(
      (t) =>
        Math.abs(t.x - lh.x) <= 95 * lPad &&
        t.y <= lh.y + 8 * lPad &&
        t.y >= activeMinY &&
        /^(?:SIGNAL|NORMAL|FOOT|TAG|TIN|DISCRIMINATION|EXIT|POINT|TURNOUT)$/i.test(t.clean.trim())
    );
    if (nearbyLegendWords.length >= 2) {
      const clampedMaxY = Math.min(
        lh.y + 8 * lPad,
        lowestTrackRailY !== undefined ? lowestTrackRailY - 4 * lPad : Infinity
      );
      if (clampedMaxY > activeMinY) {
        titleBlockZones.push({
          minX: Math.max(activeMinX, Math.min(lh.x, ...nearbyLegendWords.map((w) => w.x)) - 25 * lPad),
          minY: activeMinY,
          maxX: Math.min(activeMaxX, Math.max(lh.x, ...nearbyLegendWords.map((w) => w.x)) + 45 * lPad),
          maxY: clampedMaxY,
        });
      }
    }
  }
  if (legendMarkers.length >= 2) {
    const minLX = Math.min(...legendMarkers.map((t) => t.x));
    const maxLX = Math.max(...legendMarkers.map((t) => t.x));
    const maxLY = Math.max(...legendMarkers.map((t) => t.y));
    const lPad = Math.max(scaleFactor, 1.0);
    const clampedMaxY = Math.min(
      activeMinY + effectiveHeight * 0.34,
      maxLY + 10 * lPad,
      lowestTrackRailY !== undefined ? lowestTrackRailY - 4 * lPad : Infinity
    );
    if (clampedMaxY > activeMinY && maxLX - minLX <= effectiveWidth * 0.45) {
      titleBlockZones.push({
        minX: Math.max(activeMinX, minLX - 180 * lPad),
        minY: activeMinY,
        maxX: Math.min(activeMaxX, maxLX + 180 * lPad),
        maxY: clampedMaxY,
      });
    }
  }

  const isInNonTrackZone = (px: number, py: number): boolean => {
    if (py <= titleBlockMaxY) return true;
    for (const tz of titleBlockZones) {
      if (px >= tz.minX && px <= tz.maxX && py >= tz.minY && py <= tz.maxY) {
        if (isNearLiveTrackCorridor(px, py, 20 * Math.max(scaleFactor, 0.8))) continue;
        return true;
      }
    }
    for (const nz of noteBoxZones) {
      if (px >= nz.minX && px <= nz.maxX && py >= nz.minY && py <= nz.maxY) {
        if (!isNearLiveTrackCorridor(px, py, 16 * Math.max(scaleFactor, 0.8))) {
          return true;
        }
      }
    }
    if (
      textGrid
        .queryRadius(px, py, 15 * Math.max(scaleFactor, 0.8))
        .some((t) => /^STOP$/i.test(t.clean) && Math.hypot(t.x - px, t.y - py) <= 15 * Math.max(scaleFactor, 0.8))
    ) {
      return true;
    }
    return false;
  };

  const drawingNumberTexts = allTexts.filter((t) => /(?:IPU\.|ALT[-—]\d|DRG\.?\s*NO|FILE\.?NO)/i.test(t.clean));
  const isNearDrawingNumber = (px: number, py: number): boolean =>
    drawingNumberTexts.some((dt) => Math.hypot(dt.x - px, dt.y - py) <= 22 * scaleFactor);

  // -------------------------------------------------------------------------
  // 3. Detect Signal-Head Chambers (Circles, Octagons, 4-SPLINE, LINE loops) & Aspect Strokes
  // -------------------------------------------------------------------------
  const rawDetectedCircles: Array<{ x: number; y: number; r: number; blockSource?: string; layer: string }> = [];
  const quarterArcs: Array<{ cx: number; cy: number; r: number; blockSource?: string; layer: string }> = [];
  const shortLineOctSegs: Array<{ x1: number; y1: number; x2: number; y2: number; layer: string; blockSource?: string }> = [];
  const maxOctEdgeLen = Math.max(12, cad.bounds.width * 0.015);

  for (const e of cad.entities) {
    if (
      e.type === 'CIRCLE' &&
      e.center &&
      typeof e.radius === 'number' &&
      e.radius > 0.2 &&
      e.radius < cad.bounds.width * 0.025
    ) {
      rawDetectedCircles.push({ x: e.center.x, y: e.center.y, r: e.radius, blockSource: e.blockSource, layer: e.layer });
    } else if (e.type === 'LINE' && e.points && e.points.length >= 2) {
      const p1 = e.points[0];
      const p2 = e.points[1];
      const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (len >= 0.2 && len <= maxOctEdgeLen) {
        shortLineOctSegs.push({
          x1: p1.x,
          y1: p1.y,
          x2: p2.x,
          y2: p2.y,
          layer: e.layer,
          blockSource: e.blockSource,
        });
      }
    } else if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 8) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of e.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const w = maxX - minX;
      const h = maxY - minY;
      if (w > 0.4 && h > 0.4 && w < cad.bounds.width * 0.06 && h < cad.bounds.height * 0.06) {
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const r = (w + h) / 4;
        const ratio = Math.min(w, h) / Math.max(w, h);
        const isCircularRing =
          ratio >= 0.72 &&
          e.points.every((p) => {
            const d = Math.hypot(p.x - cx, p.y - cy);
            return d >= r * 0.72 && d <= r * 1.28;
          });
        const isOctagon = ratio >= 0.55 && e.points.length >= 8 && e.points.length <= 12;
        const isJoinedOctBar =
          !isOctagon &&
          e.points.length >= 10 &&
          e.points.length <= 44 &&
          ((w > h * 1.45 && w <= h * 6.5) || (h > w * 1.45 && h <= w * 6.5));

        if (isCircularRing || isOctagon) {
          rawDetectedCircles.push({ x: cx, y: cy, r, blockSource: e.blockSource, layer: e.layer });
        } else if (isJoinedOctBar) {
          const horizBar = w > h;
          const chamberSize = horizBar ? h : w;
          const longSpan = horizBar ? w : h;
          const k = Math.max(2, Math.min(6, Math.round(longSpan / chamberSize)));
          const step = longSpan / k;
          for (let ci = 0; ci < k; ci++) {
            rawDetectedCircles.push({
              x: horizBar ? minX + step * (ci + 0.5) : cx,
              y: horizBar ? cy : minY + step * (ci + 0.5),
              r: Math.min(step, chamberSize) * 0.5,
              blockSource: e.blockSource,
              layer: e.layer,
            });
          }
        }
      }
    } else if (e.type === 'SPLINE' && e.points && e.points.length === 4) {
      const p0 = e.points[0], p1 = e.points[1], p2 = e.points[2], p3 = e.points[3];
      const dx = Math.abs(p3.x - p0.x);
      const dy = Math.abs(p3.y - p0.y);
      if (dx >= 0.25 && dy >= 0.25 && dx < cad.bounds.width * 0.025 && Math.abs(dx - dy) <= Math.max(dx, dy) * 0.25) {
        const mxCtrl = (p1.x + p2.x) / 2;
        const myCtrl = (p1.y + p2.y) / 2;
        const c1x = p0.x, c1y = p3.y;
        const c2x = p3.x, c2y = p0.y;
        const d1 = Math.hypot(mxCtrl - c1x, myCtrl - c1y);
        const d2 = Math.hypot(mxCtrl - c2x, myCtrl - c2y);
        const cx = d1 > d2 ? c1x : c2x;
        const cy = d1 > d2 ? c1y : c2y;
        quarterArcs.push({ cx, cy, r: (dx + dy) / 2, blockSource: e.blockSource, layer: e.layer });
      }
    } else if (e.type === 'SPLINE' && e.points && e.points.length >= 8) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of e.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const w = maxX - minX;
      const h = maxY - minY;
      if (w > 0.4 && h > 0.4 && w < cad.bounds.width * 0.05 && h < cad.bounds.height * 0.05 && Math.min(w, h) / Math.max(w, h) >= 0.55) {
        rawDetectedCircles.push({
          x: (minX + maxX) / 2,
          y: (minY + maxY) / 2,
          r: (w + h) / 4,
          blockSource: e.blockSource,
          layer: e.layer,
        });
      }
    }
  }

  if (shortLineOctSegs.length >= 6 && shortLineOctSegs.length <= 80000) {
    const segMids = shortLineOctSegs.map((s, idx) => ({
      idx,
      x: (s.x1 + s.x2) * 0.5,
      y: (s.y1 + s.y2) * 0.5,
      s,
    }));
    const segGrid = new SpatialGrid(segMids, Math.max(4, maxOctEdgeLen));
    const visitedOctSeg = new Array(shortLineOctSegs.length).fill(false);
    const snapTol = 0.2;
    const isConnectedSeg = (a: (typeof shortLineOctSegs)[0], b: (typeof shortLineOctSegs)[0]): boolean =>
      Math.hypot(a.x1 - b.x1, a.y1 - b.y1) <= snapTol ||
      Math.hypot(a.x1 - b.x2, a.y1 - b.y2) <= snapTol ||
      Math.hypot(a.x2 - b.x1, a.y2 - b.y1) <= snapTol ||
      Math.hypot(a.x2 - b.x2, a.y2 - b.y2) <= snapTol;

    for (let i = 0; i < shortLineOctSegs.length; i++) {
      if (visitedOctSeg[i]) continue;
      visitedOctSeg[i] = true;
      const comp = [segMids[i]];
      const q = [segMids[i]];
      while (q.length > 0 && comp.length <= 24) {
        const cur = q.shift()!;
        for (const cand of segGrid.queryRadius(cur.x, cur.y, maxOctEdgeLen * 1.4)) {
          if (visitedOctSeg[cand.idx]) continue;
          if (isConnectedSeg(cur.s, cand.s)) {
            visitedOctSeg[cand.idx] = true;
            comp.push(cand);
            q.push(cand);
          }
        }
      }
      // Peel degree-1 external leaves (JRI legs '<', '>', '/' or post stems) before testing octagon cycle
      let core = [...comp];
      if (core.length > 6 && core.length <= 24) {
        let changed = true;
        while (changed && core.length > 6) {
          changed = false;
          const nextCore: typeof core = [];
          for (let ai = 0; ai < core.length; ai++) {
            const sa = core[ai].s;
            let p1Deg = 0;
            let p2Deg = 0;
            for (let bi = 0; bi < core.length; bi++) {
              if (ai === bi) continue;
              const sb = core[bi].s;
              if (Math.hypot(sa.x1 - sb.x1, sa.y1 - sb.y1) <= snapTol || Math.hypot(sa.x1 - sb.x2, sa.y1 - sb.y2) <= snapTol) p1Deg++;
              if (Math.hypot(sa.x2 - sb.x1, sa.y2 - sb.y1) <= snapTol || Math.hypot(sa.x2 - sb.x2, sa.y2 - sb.y2) <= snapTol) p2Deg++;
            }
            if (p1Deg === 0 || p2Deg === 0) {
              changed = true;
            } else {
              nextCore.push(core[ai]);
            }
          }
          core = nextCore;
        }
      }
      if (core.length >= 6 && core.length <= 10) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const m of core) {
          if (m.s.x1 < minX) minX = m.s.x1;
          if (m.s.x2 < minX) minX = m.s.x2;
          if (m.s.x1 > maxX) maxX = m.s.x1;
          if (m.s.x2 > maxX) maxX = m.s.x2;
          if (m.s.y1 < minY) minY = m.s.y1;
          if (m.s.y2 < minY) minY = m.s.y2;
          if (m.s.y1 > maxY) maxY = m.s.y1;
          if (m.s.y2 > maxY) maxY = m.s.y2;
        }
        const w = maxX - minX;
        const h = maxY - minY;
        if (w > 0.4 && h > 0.4 && w < cad.bounds.width * 0.04 && h < cad.bounds.height * 0.04 && Math.min(w, h) / Math.max(w, h) >= 0.65) {
          rawDetectedCircles.push({
            x: (minX + maxX) * 0.5,
            y: (minY + maxY) * 0.5,
            r: (w + h) * 0.25,
            blockSource: core[0].s.blockSource || 'LINE_OCTAGON',
            layer: core[0].s.layer,
          });
        }
      }
    }
  }

  const usedArc = new Array(quarterArcs.length).fill(false);
  for (let i = 0; i < quarterArcs.length; i++) {
    if (usedArc[i]) continue;
    usedArc[i] = true;
    const base = quarterArcs[i];
    let count = 1, sumX = base.cx, sumY = base.cy, sumR = base.r;
    for (let j = i + 1; j < quarterArcs.length; j++) {
      if (usedArc[j]) continue;
      if (Math.hypot(quarterArcs[j].cx - base.cx, quarterArcs[j].cy - base.cy) <= Math.max(base.r * 0.2, 0.15)) {
        usedArc[j] = true;
        count++;
        sumX += quarterArcs[j].cx;
        sumY += quarterArcs[j].cy;
        sumR += quarterArcs[j].r;
      }
    }
    if (count >= 3) {
      rawDetectedCircles.push({ x: sumX / count, y: sumY / count, r: sumR / count, blockSource: base.blockSource, layer: base.layer });
    }
  }

  // Reconstruct dashed/dotted circles (e.g., adjacent-station signals in DWG or flattened PDF arcs/dashes)
  {
    const multiLampSolidRadii: number[] = [];
    const preDashGrid = new SpatialGrid(rawDetectedCircles, Math.max(8, 16 * scaleFactor));
    for (const c of rawDetectedCircles) {
      if (c.r < absMinLampR || c.r > 18.0 * Math.max(scaleFactor, 1.0)) continue;
      const hasLampNb = preDashGrid.queryRadius(c.x, c.y, c.r * 3.8).some((nb) => {
        if (nb === c) return false;
        const rMax = Math.max(c.r, nb.r);
        const rMin = Math.min(c.r, nb.r);
        if (rMin / Math.max(rMax, 1e-4) < 0.8) return false;
        const dx = Math.abs(c.x - nb.x);
        const dy = Math.abs(c.y - nb.y);
        const dist = Math.hypot(dx, dy);
        return dist >= rMax * 1.4 && dist <= rMax * 3.4 && (dy <= rMax * 0.55 || dx <= rMax * 0.55);
      });
      if (hasLampNb) multiLampSolidRadii.push(c.r);
    }
    const solidRadii = (
      multiLampSolidRadii.length >= 4
        ? multiLampSolidRadii
        : rawDetectedCircles
            .map((c) => c.r)
            .filter((r) => r >= absMinLampR && r <= 12.0 * Math.max(scaleFactor, 1.0))
    ).sort((a, b) => a - b);
    const seedMedR = solidRadii.length > 0 ? solidRadii[Math.floor(solidRadii.length * 0.5)] : 1.8 * Math.max(scaleFactor, 1.0);
    const minDashR = Math.max(0.65, seedMedR * 0.72);
    const maxDashR = Math.max(seedMedR * 1.48, 5.5 * Math.max(scaleFactor, 1.0));
    const maxFragSpan = maxDashR * 1.45;

    interface DashArcFrag {
      x: number;
      y: number;
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
      pts: CadPoint[];
      layer: string;
    }
    const curvedArcFrags: DashArcFrag[] = [];
    const straightDashFrags: DashArcFrag[] = [];
    for (const e of cad.entities) {
      if (e.blockSource === 'DOTED_PDF_SIGNAL') continue;
      if ((e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 2 && e.points.length <= 10) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of e.points) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        const w = maxX - minX;
        const h = maxY - minY;
        const span = Math.max(w, h);
        const diag = Math.hypot(w, h);
        if (diag < Math.max(0.18, seedMedR * 0.1) || span > maxFragSpan) continue;
        if (e.points.length >= 8 && span > 0 && Math.min(w, h) / span >= 0.72) continue;
        const item: DashArcFrag = {
          x: (minX + maxX) * 0.5,
          y: (minY + maxY) * 0.5,
          minX,
          maxX,
          minY,
          maxY,
          pts: e.points,
          layer: e.layer,
        };
        if (e.points.length >= 3) {
          // Verify smooth non-closed open arc (skip closed glyph loops or sharp 90-degree letter bends)
          const pFirst = e.points[0];
          const pLast = e.points[e.points.length - 1];
          const closedLoop = Math.hypot(pLast.x - pFirst.x, pLast.y - pFirst.y) <= diag * 0.18;
          if (!closedLoop && e.points.length >= 4) {
            curvedArcFrags.push(item);
          }
        } else {
          straightDashFrags.push(item);
        }
      }
    }

    const rawSolidGrid = new SpatialGrid(rawDetectedCircles, Math.max(4, seedMedR * 3));
    const runDashedClusterPass = (frags: DashArcFrag[], curvedPass: boolean) => {
      if (frags.length < (curvedPass ? 3 : 6)) return;
      const dashTol = Math.max(1.06, Math.min(seedMedR * 0.62, 1.20 * Math.max(scaleFactor / 1.2, 1.0)));
      const fragGrid = new SpatialGrid(frags.map((f, idx) => ({ ...f, idx })), Math.max(3, seedMedR * 3));
      const usedFrag = new Array(frags.length).fill(false);

      for (let i = 0; i < frags.length; i++) {
        if (usedFrag[i]) continue;
        usedFrag[i] = true;
        const comp: DashArcFrag[] = [frags[i]];
        const q = [frags[i]];
        while (q.length > 0 && comp.length < 48) {
          const cur = q.shift()!;
          for (const cand of fragGrid.queryRadius(cur.x, cur.y, dashTol + maxFragSpan * 1.25)) {
            if (usedFrag[cand.idx]) continue;
            const gapX = Math.max(0, cur.minX - cand.maxX, cand.minX - cur.maxX);
            const gapY = Math.max(0, cur.minY - cand.maxY, cand.minY - cur.maxY);
            if (gapX <= dashTol && gapY <= dashTol) {
              usedFrag[cand.idx] = true;
              comp.push(cand);
              q.push(cand);
            }
          }
        }
        if (comp.length < (curvedPass ? 3 : 6)) continue;

        // Trim 1-2 outlier label/stem fragments protruding perpendicular to a multi-fragment dashed head
        let trimmedComp = comp;
        if (trimmedComp.length >= 6) {
          const ysSorted = trimmedComp.map((f) => f.y).sort((a, b) => a - b);
          const xsSorted = trimmedComp.map((f) => f.x).sort((a, b) => a - b);
          const medY = ysSorted[Math.floor(ysSorted.length / 2)];
          const medX = xsSorted[Math.floor(xsSorted.length / 2)];
          const bandLim = seedMedR * 1.28;
          const yBand = trimmedComp.filter((f) => Math.abs(f.y - medY) <= bandLim);
          const xBand = trimmedComp.filter((f) => Math.abs(f.x - medX) <= bandLim);
          const xSpan = xsSorted[xsSorted.length - 1] - xsSorted[0];
          const ySpan = ysSorted[ysSorted.length - 1] - ysSorted[0];
          if (xSpan >= ySpan && yBand.length >= 4 && yBand.length >= Math.ceil(trimmedComp.length * 0.72) && ySpan > seedMedR * 2.4) {
            trimmedComp = yBand;
          } else if (ySpan > xSpan && xBand.length >= 4 && xBand.length >= Math.ceil(trimmedComp.length * 0.72) && xSpan > seedMedR * 2.4) {
            trimmedComp = xBand;
          }
        }

        let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
        for (const f of trimmedComp) {
          if (f.minX < bx0) bx0 = f.minX;
          if (f.maxX > bx1) bx1 = f.maxX;
          if (f.minY < by0) by0 = f.minY;
          if (f.maxY > by1) by1 = f.maxY;
        }
        const bw = bx1 - bx0;
        const bh = by1 - by0;
        if (bw < minDashR * 1.5 || bh < minDashR * 1.5 || Math.max(bw, bh) > maxDashR * 14) continue;

        const horizChain = bw >= bh;
        const longSpan = horizChain ? bw : bh;
        const shortSpan = horizChain ? bh : bw;
        const ratio = longSpan / Math.max(shortSpan, 1e-4);
        const k = ratio >= 1.45 ? Math.max(1, Math.min(6, Math.round(ratio))) : 1;
        const cellW = horizChain ? bw / k : bw;
        const cellH = horizChain ? bh : bh / k;
        if (Math.min(cellW, cellH) / Math.max(cellW, cellH, 1e-4) < 0.72) continue;
        const cRad = (cellW + cellH) * 0.25;
        if (cRad < minDashR || cRad > maxDashR) continue;

        for (let ci = 0; ci < k; ci++) {
          const subCx = horizChain ? bx0 + (ci + 0.5) * cellW : (bx0 + bx1) * 0.5;
          const subCy = horizChain ? (by0 + by1) * 0.5 : by0 + (ci + 0.5) * cellH;
          if (
            rawSolidGrid
              .queryRadius(subCx, subCy, cRad * 1.2)
              .some((uc) => Math.hypot(uc.x - subCx, uc.y - subCy) < Math.max(uc.r, cRad) * 0.55)
          ) {
            continue;
          }
          const subX0 = horizChain ? bx0 + ci * cellW : bx0;
          const subX1 = subX0 + cellW;
          const subY0 = horizChain ? by0 : by0 + ci * cellH;
          const subY1 = subY0 + cellH;
          const subFrags = trimmedComp.filter(
            (f) =>
              f.x >= subX0 - 0.14 * cRad &&
              f.x <= subX1 + 0.14 * cRad &&
              f.y >= subY0 - 0.14 * cRad &&
              f.y <= subY1 + 0.14 * cRad
          );
          if (subFrags.length < (curvedPass ? 3 : 6)) continue;

          // Validate tight annular rim adherence + tangential direction (rejects SHX glyphs & rectangular boxes)
          let totalPts = 0;
          let rimPts = 0;
          let tangentOkFrags = 0;
          const rimFrags = new Set<number>();
          const quadMask = new Set<string>();
          subFrags.forEach((f, fIdx) => {
            let fragRimPts = 0;
            for (const p of f.pts) {
              totalPts++;
              const dist = Math.hypot(p.x - subCx, p.y - subCy);
              if (dist >= cRad * 0.76 && dist <= cRad * 1.24) {
                rimPts++;
                fragRimPts++;
                rimFrags.add(fIdx);
                if (Math.abs(p.x - subCx) > cRad * 0.14 && Math.abs(p.y - subCy) > cRad * 0.14) {
                  quadMask.add(`${p.x > subCx ? 1 : -1},${p.y > subCy ? 1 : -1}`);
                }
              }
            }
            if (fragRimPts === f.pts.length && f.pts.length >= 2) {
              const p0 = f.pts[0];
              const pN = f.pts[f.pts.length - 1];
              const vx = pN.x - p0.x;
              const vy = pN.y - p0.y;
              const vLen = Math.hypot(vx, vy);
              const rx = f.x - subCx;
              const ry = f.y - subCy;
              const rLen = Math.hypot(rx, ry);
              if (vLen > 0 && rLen > 0 && Math.abs(vx * rx + vy * ry) / (vLen * rLen) <= 0.45) {
                tangentOkFrags++;
              }
            }
          });
          const reqFrags = curvedPass ? 3 : 6;
          if (
            rimFrags.size >= reqFrags &&
            tangentOkFrags >= reqFrags &&
            quadMask.size >= 3 &&
            totalPts > 0 &&
            rimPts / totalPts >= 0.84
          ) {
            const dup = { x: subCx, y: subCy, r: cRad, blockSource: 'DOTED_PDF_SIGNAL', layer: comp[0].layer };
            rawDetectedCircles.push(dup);
            rawSolidGrid.insert(dup);
          }
        }
      }
    };

    runDashedClusterPass(curvedArcFrags, true);
    runDashedClusterPass(straightDashFrags, false);
  }

  const detectedCircles: typeof rawDetectedCircles = [];
  const circleDedupGrid = new SpatialGrid<(typeof rawDetectedCircles)[0]>([], Math.max(3, 5 * scaleFactor));
  for (const c of rawDetectedCircles) {
    const nearbyExisting = circleDedupGrid.queryRadius(c.x, c.y, c.r * 1.5 + 1);
    if (!nearbyExisting.some((uc) => Math.hypot(uc.x - c.x, uc.y - c.y) < Math.max(uc.r, c.r) * 0.4)) {
      detectedCircles.push(c);
      circleDedupGrid.insert(c);
    }
  }

  const chordSegments: Array<{ x: number; y: number; x1: number; y1: number; x2: number; y2: number; mx: number; my: number; len: number }> = [];
  for (const e of cad.entities) {
    if ((e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 2 && e.points.length < 8) {
      for (let i = 0; i < e.points.length - 1; i++) {
        const p1 = e.points[i];
        const p2 = e.points[i + 1];
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        if (len > 0.08 && len < cad.bounds.width * 0.05) {
          const mx = (p1.x + p2.x) / 2;
          const my = (p1.y + p2.y) / 2;
          chordSegments.push({ x: mx, y: my, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, mx, my, len });
        }
      }
    }
  }
  const chordGrid = new SpatialGrid(chordSegments, Math.max(4, 6 * scaleFactor));

  const solidBlankedCircles: Array<{ x: number; y: number; r: number }> = detectedCircles
    .filter((c) => c.blockSource === 'SOLID_FILL_LAMP')
    .map((c) => ({ x: c.x, y: c.y, r: c.r }));
  const hatchFillStrips: Array<{ x: number; y: number; minX: number; maxX: number; minY: number; maxY: number; w: number; h: number }> = [];
  const ingestFillLoop = (pts: CadPoint[]) => {
    if (!pts || pts.length < 3) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    if (w >= 0.8 && h >= 0.8 && w <= cad.bounds.width * 0.03 && Math.min(w, h) / Math.max(w, h) >= 0.72) {
      solidBlankedCircles.push({ x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5, r: (w + h) * 0.25 });
    } else if (
      (w >= 0.35 || h >= 0.35) &&
      w <= cad.bounds.width * 0.03 &&
      h <= cad.bounds.height * 0.03
    ) {
      hatchFillStrips.push({
        x: (minX + maxX) * 0.5,
        y: (minY + maxY) * 0.5,
        minX,
        maxX,
        minY,
        maxY,
        w,
        h,
      });
    }
  };
  for (const e of cad.entities) {
    if (e.type === 'HATCH' || e.type === 'SOLID') {
      if (e.points && e.points.length >= 3) {
        ingestFillLoop(e.points);
      }
      if (e.paths && e.paths.length > 0) {
        const flatPts = e.paths.flat();
        ingestFillLoop(flatPts);
      }
    }
  }
  const hatchStripGrid = new SpatialGrid(hatchFillStrips, Math.max(4, 6 * scaleFactor));
  const circleAspects: CircleAspect[] = [];
  const strokedAspects: CircleAspect[] = [];
  const unstrokedCircles: typeof detectedCircles = [];
  for (const c of detectedCircles) {
    let isBlanked =
      c.blockSource === 'SOLID_FILL_LAMP' ||
      solidBlankedCircles.some((sc) => sc !== c && Math.hypot(sc.x - c.x, sc.y - c.y) <= Math.max(c.r, sc.r) * 0.42);
    if (!isBlanked && hatchFillStrips.length > 0) {
      const localStrips = hatchStripGrid.queryRadius(c.x, c.y, c.r * 1.25).filter(
        (st) =>
          st.minX >= c.x - c.r * 1.18 &&
          st.maxX <= c.x + c.r * 1.18 &&
          st.minY >= c.y - c.r * 1.18 &&
          st.maxY <= c.y + c.r * 1.18 &&
          st.w <= c.r * 2.4 &&
          st.h <= c.r * 2.4
      );
      if (localStrips.length >= 4) {
        const sMinX = Math.min(...localStrips.map((st) => st.minX));
        const sMaxX = Math.max(...localStrips.map((st) => st.maxX));
        const sMinY = Math.min(...localStrips.map((st) => st.minY));
        const sMaxY = Math.max(...localStrips.map((st) => st.maxY));
        if (sMaxX - sMinX >= c.r * 1.1 && sMaxY - sMinY >= c.r * 1.1) {
          isBlanked = true;
        }
      }
    }

    // Detect external Junction Route Indicator ('<', '>', '/') feather/leg pairs extending out from rim
    let jriLeft = 0;
    let jriRight = 0;
    for (const s of chordGrid.queryRadius(c.x, c.y, c.r * 2.5)) {
      const d1 = Math.hypot(s.x1 - c.x, s.y1 - c.y);
      const d2 = Math.hypot(s.x2 - c.x, s.y2 - c.y);
      const dInner = Math.min(d1, d2);
      const dOuter = Math.max(d1, d2);
      if (dInner < c.r * 0.72 || dInner > c.r * 1.28) continue;
      if (dOuter < c.r * 1.38 || dOuter > c.r * 3.4) continue;
      const angleDeg = ((Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180) / Math.PI + 180) % 180;
      if (!((angleDeg >= 18 && angleDeg <= 72) || (angleDeg >= 108 && angleDeg <= 162))) continue;
      const outerX = d1 > d2 ? s.x1 : s.x2;
      if (outerX < c.x - c.r * 0.5) jriLeft++;
      else if (outerX > c.x + c.r * 0.5) jriRight++;
    }
    const hasJunctionRouteIndicator = jriLeft >= 2 || jriRight >= 2;
    const junctionRouteDirection: 'LEFT' | 'RIGHT' | undefined =
      jriLeft > jriRight ? 'LEFT' : jriRight > jriLeft ? 'RIGHT' : undefined;

    if (isBlanked) {
      const caBlank: CircleAspect = {
        x: c.x,
        y: c.y,
        r: c.r,
        aspect: 'Blank',
        rawPattern: 'Blanked(Black)',
        hasStrokes: false,
        isBlanked: true,
        hasJunctionRouteIndicator,
        junctionRouteDirection,
        blockSource: c.blockSource,
        layer: c.layer,
      };
      circleAspects.push(caBlank);
      continue;
    }

    // Gather interior aspect stroke candidates & merge collinear dashed fragments before counting orientations
    const rawInteriorSegs: Array<{ x1: number; y1: number; x2: number; y2: number; mx: number; my: number; len: number; angleDeg: number }> = [];
    for (const s of chordGrid.queryRadius(c.x, c.y, c.r * 1.25)) {
      if (Math.hypot(s.mx - c.x, s.my - c.y) > c.r * 0.86) continue;
      if (s.len < c.r * 0.25 || s.len > c.r * 2.4) continue;
      if (Math.hypot(s.x1 - c.x, s.y1 - c.y) > c.r * 1.12 || Math.hypot(s.x2 - c.x, s.y2 - c.y) > c.r * 1.12) continue;
      const angleDeg = ((Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180) / Math.PI + 180) % 180;
      rawInteriorSegs.push({ ...s, angleDeg });
    }

    const usedSeg = new Array(rawInteriorSegs.length).fill(false);
    let horiz = 0;
    let vert = 0;
    let diagPos = 0;
    let diagNeg = 0;
    const diagPosGroups: Array<{ mx: number; my: number }> = [];
    const diagNegGroups: Array<{ mx: number; my: number }> = [];
    for (let si = 0; si < rawInteriorSegs.length; si++) {
      if (usedSeg[si]) continue;
      usedSeg[si] = true;
      const base = rawInteriorSegs[si];
      const theta = (base.angleDeg * Math.PI) / 180;
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const nx = -uy;
      const ny = ux;
      const groupPts: Array<{ x: number; y: number }> = [
        { x: base.x1, y: base.y1 },
        { x: base.x2, y: base.y2 },
      ];
      let sumLen = base.len;

      for (let sj = si + 1; sj < rawInteriorSegs.length; sj++) {
        if (usedSeg[sj]) continue;
        const cand = rawInteriorSegs[sj];
        const rawDiff = Math.abs(cand.angleDeg - base.angleDeg);
        const angleDiff = Math.min(rawDiff, 180 - rawDiff);
        if (angleDiff > 14) continue;
        const perpDist = Math.abs((cand.mx - base.mx) * nx + (cand.my - base.my) * ny);
        if (perpDist > c.r * 0.16) continue;
        usedSeg[sj] = true;
        sumLen += cand.len;
        groupPts.push({ x: cand.x1, y: cand.y1 }, { x: cand.x2, y: cand.y2 });
      }

      let minProj = Infinity;
      let maxProj = -Infinity;
      for (const gp of groupPts) {
        const pr = (gp.x - base.mx) * ux + (gp.y - base.my) * uy;
        if (pr < minProj) minProj = pr;
        if (pr > maxProj) maxProj = pr;
      }
      const totalSpan = maxProj - minProj;
      const midProj = (minProj + maxProj) * 0.5;
      const mergedMx = base.mx + midProj * ux;
      const mergedMy = base.my + midProj * uy;
      if (totalSpan < c.r * 0.65 && sumLen < c.r * 0.58) continue;
      if (Math.hypot(mergedMx - c.x, mergedMy - c.y) > c.r * 0.58) continue;

      if (base.angleDeg <= 18 || base.angleDeg >= 162) horiz++;
      else if (base.angleDeg >= 72 && base.angleDeg <= 108) vert++;
      else if (base.angleDeg > 18 && base.angleDeg < 72) {
        diagPos++;
        diagPosGroups.push({ mx: mergedMx, my: mergedMy });
      } else {
        diagNeg++;
        diagNegGroups.push({ mx: mergedMx, my: mergedMy });
      }
    }
    if (horiz + vert + diagPos + diagNeg === 0) {
      unstrokedCircles.push(c);
      continue;
    }

    // Residual hatch strips from a solid black blanked circle (4+ parallel horizontal/vertical chords) -> treat as blanked chamber
    if ((horiz >= 4 && vert === 0 && diagPos === 0 && diagNeg === 0) || (vert >= 4 && horiz === 0 && diagPos === 0 && diagNeg === 0)) {
      circleAspects.push({
        x: c.x,
        y: c.y,
        r: c.r,
        aspect: 'Blank',
        rawPattern: 'Blanked(Black)',
        hasStrokes: false,
        isBlanked: true,
        hasJunctionRouteIndicator,
        junctionRouteDirection,
        blockSource: c.blockSource,
        layer: c.layer,
      });
      continue;
    }

    let aspect: CircleAspect['aspect'] = 'Blank';
    let rawPattern = 'Open-Circle(Blank)';
    let hasDiagnosticStrokes = true;
    let circleBlanked = false;
    const diagTotal = diagPos + diagNeg;
    const hasDistinctParallelPair = (pts: Array<{ mx: number; my: number }>): boolean => {
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          if (Math.hypot(pts[i].mx - pts[j].mx, pts[i].my - pts[j].my) >= c.r * 0.14) return true;
        }
      }
      return false;
    };
    const isDoubleDiagPos = diagPos >= 2 && hasDistinctParallelPair(diagPosGroups);
    const isDoubleDiagNeg = diagNeg >= 2 && hasDistinctParallelPair(diagNegGroups);

    if (horiz >= 1 && (horiz >= 2 * (vert + diagTotal) || (vert === 0 && diagTotal === 0))) {
      aspect = 'Green';
      rawPattern = horiz >= 2 ? 'Double-Horizontal(Green)' : 'Horizontal(Green)';
    } else if (vert >= 1 && (vert >= 2 * (horiz + diagTotal) || (horiz === 0 && diagTotal === 0))) {
      aspect = 'Red';
      rawPattern = vert >= 2 ? 'Double-Vertical(Red)' : 'Vertical(Red)';
    } else if (isDoubleDiagPos || isDoubleDiagNeg) {
      // Rule 2: Two or more distinct parallel slanted strokes ('//' or '\\') inside a chamber = Double Yellow
      aspect = 'Double Yellow';
      rawPattern = 'Double-Diagonal(Double Yellow)';
    } else if (diagPos >= 1 && diagNeg >= 1) {
      aspect = 'Yellow';
      rawPattern = 'Cross-Diagonal(Yellow)';
    } else if (diagTotal >= 1) {
      aspect = 'Yellow';
      rawPattern = 'Diagonal(Yellow)';
    } else {
      hasDiagnosticStrokes = false;
      circleBlanked = true;
    }
    const caObj: CircleAspect = {
      x: c.x,
      y: c.y,
      r: c.r,
      aspect,
      rawPattern,
      hasStrokes: hasDiagnosticStrokes,
      isBlanked: circleBlanked || undefined,
      hasJunctionRouteIndicator,
      junctionRouteDirection,
      blockSource: c.blockSource,
      layer: c.layer,
    };
    circleAspects.push(caObj);
    if (hasDiagnosticStrokes) strokedAspects.push(caObj);
  }

  // Admit open/unhatched uniform multi-lamp collinear circles (e.g. Chitgidda open-circle heads & scanned JANKAMPET lamps)
  const strokedActive = strokedAspects.filter((ca) => !isInNonTrackZone(ca.x, ca.y));
  const prelimStrokedRadii = strokedActive.map((ca) => ca.r).sort((a, b) => a - b);
  const prelimStrokedMed =
    prelimStrokedRadii.length > 0 ? prelimStrokedRadii[Math.floor(prelimStrokedRadii.length * 0.5)] : 0;
  const openCircleGrid = new SpatialGrid(
    unstrokedCircles.filter((c) => !isInNonTrackZone(c.x, c.y)),
    Math.max(8, 18 * scaleFactor)
  );
  const scanPureOpenMode = strokedActive.length < 4;
  for (const c of unstrokedCircles) {
    if (isInNonTrackZone(c.x, c.y)) continue;
    if (!scanPureOpenMode && c.r < prelimStrokedMed * 0.84) continue;
    const hasCollinearLampNeighbor = openCircleGrid.queryRadius(c.x, c.y, c.r * 3.8).some((nb) => {
      if (nb === c) return false;
      const rMax = Math.max(c.r, nb.r);
      const rMin = Math.min(c.r, nb.r);
      if (rMin / Math.max(rMax, 1e-4) < 0.78) return false;
      const dx = Math.abs(c.x - nb.x);
      const dy = Math.abs(c.y - nb.y);
      const dist = Math.hypot(dx, dy);
      return dist >= rMax * 1.4 && dist <= rMax * 3.6 && (dy <= rMax * 0.48 || dx <= rMax * 0.48);
    });
    const nearTrackRailInScan =
      scanPureOpenMode &&
      horizSegsAll.some((h) => Math.abs(h.y - c.y) <= Math.max(25 * scaleFactor, effectiveHeight * 0.08) && c.x >= h.x1 - 20 && c.x <= h.x2 + 20);
    if (hasCollinearLampNeighbor || nearTrackRailInScan) {
      circleAspects.push({
        x: c.x,
        y: c.y,
        r: c.r,
        aspect: 'Blank',
        rawPattern: 'Open-Circle(Blank)',
        hasStrokes: false,
        isBlanked: true,
        blockSource: c.blockSource,
        layer: c.layer,
      });
    }
  }

  // Calibrate medianLampR predominantly from solid stroked multi-lamp uniform-radius signal heads outside tables/legends
  const activeCircleAspects = circleAspects.filter((ca) => !isInNonTrackZone(ca.x, ca.y));
  const rawCaGrid = new SpatialGrid(activeCircleAspects, Math.max(8, 18 * scaleFactor));
  const solidMultiLampRadii: number[] = [];
  const multiLampRadii: number[] = [];
  for (const ca of activeCircleAspects) {
    let hasNeighborLamp = false;
    for (const nb of rawCaGrid.queryRadius(ca.x, ca.y, ca.r * 3.8)) {
      if (nb === ca) continue;
      const rMax = Math.max(ca.r, nb.r);
      const rMin = Math.min(ca.r, nb.r);
      if (rMin / Math.max(rMax, 1e-4) < 0.78) continue;
      const dx = Math.abs(ca.x - nb.x);
      const dy = Math.abs(ca.y - nb.y);
      const dist = Math.hypot(dx, dy);
      if (dist >= rMax * 1.4 && dist <= rMax * 3.4 && (dy <= rMax * 0.55 || dx <= rMax * 0.55)) {
        hasNeighborLamp = true;
        break;
      }
    }
    if (hasNeighborLamp) {
      multiLampRadii.push(ca.r);
      if (ca.hasStrokes && !ca.isBlanked && ca.blockSource !== 'DOTED_PDF_SIGNAL') {
        solidMultiLampRadii.push(ca.r);
      }
    }
  }
  const basisRadii = (
    solidMultiLampRadii.length >= 4
      ? solidMultiLampRadii
      : multiLampRadii.length >= 4
        ? multiLampRadii
        : activeCircleAspects.map((ca) => ca.r)
  ).sort((a, b) => a - b);
  // Pick densest modal cluster across multi-lamp chains (without large-radius sqrt bias that hijacks compact sheets)
  const modalPool =
    basisRadii.filter((rr) => rr >= absMinLampR).length >= 6
      ? basisRadii.filter((rr) => rr >= absMinLampR)
      : basisRadii;
  let modalR = modalPool.length > 0 ? modalPool[Math.floor(modalPool.length * 0.5)] : 1.5;
  if (modalPool.length >= 6) {
    let bestBinScore = -1;
    for (const rCand of modalPool) {
      const cnt = modalPool.filter((rr) => rr >= rCand * 0.78 && rr <= rCand * 1.28).length;
      const binScore = cnt * (1 + 0.04 * Math.min(2.5, rCand));
      if (binScore > bestBinScore) {
        bestBinScore = binScore;
        modalR = rCand;
      }
    }
  }
  const prelimMedR = modalR;
  const mainRadii = basisRadii.filter((r) => r >= prelimMedR * 0.65 && r <= prelimMedR * 1.65);
  const medianLampR = mainRadii.length > 0 ? mainRadii[Math.floor(mainRadii.length / 2)] : prelimMedR;
  const localScale = basisRadii.length > 0 ? Math.max(0.32, Math.min(2.4, medianLampR / 1.5)) : scaleFactor;

  const smallDotCircles = detectedCircles.filter(
    (c) => c.r >= Math.max(0.12, medianLampR * 0.10) && c.r <= medianLampR * 0.48
  );
  const smallDotGrid = new SpatialGrid(smallDotCircles, Math.max(4, medianLampR * 5));

  // Detect Shunt Position-Light Quarter-Domes dynamically relative to medianLampR (DWG + PDF)
  const quarterDomes: QuarterDome[] = [];
  const addQuarterDome = (qd: QuarterDome) => {
    if (
      quarterDomes.some(
        (existing) => Math.hypot(existing.cx - qd.cx, existing.cy - qd.cy) <= Math.max(existing.size, qd.size) * 0.65
      )
    ) {
      return;
    }
    quarterDomes.push(qd);
  };

  const reqDots = smallDotCircles.length >= 2;
  const minDomeSpan = Math.max(1.1, medianLampR * 1.25);
  const minRealDomeSpan = Math.max(minDomeSpan, medianLampR * 1.85);
  const maxDomeSpan = Math.max(8.0, medianLampR * 6.0);
  for (const e of cad.entities) {
    if (
      e.blockSource === 'PDF_QUARTER_DOME' ||
      ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 4 && e.points.length <= 8 && !e.id.startsWith('rtri_')) ||
      (e.type === 'SPLINE' && e.points && e.points.length >= 6 && e.points.length <= 12)
    ) {
      if (!e.points || e.points.length < 3) continue;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of e.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const w = maxX - minX;
      const h = maxY - minY;
      const maxDim = Math.max(w, h);
      const minDim = Math.min(w, h);
      if (maxDim < minRealDomeSpan || maxDim > maxDomeSpan || minDim / maxDim < 0.6) continue;
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const enclosedDots = smallDotGrid
        .queryBox(minX - 0.5, minY - 0.5, maxX + 0.5, maxY + 0.5)
        .filter((d) => d.x >= minX && d.x <= maxX && d.y >= minY && d.y <= maxY);
      if (reqDots && (enclosedDots.length < 1 || enclosedDots.length > 4)) continue;
      if (!reqDots && e.blockSource !== 'PDF_QUARTER_DOME' && e.points.length > 5 && enclosedDots.length === 0) continue;
      let cornerX: number | undefined;
      let cornerY: number | undefined;
      let bestDegDist = Infinity;
      for (const pt of e.points) {
        const edgeDist = Math.min(Math.abs(pt.x - minX), Math.abs(pt.x - maxX)) + Math.min(Math.abs(pt.y - minY), Math.abs(pt.y - maxY));
        if (edgeDist < bestDegDist) {
          bestDegDist = edgeDist;
          cornerX = Math.abs(pt.x - minX) < Math.abs(pt.x - maxX) ? minX : maxX;
          cornerY = Math.abs(pt.y - minY) < Math.abs(pt.y - maxY) ? minY : maxY;
        }
      }
      addQuarterDome({
        cx,
        cy,
        size: (w + h) * 0.5,
        minX,
        maxX,
        minY,
        maxY,
        cornerX,
        cornerY,
        dotCount: enclosedDots.length,
        blockSource: e.blockSource || 'QUARTER_DOME',
        layer: e.layer,
      });
    }
  }

  // Also detect Quarter-Domes formed by 2 orthogonal LINE legs enclosing small position-light dot circles
  const orthoCandidates = chordSegments.filter((s) => s.len >= minDomeSpan && s.len <= maxDomeSpan);
  const orthoH: typeof orthoCandidates = [];
  const orthoV: typeof orthoCandidates = [];
  for (const s of orthoCandidates) {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    if (dy <= s.len * 0.16) orthoH.push(s);
    else if (dx <= s.len * 0.16) orthoV.push(s);
  }
  const orthoVGrid = new SpatialGrid(orthoV, Math.max(4, maxDomeSpan * 1.4));
  for (const hs of orthoH) {
    for (const vs of orthoVGrid.queryRadius(hs.mx, hs.my, maxDomeSpan * 1.4)) {
      const pairTol = Math.max(0.4, medianLampR * 0.45);
      const hEnds = [{ x: hs.x1, y: hs.y1 }, { x: hs.x2, y: hs.y2 }];
      const vEnds = [{ x: vs.x1, y: vs.y1 }, { x: vs.x2, y: vs.y2 }];
      let shared: CadPoint | null = null;
      for (const he of hEnds) {
        for (const ve of vEnds) {
          if (Math.hypot(he.x - ve.x, he.y - ve.y) <= pairTol) {
            shared = { x: (he.x + ve.x) * 0.5, y: (he.y + ve.y) * 0.5 };
            break;
          }
        }
        if (shared) break;
      }
      if (!shared) continue;
      const ratioHV = Math.min(hs.len, vs.len) / Math.max(hs.len, vs.len);
      if (ratioHV < 0.62) continue;
      const minX = Math.min(hs.x1, hs.x2, vs.x1, vs.x2);
      const maxX = Math.max(hs.x1, hs.x2, vs.x1, vs.x2);
      const minY = Math.min(hs.y1, hs.y2, vs.y1, vs.y2);
      const maxY = Math.max(hs.y1, hs.y2, vs.y1, vs.y2);
      const enclosedDots = smallDotGrid
        .queryBox(minX, minY, maxX, maxY)
        .filter((d) => d.x >= minX && d.x <= maxX && d.y >= minY && d.y <= maxY);
      if (enclosedDots.length >= 1 && enclosedDots.length <= 3) {
        addQuarterDome({
          cx: (minX + maxX) * 0.5,
          cy: (minY + maxY) * 0.5,
          size: (maxX - minX + (maxY - minY)) * 0.5,
          minX,
          maxX,
          minY,
          maxY,
          cornerX: shared.x,
          cornerY: shared.y,
          dotCount: enclosedDots.length,
          blockSource: 'CORNER_QUARTER_DOME',
          layer: 'VECTOR',
        });
      }
    }
  }

  // Extract vertical signal mast stems near signal symbols
  const postStems: PostStem[] = [];
  const minStemLen = Math.max(1.5, medianLampR * 1.8);
  const maxStemLen = Math.max(12.0, medianLampR * 14.0);
  for (const e of cad.entities) {
    if ((e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 2) {
      for (let i = 0; i < e.points.length - 1; i++) {
        const p1 = e.points[i];
        const p2 = e.points[i + 1];
        const dx = Math.abs(p2.x - p1.x);
        const dy = Math.abs(p2.y - p1.y);
        if (dx <= Math.max(0.35, medianLampR * 0.25) && dy >= minStemLen && dy <= maxStemLen) {
          const minY = Math.min(p1.y, p2.y);
          const maxY = Math.max(p1.y, p2.y);
          postStems.push({ x: (p1.x + p2.x) * 0.5, minY, maxY, midY: (minY + maxY) * 0.5, len: dy });
        }
      }
    }
  }

  // Post-calibration cleanup: strip table-zone triangles, Quarter-Dome impostors, and sub-lamp glyph noise
  const minRfidTriEdge = Math.max(medianLampR * 1.45, 2.2 * scaleFactor);
  const fullSizedTris = triangles.filter(
    (tr) =>
      !isInNonTrackZone(tr.cx, tr.cy) &&
      tr.size >= minRfidTriEdge &&
      !quarterDomes.some(
        (qd) => tr.cx >= qd.minX - 1.5 && tr.cx <= qd.maxX + 1.5 && tr.cy >= qd.minY - 1.5 && tr.cy <= qd.maxY + 1.5
      )
  );
  if (fullSizedTris.length >= 4) {
    triangles = fullSizedTris;
  } else {
    triangles = triangles.filter(
      (tr) =>
        !isInNonTrackZone(tr.cx, tr.cy) &&
        !quarterDomes.some(
          (qd) => tr.cx >= qd.minX - 1.5 && tr.cx <= qd.maxX + 1.5 && tr.cy >= qd.minY - 1.5 && tr.cy <= qd.maxY + 1.5
        )
    );
  }
  triGrid = new SpatialGrid(
    triangles.map((tri) => ({ ...tri, x: tri.cx, y: tri.cy })),
    Math.max(40, Math.max(effectiveHeight * 0.15, 80))
  );

  // Restrict main signal head clusters to uniform main lamp radii outside Quarter-Domes, LC Gate Booms & tables
  const boomTextPoints = allTexts
    .filter((t) => /\bBOOM\b/i.test(t.clean))
    .map((t) => ({ x: t.x, y: t.y }));
  const mainCircleAspects = circleAspects.filter((ca) => {
    if (isInNonTrackZone(ca.x, ca.y)) return false;
    // Rule 3: ignore circles smaller than half (0.50x) or larger than 1.75x modal main lamp size
    if (ca.r < medianLampR * 0.50 || ca.r > medianLampR * 1.75) return false;
    if (ca.r < medianLampR * 0.65 && !ca.hasStrokes) return false;
    if (boomTextPoints.some((bp) => Math.hypot(bp.x - ca.x, bp.y - ca.y) <= Math.max(14 * localScale, medianLampR * 10))) {
      return false;
    }
    const inDome = quarterDomes.some(
      (qd) => ca.x >= qd.minX && ca.x <= qd.maxX && ca.y >= qd.minY && ca.y <= qd.maxY
    );
    return !inDome;
  });

  const aspectGrid = new SpatialGrid(
    mainCircleAspects.map((ca, idx) => ({ ...ca, idx })),
    Math.max(4, medianLampR * 5)
  );
  const visitedC = new Array(mainCircleAspects.length).fill(false);
  const signalClusters: CircleAspect[][] = [];
  for (let i = 0; i < mainCircleAspects.length; i++) {
    if (visitedC[i]) continue;
    const queue = [i];
    visitedC[i] = true;
    const grp: CircleAspect[] = [];
    while (queue.length > 0) {
      const idx = queue.shift()!;
      const cur = mainCircleAspects[idx];
      grp.push(cur);
      const maxR = Math.max(cur.r, medianLampR);
      for (const other of aspectGrid.queryRadius(cur.x, cur.y, maxR * 3.8)) {
        if (visitedC[other.idx]) continue;
        const pairMaxR = Math.max(cur.r, other.r);
        const pairMinR = Math.min(cur.r, other.r);
        if (pairMinR / Math.max(pairMaxR, 1e-4) < 0.72) continue;
        const dx = Math.abs(cur.x - other.x);
        const dy = Math.abs(cur.y - other.y);
        if (((dy <= pairMaxR * 1.2 && dx <= pairMaxR * 3.4) || (dx <= pairMaxR * 1.2 && dy <= pairMaxR * 3.4)) && grp.length < 6) {
          visitedC[other.idx] = true;
          queue.push(other.idx);
        }
      }
    }
    if (grp.length >= 1 && grp.length <= 6) signalClusters.push(grp);
  }

  // -------------------------------------------------------------------------
  // 4. Word-Merged Line Labels, Arbitrary Track Rails, Local Gap & Arrows
  // -------------------------------------------------------------------------
  const lineKeywordRe = /^(?:UP|DN|DOWN|MMTS|COMM|COMMON|FAST|SLOW|EXPRESS|GOODS|PASSENGER|SUBURBAN|LOOP|LOOPLINE|MAIN|MAINLINE|UPLINE|DOWNLINE|DNLINE|ROAD|RD|LINE(?:[-—]?\d+)?|SIDING|BYPASS|3RD|4TH|5TH|6TH|(?:UP|DN)[-]?\d+|1\.?DN|2\.?UP)$/i;
  const fullLinePhraseRe = /\b(?:UP|DN|DOWN|COMMON|COMM|FAST|SLOW|GOODS|PASSENGER|SUBURBAN|EXPRESS|LOOP|MAIN|MMTS|3RD|4TH|5TH|6TH)\b.*\b(?:LINE|LOOPLINE|MAIN|MAINLINE|LOOP|FAST|SLOW|ROAD|LINE[-—]?\d+)\b|\b(?:UP|DN|DOWN|COMMON|COMM)\s*[-]?\s*(?:MAIN|LOOP|LOOPLINE|MAINLINE|FAST|SLOW)\b|\bMMTS\s+(?:UP|DN|DOWN|LINE[-—]?\d+)\b|\b(?:UP|DN|DOWN)\s*[-]?\s*\d+\b|\b(?:LOOP|ROAD|RD)\s*[-]?\s*\d+\b/i;

  const lineLabels: AnnotatedText[] = allTexts.filter(
    (t) =>
      !isInNonTrackZone(t.x, t.y) &&
      !isProseNoteText(t.clean) &&
      t.clean.length <= 36 &&
      fullLinePhraseRe.test(t.clean)
  );

  // Assemble horizontally adjacent word-split track labels (e.g. PDF "MMTS" + "UP" + "MAIN", "LOOP" + "LINE")
  const wordLineTokens = allTexts
    .filter(
      (t) =>
        !isInNonTrackZone(t.x, t.y) &&
        !isProseNoteText(t.clean) &&
        t.clean.length <= 20 &&
        lineKeywordRe.test(t.clean.trim())
    )
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const usedPhraseTok = new Set<string>();
  for (let i = 0; i < wordLineTokens.length; i++) {
    const start = wordLineTokens[i];
    if (usedPhraseTok.has(start.id)) continue;
    const seq = [start];
    let cur = start;
    for (let j = i + 1; j < wordLineTokens.length && seq.length < 4; j++) {
      const cand = wordLineTokens[j];
      if (usedPhraseTok.has(cand.id)) continue;
      const curH = cur.height ?? 3;
      const candH = cand.height ?? 3;
      const dyTol = Math.max(2.2, Math.max(curH, candH) * 0.9, localScale * 1.4);
      if (Math.abs(cand.y - cur.y) > dyTol) continue;
      const charW = Math.max(2.5, Math.max(curH, candH) * 0.85, 3.2 * localScale);
      const estWidth = (cur.clean.length + 1) * charW;
      const dx = cand.x - cur.x;
      if (dx > 0 && dx <= Math.max(18 * localScale, estWidth * 1.6)) {
        seq.push(cand);
        cur = cand;
      }
    }
    if (seq.length >= 2) {
      const phrase = seq.map((w) => w.clean.trim()).join(' ');
      if (fullLinePhraseRe.test(phrase) && phrase.length <= 36) {
        for (const w of seq) usedPhraseTok.add(w.id);
        const avgX = seq.reduce((acc, w) => acc + w.x, 0) / seq.length;
        const avgY = seq.reduce((acc, w) => acc + w.y, 0) / seq.length;
        const maxH = Math.max(...seq.map((w) => w.height ?? 3));
        if (!lineLabels.some((ex) => Math.hypot(ex.x - avgX, ex.y - avgY) <= 12 * localScale && normalizeLineName(ex.clean) === normalizeLineName(phrase))) {
          lineLabels.push({
            id: `phrase_${lineLabels.length + 1}`,
            text: phrase,
            clean: phrase,
            x: avgX,
            y: avgY,
            height: maxH,
            layer: start.layer,
            blockSource: start.blockSource,
          });
        }
      }
    }
  }

  const rawHorizSegs: Array<{ y: number; x1: number; x2: number }> = [];
  const minTrackSegLen = Math.max(effectiveWidth * 0.025, 12 * Math.max(localScale, medianLampR * 0.7));
  for (const h of horizSegsAll) {
    if (h.len < minTrackSegLen) continue;
    if (isHorizInExcludedTable(h.x1, h.x2, h.y)) continue;
    // Skip outer drawing-frame border lines that carry zero track features (RFID / signal clusters)
    if (h.len >= effectiveWidth * 0.88 && (h.y <= effMinY + effectiveHeight * 0.08 || h.y >= effMaxY - effectiveHeight * 0.08)) {
      const hasTrackFeatureNear =
        triGrid.queryBox(h.x1, h.y - 16 * localScale, h.x2, h.y + 16 * localScale).some((tr) => Math.abs(tr.cy - h.y) <= 14 * localScale) ||
        textGrid
          .queryBox(h.x1, h.y - 18 * localScale, h.x2, h.y + 18 * localScale)
          .some((t) => /^R[-–]?\d+/i.test(t.clean) && Math.abs(t.y - h.y) <= 16 * localScale);
      if (!hasTrackFeatureNear) continue;
    }
    rawHorizSegs.push({ y: h.y, x1: h.x1, x2: h.x2 });
  }
  rawHorizSegs.sort((a, b) => a.y - b.y);
  const thinRails: Array<{ y: number; minX: number; maxX: number }> = [];
  for (const seg of rawHorizSegs) {
    if (seg.y <= titleBlockMaxY) continue;
    if (isInNonTrackZone((seg.x1 + seg.x2) * 0.5, seg.y)) continue;
    const prev = thinRails[thinRails.length - 1];
    if (prev && Math.abs(prev.y - seg.y) <= Math.max(1.2, medianLampR * 1.1)) {
      prev.y = (prev.y + seg.y) * 0.5;
      prev.minX = Math.min(prev.minX, seg.x1);
      prev.maxX = Math.max(prev.maxX, seg.x2);
    } else {
      thinRails.push({ y: seg.y, minX: seg.x1, maxX: seg.x2 });
    }
  }

  // Merge double-line track ribbons (closely parallel rails overlapping horizontally) into single centerlines
  const trackRails: TrackRail[] = [];
  const maxRibbonThickness = Math.max(3.2 * localScale, medianLampR * 4.5);
  for (const tr of thinRails) {
    const prev = trackRails[trackRails.length - 1];
    if (prev) {
      const gapY = tr.y - prev.y;
      const overlap = Math.min(prev.maxX, tr.maxX) - Math.max(prev.minX, tr.minX);
      const minSpan = Math.min(prev.maxX - prev.minX, tr.maxX - tr.minX);
      if (gapY <= maxRibbonThickness && overlap >= minSpan * 0.45) {
        prev.y = (prev.y + tr.y) * 0.5;
        prev.minX = Math.min(prev.minX, tr.minX);
        prev.maxX = Math.max(prev.maxX, tr.maxX);
        continue;
      }
    }
    trackRails.push({ railId: trackRails.length + 1, y: tr.y, minX: tr.minX, maxX: tr.maxX });
  }

  const minMajorSpan = Math.max(effectiveWidth * 0.11, medianLampR * 45, 70 * localScale);
  const majorTrackRails = trackRails.filter((r) => r.maxX - r.minX >= minMajorSpan);
  let spacingRails = majorTrackRails.length >= 2 ? majorTrackRails : trackRails;

  const rawGaps: number[] = [];
  for (let i = 1; i < spacingRails.length; i++) {
    const gap = spacingRails[i].y - spacingRails[i - 1].y;
    if (gap >= Math.max(4, medianLampR * 3.5) && gap <= effectiveHeight * 0.45) {
      rawGaps.push(gap);
    }
  }
  const significantGaps = rawGaps.filter((g) => g >= Math.max(10 * localScale, effectiveHeight * 0.035));
  const railGaps = significantGaps.length >= 2 ? significantGaps : rawGaps;
  railGaps.sort((a, b) => a - b);
  const measuredTrackGapY =
    railGaps.length > 0
      ? Math.max(8 * localScale, railGaps[Math.floor(railGaps.length * 0.5)])
      : Math.max(14, effectiveHeight * 0.08);

  const localGapY = (px: number, py: number): number => {
    const padX = Math.max(40, 20 * localScale);
    const nearbyYs = spacingRails
      .filter((r) => px >= r.minX - padX && px <= r.maxX + padX)
      .map((r) => r.y);
    if (nearbyYs.length < 2) return measuredTrackGapY;
    const tolOnRail = Math.max(4, medianLampR * 1.5);
    let below = -Infinity;
    let above = Infinity;
    for (let i = 0; i < nearbyYs.length; i++) {
      const ry = nearbyYs[i];
      if (ry <= py - tolOnRail && ry > below) below = ry;
      if (ry >= py + tolOnRail && ry < above) above = ry;
    }
    const onRail = nearbyYs.find((ry) => Math.abs(ry - py) < tolOnRail);
    if (onRail !== undefined) {
      const gapA = Number.isFinite(above) ? above - onRail : Infinity;
      const gapB = Number.isFinite(below) ? onRail - below : Infinity;
      const g = Math.min(gapA, gapB);
      if (Number.isFinite(g) && g >= Math.max(10, medianLampR * 4.5) && g <= effectiveHeight * 0.45) {
        return g;
      }
    } else if (Number.isFinite(below) && Number.isFinite(above)) {
      const corridorGap = above - below;
      if (corridorGap >= Math.max(10, medianLampR * 4.5) && corridorGap <= effectiveHeight * 0.45) {
        return corridorGap;
      }
    }
    return measuredTrackGapY;
  };

  for (const rail of trackRails) {
    const ll = lineLabels
      .filter((t) => {
        if (t.x < rail.minX - 60 * localScale || t.x > rail.maxX + 60 * localScale) return false;
        const gAtLbl = localGapY(t.x, rail.y);
        return Math.abs(t.y - rail.y) <= gAtLbl * 0.52;
      })
      .sort((a, b) => {
        const bayPenA = /\bLINE[-\s—]*\d+$/i.test(a.clean) ? 20 : 0;
        const bayPenB = /\bLINE[-\s—]*\d+$/i.test(b.clean) ? 20 : 0;
        if (bayPenA !== bayPenB) return bayPenA - bayPenB;
        return Math.abs(a.y - rail.y) - Math.abs(b.y - rail.y);
      })[0];
    if (ll) rail.lineName = normalizeLineName(ll.clean);
  }

  // Prune unlabelled zero-RFID horizontals (e.g. long 200m/600m dimension lines or platform outlines)
  // that shadow an active RFID-bearing track rail so signals and foot tags never snap to dimension lines.
  const railEvidence = new Map<number, { triCnt: number; rfidCnt: number; named: boolean }>();
  const evDy = Math.max(4 * localScale, Math.min(medianLampR * 2.3, measuredTrackGapY * 0.25));
  for (const r of trackRails) {
    const triCnt = triGrid
      .queryBox(r.minX - 10 * localScale, r.y - evDy, r.maxX + 10 * localScale, r.y + evDy)
      .filter((tr) => Math.abs(tr.cy - r.y) <= evDy).length;
    const rfidCnt = textGrid
      .queryBox(r.minX - 10 * localScale, r.y - evDy, r.maxX + 10 * localScale, r.y + evDy)
      .filter(
        (t) =>
          /^(?:R[-\s]?\d+[A-Z0-9-]*|N[-\s]?\d+[A-Z0-9-]*)$/i.test(t.clean) &&
          Math.abs(t.y - r.y) <= evDy
      ).length;
    railEvidence.set(r.railId, { triCnt, rfidCnt, named: Boolean(r.lineName) });
  }
  const dropShadowRailIds = new Set<number>();
  for (const rCand of trackRails) {
    const ev = railEvidence.get(rCand.railId)!;
    if (ev.rfidCnt > 0) continue;
    const candSpan = Math.max(1, rCand.maxX - rCand.minX);
    const shadowedBy = trackRails.find((rReal) => {
      if (rReal.railId === rCand.railId) return false;
      const rev = railEvidence.get(rReal.railId)!;
      if (rev.rfidCnt < 2) return false;
      const midX = (Math.max(rReal.minX, rCand.minX) + Math.min(rReal.maxX, rCand.maxX)) * 0.5;
      const gHere = Math.max(localGapY(midX, rReal.y), measuredTrackGapY);
      const maxShadowDy = ev.triCnt > 0 ? gHere * 0.52 : gHere * 0.68;
      if (Math.abs(rReal.y - rCand.y) > maxShadowDy) return false;
      const overlap = Math.min(rReal.maxX, rCand.maxX) - Math.max(rReal.minX, rCand.minX);
      return overlap >= candSpan * 0.45;
    });
    if (shadowedBy) {
      if (!shadowedBy.lineName && rCand.lineName) {
        shadowedBy.lineName = rCand.lineName;
      }
      dropShadowRailIds.add(rCand.railId);
    }
  }
  // Drop unlabelled zero-RFID table/legend horizontal divider lines completely outside the major RFID-bearing track yard band
  const majorRfidRailYs = trackRails
    .filter((r) => r.maxX - r.minX >= minMajorSpan && (railEvidence.get(r.railId)?.rfidCnt || 0) >= 2)
    .map((r) => r.y)
    .sort((a, b) => a - b);
  const yardBandYs =
    majorRfidRailYs.length >= 2
      ? majorRfidRailYs
      : trackRails
          .filter((r) => (railEvidence.get(r.railId)?.rfidCnt || 0) >= 1)
          .map((r) => r.y)
          .sort((a, b) => a - b);
  if (yardBandYs.length >= 2) {
    const minYardY = yardBandYs[0];
    const maxYardY = yardBandYs[yardBandYs.length - 1];
    const extMargin = Math.max(20 * localScale, measuredTrackGapY * 1.15);
    for (const rCand of trackRails) {
      const ev = railEvidence.get(rCand.railId)!;
      if (
        !ev.named &&
        ev.rfidCnt === 0 &&
        (rCand.y < minYardY - extMargin || rCand.y > maxYardY + extMargin)
      ) {
        dropShadowRailIds.add(rCand.railId);
      }
    }
  }
  if (dropShadowRailIds.size > 0) {
    const keptRails = trackRails.filter((r) => !dropShadowRailIds.has(r.railId));
    if (keptRails.length >= 2) {
      trackRails.splice(0, trackRails.length, ...keptRails);
      spacingRails = trackRails.filter((r) => r.maxX - r.minX >= minMajorSpan);
      if (spacingRails.length < 2) spacingRails = [...trackRails];
    }
  }
  const namedTrackRails = trackRails.filter((r) => Boolean(r.lineName));

  // Detect directional chevron / arrow head geometry on rails & margin UP / DN header banners
  const arrowFeatures: Array<{ x: number; y: number; facing: 'RIGHT' | 'LEFT' }> = triangles.map((tr) => ({
    x: tr.cx,
    y: tr.cy,
    facing: tr.facing,
  }));
  const smallChevSegs = chordSegments.filter((s) => s.len >= 0.8 && s.len <= 12 * localScale);
  const chevGrid = new SpatialGrid(smallChevSegs, Math.max(6, 12 * localScale));
  for (const s1 of smallChevSegs) {
    const a1 = Math.abs((Math.atan2(s1.y2 - s1.y1, s1.x2 - s1.x1) * 180) / Math.PI);
    const n1 = a1 > 90 ? 180 - a1 : a1;
    if (n1 < 12 || n1 > 55) continue;
    for (const s2 of chevGrid.queryRadius(s1.mx, s1.my, 10 * localScale)) {
      if (s2 === s1) continue;
      const pairs: Array<[CadPoint, CadPoint, CadPoint]> = [
        [{ x: s1.x1, y: s1.y1 }, { x: s2.x1, y: s2.y1 }, { x: s1.x2, y: s1.y2 }],
        [{ x: s1.x1, y: s1.y1 }, { x: s2.x2, y: s2.y2 }, { x: s1.x2, y: s1.y2 }],
        [{ x: s1.x2, y: s1.y2 }, { x: s2.x1, y: s2.y1 }, { x: s1.x1, y: s1.y1 }],
        [{ x: s1.x2, y: s1.y2 }, { x: s2.x2, y: s2.y2 }, { x: s1.x1, y: s1.y1 }],
      ];
      for (const [tipA, tipB] of pairs) {
        if (Math.hypot(tipA.x - tipB.x, tipA.y - tipB.y) <= 0.35) {
          if (Math.abs(s1.my - s2.my) >= 0.4 && Math.abs(tipA.x - (s1.mx + s2.mx) * 0.5) >= 0.4) {
            arrowFeatures.push({
              x: tipA.x,
              y: tipA.y,
              facing: tipA.x > (s1.mx + s2.mx) * 0.5 ? 'RIGHT' : 'LEFT',
            });
            break;
          }
        }
      }
    }
  }
  const arrowGrid = new SpatialGrid(arrowFeatures, Math.max(20, 30 * scaleFactor));
  const marginArrowVotes = new Map<string, { right: number; left: number }>();
  const marginRailVotes = new Map<number, { right: number; left: number }>();
  const addMarginVote = (lineKey: string, dir: 'RIGHT' | 'LEFT', weight = 2) => {
    const v = marginArrowVotes.get(lineKey) || { right: 0, left: 0 };
    if (dir === 'RIGHT') v.right += weight;
    else v.left += weight;
    marginArrowVotes.set(lineKey, v);
  };
  const addMarginRailVote = (railId: number, dir: 'RIGHT' | 'LEFT', weight = 2) => {
    const v = marginRailVotes.get(railId) || { right: 0, left: 0 };
    if (dir === 'RIGHT') v.right += weight;
    else v.left += weight;
    marginRailVotes.set(railId, v);
  };
  const marginCandidates = [...lineLabels, ...allTexts.filter((t) => /^(?:UP|DN|DOWN)$/i.test(t.clean))];
  for (const lt of marginCandidates) {
    const normL = normalizeLineName(lt.clean === 'UP' ? 'UP MAIN' : /^(?:DN|DOWN)$/i.test(lt.clean) ? 'DN MAIN' : lt.clean);
    const gY = localGapY(lt.x, lt.y);
    const maxDy = Math.max(6 * localScale, gY * 0.34);
    const maxDx = Math.max(24, medianLampR * 14);
    const nearRail = trackRails
      .filter((r) => lt.x >= r.minX - 80 * localScale && lt.x <= r.maxX + 80 * localScale && Math.abs(r.y - lt.y) <= gY * 0.52)
      .sort((a, b) => Math.abs(a.y - lt.y) - Math.abs(b.y - lt.y))[0];
    for (const af of arrowGrid.queryBox(lt.x - maxDx, lt.y - maxDy, lt.x + maxDx, lt.y + maxDy)) {
      if (Math.abs(af.y - lt.y) <= maxDy && Math.abs(af.x - lt.x) <= maxDx) {
        addMarginVote(normL, af.facing, 2);
        if (nearRail) addMarginRailVote(nearRail.railId, af.facing, 2);
      }
    }
  }

  const findHostRail = (x: number, y: number, blockSource?: string): TrackRail | undefined => {
    const blkUpper = (blockSource || '').toUpperCase();
    const gY = localGapY(x, y);
    const maxVertical = Math.max(12 * localScale, gY * 0.65);
    const overlappingAll = trackRails
      .filter((r) => x >= r.minX - 60 * localScale && x <= r.maxX + 60 * localScale && Math.abs(r.y - y) <= maxVertical)
      .sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y));
    if (overlappingAll.length > 0) {
      if (blkUpper.includes('LOOP')) {
        const loopRail = overlappingAll.find((r) => (r.lineName || '').includes('LOOP'));
        if (loopRail) return loopRail;
      }
      const closest = overlappingAll[0];
      // Prefer verified RFID-bearing or named rails when closely competing against an unlabelled line
      const evClosest = railEvidence.get(closest.railId);
      const closestIsUnverified = evClosest && evClosest.triCnt === 0 && evClosest.rfidCnt === 0 && !evClosest.named;
      if (closestIsUnverified) {
        const verifiedNear = overlappingAll.find((r) => {
          const evR = railEvidence.get(r.railId);
          return evR && (evR.triCnt >= 1 || evR.rfidCnt >= 1 || evR.named) && Math.abs(r.y - y) <= Math.max(Math.abs(closest.y - y) * 1.7, gY * 0.62);
        });
        if (verifiedNear) return verifiedNear;
      }
      // Prefer major line only when its vertical offset from y isn't significantly worse than closest spur
      const majorClose = overlappingAll.find(
        (r) =>
          r.maxX - r.minX >= minMajorSpan &&
          Math.abs(r.y - y) <= Math.abs(closest.y - y) + Math.max(6 * localScale, gY * 0.22)
      );
      return majorClose || closest;
    }
    return undefined;
  };

  const findNearestLine = (x: number, y: number, blockSource?: string): string => {
    const blkUpper = (blockSource || '').toUpperCase();
    const host = findHostRail(x, y, blockSource);
    const gY = localGapY(x, y);
    const sameRailLabel = host
      ? lineLabels
          .filter(
            (ll) =>
              Math.abs(ll.y - host.y) <= Math.max(8 * localScale, localGapY(ll.x, host.y) * 0.5) &&
              ll.x >= host.minX - 60 * localScale &&
              ll.x <= host.maxX + 60 * localScale
          )
          .sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0]
      : undefined;
    let best =
      sameRailLabel && Math.abs(sameRailLabel.x - x) <= Math.max(360 * localScale, effectiveWidth * 0.14)
        ? sameRailLabel.clean
        : host?.lineName || '';
    if (!best) {
      let bestScore = Infinity;
      for (const ll of lineLabels) {
        const dy = Math.abs(ll.y - y);
        if (dy > gY * 0.85) continue;
        const dx = Math.abs(ll.x - x);
        const score = dy * 8 + dx;
        if (score < bestScore) {
          bestScore = score;
          best = ll.clean;
        }
      }
    }
    const normalized = normalizeLineName(best || (host ? `TRACK_${host.railId}` : 'MAIN LINE'));
    if (blkUpper.includes('LOOP') && !normalized.includes('LOOP')) {
      // Only promote to COMMON LOOP LINE if a genuine loop rail exists in this layout
      const hasLoopRail = namedTrackRails.some((r) => /LOOP/i.test(r.lineName || ''));
      if (hasLoopRail) return 'COMMON LOOP LINE';
    }
    return normalized;
  };

  return {
    allTexts,
    textGrid,
    effMinX,
    effMinY,
    effMaxX,
    effMaxY,
    effectiveWidth,
    effectiveHeight,
    layoutMidX,
    scaleFactor,
    localScale,
    medianLampR,
    stationAnchors,
    mainStation,
    leftAdjStation,
    rightAdjStation,
    triangles,
    triGrid,
    turnoutJunctions,
    isNearTurnoutJunction,
    isProseNoteText,
    titleBlockMaxY,
    isInNonTrackZone,
    isNearDrawingNumber,
    detectedCircles,
    smallDotCircles,
    circleAspects: mainCircleAspects,
    signalClusters,
    quarterDomes,
    postStems,
    lineLabels,
    trackRails,
    namedTrackRails,
    measuredTrackGapY,
    localGapY,
    findHostRail,
    findNearestLine,
    marginArrowVotes,
    marginRailVotes,
  };
}
