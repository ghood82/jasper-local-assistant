/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './App.tsx', './components/**/*.{ts,tsx}', './hooks/**/*.{ts,tsx}', './utils/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        mono: ['"JetBrains Mono"', 'monospace'],
        hud: ['"Rajdhani"', 'sans-serif'],
      },
      colors: {
        cyan: {
          400: '#22d3ee',
          500: '#06b6d4',
          900: '#164e63',
        },
        slate: {
          950: '#020617',
        },
        jasper: {
          primary: '#22d3ee',
          'primary-deep': '#0891b2',
          success: '#34d399',
          warning: '#fcd34d',
          danger: '#f87171',
          surface: '#020617',
          raised: 'rgba(15, 23, 42, 0.8)',
          line: 'rgba(165, 243, 252, 0.15)',
          text: '#f1f5f9',
          dim: '#94a3b8',
        },
      },
      animation: {
        'pulse-fast': 'pulse 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        glow: 'glow 2s ease-in-out infinite alternate',
      },
      keyframes: {
        glow: {
          '0%': { boxShadow: '0 0 10px #22d3ee' },
          '100%': { boxShadow: '0 0 20px #06b6d4, 0 0 10px #22d3ee' },
        },
      },
    },
  },
  plugins: [],
};
