import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Renderer build. Production loads dist/index.html from the Electron app.
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    host: '127.0.0.1',
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'chrome130',
  },
});
