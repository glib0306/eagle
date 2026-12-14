// Expert mode: shows JavaScript (the code behind visual logic, hand-written scripts, JavaScript blocks and values).
// Off by default: the IDE is no-code. Kept per Windows user (localStorage) and shared by every open tab.
import { useEffect, useState } from 'react';

const KEY = 'ide.expert';
const EVENT = 'ide-expert';
export const isExpert = () => localStorage.getItem(KEY) === '1';
export function setExpert(on: boolean) { localStorage.setItem(KEY, on ? '1' : ''); window.dispatchEvent(new Event(EVENT)); }
export function useExpert(): boolean {
  const [on, setOn] = useState(isExpert);
  useEffect(() => { const f = () => setOn(isExpert()); window.addEventListener(EVENT, f); return () => window.removeEventListener(EVENT, f); }, []);
  return on;
}
