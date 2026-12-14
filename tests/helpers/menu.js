/* One small menu with one of everything, as the document KBOSS sends, and a page that has it.
   Also what docs/contract-examples.json is made from. */

import { readFileSync } from 'node:fs';
import { workerEnv, menuStub } from './env.js';
import { menuMarkup, withMenu, START, END } from '../../worker/menu-document.js';

export const say = (de, en = null, ar = null) => ({ de, en, ar });
export const dish = (id, de, price, more = {}) => ({
  id, name: say(de), text: null, price, diet: null, allergens: [], additives: [], traces: [], caffeine: null,
  choices: [], extras: [], includes: [], contains: [], offWith: [], ...more
});
export const option = (id, de, price, allergens = [], offWith = []) => ({
  id, name: say(de), text: null, price, allergens, additives: [], traces: [], caffeine: null, offWith
});

/** docs/menu-cases.json, which KBOSS has too. */
export const CASES = JSON.parse(readFileSync(new URL('../../docs/menu-cases.json', import.meta.url), 'utf8'));
export const smallMenu = () => structuredClone(CASES.menu);

export const find = (doc, id) => doc.categories.flatMap((c) => c.dishes).find((d) => d.id === id);

/** A page, not the real one, with this menu published in it. */
export async function pageOf(doc, stub = menuStub({})) {
  const html = await (await stub.ASSETS.fetch()).text();
  return withMenu(html.replace('</body>', `${START}${END}</body>`), menuMarkup(doc));
}
export async function envWith(doc, vars = {}, how = {}) {
  const html = await pageOf(doc);
  return { ...workerEnv({}, vars, how), ASSETS: { fetch: async () => new Response(html, {
    status: 200, headers: { 'Content-Type': 'text/html', ETag: '"page-1"' } }) } };
}
