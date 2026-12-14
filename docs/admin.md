# The admin area

`https://kairo1980.de/admin` — internal, not linked from anywhere, not indexed,
never cached. It is the one page on this site a person signs into.

## Getting in

Two Cloudflare secrets, and nothing in this repository:

```
npx wrangler secret put ADMIN_USER
npx wrangler secret put ADMIN_PASSWORD
```

Both take effect immediately — a secret is not a deploy. They can also be set
from a phone: Cloudflare dashboard → Workers & Pages → `kairo1980` → Settings →
Variables and Secrets.

**Set neither and the admin area opens for nobody.** That is deliberate: a lock
that has not been configured is not the same thing as an unlocked door, and the
login page says so plainly rather than failing in a way that invites guessing.

Let a password manager generate the password. What protects this page is the
password's length; everything below only closes the ways around it.

On the phone that will actually use it: open `/admin`, sign in, let the keychain
save it, then Share → Add to Home Screen. After that it is an icon, and the
emergency procedure is two taps.

## What the login does, and why

- **Both fields are checked.** The page this replaced read the password and
  threw the username away — a shared secret with a username field drawn around
  it. A wrong username now fails exactly as a wrong password does.
- **Comparisons are over SHA-256 digests**, which are always 32 bytes, so the
  time taken cannot reveal how long the real secret is. The previous length
  check leaked precisely that.
- **Nothing short-circuits.** Username and password are both hashed and both
  compared before either result is read, so "right user, wrong password" is
  indistinguishable from "wrong user, wrong password" — from the outside and
  from the clock.
- **The error never says which half was wrong.** Confirming the username is
  giving away half the answer.
- **A failed attempt waits 400 ms.** Not a defence against a distributed
  attack — the password's own length is that — but it takes the cheapest
  scripted guessing off the table, and failures are logged with the calling IP.

## The session

A cookie holding an expiry and an HMAC of it. `HttpOnly`, `Secure`,
`SameSite=Strict`, thirty days. There is no session table: the signature is
what makes the cookie unforgeable, so nothing is stored and nothing goes stale.
`SameSite=Strict` is also why the forms here need no CSRF token — the cookie is
never sent on a request that started on somebody else's page.

Thirty days is a decision, not an oversight. This is the switch a restaurant
reaches for when something has gone wrong, and being asked to remember a
password at that moment is how the switch does not get thrown.

**The signing key is derived from the credentials themselves** rather than kept
as a third secret. So changing the username or the password invalidates every
cookie ever issued, on every device. That is the lost-phone procedure, and it
is one command:

```
npx wrangler secret put ADMIN_PASSWORD
```

## Why `/admin` and not `/api/admin`

`worker/index.js` hands every path that is not `/api/` or `/admin` straight to
the static assets without looking at it — that is the shape of the whole site.
The admin area is a place a person goes rather than a call a program makes, so
it gets a path that reads like one. No file matches `/admin`, so it would
otherwise fall through to the 404 asset; `worker/index.js` claims it explicitly.

## What is on it

| Page | What it is |
| --- | --- |
| `/admin` | The list. |
| `/admin/orders` | Settled payments for a day, and — highlighted — every paid order that never reached the chat. Never a name, phone number or address: those never reach this server. |
| `/admin/dishes` | Sold out: mark one dish or Bowl option; related dishes follow automatically until the source is unticked. |
| `/admin/prices` | What a dish or a bowl topping costs. Live on the page, in the basket and at the till on save. The figure in `index.html` is only the starting price; what is set here is the price. Extras cost what their own dish costs, so there is nothing separate to set. Lieferando and Uber Eats are priced in their own portals. |

## Related sold-out dishes

Tick one item on `/admin/dishes` and save. Kebda/liver and Soguk link the
sandwich, its Menü and the corresponding Bowl topping. Either the sandwich or
the topping can be used as the source switch. A missing Hummus, Baba Ghanough
or eingelegte Auberginen also takes Etwas von allem off the menu.

Affected rows say “Automatisch ausverkauft” and need no extra tick. Untick the
original source and save to restore the related items. Anything explicitly
ticked separately remains unavailable. These dependencies also apply in the
guest's basket and the server's payment validation.

Declare components with `data-contains` on a dish. Shared availability links
use `data-unavailable-with` on a dish or choice option; use reciprocal links
when either item should switch off the other. IDs are the menu's existing IDs,
including `kairo-bowl:kebda` for a choice. This does not change prices,
allergens or the available recipes.

## The holiday band

Two dates on the dashboard put a band across the top of the homepage and of
`/firmencatering`, in all three languages: *closed from the 9th to the 18th,
back on the 19th*. `Back on` is the day the shop reopens, not the last day
closed — the last day closed is derived from it, so the dashboard and the
website cannot name different days.

It goes up the moment it is saved and comes down by itself on the morning you
are back. Nothing has to run and nothing has to be undone; a band nobody
remembers to remove is exactly the failure this shape avoids.

**It announces, and on the days it covers it also stops the till.** One save,
nothing else to remember: orders are refused from the first day away until the
morning you are back, in the browser and at `/api/payments` both, and they
start again by themselves.

It did not always. The band and the till were two facts and the routes asked
only one, so a holiday announced correctly went on selling for the whole
absence — and an order arrived on the third morning away, for a shop with
nobody in it. The two dates already said which days those were.

Nor was the switch a workaround. Closed by hand with no end named it runs to
midnight tonight, which is right for a closure and lapses every night of a
fortnight, reopening the till each morning. A holiday cannot be something
somebody remembers to re-enforce daily from wherever they are.

**Days before the first one are untouched.** The band is meant to go up weeks
ahead, and those weeks are open for business. The card says which of the two it
is doing. To stop orders sooner, use the switch at the top of the page.

**And a guest can still order ahead for the day you are back.** A holiday
withholds a moment, not the order — that booking is the most valuable one the
site takes all fortnight.

The switch stays a separate control, because it is still the only one that fits
a burst pipe: a shop closed for two hours wants no band at all.

The same two dates are also published in the page's structured data as
`specialOpeningHoursSpecification`, so a crawler that never renders the band
still reads the closure. That is not a substitute for the Google Business
Profile: Google builds the place card from the profile, so the dates have to be
entered there by hand too — Edit profile → Hours → Special hours, each day
marked Closed. Apple Business Connect has the same field, and Lieferando and
Uber Eats take orders independently of this site, so both need pausing.

A pair of dates that cannot be true — back before you left, back in the past,
or a stay over 90 days — is refused whole and nothing is announced. Announcing
a closure is the most expensive sentence this site can publish, so a typo is
never repaired into something plausible.

## What it is not

`/api/reports/settlement` is unchanged and still answers to
`Authorization: Bearer $REPORT_TOKEN`. That is the door for a program. The two
are separate on purpose: a token pasted into a script should not also be able
to close the shop.

`POST /api/commands/orders/delivered` was the first door that writes for a program:
"delivered, or handed over", said by the owner in KBOSS. It has a key of its own,
`COMMAND_TOKEN` — the report key is refused there, the command key is refused at
the reports, and without a key of at least 32 characters that differs from
`REPORT_TOKEN` the door answers 503. It writes the same one event a press here
writes, from the revision the owner was looking at, and a receipt beside it
(`order_commands`), so the same command sent twice is done once. Taking it back
is done here, on the orders page; everything on this page keeps working without it.

`POST /api/commands/orders/cancelled` is "Did not take it", said in KBOSS. It takes the
same key **and** `COMMAND_CANCEL` set to `on`, because it takes an order out of the sales;
without that it answers 503 `cancel_off`, whatever the key. `…/cancelled/preview` shows the
order and its payment first and writes nothing; the cancellation is done only while both
are still as shown. Asked with `refunds: true` the preview shows every refund too, and the
decision is bound to them; while one of them is unexplained nothing is cancelled. The reason is one of a fixed list. **It returns no money and tells
nobody.**

`…/orders/restored` puts a cancelled order back and `…/orders/retracted` takes a
"delivered" back, from KBOSS. Both need `COMMAND_UNDO` set to `on`; putting back also needs
`COMMAND_CANCEL`, and is refused while not every refund of the payment is known.

`POST /api/commands/settings/look` shows KBOSS every setting of this page and writes
nothing. `POST /api/commands/settings` changes one of them, and needs `COMMAND_SETTINGS` set
to `on`. It is done only while the setting, and what it rests on, is exactly as it was
shown: whatever is saved here in between wins, also within the same second
(`setting_generations`, migration 0013). Both pages keep working side by side.

These pages are rendered by the Worker, never served as files. An asset has a
URL anybody can fetch; everything here is behind the session. Each response
carries its own `Content-Security-Policy` with `default-src 'none'` — there is
no JavaScript in the admin area at all, and the policy says so rather than
trusting it.

