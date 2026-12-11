import { execSync } from 'node:child_process';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';
import ssrPlugin from 'vite-ssr-components/plugin';

import { sharedCloudflareStatePath } from '../shared-db/dev-config';

/** git 短 SHA；工作区有未提交改动时加 -dirty，便于 /health 判断线上跑的是不是提交过的代码。 */
function readGitCommit(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const isDirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim().length > 0;
    return isDirty ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}

export default defineConfig({
  // /health 展示的构建信息：version 为本次构建时间，commit 为 git 短 SHA。
  // 不能用 wrangler vars，否则每次部署都要手工改。
  define: {
    __BUILD_VERSION__: JSON.stringify(new Date().toISOString()),
    __BUILD_COMMIT__: JSON.stringify(readGitCommit()),
  },
  plugins: [
    cloudflare({
      configPath: './wrangler.jsonc',
      persistState: {
        path: sharedCloudflareStatePath,
      },
      remoteBindings: false,
    }),
    ssrPlugin(),
  ],
});
