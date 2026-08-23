import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { watchConsole } from './support/console-guard';
import { PracticeSurface } from './support/practice-surface';

/**
 * The polish pass, in a real browser.
 *
 * Three of these fixes are only observable end to end: a File handed between two routes
 * through navigation state, a slider whose effect is a gain node on a live AudioContext,
 * and legal documents that are markdown files fetched at runtime. A Karma fixture can
 * assert the wiring; only a browser can say whether the wiring is connected to anything.
 */

const SCORE_PDF = path.join(
  __dirname,
  '..',
  '..',
  'Scores',
  'Frédéric Chopin - Prelude in E Minor.pdf',
);

/**
 * Index of the first stage that runs a transport.
 *
 * Each chunk opens with three Wait-for-Me stages — Right, Left, Both — which by design
 * have no clock and therefore no metronome. A metronome assertion on stage 0 passes
 * whatever the metronome does, because nothing was ever scheduled.
 */
const FIRST_TEMPO_STAGE = 3;

/**
 * Open the landing page with its dropzone reachable.
 *
 * A first-time visitor is met by the skill onboarding dialog, which covers the hero.
 * Dismissing it is what a visitor does before dropping a file, so the test does the
 * same rather than reaching around it.
 */
async function openLanding(page: Page): Promise<void> {
  await page.goto('/');

  const skip = page.getByRole('button', { name: 'Skip for now' });
  if (await skip.isVisible().catch(() => false)) {
    await skip.click();
  }

  await page.waitForSelector('.dropzone', { timeout: 60_000 });
}

test.describe('dropping a score on the landing page', () => {
  /**
   * The double upload, exactly as reported. The hero routes to /import with the File
   * attached to the navigation, and /import used to ignore it and show its own idle
   * dropzone — so the only way forward was to find the same file a second time.
   */
  test('starts the upload without asking for the file again', async ({ page }) => {
    const guard = watchConsole(page);

    await openLanding(page);

    await page.setInputFiles('.dropzone__input', SCORE_PDF);

    await page.waitForURL(/\/import/, { timeout: 30_000 });

    // Processing, not idle. The stepper only exists while an upload is running, and
    // the dropzone only exists while one is not — so this pair is the whole assertion.
    await expect(page.locator('.stepper')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.dropzone')).toHaveCount(0);
    await expect(page.locator('.panel__lede')).toContainText('.pdf');

    // Uncaught exceptions only, not console errors. This navigation interrupts an
    // in-flight view transition, and `withViewTransitions()` logs
    // "AbortError: Transition was skipped" when that happens — on this route pair, on
    // an unmodified checkout, every time. It is pre-existing noise, and asserting on
    // it here would make this test fail for something it does not test.
    expect(guard.pageErrors).toEqual([]);
  });

  /**
   * Reloading /import mid-upload must not upload the score a second time. Angular
   * restores `history.state` on a reload, so the File would still be sitting there for
   * a constructor that consumed it unconditionally.
   */
  test('does not re-upload the same file when the page is reloaded', async ({ page }) => {
    await openLanding(page);
    await page.setInputFiles('.dropzone__input', SCORE_PDF);
    await page.waitForURL(/\/import/, { timeout: 30_000 });
    await expect(page.locator('.stepper')).toBeVisible({ timeout: 15_000 });

    const uploads: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().includes('/scores/upload')) {
        uploads.push(request.url());
      }
    });

    await page.reload();

    // Back to the idle dropzone, and no second POST: the file was consumed once.
    await expect(page.locator('.dropzone')).toBeVisible({ timeout: 30_000 });
    expect(uploads).toEqual([]);
  });
});

test.describe('the practice toolbar', () => {
  /** The demo score needs no backend, and the toolbar is identical on it. */
  async function openDemo(page: Page): Promise<void> {
    await page.goto('/practice/demo');
    await page.waitForSelector('app-practice-control-bar', { timeout: 60_000 });
  }

  test('offers a metronome volume slider that moves the level', async ({ page }) => {
    const guard = watchConsole(page);
    await openDemo(page);

    const slider = page.locator('input.metronome-volume');
    await expect(slider).toBeVisible();
    await expect(slider).toHaveValue('80');

    await slider.fill('30');
    await expect(slider).toHaveValue('30');

    expect(guard.report()).toBe('(browser reported nothing)');
  });

  /**
   * The click has to survive a run. It is now an oscillator scheduled on the audio
   * clock from inside a transport callback, and an exception there would tear down the
   * timeline and stop the music — so what is watched for here is the console, not a
   * sound.
   */
  test('plays through a count-in without throwing from the audio callback', async ({ page }) => {
    const guard = watchConsole(page);
    await openDemo(page);

    // A stage with a transport. The opening Wait-for-Me stages schedule no clock at
    // all, so a metronome assertion there would pass without the metronome existing.
    await new PracticeSurface(page).openStage(FIRST_TEMPO_STAGE);

    await page.locator('button.play-btn').click();
    await page.waitForTimeout(4000);

    // The beat counter only advances from the metronome's own scheduled callback.
    const beat = await page.locator('.pulse').getAttribute('data-beat');
    expect(Number(beat)).toBeGreaterThan(0);

    expect(guard.report()).toBe('(browser reported nothing)');
  });
});

test.describe('a score the backend no longer has', () => {
  /**
   * The ghost. A library entry is fetched once and held for the browser session, so a
   * score deleted underneath it — a wiped development database, a second tab, an expired
   * guest session — is still on the shelf and still clickable. Opening it used to leave
   * the learner on the practice surface staring at "Score not found or not yet
   * processed", with no way out but the back button, which returned them to a library
   * still offering the same dead entry.
   */
  test('sends the learner back to their library instead of a dead screen', async ({ page }) => {
    const guard = watchConsole(page);

    // A well-formed id the backend has never heard of, which is exactly what a deleted
    // score looks like from here.
    await page.goto('/practice/00000000-dead-4000-8000-000000000000');

    await page.waitForURL(/\/library/, { timeout: 30_000 });
    await expect(page.locator('app-my-scores, app-library-home')).toBeVisible({
      timeout: 30_000,
    });

    // Not an error panel, and not a blank page.
    await expect(page.locator('.bootstrap-error, .error-panel')).toHaveCount(0);
    expect(guard.pageErrors).toEqual([]);
  });

  /**
   * `replaceUrl` matters: without it the dead score is the previous history entry, so
   * the first thing a learner presses after being redirected takes them straight back
   * into it.
   */
  test('does not leave the dead score in the back button', async ({ page }) => {
    await page.goto('/library/my-scores');
    await page.waitForSelector('app-my-scores, app-library-home', { timeout: 60_000 });

    await page.goto('/practice/00000000-dead-4000-8000-000000000000');
    await page.waitForURL(/\/library/, { timeout: 30_000 });

    await page.goBack();
    await page.waitForTimeout(1_500);

    expect(page.url()).not.toContain('/practice/');
  });
});

test.describe('the legal documents', () => {
  for (const [route, heading] of [
    ['/legal', 'Legal Notice'],
    ['/privacy', 'Privacy Policy'],
    ['/terms', 'Terms of Service'],
  ] as const) {
    test(`${route} renders its own document`, async ({ page }) => {
      const guard = watchConsole(page);

      await page.goto(route);

      await expect(page.locator('.legal__doc h1')).toHaveText(heading, { timeout: 30_000 });
      expect(guard.report()).toBe('(browser reported nothing)');
    });
  }

  /** The commitment the pass was asked to make, on the page a visitor actually reads. */
  test('the privacy policy promises uploads are never published without consent', async ({
    page,
  }) => {
    await page.goto('/privacy');
    await expect(page.locator('.legal__doc')).toContainText(
      'never published without your explicit consent',
      { timeout: 30_000 },
    );
  });

  test('the footer links to all three', async ({ page }) => {
    await page.goto('/');
    const footer = page.locator('.footer__links');

    await expect(footer.getByRole('link', { name: 'Legal' })).toBeVisible();
    await expect(footer.getByRole('link', { name: 'Privacy' })).toBeVisible();
    await expect(footer.getByRole('link', { name: 'Terms' })).toBeVisible();
  });
});
