import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end configuration for the practice surface.
 *
 * These tests exist because the unit suite could not see the bugs they cover. Karma
 * renders components into a detached fixture with no OSMD, no AudioContext and no
 * router outlet, so a cursor that never advances, a teardown that throws and a
 * transport that never starts all pass there. A real browser sees all three.
 */

const PORT = Number(process.env['E2E_PORT'] ?? 4200);
const BASE_URL = process.env['E2E_BASE_URL'] ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests',

  /*
   * Serial, single worker. Every spec drives one dev server, one backend and one
   * database; parallel workers would interleave uploads against shared state and
   * make a flake indistinguishable from a regression.
   */
  fullyParallel: false,
  workers: 1,
  retries: 0,

  forbidOnly: !!process.env['CI'],
  reporter: process.env['CI'] ? [['github'], ['list']] : [['list']],

  /* Generous: an upload runs a real OMR pass, and the first dev-server request
     compiles the app. */
  timeout: 120_000,
  expect: { timeout: 15_000 },

  use: {
    baseURL: BASE_URL,
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            /*
             * The practice surface opens an AudioContext on the first gesture and
             * drives the cursor from Tone's transport. Under the default autoplay
             * policy a headless context stays suspended, the transport never
             * advances, and the symptom is indistinguishable from the cursor bug
             * these tests are here to catch.
             */
            '--autoplay-policy=no-user-gesture-required',
            /* No sound card in a container. The context still runs; it renders to
               a null sink instead of failing to construct. */
            '--mute-audio',
          ],
        },
      },
    },
  ],

  webServer: {
    /* Not `npm start`: that triggers `prestart`, which regenerates the API client
       from the OpenAPI spec through a Java toolchain. Irrelevant to the browser and
       a large, slow failure surface in front of every run. */
    command: 'npm run serve:e2e',
    url: BASE_URL,
    reuseExistingServer: !process.env['CI'],
    timeout: 240_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
