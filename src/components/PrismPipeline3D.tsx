import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Layers, Box, CheckCircle2, Loader2, AlertCircle, Sparkles } from 'lucide-react';
import type { ExtractedComponent, ExtractionProgressStage, WorkspaceProject } from '../types/project';

interface PrismPipeline3DProps {
  project: WorkspaceProject;
  stages: ExtractionProgressStage[];
  activeStageIndex?: number;
  onSelectStage?: (index: number) => void;
}

interface StagePlaneDef {
  id: string;
  stageNum: string;
  title: string;
  subtitle: string;
  items: string[];
  metricLabel: string;
  computeCount: (components: ExtractedComponent[], project: WorkspaceProject) => number;
}

const PRISM_PLANES: StagePlaneDef[] = [
  {
    id: 'structure',
    stageNum: 'STAGE 01',
    title: 'Structure & Geometry',
    subtitle: 'Boundaries, Corridors, Chainage, Fouling Marks & LC Gates',
    items: ['Track Lines', 'LC Gates', 'Fouling Marks', 'Gradients'],
    metricLabel: 'Structural Elements',
    computeCount: (c) =>
      c.filter((x) =>
        ['track_line', 'lc_gate', 'shunting_limit', 'gradient_marker', 'infrastructure'].includes(x.category)
      ).length,
  },
  {
    id: 'anchors',
    stageNum: 'STAGE 02',
    title: 'Anchors & Topology',
    subtitle: 'RFID Tags, Turnouts, TIN Zones & Track Circuits',
    items: ['RFID Tags', 'Points/Turnouts', 'TIN Zones', 'Track Circuits'],
    metricLabel: 'Track Anchors',
    computeCount: (c) =>
      c.filter((x) => ['rfid_tag', 'point', 'tin', 'track_circuit'].includes(x.category)).length,
  },
  {
    id: 'signals',
    stageNum: 'STAGE 03',
    title: 'Signals & Aspects',
    subtitle: 'Home, Starter, Distant, Calling-On, Auto & LSS Classification',
    items: ['Signal Grouping', 'Aspect Matrix', 'Direction Polarity', 'Overlap'],
    metricLabel: 'Classified Signals',
    computeCount: (c) => c.filter((x) => x.category === 'signal').length,
  },
  {
    id: 'routing',
    stageNum: 'STAGE 04',
    title: 'Routing & Tables 1–7',
    subtitle: 'Forward/Reverse Routes, Turnout Bridges & RDSO Validation',
    items: ['Control Table', 'Block & Shunting', 'Track Profile', 'TSR & TSL'],
    metricLabel: 'Table Rows Generated',
    computeCount: (_c, p) =>
      Object.values(p.tables).reduce((sum, rows) => sum + (Array.isArray(rows) ? rows.length : 0), 0),
  },
];

export function PrismPipeline3D({
  project,
  stages,
  activeStageIndex: controlledIndex,
  onSelectStage,
}: PrismPipeline3DProps) {
  const [internalIndex, setInternalIndex] = useState<number>(3);
  const [is3D, setIs3D] = useState<boolean>(true);
  const activeIdx = controlledIndex ?? internalIndex;

  const isRunning = project.extractionStatus === 'running';
  const isCompleted = project.extractionStatus === 'completed';

  const stageStatuses = useMemo(() => {
    const mapIdx = (idx: number): 'pending' | 'running' | 'completed' | 'error' => {
      if (project.extractionStatus === 'error') return 'error';
      if (isCompleted) return 'completed';
      if (!isRunning) return 'pending';
      const s = stages[idx] || stages[stages.length - 1];
      return s?.status || 'pending';
    };
    return [mapIdx(0), mapIdx(1), mapIdx(3), mapIdx(4)];
  }, [isCompleted, isRunning, project.extractionStatus, stages]);

  const handleSelect = (idx: number) => {
    setInternalIndex(idx);
    onSelectStage?.(idx);
  };

  const activePlane = PRISM_PLANES[activeIdx] || PRISM_PLANES[0];
  const activeCount = activePlane.computeCount(project.components, project);

  return (
    <div className="xt-glass-card rounded-2xl p-4 sm:p-5 overflow-hidden relative">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-cyan-500/12 border border-cyan-500/30 flex items-center justify-center text-[#07518a] shrink-0">
            <Layers className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold tracking-tight text-slate-900 flex flex-wrap items-center gap-2">
              Prism 4-Stage Deterministic Pipeline
              {isRunning && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-cyan-500/15 text-cyan-800 border border-cyan-500/30">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  COMPUTING
                </span>
              )}
            </h3>
            <p className="text-[11px] text-slate-600">
              Click any translucent stage slab to inspect how CAD entities transform into RDSO Tables 1–7.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/75 border border-slate-300/70 shrink-0">
          <button
            type="button"
            onClick={() => setIs3D(true)}
            className={`min-h-[32px] px-3 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-all cursor-pointer ${
              is3D
                ? 'bg-white text-[#07518a] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Box className="w-3.5 h-3.5" />
            3D Prism
          </button>
          <button
            type="button"
            onClick={() => setIs3D(false)}
            className={`min-h-[32px] px-3 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
              !is3D
                ? 'bg-white text-[#07518a] shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2D Flat
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
        {/* Interactive 3D Stacked Glass Planes */}
        <div className="lg:col-span-7 xt-perspective-1200 py-2">
          <div
            className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 transition-transform duration-500 ${
              is3D ? 'xt-preserve-3d' : ''
            }`}
          >
            {PRISM_PLANES.map((plane, idx) => {
              const count = plane.computeCount(project.components, project);
              const status = stageStatuses[idx];
              const isSelected = activeIdx === idx;

              return (
                <motion.button
                  key={plane.id}
                  type="button"
                  onClick={() => handleSelect(idx)}
                  initial={false}
                  animate={{
                    rotateX: is3D ? (isSelected ? 5 : 14) : 0,
                    rotateY: is3D ? (isSelected ? 0 : -8) : 0,
                    translateY: isSelected ? -5 : 0,
                    scale: isSelected ? 1.02 : 1,
                  }}
                  transition={{ type: 'spring', stiffness: 260, damping: 22 }}
                  className={`min-h-[92px] text-left rounded-xl p-3.5 border transition-colors relative overflow-hidden cursor-pointer ${
                    isSelected
                      ? 'bg-cyan-50/90 border-cyan-500 shadow-lg shadow-cyan-500/15'
                      : 'bg-white/85 border-slate-300/80 hover:border-cyan-500/50'
                  }`}
                >
                  {(isSelected || status === 'running') && (
                    <span className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-transparent via-cyan-500 to-transparent" />
                  )}

                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-[10px] font-mono font-bold tracking-wider text-[#07518a]">
                      {plane.stageNum}
                    </span>
                    {status === 'completed' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    ) : status === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 text-cyan-600 animate-spin shrink-0" />
                    ) : status === 'error' ? (
                      <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-slate-300" />
                    )}
                  </div>

                  <div className="text-xs font-bold text-slate-900 leading-snug mb-1">
                    {plane.title}
                  </div>

                  <div className="mt-2 pt-2 border-t border-slate-200/80 flex items-baseline justify-between">
                    <span className="text-[10px] text-slate-500">Extracted</span>
                    <span className="text-sm font-mono font-bold tabular-nums text-slate-900">
                      {count}
                    </span>
                  </div>
                </motion.button>
              );
            })}
          </div>
        </div>

        {/* Selected Stage Inspector Card */}
        <div className="lg:col-span-5 xt-solid-surface rounded-xl border border-slate-200 p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-cyan-500/12 text-[#07518a] border border-cyan-500/30">
              {activePlane.stageNum} LENS
            </span>
            <span className="text-xs font-mono font-semibold tabular-nums text-slate-700">
              {activeCount} {activePlane.metricLabel}
            </span>
          </div>
          <h4 className="text-sm font-bold text-slate-900">{activePlane.title}</h4>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            {activePlane.subtitle}
          </p>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {activePlane.items.map((item) => (
              <span
                key={item}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
              >
                <Sparkles className="w-2.5 h-2.5 text-cyan-600" />
                {item}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
