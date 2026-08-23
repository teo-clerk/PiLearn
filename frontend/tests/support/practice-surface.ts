import { type Locator, type Page, expect } from '@playwright/test';
import { codeFor, nameToMidi, octaveShiftFor } from './qwerty';

/** How the practice screen looks from outside, in one object. */
export interface SurfaceState {
  /** Pitches the current step wants, read from the note HUD. */
  expected: string[];
  /** OSMD's own cursor, as "left/top". Null when the score has not rendered. */
  cursor: string | null;
  /** The metronome pulse counter. It only moves when the transport does. */
  beat: string | null;
  transport: string | null;
  summaryTitle: string | null;
}

/**
 * The practice surface, addressed the way a learner addresses it.
 *
 * Everything here goes through visible controls and rendered text. Nothing reaches into
 * Angular: a probe that called service methods directly would pass against a component
 * whose template no longer wires those methods to anything, which is most of what these
 * tests exist to catch.
 */
export class PracticeSurface {
  constructor(private readonly page: Page) {}

  // ── Controls ───────────────────────────────────────────────────────────────

  get transportButton(): Locator {
    return this.page.locator('button.play-btn');
  }

  get libraryButton(): Locator {
    return this.page.getByRole('button', { name: /Library/ });
  }

  /** The metronome pulse. `data-beat` is the app's own beat counter. */
  get pulse(): Locator {
    return this.page.locator('.pulse');
  }

  handButton(hand: 'Left' | 'Both' | 'Right'): Locator {
    return this.page.getByRole('button', { name: hand, exact: true });
  }

  chunkButton(which: 'prev' | 'next'): Locator {
    return this.page.locator('.nav-btn', { hasText: which === 'prev' ? '‹ Prev' : 'Next ›' });
  }

  get tempoSlider(): Locator {
    return this.page.locator('.tempo input[type="range"]');
  }

  get summary(): Locator {
    return this.page.locator('.summary');
  }

  async waitUntilReady(): Promise<void> {
    await this.page.waitForSelector('app-practice-control-bar', { timeout: 60_000 });
    // The score, not just the chrome: OSMD renders asynchronously and the cursor is
    // what every advance assertion is measured against.
    await this.page.waitForSelector('#cursorImg-0', { timeout: 60_000 });
  }

  /**
   * Jump to a stage by its position in the roadmap.
   *
   * Setup only, and the one place these tests reach past the UI. The tempo stages sit
   * behind six clean runs of the exercises before them, and grinding those out would
   * make every assertion downstream depend on ~40 correctly-timed keystrokes. Every
   * expectation is still made against rendered DOM.
   *
   * Uses Angular's development-mode global, so it needs the dev server — which is what
   * `npm run serve:e2e` starts.
   */
  async openStage(index: number): Promise<void> {
    const opened = await this.page.evaluate((target) => {
      const global = (window as unknown as {
        ng?: { getComponent(element: Element): { session: { goToStage(index: number): void } } | null };
      }).ng;
      if (!global) return 'no-devtools';

      const host = document.querySelector('app-practice-session-view');
      if (!host) return 'no-host';

      const component = global.getComponent(host);
      if (!component) return 'no-component';

      component.session.goToStage(target);
      return 'ok';
    }, index);

    if (opened !== 'ok') {
      throw new Error(
        `could not open stage ${index}: ${opened}. These tests need the development ` +
          'server (npm run serve:e2e); a production build strips the ng global.',
      );
    }
  }

  async useComputerKeyboard(): Promise<void> {
    await this.page.getByRole('button', { name: /Computer keyboard/ }).click();
    await expect(this.page.locator('.octave__value')).toBeVisible();
  }

  async play(): Promise<void> {
    await this.transportButton.click();
    await expect(this.transportButton).toContainText(/Stop|Counting in/);
  }

  async stop(): Promise<void> {
    await this.transportButton.click();
  }

  /** Close the attempt summary if it is showing, so the next action is not blocked. */
  async dismissSummary(): Promise<void> {
    if ((await this.summary.count()) === 0) return;
    await this.summary.locator('.btn').last().click();
    await expect(this.summary).toHaveCount(0);
  }

  // ── Readings ───────────────────────────────────────────────────────────────

  async state(): Promise<SurfaceState> {
    return this.page.evaluate(() => {
      const text = (selector: string): string | null =>
        document.querySelector(selector)?.textContent?.trim().replace(/\s+/g, ' ') ?? null;

      const cursorElement = document.querySelector<HTMLElement>('#cursorImg-0');

      return {
        expected: [...document.querySelectorAll('app-note-hud .note-chip')].map(
          (chip) => chip.textContent?.trim() ?? '',
        ),
        cursor: cursorElement
          ? `${cursorElement.style.left}/${cursorElement.style.top}`
          : null,
        beat: document.querySelector('.pulse')?.getAttribute('data-beat') ?? null,
        transport: text('button.play-btn'),
        summaryTitle: text('.summary__title'),
      };
    });
  }

  /** Which controls a learner can actually operate right now. */
  async enabledControls(): Promise<Record<string, boolean>> {
    return this.page.evaluate(() => {
      const enabled = (element: Element | null): boolean =>
        element instanceof HTMLButtonElement || element instanceof HTMLInputElement
          ? !element.disabled
          : false;

      const hand = (label: string): boolean =>
        enabled(
          [...document.querySelectorAll('.segmented__option')].find(
            (button) => button.textContent?.trim() === label,
          ) ?? null,
        );

      return {
        leftHand: hand('Left'),
        bothHands: hand('Both'),
        rightHand: hand('Right'),
        tempo: enabled(document.querySelector('.tempo input')),
      };
    });
  }

  // ── Playing ────────────────────────────────────────────────────────────────

  private async currentOctave(): Promise<number> {
    const label = await this.page.locator('.octave__value').textContent();
    return Number((label ?? 'C4').replace('C', ''));
  }

  /**
   * Play one pitch on the computer keyboard, shifting octave first if it is out of
   * reach — which is what a learner does, with the same Z and X keys.
   */
  async playNote(pitchName: string): Promise<void> {
    const midi = nameToMidi(pitchName);
    let octave = await this.currentOctave();

    const shift = octaveShiftFor(midi, octave);
    for (let step = 0; step < Math.abs(shift); step += 1) {
      await this.page.keyboard.press(shift < 0 ? 'KeyZ' : 'KeyX');
    }
    if (shift !== 0) {
      await expect(this.page.locator('.octave__value')).toHaveText(`C${octave + shift}`);
      octave = octave + shift;
    }

    const code = codeFor(midi, octave);
    if (!code) throw new Error(`no key sounds ${pitchName} at C${octave}`);
    await this.page.keyboard.press(code);
  }

  /** Play everything the current step is asking for. */
  async playExpected(): Promise<string[]> {
    const { expected } = await this.state();
    for (const pitch of expected) await this.playNote(pitch);
    return expected;
  }
}
