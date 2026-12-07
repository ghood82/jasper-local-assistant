import { defineConfig } from '@playwright/test';

// Separate server/port: this fixture must never attach to a running Jasper app.
export default defineConfig({
  testDir: './tests/e2e', testMatch: 'memory-connector-consent.spec.ts',
  timeout: 30_000, workers: 1,
  use: { baseURL: 'http://127.0.0.1:5317', browserName: 'chromium', serviceWorkers: 'block', trace: 'retain-on-failure' },
  webServer: { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5317 --strictPort',
    url: 'http://127.0.0.1:5317/tests/e2e/fixtures/product-expansion.html', reuseExistingServer: false },
});
