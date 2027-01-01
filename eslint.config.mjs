import js from '@eslint/js'
import ts from '@typescript-eslint/parser'
import sonarjs from 'eslint-plugin-sonarjs'
import vue from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'
import rules from './eslint.rules.mjs'

const privateModule = '(^|[/@])(?:admin|studio)(?:[./]|$)'
const message = 'Public clients must not import admin or Studio modules.'

export default [
  {
    ignores: [
      'sdk/public/generated/**',
      'sdk/public/dist/**',
      'sdk/studio/generated/**',
      'sdk/studio/dist/**',
      '**/.venv/**',
      '**/.nuxt/**',
      '**/.output/**',
      '**/coverage/**',
    ],
  },
  js.configs.recommended,
  ...vue.configs['flat/essential'],
  {
    ...rules,
    plugins: { sonarjs },
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  {
    files: ['**/*.{ts,mts,cts,tsx}'],
    languageOptions: { parser: ts },
    rules: { 'no-undef': 'off' }, // TypeScript resolves type names.
  },
  {
    files: ['**/*.vue'],
    languageOptions: { parser: vueParser, parserOptions: { parser: ts } },
  },
  {
    files: ['**/{portal,public}/**/*.{vue,js,mjs,cjs,jsx,ts,mts,cts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ regex: privateModule, message }] },
      ],
      'no-restricted-syntax': [
        'error',
        ...[
          'ImportExpression > Literal',
          'CallExpression[callee.name="require"] > Literal',
        ].map((selector) => ({
          selector:
            selector +
            '[value=/' +
            privateModule.replaceAll('/', String.raw`\/`) +
            '/]',
          message,
        })),
      ],
    },
  },
]
