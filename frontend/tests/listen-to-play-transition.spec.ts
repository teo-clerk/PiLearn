import { type Locator, type Page, expect, test } from "@playwright/test";
import { watchConsole } from "./support/console-guard";
import { PracticeSurface } from "./support/practice-surface";

/**
 * Listen → Play, and what one key press is worth once the attempt is running.
 *
 * The defect guarded against: a cursor frozen on the first step while every press of the
 * same key scored again — "+50 late", a 170× streak, 8,650 points on Bar 1 Step 1, and a
 * chunk that never ended. Two things had to be true for that: the transport was never
 * rewound before a chunk was scheduled onto it (so from the first loop pass on, every
 * scheduled event lay in the past), and nothing limited a step to one scored hit.
 *
 * `practice-listen-handoff.spec.ts` covers the cursor/gate handoff on Wait-for-Me stages.
 * This spec covers the rest: the score, the streak, the loop pass — which needs a
 * transport, so a FLOW stage — the hand toggle, and the summary at the end.
 *
 * Karma sees none of it: no transport, no OSMD cursor, no rendered tally.
 */

async function openDemo(page: Page): Promise<void> {
  await page.goto("/practice/demo");
  await page.waitForSelector("app-practice-control-bar", { timeout: 60_000 });
}

function listenButton(page: Page): Locator {
  return page.locator("button.ctl--listen");
}

function loopButton(page: Page): Locator {
  return page.locator("button.ctl--toggle", { hasText: "Loop" });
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
    handMode(): string;
    isPlaying(): boolean;
    loopEnabled(): boolean;
    allStages(): { chunk: { ordinal: number } }[];
  };
  audio: { isListening(): boolean };
  feedback: { score(): number; streak(): number };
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

/** The score as the learner sees it, from the rendered tally. */
async function shownScore(page: Page): Promise<number> {
  const text = await page.locator("app-hit-feedback .tally__score").textContent();
  return Number((text ?? "0").replace(/\D/g, ""));
}

async function progress(page: Page): Promise<number> {
  return probe(page, (c) => c.cursor.progress());
}

/**
 * The first stage of the demo roadmap in the given mode.
 *
 * The demo ladder mirrors the backend's INTERMEDIATE ladder: hands-separate and
 * both-hands Wait-for-Me first, then FLOW at the start tempo, then a tempo ramp. Which
 * index each lands on is the roadmap's business, not this spec's.
 */
async function openFirstStage(
  page: Page,
  surface: PracticeSurface,
  mode: "WAIT" | "FLOW",
  handMode: "RIGHT" | "LEFT" | "BOTH" = "RIGHT",
): Promise<number> {
  for (let index = 0; index < 12; index += 1) {
    await surface.openStage(index);
    const current = await probe(page, (c) => ({
      mode: c.session.practiceMode(),
      hand: c.session.handMode(),
    }));
    if (current.mode === mode && current.hand === handMode) return index;
  }
  throw new Error(`no ${handMode} ${mode} stage on the demo roadmap`);
}

async function arrive(page: Page): Promise<PracticeSurface> {
  const surface = new PracticeSurface(page);
  await openDemo(page);
  await surface.waitUntilReady();
  await surface.useComputerKeyboard();
  return surface;
}

/** Play every step until the summary shows. Bounded: a runaway is a bug, not a wait. */
async function playThrough(page: Page, surface: PracticeSurface): Promise<void> {
  let previous = -1;
  for (let steps = 0; steps < 60; steps += 1) {
    const { expected, summaryTitle } = await surface.state();
    if (summaryTitle) return;
    if (expected.length === 0) break;

    const at = await progress(page);
    expect(at, `step ${steps} did not advance`).toBeGreaterThan(previous);
    previous = at;

    await surface.playExpected();
  }
  await expect(surface.summary, "the chunk never completed").toBeVisible({
    timeout: 5_000,
  });
}

test.describe.serial("Listen to Play transition", () => {
  test("the first step advances after a demonstration was stopped by hand", async ({
    page,
  }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);
    await openFirstStage(page, surface, "WAIT");

    await startListening(page);
    expect(await probe(page, (c) => c.audio.isListening())).toBe(true);
    // Long enough for the demonstration to have scheduled and moved the cursor: the
    // teardown then has real scheduled state to tear down.
    await page.waitForTimeout(2_000);
    await stopListening(page);

    await surface.play();
    expect(await probe(page, (c) => c.session.isPlaying())).toBe(true);

    const before = await progress(page);
    expect((await surface.state()).expected.length).toBeGreaterThan(0);
    await surface.playExpected();

    await expect.poll(() => progress(page), { timeout: 5_000 }).toBeGreaterThan(before);
    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  /**
   * The reported numbers, in miniature. A chord step is used because a single-note step
   * moves on at the first correct press, after which a repeat is legitimately the next
   * step's note; on a chord the step stays put until every note has sounded, so every
   * repeat is scored against the same step.
   */
  test("pressing a key ten times inside one step scores it once", async ({ page }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);
    await openFirstStage(page, surface, "WAIT", "BOTH");
    await surface.play();

    // Walk to the first step that wants more than one pitch.
    let expected: string[] = [];
    for (let steps = 0; steps < 40; steps += 1) {
      expected = (await surface.state()).expected;
      if (expected.length >= 2) break;
      expect(expected.length, "ran out of steps looking for a chord").toBeGreaterThan(0);
      await surface.playExpected();
    }
    expect(expected.length, "the demo chunk has no chord step").toBeGreaterThanOrEqual(2);

    const scoreBefore = await probe(page, (c) => c.feedback.score());
    const at = await progress(page);

    for (let press = 0; press < 10; press += 1) await surface.playNote(expected[0]);

    expect(await probe(page, (c) => c.feedback.score())).toBe(scoreBefore + 100);
    expect(await probe(page, (c) => c.feedback.streak())).toBeLessThanOrEqual(
      scoreBefore / 100 + 1,
    );
    expect(await shownScore(page)).toBe(scoreBefore + 100);
    expect(await progress(page)).toBe(at);

    // The rest of the chord is still owed, and completes the step.
    for (const pitch of expected.slice(1)) await surface.playNote(pitch);
    await expect.poll(() => progress(page), { timeout: 5_000 }).toBeGreaterThan(at);
    expect(await probe(page, (c) => c.feedback.score())).toBe(
      scoreBefore + 100 * expected.length,
    );

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  /**
   * The actual freeze. Loop is on by default, and a loop pass re-enters the transport
   * without a stop. On the second pass every scheduled event used to lie in the past:
   * the cursor sat on the first step for good, and every press scored against it.
   */
  test("the cursor keeps moving on the second loop pass", async ({ page }) => {
    test.setTimeout(240_000);
    const guard = watchConsole(page);
    const surface = await arrive(page);
    await openFirstStage(page, surface, "FLOW", "BOTH");
    expect(await probe(page, (c) => c.session.loopEnabled())).toBe(true);

    await surface.play();
    const start = await progress(page);

    // First pass: the cursor gets going...
    await expect
      .poll(() => progress(page), { timeout: 30_000 })
      .toBeGreaterThan(start + 0.05);
    const wellIn = await progress(page);

    // ...reaches the end, and the pass restarts from the top.
    await expect
      .poll(() => progress(page), { timeout: 90_000 })
      .toBeLessThan(wellIn);
    const restarted = await progress(page);

    // Second pass: it has to keep moving. This is what froze.
    await expect
      .poll(() => progress(page), { timeout: 30_000 })
      .toBeGreaterThan(restarted);

    // And a key held down on one step is still worth one hit, not one per press.
    const scoreBefore = await probe(page, (c) => c.feedback.score());
    const stepBefore = await progress(page);
    for (let press = 0; press < 5; press += 1) await page.keyboard.press("KeyA");
    const stepAfter = await progress(page);
    const delta = (await probe(page, (c) => c.feedback.score())) - scoreBefore;
    // At most one hit per step touched — two if the cursor moved on mid-burst.
    expect(delta).toBeLessThanOrEqual(stepAfter === stepBefore ? 100 : 200);

    await surface.stop();
    await surface.dismissSummary();
    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  /**
   * A hand toggle is a stage change. Switching after a demonstration must leave the
   * new stage's cursor and gate pointed at the same step, with nothing scheduled behind.
   */
  test("Play works after a demonstration followed by a hand toggle", async ({
    page,
  }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);
    await openFirstStage(page, surface, "WAIT", "RIGHT");

    await startListening(page);
    await stopListening(page);

    await surface.handButton("Left").click();
    await expect.poll(() => probe(page, (c) => c.session.handMode())).toBe("LEFT");
    expect(await probe(page, (c) => c.session.practiceMode())).toBe("WAIT");

    await surface.play();
    const before = await progress(page);
    expect((await surface.state()).expected.length).toBeGreaterThan(0);
    await surface.playExpected();

    await expect.poll(() => progress(page), { timeout: 5_000 }).toBeGreaterThan(before);
    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  test("playing the whole chunk after a demonstration ends in the summary", async ({
    page,
  }) => {
    const guard = watchConsole(page);
    const surface = await arrive(page);
    await openFirstStage(page, surface, "WAIT");

    await startListening(page);
    await page.waitForTimeout(2_000);
    await stopListening(page);
    await surface.play();

    await playThrough(page, surface);

    await expect(surface.summary).toBeVisible();
    await expect(surface.summary.locator(".summary__title")).toHaveText(/Clean run/);
    await expect(surface.summary.locator(".btn")).toContainText([/Try again/]);
    await surface.dismissSummary();

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });

  /** With loop off, the end of a transport-driven chunk is the end of the attempt. */
  test("a FLOW chunk played to its end shows the summary when loop is off", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const guard = watchConsole(page);
    const surface = await arrive(page);
    await openFirstStage(page, surface, "FLOW", "BOTH");

    await loopButton(page).click();
    await expect(loopButton(page)).toHaveAttribute("aria-pressed", "false");

    await surface.play();
    await expect(surface.summary).toBeVisible({ timeout: 90_000 });
    expect(await probe(page, (c) => c.session.isPlaying())).toBe(false);
    await surface.dismissSummary();

    expect(guard.pageErrors, guard.report()).toEqual([]);
  });
});
