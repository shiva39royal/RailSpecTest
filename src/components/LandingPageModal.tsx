import React, { useState, useEffect } from 'react';
import {
  X,
  CheckCircle2,
  AlertTriangle,
  Play,
  ExternalLink,
  Layers,
  ShieldCheck,
  TrainFront,
} from 'lucide-react';

interface LandingPageModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenShowcase?: () => void;
}

export const LandingPageModal: React.FC<LandingPageModalProps> = ({
  isOpen,
  onClose,
  onOpenShowcase,
}) => {
  const [dontShowAgain, setDontShowAgain] = useState<boolean>(() => {
    return localStorage.getItem('xtractor_hide_landing_v1') === 'true';
  });

  const [backendHealth, setBackendHealth] = useState<'checking' | 'healthy' | 'offline'>('checking');
  const [pythonStatus, setPythonStatus] = useState<string>('Checking...');

  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/projects')
      .then((res) => {
        if (res.ok) {
          setBackendHealth('healthy');
          setPythonStatus('PyMuPDF & OCR Engine Active');
        } else {
          setBackendHealth('offline');
          setPythonStatus('Backend responded with error');
        }
      })
      .catch(() => {
        setBackendHealth('offline');
        setPythonStatus('Running in standalone / offline mode');
      });
  }, [isOpen]);

  const handleClose = () => {
    if (dontShowAgain) {
      localStorage.setItem('xtractor_hide_landing_v1', 'true');
    } else {
      localStorage.removeItem('xtractor_hide_landing_v1');
    }
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 w-screen h-screen bg-[#f1f5f9] flex flex-col overflow-hidden text-slate-900 xt-rail-grid"
      role="dialog"
      aria-modal="true"
    >
      {/* Daylight Frosted-Glass Header */}
      <div className="flex items-center justify-between px-4 sm:px-8 py-3.5 border-b xt-glass-shell shrink-0 gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-[#07518a] to-cyan-500 p-0.5 shadow-md flex items-center justify-center shrink-0">
            <img src="/assets/icon.png" alt="X-Tractor Icon" className="w-full h-full object-contain rounded-lg" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xl sm:text-2xl font-black tracking-tight text-slate-900">
                <span className="text-[#07518a]">X</span>-Tractor
              </span>
              <span className="px-2.5 py-0.5 text-[11px] font-mono font-semibold bg-cyan-500/12 text-[#07518a] border border-cyan-500/30 rounded-full whitespace-nowrap">
                RDSO/SPN/196/2020 v4.0 Amdt-6
              </span>
            </div>
            <p className="text-xs text-slate-600 truncate">
              Indian Railways KAVACH Table of Control (TOC) Extraction Studio · Brihaspathi Rail
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white border border-slate-200 shadow-2xs">
            <img src="/assets/brihaspathi_logo.png" alt="Brihaspathi Rail" className="h-5 w-auto object-contain" />
            <span className="text-[11px] font-bold text-[#07518a] tracking-tight">Brihaspathi Rail</span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[38px] min-w-[38px] p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer flex items-center justify-center"
            title="Close Welcome Screen"
            aria-label="Close Welcome Screen"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Centered Stage */}
      <div className="flex-1 flex flex-col items-center justify-center p-4 sm:p-8 gap-5 overflow-y-auto">
        <div className="relative w-full max-w-5xl rounded-2xl overflow-hidden border border-cyan-500/30 shadow-xl bg-slate-950 flex items-center justify-center">
          <img
            src="/assets/banner.gif"
            alt="X-Tractor High-Tech Rail Signalling Banner"
            className="w-full h-auto max-h-[46vh] object-contain mx-auto"
          />
          <div className="absolute top-3 right-3 flex items-center gap-2 bg-white/90 backdrop-blur-md border border-slate-200 px-3 py-1 rounded-full text-xs font-semibold text-[#07518a] shadow-sm">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Brihaspathi Rail Studio Live
          </div>
        </div>

        {/* 3 Highlight Capability Pills */}
        <div className="w-full max-w-5xl grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="xt-glass-card rounded-xl p-3.5 flex items-start gap-3">
            <Layers className="w-4 h-4 text-[#07518a] shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-slate-900">4-Stage Prism Pipeline</div>
              <p className="text-[11px] text-slate-600 mt-0.5">Structure → Anchors → Signals → Routing &amp; Tables 1–7</p>
            </div>
          </div>
          <div className="xt-glass-card rounded-xl p-3.5 flex items-start gap-3">
            <TrainFront className="w-4 h-4 text-cyan-600 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-slate-900">Lumen Split &amp; 3D Train Flow</div>
              <p className="text-[11px] text-slate-600 mt-0.5">Cross-probe DWG/DXF/PDF layouts with live route movement</p>
            </div>
          </div>
          <div className="xt-glass-card rounded-xl p-3.5 flex items-start gap-3">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-slate-900">Quartz Audit Traceability</div>
              <p className="text-[11px] text-slate-600 mt-0.5">Original vs. manual overrides, suggested fixes &amp; revision logs</p>
            </div>
          </div>
        </div>

        {/* System & Runtime Health Status Bar */}
        <div className="w-full max-w-5xl px-4 py-3 xt-glass-card rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            {backendHealth === 'healthy' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <span className="text-slate-600">
              System Status: <span className="text-slate-900 font-semibold">{pythonStatus}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-slate-600 text-[11px]">
            <span>Desktop App: <strong className="text-slate-900">X-Tractor</strong></span>
            <span>Spec: <strong className="text-slate-900">RDSO/SPN/196/2020</strong></span>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-8 py-3.5 border-t xt-glass-shell shrink-0">
        <label className="flex items-center gap-2.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer select-none min-h-[36px]">
          <input
            type="checkbox"
            checked={dontShowAgain}
            onChange={(e) => setDontShowAgain(e.target.checked)}
            className="w-4 h-4 rounded border-slate-300 bg-white text-[#07518a] focus:ring-cyan-500 cursor-pointer"
          />
          Don&apos;t show this welcome screen automatically on startup
        </label>
        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto justify-end">
          {onOpenShowcase && (
            <button
              type="button"
              onClick={onOpenShowcase}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <span>Product Website</span>
              <ExternalLink className="w-3.5 h-3.5 text-[#07518a]" />
            </button>
          )}
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[40px] px-6 py-2 rounded-xl bg-gradient-to-r from-[#07518a] to-cyan-600 hover:brightness-110 text-white font-semibold text-sm flex items-center gap-2 shadow-md transition-all cursor-pointer"
          >
            <span>Enter Studio</span>
            <Play className="w-4 h-4 fill-current" />
          </button>
        </div>
      </div>
    </div>
  );
};
