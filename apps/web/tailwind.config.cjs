const colors = require('./tailwind-colors.cjs')
module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors,
      spacing: Object.fromEntries(Array.from({ length: 161 }, (_, n) => [n, `${n * .25}rem`])),
      boxShadow: {
        '2xs': '0 1px rgb(0 0 0 / 0.05)',
        xs: '0 1px 2px 0 rgb(0 0 0 / 0.05)',
        sm: '0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)',
      },
      blur: { xs: '4px', sm: '8px' },
      borderRadius: { xs: '.125rem' },
      ringWidth: { DEFAULT: '1px' },
    },
  },
  plugins: [],
}
