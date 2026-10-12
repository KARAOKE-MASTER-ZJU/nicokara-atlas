import {randomBytes,randomUUID} from 'node:crypto';
import {hashPassword,verifyPassword,tokenHash} from './auth.mjs';
const fail=(message,status=401)=>Object.assign(new Error(message),{status});
let hashing=0;
async function bounded(task){
  if(hashing>=2)throw fail('登录服务繁忙，请稍后重试',429);
  hashing++;try{return await task();}finally{hashing--;}
}
export async function userSession(pool,token,requireChanged=false){
  if(!token||token.length>256)throw fail('请先登录');
  const row=(await pool.query('SELECT p.id,p.username,p.must_change_password FROM user_sessions s JOIN profiles p ON p.id=s.profile_id WHERE s.token_hash=$1 AND s.expires_at>now()',[tokenHash(token)])).rows[0];
  if(!row)throw fail('登录已失效，请重新登录');
  if(requireChanged&&row.must_change_password)throw fail('请先修改初始密码',403);
  return row;
}
export async function registerUser(pool,name,password){
  if(typeof password!=='string'||!password.length)throw fail('请设置注册密码；旧版页面请刷新后注册',400);
  if([...password].length>128)throw fail('请输入128位以内的密码',400);
  const hash=await bounded(()=>hashPassword(password));
  const row=(await pool.query('INSERT INTO profiles(id,username,password_hash,must_change_password) VALUES ($1,$2,$3,false) ON CONFLICT (lower(username)) DO NOTHING RETURNING id,username',[randomUUID(),name,hash])).rows[0];
  if(!row)throw fail('用户名已被使用',409);

  return issue(pool,{...row,must_change_password:false});
}
async function issue(pool,row){
  const token=randomBytes(32).toString('base64url');
  await pool.query('DELETE FROM user_sessions WHERE expires_at<now()');
  await pool.query("INSERT INTO user_sessions(token_hash,profile_id,expires_at) VALUES ($1,$2,now()+interval '30 days')",[tokenHash(token),row.id]);
  return {username:row.username,access_token:token,must_change_password:row.must_change_password};
}
export async function loginUser(pool,name,password){
  if(typeof password!=='string'||[...password].length>128)throw fail('用户名或密码错误');
  const row=(await pool.query('SELECT id,username,password_hash,must_change_password FROM profiles WHERE lower(username)=lower($1)',[name])).rows[0];
  const valid=await bounded(()=>row?.password_hash?verifyPassword(password,row.password_hash):hashPassword(password).then(()=>false));
  if(!valid)throw fail('用户名或密码错误');
  return issue(pool,row);
}
export async function changePassword(pool,token,oldPassword,newPassword){
  const user=await userSession(pool,token,false);
  if(typeof newPassword!=='string'||!newPassword.length)throw fail('请输入新密码',400);
  if([...newPassword].length>128)throw fail('请输入128位以内的密码',400);
  if(typeof oldPassword!=='string'||[...oldPassword].length>128)throw fail('当前密码错误');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const row=(await client.query('SELECT password_hash FROM profiles WHERE id=$1 FOR UPDATE',[user.id])).rows[0];
    if(!await bounded(()=>verifyPassword(oldPassword,row.password_hash)))throw fail('当前密码错误');
    const hash=await bounded(()=>hashPassword(newPassword));
    await client.query('UPDATE profiles SET password_hash=$2,must_change_password=false WHERE id=$1',[user.id,hash]);
    await client.query('DELETE FROM user_sessions WHERE profile_id=$1',[user.id]);
    const session=await issue(client,{...user,must_change_password:false});
    await client.query('COMMIT');return session;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
