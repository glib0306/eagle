// The console's data hooks over its API client (./api): useData loads a resource and reloads it on an interval or
// when live topics fire; useLive follows one topic; readFile reads a file the user picks. Inside the Eagle IIMS IDE
// (Server section) ./api is the IDE's adapter (IDE/web/src/server/api.ts), so the same hooks run over the IDE's connection.
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, live } from './api';

type Listener = (data: any) => void;

export function readFile(accept: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => {
      const f = input.files && input.files[0];
      if (!f) return resolve(null);
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => resolve(null);
      r.readAsText(f);
    };
    input.click();
  });
}

export function useLive(topic: string, fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => live.on(topic, (d) => ref.current(d)), [topic]);
}

// Loads an API resource; reloads on interval and/or when live topics fire (debounced).
export function useData<T = any>(path: string | null, opts?: { interval?: number; topics?: string[] }) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pathRef = useRef(path);
  pathRef.current = path;

  const reload = useCallback(async () => {
    const p = pathRef.current;
    if (!p) return;
    setLoading(true);
    try { const d = await get<T>(p); if (pathRef.current === p) { setData(d); setError(null); } }
    catch (e: any) { if (pathRef.current === p) setError(e.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { setData(null); reload(); }, [path, reload]);

  const interval = opts && opts.interval;
  useEffect(() => {
    if (!interval) return undefined;
    const t = setInterval(reload, interval);
    return () => clearInterval(t);
  }, [interval, reload]);

  const topics = (opts && opts.topics) || [];
  const topicKey = topics.join(',');
  useEffect(() => {
    if (!topicKey) return undefined;
    let timer: any = null;
    const offs = topicKey.split(',').map((t) => live.on(t, () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; reload(); }, 700);
    }));
    return () => { offs.forEach((o) => o()); if (timer) clearTimeout(timer); };
  }, [topicKey, reload]);

  return { data, error, loading, reload, setData };
}
