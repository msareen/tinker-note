/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './index.html',
    './src/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        // NOTE: the *-rgb vars are comma-separated ("109, 74, 235"), so the
        // legacy rgba(..., alpha) form is required here. `rgb(var(--x) / a)`
        // expands to invalid CSS with commas and silently renders transparent.
        accent: 'rgba(var(--accent-rgb), <alpha-value>)',
        danger: 'rgba(var(--danger-rgb), <alpha-value>)',
        warning: 'rgba(var(--warning-rgb), <alpha-value>)',
        success: 'rgba(var(--success-rgb), <alpha-value>)',
        muted: 'var(--muted)',
        highlight: 'var(--highlight)',
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      keyframes: {
        revalidate: {
          '0%':   { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(100%)' },
        },
      },
      animation: {
        revalidate: 'revalidate 1.2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
}
