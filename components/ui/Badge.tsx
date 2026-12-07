import React from 'react';

export type BadgeStatus = 'ready' | 'attention' | 'off' | 'error';

interface BadgeProps {
  status: BadgeStatus;
  children: React.ReactNode;
  className?: string;
}

// Quiet macOS-style status chip: tinted capsule with a colored dot, sentence case.
const statusTone: Record<BadgeStatus, string | null> = {
  ready: 'var(--jx-green)',
  attention: 'var(--jx-orange)',
  off: null,
  error: 'var(--jx-red)',
};

export const Badge: React.FC<BadgeProps> = ({ status, children, className = '' }) => {
  const tone = statusTone[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium leading-none ${className}`}
      style={{
        fontFamily: 'var(--jx-font)',
        background: tone ? `color-mix(in srgb, ${tone} 14%, transparent)` : 'var(--jx-fill)',
        color: tone ? 'var(--jx-label)' : 'var(--jx-label-secondary)',
      }}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tone || 'var(--jx-label-tertiary)' }} aria-hidden="true" />
      {children}
    </span>
  );
};
