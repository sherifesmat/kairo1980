/* What a guest and a search engine see of the reviews, for everything /reviews.json can say. */

import { test, expect } from '@playwright/test';

const card = (author) => ({
  author, avatar: '', rating: 5, text: `Worte von ${author}`, lang: 'de',
  publishTime: '2026-08-14T13:24:12.501221536Z', time: ''
});

async function open(page, said) {
  await page.route('**/reviews.json*', (route) => route.fulfill({ json: said }));
  await page.goto('/');
  await page.waitForFunction(() => window.__reviewsSeen, null, { timeout: 7000 });
}

const marked = (page) => page.evaluate(() => {
  const all = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent));
  return all.map((d) => d.aggregateRating).find(Boolean) || null;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => document.addEventListener('kairo:reviews', () => { window.__reviewsSeen = true; }));
});

test('the figures of now, the card that is left, and the same for search engines', async ({ page }) => {
  await open(page, { rating: 5, totalRatings: 30, reviews: [card('Gast Eins')] });
  await expect(page.locator('#reviewsSummary')).toContainText('5,0');
  await expect(page.locator('#reviewsSummary')).toContainText('30 Bewertungen');
  await expect(page.locator('#reviewsTrack')).toContainText('Gast Eins');
  await expect.poll(() => marked(page)).toMatchObject({ ratingValue: 5, reviewCount: 30 });
});

test('no reviews at all: said so, no rating anywhere', async ({ page }) => {
  await open(page, { rating: null, totalRatings: 0, reviews: [] });
  await expect(page.locator('#reviewsSummary')).toHaveText('Noch keine Bewertungen auf Google');
  await expect(page.locator('.reviews-carousel')).toBeHidden();
  expect(await marked(page)).toBeNull();
});

test('not known: nothing is claimed, and never five stars', async ({ page }) => {
  await open(page, { lastUpdated: null, rating: null, totalRatings: null, reviews: [] });
  await expect(page.locator('#reviewsSummary')).toBeEmpty();
  await expect(page.locator('.reviews-carousel')).toBeHidden();
  expect(await marked(page)).toBeNull();
});
