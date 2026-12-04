import React, { useEffect, useState } from 'react';
import { motion, useScroll, useSpring } from 'motion/react';
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Menu,
  Play,
  Route,
  X,
} from 'lucide-react';
import { StationYardTopView } from './StationYardTopView';
import { WindingTrainJourney } from './WindingTrainJourney';

export function MarketingWebsite() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const { scrollYProgress } = useScroll();
  const smoothProgress = useSpring(scrollYProgress, { stiffness: 140, damping: 24 });
  const [chainageKm, setChainageKm] = useState<string>('00+00');

  useEffect(() => {
    const unsub = scrollYProgress.on('change', (v) => {
      const meters = Math.round(v * 12450);
      const km = Math.floor(meters / 1000)
        .toString()
        .padStart(2, '0');
      const m = Math.floor((meters % 1000) / 10)
        .toString()
        .padStart(2, '0');
      setChainageKm(`${km}+${m}`);
    });
    return () => unsub();
  }, [scrollYProgress]);

  const handleReturnToApp = () => {
    if (window.opener && !window.opener.closed) {
      window.opener.focus();
      window.close();
      return;
    }
    window.location.href = window.location.origin;
  };

  const scrollToId = (id: string) => {
    setMobileNavOpen(false);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen xt-day-aurora text-slate-900 selection:bg-cyan-500/20 overflow-x-hidden relative">
      {/* Ambient Animated Daylight Flows & Telemetry Conduits Behind Glass */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0" aria-hidden="true">
        <div className="animate-aurora-slow absolute -top-24 -left-24 w-[520px] h-[520px] rounded-full bg-cyan-400/18 blur-[95px]" />
        <div className="animate-aurora-slow absolute top-[35%] -right-28 w-[560px] h-[560px] rounded-full bg-[#07518a]/14 blur-[110px]" />
        <div className="animate-aurora-slow absolute bottom-0 left-[25%] w-[480px] h-[480px] rounded-full bg-emerald-400/12 blur-[100px]" />

        <svg viewBox="0 0 1440 1600" className="w-full h-full opacity-55" preserveAspectRatio="none">
          <path
            d="M -60 180 C 320 120, 520 340, 920 260 C 1200 200, 1340 360, 1520 310"
            fill="none"
            stroke="#0891b2"
            strokeOpacity="0.22"
            strokeWidth="2"
            className="animate-rail-flow"
          />
          <path
            d="M -80 760 C 280 680, 620 880, 1020 790 C 1260 735, 1380 860, 1520 810"
            fill="none"
            stroke="#07518a"
            strokeOpacity="0.2"
            strokeWidth="2"
            className="animate-rail-flow"
          />
          <path
            d="M -60 1260 C 360 1180, 680 1380, 1080 1280 C 1280 1230, 1390 1320, 1520 1290"
            fill="none"
            stroke="#10b981"
            strokeOpacity="0.18"
            strokeWidth="2"
            className="animate-rail-flow"
          />
        </svg>
      </div>

      {/* Sticky Daylight Frosted-Glass Navbar */}
      <header className="sticky top-0 z-50 xt-glass-shell border-b relative">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-[#07518a] to-cyan-500 p-0.5 shadow-md flex items-center justify-center shrink-0">
              <img src="/assets/icon.png" alt="X-Tractor" className="w-full h-full object-contain rounded-lg" />
            </div>
            <div className="flex flex-col leading-none min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-lg sm:text-xl font-black tracking-tight text-slate-900">
                  <span className="text-[#07518a]">X</span>-Tractor
                </span>
                <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md bg-[#07518a]/10 text-[#07518a] border border-[#07518a]/20 text-[10px] font-mono font-bold whitespace-nowrap">
                  BY BRIHASPATHI RAIL
                </span>
              </div>
              <span className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                Ch {chainageKm} · KAVACH TOC Studio
              </span>
            </div>
          </div>

          <nav className="hidden lg:flex items-center gap-1 text-xs font-semibold text-slate-600">
            <button
              type="button"
              onClick={() => scrollToId('yard-hero')}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg hover:bg-slate-200/60 hover:text-[#07518a] transition-colors cursor-pointer whitespace-nowrap"
            >
              Multi-Loop Yard
            </button>
            <button
              type="button"
              onClick={() => scrollToId('winding-journey')}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg hover:bg-slate-200/60 hover:text-[#07518a] transition-colors cursor-pointer whitespace-nowrap"
            >
              6-Checkpoint Track
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleReturnToApp}
              className="hidden sm:inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-[#07518a] to-cyan-600 hover:brightness-110 shadow-md transition-all cursor-pointer whitespace-nowrap"
            >
              <span>Open Studio</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              className="lg:hidden min-h-[40px] min-w-[40px] p-2 rounded-xl border border-slate-300 bg-white/85 text-slate-700 hover:text-[#07518a] flex items-center justify-center cursor-pointer"
              aria-label="Toggle Menu"
            >
              {mobileNavOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {mobileNavOpen && (
          <div className="lg:hidden px-4 py-3 border-t border-slate-200 bg-white/95 backdrop-blur-md space-y-1.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => scrollToId('yard-hero')}
              className="min-h-[42px] w-full text-left px-3 py-2 rounded-lg text-slate-700 hover:bg-slate-100 hover:text-[#07518a] flex items-center justify-between cursor-pointer"
            >
              <span>Multi-Loop Yard</span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
            </button>
            <button
              type="button"
              onClick={() => scrollToId('winding-journey')}
              className="min-h-[42px] w-full text-left px-3 py-2 rounded-lg text-slate-700 hover:bg-slate-100 hover:text-[#07518a] flex items-center justify-between cursor-pointer"
            >
              <span>6-Checkpoint Track</span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
            </button>
            <button
              type="button"
              onClick={handleReturnToApp}
              className="min-h-[44px] w-full mt-2 py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#07518a] to-cyan-600 text-white font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Open X-Tractor Studio</span>
              <ArrowUpRight className="w-4 h-4" />
            </button>
          </div>
        )}

        <motion.div
          style={{ scaleX: smoothProgress, transformOrigin: '0%' }}
          className="h-[2.5px] bg-gradient-to-r from-[#07518a] via-cyan-500 to-emerald-500"
        />
      </header>

      {/* ===================================================================== */}
      {/* SECTION 1: HERO + 15-TRACK AUTONOMOUS MULTI-LOOP STATION YARD         */}
      {/* ===================================================================== */}
      <section id="yard-hero" className="relative overflow-hidden pt-8 pb-12 sm:pt-12 sm:pb-16 z-10">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 relative">
          <div className="flex flex-col items-center text-center max-w-3xl mx-auto">
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full xt-glass-card text-xs font-medium mb-4"
            >
              <img src="/assets/brihaspathi_logo.png" alt="Brihaspathi Rail" className="h-4 w-auto rounded-xs bg-white px-1 py-0.5" />
              <span className="font-bold text-[#07518a]">Brihaspathi Rail</span>
              <span className="text-slate-400">·</span>
              <span className="font-mono text-[11px] text-slate-600">KAVACH TOC Automation</span>
            </motion.div>

            <h1 className="text-3xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight leading-[1.08] text-slate-900">
              Station Layout to{' '}
              <span className="bg-gradient-to-r from-[#07518a] via-cyan-600 to-emerald-600 bg-clip-text text-transparent">
                KAVACH TOC
              </span>
              . Automated.
            </h1>

            <p className="mt-3 text-sm sm:text-base text-slate-600 max-w-xl">
              Autonomous 15-track Electronic Interlocking visualization with 3 UP lines, 2 DOWN lines, and 10 interconnected loop lines.
            </p>

            <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => scrollToId('winding-journey')}
                className="min-h-[44px] px-6 py-3 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-[#07518a] to-cyan-600 hover:brightness-110 shadow-lg flex items-center justify-center gap-2 cursor-pointer"
              >
                <Play className="w-4 h-4 fill-current shrink-0" />
                <span>Scroll 6-Checkpoint Track</span>
              </button>
              <button
                type="button"
                onClick={handleReturnToApp}
                className="min-h-[44px] px-5 py-3 rounded-xl text-sm font-semibold xt-glass-card hover:border-cyan-500/60 flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Open Studio</span>
                <ArrowUpRight className="w-4 h-4 text-[#07518a] shrink-0" />
              </button>
            </div>
          </div>

          {/* 15-Track Autonomous Station Yard (ZERO User Control Buttons) */}
          <div className="mt-8 sm:mt-10 xt-glass-card rounded-3xl p-3 sm:p-5 border border-cyan-500/30">
            <div className="flex items-center justify-between gap-2 mb-3 px-1">
              <div className="flex items-center gap-2 text-xs font-mono font-bold text-[#07518a]">
                <Route className="w-4 h-4 text-cyan-600" />
                UP LINE &amp; DOWN LINE · AUTONOMOUS 15-TRACK INTERLOCKING
              </div>
            </div>

            <StationYardTopView
              showDnTrain={true}
              is3D={true}
              heightClass="h-[500px] sm:h-[620px] lg:h-[720px]"
            />
          </div>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* SECTION 2: SCROLL-DRIVEN 6-CHECKPOINT TOP-TO-BOTTOM TRACK             */}
      {/* ===================================================================== */}
      <section id="winding-journey" className="py-10 sm:py-16 border-t border-white/60 bg-white/35 backdrop-blur-xs relative z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-8">
            <span className="text-xs font-mono font-bold tracking-wider text-[#07518a] uppercase">
              Interactive Scroll Track
            </span>
            <h2 className="text-2xl sm:text-4xl font-extrabold tracking-tight mt-1 text-slate-900">
              Upload → Process → Verification → Extraction → Validation → Print
            </h2>
          </div>

          <WindingTrainJourney />
        </div>
      </section>

      {/* ===================================================================== */}
      {/* SECTION 3: BRIHASPATHI RAIL LAUNCH CTA & FOOTER                       */}
      {/* ===================================================================== */}
      <section className="py-12 sm:py-16 border-t border-white/60 relative z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="rounded-3xl p-6 sm:p-10 bg-gradient-to-br from-[#063f6b] via-[#07518a] to-cyan-600 text-white shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 text-xs font-mono mb-2">
                <CheckCircle2 className="w-3.5 h-3.5" /> BRIHASPATHI RAIL
              </div>
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                Launch X-Tractor Studio
              </h2>
            </div>
            <button
              type="button"
              onClick={handleReturnToApp}
              className="min-h-[46px] w-full md:w-auto px-6 py-3 rounded-xl bg-white text-[#07518a] hover:bg-cyan-50 font-bold text-sm flex items-center justify-center gap-2 shadow-lg shrink-0 cursor-pointer"
            >
              <span>Return to X-Tractor</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <footer className="mt-10 pt-6 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
            <div className="flex items-center gap-3">
              <img src="/assets/brihaspathi_logo.png" alt="Brihaspathi Rail" className="h-7 w-auto bg-white rounded-md p-1 border border-slate-200" />
              <div>
                <div className="font-bold text-slate-900">Brihaspathi Rail</div>
                <div>Developer of X-Tractor</div>
              </div>
            </div>
            <div className="font-mono text-[11px]">
              © {new Date().getFullYear()} Brihaspathi Rail
            </div>
          </footer>
        </div>
      </section>
    </div>
  );
}
