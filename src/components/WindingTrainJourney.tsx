import React, { useEffect, useRef, useState } from 'react';
import { useScroll } from 'motion/react';
import {
  CheckCircle2,
  Cpu,
  Printer,
  ShieldCheck,
  Table2,
  Upload,
} from 'lucide-react';

interface CheckpointDef {
  id: number;
  num: string;
  title: string;
  subtitle: string;
  side: 'right' | 'left';
  fraction: number; // 0..1 top-to-bottom along winding track
  icon: React.ComponentType<{ className?: string }>;
}

// Top-to-bottom winding track: Top -> Right (01) -> Left (02) -> Right (03) -> Left (04) -> Right (05) -> Left (06) -> Bottom
const TOP_TO_BOTTOM_TRACK =
  'M 500 20 L 500 55 C 500 100, 740 85, 740 160 C 740 235, 260 220, 260 315 C 260 410, 740 395, 740 490 C 740 585, 260 570, 260 665 C 260 760, 740 745, 740 840 C 740 935, 260 920, 260 1015 C 260 1085, 500 1080, 500 1130';

const CHECKPOINTS: CheckpointDef[] = [
  { id: 0, num: '01', title: 'Upload', subtitle: 'DWG, DXF & PDF intake', side: 'right', fraction: 0.13, icon: Upload },
  { id: 1, num: '02', title: 'Process', subtitle: 'Geometry & layer decode', side: 'left', fraction: 0.28, icon: Cpu },
  { id: 2, num: '03', title: 'Verification', subtitle: 'Borders & chainage audit', side: 'right', fraction: 0.44, icon: ShieldCheck },
  { id: 3, num: '04', title: 'Extraction', subtitle: 'Signals, routes & tables', side: 'left', fraction: 0.59, icon: Table2 },
  { id: 4, num: '05', title: 'Validation', subtitle: 'Engineer review & fix', side: 'right', fraction: 0.75, icon: CheckCircle2 },
  { id: 5, num: '06', title: 'Print', subtitle: 'PDF, XLSX & JSON export', side: 'left', fraction: 0.90, icon: Printer },
];

interface LutPt {
  x: number;
  y: number;
  angle: number;
}

const CAR_STEP = 56;
const NUM_COACHES = 6; // Lead Loco + 6 long-body coaches (sleek, unified 4:1 proportions)

export function WindingTrainJourney() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const carRefs = useRef<Array<SVGGElement | null>>([]);
  const lutRef = useRef<{ totalLen: number; points: LutPt[] } | null>(null);

  const [cpCoords, setCpCoords] = useState<Array<{ x: number; y: number }>>([]);
  const [activeIdx, setActiveIdx] = useState<number>(0);

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start center', 'end center'],
  });

  // Precompute LUT & checkpoint pin positions once on mount
  useEffect(() => {
    const p = pathRef.current;
    if (!p) return;
    const totalLen = p.getTotalLength();
    const step = 3;
    const count = Math.ceil(totalLen / step) + 1;
    const points: LutPt[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const d = Math.min(totalLen, i * step);
      const p1 = p.getPointAtLength(Math.max(0, d - 2));
      const p2 = p.getPointAtLength(Math.min(totalLen, d + 2));
      const pt = p.getPointAtLength(d);
      points[i] = {
        x: pt.x,
        y: pt.y,
        angle: (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI,
      };
    }
    lutRef.current = { totalLen, points };

    setCpCoords(
      CHECKPOINTS.map((cp) => {
        const pt = p.getPointAtLength(cp.fraction * totalLen);
        return { x: pt.x, y: pt.y };
      })
    );

    // Position train initially at Checkpoint 01
    updateTrainByProgress(CHECKPOINTS[0].fraction);
  }, []);

  const updateTrainByProgress = (progress: number) => {
    const lut = lutRef.current;
    if (!lut) return;
    const clampedFrac = Math.max(0.08, Math.min(0.96, progress));
    const headDist = clampedFrac * lut.totalLen;
    const step = 3;

    const sampleAt = (dist: number): LutPt => {
      const d = Math.max(0, Math.min(lut.totalLen, dist));
      const fIdx = d / step;
      const i0 = Math.floor(fIdx);
      const i1 = Math.min(lut.points.length - 1, i0 + 1);
      const t = fIdx - i0;
      const a = lut.points[i0];
      const b = lut.points[i1];
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        angle: a.angle,
      };
    };

    for (let i = 0; i <= NUM_COACHES; i++) {
      const el = carRefs.current[i];
      if (!el) continue;
      const pose = sampleAt(headDist - i * CAR_STEP);
      el.setAttribute('transform', `translate(${pose.x.toFixed(1)}, ${pose.y.toFixed(1)}) rotate(${pose.angle.toFixed(1)})`);
    }
  };

  // Smoothly damped scroll-driven movement (zero jerky mouse-wheel jumps, zero auto-play!)
  useEffect(() => {
    const targetRef = { val: CHECKPOINTS[0].fraction };
    const currentRef = { val: CHECKPOINTS[0].fraction };

    const unsub = scrollYProgress.on('change', (v) => {
      targetRef.val = 0.13 + v * (0.90 - 0.13);
    });

    let rafId = 0;
    const smoothTick = () => {
      const diff = targetRef.val - currentRef.val;
      if (Math.abs(diff) > 0.0002) {
        currentRef.val += diff * 0.14;
        updateTrainByProgress(currentRef.val);

        let closest = 0;
        let bestDist = Infinity;
        for (const cp of CHECKPOINTS) {
          const d = Math.abs(currentRef.val - cp.fraction);
          if (d < bestDist) {
            bestDist = d;
            closest = cp.id;
          }
        }
        setActiveIdx((prev) => (prev === closest ? prev : closest));
      }
      rafId = requestAnimationFrame(smoothTick);
    };
    rafId = requestAnimationFrame(smoothTick);

    return () => {
      unsub();
      cancelAnimationFrame(rafId);
    };
  }, [scrollYProgress]);

  return (
    <div ref={containerRef} className="relative">
      <div className="xt-glass-card rounded-3xl p-4 sm:p-6 border border-slate-200 shadow-xl overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="text-xs font-mono font-bold text-[#07518a]">
            SCROLL-DRIVEN 6-CHECKPOINT TRACK · TOP TO BOTTOM
          </div>
          <div className="text-[11px] font-mono text-slate-500">
            Scroll down to advance the train across all 6 checkpoints
          </div>
        </div>

        {/* Clean Architectural Track Stage (Zero Trees / Zero Hills) */}
        <div className="relative rounded-2xl border border-slate-200 bg-white xt-rail-grid overflow-hidden">
          <div className="relative w-full h-[760px] sm:h-[880px] lg:h-[980px]">
            <svg viewBox="0 0 1000 1150" className="w-full h-full" preserveAspectRatio="xMidYMid meet">
              <defs>
                <linearGradient id="scrRoof" x1="0" y1="-8" x2="0" y2="8" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#cbd5e1" />
                  <stop offset="50%" stopColor="#f8fafc" />
                  <stop offset="100%" stopColor="#94a3b8" />
                </linearGradient>
                <linearGradient id="scrBeam" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#fef08a" stopOpacity="0.82" />
                  <stop offset="100%" stopColor="#fef08a" stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* Clean Track Ballast, Sleepers & Steel Rails */}
              <path d={TOP_TO_BOTTOM_TRACK} fill="none" stroke="#e2e8f0" strokeWidth="36" strokeLinecap="round" />
              <path d={TOP_TO_BOTTOM_TRACK} fill="none" stroke="#64748b" strokeWidth="24" strokeDasharray="3.5 11" opacity={0.65} />
              <path d={TOP_TO_BOTTOM_TRACK} fill="none" stroke="#1e293b" strokeWidth="14" strokeLinecap="round" />
              <path ref={pathRef} d={TOP_TO_BOTTOM_TRACK} fill="none" stroke="#f8fafc" strokeWidth="6" strokeLinecap="round" />

              {/* 6 Checkpoint Pins & 3-Colour Signals (3 Right: 01,03,05 | 3 Left: 02,04,06) */}
              {cpCoords.map((pt, idx) => {
                const cp = CHECKPOINTS[idx];
                const isActive = idx === activeIdx;
                const isPassed = idx < activeIdx;
                const sigCol = isActive ? '#f59e0b' : isPassed ? '#10b981' : '#ef4444';

                return (
                  <g key={cp.num}>
                    {/* Signal Circle */}
                    <circle cx={pt.x} cy={pt.y} r={isActive ? 22 : 16} fill={sigCol} fillOpacity="0.2" />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r="12"
                      fill={isActive ? '#07518a' : '#ffffff'}
                      stroke={sigCol}
                      strokeWidth="2.5"
                    />
                    <text
                      x={pt.x}
                      y={pt.y + 4}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="800"
                      fill={isActive ? '#ffffff' : '#0f172a'}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {cp.num}
                    </text>
                  </g>
                );
              })}

              {/* 9-Car Tightly Coupled Train Consist (Driven Directly by Scroll Position) */}
              {Array.from({ length: NUM_COACHES + 1 }).map((_, idx) => {
                const isLead = idx === 0;
                const isTail = idx === NUM_COACHES;
                return (
                  <g
                    key={idx}
                    ref={(el) => {
                      carRefs.current[idx] = el;
                    }}
                  >
                    {isLead ? (
                      <g>
                        <polygon points="26,-5 74,-16 74,16 26,5" fill="url(#scrBeam)" />
                        <rect x="-32" y="-6.5" width="10" height="13" fill="#0f172a" />
                        <path
                          d="M-29 -9.5 H14 C25 -9.5 34 -4 37 0 C34 4 25 9.5 14 9.5 H-29 V-9.5 Z"
                          fill="url(#scrRoof)"
                          stroke="#1e293b"
                          strokeWidth="1"
                        />
                        <path d="M-29 -9.5 H11 C20 -9.5 28 -6 31 -2.5 H-29 V-9.5 Z" fill="#1e3a8a" />
                        <path d="M-29 9.5 H11 C20 9.5 28 6 31 2.5 H-29 V9.5 Z" fill="#1e3a8a" />
                        <path d="M11 -6 H22 C28 -3.5 31 -1.5 32 0 C31 1.5 28 3.5 22 6 H11 V-6 Z" fill="#0f172a" />
                        <circle cx="31" cy="-3" r="1.5" fill="#fef08a" />
                        <circle cx="31" cy="3" r="1.5" fill="#fef08a" />
                      </g>
                    ) : (
                      <g>
                        {!isTail && <rect x="-32" y="-6.5" width="9" height="13" fill="#0f172a" />}
                        <rect x="-28" y="-8.5" width="56" height="17" rx="1.8" fill="url(#scrRoof)" stroke="#334155" strokeWidth="0.85" />
                        <rect x="-28" y="-8.2" width="56" height="2.2" fill="#1e3a8a" />
                        <rect x="-28" y="6" width="56" height="2.2" fill="#1e3a8a" />
                        <rect x="-18" y="-3.8" width="11" height="7.6" rx="1" fill="#cbd5e1" />
                        <rect x="7" y="-3.8" width="11" height="7.6" rx="1" fill="#cbd5e1" />
                        {isTail && (
                          <>
                            <circle cx="-27" cy="-4" r="1.4" fill="#ef4444" />
                            <circle cx="-27" cy="4" r="1.4" fill="#ef4444" />
                          </>
                        )}
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* 6 Clean Compact Checkpoint Cards: 3 on Right (01, 03, 05) & 3 on Left (02, 04, 06) */}
            {CHECKPOINTS.map((cp, idx) => {
              const Icon = cp.icon;
              const coord = cpCoords[idx];
              const isActive = idx === activeIdx;
              const topPct = coord ? (coord.y / 1150) * 100 : 12 + idx * 15;

              return (
                <div
                  key={cp.num}
                  style={{ top: `${topPct}%` }}
                  className={`hidden sm:flex items-center gap-2.5 absolute -translate-y-1/2 z-20 px-3 py-2 rounded-xl border transition-all duration-200 ${
                    cp.side === 'right' ? 'right-4 lg:right-10' : 'left-4 lg:left-10'
                  } ${
                    isActive
                      ? 'xt-glass-card border-cyan-500 shadow-lg scale-105 bg-white/95'
                      : 'bg-white/80 border-slate-200 opacity-80'
                  }`}
                >
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                      isActive ? 'bg-[#07518a] text-white' : 'bg-slate-100 text-[#07518a]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div>
                    <div className="text-xs font-extrabold text-slate-900 leading-tight">
                      {cp.num}. {cp.title}
                    </div>
                    <div className="text-[10px] font-mono text-slate-500">{cp.subtitle}</div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Mobile Clean List of 6 Checkpoints */}
          <div className="sm:hidden p-3 border-t border-slate-200 grid grid-cols-2 gap-2 bg-white">
            {CHECKPOINTS.map((cp, idx) => (
              <div
                key={cp.num}
                className={`p-2 rounded-lg border text-xs ${
                  idx === activeIdx ? 'border-cyan-500 bg-cyan-50/70' : 'border-slate-200 bg-slate-50'
                }`}
              >
                <div className="font-mono font-bold text-[#07518a]">{cp.num}. {cp.title}</div>
                <div className="text-[10px] text-slate-600">{cp.subtitle}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
