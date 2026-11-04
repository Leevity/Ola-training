import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4181',
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
    permissions: ['microphone'],
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --dir backend dev',
      url: 'http://127.0.0.1:4190/api/health',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: 'pnpm --dir admin dev',
      url: 'http://127.0.0.1:4180',
      reuseExistingServer: true,
      timeout: 30_000,
    },
    {
      command: 'pnpm --dir learner dev',
      url: 'http://127.0.0.1:4181',
      reuseExistingServer: true,
      timeout: 30_000,
    },
    {
      command: 'pnpm --dir frontend dev',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: true,
      timeout: 30_000,
    },
  ],
});
