import {createHash} from 'node:crypto';
export const splitLlFansSingers=name=>[...new Set(String(name).split('、').map(s=>s.trim()).filter(Boolean))];
export const llFansSingerKey=name=>createHash('sha256').update(name).digest('hex').slice(0,20);
