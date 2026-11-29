import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['.wrangler/**', 'node_modules/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  { files: ['src/**/*.js'], languageOptions: { globals: globals.worker } },
  { files: ['public/**/*.js'], languageOptions: { globals: { ...globals.browser, ...globals.serviceworker } } },
  { files: ['scripts/**/*.mjs', 'test/**/*.js', '*.config.js'], languageOptions: { globals: globals.node } },
];
