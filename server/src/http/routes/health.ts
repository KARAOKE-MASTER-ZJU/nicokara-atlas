import {readHealth} from '../../domains/health/service.js';
import type {Routes} from '../context.js';
import {json} from '../response.js';

export const healthRoutes: Routes = {
  '/api/health': async ({pool, readOnly, request}) => {
    if (request.method === 'GET') return json(await readHealth(pool, readOnly));
  }
};
