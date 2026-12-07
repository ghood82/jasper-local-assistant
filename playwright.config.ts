import { defineConfig } from '@playwright/test';

const externalBaseURL = process.env.PLAYWRIGHT_BASE_URL;
const baseURL = externalBaseURL || 'http://127.0.0.1:5196';

export default defineConfig({
  // Reserve 5196 for this worktree: never reuse an unknown listener. This
  // shared config also starts Vite for Electron specs; an explicitly managed
  // test server can be selected with PLAYWRIGHT_BASE_URL when needed.
  webServer: externalBaseURL ? undefined : {
    command: 'npx vite --host 127.0.0.1 --port 5196 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { JASPER_EXPOSE_CLIENT_PROVIDER_KEYS: '0', JASPER_EXPOSE_CLIENT_OAUTH_CONFIG: '0', JASPER_EXPOSE_CLIENT_MAPBOX_CONFIG: '0' },
  },
  testDir: './tests/e2e',
  timeout: 30_000,
  use: {
    baseURL,
    browserName: 'chromium',
    serviceWorkers: 'block', // Keep intercepted provider/helper fixtures authoritative.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
