import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { type ConsoleGuard, watchConsole } from './support/console-guard';
import { PracticeSurface } from './support/practice-surface';

/**
 * The practice session, end to end, in a real browser.
 *
 * Written after three bugs that the unit suite could not see: a Wait-for-Me cursor that
 * never advanced, a Stop button that did not stop, and a session that came back from the
 * library with every control dead. All three need a router, an OSMD render and a running
 * AudioContext to appear at all — none of which exist in a Karma fixture.
 *
 * One page for the whole journey, on purpose. The score is uploaded anonymously and the
 * guest session that owns it lives in this context's local storage; a fresh context per
 * test would be a different guest, and the backend would rightly refuse to save progress
 * against someone else's score.
 */

/**
 * Index of the first tempo stage in the generated roadmap.
 *
 * Each chunk is Right / Left / Both at Wait-for-Me, then four tempo rungs, so the
 * first stage with a transport is the fourth.
 */
const FIRST_TEMPO_STAGE = 3;

const SCORE_PDF = path.join(
  __dirname,
  '..',
  '..',
  'Scores',
  'Frédéric Chopin - Prelude in E Minor.pdf',
);

test.describe.serial('practice session', () => {
  let page: Page;
  let surface: PracticeSurface;
  let guard: ConsoleGuard;
  let practiceUrl: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    guard = watchConsole(page);
    surface = new PracticeSurface(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('uploads a real PDF and routes to the practice surface', async () => {
    await page.goto('/import');
    await page.waitForSelector('.dropzone', { timeout: 60_000 });

    await page.setInputFiles('.dropzone__input', SCORE_PDF);

    // The stepper runs UPLOAD -> RECOGNISE -> ANALYSE -> PLAN and only routes on DONE,
    // so arriving here at all is the READY signal.
    await page.waitForURL(/\/practice\/[0-9a-f-]{36}/, { timeout: 120_000 });
    practiceUrl = page.url();

    // A simulated run means the backend was unreachable and the app quietly opened the
    // demo score instead. That would make every assertion below meaningless.
    await expect(page.locator('.notice--dev')).toHaveCount(0);

    await surface.waitUntilReady();
    await expect(page.locator('.identity__title')).toHaveText(/Prelude in E Minor/);
    expect(guard.report()).toBe('(browser reported nothing)');
  });

  /**
   * Bug 1. The stage that opens on a rest for the practising hand was the case that
   * failed: pressing Play threw the cursor back onto a step that hand does not play,
   * while the gate went on waiting for notes from the step it had already moved past.
   * Nothing was highlighted and no key could ever satisfy it.
   */
  test('Wait-for-Me advances through every hand of the first exercise', async () => {
    await page.goto(practiceUrl);
    await surface.waitUntilReady();
    await surface.useComputerKeyboard();

    for (const hand of ['Right', 'Left', 'Both'] as const) {
      await test.step(`${hand} hand`, async () => {
        await surface.dismissSummary();
        await surface.handButton(hand).click();
        await surface.play();

        // Whatever the stage, something has to be asked of the learner. An empty ask
        // with the transport waiting is a surface that cannot be played.
        const started = await surface.state();
        expect(
          started.expected,
          `${hand}: Play left nothing highlighted — the learner has nothing to do`,
        ).not.toHaveLength(0);

        for (let step = 0; step < 3; step += 1) {
          const before = await surface.state();
          if (before.summaryTitle) break;
          expect(
            before.expected,
            `${hand}: the cursor stopped asking for notes at step ${step}`,
          ).not.toHaveLength(0);

          await surface.playExpected();

          const after = await surface.state();
          if (after.summaryTitle) break;
          expect(
            after.cursor,
            `${hand}: playing [${before.expected.join(', ')}] did not move the cursor`,
          ).not.toBe(before.cursor);
        }

        await surface.dismissSummary();
        if (/Stop|Counting/.test((await surface.state()).transport ?? '')) await surface.stop();
        await surface.dismissSummary();
      });
    }

    expect(guard.report()).toBe('(browser reported nothing)');
  });

  /**
   * Bug 2. Stop was ignored whenever it landed while the soundfont was still
   * downloading: `startChunk` had already awaited, and everything after the await ran
   * anyway — ending in a transport start. Delaying the soundfont makes that window wide
   * enough to click in; it is the same window a first-time visitor on a slow connection
   * gets for free.
   */
  test('Stop halts the transport even when pressed before the soundfont has loaded', async () => {
    const SOUNDFONT_DELAY_MS = 12_000;

    await page.route('**/GeneralUserGS.sf3', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, SOUNDFONT_DELAY_MS));
      await route.continue();
    });

    try {
      // A full load, so the audio service starts cold and the await is real.
      await page.goto(practiceUrl);
      await surface.waitUntilReady();

      // A tempo stage. Wait-for-Me deliberately runs no transport, so there would be
      // nothing for a broken Stop to fail to stop.
      await surface.openStage(FIRST_TEMPO_STAGE);
      await surface.play();
      await page.waitForTimeout(800);
      await surface.stop();

      await expect(surface.transportButton).toContainText('Play');
      const stopped = await surface.state();

      // Past the delay, plus the count-in and several beats of music.
      await page.waitForTimeout(SOUNDFONT_DELAY_MS + 8_000);
      const later = await surface.state();

      expect(later.beat, 'the metronome kept counting after Stop').toBe(stopped.beat);
      expect(later.cursor, 'the score kept playing after Stop').toBe(stopped.cursor);
      await expect(
        surface.transportButton,
        'the surface says stopped while the transport runs, so there is nothing left to press',
      ).toContainText('Play');
    } finally {
      await page.unroute('**/GeneralUserGS.sf3');
    }
  });

  /**
   * Bug 3. Leaving mid-session and coming back. The session service is application
   * scoped, so an attempt that was never closed outlived the component: the surface
   * reopened believing it was still playing, which greys out the hands, the tempo, both
   * chunk arrows, and replaces Play with a Stop for an attempt that is not running.
   */
  test('leaving mid-session and returning leaves a usable surface', async () => {
    await page.goto(practiceUrl);
    await surface.waitUntilReady();
    await surface.play();

    guard.clear();
    await surface.libraryButton.click();
    await expect(page).toHaveURL(/\/library/);

    // The gray screen: a route that "renders" as an empty shell after an uncaught
    // exception tore the view tree down.
    await expect(page.locator('app-root')).toContainText(/Browse|scores/i);
    expect(guard.report(), 'leaving practice threw in the browser').toBe(
      '(browser reported nothing)',
    );

    // Back through history: a client-side navigation, so the application-scoped
    // services survive it — which is exactly what made this fail. A fresh `goto` would
    // rebuild the injector and hide the bug.
    await page.goBack();
    await surface.waitUntilReady();

    await expect(
      surface.transportButton,
      'the surface reopened mid-attempt: there is no Play button to press',
    ).toContainText('Play');

    expect(await surface.enabledControls()).toEqual({
      leftHand: true,
      bothHands: true,
      rightHand: true,
      tempo: true,
    });
    await expect(surface.chunkButton('next')).toBeEnabled();

    await page.goto('/library/my-scores');
    await expect(page.locator('app-root')).toContainText(/My scores/i);
    expect(guard.report()).toBe('(browser reported nothing)');
  });

  /**
   * Found while reproducing the three above, and the same shape of failure: the app
   * leaves the practice surface without being asked to.
   *
   * Finishing an exercise posts a progress checkpoint. The backend answers 403 when the
   * score belongs to a different browser's guest session, which is correct — and the
   * auth interceptor turned that into a forced sign-out and a redirect to the login
   * page, mid-attempt. Last in the file because it deliberately changes who this
   * browser is.
   */
  test('a checkpoint the backend refuses does not throw the learner off the surface', async () => {
    await page.goto(practiceUrl);
    await surface.waitUntilReady();

    // Become a different guest. The score stays readable — scores are public to read —
    // but this browser no longer owns it, so saving progress against it is refused.
    await page.evaluate(() => localStorage.removeItem('pilearn.guestSession'));
    await page.reload();
    await surface.waitUntilReady();
    await surface.useComputerKeyboard();

    // Armed before playing: finishing the exercise is what posts the checkpoint.
    const checkpoint = page.waitForResponse(
      (response) =>
        response.url().includes('/progress') && response.request().method() === 'POST',
      { timeout: 60_000 },
    );

    await surface.play();
    for (let step = 0; step < 12; step += 1) {
      const before = await surface.state();
      if (before.summaryTitle) break;
      if (before.expected.length === 0) break;
      await surface.playExpected();
    }

    const response = await checkpoint;
    expect(
      response.status(),
      'the backend accepted the checkpoint, so this test exercised nothing',
    ).toBeGreaterThanOrEqual(400);

    // The redirect was a consequence of the response, not of the click, so it arrives
    // after it. Asserting immediately would pass whether or not it was coming.
    await page.waitForTimeout(2_000);
    await expect(
      page,
      'a refused checkpoint navigated away from the practice session',
    ).toHaveURL(/\/practice\//);
  });
});
