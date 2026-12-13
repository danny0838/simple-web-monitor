import js from "@eslint/js";
import {includeIgnoreFile} from "@eslint/compat";
import globals from "globals";
import stylistic from "@stylistic/eslint-plugin";

import path from "node:path";
import {fileURLToPath} from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const gitignorePath = path.resolve(__dirname, ".gitignore");

// ref: https://github.com/eslint-stylistic/eslint-stylistic/blob/main/packages/eslint-plugin/configs/customize.ts
const stylisticCustomized = stylistic.configs.customize({
  indent: 2,
  quoteProps: "consistent",
  semi: true,
  jsx: false,
});

export default [
  includeIgnoreFile(gitignorePath),
  {
    ignores: [
      "src/content/*",
      "src/snippet/*",
      "src/lib/**",
      "src/tests/lib/**",
    ],
  },
  {
    plugins: {
      ...stylisticCustomized.plugins,
    },
    rules: {
      // ref: https://eslint.org/docs/latest/rules/
      ...js.configs.recommended.rules,
      "curly": "error",
      "no-prototype-builtins": "warn",
      "no-redeclare": "warn",
      "no-unused-labels": "off",
      "no-unused-vars": "warn",

      // ref: https://eslint.style/rules
      ...stylisticCustomized.rules,
      "@stylistic/arrow-parens": "off",
      "@stylistic/brace-style": "off",
      "@stylistic/indent-binary-ops": "off",
      "@stylistic/list-style": ["error", {overrides: {"{}": {singleLine: {spacing: "never"}}}}],
      "@stylistic/max-statements-per-line": "off",
      "@stylistic/multiline-ternary": "off",
      "@stylistic/no-extra-semi": "error",
      "@stylistic/no-mixed-operators": "off",
      "@stylistic/no-multi-spaces": ["error", {ignoreEOLComments: true}],
      "@stylistic/no-multiple-empty-lines": ["error", {max: 2, maxBOF: 0, maxEOF: 0}],
      "@stylistic/operator-linebreak": "off",
      "@stylistic/padded-blocks": "off",
      "@stylistic/quotes": "off",
    },
  },
  {
    files: [
      "src/**",
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        browser: false,
      },
    },
  },
  {
    files: [
      "tools/**",
    ],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    files: [
      "test/**",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    files: [
      "test/**/*.test.mjs",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.mocha,
      },
    },
  },
  {
    files: [
      "src/tests/**",
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.mocha,
        $: 'readonly',
      },
    },
  },
];
