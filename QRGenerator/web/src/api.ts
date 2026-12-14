// QR Generator's access to license signing and files: every call goes through Electron's main process (window.qrgen).
import type { LicenseDetails } from '@shared/license';

export interface RoleInfo { id: 'beginner' | 'medium' | 'advanced'; label: string; text: string; features: string[] }
export interface AppInfo { version: string; electron: string; host: string; machineId: string | null; roles: RoleInfo[]; fingerprint: string }
export interface RawLicense { v: number; id: string; mid: string; users?: number; role: string; name: string; iat: string; exp: string | null }
export interface Issued { id: string; code: string; license: RawLicense; issuedAt: string; savedTo: string | null; describe: LicenseDetails }
export interface Picture { bmp: string; qr: { version: number; modules: number; pixels: number }; fileName: string }

export interface Bridge {
  info(): Promise<AppInfo>;
  issue(f: { machineId: string; role: string; licensee: string; expires: string | null }): Promise<Issued & Picture>;
  picture(id: string): Promise<Picture>;
  save(id: string): Promise<{ saved: boolean; path?: string }>;
  history(): Promise<{ items: Issued[] }>;
  removeHistory(id: string): Promise<{ ok: boolean }>;
  exportHistory(): Promise<{ saved: boolean; path?: string }>;
  copy(text: string): Promise<boolean>;
  window(cmd: 'minimize' | 'maximize' | 'close' | 'devtools'): void;
  onWindowState(fn: (s: { maximized: boolean }) => void): () => void;
}

declare global { interface Window { qrgen: Bridge } }
export const bridge: Bridge = window.qrgen;

// Electron prefixes errors thrown in the main process; only the message is shown.
export function errorText(e: any): string {
  const m = e && e.message ? String(e.message) : String(e || 'Unknown error');
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// Used by the shared table export (not needed by QR Generator's pages, which export through main.js).
export async function saveTextFile(name: string, content: string, _filters?: { name: string; extensions: string[] }[]): Promise<{ saved: boolean }> {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain' })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return { saved: true };
}

export const bmpUrl = (b64: string) => 'data:image/bmp;base64,' + b64;
