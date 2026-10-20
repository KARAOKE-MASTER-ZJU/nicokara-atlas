import '../../tests/helpers/test-database-env.mjs';
// No persistent fixtures: all writes are isolated in this connection's temporary tables.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createPool} from '../db/database.mjs';
import {hashPassword,tokenHash} from '../accounts/auth.mjs';
import {registerUser,loginUser} from '../accounts/users.mjs';
import {setFavoritesBatch} from '../accounts/favorites.mjs';
import {createApi} from './api.mjs';
const pool=createPool(),client=await pool.connect(),query=client.query.bind(client),db={query,connect:async()=>({query,release(){}})};
try{
 await query('CREATE TEMP TABLE profiles(id uuid PRIMARY KEY,username text,password_hash text,must_change_password boolean);CREATE UNIQUE INDEX test_review_username ON profiles(lower(username));CREATE TEMP TABLE user_sessions(token_hash text PRIMARY KEY,profile_id uuid,expires_at timestamptz);CREATE TEMP TABLE user_favorites(profile_id uuid,item_id text,PRIMARY KEY(profile_id,item_id))');
 const id=randomUUID(),passwordHash=await hashPassword('123456');
 await query('INSERT INTO profiles VALUES($1,$2,$3,false)',[id,'Existing User',passwordHash]);
 await query("INSERT INTO user_sessions VALUES($1,$2,now()+interval '1 day')",[tokenHash('existing-session'),id]);
 await query('INSERT INTO user_favorites VALUES($1,$2)',[id,'existing-favorite']);
 const before=(await query('SELECT * FROM profiles ORDER BY id')).rows;
 await assert.rejects(registerUser(db,'Missing Password'),e=>e.status===400);
 await assert.rejects(registerUser(db,'existing user','replacement'),e=>e.status===409);
 const oldLogin=await loginUser(db,'Existing User','123456');
 assert.equal(oldLogin.username,'Existing User');
 assert.deepEqual((await query('SELECT * FROM profiles ORDER BY id')).rows,before);
 const created=await registerUser(db,'New Review User','chosen-password');
 await loginUser(db,'New Review User','chosen-password');
 await assert.rejects(loginUser(db,'New Review User','123456'),e=>e.status===401);
 const newId=(await query('SELECT id FROM profiles WHERE username=$1',[created.username])).rows[0].id;
 const ids=Array.from({length:500},(_,i)=>'track-'+i);
 await setFavoritesBatch(db,newId,ids,true);await setFavoritesBatch(db,newId,ids,true);
 assert.equal(Number((await query('SELECT count(*) FROM user_favorites WHERE profile_id=$1',[newId])).rows[0].count),500);
 const api=createApi(db,{allowedOrigins:['http://127.0.0.1:8787']});
 const res=await api(new Request('https://test.local/api/favorites/batch',{method:'POST',headers:{Cookie:'__Host-atlas_session='+created.access_token,'Content-Type':'application/json'},body:JSON.stringify({itemIds:ids,enabled:false,username:'Existing User',profile_id:id})}));
 assert.equal(res.status,200);
 assert.equal(Number((await query('SELECT count(*) FROM user_favorites WHERE profile_id=$1',[newId])).rows[0].count),0);
 assert.equal((await query('SELECT item_id FROM user_favorites WHERE profile_id=$1',[id])).rows[0].item_id,'existing-favorite');
 assert.equal((await query('SELECT password_hash FROM profiles WHERE id=$1',[id])).rows[0].password_hash,passwordHash);
 assert.equal((await query('SELECT count(*)::int AS n FROM user_sessions WHERE token_hash=$1',[tokenHash('existing-session')])).rows[0].n,1);
 console.log('PASS: temporary PostgreSQL tables verify old account/password/session/favorites preservation, chosen registration passwords, duplicate denial, 500-item idempotent batches and session owner isolation.');
}finally{client.release();await pool.end();}
