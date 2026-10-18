import {readFile,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createPool} from './db/database.mjs';
import {decryptBackup,databaseEnvironment,storageRequest} from './backup.mjs';
import {createHash} from 'node:crypto';
const execute=promisify(execFile);
const target=process.env.RESTORE_DATABASE;
if(!/^atlas_restore_[a-z0-9_]+$/.test(target||''))throw new Error('Restore requires an isolated database name');
const directory=process.env.BACKUP_DIR||'/var/lib/nicokara-atlas/backups';
const status=JSON.parse(await readFile(directory+'/status.json','utf8'));
const key=Buffer.from((await readFile(process.env.BACKUP_KEY_FILE||'/etc/nicokara-atlas/backup.key','utf8')).trim(),'hex');
const encrypted=Buffer.from(await (await storageRequest(`/object/authenticated/${process.env.BACKUP_BUCKET||'nicokara-ecs-backups'}/${status.object}`)).arrayBuffer());
if(createHash('sha256').update(encrypted).digest('hex')!==status.sha256)throw new Error('Downloaded backup checksum mismatch');
const file=directory+'/restore-check.dump';
await writeFile(file,decryptBackup(encrypted,key),{mode:0o600});
const environment={...databaseEnvironment(process.env.DATABASE_URL),PGDATABASE:target};
await execute('/usr/pgsql-17/bin/pg_restore',['--no-owner','--no-acl','--exit-on-error','--dbname',target,file],{env:environment,timeout:120000});
const live=createPool(),url=new URL(process.env.DATABASE_URL);url.pathname='/'+target;
const restored=createPool(url.toString());
try{
  for(const table of ['library_state','profiles','user_favorites','admins','library_history','migration_runs']){
    const query=`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb) AS data FROM ${table} t`;
    const a=(await live.query(query)).rows[0].data,b=(await restored.query(query)).rows[0].data;
    if(JSON.stringify(a)!==JSON.stringify(b))throw new Error('Restored table differs: '+table);
  }
  console.log(JSON.stringify({success:true,remoteBackup:status.object,restoredTables:6,identical:true}));
}finally{await live.end();await restored.end();}
