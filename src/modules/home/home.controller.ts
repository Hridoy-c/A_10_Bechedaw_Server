import { handle } from '../../lib/admin-helpers.ts';
import { getHomeData } from './home.service.ts';

/** GET /api/public/home */
export const getHomeHandler = handle('Could not load the home page data.', () => getHomeData());