import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@test-harness': path.resolve(import.meta.dirname, 'tests/harness')
    }
  },
  test: {
    projects: [
      {
        test: {
          name: 'node',
          include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
          exclude: ['**/*.dom.test.tsx', '**/*.property.test.ts'],
          environment: 'node',
          setupFiles: ['tests/node-setup.ts']
        }
      },
      {
        test: {
          name: 'dom',
          include: ['src/**/*.dom.test.tsx', 'tests/**/*.dom.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['tests/dom-setup.ts']
        }
      },
      {
        test: {
          name: 'property',
          include: ['src/**/*.property.test.ts', 'tests/**/*.property.test.ts'],
          environment: 'node',
          setupFiles: ['tests/node-setup.ts']
        }
      }
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/**/*.d.ts', 'src/main.tsx'],
      thresholds: {
        lines: 60,
        statements: 57,
        functions: 46,
        branches: 60
      }
    }
  }
});
