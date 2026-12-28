/* An order with the time-limited code (config.js -> order.seasonOffer), from the basket to the
   restaurant's books. Outside the code's days there is nothing to order with. */

import { test, expect } from '@playwright/test';
import { addItem, openBasket, choosePickup, fillContact, captureWhatsApp } from './helpers.js';
import { resetOrderRate, reportedOrders, observeAnnounce } from './fixtures.js';

test('the code takes 20 % off, and the order is recorded that way', async ({ page }) => {
  resetOrderRate();
  await captureWhatsApp(page);
  await page.goto('/?lang=de');
  const offer = await page.evaluate(() => window.KAIRO_CONFIG.order.seasonOffer);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  test.skip(!offer || today < offer.from || today >= offer.until, 'no code to give today');

  await addItem(page, 'aegyptischer-reis', 4);
  await openBasket(page);
  await choosePickup(page);
  await expect(page.locator('#cartBody .is-discount')).toContainText('10 %');
  await page.locator('#fCode').fill('newyear20');
  await expect(page.locator('#cartBody .is-discount')).toContainText('NEWYEAR20 −20 %');
  await fillContact(page, { name: `Neujahr ${Date.now()}`, phone: '+49 176 1234567' });

  const announced = await observeAnnounce(page);
  await page.locator('#cartSend').click();
  const { body } = await announced();
  expect(body.recorded).toBe(true);
  const [row] = (await reportedOrders(page)).filter((o) => o.reference === body.reference);
  expect(row.money.discount).toBe(Math.round(row.money.subtotal * 0.2));
});
