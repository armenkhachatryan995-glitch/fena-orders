import { expect, test, type Browser, type Page } from '@playwright/test';
import { addToBasket, goToCheckout, productCard, signIn } from './support/app';
import { VIDEO, caption, linger } from './support/caption';

const ARMCHAIR = 'Reading Armchair (last one)';
const VIDEO_SIZE = { width: 1280, height: 800 };
const NAMES: Record<string, string> = { chloe: 'Chloe', dmitri: 'Dmitri' };

/**
 * Two customers, each in their own browser, order the only armchair at the
 * same moment. The stock check and the decrement are one statement in the
 * database, so exactly one order is created; the other customer is told the
 * item is out of stock. In video mode each browser is recorded separately.
 */
test(
  'of two simultaneous orders for the last item exactly one succeeds',
  {
    annotation: {
      type: 'video',
      description:
        'The last-item race, recorded from both browsers (two videos, same moment). Chloe and ' +
        'Dmitri each put the only Reading Armchair in their basket and click Place order at ' +
        'the same instant. Exactly one order is created; the other checkout shows "Out of ' +
        'stock" next to the line and the server\'s message, and nothing was charged.',
    },
  },
  async ({ browser }, testInfo) => {
    const open = async (who: string) => {
      const context = await newContext(browser, testInfo.outputPath(`race-${who}`));
      return { who, context, page: await context.newPage() };
    };
    const shoppers = [await open('chloe'), await open('dmitri')];

    try {
      // Both at once, so the two recordings run in step with each other.
      await Promise.all(
        shoppers.map(async ({ who, page }) => {
          await signIn(page, `${who}@example.test`);
          await expect(productCard(page, ARMCHAIR)).toContainText('1 in stock');
          await caption(page, `Step 1: ${NAMES[who]} sees the last armchair: 1 in stock`);
          await addToBasket(page, ARMCHAIR);
          await goToCheckout(page);
          await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
          await caption(page, `Step 2: ${NAMES[who]} is at checkout, ready to place the order`);
        }),
      );
      await Promise.all(
        shoppers.map(({ page }) =>
          caption(page, 'Step 3: both click Place order at the same moment', 1500),
        ),
      );

      // The two clicks, as close together as the test can make them.
      await Promise.all(
        shoppers.map(({ page }) => page.getByRole('button', { name: 'Place order' }).click()),
      );

      const outcomes = await Promise.all(shoppers.map(({ page }) => outcomeOf(page)));
      expect(outcomes.filter((outcome) => outcome === 'ordered')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome === 'out of stock')).toHaveLength(1);

      for (const [index, { who, page }] of shoppers.entries()) {
        if (outcomes[index] === 'ordered') {
          await expect(page.getByRole('region', { name: 'Status' })).toContainText(
            'Awaiting payment',
          );
          await caption(page, `Step 4: ${NAMES[who]} got the armchair: the order was created`, 0);
        } else {
          await expect(page).toHaveURL(/\/checkout$/);
          await expect(page.getByText('Out of stock', { exact: true })).toBeVisible();
          await expect(
            page.getByRole('alert').filter({ hasText: `Not enough stock for ${ARMCHAIR}` }),
          ).toBeVisible();
          await caption(
            page,
            `Step 4: ${NAMES[who]} was a moment too late: "Out of stock", no order, nothing charged`,
            0,
          );
        }
      }
      await Promise.all(shoppers.map(({ page }) => linger(page, 3500)));
    } finally {
      for (const { who, context, page } of shoppers) {
        const video = page.video();
        await context.close();
        if (video) {
          const path = testInfo.outputPath(`${who}.webm`);
          await video.saveAs(path);
          await testInfo.attach(`video-${who}`, { path, contentType: 'video/webm' });
        }
      }
    }
  },
);

async function newContext(browser: Browser, videoDir: string) {
  return browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: VIDEO_SIZE,
    ...(VIDEO ? { recordVideo: { dir: videoDir, size: VIDEO_SIZE } } : {}),
  });
}

/** Waits for whichever answer the click got: the order page or the stock error. */
async function outcomeOf(page: Page): Promise<'ordered' | 'out of stock'> {
  const ordered = page.getByRole('region', { name: 'Status' });
  const refused = page.getByRole('alert').filter({ hasText: 'Not enough stock' });
  await expect(ordered.or(refused)).toBeVisible();
  return (await ordered.isVisible()) ? 'ordered' : 'out of stock';
}
