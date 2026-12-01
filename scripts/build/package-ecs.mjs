import {mkdirSync,readFileSync,writeFileSync,cpSync,existsSync} from 'node:fs';
import path from 'node:path';
import {stampDirectAssets} from './direct-assets.mjs';
import {copyRuntimeDependencies} from './copy-runtime-dependencies.mjs';
import {publicRuntimeConfigPath, runtimeConfig, vuePreviewDist} from '../dev/vue-preview-config.ts';
const [target, mode] = process.argv.slice(2);
if (mode && mode !== '--vue-preview') throw new Error('Unknown ECS frontend mode');
const vuePreview = mode === '--vue-preview';
if(!target||!path.resolve(target).startsWith(path.resolve('outputs')+path.sep))throw new Error('Package destination must be within outputs');
if(existsSync(target))throw new Error('Package destination must be new to avoid stale release files');
mkdirSync(target,{recursive:true});
cpSync(vuePreview ? vuePreviewDist : 'dist',path.join(target,'dist'),{recursive:true});
const runtimeFiles=JSON.parse(readFileSync('config/runtime-files.json','utf8'));
for(const file of runtimeFiles){
  if(path.isAbsolute(file)||file.split(/[\\/]/).includes('..'))throw new Error('Invalid runtime file: '+file);
  const destination=path.join(target,file);mkdirSync(path.dirname(destination),{recursive:true});cpSync(file,destination);
}
if (vuePreview) {
  writeFileSync(path.join(target,'dist',publicRuntimeConfigPath), JSON.stringify(runtimeConfig('ecs'))+'\n');
} else {
  cpSync('server/cloud-config.ecs.js',path.join(target,'dist/src/cloud-config.js'));
  stampDirectAssets(path.join(target,'dist'));
}
const rootPackage=JSON.parse(readFileSync('package.json','utf8'));
const dependencies={pg:rootPackage.dependencies.pg,bcryptjs:rootPackage.dependencies.bcryptjs,parse5:rootPackage.dependencies.parse5,'@neteasecloudmusicapienhanced/api':rootPackage.dependencies['@neteasecloudmusicapienhanced/api']};
writeFileSync(path.join(target,'package.json'),JSON.stringify({name:'nicokara-atlas-ecs',version:rootPackage.version,private:true,type:'module',dependencies},null,2));
const packages=copyRuntimeDependencies({projectRoot:process.cwd(),target,dependencies:Object.keys(dependencies)});
console.log(JSON.stringify({target,packages}));
