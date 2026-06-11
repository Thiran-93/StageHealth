// ============================================================
// playwright.config.ts
// ============================================================

import { defineConfig } from "@playwright/test";

export default defineConfig({
  // Unlimited global timeout (exploration can take hours)
  timeout: 0,

  // Test files location
  testDir: "./tests",

  // Run tests sequentially (one browser, one user session)
  workers: 1,
  fullyParallel: false,

  // Retry failed tests once before marking as failed
  retries: 1,

  // Reporters
  reporter: [
    ["list"],                                    // console output
    ["html", { outputFolder: "playwright-report", open: "never" }], // HTML report
  ],

  use: {
    headless: false,        // set true for CI / server runs
    viewport: null,         // use full window size
    actionTimeout: 0,       // no timeout on individual actions
    navigationTimeout: 0,   // no timeout on navigations

    // Screenshot on failure for debugging
    screenshot: "only-on-failure",

    // Keep video of failed tests
    video: "retain-on-failure",

    // Trace on first retry
    trace: "on-first-retry",
  },
});