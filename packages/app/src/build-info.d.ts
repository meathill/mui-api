// 构建期由 vite define 注入（见 packages/app/vite.config.ts），值在 /health 中展示。
declare const __BUILD_VERSION__: string;
declare const __BUILD_COMMIT__: string;
