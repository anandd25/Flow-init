import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Forge serves Custom UI from a sub-path, so assets must be referenced relatively.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { proxy: { '/__invoke': 'http://localhost:8787' } },
  build: { outDir: 'dist', chunkSizeWarningLimit: 1500 }
});
