import type { CadDocumentData, CadPoint } from '../../src/types/project';
import {
  type AnnotatedText,
  type CircleAspect,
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
  circleAspects: CircleAspect[];
  signalClusters: CircleAspect[][];
  quarterDomes: Array<{ cx: number; cy: number; size: number }>;
  lineLabels: AnnotatedText[];
  trackRails: TrackRail[];
  namedTrackRails: TrackRail[];
  measuredTrackGapY: number;
  findNearestLine: (x: number, y: number, blockSource?: string) => string;
  marginArrowVotes: Map<string, { right: number; left: number }>;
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
    if (/STATION|STAION|LINE|KM\b|LOC\.|COMM\.|RFID|SIGNALLING|BUILDING|FOG|MODE|AXLE|TOWARDS|FROM\b|ADJACENT|BORDER|FOULING|MARK|REV\.?NO|DRG\.?NO|PREPARED|CHECKED|APPROVED|LEGEND|SECTION|DIVISION|KAVACH|TRACK|POINT|SIGNAL|SHUNT|LOOP|MAIN|NOTES?/i.test(c)) {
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
  const triangles: TriFeature[] = [];
  for (const e of cad.entities) {
    if (
      (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE' || e.type === 'SOLID') &&
      e.points &&
      e.points.length >= 3 &&
      e.points.length <= 5
    ) {
      const uniq: CadPoint[] = [];
      for (const p of e.points) {
        if (!uniq.some((u) => Math.hypot(u.x - p.x, u.y - p.y) < 1e-3)) uniq.push(p);
      }
      if (uniq.length !== 3) continue;
      const d01 = Math.hypot(uniq[0].x - uniq[1].x, uniq[0].y - uniq[1].y);
      const d12 = Math.hypot(uniq[1].x - uniq[2].x, uniq[1].y - uniq[2].y);
      const d20 = Math.hypot(uniq[2].x - uniq[0].x, uniq[2].y - uniq[0].y);
      const maxEdge = Math.max(d01, d12, d20);
      const minEdge = Math.min(d01, d12, d20);
      if (maxEdge <= 0.1 || maxEdge > cad.bounds.width * 0.05 || minEdge / maxEdge < 0.15) continue;

      const cx = (uniq[0].x + uniq[1].x + uniq[2].x) / 3;
      const cy = (uniq[0].y + uniq[1].y + uniq[2].y) / 3;
      let apex = uniq[0];
      let maxDx = Math.abs(uniq[0].x - cx);
      for (let i = 1; i < 3; i++) {
        const dx = Math.abs(uniq[i].x - cx);
        if (dx > maxDx) {
          maxDx = dx;
          apex = uniq[i];
        }
      }
      if (maxDx < maxEdge * 0.18) continue;
      triangles.push({
        cx,
        cy,
        facing: apex.x > cx ? 'RIGHT' : 'LEFT',
        size: maxEdge,
        layer: e.layer,
        blockSource: e.blockSource,
      });
    }
  }
  const triGrid = new SpatialGrid(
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
  // 2. Non-Track Zoning, Prose Exclusion & Active Track Rail Floor
  // -------------------------------------------------------------------------
  const rawRailYs: number[] = [];
  const minPreRailLen = Math.max(effectiveWidth * 0.08, 40);
  for (const e of cad.entities) {
    if ((e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 2) {
      for (let i = 0; i < e.points.length - 1; i++) {
        const p1 = e.points[i];
        const p2 = e.points[i + 1];
        if (Math.abs(p2.y - p1.y) <= 0.45 && Math.abs(p2.x - p1.x) >= minPreRailLen) {
          rawRailYs.push((p1.y + p2.y) * 0.5);
        }
      }
    }
  }
  rawRailYs.sort((a, b) => a - b);
  const longRailYsPre: number[] = [];
  for (const y of rawRailYs) {
    if (longRailYsPre.length === 0 || Math.abs(y - longRailYsPre[longRailYsPre.length - 1]) > 1.2) {
      longRailYsPre.push(y);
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

  const lowerQuarterY = cad.bounds.minY + cad.bounds.height * 0.25;
  let titleBlockMaxY = cad.bounds.minY + cad.bounds.height * (cad.bounds.height > 400 ? 0.16 : 0.12);
  for (const t of allTexts) {
    if (
      t.y <= lowerQuarterY &&
      /(?:REVISION|REV\.?NO|PREPARED\s*BY|CHECKED\s*BY|APPROVED\s*BY|LEGEND|NOTES?\s*:|ADDED\s+\d+\s+MORE\s+TAGS|SHIFTED\s+FROM|COMMUNICATION\s+MANDATORY\s+ZONE|DRG\.?\s*NO|SIGN\.|NAME\.)/i.test(
        t.clean
      )
    ) {
      if (t.y + 6 * scaleFactor > titleBlockMaxY) {
        titleBlockMaxY = t.y + 6 * scaleFactor;
      }
    }
  }
  const activeTrackRailYs = longRailYsPre.filter((y) => y > cad.bounds.minY + cad.bounds.height * 0.08);
  if (activeTrackRailYs.length >= 2) {
    const lowestTrackRailY = activeTrackRailYs[0];
    if (titleBlockMaxY >= lowestTrackRailY - 1.5) {
      titleBlockMaxY = Math.max(cad.bounds.minY + cad.bounds.height * 0.05, lowestTrackRailY - 2.0);
    }
  }

  const noteBoxZones: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  for (const t of allTexts) {
    if (/(?:^\s*NOTES?\s*[:.-]?$|\bLEGEND\s*[:.-]?$|\bREVISION\s*HISTORY)/i.test(t.clean)) {
      noteBoxZones.push({
        minX: t.x - 30 * scaleFactor,
        minY: t.y - 60 * scaleFactor,
        maxX: t.x + 180 * scaleFactor,
        maxY: t.y + 12 * scaleFactor,
      });
    }
  }

  const isInNonTrackZone = (px: number, py: number): boolean => {
    if (py <= titleBlockMaxY) return true;
    for (const nz of noteBoxZones) {
      if (px >= nz.minX && px <= nz.maxX && py >= nz.minY && py <= nz.maxY) {
        if (!activeTrackRailYs.some((ry) => Math.abs(ry - py) <= 4 * scaleFactor)) {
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
      while (q.length > 0 && comp.length <= 16) {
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
      if (comp.length >= 6 && comp.length <= 10) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const m of comp) {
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
            blockSource: comp[0].s.blockSource || 'LINE_OCTAGON',
            layer: comp[0].s.layer,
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

  const circleAspects: CircleAspect[] = [];
  for (const c of detectedCircles) {
    let horiz = 0, vert = 0, diagPos = 0, diagNeg = 0;
    for (const s of chordGrid.queryRadius(c.x, c.y, c.r * 1.45)) {
      if (Math.hypot(s.mx - c.x, s.my - c.y) > c.r * 0.9) continue;
      if (s.len < c.r * 0.55 || s.len > c.r * 2.6) continue;
      if (Math.hypot(s.x1 - c.x, s.y1 - c.y) > c.r * 1.35 || Math.hypot(s.x2 - c.x, s.y2 - c.y) > c.r * 1.35) continue;
      const angleDeg = ((Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180) / Math.PI + 180) % 180;
      if (angleDeg <= 18 || angleDeg >= 162) horiz++;
      else if (angleDeg >= 72 && angleDeg <= 108) vert++;
      else if (angleDeg > 18 && angleDeg < 72) diagPos++;
      else diagNeg++;
    }
    if (horiz + vert + diagPos + diagNeg === 0) continue;

    let aspect: CircleAspect['aspect'] = 'Yellow';
    let rawPattern = 'Diagonal(Yellow)';
    if (horiz >= 1 && vert === 0 && diagPos === 0 && diagNeg === 0) {
      aspect = 'Green';
      rawPattern = horiz >= 2 ? 'Double-Horizontal(Green)' : 'Horizontal(Green)';
    } else if (vert >= 1 && horiz === 0 && diagPos === 0 && diagNeg === 0) {
      aspect = 'Red';
      rawPattern = vert >= 2 ? 'Double-Vertical(Red)' : 'Vertical(Red)';
    } else if (diagPos >= 2 || diagNeg >= 2) {
      aspect = 'Double Yellow';
      rawPattern = 'Double-Diagonal(Double Yellow)';
    } else if (diagPos >= 1 && diagNeg >= 1) {
      aspect = 'Yellow';
      rawPattern = 'Cross-Diagonal(Yellow)';
    }
    circleAspects.push({ x: c.x, y: c.y, r: c.r, aspect, rawPattern, hasStrokes: true, blockSource: c.blockSource, layer: c.layer });
  }

  const sortedRadii = circleAspects.map((ca) => ca.r).sort((a, b) => a - b);
  const medianLampR = sortedRadii.length > 0 ? sortedRadii[Math.floor(sortedRadii.length / 2)] : 1.5;
  const localScale = sortedRadii.length > 0 ? Math.max(0.45, Math.min(2.4, medianLampR / 1.5)) : scaleFactor;

  const aspectGrid = new SpatialGrid(
    circleAspects.map((ca, idx) => ({ ...ca, idx })),
    Math.max(4, medianLampR * 5)
  );
  const visitedC = new Array(circleAspects.length).fill(false);
  const signalClusters: CircleAspect[][] = [];
  for (let i = 0; i < circleAspects.length; i++) {
    if (visitedC[i]) continue;
    const queue = [i];
    visitedC[i] = true;
    const grp: CircleAspect[] = [];
    while (queue.length > 0) {
      const idx = queue.shift()!;
      const cur = circleAspects[idx];
      grp.push(cur);
      const maxR = Math.max(cur.r, medianLampR);
      for (const other of aspectGrid.queryRadius(cur.x, cur.y, maxR * 4.2)) {
        if (visitedC[other.idx]) continue;
        const pairMaxR = Math.max(cur.r, other.r);
        const dx = Math.abs(cur.x - other.x);
        const dy = Math.abs(cur.y - other.y);
        if (((dy <= pairMaxR * 1.4 && dx <= pairMaxR * 3.8) || (dx <= pairMaxR * 1.4 && dy <= pairMaxR * 3.8)) && grp.length < 6) {
          visitedC[other.idx] = true;
          queue.push(other.idx);
        }
      }
    }
    if (grp.length >= 1 && grp.length <= 6) signalClusters.push(grp);
  }

  const quarterDomes: Array<{ cx: number; cy: number; size: number }> = [];
  for (const e of cad.entities) {
    if (
      ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 3 && e.points.length <= 5) ||
      (e.type === 'SPLINE' && e.points && e.points.length >= 6 && e.points.length <= 9)
    ) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of e.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const w = maxX - minX;
      const h = maxY - minY;
      if (w >= 1.5 && w <= 16.0 && h >= 1.5 && h <= 16.0 && Math.abs(w - h) <= Math.max(w, h) * 0.3) {
        quarterDomes.push({ cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, size: (w + h) / 2 });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. Track Rails, Inter-Track Gap, Line Labels & Margin/Track Direction Arrows
  // -------------------------------------------------------------------------
  const lineLabels = allTexts.filter(
    (t) =>
      !isInNonTrackZone(t.x, t.y) &&
      !isProseNoteText(t.clean) &&
      /\b(UP|DN|DOWN|COMMON|COMM|GOODS|PASSENGER|LOOP|MAIN)\b.*\bLINE\b|\b(UP|DN|DOWN|COMMON|COMM)\s*[-]?\s*(MAIN|LOOP)\b|\bUP-COMM\s+LOOP-DN\b|\bLOOP\s*[-]?\s*\d+\b/i.test(
        t.clean
      ) &&
      t.clean.length <= 36
  );

  const rawHorizSegs: Array<{ y: number; x1: number; x2: number }> = [];
  const minTrackSegLen = Math.max(effectiveWidth * 0.04, 18 * localScale);
  for (const e of cad.entities) {
    if ((e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.points && e.points.length >= 2) {
      for (let i = 0; i < e.points.length - 1; i++) {
        const p1 = e.points[i];
        const p2 = e.points[i + 1];
        if (Math.abs(p2.y - p1.y) <= 0.45 && Math.abs(p2.x - p1.x) >= minTrackSegLen) {
          rawHorizSegs.push({ y: (p1.y + p2.y) * 0.5, x1: Math.min(p1.x, p2.x), x2: Math.max(p1.x, p2.x) });
        }
      }
    }
  }
  rawHorizSegs.sort((a, b) => a.y - b.y);
  const trackRails: TrackRail[] = [];
  for (const seg of rawHorizSegs) {
    if (seg.y <= titleBlockMaxY) continue;
    const prev = trackRails[trackRails.length - 1];
    if (prev && Math.abs(prev.y - seg.y) <= Math.max(1.2, 1.5 * localScale)) {
      prev.y = (prev.y + seg.y) * 0.5;
      prev.minX = Math.min(prev.minX, seg.x1);
      prev.maxX = Math.max(prev.maxX, seg.x2);
    } else {
      trackRails.push({ y: seg.y, minX: seg.x1, maxX: seg.x2 });
    }
  }
  const rawGaps: number[] = [];
  for (let i = 1; i < trackRails.length; i++) {
    const gap = trackRails[i].y - trackRails[i - 1].y;
    if (gap >= Math.max(4, 5 * localScale) && gap <= effectiveHeight * 0.45) {
      rawGaps.push(gap);
    }
  }
  // Filter out narrow parallel rail pairs of the same track before computing inter-track spacing
  const significantGaps = rawGaps.filter((g) => g >= Math.max(12 * scaleFactor, effectiveHeight * 0.04));
  const railGaps = significantGaps.length >= 2 ? significantGaps : rawGaps;
  railGaps.sort((a, b) => a - b);
  const measuredTrackGapY =
    railGaps.length > 0
      ? Math.max(8 * localScale, railGaps[Math.floor(railGaps.length * 0.5)])
      : Math.max(14, effectiveHeight * 0.08);

  for (const rail of trackRails) {
    const ll = lineLabels
      .filter((t) => Math.abs(t.y - rail.y) <= measuredTrackGapY * 0.45 && t.x >= rail.minX - 60 && t.x <= rail.maxX + 60)
      .sort((a, b) => Math.abs(a.y - rail.y) - Math.abs(b.y - rail.y))[0];
    if (ll) rail.lineName = normalizeLineName(ll.clean);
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
      // Two angled barbs meeting at a sharp tip (xTip, yTip)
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
  const addMarginVote = (lineKey: string, dir: 'RIGHT' | 'LEFT', weight = 2) => {
    const v = marginArrowVotes.get(lineKey) || { right: 0, left: 0 };
    if (dir === 'RIGHT') v.right += weight;
    else v.left += weight;
    marginArrowVotes.set(lineKey, v);
  };
  for (const lt of allTexts) {
    if (!/^(?:UP|DN|DOWN|UP\s+MAIN|DN\s+MAIN|DOWN\s+MAIN|MMTS\s+UP\s+MAIN|MMTS\s+DOWN\s+MAIN)$/i.test(lt.clean)) {
      continue;
    }
    const lineKey = /^(?:UP|UP\s+MAIN)$/i.test(lt.clean)
      ? 'UP MAIN LINE'
      : /^(?:DN|DOWN|DN\s+MAIN|DOWN\s+MAIN)$/i.test(lt.clean)
        ? 'DN MAIN LINE'
        : normalizeLineName(lt.clean);
    for (const af of arrowGrid.queryRadius(lt.x, lt.y, 26 * scaleFactor)) {
      if (Math.abs(af.y - lt.y) <= 12 * scaleFactor) {
        addMarginVote(lineKey, af.facing, 2);
      }
    }
  }

  const findNearestLine = (x: number, y: number, blockSource?: string): string => {
    const blkUpper = (blockSource || '').toUpperCase();
    const matchingRail = namedTrackRails
      .filter((r) => x >= r.minX - 60 * localScale && x <= r.maxX + 60 * localScale && Math.abs(r.y - y) <= measuredTrackGapY * 0.48)
      .sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0];
    let best = matchingRail?.lineName || '';
    if (!best) {
      let bestScore = Infinity;
      for (const ll of lineLabels) {
        const dy = Math.abs(ll.y - y);
        const dx = Math.abs(ll.x - x);
        const score = dy * 8 + dx;
        if (score < bestScore) {
          bestScore = score;
          best = ll.clean;
        }
      }
    }
    const normalized = normalizeLineName(best || 'MAIN LINE');
    if (blkUpper.includes('LOOP') && !normalized.includes('LOOP')) {
      return 'COMMON LOOP LINE';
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
    circleAspects,
    signalClusters,
    quarterDomes,
    lineLabels,
    trackRails,
    namedTrackRails,
    measuredTrackGapY,
    findNearestLine,
    marginArrowVotes,
  };
}
