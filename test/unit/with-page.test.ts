import type { BrowserContext, Page } from 'puppeteer';
import { describe, expect, it, vi } from 'vitest';
import { withPage } from '../../src/browser/session.js';

/** A context whose `newPage()` stays pending until `appear()`, like Puppeteer's during a close. */
function pendingContext() {
  const page = { close: vi.fn(async () => undefined) };
  let appear = () => {};
  const context = {
    newPage: vi.fn(
      () =>
        new Promise<Page>((resolve) => {
          appear = () => resolve(page as unknown as Page);
        })
    ),
  };
  return {
    context: context as unknown as BrowserContext,
    newPage: context.newPage,
    page,
    appear: () => appear(),
  };
}

describe('withPage', () => {
  it('stops waiting for a page that is still being created when the signal aborts', async () => {
    // Puppeteer's newPage() waits up to 30 s for a target that never comes when the context is
    // closed during creation (an abort closes it): the abort must not wait for it.
    const { context, page, appear } = pendingContext();
    const controller = new AbortController();
    const fn = vi.fn(async () => 'unreachable');

    const run = withPage(context, fn, controller.signal);
    const outcome = expect(run).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await outcome; // settled while newPage() is still pending
    expect(fn).not.toHaveBeenCalled();
    expect(page.close).not.toHaveBeenCalled();

    // The page that appears later is not left open.
    appear();
    await vi.waitFor(() => expect(page.close).toHaveBeenCalledTimes(1));
  }, 5000); // a regression waits for the pending page: fail fast instead of at the 60 s limit

  it('does not create a page when the signal is already aborted', async () => {
    const { context, newPage } = pendingContext();
    await expect(withPage(context, async () => 1, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(newPage).not.toHaveBeenCalled();
  });

  it('runs the task and closes the page, with or without a signal', async () => {
    for (const signal of [undefined, new AbortController().signal]) {
      const { context, page, appear } = pendingContext();
      const run = withPage(
        context,
        async (given) => (given === (page as unknown) ? 'ok' : 'no'),
        signal
      );
      appear();
      await expect(run).resolves.toBe('ok');
      expect(page.close).toHaveBeenCalledTimes(1);
    }
  });

  it('propagates a failure to create the page', async () => {
    const context = {
      newPage: vi.fn(async () => {
        throw new Error('no target');
      }),
    } as unknown as BrowserContext;
    await expect(withPage(context, async () => 1, new AbortController().signal)).rejects.toThrow(
      'no target'
    );
  });
});
