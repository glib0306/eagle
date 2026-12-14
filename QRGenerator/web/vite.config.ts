import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// QR Generator's page is loaded from disk by Electron (file://), so every asset path is relative.
export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [react()],
  // Components, icons and styles shared by the Eagle IIMS applications (eagle_IIMS/shared/web).
  resolve: { alias: { '@shared': path.resolve(__dirname, '../../shared/web'), '@app': path.resolve(__dirname, 'src') } },
  server: { fs: { allow: ['..', '../../shared'] } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome108',
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4000
  }
});
