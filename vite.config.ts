import { defineConfig } from 'vite';
import { resolve } from 'path';
import { builtinModules } from 'module';

export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      formats: ['es'],
      fileName: 'index',
    },
    rollupOptions: {
      external: (id) => {
        // 外部化所有 Node.js 内置模块（node:xxx 和裸名 fs/path/os 等）
        if (id.startsWith('node:')) return true;
        if (builtinModules.includes(id)) return true;
        // 外部化 npm 依赖
        const externalPkgs = [
          'react',
          'react/jsx-runtime',
          'ink',
          'ink-text-input',
          '@anthropic-ai/sdk',
          'openai',
          '@modelcontextprotocol/sdk',
          '@executeautomation/playwright-mcp-server',
          'chalk',
          'commander',
          'js-yaml',
          'yaml',
        ];
        return externalPkgs.some(pkg => id === pkg || id.startsWith(pkg + '/'));
      },
    },
    outDir: 'dist',
    sourcemap: true,
    minify: false,
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
});
