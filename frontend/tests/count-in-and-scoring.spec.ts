import { type Page, expect, test } from '@playwright/test';
import { watchConsole } from './support/console-guard';
import { PracticeSurface } from './support/practice-surface';

/**
 * The count-in lifecycle and the rhythm scoring loop, end to end.
 *
 * The reported failure: the transport button pinned on "Counting in…", taps sounding
 * but never scoring, accuracy frozen, and a "NEXT E4" HUD on a stage whose whole
 * instruction is "any key". None of that is visible from Karma — the transition is a
 * transport event against a live AudioContext, and the silent-drop bug was precisely
 * that every service behaved while the learner saw nothing.
 *
 * Runs on the demo score, backend-free. The demo's own ladder has no rhythm stage, so
 * one is installed the way `StageLadderBuilder` would emit it — the same shape
 * practice-polish.spec.ts uses.
 */

async function openDemo(page: Page): Promise<PracticeSurface> {
  await page.goto('/practice/demo');
  const surface = new PracticeSurface(page);
  await surface.waitUntilReady();
  return surface;
}

/** Install a rhythm stage at the front of chunk 0, as the backend builder emits one. */
async function installRhythmStage(page: Page): Promise<void> {
  const installed = await page.evaluate(() => {
    const global = (window as unknown as {
      ng?: { getComponent(element: Element): unknown };
    }).ng;
    const host = document.querySelector('app-practice-session-view');
    if (!global || !host) return 'no-host';

    const component = global.getComponent(host) as {
      session: { roadmap(): Record<string, unknown> | null; loadRoadmap(r: unknown): void };
    };
    const roadmap = component.session.roadmap();
    if (!roadmap) return 'no-roadmap';

    const chunks = roadmap['chunks'] as Record<string, unknown>[];
    const first = chunks[0];
    const stages = first['stages'] as Record<string, unknown>[];

    const rhythm = {
      ...stages[0],
      ordinal: 0,
      mode: 'RHYTHM',
      handMode: 'BOTH',
      label: 'Tap the rhythm — any key',
      // A rhythm stage passes on timing alone, exactly as StageLadderBuilder writes it.
      criterion: {
        minPitchAccuracy: 0,
        maxTimingRmsMs: 250,
        consecutiveCleanRuns: 1,
        maxErrorsPerMeasure: 99,
      },
    };

    component.session.loadRoadmap({
      ...roadmap,
      chunks: [{ ...first, stages: [rhythm, ...stages] }, ...chunks.slice(1)],
    });
    return 'ok';
  });

  expect(installed).toBe('ok');
}

/**
 * Rhythm stage, computer keyboard, full printed tempo, loop off.
 *
 * Loop off is load-bearing: it defaults on, and with it on the chunk restarts
 * silently forever and the completion summary never fires. Full tempo keeps the
 * count-in short and the beats close, so the test does not spend a minute tapping.
 */
async function openScoringSurface(page: Page): Promise<PracticeSurface> {
  const surface = await openDemo(page);
  await installRhythmStage(page);
  // `loadRoadmap` replaces the ladder but does not place the cursor; stepping onto the
  // stage does, which is what fills the HUD's "next" reading before Play.
  await surface.openStage(0);
  await surface.useComputerKeyboard();

  await surface.tempoSlider.fill('100');

  const loop = page.getByRole('button', { name: /Loop/ });
  if ((await loop.getAttribute('aria-pressed')) === 'true') await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'false');

  return surface;
}

function beatNumber(page: Page): Promise<number> {
  return page.evaluate(
    () => Number(document.querySelector('.pulse')?.getAttribute('data-beat') ?? '0'),
  );
}

/** Resolve at the next metronome beat, or when the attempt summary appears. */
async function nextBeatOrSummary(
  page: Page,
  after: number,
): Promise<{ beat: number; done: boolean }> {
  const handle = await page.waitForFunction(
    (previous) => {
      const beat = Number(document.querySelector('.pulse')?.getAttribute('data-beat') ?? '0');
      const done = document.querySelector('.summary') !== null;
      return done || beat > previous ? { beat, done } : null;
    },
    after,
    { timeout: 20_000 },
  );
  return handle.jsonValue() as Promise<{ beat: number; done: boolean }>;
}

test.describe.serial('count-in and scoring', () => {
  test('counts in, transitions on its own, scores taps, and completes the stage', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const guard = watchConsole(page);
    const surface = await openScoringSurface(page);

    const accuracy = page.locator('.readouts .readout[data-band]');
    const tallyScore = page.locator('app-hit-feedback .tally__score');

    // The rhythm HUD before anything runs: "ANY KEY", not a pitch to hunt for, and no
    // blue expected-key highlights contradicting the instruction on screen.
    await expect(page.locator('app-note-hud')).toContainText('ANY KEY');
    await expect(page.locator('.key--expected')).toHaveCount(0);
    await expect(accuracy).toContainText('—');
    await expect(accuracy).toHaveAttribute('data-band', 'idle');

    // 1. Play starts the count-in and the button says so.
    await surface.transportButton.click();
    await expect(surface.transportButton).toContainText('Counting in');

    // 2. A tap during the count-in is declined VISIBLY — the toast says why — and
    //    scores nothing. This used to vanish without a trace.
    await page.keyboard.press('KeyA');
    await expect(page.locator('app-hit-feedback .toast--notice')).toContainText(/count-in/i, {
      timeout: 1_000,
    });
    await expect(tallyScore).toHaveText('0');
    await expect(accuracy).toContainText('—');

    // 3. The count-in ends BY ITSELF: the flip is a transport event at beat 1, and no
    //    input of any kind happens between the assertion above and this one. A pinned
    //    "Counting in…" — the reported bug — fails here.
    await expect(surface.transportButton).toContainText('Stop');
    await expect(surface.transportButton).not.toContainText('Counting in');

    // 4. A tap on the beat scores: verdict pill, points, live accuracy. `data-beat`
    //    only moves once real playback is underway (count-in clicks are one-off sound
    //    events), so the first increment IS beat 1.
    await page.waitForFunction(
      () => Number(document.querySelector('.pulse')?.getAttribute('data-beat') ?? '0') >= 1,
      undefined,
      { timeout: 15_000 },
    );
    await page.keyboard.press('KeyA');

    await expect(page.locator('app-note-hud .pill')).toBeVisible();
    await expect(page.locator('app-note-hud .pill')).toHaveClass(/pill--good|pill--timing/);
    await expect(tallyScore).toHaveText(/[1-9]/);
    await expect(accuracy).toContainText('%');

    // 5. Tap along until the chunk plays out. The transport owns the cursor — the taps
    //    score against it — and with loop off the summary must fire at the end.
    let beat = await beatNumber(page);
    while ((await surface.summary.count()) === 0) {
      const next = await nextBeatOrSummary(page, beat);
      if (next.done) break;
      beat = next.beat;
      await page.keyboard.press('KeyA');
    }

    await expect(surface.summary).toBeVisible();
    await expect(page.locator('.summary__title')).not.toBeEmpty();

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  /**
   * The stranded-flag family: every historical wedge (loop re-entry, a swallowed
   * throw, a cancelled timer) ended with a dead button behind "Counting in…". Stopping
   * mid count-in must hand back a live Play button and a lowered flag.
   */
  test('stop during the count-in returns a live Play button', async ({ page }) => {
    const guard = watchConsole(page);
    const surface = await openScoringSurface(page);

    await surface.transportButton.click();
    await expect(surface.transportButton).toContainText('Counting in');

    await surface.transportButton.click();

    await expect(surface.transportButton).toContainText('Play');
    const countingIn = await page.evaluate(() => {
      const global = (window as unknown as {
        ng?: { getComponent(element: Element): unknown };
      }).ng;
      const host = document.querySelector('app-practice-session-view');
      if (!global || !host) throw new Error('the practice surface is not mounted');
      const component = global.getComponent(host) as { isCountingIn(): boolean };
      return component.isCountingIn();
    });
    expect(countingIn).toBe(false);

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });
});
