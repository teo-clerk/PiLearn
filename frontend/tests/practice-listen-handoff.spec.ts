import { type Locator, type Page, expect, test } from "@playwright/test";
import { watchConsole } from "./support/console-guard";
import { PracticeSurface } from "./support/practice-surface";

/**
 * The Listen → Play handoff.
 *
 * A demonstration and an attempt share one transport, one cursor and one wait gate.
 * Listen drives all three and then tears them down; Play has to rebuild them from a
 * known-good state. The failure guarded against here is not a crash — it is a cursor
 * and a gate left on different steps, which reads to a learner as a step that will not
 * advance however many times they play the right note.
 *
 * Karma cannot see any of it: there is no transport to run and no OSMD cursor to strand.
 *
 * The Listen controls are addressed locally rather than through `PracticeSurface` so
 * this spec adds no tracked file to the repository.
 */

async function openDemo(page: Page): Promise<void> {
  await page.goto("/practice/demo");
  await page.waitForSelector("app-practice-control-bar", { timeout: 60_000 });
}

/** The Listen toggle: reads "Listen" when idle, "Listening…" while demonstrating. */
function listenButton(page: Page): Locator {
  return page.locator("button.ctl--listen");
}

async function startListening(page: Page): Promise<void> {
  await listenButton(page).click();
  await expect(listenButton(page)).toContainText(/Listening/);
}

async function stopListening(page: Page): Promise<void> {
  await listenButton(page).click();
  await expect(listenButton(page)).not.toContainText(/Listening/);
}

type Probe = {
  session: {
    practiceMode(): string;
    isPlaying(): boolean;
  };
  audio: { isListening(): boolean };
  /** Step position, 0..1 — the only reading that identifies a step uniquely. */
  cursor: { progress(): number };
};

async function probe<T>(page: Page, read: (component: Probe) => T): Promise<T> {
  return page.evaluate((source) => {
    const global = (
      window as unknown as {
        ng?: { getComponent(element: Element): unknown };
      }
    ).ng;
    const host = document.querySelector("app-practice-session-view");
    if (!global || !host)
      throw new Error("the practice surface is not mounted");
    const component = global.getComponent(host) as unknown;
    // eslint-disable-next-line no-eval
    return eval(`(${source})`)(component) as T;
  }, read.toString());
}

/**
 * Move to the first Wait-for-Me stage.
 *
 * Only WAIT advances the cursor from the learner's own playing, so it is the only mode
 * in which "the step did not advance on a correct note" is even expressible. FLOW and
 * RHYTHM are carried by the transport and would advance whether the gate was armed
 * correctly or not — they would hide the very defect under test.
 */
async function openFirstWaitStage(
  page: Page,
  surface: PracticeSurface,
): Promise<number> {
  for (let index = 0; index < 8; index += 1) {
    await surface.openStage(index);
    if ((await probe(page, (c) => c.session.practiceMode())) === "WAIT")
      return index;
  }
  throw new Error("no Wait-for-Me stage on the demo roadmap");
}

async function arrive(page: Page): Promise<PracticeSurface> {
  const surface = new PracticeSurface(page);
  await openDemo(page);
  await surface.waitUntilReady();
  await surface.useComputerKeyboard();
  await openFirstWaitStage(page, surface);
  return surface;
}

test.describe.serial("Listen to Play handoff", () => {
  test("a correct note advances the step after a demonstration has run", async ({
    page,
  }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);

    // Stopping by hand rather than letting the demonstration finish is the tighter
    // case: the teardown runs while the transport is still scheduled.
    await startListening(page);
    expect(await probe(page, (c) => c.audio.isListening())).toBe(true);
    await stopListening(page);

    await surface.play();
    expect(await probe(page, (c) => c.session.isPlaying())).toBe(true);

    const before = await probe(page, (c) => c.cursor.progress());
    expect((await surface.state()).expected.length).toBeGreaterThan(0);

    await surface.playExpected();

    await expect
      .poll(async () => probe(page, (c) => c.cursor.progress()), {
        timeout: 5_000,
      })
      .toBeGreaterThan(before);

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  test("the whole chunk can be completed after a demonstration", async ({
    page,
  }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);

    await startListening(page);
    await stopListening(page);
    await surface.play();

    // The bound is a stop condition, not an expectation: a chunk needing more steps
    // than this has changed shape and the test should be revisited, not loop silently.
    let steps = 0;
    let previous = -1;
    for (; steps < 60; steps += 1) {
      const { expected, summaryTitle } = await surface.state();
      if (summaryTitle) break;
      if (expected.length === 0) break;

      // Position, not pitch. Consecutive steps can legitimately want the same note —
      // a repeated G is two steps — so a pitch signature cannot tell a frozen step
      // from a repeat, and asserting on it reports the music as a bug.
      const at = await probe(page, (c) => c.cursor.progress());
      expect(at, `step ${steps} did not advance`).toBeGreaterThan(previous);
      previous = at;

      await surface.playExpected();
    }

    expect(steps, "the chunk never completed").toBeLessThan(60);
    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  /**
   * Play pressed while the demonstration is still starting.
   *
   * `startListening` awaits the soundfont and then the audio context, and only checks
   * afterwards whether it was superseded. A Play landing inside that window has to win:
   * the learner pressed it last. The failure mode is Listen's teardown running after
   * Play's setup and stopping an attempt it never knew about.
   */
  test("Play wins when pressed before the demonstration has started", async ({
    page,
  }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);

    // Deliberately not awaiting "Listening…": the point is to interleave the two.
    await listenButton(page).click();
    await surface.transportButton.click();

    await expect
      .poll(async () => probe(page, (c) => c.session.isPlaying()), {
        timeout: 5_000,
      })
      .toBe(true);
    expect(await probe(page, (c) => c.audio.isListening())).toBe(false);

    const before = await probe(page, (c) => c.cursor.progress());
    await surface.playExpected();

    await expect
      .poll(async () => probe(page, (c) => c.cursor.progress()), {
        timeout: 5_000,
      })
      .toBeGreaterThan(before);

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  /**
   * Play after the demonstration has run all the way to its end.
   *
   * The natural end takes a different path from the Stop button: it tears the transport
   * down from inside a scheduled callback and leaves the cursor where the music
   * finished — the end of the chunk, not the start.
   */
  test("a demonstration played to the end still hands over to Play", async ({
    page,
  }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);

    await startListening(page);
    await expect
      .poll(async () => probe(page, (c) => c.audio.isListening()), {
        timeout: 60_000,
      })
      .toBe(false);

    await surface.play();

    const before = await probe(page, (c) => c.cursor.progress());
    await surface.playExpected();

    await expect
      .poll(async () => probe(page, (c) => c.cursor.progress()), {
        timeout: 5_000,
      })
      .toBeGreaterThan(before);

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });
});
