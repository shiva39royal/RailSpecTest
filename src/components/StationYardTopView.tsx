import React, { useEffect, useRef } from 'react';

export type SignalAspect = 'G' | 'Y' | 'R'; // Strictly 3 colours: Green, Yellow, Red

interface TrackPathDef {
  id: string;
  d: string;
  dir: 'UP' | 'DN';
  kind: 'MAIN' | 'LOOP';
  corridorGroup: string;
}

interface LutPoint {
  x: number;
  y: number;
  angle: number;
}

interface PathLut {
  id: string;
  totalLen: number;
  points: LutPoint[];
}

interface TrainSpec {
  id: string;
  dir: 'UP' | 'DN';
  corridorGroup: string;
  pathId: string;
  dist: number;
  vel: number;
  baseSpeed: number;
  livery: 'vande' | 'rajdhani' | 'freight';
  carCount: number;
}

interface SignalNodeDef {
  id: string;
  x: number;
  y: number;
  dir: 'UP' | 'DN';
  corridorGroup: string;
  kind: 'HOME' | 'STARTER' | 'LSS';
  pathMatch?: string;
  pathDist: number;
  hasRI?: boolean;
}

interface StationYardTopViewProps {
  showDnTrain?: boolean;
  is3D?: boolean;
  heightClass?: string;
}

const LUT_STEP = 4;
const CAR_GAP = 82; // Long, realistic 4:1 bogie coaches (eliminates earthworm segmentation!)

/**
 * Extended Off-Screen Geometry (x: -1200 .. +3000, visible viewport: 0 .. 1800)
 * Guarantees trains enter smoothly from offscreen and exit completely offscreen — NEVER popping in!
 * Gentle 210px turnout transitions (~14 deg max curve) + Loop 2 branches cleanly off Loop 1 (no crossings!).
 */
function makeUpLoop1(yMain: number, yLoop: number, xIn: number, xOut: number): string {
  const c1 = xIn + 200;
  const c2 = xOut - 200;
  return `M -1200 ${yMain} L ${xIn} ${yMain} C ${xIn + 85} ${yMain}, ${c1 - 85} ${yLoop}, ${c1} ${yLoop} L ${c2} ${yLoop} C ${c2 + 85} ${yLoop}, ${xOut - 85} ${yMain}, ${xOut} ${yMain} L 3000 ${yMain}`;
}

function makeUpLoop2(yMain: number, yL1: number, yL2: number, xIn1: number, xIn2: number, xOut2: number, xOut1: number): string {
  const c1 = xIn1 + 200;
  const c2 = xIn2 + 190;
  const c3 = xOut2 - 190;
  const c4 = xOut1 - 200;
  return `M -1200 ${yMain} L ${xIn1} ${yMain} C ${xIn1 + 85} ${yMain}, ${c1 - 85} ${yL1}, ${c1} ${yL1} L ${xIn2} ${yL1} C ${xIn2 + 80} ${yL1}, ${c2 - 80} ${yL2}, ${c2} ${yL2} L ${c3} ${yL2} C ${c3 + 80} ${yL2}, ${xOut2 - 80} ${yL1}, ${xOut2} ${yL1} L ${c4} ${yL1} C ${c4 + 85} ${yL1}, ${xOut1 - 85} ${yMain}, ${xOut1} ${yMain} L 3000 ${yMain}`;
}

function makeDnLoop1(yMain: number, yLoop: number, xIn: number, xOut: number): string {
  const c1 = xIn - 200;
  const c2 = xOut + 200;
  return `M 3000 ${yMain} L ${xIn} ${yMain} C ${xIn - 85} ${yMain}, ${c1 + 85} ${yLoop}, ${c1} ${yLoop} L ${c2} ${yLoop} C ${c2 - 85} ${yLoop}, ${xOut + 85} ${yMain}, ${xOut} ${yMain} L -1200 ${yMain}`;
}

function makeDnLoop2(yMain: number, yL1: number, yL2: number, xIn1: number, xIn2: number, xOut2: number, xOut1: number): string {
  const c1 = xIn1 - 200;
  const c2 = xIn2 - 190;
  const c3 = xOut2 + 190;
  const c4 = xOut1 + 200;
  return `M 3000 ${yMain} L ${xIn1} ${yMain} C ${xIn1 - 85} ${yMain}, ${c1 + 85} ${yL1}, ${c1} ${yL1} L ${xIn2} ${yL1} C ${xIn2 - 80} ${yL1}, ${c2 + 80} ${yL2}, ${c2} ${yL2} L ${c3} ${yL2} C ${c3 - 80} ${yL2}, ${xOut2 + 80} ${yL1}, ${xOut2} ${yL1} L ${c4} ${yL1} C ${c4 - 85} ${yL1}, ${xOut1 + 85} ${yMain}, ${xOut1} ${yMain} L -1200 ${yMain}`;
}

// 3 UP Main Lines + 6 UP Loop Lines + 2 DOWN Main Lines + 4 DOWN Loop Lines = 15 Interconnected Tracks
const TRACKS: TrackPathDef[] = [
  // UP1 (Main y=195, Loop1 y=130, Loop2 y=70)
  { id: 'UP1_M', d: 'M -1200 195 L 3000 195', dir: 'UP', kind: 'MAIN', corridorGroup: 'UP1' },
  { id: 'UP1_L1', d: makeUpLoop1(195, 130, 240, 1560), dir: 'UP', kind: 'LOOP', corridorGroup: 'UP1' },
  { id: 'UP1_L2', d: makeUpLoop2(195, 130, 70, 240, 460, 1340, 1560), dir: 'UP', kind: 'LOOP', corridorGroup: 'UP1' },

  // UP2 (Main y=325, Loop1 y=262, Loop2 y=388)
  { id: 'UP2_M', d: 'M -1200 325 L 3000 325', dir: 'UP', kind: 'MAIN', corridorGroup: 'UP2' },
  { id: 'UP2_L1', d: makeUpLoop1(325, 262, 260, 1540), dir: 'UP', kind: 'LOOP', corridorGroup: 'UP2' },
  { id: 'UP2_L2', d: makeUpLoop1(325, 388, 300, 1500), dir: 'UP', kind: 'LOOP', corridorGroup: 'UP2' },

  // UP3 (Main y=455, Loop1 y=518, Loop2 y=578)
  { id: 'UP3_M', d: 'M -1200 455 L 3000 455', dir: 'UP', kind: 'MAIN', corridorGroup: 'UP3' },
  { id: 'UP3_L1', d: makeUpLoop1(455, 518, 240, 1560), dir: 'UP', kind: 'LOOP', corridorGroup: 'UP3' },
  { id: 'UP3_L2', d: makeUpLoop2(455, 518, 578, 240, 460, 1340, 1560), dir: 'UP', kind: 'LOOP', corridorGroup: 'UP3' },

  // DN1 (Main y=675, Loop1 y=620, Loop2 y=730)
  { id: 'DN1_M', d: 'M 3000 675 L -1200 675', dir: 'DN', kind: 'MAIN', corridorGroup: 'DN1' },
  { id: 'DN1_L1', d: makeDnLoop1(675, 620, 1560, 240), dir: 'DN', kind: 'LOOP', corridorGroup: 'DN1' },
  { id: 'DN1_L2', d: makeDnLoop1(675, 730, 1500, 300), dir: 'DN', kind: 'LOOP', corridorGroup: 'DN1' },

  // DN2 (Main y=805, Loop1 y=865, Loop2 y=920)
  { id: 'DN2_M', d: 'M 3000 805 L -1200 805', dir: 'DN', kind: 'MAIN', corridorGroup: 'DN2' },
  { id: 'DN2_L1', d: makeDnLoop1(805, 865, 1560, 240), dir: 'DN', kind: 'LOOP', corridorGroup: 'DN2' },
  { id: 'DN2_L2', d: makeDnLoop2(805, 865, 920, 1560, 1340, 460, 240), dir: 'DN', kind: 'LOOP', corridorGroup: 'DN2' },
];

// Clean inter-corridor crossover switches
const INTER_CONNECTS = [
  'M 420 195 L 540 325',
  'M 440 325 L 560 455',
  'M 1240 325 L 1360 195',
  'M 1220 455 L 1340 325',
  'M 1360 675 L 1240 805',
  'M 560 805 L 440 675',
];

// Signal coordinates along pathDist (origin is x = -1200 for UP, x = +3000 for DN)
const D_HOME = 1400;    // x = 200 (UP) / x = 1600 (DN)
const D_STARTER = 2460; // x = 1260 (UP) / x = 540 (DN)
const D_LSS = 2840;     // x = 1640 (UP) / x = 160 (DN)

const SIGNALS: SignalNodeDef[] = [
  // UP1
  { id: 'u1_h', x: 200, y: 195, dir: 'UP', corridorGroup: 'UP1', kind: 'HOME', pathDist: D_HOME, hasRI: true },
  { id: 'u1_sm', x: 1260, y: 195, dir: 'UP', corridorGroup: 'UP1', kind: 'STARTER', pathMatch: 'UP1_M', pathDist: D_STARTER },
  { id: 'u1_sl1', x: 1240, y: 130, dir: 'UP', corridorGroup: 'UP1', kind: 'STARTER', pathMatch: 'UP1_L1', pathDist: D_STARTER },
  { id: 'u1_sl2', x: 1180, y: 70, dir: 'UP', corridorGroup: 'UP1', kind: 'STARTER', pathMatch: 'UP1_L2', pathDist: D_STARTER - 40 },
  { id: 'u1_lss', x: 1640, y: 195, dir: 'UP', corridorGroup: 'UP1', kind: 'LSS', pathDist: D_LSS },

  // UP2
  { id: 'u2_h', x: 200, y: 325, dir: 'UP', corridorGroup: 'UP2', kind: 'HOME', pathDist: D_HOME, hasRI: true },
  { id: 'u2_sm', x: 1260, y: 325, dir: 'UP', corridorGroup: 'UP2', kind: 'STARTER', pathMatch: 'UP2_M', pathDist: D_STARTER },
  { id: 'u2_sl1', x: 1230, y: 262, dir: 'UP', corridorGroup: 'UP2', kind: 'STARTER', pathMatch: 'UP2_L1', pathDist: D_STARTER - 20 },
  { id: 'u2_sl2', x: 1200, y: 388, dir: 'UP', corridorGroup: 'UP2', kind: 'STARTER', pathMatch: 'UP2_L2', pathDist: D_STARTER - 40 },
  { id: 'u2_lss', x: 1640, y: 325, dir: 'UP', corridorGroup: 'UP2', kind: 'LSS', pathDist: D_LSS },

  // UP3
  { id: 'u3_h', x: 200, y: 455, dir: 'UP', corridorGroup: 'UP3', kind: 'HOME', pathDist: D_HOME, hasRI: true },
  { id: 'u3_sm', x: 1260, y: 455, dir: 'UP', corridorGroup: 'UP3', kind: 'STARTER', pathMatch: 'UP3_M', pathDist: D_STARTER },
  { id: 'u3_sl1', x: 1240, y: 518, dir: 'UP', corridorGroup: 'UP3', kind: 'STARTER', pathMatch: 'UP3_L1', pathDist: D_STARTER },
  { id: 'u3_sl2', x: 1180, y: 578, dir: 'UP', corridorGroup: 'UP3', kind: 'STARTER', pathMatch: 'UP3_L2', pathDist: D_STARTER - 40 },
  { id: 'u3_lss', x: 1640, y: 455, dir: 'UP', corridorGroup: 'UP3', kind: 'LSS', pathDist: D_LSS },

  // DN1
  { id: 'd1_h', x: 1600, y: 675, dir: 'DN', corridorGroup: 'DN1', kind: 'HOME', pathDist: D_HOME, hasRI: true },
  { id: 'd1_sm', x: 540, y: 675, dir: 'DN', corridorGroup: 'DN1', kind: 'STARTER', pathMatch: 'DN1_M', pathDist: D_STARTER },
  { id: 'd1_sl1', x: 560, y: 620, dir: 'DN', corridorGroup: 'DN1', kind: 'STARTER', pathMatch: 'DN1_L1', pathDist: D_STARTER },
  { id: 'd1_sl2', x: 600, y: 730, dir: 'DN', corridorGroup: 'DN1', kind: 'STARTER', pathMatch: 'DN1_L2', pathDist: D_STARTER - 30 },
  { id: 'd1_lss', x: 160, y: 675, dir: 'DN', corridorGroup: 'DN1', kind: 'LSS', pathDist: D_LSS },

  // DN2
  { id: 'd2_h', x: 1600, y: 805, dir: 'DN', corridorGroup: 'DN2', kind: 'HOME', pathDist: D_HOME, hasRI: true },
  { id: 'd2_sm', x: 540, y: 805, dir: 'DN', corridorGroup: 'DN2', kind: 'STARTER', pathMatch: 'DN2_M', pathDist: D_STARTER },
  { id: 'd2_sl1', x: 560, y: 865, dir: 'DN', corridorGroup: 'DN2', kind: 'STARTER', pathMatch: 'DN2_L1', pathDist: D_STARTER },
  { id: 'd2_sl2', x: 620, y: 920, dir: 'DN', corridorGroup: 'DN2', kind: 'STARTER', pathMatch: 'DN2_L2', pathDist: D_STARTER - 40 },
  { id: 'd2_lss', x: 160, y: 805, dir: 'DN', corridorGroup: 'DN2', kind: 'LSS', pathDist: D_LSS },
];

// All trains start strictly at/behind UP/DN entry portals (zero mid-yard spawning!)
const INITIAL_TRAINS: TrainSpec[] = [
  // UP1
  { id: 'u1_a', dir: 'UP', corridorGroup: 'UP1', pathId: 'UP1_M', dist: 1180, vel: 1.05, baseSpeed: 1.18, livery: 'vande', carCount: 7 },
  { id: 'u1_b', dir: 'UP', corridorGroup: 'UP1', pathId: 'UP1_L1', dist: 560, vel: 0.72, baseSpeed: 0.76, livery: 'freight', carCount: 7 },
  // UP2
  { id: 'u2_a', dir: 'UP', corridorGroup: 'UP2', pathId: 'UP2_L1', dist: 1020, vel: 0.85, baseSpeed: 0.88, livery: 'rajdhani', carCount: 7 },
  { id: 'u2_b', dir: 'UP', corridorGroup: 'UP2', pathId: 'UP2_M', dist: 420, vel: 1.05, baseSpeed: 1.15, livery: 'vande', carCount: 7 },
  // UP3
  { id: 'u3_a', dir: 'UP', corridorGroup: 'UP3', pathId: 'UP3_M', dist: 1120, vel: 1.05, baseSpeed: 1.18, livery: 'vande', carCount: 7 },
  { id: 'u3_b', dir: 'UP', corridorGroup: 'UP3', pathId: 'UP3_L2', dist: 480, vel: 0.65, baseSpeed: 0.68, livery: 'freight', carCount: 7 },
  // DN1
  { id: 'd1_a', dir: 'DN', corridorGroup: 'DN1', pathId: 'DN1_M', dist: 1160, vel: 1.05, baseSpeed: 1.18, livery: 'vande', carCount: 7 },
  { id: 'd1_b', dir: 'DN', corridorGroup: 'DN1', pathId: 'DN1_L1', dist: 540, vel: 0.8, baseSpeed: 0.84, livery: 'rajdhani', carCount: 7 },
  // DN2
  { id: 'd2_a', dir: 'DN', corridorGroup: 'DN2', pathId: 'DN2_L1', dist: 1040, vel: 0.68, baseSpeed: 0.72, livery: 'freight', carCount: 7 },
  { id: 'd2_b', dir: 'DN', corridorGroup: 'DN2', pathId: 'DN2_M', dist: 440, vel: 1.05, baseSpeed: 1.15, livery: 'vande', carCount: 7 },
];

function sampleLut(lut: PathLut, dist: number): LutPoint {
  const clamped = Math.max(0, Math.min(lut.totalLen, dist));
  const fIdx = clamped / LUT_STEP;
  const i0 = Math.floor(fIdx);
  const i1 = Math.min(lut.points.length - 1, i0 + 1);
  const t = fIdx - i0;
  const p0 = lut.points[i0];
  const p1 = lut.points[i1];
  return {
    x: p0.x + (p1.x - p0.x) * t,
    y: p0.y + (p1.y - p0.y) * t,
    angle: p0.angle,
  };
}

export function StationYardTopView({
  showDnTrain = true,
  is3D = false,
  heightClass = 'h-[520px] sm:h-[640px] lg:h-[740px]',
}: StationYardTopViewProps) {
  const pathRefs = useRef<Record<string, SVGPathElement | null>>({});
  const carRefs = useRef<Record<string, SVGGElement | null>>({});
  const sigLensRefs = useRef<Record<string, SVGCircleElement | null>>({});
  const sigHaloRefs = useRef<Record<string, SVGCircleElement | null>>({});
  const riArmRefs = useRef<Record<string, SVGLineElement | null>>({});
  const trackHighlightRefs = useRef<Record<string, SVGPathElement | null>>({});

  useEffect(() => {
    const luts: Record<string, PathLut> = {};
    for (const tr of TRACKS) {
      const el = pathRefs.current[tr.id];
      if (!el) continue;
      const totalLen = el.getTotalLength();
      const count = Math.ceil(totalLen / LUT_STEP) + 1;
      const points: LutPoint[] = new Array(count);
      for (let i = 0; i < count; i++) {
        const d = Math.min(totalLen, i * LUT_STEP);
        const p1 = el.getPointAtLength(Math.max(0, d - 2));
        const p2 = el.getPointAtLength(Math.min(totalLen, d + 2));
        const pt = el.getPointAtLength(d);
        points[i] = {
          x: pt.x,
          y: pt.y,
          angle: (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI,
        };
      }
      luts[tr.id] = { id: tr.id, totalLen, points };
    }

    const trains: TrainSpec[] = INITIAL_TRAINS.map((t) => ({ ...t }));
    const trainLen = (t: TrainSpec) => (t.carCount - 1) * CAR_GAP + 84;

    const corridorPaths: Record<string, string[]> = {
      UP1: ['UP1_M', 'UP1_L1', 'UP1_L2'],
      UP2: ['UP2_M', 'UP2_L1', 'UP2_L2'],
      UP3: ['UP3_M', 'UP3_L1', 'UP3_L2'],
      DN1: ['DN1_M', 'DN1_L1', 'DN1_L2'],
      DN2: ['DN2_M', 'DN2_L1', 'DN2_L2'],
    };

    // Exclusive Exit Merge Lock per Corridor so 2 trains never merge simultaneously
    const exitOwner: Record<string, string | null> = {
      UP1: null,
      UP2: null,
      UP3: null,
      DN1: null,
      DN2: null,
    };

    // Checks if any train (optionally ignoring self) occupies [minD, maxD]
    const zoneOcc = (
      list: TrainSpec[],
      cg: string,
      pathFilter: string | 'ALL',
      minD: number,
      maxD: number,
      ignoreId?: string
    ) => {
      return list.some((t) => {
        if (t.id === ignoreId || t.corridorGroup !== cg) return false;
        if (pathFilter !== 'ALL' && t.pathId !== pathFilter) return false;
        const tail = t.dist - trainLen(t);
        return t.dist >= minD && tail <= maxD;
      });
    };

    const aspectColor = (a: SignalAspect) =>
      a === 'G' ? '#10b981' : a === 'Y' ? '#f59e0b' : '#ef4444';

    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.035, (now - lastTime) / 1000);
      lastTime = now;

      const activeList = trains.filter((t) => showDnTrain || t.dir === 'UP');
      const sigResults: Record<string, { aspect: SignalAspect; riIndex?: number }> = {};

      for (const [cg, pIds] of Object.entries(corridorPaths)) {
        const [pM, pL1, pL2] = pIds;

        // Release exitOwner once that train's tail clears D_LSS + 40
        const ownerId = exitOwner[cg];
        if (ownerId) {
          const ownerTrain = activeList.find((t) => t.id === ownerId);
          if (!ownerTrain || ownerTrain.dist - trainLen(ownerTrain) > D_LSS + 40 || ownerTrain.dist < D_STARTER - 50) {
            exitOwner[cg] = null;
          }
        }
        // Grant exitOwner if none and a train is inside [D_STARTER + 5 .. D_LSS + 20] OR closest ready at Starter
        if (!exitOwner[cg]) {
          const alreadyPastStarter = activeList.find(
            (t) => t.corridorGroup === cg && t.dist > D_STARTER + 4 && t.dist - trainLen(t) <= D_LSS + 40
          );
          if (alreadyPastStarter) {
            exitOwner[cg] = alreadyPastStarter.id;
          } else {
            const readyTrain = activeList
              .filter((t) => t.corridorGroup === cg && t.dist > D_HOME + 100 && t.dist <= D_STARTER + 4)
              .sort((a, b) => b.dist - a.dist)[0];
            if (readyTrain && !zoneOcc(activeList, cg, 'ALL', D_STARTER + 15, D_LSS + 120, readyTrain.id)) {
              exitOwner[cg] = readyTrain.id;
            }
          }
        }

        // Strict Forward Occupancy AFTER each Signal (a train NEVER triggers a signal ahead of itself!)
        const occM = zoneOcc(activeList, cg, pM, D_HOME + 15, D_STARTER + 10);
        const occL1 = zoneOcc(activeList, cg, pL1, D_HOME + 15, D_STARTER + 10);
        const occL2 = zoneOcc(activeList, cg, pL2, D_HOME + 15, D_STARTER + 10);
        const advOcc = zoneOcc(activeList, cg, 'ALL', D_LSS + 15, D_LSS + 520);

        const occMap: Record<string, boolean> = { [pM]: occM, [pL1]: occL1, [pL2]: occL2 };
        for (const pid of pIds) {
          trackHighlightRefs.current[pid]?.setAttribute('stroke', occMap[pid] ? '#ef4444' : '#64748b');
        }

        // Re-route approaching train before Home Signal onto an open berth (Main / Loop1 / Loop2)
        for (const t of activeList) {
          if (t.corridorGroup !== cg) continue;
          if (t.dist > 700 && t.dist < D_HOME - 40) {
            const myOcc = t.pathId === pM ? occM : t.pathId === pL1 ? occL1 : occL2;
            if (myOcc) {
              const free: string[] = [];
              if (!occM) free.push(pM);
              if (!occL1) free.push(pL1);
              if (!occL2) free.push(pL2);
              if (free.length > 0) {
                t.pathId = free[Math.floor(Math.random() * free.length)];
              }
            }
          }
        }

        const appTrain = activeList.find((t) => t.corridorGroup === cg && t.dist <= D_HOME && t.dist > 600);
        const homeRouteId = appTrain ? appTrain.pathId : !occM ? pM : !occL1 ? pL1 : pL2;
        const riIndex = homeRouteId === pM ? 0 : homeRouteId === pL1 ? 1 : 2;
        const homeTargetOcc = homeRouteId === pM ? occM : homeRouteId === pL1 ? occL1 : occL2;

        // 3-Colour Signal Logic: Coordinated & Synchronized Across All Lines
        const homeAsp: SignalAspect = homeTargetOcc
          ? 'R'
          : homeRouteId !== pM
            ? 'Y' // Loop divergence always Yellow
            : exitOwner[cg] && exitOwner[cg] !== appTrain?.id
              ? 'Y'
              : 'G';

        const exitBlocked = zoneOcc(activeList, cg, 'ALL', D_STARTER + 20, D_LSS + 40);
        const smAsp: SignalAspect =
          exitBlocked || (exitOwner[cg] && !activeList.find((t) => t.id === exitOwner[cg] && t.pathId === pM))
            ? 'R'
            : advOcc
              ? 'Y'
              : 'G';
        const sl1Asp: SignalAspect =
          exitBlocked || (exitOwner[cg] && !activeList.find((t) => t.id === exitOwner[cg] && t.pathId === pL1))
            ? 'R'
            : 'Y';
        const sl2Asp: SignalAspect =
          exitBlocked || (exitOwner[cg] && !activeList.find((t) => t.id === exitOwner[cg] && t.pathId === pL2))
            ? 'R'
            : 'Y';
        const lssAsp: SignalAspect = advOcc ? 'R' : 'G';

        const prefix = cg === 'UP1' ? 'u1' : cg === 'UP2' ? 'u2' : cg === 'UP3' ? 'u3' : cg === 'DN1' ? 'd1' : 'd2';
        sigResults[`${prefix}_h`] = { aspect: homeAsp, riIndex };
        sigResults[`${prefix}_sm`] = { aspect: smAsp };
        sigResults[`${prefix}_sl1`] = { aspect: sl1Asp };
        sigResults[`${prefix}_sl2`] = { aspect: sl2Asp };
        sigResults[`${prefix}_lss`] = { aspect: lssAsp };
      }

      // Sync Signal Lamps
      for (const s of SIGNALS) {
        const res = sigResults[s.id];
        if (!res) continue;
        const col = aspectColor(res.aspect);
        sigLensRefs.current[s.id]?.setAttribute('fill', col);
        sigHaloRefs.current[s.id]?.setAttribute('fill', col);
        if (s.hasRI && typeof res.riIndex === 'number') {
          for (let k = 0; k < 3; k++) {
            const arm = riArmRefs.current[`${s.id}_ri_${k}`];
            if (arm) {
              arm.setAttribute('stroke', k === res.riIndex ? (k === 0 ? '#fef08a' : '#f59e0b') : '#475569');
            }
          }
        }
      }

      // Step Every Train Smoothly & Enforce Zero-Collision Headway
      for (const t of activeList) {
        const len = trainLen(t);
        const cgSigs = SIGNALS.filter(
          (s) => s.corridorGroup === t.corridorGroup && (!s.pathMatch || s.pathMatch === t.pathId)
        ).sort((a, b) => a.pathDist - b.pathDist);

        const nextSig = cgSigs.find((s) => s.pathDist - t.dist > -2 && s.pathDist - t.dist < 280);
        let targetVel = t.pathId.endsWith('_M') ? t.baseSpeed : Math.min(t.baseSpeed, 0.78);

        if (nextSig) {
          const asp = sigResults[nextSig.id]?.aspect || 'G';
          const gap = nextSig.pathDist - t.dist;
          if (asp === 'R') {
            if (gap <= 32) targetVel = 0;
            else if (gap < 210) targetVel = Math.max(0.12, ((gap - 32) / 178) * 0.65);
          } else if (asp === 'Y') {
            targetVel = Math.min(targetVel, 0.55);
          }
        }

        // Strict Unbreakable Spatial Headway Clamping
        let maxDist = Infinity;
        for (const other of activeList) {
          if (other.id === t.id || other.corridorGroup !== t.corridorGroup || other.dist <= t.dist) continue;
          const otherTail = other.dist - trainLen(other);
          const bothSharedApp = t.dist < D_HOME + 120 && otherTail < D_HOME + 120;
          const bothSharedExit = t.dist > D_STARTER - 100 || otherTail > D_STARTER - 100;
          const sameLine = other.pathId === t.pathId;

          if (sameLine || bothSharedApp || bothSharedExit) {
            const gap = otherTail - t.dist;
            if (gap < 260) {
              if (gap <= 70) targetVel = 0;
              else targetVel = Math.min(targetVel, ((gap - 70) / 190) * 0.55);
              maxDist = Math.min(maxDist, otherTail - 64);
            }
          }
        }

        const accel = targetVel < t.vel ? 3.2 : 1.45;
        t.vel += (targetVel - t.vel) * Math.min(1, dt * accel);
        if (targetVel === 0 && t.vel < 0.015) t.vel = 0;

        t.dist = Math.min(maxDist, t.dist + t.vel * (dt * 60));

        // Wrap ONLY after entire train tail has completely exited visible right/left edge (x > 1880 -> dist > 3680)
        if (t.dist > 3720) {
          const entryBlocked = zoneOcc(activeList, t.corridorGroup, 'ALL', -200, 1250, t.id);
          if (!entryBlocked) {
            t.dist = 560; // Head at x = -640, tail at x = -1210 (100% off-screen, enters smoothly!)
            const [pM, pL1, pL2] = corridorPaths[t.corridorGroup];
            const free: string[] = [];
            if (!zoneOcc(activeList, t.corridorGroup, pM, D_HOME + 15, D_STARTER)) free.push(pM);
            if (!zoneOcc(activeList, t.corridorGroup, pL1, D_HOME + 15, D_STARTER)) free.push(pL1);
            if (!zoneOcc(activeList, t.corridorGroup, pL2, D_HOME + 15, D_STARTER)) free.push(pL2);
            if (free.length > 0) t.pathId = free[Math.floor(Math.random() * free.length)];
          }
        }

        const lut = luts[t.pathId];
        if (lut) {
          for (let cIdx = 0; cIdx < t.carCount; cIdx++) {
            const gEl = carRefs.current[`${t.id}_${cIdx}`];
            if (!gEl) continue;
            const pose = sampleLut(lut, t.dist - cIdx * CAR_GAP);
            gEl.setAttribute('transform', `translate(${pose.x.toFixed(1)}, ${pose.y.toFixed(1)}) rotate(${pose.angle.toFixed(1)})`);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [showDnTrain]);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 xt-rail-grid shadow-inner">
      <div
        style={{
          transform: is3D ? 'perspective(1800px) rotateX(6deg)' : undefined,
        }}
        className={`relative w-full ${heightClass} select-none overflow-hidden`}
      >
        <svg viewBox="0 0 1800 960" className="w-full h-full" preserveAspectRatio="xMidYMid meet">
          <defs>
            <linearGradient id="juncBeam" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#fef08a" stopOpacity="0.82" />
              <stop offset="100%" stopColor="#fef08a" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="juncRoof" x1="0" y1="-9" x2="0" y2="9" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#cbd5e1" />
              <stop offset="50%" stopColor="#f8fafc" />
              <stop offset="100%" stopColor="#94a3b8" />
            </linearGradient>
          </defs>

          {/* Heavy Sleepers along the 5 Mainlines (Zero unnecessary grey boxes!) */}
          {Array.from({ length: 112 }).map((_, i) => {
            const x = 10 + i * 16;
            return (
              <g key={i} opacity={0.65}>
                <line x1={x} y1="188" x2={x} y2="202" stroke="#cbd5e1" strokeWidth="1.8" />
                <line x1={x} y1="318" x2={x} y2="332" stroke="#cbd5e1" strokeWidth="1.8" />
                <line x1={x} y1="448" x2={x} y2="462" stroke="#cbd5e1" strokeWidth="1.8" />
                <line x1={x} y1="668" x2={x} y2="682" stroke="#cbd5e1" strokeWidth="1.8" />
                <line x1={x} y1="798" x2={x} y2="812" stroke="#cbd5e1" strokeWidth="1.8" />
              </g>
            );
          })}

          {/* Inter-Corridor Turnout Ladders */}
          {INTER_CONNECTS.map((d) => (
            <path key={d} d={d} fill="none" stroke="#64748b" strokeWidth="3.5" />
          ))}

          {/* All 15 Tracks (3 UP + 2 DN + 10 Loops) */}
          {TRACKS.map((tr) => (
            <g key={tr.id}>
              <path
                ref={(el) => {
                  pathRefs.current[tr.id] = el;
                }}
                d={tr.d}
                fill="none"
                stroke="#475569"
                strokeWidth={tr.kind === 'MAIN' ? 5.5 : 4.5}
              />
              <path
                ref={(el) => {
                  trackHighlightRefs.current[tr.id] = el;
                }}
                d={tr.d}
                fill="none"
                stroke="#64748b"
                strokeWidth="2.2"
                opacity={0.85}
              />
            </g>
          ))}

          {/* ONLY UP LINE & DOWN LINE Labels */}
          <text x="24" y="180" fontSize="13" fontWeight="800" fill="#1e293b" fontFamily="JetBrains Mono, monospace">
            UP LINE →
          </text>
          <text x="24" y="310" fontSize="13" fontWeight="800" fill="#1e293b" fontFamily="JetBrains Mono, monospace">
            UP LINE →
          </text>
          <text x="24" y="440" fontSize="13" fontWeight="800" fill="#1e293b" fontFamily="JetBrains Mono, monospace">
            UP LINE →
          </text>
          <text x="1776" y="660" textAnchor="end" fontSize="13" fontWeight="800" fill="#1e293b" fontFamily="JetBrains Mono, monospace">
            ← DOWN LINE
          </text>
          <text x="1776" y="790" textAnchor="end" fontSize="13" fontWeight="800" fill="#1e293b" fontFamily="JetBrains Mono, monospace">
            ← DOWN LINE
          </text>

          {/* Synchronized 3-Colour Autonomous Signals (Strictly R / Y / G) */}
          {SIGNALS.map((sig) => {
            const isUp = sig.dir === 'UP';
            const postDir = isUp ? -1 : 1;
            const hy = sig.y + postDir * 20;
            return (
              <g key={sig.id}>
                <line x1={sig.x} y1={sig.y} x2={sig.x} y2={hy} stroke="#1e293b" strokeWidth="2.2" />

                {sig.hasRI && (
                  <g>
                    <line
                      ref={(el) => {
                        riArmRefs.current[`${sig.id}_ri_0`] = el;
                      }}
                      x1={sig.x}
                      y1={hy}
                      x2={sig.x + (isUp ? 15 : -15)}
                      y2={hy}
                      stroke="#fef08a"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                    />
                    <line
                      ref={(el) => {
                        riArmRefs.current[`${sig.id}_ri_1`] = el;
                      }}
                      x1={sig.x}
                      y1={hy}
                      x2={sig.x + (isUp ? 13 : -13)}
                      y2={hy + postDir * 11}
                      stroke="#475569"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                    />
                    <line
                      ref={(el) => {
                        riArmRefs.current[`${sig.id}_ri_2`] = el;
                      }}
                      x1={sig.x}
                      y1={hy}
                      x2={sig.x + (isUp ? 8 : -8)}
                      y2={hy + postDir * 17}
                      stroke="#475569"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                    />
                  </g>
                )}

                <rect x={sig.x - 6.5} y={hy - 9.5} width="13" height="19" rx="6" fill="#0f172a" stroke="#475569" strokeWidth="1" />
                <circle
                  ref={(el) => {
                    sigHaloRefs.current[sig.id] = el;
                  }}
                  cx={sig.x}
                  cy={hy}
                  r="11"
                  fill="#10b981"
                  fillOpacity="0.22"
                />
                <circle
                  ref={(el) => {
                    sigLensRefs.current[sig.id] = el;
                  }}
                  cx={sig.x}
                  cy={hy}
                  r="5.2"
                  fill="#10b981"
                />
              </g>
            );
          })}

          {/* Larger Realistic Scale Trains (Driven at 60fps via Refs) */}
          {INITIAL_TRAINS.filter((t) => showDnTrain || t.dir === 'UP').map((t) => {
            const band =
              t.livery === 'vande' ? '#1e3a8a' : t.livery === 'rajdhani' ? '#991b1b' : '#334155';
            const trim =
              t.livery === 'vande' ? '#64748b' : t.livery === 'rajdhani' ? '#d97706' : '#475569';

            return (
              <g key={t.id}>
                {Array.from({ length: t.carCount }).map((_, idx) => {
                  const isLead = idx === 0;
                  const isTail = idx === t.carCount - 1;
                  return (
                    <g
                      key={`${t.id}_${idx}`}
                      ref={(el) => {
                        carRefs.current[`${t.id}_${idx}`] = el;
                      }}
                    >
                      {isLead ? (
                        <g>
                          <polygon points="40,-6 104,-18 104,18 40,6" fill="url(#juncBeam)" />
                          <rect x="-44" y="-8" width="10" height="16" fill="#0f172a" />
                          <path
                            d="M-40 -11.5 H20 C33 -11.5 44 -5 47 0 C44 5 33 11.5 20 11.5 H-40 V-11.5 Z"
                            fill="url(#juncRoof)"
                            stroke="#1e293b"
                            strokeWidth="1.1"
                          />
                          <path d="M-40 -11.5 H18 C29 -11.5 38 -7 41 -3 H-40 V-11.5 Z" fill={band} />
                          <path d="M-40 11.5 H18 C29 11.5 38 7 41 3 H-40 V11.5 Z" fill={band} />
                          <path d="M18 -7.5 H31 C37 -4.5 40 -2 41 0 C40 2 37 4.5 31 7.5 H18 V-7.5 Z" fill="#0f172a" />
                          <rect x="-22" y="-5.5" width="16" height="11" rx="1.4" fill="#94a3b8" />
                          <circle cx="40" cy="-4" r="1.7" fill="#fef08a" />
                          <circle cx="40" cy="4" r="1.7" fill="#fef08a" />
                        </g>
                      ) : (
                        <g>
                          {!isTail && <rect x="-44" y="-8" width="9" height="16" fill="#0f172a" />}
                          <rect x="-40.5" y="-11" width="81" height="22" rx="2.4" fill="url(#juncRoof)" stroke="#334155" strokeWidth="0.9" />
                          <rect x="-40.5" y="-10.5" width="81" height="2.8" fill={band} />
                          <rect x="-40.5" y="7.7" width="81" height="2.8" fill={band} />
                          <rect x="-40.5" y="-0.7" width="81" height="1.4" fill={trim} fillOpacity="0.45" />
                          <rect x="-26" y="-5" width="16" height="10" rx="1.2" fill="#cbd5e1" />
                          <rect x="10" y="-5" width="16" height="10" rx="1.2" fill="#cbd5e1" />
                          {isTail && (
                            <>
                              <circle cx="-39.5" cy="-5" r="1.5" fill="#ef4444" />
                              <circle cx="-39.5" cy="5" r="1.5" fill="#ef4444" />
                            </>
                          )}
                        </g>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
