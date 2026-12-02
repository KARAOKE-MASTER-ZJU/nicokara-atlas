import {createHttpApp} from '../../server/dist/http/app.js';

export function createTestApp(pool,options={}){
  return createHttpApp(pool,{...options,logger:false});
}
