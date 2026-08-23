import type { Page } from '@playwright/test';

export interface ConsoleGuard {
  /** Uncaught exceptions — the ones that blank the page. */
  readonly pageErrors: string[];
  /** `console.error` output, including failed resource loads. */
  readonly consoleErrors: string[];
  /** Everything, newest last, for an assertion message. */
  report(): string;
  clear(): void;
}

/**
 * Capture what the browser complains about.
 *
 * A gray screen is an uncaught exception thrown out of a lifecycle hook: Angular's
 * error handler logs it and the render tree stops. Nothing about that reaches the DOM
 * assertions, so without this a crashed page and an empty one look identical.
 */
export function watchConsole(page: Page): ConsoleGuard {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (error) => {
    pageErrors.push(error.stack ?? error.message);
  });

  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  return {
    pageErrors,
    consoleErrors,
    clear(): void {
      pageErrors.length = 0;
      consoleErrors.length = 0;
    },
    report(): string {
      const lines = [
        ...pageErrors.map((error) => `[pageerror] ${error}`),
        ...consoleErrors.map((error) => `[console.error] ${error}`),
      ];
      return lines.length === 0 ? '(browser reported nothing)' : lines.join('\n');
    },
  };
}
