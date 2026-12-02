import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../',import.meta.url));
const nodeModules=join(root,'node_modules');
const key=file=>process.platform==='win32'?resolve(file).toLowerCase():resolve(file);
const readJson=file=>JSON.parse(readFileSync(file,'utf8'));
const normalizeLock=lock=>lock.replace(/\r\n/g,'\n');

function installedWorkspaceMatches(lock){
  try {
    // These are the install records produced by the pnpm version pinned at the root.
    const state=readJson(join(nodeModules,'.pnpm-workspace-state-v1.json'));
    const installed=new Map(Object.entries(state.projects||{}).map(([dir,pkg])=>[key(dir),pkg]));
    const current=[root];
    for(const group of ['apps','packages']){
      for(const entry of readdirSync(join(root,group),{withFileTypes:true})){
        const directory=join(root,group,entry.name);
        if(entry.isDirectory()&&existsSync(join(directory,'package.json')))current.push(directory);
      }
    }
    if(installed.size!==current.length)return false;
    for(const directory of current){
      const {name,version}=readJson(join(directory,'package.json'));
      const pkg=installed.get(key(directory));
      if(pkg?.name!==name||pkg?.version!==version)return false;
    }
    const modules=readJson(join(nodeModules,'.modules.yaml'));
    const saved=readFileSync(resolve(nodeModules,modules.virtualStoreDir||'.pnpm','lock.yaml'),'utf8');
    return normalizeLock(lock)===normalizeLock(saved);
  }catch(error){
    if(error.code==='ENOENT'||error instanceof SyntaxError)return false;
    throw error;
  }
}

export function ensureWorkspaceDependencies(){
  const lock=readFileSync(join(root,'pnpm-lock.yaml'),'utf8');
  if(installedWorkspaceMatches(lock))return;
  console.log('Workspace layout or installed lockfile is out of date. Running pnpm install --frozen-lockfile.');
  const args=['install','--frozen-lockfile'];
  // A confirmed mismatch must bypass pnpm's cached, optimistic no-op install.
  const options={cwd:root,stdio:'inherit',env:{...process.env,pnpm_config_optimistic_repeat_install:'false'}};
  const child=process.platform==='win32'
    ?spawnSync('cmd.exe',['/d','/c','pnpm '+args.join(' ')],options)
    :spawnSync('pnpm',args,options);
  if(child.error||child.status!==0)
    throw new Error('Workspace dependency update failed. Run pnpm install --frozen-lockfile when the store or registry is available.',{cause:child.error});
  if(!installedWorkspaceMatches(lock))
    throw new Error('pnpm did not refresh the installed workspace to the current lockfile.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)ensureWorkspaceDependencies();
