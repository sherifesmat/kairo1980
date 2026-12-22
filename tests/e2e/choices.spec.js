/* The KAIRO Bowl, the Menüs and the extras, as a guest meets them.

   The unit tests prove the Worker prices a line key correctly. These prove the
   page builds that key from what the guest ticked, shows the price the Worker
   will charge, and says what is missing in words — in all three languages. */

import { test, expect } from '@playwright/test';
import { openBasket, choosePickup, fillContact, captureWhatsApp } from './helpers.js';

async function openChooser(page, id) {
  const row = page.locator(`.mitem[data-item="${id}"]`);
  await row.scrollIntoViewIfNeeded();
  await row.locator('[data-act="choose"]').click();
  const dialog = page.locator('.chooser');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('a single liver or appetizer switch disables every related choice and restores it on reload', async ({ page }) => {
  let marked = { 'kebda-eskandarany': '2026-10-13T12:00:00Z', 'baba-ghanough': '2026-10-13T12:00:00Z' };
  // Supply only the manual switches: this also exercises the browser's
  // dependency handling when markup was cached without derived attributes.
  await page.route(/\/$|\/\?lang=de$/, async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    body = body.replace(/(id="kairoLive">)([^<]+)/, (_, prefix, json) => {
      const live = JSON.parse(json);
      live.soldOut = marked;
      return prefix + JSON.stringify(live);
    });
    await route.fulfill({ response, body });
  });
  await page.goto('/?lang=de');
  for (const id of ['kebda-eskandarany', 'kebda-eskandarany-menue', 'etwas-von-allem']) {
    const row = page.locator('.mitem[data-item="' + id + '"]');
    await expect(row).toHaveClass(/is-soldout/);
    await expect(row.locator('button.qty-add')).toHaveCount(0);
  }
  let dialog = await openChooser(page, 'kairo-bowl');
  await expect(dialog.locator('input[value="kebda"]')).toHaveCount(0);
  await expect(dialog.locator('.chooser-opt.is-soldout', { hasText: 'Kebda' })).toContainText('Ausverkauft');
  await expect(dialog.locator('input[value="haehnchen"]')).toBeEnabled();
  marked = {};
  await page.reload();
  dialog = await openChooser(page, 'kairo-bowl');
  await expect(dialog.locator('input[value="kebda"]')).toBeEnabled();
  await dialog.locator('[data-act="chooser-close"]').click();
  await expect(page.locator('.mitem[data-item="etwas-von-allem"]')).not.toHaveClass(/is-soldout/);
});

test('a bowl is one dish on the menu, with its toppings priced in its row', async ({ page }) => {
  await page.goto('/?lang=de');
  const bowl = page.locator('.mitem[data-item="kairo-bowl"]');
  await expect(bowl.locator('.mchoice[data-option]')).toHaveCount(6);   // 2 bases, 4 toppings
  // A base has its price; a topping adds to it.
  await expect(bowl.locator('.mchoice[data-option="nudeln"] .mchoice-price')).toHaveText('7,00 €');
  await expect(bowl.locator('.mchoice[data-option="kebda"] .mchoice-price')).toHaveText('+8,50 €');
  // The old plate section is gone, and nothing on the page still points at it.
  await expect(page.locator('.mitem[data-item="kebda"]')).toHaveCount(0);
  await expect(page.locator('.mitem[data-item="haehnchenschlegel"]')).toHaveCount(0);
  await expect(page.locator('.cat-name', { hasText: 'Aus unserer Küche' })).toHaveCount(0);
});

test('the bowl asks for what is missing, by name, instead of refusing silently', async ({ page }) => {
  await page.goto('/?lang=de');
  const dialog = await openChooser(page, 'kairo-bowl');
  const add = dialog.locator('[data-act="chooser-add"]');
  await expect(add).toBeEnabled();

  await add.click();
  await expect(dialog.locator('#chooserHint')).toHaveText('Bitte wähle: Basis');
  await dialog.locator('input[value="nudeln"]').check();
  await add.click();
  await expect(dialog.locator('#chooserHint')).toHaveText('Bitte wähle: Topping');
  await expect(page.locator('#cartFab')).toBeHidden();
});

test('topping and extras set the price, and the same bowl twice is one line', async ({ page }) => {
  await page.goto('/?lang=de');
  let dialog = await openChooser(page, 'kairo-bowl');
  await dialog.locator('input[value="nudeln"]').check();
  await dialog.locator('input[value="kebda"]').check();
  await dialog.locator('input[value="hausgemachter-karkadeh-0-5-l"]').check();
  // One drink at most: the other drinks go quiet once one is ticked.
  await expect(dialog.locator('input[value="fritz-kola-0-33-l"]')).toBeDisabled();
  await expect(dialog.locator('[data-act="chooser-add"]')).toContainText('20,00');   // 15,50 + 4,50
  await dialog.locator('[data-act="chooser-add"]').click();
  await expect(dialog).toBeHidden();

  dialog = await openChooser(page, 'kairo-bowl');
  await dialog.locator('input[value="nudeln"]').check();
  await dialog.locator('input[value="kebda"]').check();
  await dialog.locator('input[value="hausgemachter-karkadeh-0-5-l"]').check();
  await dialog.locator('[data-act="chooser-add"]').click();

  await expect(page.locator('.mitem[data-item="kairo-bowl"] .qty-in')).toHaveText('2 im Warenkorb');
  await openBasket(page);
  const lines = page.locator('.cart-line');
  await expect(lines).toHaveCount(1);
  // The dish on its line; what it was made with and what was added beneath it,
  // never run into the name — that wrapped a bowl over four lines.
  const opts = lines.first().locator('.cart-line-opts');
  await expect(opts).toHaveText(['Nudeln · Kebda', '+ Hausgemachter Karkadeh (0,5 l)']);
  await expect(lines.first().locator('.cart-line-name')).toContainText(/^KAIRO Bowl/);
  await expect(lines.first().locator('.qty-num')).toHaveText('2');
  await expect(lines.first().locator('.cart-line-price')).toContainText('40,00');
});

test('the chooser reads like Lieferando: required and optional, how many, and a quantity', async ({ page }) => {
  await page.goto('/?lang=de');
  const dialog = await openChooser(page, 'kairo-bowl');
  await expect(dialog.locator('.chooser-desc')).toContainText('Wähle zuerst die Basis');
  const basis = dialog.locator('fieldset[data-section="basis"]');
  await expect(basis.locator('.chooser-badge')).toHaveText('Pflichtfeld');
  await expect(basis.locator('.chooser-rule')).toHaveText('Wähle 1');
  const sides = dialog.locator('fieldset[data-section="beilagen-bowl"]');
  await expect(sides.locator('.chooser-badge')).toHaveText('Optional');
  await expect(sides.locator('.chooser-rule')).toHaveText('Bis zu 3');

  await dialog.locator('input[value="reis"]').check();
  await dialog.locator('input[value="haehnchen"]').check();
  await dialog.locator('[data-act="chooser-inc"]').click();
  await dialog.locator('[data-act="chooser-inc"]').click();
  await expect(dialog.locator('#chooserQty')).toHaveText('3');
  await expect(dialog.locator('[data-act="chooser-add"]')).toContainText('45,00');   // 3 × 15,00
  await dialog.locator('[data-act="chooser-add"]').click();

  await openBasket(page);
  await expect(page.locator('.cart-line .qty-num')).toHaveText('3');
});

test('a Menü costs the same whichever drink is chosen', async ({ page }) => {
  await page.goto('/?lang=de');
  const dialog = await openChooser(page, 'hawawshy-menue');
  await expect(dialog.locator('.chooser-rule')).toContainText('im Preis enthalten');
  await dialog.locator('input[value="hausgemachter-karkadeh-0-5-l"]').check();
  await expect(dialog.locator('[data-act="chooser-add"]')).toContainText('24,00');
  await dialog.locator('input[value="mineralwasser-still-0-25-l"]').check();
  await expect(dialog.locator('[data-act="chooser-add"]')).toContainText('24,00');
});

test('the order the restaurant reads names every choice, and the Worker prices it', async ({ page }) => {
  const whatsapp = await captureWhatsApp(page);
  await page.goto('/?lang=de');
  const dialog = await openChooser(page, 'hawawshy');
  await dialog.locator('input[value="steakhouse-pommes"]').check();
  await dialog.locator('[data-act="chooser-add"]').click();

  await openBasket(page);
  await choosePickup(page);
  await fillContact(page, {});
  // The basket the page built, read before sending empties it.
  const items = await page.evaluate(() => JSON.parse(localStorage.getItem('kairo.cart.v2') || 'null'));
  const announced = page.waitForResponse((r) => r.url().includes('/api/orders/announce'));
  await page.locator('#cartSend').click();

  const message = decodeURIComponent((await whatsapp()).split('?text=')[1]);

  /* The expected line is read from the prices the page itself carries — never
     typed. This test said 23,00 for six weeks after the sandwich went to 18 €
     (PR #19), red on every run, because a price written into a test is a
     second copy of the menu. Loop WEBSITE_ORDERING, C. */
  const cents = (id) => page.locator(`.mitem[data-item="${id}"]`).first().getAttribute('data-price')
    .then((v) => Math.round(Number(v) * 100));
  const line = (await cents('hawawshy')) + (await cents('steakhouse-pommes'));
  const euro = (c) => (c / 100).toFixed(2).replace('.', ',');
  expect(message).toContain(`1× Hawawshy + Steakhouse Pommes — ${euro(line)}`);

  /* And independently, the Worker's price for the very key the basket built.
     DOM against DOM alone would agree with itself whatever it said. */
  const quote = await (await page.request.post('/api/payments/quote', {
    data: { items: (items && items.items) || {}, type: 'pickup' }
  })).json();
  expect(quote.subtotal).toBe(line);
  expect(quote.total).toBe(quote.subtotal - quote.discount);
  expect(message).toContain(euro(quote.total));

  // The server accepted the key it was sent: a 400 here would mean the page
  // and the Worker disagree about what a Hawawshy with fries is.
  // (202 is the per-address throttle, which records nothing but is not a no.)
  expect([200, 202]).toContain((await announced).status());
});

test('in Arabic the chooser reads right to left, in Arabic', async ({ page }) => {
  await page.goto('/?lang=ar');
  const dialog = await openChooser(page, 'kairo-bowl');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(dialog.locator('.chooser-title')).toContainText('طبق KAIRO');
  await expect(dialog.locator('.chooser-legend').first()).toHaveText('القاعدة');
  await expect(dialog.locator('label', { hasText: 'مكرونة' })).toHaveCount(1);
  await expect(dialog.locator('[data-act="chooser-add"]')).toContainText('ضيف للسلة');
});

test('a basket holding a dish that left the menu is cleaned, and the guest told', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('kairo.cart.v2', JSON.stringify({
      savedAt: Date.now(), items: { kebda: 2, hummus: 1 }
    }));
  });
  await page.goto('/?lang=de');
  await openBasket(page);
  await expect(page.locator('.cart-line')).toHaveCount(1);
  await expect(page.locator('#cartSoldOutNote')).toContainText('nicht mehr auf der Karte');
});

test('each bowl choice shows its own allergens, on the menu and in the chooser', async ({ page }) => {
  // The bowl's own letters are its base and topping alternatives (a,g). A guest choosing
  // Nudeln with Aubergine is not eating milk, and must be able to read that
  // before ordering (PO-05, MENU_SYNC round 7). An empty mark is a statement
  // — "nothing declarable" — so it is asserted, not skipped.
  const own = { reis: 'a1,g', nudeln: 'a1', haehnchen: 'g', aubergine: '', soguk: '', kebda: '' };
  await page.goto('/?lang=de');
  const bowl = page.locator('.mitem[data-item="kairo-bowl"]');
  await expect(bowl.locator('.mname .mallergen-codes')).toHaveText('a1,g');
  for (const [option, codes] of Object.entries(own)) {
    await expect(bowl.locator(`.mchoice[data-option="${option}"] .mallergen-codes`)).toHaveText(codes);
  }

  const dialog = await openChooser(page, 'kairo-bowl');
  const mark = (value) => dialog.locator('label.chooser-opt', { has: page.locator(`input[value="${value}"]`) })
    .locator('.mallergen-codes');
  await expect(mark('reis')).toHaveText('a1,g');
  await expect(mark('nudeln')).toHaveText('a1');
  await expect(mark('haehnchen')).toHaveText('g');
  await expect(mark('aubergine')).toHaveCount(0);
  await expect(mark('tahini-dip')).toHaveText('g,k');          // an extra says its own too
  await expect(mark('tahini-dip')).toHaveAttribute('title', /Milch.*Sesam/);
  await expect(mark('salata-baladi')).toHaveCount(0);

  // The letters are for the guest, never part of the name the order carries.
  await dialog.locator('input[value="nudeln"]').check();
  await dialog.locator('input[value="aubergine"]').check();
  await dialog.locator('[data-act="chooser-add"]').click();
  await openBasket(page);
  await expect(page.locator('#cartPanel')).toContainText('Nudeln');
  await expect(page.locator('#cartPanel')).not.toContainText(/Nudelna|Aubergine,|Nudeln a\b/);
});

test('with the basket switched off, the menu still declares every Menü and every choice', async ({ page }) => {
  // config.js is the one switch; changing it for this page alone keeps the
  // test from touching anything another test reads. Without the basket the
  // Menüs were never given their parts' allergens at all.
  await page.route('**/config.js*', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/cartEnabled:\s*true/, 'cartEnabled: false');
    await route.fulfill({ response, body });
  });
  await page.goto('/?lang=de');
  await expect(page.locator('body')).toHaveClass(/no-cart/);
  await expect(page.locator('#cartFab, .cart-fab')).toHaveCount(0);
  for (const menu of ['hawawshy-menue', 'kebda-eskandarany-menue', 'soguk-baladi-menue']) {
    await expect(page.locator(`.mitem[data-item="${menu}"] .mname .mallergen-codes`)).toHaveText('a1,g,k');
  }
  await expect(page.locator('.mchoice[data-option="reis"] .mallergen-codes')).toHaveText('a1,g');
});

test('a part that declares nothing leaves its Menü pending, never "none"', async ({ page }) => {
  // MENU_SYNC round 8 (MS-08-01): a sandwich with no declaration showed *
  // itself, while its Menü read "" — "no declarable allergens". Only an
  // explicit empty declaration means none. Every other dish is declared, so
  // the legend's * comes from the undeclared sandwich or the pending Menü
  // derived from it; the next test isolates the sandwich's own contribution.
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(/(data-item="hawawshy"[^>]*?) data-allergens="[^"]*"/, '$1');
    await route.fulfill({ response, body });
  });
  await page.goto('/?lang=de');
  const codes = (id) => page.locator(`.mitem[data-item="${id}"] .mname .mallergen-codes`);
  await expect(page.locator('.mitem[data-item="hawawshy"]')).not.toHaveAttribute('data-allergens', /./);
  await expect(codes('hawawshy')).toHaveText('*');
  await expect(codes('hawawshy-menue')).toHaveText('*');
  await expect(codes('kebda-eskandarany-menue')).toHaveText('a1,g,k');   // its parts are declared
  await expect(codes('steakhouse-pommes')).toHaveText('');              // explicit empty is none
  await expect(page.locator('#allergenLegend .legend-item', { hasText: '*' })).toHaveCount(1);
});

test('the chooser keeps each choice\'s allergens through a language switch, in words of that language', async ({ page }) => {
  await page.goto('/?lang=de');
  const dialog = await openChooser(page, 'kairo-bowl');
  const mark = (value) => dialog.locator('label.chooser-opt', { has: page.locator(`input[value="${value}"]`) })
    .locator('.mallergen-codes');
  const switchTo = (label) => page.evaluate((text) => {
    [...document.querySelectorAll('button, a')].find((e) => e.textContent.trim() === text).click();
  }, label);

  await expect(mark('tahini-dip')).toHaveAttribute('title', 'Allergene: Milch, Sesam');
  await switchTo('EN');
  await expect(mark('reis')).toHaveText('a1,g');
  await expect(mark('haehnchen')).toHaveText('g');
  await expect(mark('tahini-dip')).toHaveText('g,k');
  await expect(mark('tahini-dip')).toHaveAttribute('title', 'Allergens: milk, sesame');
  await expect(page.locator('.mchoice[data-option="nudeln"] .mallergen-codes')).toHaveText('a1');
  await switchTo('العربية');
  await expect(mark('reis')).toHaveText('a1,g');
  await expect(mark('tahini-dip')).toHaveText('g,k');
  await expect(mark('tahini-dip')).toHaveAttribute('aria-label', /لبن.*سمسم/);
  await expect(page.locator('.mchoice[data-option="nudeln"] .mallergen-codes')).toHaveText('a1');
});

test('an undeclared dish on its own registers the pending legend entry', async ({ page }) => {
  // MENU_SYNC round 9 (ChatGPT): the test above cannot tell whether the legend's *
  // came from the undeclared sandwich or from the Menü derived from it, which
  // carries a literal 'pending'. Koshary is in no Menü and every other dish is
  // declared, so the only source left is paint() reading a missing declaration.
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(/(data-item="koshary"[^>]*?) data-allergens="[^"]*"/, '$1');
    await route.fulfill({ response, body });
  });
  await page.goto('/?lang=de');
  const codes = (id) => page.locator(`.mitem[data-item="${id}"] .mname .mallergen-codes`);
  await expect(page.locator('.mitem[data-item="koshary"]')).not.toHaveAttribute('data-allergens', /./);
  await expect(codes('koshary')).toHaveText('*');
  await expect(codes('steakhouse-pommes')).toHaveText('');
  for (const menu of ['hawawshy-menue', 'kebda-eskandarany-menue', 'soguk-baladi-menue']) {
    await expect(codes(menu)).toHaveText('a1,g,k');
  }
  await expect(page.locator('#allergenLegend .legend-item', { hasText: '*' })).toHaveCount(1);
});

/* The four finger foods guests share, in two sizes (owner, 22 Dec 2026, KBOSS loop MENU_PRICES). */
for (const [dish, small, large, one, two, codes] of [
  ['buffalo-chicken-wings', '6-stueck', '12-stueck', '8,50', '16,00', 'a1,a2'],
  ['frischkaese-jalapenos', '5-stueck', '10-stueck', '7,50', '14,00', 'a1,c,g'],
  ['mozzarella-sticks-6-stueck', '6-stueck', '12-stueck', '7,00', '13,00', 'a1,g'],
  ['cheddar-jalapenos-5-stueck', '5-stueck', '10-stueck', '7,50', '14,00', 'a1,c,g']
]) {
  test(`${dish} is sold in two sizes, with a dip only if the guest wants one`, async ({ page }) => {
    await page.goto('/?lang=de');
    await expect(page.locator(`.mitem[data-item="${dish}"] .mname .mallergen-codes`)).toHaveText(codes);
    const dialog = await openChooser(page, dish);
    const add = dialog.locator('[data-act="chooser-add"]');
    await dialog.locator(`input[value="${small}"]`).check();
    await expect(add).toContainText(one);
    await dialog.locator(`input[value="${large}"]`).check();
    await expect(add).toContainText(two);
    await dialog.locator('input[value="habanero-sauce"]').check();
    await expect(add).toContainText(two.replace(/^\d+,\d+$/, (v) => (Number(v.replace(',', '.')) + 2.5).toFixed(2).replace('.', ',')));
  });
}
