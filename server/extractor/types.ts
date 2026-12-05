import type {
  CadDocumentData,
  DocumentMetadata,
  KavachTableId,
  TableRowRecord,
} from '../../src/types/project';

export interface ReviewSignalCandidate {
  id: string;
  x: number;
  y: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  isShunt: boolean;
  reasonCodes: string[];
}

export interface OcrAnchorHint {
  id: string;
  x: number;
  y: number;
  kind: 'point' | 'track_circuit';
}

export interface DeterministicCadExtraction {
  metadataHints: Partial<DocumentMetadata>;
  components: import('../../src/types/project').ExtractedComponent[];
  relationships: import('../../src/types/project').ComponentRelationship[];
  tables: Record<KavachTableId, TableRowRecord[]>;
  corridorSummaryText: string;
  missingCompanionInfo: string[];
  reviewCandidates?: ReviewSignalCandidate[];
  ocrAnchors?: OcrAnchorHint[];
}

export type AnnotatedText = CadDocumentData['textAnnotations'][number] & {
  clean: string;
  blockSource?: string;
};

export interface DetectedRfidTag {
  id: string;
  label: string;
  x: number;
  y: number;
  layer: string;
  facing: 'RIGHT' | 'LEFT' | 'UNKNOWN';
  directionLabel: 'Nominal' | 'Reverse' | 'Unknown';
  roleCode: 'S' | 'N' | 'T' | 'G' | 'L' | 'A' | 'X' | 'U';
  roleName: string;
  chainageKm?: string;
  absMeters?: number;
  loc1Meters?: number;
  loc2Meters?: number;
  loc1Km?: string;
  loc2Km?: string;
  directionResetNote?: string;
  isFoulingMark: boolean;
  isDotted: boolean;
  hostRailId?: number;
  blockSource?: string;
}

export interface DetectedSignal {
  id: string;
  label: string;
  rawLabel: string;
  postGroupId?: string;
  compoundRole?: 'stop' | 'distant';
  x: number;
  y: number;
  layer: string;
  blockSource?: string;
  aspects: string[];
  aspectPatternText: string;
  facing: 'RIGHT' | 'LEFT' | 'UNKNOWN';
  directionLabel: 'Nominal' | 'Reverse' | 'Unknown';
  line: string;
  sectionType: 'Absolute Block' | 'Station Section' | 'Automatic Section';
  signalType: string;
  footTag?: DetectedRfidTag;
  callingOnLabel?: string;
  hostRailId?: number;
  postFacing?: 'RIGHT' | 'LEFT';
  isDotted: boolean;
  isShunt: boolean;
  isCallingOn: boolean;
  isLss: boolean;
  hasJunctionRouteIndicator?: boolean;
  junctionRouteDirection?: 'RIGHT' | 'LEFT';
  isAutomaticMarker?: boolean;
  stemMarker?: 'A' | 'SEMI_AUTO' | 'G' | 'AG' | 'IB' | 'P';
  hasOffsetAutoMarker?: boolean;
  isGateSignal?: boolean;
  isIbSignal?: boolean;
  isSemiAuto?: boolean;
  isPermissive?: boolean;
  stationTag?: string;
  confidence: number;
}

export interface SimpleItem {
  id: string;
  label: string;
  x: number;
  y: number;
  layer: string;
  subType: string;
  blockSource?: string;
}

export interface StationAnchor {
  name: string;
  code?: string;
  stationId?: string;
  stationKm?: string;
  x: number;
  y: number;
  isMain: boolean;
}

export interface TriFeature {
  cx: number;
  cy: number;
  facing: 'RIGHT' | 'LEFT';
  size: number;
  layer: string;
  blockSource?: string;
}

export interface TurnoutJunction {
  mx: number;
  my: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  len: number;
}

export interface CircleAspect {
  x: number;
  y: number;
  r: number;
  aspect: 'Green' | 'Yellow' | 'Double Yellow' | 'Red' | 'Blank';
  rawPattern: string;
  hasStrokes: boolean;
  isBlanked?: boolean;
  lampRole?: 'main' | 'miniature' | 'marker';
  hasJunctionRouteIndicator?: boolean;
  junctionRouteDirection?: 'RIGHT' | 'LEFT';
  blockSource?: string;
  layer: string;
}

export interface QuarterDome {
  cx: number;
  cy: number;
  size: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cornerX?: number;
  cornerY?: number;
  dotCount: number;
  blockSource?: string;
  layer: string;
}

export interface PostStem {
  x: number;
  minY: number;
  maxY: number;
  midY: number;
  len: number;
}

export interface TrackRail {
  railId: number;
  y: number;
  minX: number;
  maxX: number;
  lineName?: string;
  arrowFacing?: 'RIGHT' | 'LEFT';
}

export interface ATagResetInfo {
  tag: DetectedRfidTag;
  startDistMeters: number;
  correctionMeters: number;
  directionAfterAdj: 'Nominal' | 'Reverse';
}

export class SpatialGrid<T extends { x: number; y: number }> {
  private readonly cellSize: number;
  private readonly buckets = new Map<string, T[]>();

  constructor(items: T[], cellSize: number) {
    this.cellSize = Math.max(1e-3, cellSize);
    for (const item of items) {
      this.insert(item);
    }
  }

  insert(item: T): void {
    const gx = Math.floor(item.x / this.cellSize);
    const gy = Math.floor(item.y / this.cellSize);
    const key = `${gx},${gy}`;
    let list = this.buckets.get(key);
    if (!list) {
      list = [];
      this.buckets.set(key, list);
    }
    list.push(item);
  }

  queryRadius(cx: number, cy: number, radius: number): T[] {
    return this.queryBox(cx - radius, cy - radius, cx + radius, cy + radius);
  }

  queryBox(minX: number, minY: number, maxX: number, maxY: number): T[] {
    const gx0 = Math.floor(minX / this.cellSize);
    const gx1 = Math.floor(maxX / this.cellSize);
    const gy0 = Math.floor(minY / this.cellSize);
    const gy1 = Math.floor(maxY / this.cellSize);
    const out: T[] = [];
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const list = this.buckets.get(`${gx},${gy}`);
        if (!list) continue;
        for (const item of list) {
          if (item.x >= minX && item.x <= maxX && item.y >= minY && item.y <= maxY) {
            out.push(item);
          }
        }
      }
    }
    return out;
  }
}

export function normalizeLineName(raw: string): string {
  const clean = raw.replace(/[—–]+/g, '-').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!clean) return 'MAIN LINE';
  if (/^(?:1\.?)?\s*(?:DOWN|DN)\s*MAIN(?:\s*LINE)?$/.test(clean)) {
    return 'DN MAIN LINE';
  }
  if (/^(?:2\.?)?\s*UP\s*MAIN(?:\s*LINE)?$/.test(clean)) {
    return 'UP MAIN LINE';
  }
  if (/^MMTS\s+(?:DOWN|DN)(?:\s+MAIN)?(?:\s+LINE)?$/.test(clean)) {
    return 'MMTS DOWN MAIN';
  }
  if (/^MMTS\s+UP(?:\s+MAIN)?(?:\s+LINE)?$/.test(clean)) {
    return 'MMTS UP MAIN';
  }
  const mmtsNum = clean.match(/^MMTS\s+LINE[-\s]*(\d+)$/);
  if (mmtsNum) {
    return `MMTS LINE-${mmtsNum[1]}`;
  }
  if (/^(?:COMMON|COMM)\s*LOOP(?:\s*LINE)?$/.test(clean) || /^LOOP\s*LINE$/.test(clean)) {
    return 'COMMON LOOP LINE';
  }
  if (/^MAIN\s*LINE$/.test(clean)) {
    return 'MAIN LINE';
  }
  return clean;
}
