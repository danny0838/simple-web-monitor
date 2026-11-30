import js from '@eslint/js';
import globals from 'globals';

const extRules = {
  eqeqeq: 'error',
  'no-var': 'error',
  'prefer-const': 'error',
};

export default [
  {
    ignores: ['dist/**', 'node_modules/**'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        browser: 'readonly',
        chrome: 'readonly',
        importScripts: 'readonly',
        WM: 'readonly',
        I18N: 'readonly',
      },
    },
    rules: {
      ...extRules,
      // WM / I18N are defined here for use by other classic scripts
      'no-unused-vars': ['error', { varsIgnorePattern: '^(WM|I18N)$' }],
    },
  },
  {
    files: ['tools/**/*.js'],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      ...extRules,
      'no-unused-vars': 'error',
    },
  },
];
