import type { Locator, Page } from '@playwright/test';

/**
 * Captions for the demo videos (`npm run e2e:video`).
 *
 * In video mode (E2E_VIDEO=1) every step of a test is written in a dark bar
 * at the bottom of the page, and the test pauses briefly so a person watching
 * can read it. In a normal run all of this does nothing: no banner, no pause,
 * so the tests are exactly as fast and as strict as without it.
 *
 * The bar ignores the mouse (`pointer-events: none`), so it can never be what
 * a click lands on; `spotlight` additionally scrolls the element about to be
 * used to the middle of the screen, away from the bar, and outlines it.
 */

export const VIDEO = process.env.E2E_VIDEO === '1';

/** The last caption of each page, to put back after a full page load. */
const current = new WeakMap<Page, string>();

/**
 * Runs in the page: must not use anything from this module. The text sits in
 * a CLOSED shadow root, which Playwright's locators do not see into, so a
 * caption can never be matched by `getByText` or a role query of a test.
 */
function render(text: string): void {
  type Captioned = Window & { __e2eCaption?: HTMLElement };
  const win = window as Captioned;
  const draw = () => {
    if (!win.__e2eCaption || !win.__e2eCaption.isConnected) {
      const host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      Object.assign(host.style, {
        position: 'fixed',
        left: '0',
        right: '0',
        bottom: '0',
        zIndex: '2147483647',
        pointerEvents: 'none',
      } satisfies Partial<CSSStyleDeclaration>);
      const bar = document.createElement('div');
      Object.assign(bar.style, {
        padding: '14px 24px',
        background: 'rgba(15, 18, 25, 0.86)',
        color: '#fff',
        font: '600 clamp(15px, 2.1vw, 22px)/1.35 system-ui, -apple-system, "Segoe UI", sans-serif',
        textAlign: 'center',
        boxShadow: '0 -2px 12px rgba(0, 0, 0, 0.25)',
      } satisfies Partial<CSSStyleDeclaration>);
      host.attachShadow({ mode: 'closed' }).appendChild(bar);
      document.body.appendChild(host);
      win.__e2eCaption = bar;
    }
    win.__e2eCaption.textContent = text;
  };
  if (document.body) draw();
  else document.addEventListener('DOMContentLoaded', draw, { once: true });
}

/** How long a caption stays before the test goes on: enough to read it. */
function readingTimeMs(text: string): number {
  return Math.min(4500, 1200 + text.length * 30);
}

/**
 * Shows `text` as the current step and, in video mode, waits until it can be
 * read. A no-op otherwise.
 */
export async function caption(page: Page, text: string, pauseMs?: number): Promise<void> {
  if (!VIDEO) return;
  if (!current.has(page)) {
    // A full page load (goto, Mailpit, Swagger) removes the bar: draw it again.
    page.on('domcontentloaded', () => {
      const last = current.get(page);
      if (last !== undefined) page.evaluate(render, last).catch(() => undefined);
    });
  }
  current.set(page, text);
  await page.evaluate(render, text);
  await page.waitForTimeout(pauseMs ?? readingTimeMs(text));
}

/** A short pause in video mode only, to let the viewer see a result. */
export async function linger(page: Page, ms = 1500): Promise<void> {
  if (VIDEO) await page.waitForTimeout(ms);
}

/**
 * Video mode: scrolls `locator` to the middle of the screen (clear of the
 * caption bar) and outlines it for a moment. A no-op otherwise. Returns the
 * locator, so `await (await spotlight(x)).click()` reads naturally.
 */
export async function spotlight(locator: Locator): Promise<Locator> {
  if (!VIDEO) return locator;
  await locator.evaluate((element) => {
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    const el = element as HTMLElement;
    const previous = el.style.outline;
    const previousOffset = el.style.outlineOffset;
    el.style.outline = '3px solid #f59e0b';
    el.style.outlineOffset = '3px';
    setTimeout(() => {
      el.style.outline = previous;
      el.style.outlineOffset = previousOffset;
    }, 1200);
  });
  await locator.page().waitForTimeout(500);
  return locator;
}
