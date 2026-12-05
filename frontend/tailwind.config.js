/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        cp: {
          bg: 'rgb(var(--cp-bg) / <alpha-value>)',
          sidebar: 'rgb(var(--cp-sidebar) / <alpha-value>)',
          secondary: 'rgb(var(--cp-secondary) / <alpha-value>)',
          card: 'rgb(var(--cp-card) / <alpha-value>)',
          elevated: 'rgb(var(--cp-elevated) / <alpha-value>)',
          border: 'rgb(var(--cp-border) / <alpha-value>)',
          crimson: 'rgb(var(--cp-crimson) / <alpha-value>)',
          red: 'rgb(var(--cp-red) / <alpha-value>)',
          'deep-crimson': 'rgb(var(--cp-deep-crimson) / <alpha-value>)',
          text: 'rgb(var(--cp-text) / <alpha-value>)',
          'text-secondary': 'rgb(var(--cp-text-secondary) / <alpha-value>)',
          healthy: 'rgb(var(--cp-healthy) / <alpha-value>)',
          warning: 'rgb(var(--cp-warning) / <alpha-value>)',
          critical: 'rgb(var(--cp-critical) / <alpha-value>)',
        }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
      animation: {
        'pulse-slow': 'pulse 3s ease-in-out infinite',
        'heartbeat': 'heartbeat 1.5s ease-in-out infinite',
        'fade-in': 'fadeIn 0.3s ease-out',
        'slide-in': 'slideIn 0.3s ease-out',
        'slide-up': 'slideUp 0.3s ease-out',
      },
      keyframes: {
        heartbeat: {
          '0%, 100%': { transform: 'scale(1)' },
          '14%': { transform: 'scale(1.1)' },
          '28%': { transform: 'scale(1)' },
          '42%': { transform: 'scale(1.1)' },
          '70%': { transform: 'scale(1)' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideIn: {
          '0%': { transform: 'translateX(-10px)', opacity: '0' },
          '100%': { transform: 'translateX(0)', opacity: '1' },
        },
        slideUp: {
          '0%': { transform: 'translateY(10px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
      },
    },
  },
  plugins: [],
}

