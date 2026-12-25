/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        wa: {
          green: '#00a884',
          dark: '#075e54',
          teal: '#128c7e',
          bg: '#efeae2',
          out: '#d9fdd3',
          panel: '#f0f2f5',
        },
        dlv: {
          navy: '#0f172a',
          accent: '#f97316',
          indigo: '#4f46e5',
        },
      },
    },
  },
  plugins: [],
};
