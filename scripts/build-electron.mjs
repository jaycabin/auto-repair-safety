import { build } from 'esbuild';
import { rmSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const outdir = resolve('dist-electron');
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

await build({
  entryPoints: {
    main: resolve('src/main/main.ts'),
    preload: resolve('src/main/preload.ts'),
    'vision-worker': resolve('src/vision/worker.ts'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outdir,
  outExtension: { '.js': '.cjs' },
  sourcemap: false,
  minify: false,
  external: ['electron', 'onnxruntime-node', 'ffmpeg-static'],
  logLevel: 'info',
});
