import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,cpSync,existsSync,globSync,renameSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {publicRuntimeConfigPath,runtimeConfig} from '../dev/runtime-config.ts';

const [target,...extra]=process.argv.slice(2);
if(extra.length||!target||!path.resolve(target).startsWith(path.resolve('outputs')+path.sep))throw new Error('Package expects one destination within outputs');
if(existsSync(target))throw new Error('Package destination must be new to avoid stale release files');
const runtimePath=path.join('dist',publicRuntimeConfigPath);
if(!existsSync(runtimePath)||!existsSync('dist/index.html'))throw new Error('Run pnpm run build before packaging the ECS frontend');
if(!existsSync('server/dist/main.js'))throw new Error('Run pnpm run build before packaging the ECS server');
mkdirSync('outputs',{recursive:true});
const scratch=mkdtempSync(path.join('outputs','.ecs-deps-'));
try {
  // Keep the project install isolated. The release uses a physical, hoisted
  // tree so an archive built on Windows does not retain NTFS junctions.
  const deps=path.posix.join('outputs',path.basename(scratch),'deps');
  const args=['pm','--filter=@atlas/server','deploy','--prod','--offline','--config.node-linker=hoisted',deps];
  // The command line on Windows contains only fixed flags and our scratch name.
  const built=process.platform==='win32'
    ? spawnSync('cmd.exe',['/d','/c','pnpm '+args.join(' ')],{stdio:'inherit'})
    : spawnSync('pnpm',args,{stdio:'inherit'});
  if(built.error)throw built.error;
  if(built.status!==0)throw new Error('ECS dependency packaging failed. Run pnpm install --frozen-lockfile before packaging.');
  const release=path.join(scratch,'release');
  mkdirSync(release);
  const modules=path.join(release,'node_modules');
  cpSync(path.join(deps,'node_modules'),modules,{recursive:true,verbatimSymlinks:true});
  // Keep runtime modules, not bin shims (including transitive ones) or install state.
  const nestedBins=globSync('**/node_modules/.bin',{cwd:modules});
  for(const entry of ['.bin',...nestedBins,'.modules.yaml','.pnpm','.pnpm-workspace-state-v1.json']){
    rmSync(path.join(modules,entry),{recursive:true,force:true});
  }
  cpSync('dist',path.join(release,'dist'),{recursive:true});
  cpSync('server/dist',path.join(release,'server/dist'),{recursive:true});
  const runtimeFiles=JSON.parse(readFileSync('config/runtime-files.json','utf8'));
  for(const file of runtimeFiles){
    if(path.isAbsolute(file)||file.split(/[\\/]/).includes('..'))throw new Error('Invalid runtime file: '+file);
    const destination=path.join(release,file);
    mkdirSync(path.dirname(destination),{recursive:true});
    cpSync(file,destination);
  }
  writeFileSync(path.join(release,runtimePath),JSON.stringify(runtimeConfig('ecs'))+'\n');
  const server=JSON.parse(readFileSync('server/package.json','utf8'));
  const dependencies=Object.fromEntries(Object.entries(server.dependencies).filter(([,version])=>!version.startsWith('workspace:')));
  writeFileSync(path.join(release,'package.json'),JSON.stringify({name:'nicokara-atlas-ecs',version:server.version,private:true,type:'module',dependencies},null,2));
  mkdirSync(path.dirname(target),{recursive:true});
  renameSync(release,target);
  console.log(JSON.stringify({target}));
} finally {
  rmSync(scratch,{recursive:true,force:true});
}
