/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {           // legacy names, re-valued (existing usages pick these up)
          dark:   '#0a0b0d',
          panel:  '#141518',
          border: '#232529',
          muted:  '#0d0e11',
        },
        ink: {
          bg:      '#0a0b0d',
          surface: '#141518',
          raised:  '#17181c',
          text:    '#ececee',
          muted:   '#84878e',
        },
        accent: {
          DEFAULT: '#5d69dd',
          light:   '#707ceb',
        },
        severity: {
          crit: '#ff6369',
          warn: '#f0b150',
          ok:   '#3dd68c',
          idle: '#84878e',
        },
      }
    }
  },
  plugins: []
}
