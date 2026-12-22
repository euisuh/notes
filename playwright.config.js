const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  workers: 1,
  use: {
    baseURL: process.env.NOTES_TEST_URL || 'http://127.0.0.1:8088',
    browserName: 'chromium',
    launchOptions: { executablePath: process.env.NOTES_TEST_CHROMIUM },
  },
});
