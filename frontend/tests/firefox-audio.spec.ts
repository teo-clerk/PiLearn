import { type Page, expect, test } from '@playwright/test';
import { watchConsole } from './support/console-guard';

/**
 * Sound, in Firefox.
 *
 * Everything the app plays was silent there, and nothing said so. Tone constructs a
 * `Listener` for every context it is handed and reads nine AudioParams off
 * `rawContext.listener`; Firefox implements none of them — it still has only the
 * deprecated `setPosition()` — so Tone asserted "param must be an AudioParam" and
 * `Tone.setContext` threw. After that the soundfont never loaded, the transport never
 * started, and `unlock()` rejected, so the "click to enable audio" button did nothing.
 *
 * The native context reported `running` throughout, which is why the app never noticed:
 * the one signal it had for "audio is blocked" was the one thing that looked healthy.
 *
 * The demo score is used so this runs with no backend, database or OMR pipeline.
 */

/** Open the demo on a stage that actually runs a transport. */
async function openFlowStage(page: Page): Promise<void> {
  await page.goto('/practice/demo');
  await page.waitForSelector('app-practice-control-bar', { timeout: 60_000 });

  const opened = await page.evaluate(() => {
    const global = (window as unknown as {
      ng?: {
        getComponent(el: Element): {
          session: {
            allStages(): { stage: { mode: string }; globalIndex: number }[];
            goToStage(index: number): void;
          };
        } | null;
      };
    }).ng;
    if (!global) return 'no-devtools';

    const host = document.querySelector('app-practice-session-view');
    if (!host) return 'no-host';

    const component = global.getComponent(host);
    if (!component) return 'no-component';

    const flow = component.session.allStages().find((s) => s.stage.mode === 'FLOW');
    if (!flow) return 'no-flow-stage';

    component.session.goToStage(flow.globalIndex);
    return 'ok';
  });

  // The opening stages are Wait-for-Me, which by design schedule no transport at all.
  // An audio assertion there passes whether or not audio works.
  expect(opened, 'could not reach a stage with a transport').toBe('ok');
}

test.describe('Firefox audio', () => {
  test('the transport runs, so the app is not silently mute', async ({ page }) => {
    const guard = watchConsole(page);
    await openFlowStage(page);

    await page.locator('button.play-btn').click();
    await page.waitForTimeout(5_000);

    // `data-beat` is written from a callback scheduled on Tone's transport. It only
    // moves if the context initialised, the transport started, and the clock advanced —
    // the three things that all failed together here.
    const beat = await page.locator('.pulse').getAttribute('data-beat');
    expect(Number(beat), 'the transport never advanced').toBeGreaterThan(0);

    expect(guard.pageErrors).toEqual([]);
  });

  /**
   * The specific assertion that broke. Tone's context has to be usable, not merely
   * constructed — `Tone.setContext` throwing left a half-initialised one behind.
   */
  test('the shared context carries the listener params Tone demands', async ({ page }) => {
    await openFlowStage(page);
    await page.locator('button.play-btn').click();
    await page.waitForTimeout(2_000);

    const listener = await page.evaluate(() => {
      const global = (window as unknown as {
        ng?: { getComponent(el: Element): Record<string, never> | null };
      }).ng;
      const host = document.querySelector('app-practice-session-view');
      if (!global || !host) return null;

      const component = global.getComponent(host) as unknown as {
        audio: { audio: { audioContext?: AudioContext } };
      } | null;
      const context = component?.audio.audio.audioContext;
      if (!context) return null;

      const raw = context.listener as unknown as Record<string, unknown>;
      const axes = [
        'positionX', 'positionY', 'positionZ',
        'forwardX', 'forwardY', 'forwardZ',
        'upX', 'upY', 'upZ',
      ];
      return {
        state: context.state,
        // Every one of the nine, and every one a genuine AudioParam — Tone asserts on
        // the type, so an object that merely looks the part would fail the same way.
        allPresent: axes.every((axis) => raw[axis] instanceof AudioParam),
      };
    });

    expect(listener, 'the app never built a shared context').not.toBeNull();
    expect(listener?.allPresent, 'Tone would assert on this context').toBe(true);
    expect(listener?.state).toBe('running');
  });

  /**
   * The banner is a `<button>`, so a keyboard reaches it without any extra binding —
   * Enter and Space both dispatch a click, and that click carries user activation.
   * Asserted because the alternative, a clickable `<div>`, is a change away and would
   * strand anyone not using a mouse with no way to turn sound on.
   */
  test('the audio banner, when shown, is reachable by keyboard', async ({ page }) => {
    await page.goto('/practice/demo');
    await page.waitForSelector('app-practice-control-bar', { timeout: 60_000 });

    const banner = page.locator('.alert--action');
    if ((await banner.count()) === 0) {
      // Firefox let the context run without a gesture, so there is nothing to unlock.
      // Not a failure — but the control must still be a real button when it does appear.
      test.skip(true, 'audio was not blocked in this run');
      return;
    }

    await expect(banner).toHaveJSProperty('tagName', 'BUTTON');
    await banner.focus();
    await page.keyboard.press('Enter');

    await expect(banner).toHaveCount(0, { timeout: 10_000 });
  });
});
