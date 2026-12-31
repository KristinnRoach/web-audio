import { relative, resolve } from 'node:path';
import type { Plugin } from 'vite-plus';
import { build, defineConfig } from 'vite-plus';

const repoRoot = resolve(import.meta.dirname, '..');
const workletsDir = resolve(repoRoot, 'src/worklets');

function resolveWorkletEntry(entryParam: string | null): string | null {
  if (!entryParam) return null;
  const absolutePath = resolve(repoRoot, entryParam);
  const rel = relative(workletsDir, absolutePath);
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return null;
  return absolutePath;
}

/**
 * Bundles any processor under `src/worklets/` on demand in memory at
 * `/__worklet?entry=<repo-relative-path>`, and notifies the page over Vite HMR
 * when worklet files change so the playground can hot-swap the AudioContext
 * without losing the loaded sample or control state.
 */
function workletPlaygroundPlugin(): Plugin {
  return {
    name: 'worklet-playground',
    configureServer(server) {
      server.watcher.add(workletsDir);

      server.watcher.on('change', (file) => {
        const rel = relative(workletsDir, file);
        if (rel && !rel.startsWith('..')) {
          server.hot.send({
            type: 'custom',
            event: 'playground:worklet-changed',
            data: { file: relative(repoRoot, file) },
          });
        }
      });

      server.middlewares.use('/__worklet', async (req, res) => {
        try {
          const url = new URL(req.url ?? '', 'http://localhost');
          const entry = resolveWorkletEntry(url.searchParams.get('entry'));
          if (!entry) {
            res.statusCode = 400;
            res.end('Invalid worklet entry path');
            return;
          }

          const result = await build({
            configFile: false,
            logLevel: 'silent',
            resolve: {
              alias: {
                '@': resolve(repoRoot, 'src'),
              },
            },
            build: {
              write: false,
              minify: false,
              lib: {
                entry,
                formats: ['es'],
                fileName: 'worklet',
              },
            },
          });

          const outputs = Array.isArray(result) ? result : [result];
          const firstOutput = outputs[0];
          const chunk =
            firstOutput && 'output' in firstOutput
              ? firstOutput.output.find((item) => item.type === 'chunk')
              : undefined;

          if (!chunk || chunk.type !== 'chunk') {
            res.statusCode = 500;
            res.end('Worklet bundle produced no chunk');
            return;
          }

          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(chunk.code);
        } catch (error) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(error instanceof Error ? (error.stack ?? error.message) : String(error));
        }
      });
    },
    handleHotUpdate({ file }) {
      const rel = relative(workletsDir, file);
      if (rel && !rel.startsWith('..')) {
        // Handled via custom `playground:worklet-changed` event to avoid full reload.
        return [];
      }
      return undefined;
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  plugins: [workletPlaygroundPlugin()],
  resolve: {
    alias: {
      '@': resolve(repoRoot, 'src'),
    },
  },
  server: {
    fs: {
      allow: [repoRoot],
    },
  },
});
