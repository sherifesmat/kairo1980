/* /speisekarte on a phone: the menu to read, and the way from it into the
   basket. Nothing is ordered here. */

import { test, expect } from '@playwright/test';
import { addItem, openBasket } from './helpers.js';

const PATH = '/speisekarte';

test('a reader finds the dishes and one tap leads to the basket, which still works', async ({ page }) => {
  await page.goto('/');
  await page.locator('.menu-guide-link a').click();
  await expect(page).toHaveURL(/\/speisekarte$/);
  await expect(page.locator('h1')).toHaveText('Ägyptische Gerichte, kurz erklärt');
  await expect(page.locator('#gericht-koshary')).toContainText('Koshary');

  await page.locator('.guide-diet a[href="#gericht-hummus"]').click();
  await expect(page.locator('#gericht-hummus .mname')).toBeInViewport();

  // Not under what is pinned to the top: the nav, and the band while we are away.
  await expect.poll(() => page.evaluate(() => {
    const box = document.querySelector('#gericht-hummus .mname').getBoundingClientRect();
    return !!document.elementFromPoint(box.left + 5, box.top + 5)?.closest('#gericht-hummus');
  })).toBe(true);

  // Before the dishes, and on the first screen unless the closure band fills it.
  await page.goto(PATH);
  const order = page.locator('.guide-cta a').first();
  if (await page.locator('.announce-holiday').isHidden()) await expect(order).toBeInViewport();
  await order.click();
  await expect(page).toHaveURL(/\/#speisekarte$/);
  await addItem(page, 'hummus', 2);
  await openBasket(page);
  await expect(page.locator('#cartBody')).toContainText('Hummus');
});

test('it says what the ordering page says: every dish, at the same price', async ({ page }) => {
  const read = (selector, id) => page.evaluate(([s, attr]) => Object.fromEntries(
    [...document.querySelectorAll(s)].map((el) => [el.getAttribute(attr).replace('gericht-', ''),
      [...el.querySelectorAll('.mprice')].pop().textContent.replace(/\s+/g, ' ').trim()])), [selector, id]);
  await page.goto('/');
  const sold = await read('.mitem[data-item]', 'data-item');
  await page.goto(PATH);
  expect(await read('.mitem[id]', 'id')).toEqual(sold);
});

test('it never starts a basket or the checkout, and asks nobody else for anything', async ({ page }) => {
  const asked = [];
  const broken = [];
  page.on('request', (r) => asked.push(r.url()));
  page.on('console', (m) => { if (m.type() === 'error') broken.push(m.text()); });
  page.on('pageerror', (e) => broken.push(String(e)));
  const response = await page.goto(PATH);
  await page.waitForLoadState('networkidle');

  expect(asked.filter((u) => new URL(u).host !== new URL(page.url()).host)).toEqual([]);
  expect(asked.filter((u) => /\/api\/|pay\.js|qr\.js/.test(u))).toEqual([]);
  expect(broken).toEqual([]);
  await expect(page.locator('#cartFab, #cartPanel')).toHaveCount(0);
  const csp = response.headers()['content-security-policy'];
  expect(csp).toContain("style-src 'self';");
  expect(csp).not.toContain('paypal');
  expect(await page.context().cookies()).toEqual([]);
});

test('the three languages, and nothing wider than the phone in any of them', async ({ page }) => {
  for (const [lang, h1, sub] of [['de', 'Ägyptische', 'Vegan'], ['en', 'Egyptian', 'Vegan'], ['ar', 'المصري', 'نباتي بالكامل']]) {
    await page.goto(`${PATH}?lang=${lang}`);
    await expect(page.locator('h1')).toContainText(h1);
    await expect(page.locator('.guide-diet .tag.v')).toHaveText(sub);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    for (const width of [320, 412]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${lang} ${width}`).toBeLessThanOrEqual(0);
    }
    // No dish is left in German on the other pages where the menu has the words.
    const left = await page.evaluate((l) => [...document.querySelectorAll('.menu-guide .t')]
      .filter((el) => el.textContent !== el.getAttribute('data-pickup-' + l) && el.textContent !== el.getAttribute('data-' + l)).length, lang);
    expect(left).toBe(0);
  }
});

test('on a phone every language button is on the screen, on every page with a menu bar', async ({ page }) => {
  test.setTimeout(120000);
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of ['/', '/firmencatering', PATH]) {
      for (const lang of ['de', 'en', 'ar']) {
        await page.goto(path + '?lang=' + lang);
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        for (const button of ['#btn-de', '#btn-en', '#btn-ar']) {
          const box = await page.locator(button).boundingBox();
          expect(box.x, `${path} ${lang} ${button} at ${width}`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${path} ${lang} ${button} at ${width}`).toBeLessThanOrEqual(width);
        }
      }
    }
  }
});

test('a dish jump clears the sticky header on narrow phones', async ({ page }) => {
  test.setTimeout(90000);
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 800 });
    for (const lang of ['de', 'en', 'ar']) {
      await page.goto(PATH + '?lang=' + lang);
      await page.locator('.guide-diet a[href="#gericht-hummus"]').click();
      await expect.poll(() => page.evaluate(() => {
        const box = document.querySelector('#gericht-hummus .mname').getBoundingClientRect();
        return !!document.elementFromPoint(box.left + 5, box.top + 5)?.closest('#gericht-hummus');
      }), {message: `${lang} at ${width}px`}).toBe(true);
    }
  }
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('the dishes, the hours and the way to order are all there', async ({ page }) => {
    await page.goto(PATH);
    await expect(page.locator('#gericht-koshary')).toBeVisible();
    await expect(page.locator('#hoursTable .hrow')).toHaveCount(7);
    await expect(page.locator('.guide-cta a').first()).toHaveAttribute('href', '/#speisekarte');
  });
});

/* worker/bands.js and renderBands() are one rule written twice, because one
   runs before the page is sent and the other on a tab left open. */
test('the bands the server sends are the bands the page shows once it has run', async ({ page }) => {
  const bands = (source) => {
    const doc = source ? new DOMParser().parseFromString(source, 'text/html') : document;
    return [...doc.querySelectorAll('.announce[data-requires], .announce-code[data-requires]')].map((el) => {
      const name = el.getAttribute('data-requires');
      // The standing offer keeps its words while another band is up.
      return [name, el.hidden, name === 'business' ? '' : [...(el.matches('.t') ? [el] : el.querySelectorAll('.t'))]
        .map((node) => node.textContent.trim()).join(' | ')];
    });
  };
  // The pictures festive.js adds are not the band's words.
  await page.route(/festive\.js/, (route) => route.abort());
  for (const path of ['/', '/firmencatering', PATH]) {
    const html = await (await page.request.get(path)).text();
    await page.goto(path + '?lang=de');
    const sent = await page.evaluate(bands, html);
    expect(sent.length, path).toBeGreaterThan(2);
    const shown = await page.evaluate(bands, null);
    expect(sent, path).toEqual(shown);
  }
});
