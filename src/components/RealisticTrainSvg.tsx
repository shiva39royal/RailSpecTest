import React from 'react';

interface TopDownTrainSvgProps {
  direction?: 'forward' | 'reverse';
  accentColor?: string;
  className?: string;
  label?: string;
}

/**
 * Bird's-eye (Top View) Indian Railways KAVACH Electric Trainset:
 * Lead Aerodynamic Locomotive + 4 LHB Coaches + Trailing Guard/Power Car (6 units total),
 * complete with roof AC pods, pantograph, twin LED headlight beams, and red tail markers.
 */
export function TopDownTrainSvg({
  direction = 'forward',
  accentColor = '#0891b2',
  className = 'w-[340px] sm:w-[440px] h-auto',
  label,
}: TopDownTrainSvgProps) {
  const coaches = [0, 1, 2, 3];

  return (
    <svg
      viewBox="0 0 640 44"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={direction === 'reverse' ? { transform: 'scaleX(-1)' } : undefined}
      aria-label={label || 'Top-view KAVACH Multi-Coach Train'}
    >
      <defs>
        <linearGradient id="tdBeam" x1="598" y1="22" x2="640" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fde047" stopOpacity="0.7" />
          <stop offset="100%" stopColor="#fde047" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="tdCoachRoof" x1="0" y1="9" x2="0" y2="35" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#e2e8f0" />
          <stop offset="50%" stopColor="#f8fafc" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
        <linearGradient id="tdLocoRoof" x1="480" y1="9" x2="604" y2="35" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#07518a" />
          <stop offset="100%" stopColor={accentColor} />
        </linearGradient>
      </defs>

      {/* Soft rail shadow */}
      <rect x="8" y="11" width="596" height="25" rx="8" fill="#0f172a" fillOpacity="0.16" />

      {/* Headlight cone */}
      <polygon points="598,16 640,6 640,38 598,28" fill="url(#tdBeam)" />

      {/* Trailing End / Power Car (Rear) */}
      <g>
        <rect x="10" y="10" width="84" height="24" rx="5" fill="url(#tdCoachRoof)" stroke="#334155" strokeWidth="1.2" />
        <rect x="10" y="12" width="84" height="3" fill="#07518a" />
        <rect x="10" y="29" width="84" height="3" fill="#07518a" />
        <rect x="30" y="16" width="16" height="12" rx="2" fill="#cbd5e1" stroke="#94a3b8" strokeWidth="0.7" />
        <rect x="58" y="16" width="16" height="12" rx="2" fill="#cbd5e1" stroke="#94a3b8" strokeWidth="0.7" />
        {/* Red Tail Lamps */}
        <circle cx="11" cy="15" r="1.8" fill="#ef4444" />
        <circle cx="11" cy="29" r="1.8" fill="#ef4444" />
      </g>

      {/* 4 Intermediate LHB Passenger Coaches */}
      {coaches.map((idx) => {
        const x = 98 + idx * 96;
        return (
          <g key={idx}>
            {/* Vestibule Coupling */}
            <rect x={x - 4} y="15" width="4" height="14" fill="#475569" />
            {/* Coach Shell */}
            <rect x={x} y="10" width="92" height="24" rx="3" fill="url(#tdCoachRoof)" stroke="#334155" strokeWidth="1.2" />
            {/* Blue/Cyan Side Stripes seen from top edge */}
            <rect x={x} y="12" width="92" height="2.6" fill="#07518a" />
            <rect x={x} y="29.4" width="92" height="2.6" fill="#07518a" />
            <rect x={x} y="21" width="92" height="2" fill={accentColor} fillOpacity="0.45" />
            {/* Twin Roof AC Units */}
            <rect x={x + 14} y="16" width="18" height="12" rx="2" fill="#cbd5e1" stroke="#94a3b8" strokeWidth="0.7" />
            <rect x={x + 60} y="16" width="18" height="12" rx="2" fill="#cbd5e1" stroke="#94a3b8" strokeWidth="0.7" />
          </g>
        );
      })}

      {/* Coupling to Locomotive */}
      <rect x="478" y="15" width="5" height="14" fill="#475569" />

      {/* Lead Aerodynamic KAVACH Locomotive */}
      <path
        d="M483 10 H576 C590 10 600 15 602 22 C600 29 590 34 576 34 H483 V10 Z"
        fill="url(#tdLocoRoof)"
        stroke="#0f172a"
        strokeWidth="1.2"
      />
      {/* Cab Windshield */}
      <path
        d="M572 13 H583 C589 15 592 18 593 22 C592 26 589 29 583 31 H572 V13 Z"
        fill="#0f172a"
        stroke="#38bdf8"
        strokeWidth="0.8"
      />
      {/* Overhead Pantograph Diamond (Top View) */}
      <path
        d="M510 15 L522 22 L510 29 M532 15 L520 22 L532 29 M521 12 V32"
        stroke="#e2e8f0"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* KAVACH Roof Antenna */}
      <rect x="550" y="17" width="12" height="10" rx="2" fill="#22d3ee" stroke="#0f172a" strokeWidth="0.7" />
      {/* Twin LED Headlights */}
      <circle cx="598" cy="17" r="2" fill="#fef08a" />
      <circle cx="598" cy="27" r="2" fill="#fef08a" />
    </svg>
  );
}

interface RealisticTrainSvgProps {
  direction?: 'forward' | 'reverse';
  accentColor?: string;
  className?: string;
  showBeam?: boolean;
}

/**
 * Side-Profile Multi-Coach KAVACH Trainset SVG (3 Coaches + Aerodynamic Loco).
 */
export function RealisticTrainSvg({
  direction = 'forward',
  accentColor = '#0891b2',
  className = 'w-56 sm:w-72 h-auto',
  showBeam = true,
}: RealisticTrainSvgProps) {
  return (
    <svg
      viewBox="0 0 480 72"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={direction === 'reverse' ? { transform: 'scaleX(-1)' } : undefined}
      aria-label="KAVACH Multi-Coach Train Consist"
    >
      <defs>
        <linearGradient id="xtTrainBody" x1="0" y1="0" x2="480" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f8fafc" />
          <stop offset="70%" stopColor="#e2e8f0" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
        <linearGradient id="xtNoseAccent" x1="360" y1="18" x2="455" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#07518a" />
          <stop offset="100%" stopColor={accentColor} />
        </linearGradient>
        <linearGradient id="xtHeadlightBeam" x1="454" y1="45" x2="480" y2="45" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fde047" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#fde047" stopOpacity="0" />
        </linearGradient>
      </defs>

      <ellipse cx="232" cy="64" rx="218" ry="3.5" fill="#0f172a" fillOpacity="0.16" />
      {showBeam && <polygon points="454,42 480,33 480,57 454,49" fill="url(#xtHeadlightBeam)" />}

      {/* Coach 1 & Coach 2 */}
      {[8, 138].map((cx, cIdx) => (
        <g key={cx}>
          <rect x={cx} y="21" width="124" height="34" rx="4" fill="url(#xtTrainBody)" stroke="#334155" strokeWidth="1.4" />
          <rect x={cx} y="38" width="124" height="6" fill="#07518a" />
          <rect x={cx} y="44" width="124" height="2.2" fill={accentColor} />
          {[10, 28, 46, 64, 82, 100].map((wx) => (
            <rect key={wx} x={cx + wx} y="26" width="11" height="8" rx="1.5" fill="#1e293b" stroke="#64748b" strokeWidth="0.6" />
          ))}
          {cIdx === 0 && <circle cx={cx + 2} cy="48" r="2" fill="#ef4444" />}
          <rect x={cx + 124} y="25" width="6" height="27" fill="#475569" />
          {[cx + 18, cx + 34, cx + 90, cx + 106].map((w) => (
            <circle key={w} cx={w} cy="58" r="4.8" fill="#1e293b" stroke="#64748b" strokeWidth="1.2" />
          ))}
        </g>
      ))}

      {/* Pantograph */}
      <path d="M316 20 L326 10 L338 10 L330 20 M320 10 L344 10" stroke="#334155" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="316" y1="8" x2="348" y2="8" stroke="#07518a" strokeWidth="2.2" strokeLinecap="round" />

      {/* Lead Locomotive */}
      <path d="M268 21 H404 C426 21 445 32 456 46 C458 49 457 55 450 55 H268 V21 Z" fill="url(#xtTrainBody)" stroke="#334155" strokeWidth="1.4" />
      <path d="M268 38 H446 C450 41 453 44 455 46 L268 46 Z" fill="url(#xtNoseAccent)" />
      <path d="M406 24 H424 C434 27 441 32 445 37 H406 V24 Z" fill="#0f172a" stroke="#38bdf8" strokeWidth="0.8" />
      {[276, 294, 312, 330, 348, 366, 384].map((wx) => (
        <rect key={wx} x={wx} y="26" width="12" height="8" rx="1.5" fill="#1e293b" stroke="#64748b" strokeWidth="0.6" />
      ))}
      <rect x="388" y="17" width="16" height="4" rx="1.5" fill={accentColor} />
      <circle cx="452" cy="45.5" r="2.6" fill="#fef08a" stroke="#eab308" strokeWidth="0.8" />
      {[286, 302, 402, 418].map((w) => (
        <circle key={w} cx={w} cy="58" r="4.8" fill="#1e293b" stroke="#64748b" strokeWidth="1.2" />
      ))}
    </svg>
  );
}
