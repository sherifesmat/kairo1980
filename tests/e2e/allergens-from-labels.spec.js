/* The allergens declared from the owner's product labels, 2026-10-11.
   Loop ALLERGENS_FROM_LABELS in sherifesmat/KBOSS. The printed menus send every
   customer here for allergens, so the site has to say at least what the printed
   sheet says: the cake's egg, the kind of nut, and what the cake's maker warns of. */

import { test, expect } from '@playwright/test';

const codes = (page, id) => page.locator(`.mitem[data-item="${id}"] .mname .mallergen-codes`);
const legendItem = (page, code) =>
  page.locator('#allergenLegend .legend-item', { has: page.locator('b', { hasText: new RegExp(`^${code}$`) }) });
const switchTo = (page, label) => page.evaluate((text) => {
  [...document.querySelectorAll('button, a')].find((e) => e.textContent.trim() === text).click();
}, label);

test('the chocolate cake is declared from its label: gluten, egg, milk', async ({ page }) => {
  await page.goto('/?lang=de');
  await expect(codes(page, 'schokoladentoertchen')).toHaveText('a1,c,g');
  await expect(codes(page, 'schokoladentoertchen')).toHaveAttribute('aria-label', 'Allergene: Weizen, Eier, Milch');
  await expect(legendItem(page, 'c')).toHaveText('c Eier');
});

test('the nut is named: walnut on the dishes and in the legend', async ({ page }) => {
  await page.goto('/?lang=de');
  for (const id of ['om-ali', 'sakalans']) {
    await expect(codes(page, id)).toHaveText(/(^|,)h(,|$)/);
    await expect(codes(page, id)).toHaveAttribute('aria-label', /Walnüsse/);
  }
  await expect(legendItem(page, 'h')).toHaveText('h Schalenfrüchte (Walnüsse)');
  await switchTo(page, 'EN');
  await expect(legendItem(page, 'h')).toHaveText('h Tree nuts (walnuts)');
});

test('two nuts on one menu are told apart, dish by dish: no letter stands for both', async ({ page }) => {
  // "h" with two nuts behind it in the legend says which nuts there are, not which of them is
  // in this dish. So they are numbered, and the walnut keeps its own (PRODUCT round 51, E).
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(/(data-item="koshary"[^>]*?) data-allergens="[^"]*"/, '$1 data-allergens="gluten almonds"');
    await route.fulfill({ response, body });
  });
  await page.goto('/?lang=de');
  await expect(codes(page, 'koshary')).toHaveText('a1,h1');
  await expect(codes(page, 'sakalans')).toHaveText('a1,g,h2,k');
  await expect(legendItem(page, 'h1')).toHaveText('h1 Schalenfrüchte (Mandeln)');
  await expect(legendItem(page, 'h2')).toHaveText('h2 Schalenfrüchte (Walnüsse)');
});

test('the cake maker\'s trace warning is in the legend, under the clean dish name, in each language', async ({ page }) => {
  await page.goto('/?lang=de');
  const line = page.locator('#allergenLegend .legend-traces', { hasText: /^Schokoladentörtchen/ });
  await expect(line).toHaveCount(1);
  // The name is followed directly by the separator: the allergen letters painted
  // into the dish name must never leak into it ("Schokoladentörtchena,c,g").
  await expect(line).toHaveText(/^Schokoladentörtchen — /);
  await expect(line).toContainText('Sellerie');
  await expect(line).toContainText('Erdnüsse');
  await expect(line).not.toContainText('a1,c,g');

  await switchTo(page, 'EN');
  await expect(line).toHaveText(/^Schokoladentörtchen — /);
  await expect(line).toContainText('celery');
  await expect(line).toContainText('peanuts');
  await expect(line).not.toContainText('Sellerie');
  await expect(line).not.toContainText('a1,c,g');

  // The open-kitchen note is a different statement and stays as it was.
  await expect(page.locator('#allergenLegend .legend-note')).toContainText('open kitchen');
});

/* Kontrollbericht 08.10.2026 / Anordnung Nr. 31: the cereal is named (Weizen, not "Gluten"),
   and additives are declared on the same page, in the § 5 LMZDV wording. */
test('the gluten cereals are named as wheat and barley, and the drinks declare their additives', async ({ page }) => {
  await page.goto('/');
  const legend = page.locator('#allergenLegend');
  await expect(legend.locator('.legend-item', { hasText: /^a1 / })).toHaveText('a1 Weizen');
  await expect(legend).not.toContainText('a Gluten');
  await expect(legend.locator('.legend-additives')).toContainText('stehen direkt am Gericht oder Getränk');
  await expect(page.locator('.mitem[data-item="fritz-kola-0-33-l"] .madditives')).toHaveText('mit Farbstoff.');
  await expect(page.locator('.mitem[data-item="fritz-zero-kola-0-33-l"] .madditives'))
    .toHaveText('mit Farbstoff, mit Süßungsmitteln, enthält eine Phenylalaninquelle.');
  await expect(page.locator('#speisekarte')).not.toContainText('Sesam, Nüsse, Gluten');
});

/* The three Metro Chef extras, 2026-11-23, declared from Metro's own product sheets. */
test('the fried extras declare their allergens and additives from the supplier sheet', async ({ page }) => {
  await page.goto('/?lang=de');
  await expect(codes(page, 'mozzarella-sticks-6-stueck')).toHaveAttribute('aria-label', 'Allergene: Weizen, Milch');
  await expect(codes(page, 'zwiebelringe-8-stueck')).toHaveAttribute('aria-label', 'Allergene: Weizen');
  await expect(codes(page, 'cheddar-jalapenos-5-stueck')).toHaveAttribute('aria-label', 'Allergene: Weizen, Eier, Milch');
  await expect(page.locator('.mitem[data-item="mozzarella-sticks-6-stueck"] .madditives')).toHaveText('mit Farbstoff, mit Antioxidationsmittel.');
  await expect(page.locator('.mitem[data-item="cheddar-jalapenos-5-stueck"] .madditives')).toHaveText('mit Farbstoff.');
  await expect(page.locator('.mitem[data-item="zwiebelringe-8-stueck"] .madditives')).toHaveCount(0);
  await expect(page.locator('#allergenLegend .legend-traces', { hasText: /^Mozzarella Sticks/ })).toContainText('Eier');
});
