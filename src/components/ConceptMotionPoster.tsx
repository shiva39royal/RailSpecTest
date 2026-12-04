import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  CheckCircle2,
  Cpu,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Pause,
  Play,
  Printer,
  Radio,
  ShieldCheck,
  Table2,
  Upload,
} from 'lucide-react';
import { TopDownTrainSvg } from './RealisticTrainSvg';

interface CheckpointDef {
  id: number;
  step: string;
  label: string;
  short: string;
  xPercent: number;
  icon: React.ComponentType<{ className?: string }>;
  screenTitle: string;
  screenBadge: string;
}

const CHECKPOINTS: CheckpointDef[] = [
  {
    id: 0,
    step: '01',
    label: 'Upload',
    short: 'DWG · DXF · PDF',
    xPercent: 8,
    icon: Upload,
    screenTitle: '01 / Station Drawing Intake',
    screenBadge: '3 FILES VALIDATED',
  },
  {
    id: 1,
    step: '02',
    label: 'Process',
    short: 'Geometry & Layers',
    xPercent: 25,
    icon: Cpu,
    screenTitle: '02 / Vector & Layer Parsing',
    screenBadge: '18,420 ENTITIES',
  },
  {
    id: 2,
    step: '03',
    label: 'Verification',
    short: 'Borders & Roles',
    xPercent: 42,
    icon: ShieldCheck,
    screenTitle: '03 / Companion & Border Verify',
    screenBadge: 'SCALE & CHAINAGE OK',
  },
  {
    id: 3,
    step: '04',
    label: 'Extraction',
    short: 'RFIDs · Signals · Tables',
    xPercent: 59,
    icon: Table2,
    screenTitle: '04 / Deterministic KAVACH Extraction',
    screenBadge: '42 RFIDs · 38 ROUTES',
  },
  {
    id: 4,
    step: '05',
    label: 'Engineer Validation',
    short: 'Audit & Fix Diff',
    xPercent: 76,
    icon: CheckCircle2,
    screenTitle: '05 / Engineer Validation View',
    screenBadge: '0 BLOCKING ERRORS',
  },
  {
    id: 5,
    step: '06',
    label: 'Print & Export',
    short: 'A3 PDF · XLSX · JSON',
    xPercent: 92,
    icon: Printer,
    screenTitle: '06 / Final RDSO Print Package',
    screenBadge: 'READY FOR SIGN-OFF',
  },
];

/**
 * 3D Isometric Seated Railway Signalling Engineer at Dual-Monitor Workstation.
 */
function SeatedEngineer3DScene({ activeId }: { activeId: number }) {
  return (
    <div className="relative w-full h-full flex items-center justify-center xt-perspective-1200 select-none">
      <svg viewBox="0 0 380 280" className="w-full max-w-[360px] h-auto drop-shadow-xl" fill="none">
        <defs>
          <linearGradient id="deskTopGrad" x1="40" y1="120" x2="340" y2="210" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#f8fafc" />
            <stop offset="100%" stopColor="#cbd5e1" />
          </linearGradient>
          <linearGradient id="deskEdgeGrad" x1="40" y1="190" x2="340" y2="230" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#64748b" />
            <stop offset="100%" stopColor="#334155" />
          </linearGradient>
          <linearGradient id="screenGlow" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#07518a" />
            <stop offset="100%" stopColor="#0891b2" />
          </linearGradient>
          <linearGradient id="jacket3D" x1="90" y1="100" x2="150" y2="190" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0e6bb5" />
            <stop offset="100%" stopColor="#063f6b" />
          </linearGradient>
        </defs>

        {/* Isometric Floor Shadow */}
        <ellipse cx="195" cy="248" rx="150" ry="22" fill="#0f172a" fillOpacity="0.12" />

        {/* 3D Workstation Desk (Isometric Slab) */}
        <polygon points="55,152 245,92 348,140 165,208" fill="url(#deskTopGrad)" stroke="#94a3b8" strokeWidth="1.4" />
        <polygon points="55,152 165,208 165,222 55,165" fill="#94a3b8" />
        <polygon points="165,208 348,140 348,154 165,222" fill="url(#deskEdgeGrad)" />
        {/* Desk Legs */}
        <rect x="65" y="165" width="8" height="62" rx="2" fill="#334155" />
        <rect x="160" y="216" width="9" height="40" rx="2" fill="#1e293b" />
        <rect x="330" y="150" width="8" height="68" rx="2" fill="#334155" />

        {/* Left Isometric Monitor (Station CAD Layout) */}
        <polygon points="168,72 252,44 252,102 168,130" fill="#0f172a" stroke="#334155" strokeWidth="2.5" />
        <polygon points="173,77 247,52 247,97 173,122" fill="url(#screenGlow)" />
        {/* Live Mini CAD Track on Monitor 1 */}
        <line x1="178" y1="98" x2="242" y2="76" stroke="#38bdf8" strokeWidth="2" />
        <line x1="178" y1="106" x2="242" y2="84" stroke="#22d3ee" strokeWidth="1.5" strokeDasharray="4 3" />
        <motion.circle
          cx="210"
          cy="87"
          r="4"
          fill={activeId === 4 ? '#10b981' : '#fde047'}
          animate={{ opacity: [0.5, 1, 0.5] }}
          transition={{ duration: 1.4, repeat: Infinity }}
        />
        {/* Monitor Stand */}
        <polygon points="204,116 216,112 218,128 202,133" fill="#334155" />

        {/* Right Isometric Monitor (RDSO Tables / Validation) */}
        <polygon points="258,46 332,74 332,126 258,100" fill="#0f172a" stroke="#334155" strokeWidth="2.5" />
        <polygon points="263,52 327,76 327,120 263,96" fill="#ffffff" />
        {/* Animated Rows on Monitor 2 */}
        {[64, 73, 82, 91].map((ry, i) => (
          <motion.line
            key={ry}
            x1="270"
            y1={ry}
            x2="320"
            y2={ry + 18}
            stroke={i === 1 && activeId >= 3 ? '#0891b2' : '#94a3b8'}
            strokeWidth="2.4"
            strokeLinecap="round"
            animate={{ opacity: activeId >= 2 ? [0.45, 1, 0.45] : 0.4 }}
            transition={{ duration: 1.6, delay: i * 0.2, repeat: Infinity }}
          />
        ))}
        <polygon points="290,111 300,115 299,128 288,124" fill="#334155" />

        {/* Keyboard & Mouse on Desk */}
        <polygon points="154,154 205,137 222,146 171,163" fill="#1e293b" stroke="#475569" strokeWidth="1" />
        <ellipse cx="235" cy="144" rx="7" ry="4.5" fill="#1e293b" />
        {/* Rolled Blueprint Tube on Desk */}
        <polygon points="266,144 316,127 322,133 272,150" fill="#e0f2fe" stroke="#0891b2" strokeWidth="1.2" />

        {/* 3D Ergonomic Chair Base & Cylinder */}
        <path d="M92,238 L120,224 L148,238 M120,224 L120,192" stroke="#1e293b" strokeWidth="5" strokeLinecap="round" />
        <ellipse cx="122" cy="184" rx="28" ry="12" fill="#1e293b" />

        {/* 3D Seated Engineer (Legs + Torso + Head + Animated Arms Typing) */}
        {/* Seated Legs */}
        <path d="M126,178 L164,192 L162,232" stroke="#1e293b" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M112,182 L146,198 L144,238" stroke="#0f172a" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round" />
        {/* Chair Backrest behind Torso */}
        <path d="M84,116 C82,102 104,96 112,110 L114,174 L88,176 Z" fill="#334155" stroke="#0f172a" strokeWidth="1.4" />
        {/* 3D Engineer Torso (Brihaspathi Navy + High-Vis Collar) */}
        <path d="M98,108 C110,98 134,100 144,114 L140,178 L102,180 Z" fill="url(#jacket3D)" stroke="#0f172a" strokeWidth="1.2" />
        <path d="M116,104 L132,106 L128,176 L114,176 Z" fill="#facc15" fillOpacity="0.88" />

        {/* Engineer Head + Safety Glasses / Hair */}
        <ellipse cx="126" cy="84" rx="15" ry="16" fill="#fed7aa" stroke="#0f172a" strokeWidth="1.2" />
        <path d="M112,82 C110,68 134,64 140,76 C133,73 121,76 116,85 Z" fill="#1e293b" />
        {/* Glasses facing monitors */}
        <rect x="132" y="81" width="9" height="5" rx="1.5" fill="#0f172a" stroke="#38bdf8" strokeWidth="0.9" />

        {/* Animated Typing Right Arm & Hand reaching Keyboard */}
        <motion.g
          animate={{ y: [0, -2.5, 0], x: [0, 2, 0] }}
          transition={{ duration: 0.75, repeat: Infinity, ease: 'easeInOut' }}
        >
          <path d="M134,118 L156,144 L178,148" stroke="#0e6bb5" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="181" cy="149" r="5" fill="#fed7aa" />
        </motion.g>

        {/* Left Arm resting toward Mouse/Keyboard */}
        <motion.g
          animate={{ y: [0, 1.5, 0] }}
          transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
        >
          <path d="M108,122 L134,152 L162,154" stroke="#07518a" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="165" cy="154" r="4.5" fill="#fed7aa" />
        </motion.g>
      </svg>
    </div>
  );
}

export function ConceptMotionPoster() {
  const [activeId, setActiveId] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [signalPhase, setSignalPhase] = useState<'R' | 'Y' | 'G'>('R');

  // Auto-advance Train along the 6-Checkpoint Railway Line Map:
  // Stops at checkpoint (Signal RED while engineer processes -> YELLOW -> GREEN -> Train departs to next checkpoint!)
  useEffect(() => {
    if (!isPlaying) return;
    setSignalPhase('R');
    const yellowTimer = window.setTimeout(() => setSignalPhase('Y'), 2100);
    const greenTimer = window.setTimeout(() => setSignalPhase('G'), 2700);
    const moveTimer = window.setTimeout(() => {
      setActiveId((prev) => (prev + 1) % CHECKPOINTS.length);
    }, 3600);

    return () => {
      window.clearTimeout(yellowTimer);
      window.clearTimeout(greenTimer);
      window.clearTimeout(moveTimer);
    };
  }, [activeId, isPlaying]);

  const currentCp = CHECKPOINTS[activeId] || CHECKPOINTS[0];

  const handleSelectCheckpoint = (id: number) => {
    setIsPlaying(false);
    setSignalPhase('G');
    setActiveId(id);
  };

  return (
    <div className="xt-glass-card rounded-3xl p-4 sm:p-6 overflow-hidden border border-cyan-500/30 shadow-2xl">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-[#07518a] text-white">
            <span className="w-2 h-2 rounded-full bg-cyan-300 animate-pulse" />
            6-CHECKPOINT ENGINEERING WORKSTATION
          </span>
          <span className="text-xs font-mono text-slate-600">
            Train stops at each checkpoint while the 3D engineer executes the stage
          </span>
        </div>

        <button
          type="button"
          onClick={() => setIsPlaying((p) => !p)}
          className="min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-300 hover:border-cyan-500 text-slate-800 flex items-center gap-1.5 cursor-pointer shadow-2xs"
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5 text-[#07518a]" /> : <Play className="w-3.5 h-3.5 text-[#07518a] fill-current" />}
          <span>{isPlaying ? 'Pause Journey' : 'Auto-Run Journey'}</span>
        </button>
      </div>

      {/* =================================================================== */}
      {/* TOP: 6-CHECKPOINT RAILWAY LINE MAP WITH TRAIN STOPPING AT EACH STOP */}
      {/* =================================================================== */}
      <div className="xt-solid-surface rounded-2xl border border-slate-200 p-4 sm:p-5 mb-5 xt-rail-grid overflow-x-auto">
        <div className="min-w-[680px]">
          <div className="relative h-24 flex items-center">
            {/* Railway Line Track Connecting All 6 Checkpoints */}
            <div className="absolute left-[8%] right-[8%] top-1/2 -translate-y-1/2 h-2 bg-slate-200 rounded-full" />
            <motion.div
              className="absolute left-[8%] top-1/2 -translate-y-1/2 h-2 bg-gradient-to-r from-[#07518a] to-cyan-500 rounded-full"
              animate={{ width: `${(activeId / (CHECKPOINTS.length - 1)) * 84}%` }}
              transition={{ duration: 0.85, ease: 'easeInOut' }}
            />

            {/* Moving Multi-Coach Train Stopping Cleanly at Each Checkpoint */}
            <motion.div
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-20 pointer-events-none"
              animate={{ left: `${currentCp.xPercent}%` }}
              transition={{ type: 'spring', stiffness: 75, damping: 18 }}
            >
              <TopDownTrainSvg direction="forward" className="w-32 sm:w-36 h-auto drop-shadow-md" />
            </motion.div>

            {/* 6 Checkpoint Station Nodes + Live Signal Lamps */}
            {CHECKPOINTS.map((cp) => {
              const Icon = cp.icon;
              const isCurrent = activeId === cp.id;
              const isPassed = cp.id < activeId;
              const lampColor = isCurrent
                ? signalPhase === 'R'
                  ? 'bg-red-500'
                  : signalPhase === 'Y'
                    ? 'bg-amber-400'
                    : 'bg-emerald-500'
                : isPassed
                  ? 'bg-emerald-500'
                  : 'bg-slate-300';

              return (
                <button
                  key={cp.id}
                  type="button"
                  onClick={() => handleSelectCheckpoint(cp.id)}
                  style={{ left: `${cp.xPercent}%` }}
                  className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 flex flex-col items-center group cursor-pointer"
                  title={`Jump to Checkpoint ${cp.step}: ${cp.label}`}
                >
                  {/* Signal Aspect Lamp Above Track */}
                  <span
                    className={`w-3.5 h-3.5 rounded-full border-2 border-white shadow-sm mb-7 transition-colors ${lampColor}`}
                  />
                  {/* Checkpoint Pill Badge Below Track */}
                  <div
                    className={`px-2.5 py-1 rounded-xl border text-[10px] font-mono font-bold flex items-center gap-1 whitespace-nowrap transition-all ${
                      isCurrent
                        ? 'bg-[#07518a] text-white border-cyan-400 shadow-md scale-105'
                        : isPassed
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                          : 'bg-white text-slate-600 border-slate-300 group-hover:border-cyan-500'
                    }`}
                  >
                    <Icon className="w-3 h-3 shrink-0" />
                    <span>{cp.step}. {cp.label}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* BOTTOM: 3D SEATED ENGINEER (LEFT) + DETAILED LIVE MONITOR (RIGHT)   */}
      {/* =================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: 3D Seated Engineer Working at Dual Monitors */}
        <div className="lg:col-span-5 xt-solid-surface rounded-2xl border border-slate-200 p-4 flex flex-col items-center justify-between xt-rail-grid">
          <div className="w-full flex items-center justify-between text-[11px] font-mono">
            <span className="font-bold text-[#07518a]">3D ENGINEER WORKSTATION</span>
            <span className="px-2 py-0.5 rounded-full bg-cyan-50 text-cyan-800 border border-cyan-200">
              {signalPhase === 'R' ? 'PROCESSING STAGE' : signalPhase === 'Y' ? 'CLEARING' : 'NEXT STOP →'}
            </span>
          </div>

          <SeatedEngineer3DScene activeId={activeId} />

          <div className="w-full text-center text-[11px] font-mono text-slate-500">
            Checkpoint {currentCp.step} Active · {currentCp.short}
          </div>
        </div>

        {/* Right: Detailed Live Screen Beside Engineer (Shows Full Stage Details!) */}
        <div className="lg:col-span-7 xt-solid-surface rounded-2xl border border-cyan-500/35 p-5 flex flex-col justify-between shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <div className="text-[10px] font-mono font-bold text-cyan-700">
                LIVE MONITOR VIEW BESIDE ENGINEER
              </div>
              <h3 className="text-lg font-extrabold text-slate-900">{currentCp.screenTitle}</h3>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-mono font-bold">
              {currentCp.screenBadge}
            </span>
          </div>

          <div className="py-4 flex-1 flex flex-col justify-center">
            <AnimatePresence mode="wait">
              {activeId === 0 && (
                <motion.div
                  key="cp0"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  className="space-y-3 font-mono text-xs"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {[
                      { file: 'Main_SIP.dwg', role: 'PRIMARY LAYOUT', size: '4.2 MB' },
                      { file: 'Yard_East.dxf', role: 'COMPANION SIP', size: '2.1 MB' },
                      { file: 'Gradient.pdf', role: 'GRADIENT PLAN', size: '1.8 MB' },
                    ].map((f) => (
                      <div key={f.file} className="p-3 rounded-xl bg-cyan-50/70 border border-cyan-300">
                        <div className="font-bold text-[#07518a]">{f.file}</div>
                        <div className="text-[10px] text-slate-600 mt-1">{f.role} · {f.size}</div>
                      </div>
                    ))}
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-700">
                    ✓ Drawing roles assigned · Companion sheets linked to primary station coordinate space.
                  </div>
                </motion.div>
              )}

              {activeId === 1 && (
                <motion.div
                  key="cp1"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  className="space-y-3 font-mono text-xs"
                >
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex justify-between">
                      <span>1. Decoding DWG/DXF Layers &amp; PDF Vectors</span>
                      <span className="text-emerald-700 font-bold">100%</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                      <motion.div
                        initial={{ width: '15%' }}
                        animate={{ width: '100%' }}
                        transition={{ duration: 1.5 }}
                        className="h-full bg-gradient-to-r from-[#07518a] to-cyan-500"
                      />
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Parsed UP/DN Mainlines, Loop Lines, Turnout geometry &amp; KM Chainage orientation.
                    </div>
                  </div>
                </motion.div>
              )}

              {activeId === 2 && (
                <motion.div
                  key="cp2"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs"
                >
                  {[
                    ['Station Boundary', 'Ch 101+00 → 105+40 ✓'],
                    ['Chainage Polarity', 'UP Increasing Left → Right ✓'],
                    ['Companion Gradient', 'Sheet 2 Matched ✓'],
                    ['Drawing Scale', '1 : 1000 Verified ✓'],
                  ].map(([k, v]) => (
                    <div key={k} className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200">
                      <div className="text-[10px] text-slate-500">{k}</div>
                      <div className="font-bold text-emerald-900 mt-0.5">{v}</div>
                    </div>
                  ))}
                </motion.div>
              )}

              {activeId === 3 && (
                <motion.div
                  key="cp3"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  className="space-y-3 font-mono text-xs"
                >
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                    {[
                      ['42', 'RFID Tags'],
                      ['18', 'Turnouts'],
                      ['24', 'Signals'],
                      ['38', 'Routes'],
                    ].map(([n, l]) => (
                      <div key={l} className="p-3 rounded-xl bg-cyan-50/70 border border-cyan-300">
                        <div className="text-xl font-black text-[#07518a]">{n}</div>
                        <div className="text-[10px] text-slate-600 flex items-center justify-center gap-1 mt-0.5">
                          <Radio className="w-3 h-3 text-cyan-600" /> {l}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-700">
                    Table 1–7 populated directly from extracted yard anchors &amp; signal aspects.
                  </div>
                </motion.div>
              )}

              {activeId === 4 && (
                <motion.div
                  key="cp4"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  className="space-y-2.5 font-mono text-xs"
                >
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-amber-900 font-bold">
                      RDSO Rule Audit · R1B Overlap: <span className="line-through opacity-60">120m</span> → 180m
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold">
                      ✓ AUTO-RECALCULATED
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-white border border-slate-200 text-slate-700">
                    Engineer verified manual override with full CAD entity provenance (`[CAD #4412]`).
                  </div>
                </motion.div>
              )}

              {activeId === 5 && (
                <motion.div
                  key="cp5"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  className="grid grid-cols-3 gap-3 font-mono text-xs text-center"
                >
                  {[
                    { icon: FileSpreadsheet, label: 'Excel (.xlsx)', sub: '8 Formatted Sheets' },
                    { icon: FileText, label: 'A3 Print PDF', sub: 'RDSO Landscape' },
                    { icon: FileCheck2, label: 'JSON Package', sub: 'Full Revision Log' },
                  ].map((exp) => {
                    const Icon = exp.icon;
                    return (
                      <div key={exp.label} className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-300">
                        <Icon className="w-6 h-6 text-[#07518a] mx-auto mb-1.5" />
                        <div className="font-bold text-slate-900">{exp.label}</div>
                        <div className="text-[10px] text-slate-600 mt-0.5">{exp.sub}</div>
                      </div>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-[11px] font-mono text-slate-500">
            <span>Brihaspathi Rail · X-Tractor Engine</span>
            <span>Click any checkpoint on the train map above</span>
          </div>
        </div>
      </div>
    </div>
  );
}
