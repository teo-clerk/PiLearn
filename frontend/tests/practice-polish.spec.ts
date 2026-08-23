import { type Page, expect, test } from '@playwright/test';
import { watchConsole } from './support/console-guard';
import { PracticeSurface } from './support/practice-surface';

/**
 * The pedagogy pass, in a real browser.
 *
 * Three of these cannot be seen from Karma. Listen mode is a transport that runs where
 * there was none, hand selection on a rhythm stage is a control whose meaning changes
 * with the stage, and the timing offset is a property of Tone's clock against a live
 * AudioContext — a detached fixture has no clock to be ahead of.
 */

/** Index of the first stage that runs a transport on the demo score. */
const FIRST_TEMPO_STAGE = 3;

async function openDemo(page: Page): Promise<void> {
  await page.goto('/practice/demo');
  await page.waitForSelector('app-practice-control-bar', { timeout: 60_000 });
}

/** The practice component, reached through Angular's development-mode global. */
type Probe = {
  session: {
    isPlaying(): boolean;
    practiceMode(): string;
    handMode(): string;
    currentStage(): { globalIndex: number } | null;
    perfectWindowMs(): number;
    setInputProfile(profile: string): void;
    played(): readonly unknown[];
    loadRoadmap(roadmap: unknown): void;
    roadmap(): unknown;
  };
  audio: { isListening(): boolean; currentSeconds(): number };
};

async function probe<T>(page: Page, read: (component: Probe) => T): Promise<T> {
  return page.evaluate((source) => {
    const global = (window as unknown as {
      ng?: { getComponent(element: Element): unknown };
    }).ng;
    const host = document.querySelector('app-practice-session-view');
    if (!global || !host) throw new Error('the practice surface is not mounted');

    // eslint-disable-next-line no-new-func
    const read = new Function(`return (${source})`)() as (c: unknown) => unknown;
    return read(global.getComponent(host)) as never;
  }, read.toString());
}

test.describe('Listen mode', () => {
  test('offers a Listen button beside Play', async ({ page }) => {
    await openDemo(page);

    const listen = page.locator('button.ctl--listen');
    await expect(listen).toBeVisible();
    await expect(listen).toBeEnabled();
  });

  /**
   * The demo opens on a Wait-for-Me stage, which by design schedules no transport at
   * all — the learner's own playing is the clock. That is exactly where hearing the
   * exercise is most wanted, and it is the case a naive implementation misses.
   */
  test('plays the exercise through on a stage that has no transport', async ({ page }) => {
    const guard = watchConsole(page);
    await openDemo(page);

    expect(await probe(page, (c) => c.session.practiceMode())).toBe('WAIT');

    await page.locator('button.ctl--listen').click();
    await expect(page.locator('button.ctl--listen')).toContainText('Listening');

    await page.waitForTimeout(3_000);

    const beat = await page.locator('.pulse').getAttribute('data-beat');
    expect(Number(beat), 'the demonstration never started a clock').toBeGreaterThan(0);

    expect(guard.pageErrors).toEqual([]);
  });

  /** A demonstration is not an attempt: nothing is recorded and nothing is scored. */
  test('opens no attempt and scores nothing', async ({ page }) => {
    await openDemo(page);
    await page.locator('button.ctl--listen').click();
    await page.waitForTimeout(2_000);

    const state = await probe(page, (c) => ({
      listening: c.audio.isListening(),
      playing: c.session.isPlaying(),
      notes: c.session.played().length,
    }));

    expect(state.listening).toBe(true);
    // The one that matters: with an attempt open, every one of these keypresses would
    // be graded, and the learner would be marked down for listening.
    expect(state.playing).toBe(false);
    expect(state.notes).toBe(0);
    await expect(page.locator('.summary')).toHaveCount(0);
  });

  test('stops when asked, and gives the transport back to Play', async ({ page }) => {
    await openDemo(page);
    const listen = page.locator('button.ctl--listen');
    await listen.click();
    await expect(listen).toContainText('Listening');

    await listen.click();

    await expect(listen).toHaveText(/^\s*♫\s*Listen\s*$/);
    expect(await probe(page, (c) => c.audio.isListening())).toBe(false);
    await expect(page.locator('button.play-btn')).toBeEnabled();
  });
});

test.describe('the transport clock', () => {
  /**
   * The offset that made every QWERTY press late.
   *
   * `Tone.Draw` fires at the exact audio time of its event, so a draw callback is the
   * moment the sound reaches the speakers. `Transport.seconds` read at that instant is a
   * lookahead — a tenth of a second by default — further on, because Tone reads its
   * position at `currentTime + lookAhead` so it has room to schedule. The service now
   * takes that back off, so what it reports is the sound, not the schedule.
   */
  test('reports the sound the learner is hearing, not the schedule', async ({ page }) => {
    await openDemo(page);
    await new PracticeSurface(page).openStage(FIRST_TEMPO_STAGE);

    await page.locator('button.play-btn').click();
    await page.waitForTimeout(3_000);

    const reading = await page.evaluate(() => {
      const global = (window as unknown as {
        ng?: { getComponent(element: Element): unknown };
      }).ng;
      const host = document.querySelector('app-practice-session-view');
      if (!global || !host) return null;

      const component = global.getComponent(host) as {
        audio: {
          currentSeconds(): number;
          audio: { getCurrentTime(): number; lookAheadSeconds(): number };
        };
      };

      const raw = component.audio.audio.getCurrentTime();
      const reported = component.audio.currentSeconds();
      return { raw, reported, lookAhead: component.audio.audio.lookAheadSeconds() };
    });

    expect(reading, 'the surface never built a transport').not.toBeNull();
    expect(reading!.lookAhead, 'Tone schedules ahead; there is nothing to correct')
      .toBeGreaterThan(0);
    // The whole fix, in one number.
    expect(reading!.raw - reading!.reported).toBeCloseTo(reading!.lookAhead, 3);
  });

  /**
   * A learner with no instrument is the default case, not the exception: the surface
   * opens on TOUCH and stays there until a device appears. So the relaxed window has to
   * be what they get without touching anything, and picking the computer keyboard must
   * not narrow it.
   */
  test('grades a computer keyboard more forgivingly than an instrument', async ({ page }) => {
    await openDemo(page);

    const onArrival = await probe(page, (c) => c.session.perfectWindowMs());

    await page.getByRole('button', { name: /Computer keyboard/ }).click();
    const qwerty = await probe(page, (c) => c.session.perfectWindowMs());

    const midi = await probe(page, (c) => {
      c.session.setInputProfile('MIDI');
      return c.session.perfectWindowMs();
    });

    expect(qwerty).toBe(onArrival);
    expect(qwerty).toBeGreaterThan(midi);
  });
});

test.describe('hands in the rhythm warm-up', () => {
  /**
   * The demo mirrors the intermediate ladder, which has no rhythm stage — so one is
   * installed here. That is the stage a complete beginner opens every exercise on, and
   * the selector on it was effectively locked to "Both": the buttons were live, but
   * pressing Left left rhythm practice altogether for the chunk's hands-separate drill.
   */
  async function openRhythmStage(page: Page): Promise<void> {
    await openDemo(page);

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

      // A rhythm stage exactly as `StageLadderBuilder` emits one: BOTH hands, because a
      // pulse has no hands — which is what made the selector look locked.
      const rhythm = {
        ...stages[0],
        ordinal: 0,
        mode: 'RHYTHM',
        handMode: 'BOTH',
        label: 'Tap the rhythm — any key',
      };

      component.session.loadRoadmap({
        ...roadmap,
        chunks: [{ ...first, stages: [rhythm, ...stages] }, ...chunks.slice(1)],
      });
      return 'ok';
    });

    expect(installed).toBe('ok');
  }

  test('offers all three hands, and every one of them is live', async ({ page }) => {
    await openRhythmStage(page);

    expect(await probe(page, (c) => c.session.practiceMode())).toBe('RHYTHM');

    const controls = await new PracticeSurface(page).enabledControls();
    expect({
      leftHand: controls['leftHand'],
      bothHands: controls['bothHands'],
      rightHand: controls['rightHand'],
    }).toEqual({ leftHand: true, bothHands: true, rightHand: true });
  });

  test('tapping one hand stays on the rhythm stage', async ({ page }) => {
    await openRhythmStage(page);

    const before = await probe(page, (c) => c.session.currentStage()?.globalIndex ?? -1);

    await page.getByRole('button', { name: 'Left', exact: true }).click();

    const after = await probe(page, (c) => ({
      stage: c.session.currentStage()?.globalIndex ?? -1,
      mode: c.session.practiceMode(),
      hand: c.session.handMode(),
    }));

    expect(after.hand).toBe('LEFT');
    // Both halves matter: the hand changed AND the learner is still tapping a rhythm.
    expect(after.mode).toBe('RHYTHM');
    expect(after.stage).toBe(before);
  });
});

test.describe('the guide track in the rhythm warm-up', () => {
  /**
   * Isolating a hand's rhythm is only useful if the other hand is audible — otherwise
   * the learner is tapping into silence with nothing to place the pulse against. The
   * guide used to be skipped outright on rhythm stages, which was invisible while the
   * stage was permanently BOTH and became a dead control the moment it was not.
   */
  test('becomes available once a single hand is chosen', async ({ page }) => {
    await openDemo(page);

    await page.evaluate(() => {
      const global = (window as unknown as {
        ng?: { getComponent(element: Element): unknown };
      }).ng;
      const host = document.querySelector('app-practice-session-view');
      if (!global || !host) throw new Error('not mounted');

      const component = global.getComponent(host) as {
        session: { roadmap(): Record<string, unknown> | null; loadRoadmap(r: unknown): void };
      };
      const roadmap = component.session.roadmap() as Record<string, unknown>;
      const chunks = roadmap['chunks'] as Record<string, unknown>[];
      const stages = chunks[0]['stages'] as Record<string, unknown>[];
      const rhythm = { ...stages[0], ordinal: 0, mode: 'RHYTHM', handMode: 'BOTH' };

      component.session.loadRoadmap({
        ...roadmap,
        chunks: [{ ...chunks[0], stages: [rhythm, ...stages] }, ...chunks.slice(1)],
      });
    });

    const guide = page.getByRole('button', { name: /Guide/ });
    // Both hands: there is no opposing hand, so there is nothing to play.
    await expect(guide).toBeDisabled();

    await page.getByRole('button', { name: 'Left', exact: true }).click();
    await expect(guide).toBeEnabled();
  });
});
