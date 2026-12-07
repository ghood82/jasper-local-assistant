import React from 'react';

interface TooltipProps {
  label: string;
  children: React.ReactNode;
  className?: string;
}

/** Lightweight hover/focus tooltip for plain-English "What's this?" copy. */
export const Tooltip: React.FC<TooltipProps> = ({ label, children, className = '' }) => (
  <span className={`group/tip relative inline-flex ${className}`}>
    {children}
    <span
      role="tooltip"
      className="jx jx-material pointer-events-none absolute bottom-full left-1/2 z-50 mb-1.5 w-max max-w-[240px] -translate-x-1/2 rounded-[8px] px-2.5 py-1.5 text-[12px] normal-case leading-snug tracking-normal opacity-0 transition-opacity duration-150 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100"
      style={{ boxShadow: 'var(--jx-shadow-float)' }}
    >
      {label}
    </span>
  </span>
);
