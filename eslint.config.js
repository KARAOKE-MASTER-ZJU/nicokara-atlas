import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
const runtimeRules = {
  // Input validators intentionally match control characters; storage fallbacks
  // intentionally tolerate browser permission/quota exceptions.
  'no-control-regex':'off',
  'no-empty':['error',{allowEmptyCatch:true}]
};
export default tseslint.config(
  {ignores:['dist/**','.tools/**','.cache/**','outputs/**','archives/**','src/app/**']},
  {extends:[js.configs.recommended,...tseslint.configs.recommended],files:['**/*.{ts,tsx}'],languageOptions:{ecmaVersion:2022,globals:globals.browser},plugins:{'react-hooks':reactHooks,'react-refresh':reactRefresh},rules:{...reactHooks.configs.recommended.rules,'react-refresh/only-export-components':['warn',{allowConstantExport:true}]}},
  // prelint rebuilds the classic script from every src/app fragment, so shared
  // globals are checked together. Legacy global entry points can be externally used.
  {...js.configs.recommended,files:['src/*.js'],languageOptions:{sourceType:'script',globals:globals.browser},rules:{...js.configs.recommended.rules,...runtimeRules,'no-unused-vars':'off'}},
  {...js.configs.recommended,files:['server/**/*.mjs','worker/**/*.{js,mjs}','scripts/build*.mjs','scripts/start.mjs','scripts/local-*.mjs','scripts/review-fixes.check.mjs','scripts/library-reliability.check.mjs'],languageOptions:{globals:{...globals.node,...globals.worker,...globals.browser}},rules:{...js.configs.recommended.rules,...runtimeRules,'no-unused-vars':['error',{ignoreRestSiblings:true}]}}
);
