import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,readdir,unlink} from 'node:fs/promises';
import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const execute=promisify(execFile);
export function databaseEnvironment(connectionString) {
  const url=new URL(connectionString);
  return {...process.env,PGHOST:url.hostname,PGPORT:url.port||'5432',PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password)};
}
export function encryptBackup(data,key) {
  if(key.length!==32)throw new Error('Backup key must contain 32 bytes');
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
  const encrypted=Buffer.concat([cipher.update(data),cipher.final()]);
  return Buffer.concat([Buffer.from('NKA1'),nonce,cipher.getAuthTag(),encrypted]);
}
export function decryptBackup(data,key) {
  if(data.subarray(0,4).toString()!=='NKA1')throw new Error('Invalid encrypted backup');
  const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(4,16));
  decipher.setAuthTag(data.subarray(16,32));
  return Buffer.concat([decipher.update(data.subarray(32)),decipher.final()]);
}
export async function storageRequest(route,options={}) {
  const base=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_KEY;
  if(!base||!key)throw new Error('Supabase backup credentials are not configured');
  const response=await fetch(`${base}/storage/v1${route}`,{signal:AbortSignal.timeout(120000),...options,headers:{apikey:key,Authorization:`Bearer ${key}`,'User-Agent':'nicokara-ecs-backup/1.0',...options.headers}});
  if(!response.ok)throw new Error(`Supabase storage HTTP ${response.status}: ${(await response.text()).slice(0,200)}`);
  return response;
}
export async function backup() {
  const directory=process.env.BACKUP_DIR||'/var/lib/nicokara-atlas/backups';
  const key=Buffer.from((await readFile(process.env.BACKUP_KEY_FILE||'/etc/nicokara-atlas/backup.key','utf8')).trim(),'hex');
  await mkdir(directory,{recursive:true,mode:0o700});
  const {stdout}=await execute(process.env.PG_DUMP||'/usr/pgsql-17/bin/pg_dump',['--format=custom','--no-owner','--no-acl'],{env:databaseEnvironment(process.env.DATABASE_URL),encoding:'buffer',maxBuffer:256*1024*1024,timeout:120000});
  const encrypted=encryptBackup(stdout,key),sha256=createHash('sha256').update(encrypted).digest('hex');
  const name=`atlas-${new Date().toISOString().replace(/[:.]/g,'-')}.dump.enc`;
  const localFile=path.join(directory,name);
  await writeFile(localFile,encrypted,{mode:0o600});
  const bucket=process.env.BACKUP_BUCKET||'nicokara-ecs-backups';
  // Bucket is private; privileged credentials never reach the browser.
  try{await storageRequest(`/bucket/${bucket}`);}catch(error){
    if(!error.message.includes('HTTP 400')&&!error.message.includes('HTTP 404'))throw error;
    await storageRequest('/bucket',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:bucket,name:bucket,public:false,file_size_limit:52428800})});
  }
  const bucketInfo=await (await storageRequest(`/bucket/${bucket}`)).json();
  if(bucketInfo.public)throw new Error('Backup bucket must be private');
  const object=`database/${name}`;
  await storageRequest(`/object/${bucket}/${object}`,{method:'POST',headers:{'Content-Type':'application/octet-stream','x-upsert':'false'},body:encrypted});
  const downloaded=Buffer.from(await (await storageRequest(`/object/authenticated/${bucket}/${object}`)).arrayBuffer());
  if(createHash('sha256').update(downloaded).digest('hex')!==sha256)throw new Error('Remote backup checksum mismatch');
  if(!decryptBackup(downloaded,key).equals(stdout))throw new Error('Remote backup decryption mismatch');
  const status={success:true,checkedAt:new Date().toISOString(),object,bytes:encrypted.length,sha256,localFile,verified:true};
  await writeFile(path.join(directory,'status.json'),JSON.stringify(status,null,2),{mode:0o600});
  const files=(await readdir(directory)).filter(file=>/^atlas-.*\.dump\.enc$/.test(file)).sort().reverse();
  for(const file of files.slice(30))await unlink(path.join(directory,file));
  const objects=await (await storageRequest(`/object/list/${bucket}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefix:'database',limit:1000,sortBy:{column:'name',order:'desc'}})})).json();
  const obsolete=objects.filter(row=>/^atlas-.*\.dump\.enc$/.test(row.name)).slice(30).map(row=>`database/${row.name}`);
  if(obsolete.length)await storageRequest(`/object/${bucket}`,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:obsolete})});
  return status;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  backup().then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error('Backup failed:',error.message);process.exitCode=1;});
}
