/* Migration 0014 on D1's real engine (PRODUCT round 51, C.4): every receipt of 0013 kept, nothing
   carried out again, then one menu sent, sent again, raced and stopped half way. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import '../helpers/page-worker.js';
import { smallMenu, pageOf, find } from '../helpers/menu.js';
import { changeMenu, menuLook } from '../../worker/setting-commands.js';
import { writePrices } from '../../worker/settings.js';

const LAST = '0014_the_menu_from_kboss.sql';
const root = mkdtempSync(join(tmpdir(), 'kairo-workerd-menu-'));
const state = join(root, 'state');
const config = join(root, 'wrangler.json');
const migrate = () => execFileSync(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'),
  'd1', 'migrations', 'apply', 'test-db', '--local', '--persist-to', state, '--config', config],
{ stdio: 'pipe', env: { ...process.env, CI: '1' } });
let proxy;
let env;
let was;
const open = async () => {
  proxy = await getPlatformProxy({ configPath: config, persist: { path: join(state, 'v3') } });
  const html = await pageOf(smallMenu());
  env = { DB: proxy.env.DB, COMMAND_MENU: 'on', ASSETS: { fetch: async () => new Response(html) } };
};
const rows = async (sql) => (await env.DB.prepare(sql).all()).results;
const uuid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const ask = async (door, payload) => (await door(new Request('https://x/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 1, ...payload })
}), env)).body;
const look = async () => (await ask(menuLook, { commandId: null })).look;
const OLD = 'SELECT command_id, topic, key, request_digest, generation_before, changed, value, at FROM setting_commands ORDER BY command_id';
const REST = ['SELECT * FROM settings ORDER BY key', 'SELECT * FROM setting_generations ORDER BY key'];

before(async () => {
  mkdirSync(join(root, 'migrations'));
  for (const file of readdirSync('migrations').filter((f) => f < LAST)) copyFileSync(join('migrations', file), join(root, 'migrations', file));
  writeFileSync(config, JSON.stringify({ name: 'test', compatibility_date: '2026-07-26', d1_databases: [
    { binding: 'DB', database_name: 'test-db', database_id: '00000000-0000-4000-8000-000000000000', migrations_dir: 'migrations' }] }));
  migrate();
  await open();
  // One change, one that changed nothing, one that took a row away, and /admin pressed since.
  const put = (n, topic, key, generation, changed, value) => env.DB.prepare(`INSERT INTO setting_commands
    (command_id, topic, key, request_digest, generation_before, changed, value, at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '2026-12-14T11:00:00.000Z')`).bind(uuid(n), topic, key, String(n).repeat(64), generation, changed, value).run();
  await put(1, 'mode', 'service_mode', 0, 1, '"pickup"');
  await put(2, 'mode', 'service_mode', 1, 0, '"pickup"');
  await put(3, 'holiday', 'holiday', 0, 1, '{"from":"2027-01-01","until":"2027-01-05"}');
  await put(4, 'holiday', 'holiday', 1, 1, null);
  await env.DB.prepare(`UPDATE settings SET value = '"delivery"' WHERE key = 'service_mode'`).run();
  was = await Promise.all([OLD, ...REST].map(rows));
  await proxy.dispose();
  copyFileSync(join('migrations', LAST), join(root, 'migrations', LAST));
  migrate();
  await open();
}, { timeout: 120000 });
after(async () => {
  await proxy?.dispose();
  rmSync(root, { recursive: true, force: true });
});

test('0014 keeps every receipt, setting and count, and carries nothing out again', async () => {
  assert.equal(was[0].length, 4);
  assert.deepEqual(await Promise.all([OLD, ...REST].map(rows)), was);
  assert.deepEqual(await rows("SELECT name FROM sqlite_master WHERE name LIKE '%0014%'"), []);
  migrate();
  assert.deepEqual(await Promise.all([OLD, ...REST].map(rows)), was);
  for (const sql of ['UPDATE setting_commands SET at = at', 'DELETE FROM setting_commands']) {
    await assert.rejects(env.DB.prepare(sql).run(), /append-only/);
  }
});

test('a menu: sent, sent again, over a price, two at once, and all or nothing', async () => {
  const first = await look();
  const mine = structuredClone(first.document);
  find(mine, 'cola').price = 380;
  const command = { commandId: uuid(10), expectedState: first.state, value: mine };
  const twice = await Promise.all([ask(changeMenu, command), ask(changeMenu, command)]);
  assert.deepEqual(twice.map((a) => a.outcome), ['applied', 'applied']);
  assert.deepEqual(twice[0].receipt, twice[1].receipt);
  assert.deepEqual((await look()).document, mine);

  await writePrices(env, { cola: 420 }, 1);
  const over = await look();
  assert.equal(find(over.document, 'cola').price, 420);
  // Half way: the price cannot be taken away, so the menu is not changed either.
  await env.DB.prepare("CREATE TRIGGER stuck BEFORE DELETE ON settings WHEN OLD.key = 'prices' BEGIN SELECT RAISE(ABORT, 'stuck'); END").run();
  const reset = { commandId: uuid(11), expectedState: over.state, value: mine };
  await assert.rejects(ask(changeMenu, reset), /stuck/);
  assert.deepEqual([(await look()).state, (await rows('SELECT * FROM setting_commands')).length], [over.state, 5]);
  await env.DB.prepare('DROP TRIGGER stuck').run();
  const done = await ask(changeMenu, reset);
  assert.deepEqual([done.receipt.changed, find(done.look.document, 'cola').price], [true, 380]);
  assert.deepEqual(await rows("SELECT key FROM settings WHERE key IN ('prices', 'addons')"), []);

  const same = await ask(changeMenu, { commandId: uuid(12), expectedState: done.look.state, value: mine });
  assert.deepEqual([same.outcome, same.receipt.changed, same.look.state], ['applied', false, done.look.state]);
  const others = [390, 400].map((price) => { const d = structuredClone(mine); find(d, 'cola').price = price; return d; });
  const race = await Promise.all(others.map((value, i) => ask(changeMenu, { commandId: uuid(20 + i), expectedState: same.look.state, value })));
  assert.deepEqual(race.map((r) => r.error?.code ?? r.outcome).sort(), ['applied', 'changed']);
});
