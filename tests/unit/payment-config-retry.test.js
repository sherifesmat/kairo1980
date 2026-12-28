/* Run the real basket's config state machine without a browser or PayPal.
   The browser test additionally proves the form keeps its focus and values. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../../order.js', import.meta.url), 'utf8');
const enabled = { online: true, methods: ['card', 'paypal'] };
const disabled = { online: false, methods: [] };
const ok = (data) => ({ ok: true, json: async () => data });
const failed = { ok: false };

function basket(replies, prepayOnline = true) {
  const choice = { innerHTML: '' };
  const window = {
    KAIRO_CONFIG: { payment: { prepayOnline, onSite: { delivery: ['cash'], pickup: ['cash', 'giro', 'card'] } } }
  };
  let calls = 0;
  // Expose the private functions only in this test, leaving the live script
  // untouched. The rest of the page's rendering is irrelevant to this check.
  const exposed = script.replace(/\}\)\(\);\s*$/, `
    els.panel = { hidden: false };
    applyConfig = function () {};
    window.check = ensurePayConfig;
    window.enabled = onlinePayEnabled;
    window.pickup = function () { form.type = 'pickup'; refreshPaymentChoice(); };
  })();`);
  runInNewContext(exposed, {
    window,
    document: {
      readyState: 'loading', documentElement: { lang: 'en' },
      addEventListener() {},
      getElementById(id) { return id === 'cartPaymentChoice' ? choice : null; }
    },
    fetch: async (path, options) => {
      assert.equal(path, '/api/payments/config');
      assert.equal(options.credentials, 'same-origin');
      const reply = replies[calls++];
      if (reply instanceof Error) throw reply;
      assert.ok(reply, 'unexpected extra request');
      return reply;
    },
    AbortController, setTimeout: (callback, ms) => ms === 750 ? queueMicrotask(callback) : null,
    clearTimeout() {}
  });
  return { ...window, choice, calls: () => calls };
}

test('a failed check is retried once, with a loading status until online is confirmed', async () => {
  const b = basket([new Error('offline'), ok(enabled)]);
  const checking = b.check();
  assert.match(b.choice.innerHTML, /Checking online payment methods/);
  assert.equal(b.enabled(), false);
  // Opening the basket twice during the request must not start another check.
  b.check();
  await checking;
  assert.equal(b.calls(), 2);
  assert.equal(b.enabled(), true);
  assert.match(b.choice.innerHTML, /Pay online now/);
  b.pickup();
  assert.match(b.choice.innerHTML, /cash, girocard or credit card/i);
  assert.match(b.choice.innerHTML, /Pay online now/);
  b.check();
  assert.equal(b.calls(), 2);
});

test('two failed checks allow a new check without reloading, and cash stays available', async () => {
  const b = basket([failed, failed, ok(enabled)]);
  await b.check();
  assert.equal(b.enabled(), false);
  assert.match(b.choice.innerHTML, /Payment on delivery: cash/);
  assert.match(b.choice.innerHTML, /data-pay-config-retry/);
  await b.check();
  assert.equal(b.calls(), 3);
  assert.equal(b.enabled(), true);
  assert.doesNotMatch(b.choice.innerHTML, /data-pay-config-retry/);
});

test('an explicitly disabled checkout stays disabled; an invalid empty list is retryable', async () => {
  const off = basket([ok(disabled)]);
  await off.check();
  off.check();
  assert.equal(off.enabled(), false);
  assert.equal(off.calls(), 1);
  assert.doesNotMatch(off.choice.innerHTML, /data-pay-config-retry|Pay online now/);
  const empty = basket([ok({ online: true, methods: [] }), ok({ online: true, methods: [] })]);
  await empty.check();
  assert.equal(empty.enabled(), false);
  assert.match(empty.choice.innerHTML, /data-pay-config-retry/);
  const localOff = basket([], false);
  localOff.check();
  assert.equal(localOff.calls(), 0);
});
