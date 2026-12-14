/* The findings of KBOSS loop PRODUCT round 52 that live in the browser: what has to be said of a
   dish is said however deep it sits, what search engines are told is a real price, and money
   already taken is asked about while the menu cannot be told. */

import { test, expect } from '@playwright/test';
import { openBasket, captureWhatsApp } from './helpers.js';
import { documentFrom, menuMarkup, withMenu, withMenuInForce, faultsIn } from '../../worker/menu-document.js';
import { moneyState } from '../../worker/payments/store.js';
import { find, option, say } from '../helpers/menu.js';

async function serve(page, change) {
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const doc = documentFrom(html);
    change(doc);
    expect(faultsIn(doc, { asking: true })).toEqual([]);
    await route.fulfill({ response, body: withMenu(html, menuMarkup(doc)) });
  });
}
/** The page while its menu cannot be read, as the Worker serves it. */
async function serveNoMenu(page) {
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: withMenuInForce(await response.text(), { menuUnknown: true }) });
  });
}

const SAID = {
  de: ['mit Farbstoff', 'Erhöhter Koffeingehalt', 'kann es Spuren enthalten von: Erdnüsse'],
  en: ['with colour', 'High caffeine content', 'may contain traces of: peanuts'],
  ar: ['مادة ملوّنة', 'نسبة كافيين عالية', 'ممكن يكون فيه آثار من']
};

test('an additive, a trace and caffeine three dishes down are on the dish, in the legend, the chooser and the basket', async ({ page }) => {
  await serve(page, (doc) => {
    // Plate -> baba ghanough -> hummus, and only the hummus has anything to say.
    Object.assign(find(doc, 'hummus'), { additives: ['colour'], traces: ['peanuts'], caffeine: { mgPer100ml: 40 }, allergens: ['mustard', 'sesame'] });
    find(doc, 'baba-ghanough').contains = ['hummus'];
    find(doc, 'etwas-von-allem').contains = ['baba-ghanough'];
    // An extra with a part of its own, and a thing to choose with something to say itself.
    const bowl = find(doc, 'kairo-bowl');
    bowl.choices[1].options[0].additives = ['preservative'];
    bowl.choices[1].options[0].traces = ['celery'];
    doc.groups.push({ id: 'mit-teil', name: say('Dazu', 'With', 'مع'), max: 1, dishes: ['baba-ghanough'] });
    bowl.extras.push('mit-teil');
  });
  for (const lang of ['de', 'en', 'ar']) {
    await page.goto(`/?lang=${lang}`);
    const plate = page.locator('[data-item="etwas-von-allem"]');
    for (const words of SAID[lang]) await expect(plate.locator('.mparts-notice')).toContainText(words);
    await expect(plate.locator('.mparts-notice')).toContainText('40 mg/100 ml');
  }
  await page.goto('/?lang=de');
  await expect(page.locator('[data-item="etwas-von-allem"] .mallergen-codes').first()).toHaveAttribute('aria-label', /Senf/);
  await expect(page.locator('[data-item="etwas-von-allem"] .mparts-notice')).toContainText('Hummus: mit Farbstoff');
  // Once, though there is one way to it and not two.
  expect((await page.locator('[data-item="etwas-von-allem"] .mparts-notice').innerText()).match(/mit Farbstoff/g)).toHaveLength(1);
  await expect(page.locator('#allergenLegend')).toContainText('(Hummus) — laut Hersteller');
  await expect(page.locator('[data-item="kairo-bowl"] .mchoice-notice')).toHaveCount(1);
  await expect(page.locator('[data-item="kairo-bowl"] .mchoice-notice')).toContainText('mit Konservierungsstoff');

  await page.locator('[data-item="kairo-bowl"] [data-act="choose"]').click();
  const contains = page.locator('#chooserContains');
  await expect(contains).not.toContainText('Konservierungsstoff');
  await page.locator('.chooser-group').nth(0).locator('input').first().check();
  await page.locator('.chooser-group').nth(1).locator('input').first().check();
  await expect(contains).toContainText('mit Konservierungsstoff');
  await expect(contains).toContainText('Sellerie');
  await page.locator('.chooser-group[data-section="mit-teil"] input').check();
  await expect(contains).toContainText('Hummus: mit Farbstoff');
  await expect(contains).toContainText('Senf');
  await page.locator('.chooser-add').click();
  await openBasket(page);
  await expect(page.locator('.cart-line')).toContainText('Hummus: mit Farbstoff');
  await expect(page.locator('.cart-line')).toContainText('mit Konservierungsstoff');
  await expect(page.locator('.cart-line')).toContainText('Senf');
});

test('search engines are told prices somebody can pay, and no million of them', async ({ page }) => {
  const named = (choices, price) => (doc) => {
    Object.assign(find(doc, 'kairo-bowl'), { price, choices: choices.map((prices, g) => ({
      id: `g${g}`, name: say(`Wahl ${g}`), adds: true, options: prices.map((p, i) => option(`o${g}-${i}`, `O${g}-${i}`, p)) })) });
    for (const d of doc.categories.flatMap((c) => c.dishes)) d.offWith = [];
  };
  const offers = async (change) => {
    await page.unrouteAll();
    await serve(page, change);
    await page.goto('/?lang=de');
    const menu = await page.evaluate(() => JSON.parse(document.getElementById('restaurantSchema').textContent).hasMenu);
    return menu.hasMenuSection.flatMap((s) => s.hasMenuItem).find((d) => d.name.startsWith('KAIRO Bowl')).offers;
  };
  // A base, and a choice that is not free: the base alone is nobody's price.
  expect((await offers(named([[900, 1100], [550]], 200))).map((o) => o.price)).toEqual(['16.50', '18.50']);
  expect((await offers(named([[null, 200]], 1000))).map((o) => [o.name, o.price])).toEqual([['O0-0', '10.00'], ['O0-1', '12.00']]);
  expect(await offers(named([[null, null]], 1000))).toEqual({ '@type': 'Offer', price: '10.00', priceCurrency: 'EUR' });
  // 24 300 000 of them: none, and the page is there at once.
  const many = Array.from({ length: 5 }, () => Array.from({ length: 30 }, (_, i) => 100 + i));
  const before = Date.now();
  expect(await offers(named(many.slice(0, 5), null).bind(null))).toBeUndefined();
  expect(Date.now() - before).toBeLessThan(15000);
});

const ORDER = {
  items: { hummus: 2 }, type: 'pickup', business: false, postcode: null, town: null, time: 'Heute, 19:30', when: null,
  lines: [{ id: 'hummus', name: 'Hummus', qty: 2, amount: 1900 }], subtotal: 1900, discount: 190, fee: 0, total: 1710
};

test('money taken before the menu went is asked about, and handed over once', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  const asked = { status: 0, announce: [], pay: 0 };
  await page.route('**/api/payments/config', (r) => r.fulfill({ contentType: 'application/json', body: '{"online":true,"methods":["paypal"]}' }));
  await page.route('**/api/payments', (r) => { asked.pay += 1; return r.abort(); });
  await page.route('**/api/payments/PAY-1', (r) => { asked.status += 1; return r.fulfill({ contentType: 'application/json', body: JSON.stringify({
    payment: { id: 'PAY-1', reference: 'K-PAID1', status: 'captured', amount: 1710, failureCode: null, money: moneyState({ status: 'captured', failure_code: null }) } }) }); });
  await page.route('**/api/orders/announce', (r) => { asked.announce.push(r.request().postDataJSON());
    return r.fulfill({ contentType: 'application/json', body: '{"recorded":true,"reference":"K-PAID1"}' }); });
  await serveNoMenu(page);
  await page.goto('/?lang=de');
  await expect(page.locator('.menu-unavailable')).toBeVisible();
  await expect(page.locator('#cartFab')).toBeHidden();
  await page.evaluate((order) => {
    localStorage.setItem('kairo.payment.v1', JSON.stringify({ id: 'PAY-1', reference: 'K-PAID1', amount: 1710, at: Date.now(), order }));
    localStorage.setItem('kairo.cart.v2', JSON.stringify({ savedAt: Date.now(), items: { koshary: 1 }, menu: 'before' }));
  }, ORDER);
  await page.reload();
  await expect(page.locator('#cartRecoverForm')).toBeVisible({ timeout: 15000 });
  await page.locator('#rName').fill('Erika Gast');
  await page.locator('#rPhone').fill('+49 176 7654321');
  await page.locator('#cartRecoverSend').click();
  await expect.poll(() => asked.announce.length).toBe(1);
  expect(asked.announce[0]).toMatchObject({ paymentId: 'PAY-1', items: { hummus: 2 } });
  expect(decodeURIComponent(await whatsapp())).toContain('2× Hummus — 19,00');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('kairo.payment.v1'))).toBeNull();
  await page.reload();
  await page.waitForTimeout(1500);
  expect([asked.announce.length, asked.pay]).toEqual([1, 0]);
  // What was in the basket is not read, and not lost either.
  expect(await page.evaluate(() => localStorage.getItem('kairo.cart.v2'))).toContain('koshary');
});

test('a payment nobody can answer for is shown by its reference; another language keeps it', async ({ page }) => {
  await page.route('**/api/payments/config', (r) => r.fulfill({ contentType: 'application/json', body: '{"online":true,"methods":["paypal"]}' }));
  await page.route('**/api/payments/PAY-1', (r) => r.abort());
  await serveNoMenu(page);
  await page.goto('/?lang=de');
  await page.evaluate((order) => localStorage.setItem('kairo.payment.v1',
    JSON.stringify({ id: 'PAY-1', reference: 'K-PAID1', amount: 1710, at: Date.now(), order })), ORDER);
  await page.reload();
  await expect(page.locator('#cartPanel')).toContainText('K-PAID1', { timeout: 15000 });
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('kairo:lang')));
  await expect(page.locator('#cartPanel')).toContainText('K-PAID1');
});

test('an order whose answer was lost is asked about with the same id, and no other is sent', async ({ page }) => {
  const sent = [];
  await page.route('**/api/orders/announce', (r) => { sent.push(r.request().postDataJSON());
    return r.fulfill({ contentType: 'application/json', body: '{"recorded":true,"reference":"K-LOST1"}' }); });
  await captureWhatsApp(page);
  await serveNoMenu(page);
  await page.goto('/?lang=de');
  await page.evaluate(() => sessionStorage.setItem(Object.keys(sessionStorage).find((k) => /checkout/i.test(k)) || 'kairo.checkout.v1', JSON.stringify({
    id: '11111111-1111-4111-8111-111111111111', firstAt: Date.now(), message: '1× Hummus', url: 'https://wa.me/x?text=1', shortened: false,
    data: { type: 'pickup', name: 'Erika', phone: '1', when: null }, body: { checkoutId: '11111111-1111-4111-8111-111111111111', items: { hummus: 1 } } })));
  await page.reload();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].checkoutId).toBe('11111111-1111-4111-8111-111111111111');
  await expect(page.locator('.cart-sent')).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('11111111-1111');
  await page.reload();
  await page.waitForTimeout(1000);
  expect(sent).toHaveLength(1);
});

test('the catering page has no till and asks about nothing', async ({ page }) => {
  let asked = 0;
  await page.route('**/api/payments/**', (r) => { asked += 1; return r.abort(); });
  await page.goto('/firmencatering');
  await page.evaluate(() => localStorage.setItem('kairo.payment.v1', JSON.stringify({ id: 'PAY-1', reference: 'K', amount: 1, at: Date.now() })));
  await page.reload();
  await page.waitForTimeout(800);
  expect(asked).toBe(0);
  await expect(page.locator('#cartPanel')).toHaveCount(0);
});
