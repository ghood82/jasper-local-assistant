import React from 'react';

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Kept for compatibility; renders a slightly stronger shadow instead of a neon glow. */
  glow?: boolean;
}

export const Card: React.FC<CardProps> = ({ glow = false, className = '', style, ...rest }) => (
  <div
    className={`jx jx-card p-5 ${className}`}
    style={glow ? { boxShadow: 'var(--jx-shadow-float)', ...style } : style}
    {...rest}
  />
);
