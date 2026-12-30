import path from 'path';
import { fileURLToPath } from 'url';
import type { StorybookConfig } from '@storybook/react-vite';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(js|jsx|mjs|ts|tsx)'],
  addons: ['@storybook/addon-docs'],
  framework: {
    name: '@storybook/react-vite',
    options: {},
  },
  staticDirs: [
    { from: '../public/fonts', to: '/fonts' },
    { from: '../public/images', to: '/images' },
    { from: '../public/assets', to: '/assets' },
    { from: '../public/mockServiceWorker.js', to: '/mockServiceWorker.js' },
  ],
  env: (existingEnv) => ({
    ...existingEnv,
    ...(process.env.NEXT_PUBLIC_BASE_PATH
      ? { NEXT_PUBLIC_BASE_PATH: process.env.NEXT_PUBLIC_BASE_PATH }
      : {}),
  }),
  viteFinal: async (viteConfig) => {
    const existingAlias = viteConfig.resolve?.alias;
    const srcPath = path.resolve(currentDir, '../src');

    return {
      ...viteConfig,
      define: {
        ...viteConfig.define,
        'process.env.NEXT_PUBLIC_BASE_PATH': JSON.stringify(process.env.NEXT_PUBLIC_BASE_PATH ?? ''),
      },
      plugins: [
        ...(viteConfig.plugins ?? []),
        {
          name: 'storybook-strip-server-barrel-exports',
          enforce: 'pre',
          resolveId(id: string) {
            if (id === 'node:async_hooks' || id === 'async_hooks') {
              return '\0storybook-async-hooks-stub';
            }
            return null;
          },
          load(id: string) {
            if (id === '\0storybook-async-hooks-stub') {
              return 'export class AsyncLocalStorage { getStore() { return undefined; } run(_store, callback) { return callback(); } }';
            }
            return null;
          },
          transform(code: string, id: string) {
            const normalizedId = id.split('?')[0].replace(/\\/g, '/');
            if (!/\/src\/features\/[^/]+\/index\.ts$/.test(normalizedId)) {
              return null;
            }
            const filtered = code
              .split('\n')
              .filter(
                (line) =>
                  !/from ['"]\.\/(?:api\/|(?:[a-z-]+\.)*service['"]|notifications['"]|repository['"])/.test(
                    line
                  )
              )
              .join('\n');
            return { code: filtered, map: null };
          },
        },
      ],
      resolve: {
        ...viteConfig.resolve,
        alias: Array.isArray(existingAlias)
          ? [...existingAlias, { find: '@', replacement: srcPath }]
          : {
            ...existingAlias,
            '@': srcPath,
          },
      },
    };
  },
};

export default config;
