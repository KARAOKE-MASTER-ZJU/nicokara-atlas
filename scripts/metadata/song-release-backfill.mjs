import {createPool} from '../../server/database.mjs';
import {backfillSongReleases} from '../../server/song-release-backfill.mjs';
const pool=createPool();
try {
 const {changes,...report}=await backfillSongReleases(pool,{apply:process.argv.includes('--apply')});
 console.log(JSON.stringify({...report,checkedChanges:changes.length},null,2));
}finally{await pool.end();}
