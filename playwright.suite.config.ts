import { defineConfig, devices } from '@playwright/test';

// Foundation sign-in against the local dsa-proto suite stack. CI has no suite stack, so this
// runs only through `make suite-test` (or `pnpm test:suite`) after `make suite-up`.
export default defineConfig({
  testDir: './tests/e2e-suite',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  timeout: 90_000,
  // Enrollment tokens and sign-in codes are credentials. Never persist browser artifacts from this suite.
  use: {
    baseURL: 'https://meetings.slate.localtest.me:9443',
    // The suite gateway signs with its own local CA.
    ignoreHTTPSErrors: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
