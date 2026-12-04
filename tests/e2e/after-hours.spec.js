/* The server first, then WhatsApp (PO-21; KBOSS loop WEBSITE_AFTER_HOURS,
   Agreed 3 and 6). What only a browser can prove:

   - the tab of 03.12.2026: opened before closing, sent after it. The page asks
     the hours again at the click, sends nothing, opens nothing, and keeps the
     basket;
   - an answer that never arrives is UNKNOWN: the order is frozen, asked again
     with the same checkout id and the same payload (also after a reload), and
     WhatsApp opens only on acceptance;
   - a definitive refusal says "not placed", keeps the basket, and offers the
     next time without choosing it for the guest.

   The browser's clock is Playwright's, so the closing time is crossed on
   purpose. Nothing here writes settings: the hours are read from the page. */

import { test, expect } from '@playwright/test';
import { addItem, openBasket, choosePickup, fillContact, captureWhatsApp } from './helpers.js';

/** The next moment, from today, that is `offset` minutes from the close of a
 *  pickup window, as an instant in the page's own (Berlin) clock. */
async function nearClosing(page, offset) {
  await page.goto('/');
  return page.evaluate((minutes) => {
    const hours = window.KAIRO_CONFIG.hours;
    const KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const now = new Date();
    for (let i = 1; i < 15; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const day = hours.days[KEYS[(d.getDay() + 6) % 7]];
      if (!day || day.closed) continue;
      const last = day.evening || day.lunch;
      const [h, m] = last[1].split(':').map(Number);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m + minutes).getTime();
    }
    return null;
  }, offset);
}

async function basket(page) {
  await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) { /* fine */ } });
  await page.goto('/');
  await addItem(page, 'hummus', 2);
  await openBasket(page);
  await choosePickup(page);
  await fillContact(page);
}

test('a tab opened before closing and sent after it: nothing sent, nothing opened, basket kept', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);   // installs the window.open stand-in
  const announced = [];
  await page.route('**/api/orders/announce', (route) => { announced.push(route.request().postDataJSON()); return route.abort(); });

  const close = await nearClosing(page, 0);
  expect(close, 'some day must have a window').not.toBeNull();
  await page.clock.install({ time: close - 10 * 60000 });
  await basket(page);

  // The guest leaves the tab open past closing, then presses send.
  await page.clock.fastForward('11:00');
  await page.locator('#cartSend').click();

  const screen = page.locator('[data-checkout-state="refused"]');
  await expect(screen).toBeVisible();
  await expect(screen).toHaveAttribute('data-code', 'ordering_closed_now');
  await expect(page.locator('[data-checkout="pick"]')).toBeVisible();
  expect(announced.length, 'nothing reached the server').toBe(0);
  expect(await page.evaluate(() => window.__opened)).toBe(0);
  expect(await page.evaluate(() => window.__waUrl)).toBeNull();
  // The basket is the guest's still.
  await page.locator('[data-checkout="back"]').click();
  await expect(page.locator('#cartFab')).toBeVisible();
  void whatsapp;
});

test('an answer that never arrives is unknown: frozen, asked again with the same id, WhatsApp only on yes', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  const announced = [];
  let answer = 'abort';
  await page.route('**/api/orders/announce', (route) => {
    announced.push(route.request().postDataJSON());
    if (answer === 'abort') return route.abort();
    if (answer === 'coded500') {
      return route.fulfill({ status: 500, contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'internal_error', message: 'x' } }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ recorded: true, reference: 'AH21X9' }) });
  });

  const close = await nearClosing(page, -120);
  await page.clock.install({ time: close });
  await basket(page);
  await page.locator('#cartSend').click();

  await expect(page.locator('[data-checkout-state="unknown"]')).toBeVisible();
  expect(await page.evaluate(() => window.__waUrl), 'no WhatsApp on an unknown outcome').toBeNull();
  await expect(page.locator('#cartSend')).toHaveCount(0);   // nothing to send a second order with

  // A coded server error is still unknown, never "not placed".
  answer = 'coded500';
  await page.clock.fastForward(5000);
  await expect.poll(() => announced.length).toBe(2);
  await expect(page.locator('[data-checkout-state="unknown"]')).toBeVisible();

  // A reload resumes the same checkout; it does not start a new one.
  answer = 'accept';
  await page.reload();
  await expect.poll(() => announced.length).toBe(3);
  const ids = new Set(announced.map((b) => b.checkoutId));
  expect(ids.size, 'one checkout id throughout').toBe(1);
  expect(announced[2]).toEqual(announced[0]);
  // After a reload there is no click to open a tab in: the WhatsApp button is
  // drawn now, after acceptance, and it carries the order.
  const link = page.locator('a.cart-send-wa');
  await expect(link).toBeVisible();
  const message = decodeURIComponent((await link.getAttribute('href')).split('?text=')[1]);
  expect(message).toContain('Hummus');
  void whatsapp;
});

test('a definitive refusal keeps the basket, and the next time is offered, not chosen', async ({ page }) => {
  await captureWhatsApp(page);
  await page.route('**/api/orders/announce', (route) => route.fulfill({
    status: 409, contentType: 'application/json',
    body: JSON.stringify({ recorded: false, definitive: true,
      error: { code: 'ordering_closed_now', message: 'closed' }, next: { date: '2099-01-02', time: '16:00' } })
  }));
  const close = await nearClosing(page, -120);
  await page.clock.install({ time: close });
  await basket(page);
  await page.locator('#cartSend').click();

  await expect(page.locator('[data-checkout-state="refused"]')).toBeVisible();
  expect(await page.evaluate(() => window.__waUrl)).toBeNull();
  expect(await page.evaluate(() => sessionStorage.getItem('kairo.checkout.v1'))).toBeNull();
  await page.locator('[data-checkout="pick"]').click();
  await expect(page.locator('#fDate')).toHaveValue('2099-01-02');
  await expect(page.locator('#fTime')).toHaveValue('16:00');
});
