import React from 'react';

export type ButtonVariant = 'primary' | 'ghost' | 'success' | 'danger';
export type ButtonSize = 'sm' | 'md';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

// Pill buttons built on the Apple-style --jx-* tokens (see index.css).
const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-[var(--jx-accent)] text-white hover:brightness-110',
  ghost: 'bg-[var(--jx-fill)] text-[color:var(--jx-label)] hover:bg-[var(--jx-fill-strong)]',
  success: 'bg-[var(--jx-green)] text-white hover:brightness-110',
  danger: 'bg-[var(--jx-fill)] text-[color:var(--jx-red)] hover:bg-[var(--jx-fill-strong)]',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'min-h-[28px] px-3 text-[12px]',
  md: 'min-h-[32px] px-3.5 text-[13px]',
};

export const Button: React.FC<ButtonProps> = ({
  variant = 'ghost',
  size = 'md',
  className = '',
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    className={`inline-flex items-center justify-center gap-1.5 rounded-full font-semibold transition duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100 ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
    style={{ fontFamily: 'var(--jx-font)' }}
    {...rest}
  />
);
