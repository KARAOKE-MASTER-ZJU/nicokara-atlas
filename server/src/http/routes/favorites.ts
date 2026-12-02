import {userSession} from '../../domains/accounts/service.js';
import {changeFavoriteCollections, listFavoriteCollections, listFavorites, setFavoritesBatch} from '../../domains/favorites/service.js';
import {listResourcePreferences, setResourcePreference} from '../../domains/favorites/preferences.js';
import type {Routes} from '../context.js';
import {badRequest, json} from '../response.js';

export const favoriteRoutes: Routes = {
  '/api/resource-preferences': async ({pool, request, account, body}) => {
    const user = await account();
    if (request.method === 'GET') return json(await listResourcePreferences(pool, user.id));
    if (request.method === 'POST') return json(await setResourcePreference(pool, user.id, await body(request)));
  },
  '/api/favorites/batch': async ({pool, token, request, body}) => {
    if (request.method === 'POST') {
      const user = await userSession(pool, token), input = await body(request);
      return json(await setFavoritesBatch(pool, user.id, input.itemIds, input.enabled));
    }
  },
  '/api/favorite-collections': async ({pool, token, request, body}) => {
    const user = await userSession(pool, token);
    if (request.method === 'GET') return json(await listFavoriteCollections(pool, user.id));
    if (request.method === 'POST') return json(await changeFavoriteCollections(pool, user.id, await body(request)));
  },
  '/api/favorites': async ({pool, token, request, body}) => {
    const user = await userSession(pool, token);
    if (request.method === 'GET') return json(await listFavorites(pool, user.id));
    if (request.method === 'POST') {
      const input = await body(request);
      if(typeof input.itemId!=='string'||!input.itemId||input.itemId.length>256||typeof input.enabled!=='boolean')
        throw badRequest('收藏参数格式不正确');
      await setFavoritesBatch(pool, user.id, [input.itemId], input.enabled);
      return json({success:true});
    }
  }
};
