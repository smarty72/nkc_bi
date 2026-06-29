import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arangoRelayPlugin } from './vite-arango-relay';
import { biAgentRelayPlugin } from './vite-bi-agent-relay';

const configDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [
      vue(),
      arangoRelayPlugin(env),
      biAgentRelayPlugin(env),
    ],
    resolve: {
      alias: {
        '@': resolve(configDir, 'src'),
      },
    },
    optimizeDeps: {
      noDiscovery: true,
      include: [],
    },
    server: {
      port: 5176,
      open: false,
    },
  };
});
