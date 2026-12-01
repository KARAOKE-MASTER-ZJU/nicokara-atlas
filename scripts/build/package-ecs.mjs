import {mkdirSync,readFileSync,writeFileSync,cpSync,existsSync} from 'node:fs';
import path from 'node:path';
import {copyRuntimeDependencies} from './copy-runtime-dependencies.mjs';
import {publicRuntimeConfigPath,runtimeConfig} from '../dev/runtime-config.ts';

const [target,...extra]=process.argv.slice(2);
if(extra.length||!target||!path.resolve(target).startsWith(path.resolve('outputs')+path.sep))throw new Error('Package expects one destination within outputs');
if(existsSync(target))throw new Error('Package destination must be new to avoid stale release files');
const runtimePath=path.join('dist',publicRuntimeConfigPath);
if(!existsSync(runtimePath)||!existsSync('dist/index.html'))throw new Error('Run npm run build before packaging the ECS frontend');
mkdirSync(target,{recursive:true});
cpSync('dist',path.join(target,'dist'),{recursive:true});
const runtimeFiles=JSON.parse(readFileSync('config/runtime-files.json','utf8'));
for(const file of runtimeFiles){
  if(path.isAbsolute(file)||file.split(/[\\/]/).includes('..'))throw new Error('Invalid runtime file: '+file);
  const destination=path.join(target,file);
  mkdirSync(path.dirname(destination),{recursive:true});
  cpSync(file,destination);
}
writeFileSync(path.join(target,runtimePath),JSON.stringify(runtimeConfig('ecs'))+'\n');
const rootPackage=JSON.parse(readFileSync('package.json','utf8'));
const dependencies={pg:rootPackage.dependencies.pg,bcryptjs:rootPackage.dependencies.bcryptjs,parse5:rootPackage.dependencies.parse5,'@neteasecloudmusicapienhanced/api':rootPackage.dependencies['@neteasecloudmusicapienhanced/api']};
writeFileSync(path.join(target,'package.json'),JSON.stringify({name:'nicokara-atlas-ecs',version:rootPackage.version,private:true,type:'module',dependencies},null,2));
const packages=copyRuntimeDependencies({projectRoot:process.cwd(),target,dependencies:Object.keys(dependencies)});
console.log(JSON.stringify({target,packages}));
