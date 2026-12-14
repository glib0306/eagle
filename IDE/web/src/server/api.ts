// The Eagle Engine console pages inside the IDE (Server section): the same API as the console's own api.ts, carried by the
// IDE's connection (main process, token session) instead of the browser's cookie session, and the IDE's live channel
// instead of a second WebSocket. The data hooks (./data), running over this adapter.
import { bridge, api as ideApi, onTopic, ApiError } from '../api';

export { ApiError };
export { readFile, useLive, useData } from './data';

// The IDE signs in and out itself; a lost session shows its sign-in page.
export function onUnauthorized(fn: () => void) { void fn; }

export async function api<T = any>(method: string, path: string, body?: unknown, opts?: { text?: boolean }): Promise<T> {
  return ideApi<T>(method, path, opts && opts.text ? String(body) : body, opts && opts.text ? 'text/plain' : undefined);
}
export const get = <T = any>(p: string) => api<T>('GET', p);
export const post = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b === undefined ? {} : b);
export const put = <T = any>(p: string, b?: unknown) => api<T>('PUT', p, b);
export const del = <T = any>(p: string) => api<T>('DELETE', p);

// Downloads an API response (exports, log archives, backups) to a file the user chooses.
export function download(path: string) {
  const name = (path.split('?')[0].split('/').pop() || 'download').replace(/[^A-Za-z0-9._-]/g, '_');
  return bridge.download({ path: '/api' + path, defaultName: name });
}

// ---- live updates: the IDE's Eagle Engine WebSocket, through the bridge ----
export const live = {
  connected: true,
  on: (topic: string, fn: (data: any) => void) => onTopic(topic, fn),
  watchExecution(id: number) {
    bridge.watchExecution(id, true);
    return () => { bridge.watchExecution(id, false); };
  },
  start() { /* the IDE keeps its connection */ },
  stop() { /* the IDE keeps its connection */ }
};
