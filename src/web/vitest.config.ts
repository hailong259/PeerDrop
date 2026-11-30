import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
          exclude: ['**/*.dom.test.tsx'],
          environment: 'node'
        }
      },
      {
        test: {
          name: 'dom',
          include: ['src/**/*.dom.test.tsx', 'tests/**/*.dom.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['tests/dom-setup.ts']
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
