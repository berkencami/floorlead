import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['**/node_modules/', '**/out/', '**/dist/', '**/coverage/']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Platform differences belong in @floorlead/platform only (docs/DESIGN.md §10).
      'no-restricted-properties': [
        'error',
        { object: 'process', property: 'platform', message: 'Use @floorlead/platform instead.' },
      ],
    },
  },
  {
    files: ['packages/platform/**'],
    rules: { 'no-restricted-properties': 'off' },
  },
  {
    // CommonJS by design: the hook shim runs without a bundler or dependencies.
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['apps/desktop/src/renderer/**'],
    languageOptions: { globals: { ...globals.browser } },
  },
]);
