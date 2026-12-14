/* The menu a guest reads when it was sent from KBOSS (PRODUCT round 51): the same page as the one
   written by hand, what is in what they chose, and no order for a menu they did not see. */

import { test, expect } from '@playwright/test';
import { openBasket, choosePickup, fillContact } from './helpers.js';
import { documentFrom, menuMarkup, withMenu } from '../../worker/menu-document.js';
import { find } from '../helpers/menu.js';

/** Serves the page with another menu in it, as the Worker does with the row `menu`. */
async function serve(page, change, island = {}) {
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const doc = documentFrom(html);
    change(doc);
    await route.fulfill({ response, body: withMenu(html, menuMarkup(doc))
      .replace(/(id="kairoLive"[^>]*>)([^<]+)/, (_, tag, json) => tag + JSON.stringify({ ...JSON.parse(json), ...island })) });
  });
}

/* Everything a guest can read or have read to them, and what a search engine is told. */
const told = (page) => page.evaluate(() => {
  const section = document.querySelector('#speisekarte .menu-section');
  return {
    text: section.innerText.replace(/\s+/g, ' ').trim(),
    marks: [...section.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')),
    data: JSON.parse(document.getElementById('restaurantSchema').textContent).hasMenu
  };
});

test('sent unchanged it is the same page, in every language', async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage();
  await serve(other, () => {});
  for (const lang of ['de', 'en', 'ar']) {
    await page.goto(`/?lang=${lang}`);
    await other.goto(new URL(`/?lang=${lang}`, page.url()).href);
    const [mine, sent] = [await told(page), await told(other)];
    expect(sent.text.length).toBeGreaterThan(2000);
    expect(sent).toEqual(mine);
  }
  await other.context().close();
});

test('what is in the bowl is told for the bowl that was chosen, with its drink, and again in the basket', async ({ page }) => {
  await serve(page, (doc) => {
    const bowl = find(doc, 'kairo-bowl');
    bowl.allergens = ['celery'];
    bowl.choices[0].options[0].allergens = [];
    bowl.choices[1].options.forEach((o, i) => { o.allergens = i ? ['milk'] : ['rye']; });
    find(doc, 'fritz-kola-0-33-l').caffeine = { mgPer100ml: 25 };
  });
  await page.goto('/?lang=de');
  // A second cereal: both are numbered, and "only wheat" is no longer said.
  await expect(page.locator('#allergenLegend')).toContainText('a2 Roggen');
  await expect(page.locator('#allergenLegend')).not.toContainText('ausschließlich Weizen');
  await expect(page.locator('[data-item="fritz-kola-0-33-l"] .mcaffeine')).toContainText('nicht empfohlen. (25 mg/100 ml)');

  await page.locator('[data-item="kairo-bowl"] [data-act="choose"]').click();
  const contains = page.locator('#chooserContains');
  await expect(contains).toHaveText('Ihre Auswahl enthält: Sellerie.');
  const pick = (name) => page.locator('.chooser-opt', { hasText: name }).first().locator('input').check();
  await page.locator('.chooser-group').nth(0).locator('input').first().check();
  await page.locator('.chooser-group').nth(1).locator('input').first().check();
  await expect(contains).toHaveText('Ihre Auswahl enthält: Roggen, Sellerie.');
  await page.locator('.chooser-group').nth(1).locator('input').nth(1).check();
  await expect(contains).toHaveText('Ihre Auswahl enthält: Milch, Sellerie.');
  await pick('Fritz Kola');
  await expect(contains).toContainText('Erhöhter Koffeingehalt');
  await page.locator('.chooser-add').click();
  await openBasket(page);
  await expect(page.locator('.cart-line')).toContainText('Ihre Auswahl enthält: Milch, Sellerie.');
  await expect(page.locator('.cart-line')).toContainText('mit Farbstoff');
});

test('an open question about a part is said beside what is known', async ({ page }) => {
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text())
      .replace(/(data-option="reis")( data-allergens="[^"]*")?/, '$1 data-allergens="pending"') });
  });
  await page.goto('/?lang=de');
  await page.locator('[data-item="kairo-bowl"] [data-act="choose"]').click();
  await page.locator('input[value="reis"]').check();
  await expect(page.locator('#chooserContains')).toContainText('Für einen Teil Ihrer Auswahl liegen uns die Angaben noch nicht vor');
  await expect(page.locator('#chooserContains')).toContainText('Milch');
});

test('an order names the menu it was chosen from; another menu since then is told, and the basket starts again', async ({ page }) => {
  const bodies = [];
  await page.route('**/api/orders/announce', async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify(
      { recorded: false, definitive: true, error: { code: 'menu_changed', message: 'x' } }) });
  });
  await serve(page, () => {}, { menu: 'menu-one', menuSent: true });
  await page.goto('/?lang=de');
  await page.locator('[data-item="hummus"] [data-act="inc"]').click();
  await openBasket(page);
  await choosePickup(page);
  await fillContact(page);
  await page.locator('#cartSend, [data-act="send"], .cart-send').first().click();
  const refused = page.locator('[data-code="menu_changed"]');
  await expect(refused).toContainText('Unsere Speisekarte hat sich geändert');
  expect(bodies).toHaveLength(1);
  expect(bodies[0].menu).toBe('menu-one');

  await page.unroute((url) => url.pathname === '/');
  await page.unrouteAll();
  await serve(page, (doc) => { find(doc, 'hummus').allergens = ['celery', 'sesame']; }, { menu: 'menu-two', menuSent: true });
  await refused.locator('[data-payact="reload"]').click();
  await expect(page.locator('#menuChangedNote')).toContainText('Bitte stellen Sie Ihren Warenkorb noch einmal zusammen');
  await expect(page.locator('#cartFab')).toBeHidden();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('hummus');
});
