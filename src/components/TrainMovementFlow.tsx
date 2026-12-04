import React, { useMemo, useState } from 'react';
import { TrainFront, Box } from 'lucide-react';
import { StationYardTopView } from './StationYardTopView';
import type { WorkspaceProject } from '../types/project';

interface TrainMovementFlowProps {
  project: WorkspaceProject;
  activeRouteHint?: string;
}

export function TrainMovementFlow({ project, activeRouteHint }: TrainMovementFlowProps) {
  const [is3DCorridor, setIs3DCorridor] = useState<boolean>(true);

  const routeSummary = useMemo(() => {
    const t1 = project.tables.table1_control || [];
    if (t1.length > 0) {
      const r = t1[0].cells;
      return `Control Route: ${r.entrySignal || r.sNo || 'Main Line'} → ${r.exitSignal || 'LSS'} · Table 1 (${t1.length} rows)`;
    }
    return activeRouteHint || 'Autonomous 15-Track Interlocking Yard (3 UP + 2 DN + 10 Loops)';
  }, [activeRouteHint, project.tables]);

  return (
    <div className="xt-glass-card rounded-2xl p-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-cyan-500/12 border border-cyan-500/30 flex items-center justify-center text-[#07518a] shrink-0">
            <TrainFront className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-slate-900">
              UP LINE &amp; DOWN LINE · Autonomous Yard Simulation
            </div>
            <p className="text-[11px] font-mono text-slate-500 truncate">{routeSummary}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setIs3DCorridor((v) => !v)}
          className={`min-h-[34px] px-3 py-1 rounded-xl text-[11px] font-semibold border flex items-center gap-1.5 transition-colors cursor-pointer ${
            is3DCorridor
              ? 'bg-cyan-500/12 text-[#07518a] border-cyan-500/40'
              : 'bg-white text-slate-700 border-slate-300'
          }`}
        >
          <Box className="w-3.5 h-3.5" />
          {is3DCorridor ? '3D View' : 'Top 2D'}
        </button>
      </div>

      <StationYardTopView
        showDnTrain={true}
        is3D={is3DCorridor}
        heightClass="h-[440px] sm:h-[520px] lg:h-[600px]"
      />
    </div>
  );
}
