// 构建期由 vite define 注入（见 packages/app/vite.config.ts）。
// 未经 vite 构建时（单测等）标识符不存在，回退 dev 而不是抛 ReferenceError。
export const BUILD_VERSION = typeof __BUILD_VERSION__ === 'string' ? __BUILD_VERSION__ : 'dev';
export const BUILD_COMMIT = typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : 'dev';
