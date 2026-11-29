/* PO-17's frozen set: the 30 website orders taken before the Delivered button existed,
   which the owner said on 29 November 2026 were all delivered or handed over.
   ---------------------------------------------------------------------------
   A copy of KBOSS docs/development/po17_frozen_website_orders.json, the file the owner
   approves. Each entry is [order id, type, when it was placed]: no guest, no address.
   The digest is SHA-256 over the sorted ids joined by newlines, with no trailing
   newline; the write refuses if this list no longer hashes to it. */

export const OPERATION = 'po17';
export const DIGEST = 'fc0ad18a4cf366a81179f381aab0a3c9c3c99ff17583f5695ba092baa6af046e';
export const EXCLUDED = ['fd6ecd9b-c128-48f6-9844-b7f6f42f79a7'];
/* The excluded order as the books hold it: [id, type, when it was placed]. Checked
   exactly, before and inside the write (KBOSS R48 (4) O6). */
export const EXCLUDED_ORDERS = [
  ['fd6ecd9b-c128-48f6-9844-b7f6f42f79a7', 'pickup', '2026-08-14T18:10:04+00:00']
];

export const ORDERS = [
  ['a0f8c082-139c-43b1-916c-3b76c4b02afd', 'delivery', '2026-08-07T16:51:39+00:00'],
  ['5dcac679-ffa1-4371-a25d-20d6d277c6f6', 'delivery', '2026-08-08T15:14:01+00:00'],
  ['054de1f4-1e18-4d5c-a9ef-fa59adfce168', 'pickup', '2026-08-14T05:32:37+00:00'],
  ['41f33e73-469f-42a2-bba3-09eb588d08ae', 'pickup', '2026-08-15T17:16:38+00:00'],
  ['8f5124db-0ad4-4b19-9b66-8517679bea32', 'pickup', '2026-08-15T17:21:47+00:00'],
  ['f15f979c-42c2-461c-a898-c308f718eb85', 'delivery', '2026-08-16T14:40:17+00:00'],
  ['7c0238e3-bdd7-4be7-bd33-0129de71aa7c', 'pickup', '2026-08-16T16:04:14+00:00'],
  ['c3e8112d-dea0-4e8e-8b10-f6473f455b5d', 'delivery', '2026-08-21T16:38:39+00:00'],
  ['c1f82975-2b31-43a5-b499-f90dfcc44e26', 'delivery', '2026-08-27T19:33:13+00:00'],
  ['45cd0bc4-2ee3-4410-b106-71cf9fae5204', 'delivery', '2026-09-03T17:50:26+00:00'],
  ['def297af-c75a-48c7-accd-8961ddd9c307', 'delivery', '2026-09-04T17:43:17+00:00'],
  ['8b92a5a3-1afc-4ee5-998b-daa6337f942f', 'pickup', '2026-09-04T18:31:48+00:00'],
  ['f2bd7aa5-ffd3-4887-be2b-0b30228ce555', 'delivery', '2026-09-06T17:41:22+00:00'],
  ['aca0830c-f020-4a46-ac58-1c8ed7bf8a80', 'pickup', '2026-09-11T14:34:59+00:00'],
  ['eee6ffce-4333-490f-b3ad-a8c106d0fd29', 'delivery', '2026-09-25T19:27:46+00:00'],
  ['177c82d5-995a-4edf-af8e-24d9728d5a2c', 'pickup', '2026-09-26T14:56:03+00:00'],
  ['54a5224e-c5c7-4178-9d26-ad92cd2b7f88', 'delivery', '2026-09-26T18:11:02+00:00'],
  ['30329c55-bf39-446a-a4cc-d9df59000e33', 'delivery', '2026-09-27T12:07:16+00:00'],
  ['167cc1f6-9366-4545-b4f0-89f0fc37cf37', 'pickup', '2026-09-27T16:24:07+00:00'],
  ['4abcc68c-656d-435c-83d4-07c6c95d30ad', 'delivery', '2026-09-27T17:39:56+00:00'],
  ['4d3eac6e-0a22-457d-a2c7-0d35fbf5934f', 'delivery', '2026-09-27T18:04:45+00:00'],
  ['c108a4f1-3eed-4c09-b546-ac9544453faa', 'delivery', '2026-10-01T15:27:26+00:00'],
  ['ae0450fb-2a38-4de7-8514-8d8b135cfcef', 'delivery', '2026-10-01T17:29:48+00:00'],
  ['915b6762-e9c8-476a-a140-cd044af25fc6', 'pickup', '2026-10-02T12:46:41+00:00'],
  ['bff0747e-58e2-4f6d-940a-9a998d8a2f40', 'pickup', '2026-10-02T16:13:11+00:00'],
  ['55eeea13-58b0-4a34-ab25-22c9acc52e6b', 'delivery', '2026-10-20T19:25:45+00:00'],
  ['00d8592d-16ab-460b-a600-63b4a0ce7542', 'delivery', '2026-10-25T16:58:12+00:00'],
  ['9e43cef5-7ad1-4067-9e1b-cdb60e99a01f', 'delivery', '2026-10-25T19:11:40+00:00'],
  ['5dfb0bdd-164d-4f45-9b59-d44a4e7c77de', 'delivery', '2026-11-21T14:25:44+00:00'],
  ['e8c76088-c71a-49b1-8260-695d0dc42e1c', 'delivery', '2026-11-25T18:08:00+00:00']
];
