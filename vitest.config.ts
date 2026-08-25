import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.spec.ts'],
    globals: true,
  },
  resolve: {
    alias: {
      '@deepseek-ai/cordis': resolve(__dirname, '../deepseek-harness/vendor/cordis/lib/index.js'),
      '@deepseek-ai/cosmokit': resolve(__dirname, '../deepseek-harness/vendor/cosmokit/lib/index.js'),
      '@deepseek-ai/schemastery': resolve(__dirname, '../deepseek-harness/vendor/schemastery/lib/index.mjs'),
      '@deepseek-ai/dsh-settings': resolve(__dirname, '../deepseek-harness/packages/settings/settings/lib/index.js'),
      '@deepseek-ai/dsh-tools': resolve(__dirname, '../deepseek-harness/packages/core/tools/lib/types/index.d.ts'),
      '@deepseek-ai/dsh-llm': resolve(__dirname, '../deepseek-harness/packages/llm/llm/lib/types/index.d.ts'),
      '@deepseek-ai/dsh-agent': resolve(__dirname, '../deepseek-harness/packages/core/agent/lib/types/index.d.ts'),
      '@deepseek-ai/dsh-session': resolve(__dirname, '../deepseek-harness/packages/core/session/lib/types/index.d.ts'),
      '@deepseek-ai/dsh-home-paths': resolve(__dirname, '../deepseek-harness/packages/util/home-paths/lib/types/index.d.ts'),
    },
  },
})
