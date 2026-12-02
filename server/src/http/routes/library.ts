import {readLibrary, readLibraryUpdate, readLibraryVersion, saveLibrary, saveLibraryChanges} from '../../domains/library/service.js';
import type {Routes} from '../context.js';
import {json} from '../response.js';

export const libraryRoutes: Routes = {
  '/api/library': async ({pool, request, url, account, body}) => {
    if (request.method === 'GET') {
      if (url.searchParams.has('version')) {
        await account();
        return json(await readLibraryVersion(pool, url.searchParams.get('version')));
      }
      return json(url.searchParams.has('since') ? await readLibraryUpdate(pool, url.searchParams.get('since')) : await readLibrary(pool));
    }
    if (request.method === 'PUT' || request.method === 'PATCH') {
      const actor = await account();
      const input = await body(request);
      if (request.method === 'PATCH') return json(await saveLibraryChanges(pool, input.changes, {compact:input.compact===true, baseVersion:input.baseVersion, actor}));
      return json(await saveLibrary(pool, input.data, input.expectedVersion, actor));
    }
  }
};
