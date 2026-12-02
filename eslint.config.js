import js from "@eslint/js";
import prettierConfig from "eslint-config-prettier/flat";
import globals from "globals";
import tseslint from "typescript-eslint";
import vueEssential from "./apps/web/eslint-vue.mjs";
const vueFiles = ["apps/web/src/**/*.vue"];
const runtimeRules = {
  // Input validators intentionally match control characters; storage fallbacks
  // intentionally tolerate browser permission/quota exceptions.
  "no-control-regex": "off",
  "no-empty": ["error", { allowEmptyCatch: true }],
};
export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      ".tools/**",
      "**/.cache/**",
      "outputs/**",
      "archives/**",
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.ts"],
    languageOptions: { ecmaVersion: 2022, globals: globals.browser },
  },
  {
    files: [
      "apps/server/src/**/*.ts",
      "packages/shared/src/**/*.ts",
      "packages/bilibili/src/**/*.ts",
      "scripts/**/*.ts",
    ],
    languageOptions: { globals: globals.node },
    rules: {
      ...runtimeRules,
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
  ...vueEssential.map((config) => ({ ...config, files: vueFiles })),
  {
    files: vueFiles,
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        parser: tseslint.parser,
        ecmaVersion: 2022,
        sourceType: "module",
      },
    },
    rules: runtimeRules,
  },
  {
    ...js.configs.recommended,
    files: [
      "apps/web/**/*.mjs",
      "packages/bilibili/**/*.mjs",
      "apps/server/**/*.mjs",
      "scripts/**/*.mjs",
      "packages/shared/**/*.mjs",
      "tests/**/*.mjs",
    ],
    languageOptions: {
      globals: { ...globals.node, ...globals.worker, ...globals.browser },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...runtimeRules,
      "no-unused-vars": [
        "error",
        { ignoreRestSiblings: true, argsIgnorePattern: "^_" },
      ],
    },
  },
  prettierConfig,
);
