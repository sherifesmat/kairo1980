/* Paying, from the guest's side.

   Every test here is a moment where a real customer either completes an order
   or gives up: the choice of method, the amount they are asked to confirm,
   what happens when the card is refused, and whether the restaurant is told
   the truth about it afterwards. */

import { test, expect } from '@playwright/test';
import {
  addItem, openBasket, fillContact, captureWhatsApp, stubPayments, choosePickup,
  chooseDelivery, serviceMode, choosePostcode
} from './helpers.js';

/** Basket → contact filled → "pay online" chosen → submitted. */
async function reachPaymentStep(page) {
  await page.goto('/');
  await addItem(page, 'hummus', 2);           // 19.00 − 10 % = 17.10
  await openBasket(page);
  await choosePickup(page);
  await fillContact(page, {});
  await page.locator('[data-pay="online"]').click();
  await page.locator('#cartSend').click();
  await expect(page.locator('.cart-pay-step')).toBeVisible();
}

test('nothing is loaded from PayPal unless the guest chooses to pay online', async ({ page }) => {
  const external = [];
  page.on('request', (req) => {
    const host = new URL(req.url()).host;
    if (!host.includes('127.0.0.1') && !host.includes('localhost')) external.push(req.url());
  });

  await stubPayments(page);
  await page.goto('/');
  await addItem(page, 'hummus', 1);
  await openBasket(page);

  expect(external, 'a guest reading the menu must reach no third party').toEqual([]);
});

test('the button says what pressing it obliges you to (§ 312j Abs. 3 BGB)', async ({ page }) => {
  // Where a consumer contract concluded electronically obliges payment, the
  // button must say so in the statute's own words. That is true of the online
  // payment flow, where money moves on this page before anyone confirms
  // anything. It is not true of the WhatsApp flow, which prepares a message
  // and nothing else — the contract forms when the restaurant answers.
  await stubPayments(page);
  await page.goto('/?lang=de');
  await addItem(page, 'hummus', 1);
  await openBasket(page);

  const button = page.locator('#cartSend');

  await page.locator('[data-pay="onsite"]').click();
  await expect(button).toHaveText('Per WhatsApp senden');

  await page.locator('[data-pay="online"]').click();
  await expect(button).toHaveText('Zahlungspflichtig bestellen');

  // An enquiry with no agreed price obliges nobody, whatever was chosen.
  // Only a delivery outside the area is an enquiry; pickup always has a price.
  if (await serviceMode(page) === 'pickup') return;
  await chooseDelivery(page);
  await choosePostcode(page, '10115');
  await expect(button).toHaveText('Unverbindliche Anfrage senden');
});

test('the guest is shown the amount before being asked to pay it', async ({ page }) => {
  await stubPayments(page);
  await reachPaymentStep(page);

  await expect(page.locator('.cart-pay-amount strong')).toContainText('17,10');
  await expect(page.locator('.cart-pay-trust')).toBeVisible();
});

test('only the methods that actually work are drawn', async ({ page }) => {
  // The server offers all four. This browser has no Apple Pay and no Google
  // Pay, so exactly two must appear — a wallet button that cannot complete is
  // a dead end at the payment step, which is where orders get abandoned.
  await stubPayments(page, { methods: ['applepay', 'googlepay', 'card', 'paypal'] });
  await reachPaymentStep(page);

  const buttons = page.locator('.fake-pay-button');
  /* Room for the same reason the SDK-abort test below gets it: this waits on
     the checkout config, the SDK, and then FOUR methods asked one at a time --
     they are drawn sequentially on purpose, so a payment screen does not
     reshuffle itself as each resolves. Alone that is a few seconds; sharing one
     `wrangler dev` with every other worker it has crossed the suite's 7s. */
  await expect(buttons).toHaveCount(2, { timeout: 20000 });
  await expect(page.locator('.pay-method-applepay')).toHaveCount(0);
  await expect(page.locator('.pay-method-googlepay')).toHaveCount(0);
  // Card first: it needs no PayPal account, so it comes before the one that does.
  await expect(buttons.first()).toHaveAttribute('data-funding', 'card');
});

test('paying successfully tells the restaurant the order is already paid', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  await stubPayments(page);
  await reachPaymentStep(page);

  await page.locator('.fake-pay-button').first().click();

  await expect(page.locator('.cart-sent.is-paid')).toBeVisible();
  await expect(page.locator('.cart-pay-ref')).toContainText('K7F3QA');

  const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);
  expect(message).toContain('K7F3QA');
  expect(message).toMatch(/ONLINE BEZAHLT|PAID ONLINE/);
  expect(message).toContain('17,10');
  // The basket is emptied only once the order has actually gone.
  await expect(page.locator('#cartFab')).toBeHidden();
});

test('a paid order can still be sent when the browser blocks the popup', async ({ page }) => {
  // This happened in production with real money. window.open runs from a
  // promise after the capture, so there is no user gesture left and the
  // browser blocks it — the guest paid and the order never reached the
  // kitchen, while the screen said WhatsApp had opened.
  //
  // Simulate the block: window.open returns null, exactly as Chrome does.
  await page.addInitScript(() => { window.open = () => null; });
  await stubPayments(page);
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();

  await expect(page.locator('.cart-sent.is-paid')).toBeVisible();

  // A real link, so tapping it is a gesture the browser cannot refuse.
  const send = page.locator('a.cart-send-wa');
  await expect(send).toBeVisible();
  await expect(send).toHaveAttribute('target', '_blank');
  const href = await send.getAttribute('href');
  expect(href).toContain('wa.me/');
  expect(decodeURIComponent(href)).toMatch(/ONLINE BEZAHLT|PAID ONLINE/);

  // And the guest is told the truth rather than reassured.
  await expect(page.locator('.cart-blocked')).toBeVisible();
  await expect(page.locator('.cart-must-send')).toBeVisible();
});

test('the send link is offered even when the popup was NOT blocked', async ({ page }) => {
  // A guest who closes the new tab by reflex still needs a way back.
  // A truthy return is what a browser gives when it allows the popup.
  await page.addInitScript(() => { window.open = () => ({ closed: false }); });
  await stubPayments(page);
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();

  await expect(page.locator('a.cart-send-wa')).toBeVisible();
  await expect(page.locator('.cart-must-send')).toBeVisible();
  await expect(page.locator('.cart-blocked')).toHaveCount(0);
});

test('a cancelled payment charges nothing and keeps the order alive', async ({ page }) => {
  await stubPayments(page, { outcome: 'cancel' });
  await reachPaymentStep(page);

  await page.locator('.fake-pay-button').first().click();

  await expect(page.locator('.cart-pay-step')).toContainText('abgebrochen');
  // Both ways forward are offered — this is the moment an order is lost.
  await expect(page.locator('[data-payact="retry"]')).toBeVisible();
  await expect(page.locator('[data-payact="onsite"]')).toBeVisible();
});

test('the payment is asked for the total on screen, and a changed total stops it', async ({ page }) => {
  const stub = await stubPayments(page);
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  // The page names the 17,10 € it showed; the Worker prices the order itself.
  await expect.poll(() => (stub.created || []).length).toBe(1);
  expect(stub.created[0].expectedTotal).toBe(1710);
});

test('@gate when the server prices another total, nothing is charged and the guest is told to look again', async ({ page }) => {
  await stubPayments(page);
  // Registered last, so it answers first: the Worker's refusal of a stale figure.
  await page.route('**/api/payments', (route) => route.fulfill({
    status: 409, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'total_changed', message: 'The amount has changed.' } })
  }));
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  const step = page.locator('.cart-pay-step');
  await expect(step).toContainText('Betrag hat sich inzwischen geändert');
  await expect(step).toContainText('nichts abgebucht');
  // The old figure is not offered again, not even to pay on arrival: reload.
  await expect(page.locator('[data-payact="reload"]')).toBeVisible();
  await expect(page.locator('[data-payact="onsite"]')).toHaveCount(0);
  await expect(page.locator('[data-payact="retry"]')).toHaveCount(0);
});

test('a page too old to name its total is asked to reload, and is charged nothing', async ({ page }) => {
  await stubPayments(page);
  await page.route('**/api/payments', (route) => route.fulfill({
    status: 409, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'reload_required', message: 'Please reload.' } })
  }));
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await expect(page.locator('.cart-pay-step')).toContainText('nicht mehr aktuell');
  await page.locator('[data-payact="reload"]').click();
  await page.waitForLoadState('load');
  await expect(page.locator('#cartFabCount')).toHaveText('2', { timeout: 10000 });
});

// The reload-after-paying cases live in payment-recovery.spec.js (DP-23-02).

test('a paid handover the server could not match tells the guest not to pay again', async ({ page }) => {
  const stub = await stubPayments(page);
  await page.route('**/api/orders/announce', (route) => {
    stub.announced.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, contentType: 'application/json',
      body: JSON.stringify({ recorded: false, reason: 'payment_conflict', reference: 'X' }) });
  });
  await captureWhatsApp(page);
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await expect(page.locator('.cart-sent-check')).toContainText('nicht noch einmal bezahlen');
});

test('a declined card says nothing was charged, and offers to pay on arrival', async ({ page }) => {
  await stubPayments(page, { outcome: 'decline' });
  await reachPaymentStep(page);

  await page.locator('.fake-pay-button').first().click();

  const step = page.locator('.cart-pay-step');
  await expect(step).toContainText('fehlgeschlagen');
  await expect(step).toContainText('abgebucht');   // "nothing was charged"
  await expect(page.locator('[data-payact="onsite"]')).toBeVisible();
});

test('@gate after a failed payment the order can still be sent, and says pay on arrival', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  const stub = await stubPayments(page, { outcome: 'decline' });
  await reachPaymentStep(page);

  await page.locator('.fake-pay-button').first().click();
  await page.locator('[data-payact="onsite"]').click();

  await expect(page.locator('.cart-sent')).toBeVisible();
  const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);
  // It must NOT claim to be paid.
  expect(message).not.toMatch(/ONLINE BEZAHLT|PAID ONLINE/);
  expect(message).toMatch(/Bargeld|EC-|Kreditkarte/);
  expect(message).toContain('Abholung');

  // What the page told the server (the provider is stubbed, so only the
  // outbound request is asserted — W02-05): a pickup, and no claim of a
  // payment, so the Worker records and announces it as to be paid on site.
  await expect.poll(() => stub.announced.length).toBe(1);
  expect(stub.announced[0].type).toBe('pickup');
  expect(stub.announced[0].paymentId == null).toBe(true);
});

test('a payment still being checked is handed over as pending, not as paid', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  await stubPayments(page, { outcome: 'pending' });
  await reachPaymentStep(page);

  await page.locator('.fake-pay-button').first().click();

  const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);
  expect(message).toMatch(/Prüfung|review|مراجعة/);
  expect(message).not.toMatch(/ONLINE BEZAHLT|PAID ONLINE/);
});

test('the guest can back out of paying before starting, without losing the order', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  await stubPayments(page);
  await reachPaymentStep(page);

  await page.locator('[data-payact="onsite"]').click();

  await expect(page.locator('.cart-sent')).toBeVisible();
  const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);
  expect(message).toContain('Hummus');
  expect(message).not.toMatch(/ONLINE BEZAHLT|PAID ONLINE/);
});

test('when the provider cannot be reached the guest is not stranded', async ({ page }) => {
  await stubPayments(page);
  // The SDK never loads — a train, a blocked host, an outage.
  await page.route('**/sdk/js*', (route) => route.abort());
  await reachPaymentStep(page);

  /* Longer than the suite's default on purpose. Reaching 'unavailable' costs two
     round trips to the dev server -- /api/payments/config, then the aborted SDK
     load -- and every worker in the run shares one `wrangler dev`. Alone this
     settles in well under a second; under load it has crossed 7s and failed a
     test that was right about the site. The wait is for the harness, not for a
     slowness a guest would ever see. */
  const settles = { timeout: 20000 };
  await expect(page.locator('.cart-pay-step')).toContainText('nicht verfügbar', settles);
  await expect(page.locator('[data-payact="onsite"]')).toBeVisible(settles);
});

test('online payment is never offered when the server says it is off', async ({ page }) => {
  await page.route('**/api/payments/config', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ online: false, methods: [] })
    }));

  await page.goto('/');
  await addItem(page, 'hummus', 1);
  await openBasket(page);

  await expect(page.locator('[data-pay="online"]')).toHaveCount(0);
  await expect(page.locator('#cartSend')).toBeEnabled();
});

test('a refresh after paying does not ask the guest to pay again', async ({ page }) => {
  await stubPayments(page);
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await expect(page.locator('.cart-sent.is-paid')).toBeVisible();

  await page.reload();

  // The payment is finished and forgotten; the guest meets a clean site.
  await expect(page.locator('#cartFab')).toBeHidden();
  const stored = await page.evaluate(() => localStorage.getItem('kairo.payment.v1'));
  expect(stored).toBeNull();
});

/* --- an outcome nobody has confirmed (DELIVERY_PRICING DP-24-01) ------------
   A capture whose answer is lost may still have taken the money, and the
   webhook may settle it later. Until the server names a final state the guest
   is told "not yet confirmed, do not pay again": never "nothing was charged",
   never a way to pay on arrival or start another payment for this checkout. */

const unconfirmed = async (page) => {
  const step = page.locator('.cart-pay-step');
  await expect(step).toContainText('Zahlung noch nicht bestätigt', { timeout: 15000 });
  await expect(step).not.toContainText('nichts abgebucht');
  await expect(page.locator('[data-payact="onsite"]')).toHaveCount(0);
  await expect(page.locator('[data-payact="retry"]')).toHaveCount(0);
};

for (const outcome of ['lost', 'lost500']) {
  test(`a capture answer that never arrives (${outcome}), with the money in, is handed over as paid`, async ({ page }) => {
    const whatsapp = await captureWhatsApp(page);
    await stubPayments(page, { outcome, status: 'captured' });
    await reachPaymentStep(page);
    await page.locator('.fake-pay-button').first().click();
    await expect(page.locator('.cart-sent.is-paid')).toBeVisible();
    const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);
    expect(message).toMatch(/ONLINE BEZAHLT|PAID ONLINE/);
  });
}

test('a lost capture answer with the payment still open says do not pay again, and checking again finds the money', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  // Approved when first asked; captured (by webhook) by the time the guest asks again.
  const stub = await stubPayments(page, { outcome: 'lost', status: (n) => (n < 2 ? 'approved' : 'captured') });
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await unconfirmed(page);
  await expect(page.locator('.cart-pay-step')).toContainText('K7F3QA');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kairo.payment.v1')).id)).toBe('test-payment-id');

  await page.locator('[data-payact="recheck"]').click();
  await expect(page.locator('.cart-sent.is-paid')).toBeVisible();
  const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);
  expect(message).toContain('17,10');
  expect(stub.created.length).toBe(1);   // one payment, never a second
});

test('a lost capture answer and a status nobody can read is still not called a failure', async ({ page }) => {
  await stubPayments(page, { outcome: 'lost', status: 'network' });
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await unconfirmed(page);
});

test('an SDK error after the payment was started asks the server; one never approved can be cancelled, then paid on arrival', async ({ page }) => {
  await stubPayments(page, { outcome: 'error', status: 'created' });
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await unconfirmed(page);
  await page.locator('[data-payact="cancelpay"]').click();
  // The server confirmed the cancellation: nothing taken, the old ways forward return.
  await expect(page.locator('[data-payact="onsite"]')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('kairo.payment.v1'))).toBeNull();
});

test('a cancel the server answers with captured money is handed over as paid', async ({ page }) => {
  const stub = await stubPayments(page, { outcome: 'cancel' });
  stub.cancelAnswer = 'captured';
  await captureWhatsApp(page);
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await expect(page.locator('.cart-sent.is-paid')).toBeVisible();
});

test('a cancel that gets no answer, with the payment approved, is not called cancelled', async ({ page }) => {
  const stub = await stubPayments(page, { outcome: 'cancel', status: 'approved' });
  stub.cancelAnswer = 'network';
  await reachPaymentStep(page);
  await page.locator('.fake-pay-button').first().click();
  await unconfirmed(page);
  await expect(page.locator('.cart-pay-step')).not.toContainText('abgebrochen');
});

/* DP-25-02: the guest is never asked to approve figures other than the ones on
   screen. A create answer that is not a whole order, or a whole one that prices
   it differently line by line (the same total, another fee and discount),
   stops before the provider's window: the payment is cancelled at the server,
   nothing is captured, nothing is remembered, and the page is reloaded. */
for (const [name, spoil] of [
  ['whose lines do not add up', (a) => ({ ...a, lines: a.lines.map((l) => ({ ...l, amount: l.amount + 100 })) })],
  ['that adds up to the same total with another fee and discount',
   (a) => ({ ...a, breakdown: { ...a.breakdown, discount: a.breakdown.discount + 100, fee: a.breakdown.fee + 100 } })]
]) {
  test(`a create answer ${name} stops before the guest approves anything`, async ({ page }) => {
    await captureWhatsApp(page);
    const stub = await stubPayments(page, { created: spoil });
    await reachPaymentStep(page);
    await page.locator('.fake-pay-button').first().click();
    const step = page.locator('.cart-pay-step');
    await expect(step).toContainText('Der Betrag hat sich inzwischen geändert', { timeout: 15000 });
    await expect(page.locator('[data-payact="reload"]')).toBeVisible();
    await expect(page.locator('[data-payact="onsite"]')).toHaveCount(0);
    expect(stub.captures).toBe(0);
    expect(stub.cancels).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem('kairo.payment.v1'))).toBeNull();
    expect(await page.evaluate(() => window.__waUrl)).toBeNull();
  });
}

test('a new payment is not started over one this device has not settled', async ({ page }) => {
  const stub = await stubPayments(page, { status: 'approved' });
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kairo.payment.v1', JSON.stringify(
    { id: 'test-payment-id', reference: 'K7F3QA', amount: 1710, at: Date.now() })));
  await page.reload();
  await expect(page.locator('.cart-pay-step')).toContainText('noch nicht bestätigt', { timeout: 15000 });
  await page.locator('#cartClose, .cart-close').first().click().catch(() => {});
  await addItem(page, 'hummus', 2);
  await openBasket(page);
  await choosePickup(page);
  await fillContact(page, {});
  await page.locator('[data-pay="online"]').click();
  await page.locator('#cartSend').click();
  await unconfirmed(page);
  await expect(page.locator('.fake-pay-button')).toHaveCount(0);
  expect(stub.created || []).toHaveLength(0);
});

test('two payment methods tapped at once start one payment, never two', async ({ page }) => {
  await captureWhatsApp(page);
  const stub = await stubPayments(page, { methods: ['card', 'paypal'] });
  await reachPaymentStep(page);
  const buttons = page.locator('.fake-pay-button');
  await expect(buttons).toHaveCount(2);
  // In the same moment, so the second lands while the first is being created.
  await page.evaluate(() => document.querySelectorAll('.fake-pay-button').forEach((b) => b.click()));
  await expect(page.locator('.cart-sent.is-paid')).toBeVisible({ timeout: 15000 });
  expect(stub.created.length).toBe(1);
  expect(stub.captures).toBe(1);
});

test('an older checkout whose payment lands late is cancelled before it opens, and the newer one pays with its own details', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  const stub = await stubPayments(page, { createDelay: 2500 });
  await page.goto('/');
  await addItem(page, 'hummus', 2);
  await openBasket(page);
  await choosePickup(page);
  await fillContact(page, { name: 'Anna Alt' });
  await page.locator('[data-pay="online"]').click();
  await page.locator('#cartSend').click();
  await expect(page.locator('.cart-pay-step')).toBeVisible();
  // Checkout A starts its payment; its answer is slow.
  await page.locator('.fake-pay-button').first().click();
  await page.locator('#cartClose').click();

  // Checkout B, with other details, is held until A's start is over: A is
  // cancelled at the server, never continued, and only then does B go on.
  await openBasket(page);
  await fillContact(page, { name: 'Bert Neu', phone: '+49 170 0000000' });
  await page.locator('[data-pay="online"]').click();
  await page.locator('#cartSend').click();
  await expect(page.locator('.fake-pay-button')).toHaveCount(1, { timeout: 15000 });
  expect(stub.cancels).toBe(1);
  expect(stub.captures).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('kairo.payment.v1'))).toBeNull();

  await page.locator('.fake-pay-button').first().click();
  await expect(page.locator('.cart-sent.is-paid')).toBeVisible({ timeout: 15000 });
  const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);
  expect(message).toContain('Bert Neu');
  expect(message).not.toContain('Anna Alt');
  expect(stub.created.length).toBe(2);
  expect(stub.captures).toBe(1);
});

test('money another tab started is never handed over with the details typed in this one', async ({ page }) => {
  await captureWhatsApp(page);
  await stubPayments(page, { status: 'captured' });
  await reachPaymentStep(page);   // this tab's checkout, details typed, no payment started
  // Another tab of the same site starts and pays a payment: the record is shared.
  await page.evaluate(() => localStorage.setItem('kairo.payment.v1', JSON.stringify({
    id: 'test-payment-id', reference: 'K7F3QA', amount: 1710, at: Date.now(),
    order: { items: { hummus: 2 }, type: 'pickup', business: false, postcode: '', town: null,
             time: null, when: null, lines: [{ id: 'hummus', name: 'Hummus', qty: 2, amount: 1900 }],
             subtotal: 1900, discount: 190, fee: 0, total: 1710 } })));
  await page.locator('.fake-pay-button').first().click();
  // Shown first, and asked for its own details: none of this checkout's.
  await expect(page.locator('#cartRecoverForm')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#rName')).toHaveValue('');
  expect(await page.evaluate(() => window.__waUrl)).toBeNull();
});

/* DP-26-02: a payment still being created holds the on-site road too. */
for (const [answer, outcome] of [['cancelled', 'goes on site, once the provider confirmed it unapproved'],
                                 ['approved', 'is held and shown by its reference']]) {
  test(`pay on arrival sent while the payment is still being created ${outcome}`, async ({ page }) => {
    const whatsapp = await captureWhatsApp(page);
    const announced = [];
    // The provider's word on the abandoned payment, at cancel and when asked.
    const stub = await stubPayments(page, { createDelay: 2500, status: answer });
    stub.cancelAnswer = answer;
    page.on('request', (r) => { if (r.url().endsWith('/api/orders/announce')) announced.push(stub.cancels); });
    await reachPaymentStep(page);
    await page.locator('.fake-pay-button').first().click();
    await page.locator('#cartClose').click();
    await openBasket(page);
    await page.locator('[data-pay="onsite"]').click();
    await page.locator('#cartSend').click();
    await page.waitForTimeout(800);
    expect(announced).toHaveLength(0);
    expect(await page.evaluate(() => window.__waUrl)).toBeNull();

    if (answer === 'cancelled') {
      await whatsapp();
      expect(announced).toEqual([1]);   // only after the cancel was confirmed
      expect(await page.evaluate(() => localStorage.getItem('kairo.payment.v1'))).toBeNull();
    } else {
      await expect(page.locator('.cart-pay-step')).toContainText('noch nicht bestätigt', { timeout: 15000 });
      await page.waitForTimeout(500);
      expect(announced).toHaveLength(0);
      expect(await page.evaluate(() => window.__waUrl)).toBeNull();
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kairo.payment.v1')).id)).toBe('test-payment-id');
    }
    expect(stub.created.length).toBe(1);
    expect(stub.captures).toBe(0);
  });
}

test('a failed payment config request is retried and does not lose the guest’s draft', async ({ page }) => {
  await stubPayments(page, { methods: ['card', 'paypal'] });
  let calls = 0;
  let release;
  const delayed = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/payments/config', async (route) => {
    if (++calls === 1) return route.abort('failed');
    if (calls === 2) await delayed;
    return route.fallback();
  });
  await page.goto('/?lang=en');
  await addItem(page, 'hummus', 1);
  await openBasket(page);
  await expect(page.getByRole('status', { name: '' }).filter({ hasText: 'Checking online payment methods' })).toBeVisible();
  await page.locator('#fName').fill('Test name');
  await page.locator('#fName').focus();
  release();
  await expect(page.locator('[data-pay="online"]')).toBeVisible();
  await expect(page.locator('#fName')).toHaveValue('Test name');
  await expect(page.locator('#fName')).toBeFocused();
  expect(calls).toBe(2);

  await choosePickup(page);
  await expect(page.locator('[data-pay="online"]')).toBeVisible();
  if (await serviceMode(page) !== 'pickup') {
    await chooseDelivery(page);
    await expect(page.locator('[data-pay="online"]')).toBeVisible();
  }
});

test('after two failed checks the guest can retry without reloading or losing the basket', async ({ page }) => {
  await stubPayments(page, { methods: ['card', 'paypal'] });
  let calls = 0;
  await page.route('**/api/payments/config', (route) => {
    if (++calls <= 2) return route.fulfill({ status: 503, body: 'temporarily unavailable' });
    return route.fallback();
  });
  await page.goto('/?lang=en');
  await addItem(page, 'hummus', 1);
  await openBasket(page);
  const retry = page.getByRole('button', { name: 'Check online payment again' });
  await expect(retry).toBeVisible();
  await expect(page.locator('[data-pay="online"]')).toHaveCount(0);
  await expect(page.locator('#cartSend')).toBeEnabled();
  await retry.click();
  await expect(page.locator('[data-pay="online"]')).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(page.locator('#cartFabCount')).toHaveText('1');
  expect(calls).toBe(3);
});

test('online true without any methods never promises the guest online payment', async ({ page }) => {
  await page.route('**/api/payments/config', (route) => route.fulfill({
    json: { online: true, methods: [] }
  }));
  await page.goto('/?lang=en');
  await addItem(page, 'hummus', 1);
  await openBasket(page);
  await expect(page.getByRole('button', { name: 'Check online payment again' })).toBeVisible();
  await expect(page.locator('[data-pay="online"]')).toHaveCount(0);
});
