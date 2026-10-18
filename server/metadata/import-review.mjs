import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const context=vm.createContext({window:{}});
vm.runInContext(readFileSync(new URL('../../src/app/imports/import-review.js',import.meta.url),'utf8'),context);
export const {append:appendImportedTrack,sourceTrack:findSourceTrack,resolve:resolveImportReview}=context.window.NicokaraImportReview;
