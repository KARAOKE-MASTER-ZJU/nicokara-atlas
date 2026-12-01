import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import vue from 'eslint-plugin-vue';
const runtimeRules = {
  // Input validators intentionally match control characters; storage fallbacks
  // intentionally tolerate browser permission/quota exceptions.
  'no-control-regex':'off',
  'no-empty':['error',{allowEmptyCatch:true}]
};
export default tseslint.config(
  {ignores:['dist/**','.tools/**','.cache/**','outputs/**','archives/**','src/app/**']},
  {extends:[js.configs.recommended,...tseslint.configs.recommended],files:['**/*.ts'],languageOptions:{ecmaVersion:2022,globals:globals.browser}},
  ...vue.configs['flat/essential'].map(config=>({...config,files:['src/frontend/**/*.vue']})),
  {files:['src/frontend/**/*.vue'],languageOptions:{globals:globals.browser,parserOptions:{parser:tseslint.parser,ecmaVersion:2022,sourceType:'module'}},rules:runtimeRules},
  // prelint rebuilds the classic script from every src/app fragment, so shared
  // globals are checked together. Legacy global entry points can be externally used.
  {...js.configs.recommended,files:['src/*.js'],languageOptions:{sourceType:'script',globals:globals.browser},rules:{...js.configs.recommended.rules,...runtimeRules,'no-unused-vars':'off'}},
  {...js.configs.recommended,files:['server/**/*.mjs','worker/**/*.{js,mjs}','scripts/**/*.mjs','shared/**/*.mjs','tests/**/*.mjs'],languageOptions:{globals:{...globals.node,...globals.worker,...globals.browser}},rules:{...js.configs.recommended.rules,...runtimeRules,'no-unused-vars':['error',{ignoreRestSiblings:true,argsIgnorePattern:'^_'}]}},
  // Playwright serializes evaluate callbacks into the classic browser scope.
  // These callbacks can write the browser's `page`, not the host's const page.
  {files:['scripts/verify/*.mjs','tests/browser/*.mjs'],rules:{'no-undef':'off','no-const-assign':'off'}}
);
