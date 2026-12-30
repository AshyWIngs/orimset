// Extend the Nuxt flat config with the Vue and SonarJS plugins registered.
export default {
  name: 'orimset/web',
  files: ['**/*.{vue,js,mjs,cjs,jsx,ts,mts,cts,tsx}'],
  rules: {
    'no-await-in-loop': 'error',
    'vue/multi-word-component-names': 'error',
    complexity: ['error', 15],
    'max-depth': ['error', 4],
    'sonarjs/cognitive-complexity': ['error', 15],
    'max-lines-per-function': [
      'error',
      { max: 80, skipBlankLines: true, skipComments: true },
    ],
    'max-statements': ['error', 50],
    'max-lines': ['error', 700],
  },
}
