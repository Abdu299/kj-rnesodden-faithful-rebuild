import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import catalog from "../shared/catalog.json" with { type: "json" };
import { deliveryZone, deliveryFeeForRoute, deliveryFeeForRestaurants, openingStatus, osloTime, campaignGifts } from "../shared/order-rules.js";
import {
  addressHandler,
  normalizeAddress,
  searchAddresses,
  verifyAddress,
} from "../shared/address-service.js";
import { orderHandler, validateMenuOrder } from "../shared/order-service.js";
import { matchTypedAddress, resolveTypedAddress } from "../shared/address-match.js";

const signalen = catalog.find((restaurant) => restaurant.id === "signalen");
const openTime = new Date("2026-09-30T16:00:00Z"); // Wednesday, 18:00 in Oslo.
const closedTime = new Date("2026-09-30T18:45:00Z"); // Exactly 20:45 in Oslo.
const addressRecord = {
  kommunenummer: "3212",
  adressekode: 1234,
  nummer: 12,
  bokstav: "",
  adressetekst: "Testveien 12",
  postnummer: "1450",
  poststed: "NESODDTANGEN",
  representasjonspunkt: { lat: 59.8588, lon: 10.6634 },
};
const address = normalizeAddress(addressRecord);
const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "test-chat" };
function body(overrides = {}) {
  return {
    kind: "menu",
    requestId: crypto.randomUUID(),
    restaurantId: "signalen",
    items: [
      { itemId: signalen.categories[0].items[0].id, variantId: "0", optionIds: [], quantity: 2 },
    ],
    address: { id: address.id, streetAddress: address.streetAddress },
    fullName: "Test Kunde",
    phone: "400 00 000",
    note: "Ring på døren",
    quotedTotal: 560,
    ...overrides,
  };
}
const request = (payload, options = {}) =>
  new Request("https://example.com/api/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://example.com",
      ...options.headers,
    },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
function mockNetwork({
  records = [addressRecord],
  telegramStatus = 200,
  telegramBody = { ok: true },
  failure = false,
  addressFailure = false,
} = {}) {
  const messages = [];
  const fetchFn = async (url, options) => {
    const parsed = new URL(url);
    if (parsed.hostname === "ws.geonorge.no") {
      assert.equal(parsed.searchParams.get("kommunenummer"), "3212");
      assert.equal(parsed.searchParams.get("utkoordsys"), "4258");
      if (addressFailure) throw new Error("Address provider unavailable");
      return Response.json({ adresser: records });
    }
    assert.equal(parsed.hostname, "api.telegram.org");
    messages.push(JSON.parse(options.body));
    if (failure) throw new Error("Simulated network interruption");
    return Response.json(telegramBody, { status: telegramStatus });
  };
  return { fetchFn, messages };
}
async function send(payload, network = mockNetwork(), overrides = {}) {
  const response = await orderHandler(request(payload), {
    env,
    fetchFn: network.fetchFn,
    now: () => openTime,
    ...overrides,
  });
  return { response, result: await response.json(), messages: network.messages };
}

test("delivery areas separate Tangen, Hellvik, Varden and Fagerstrand", () => {
  assert.equal(deliveryZone(59.8588, 10.6634).fee, 100);
  assert.equal(deliveryZone(59.84449, 10.69118).fee, 100);
  assert.equal(deliveryZone(59.839352, 10.645170).fee, 100);
  assert.equal(deliveryZone(59.8343, 10.6418).fee, 100);
  assert.equal(deliveryZone(59.8209, 10.6278).fee, 100);
  assert.equal(deliveryZone(59.7375, 10.594).fee, 250);
  assert.equal(deliveryZone(NaN, 10), null);
});
test("pickup and destination determine delivery, with the two special Fagerstrand routes", () => {
  assert.equal(deliveryFeeForRoute("fagerstrand", "fagerstrand"), 100);
  assert.equal(deliveryFeeForRoute("fjellstrand", "fagerstrand"), 150);
  assert.equal(deliveryFeeForRoute("fagerstrand", "fjellstrand"), 250);
  assert.equal(deliveryFeeForRoute("tangen", "fagerstrand"), 250);
  assert.equal(deliveryFeeForRoute("fjellstrand", "tangen"), 150);
  assert.equal(deliveryFeeForRoute("svestad", "fagerstrand"), 250);
  assert.equal(deliveryFeeForRoute(null, "fagerstrand"), null);
  assert.equal(deliveryFeeForRestaurants(["signalen", "mamagreek", "signalen"], "tangen"), 250);
  assert.equal(deliveryFeeForRestaurants(["mamagreek", "fagerstrand"], "fagerstrand"), 100);
  assert.equal(deliveryFeeForRestaurants(["signalen", "unknown"], "tangen"), null);
});
test("server calculates Fagerstrand pickup and rejects stale destination-only quotes", async () => {
  const record = { ...addressRecord, postnummer: "1454", poststed: "FAGERSTRAND",
    representasjonspunkt: { lat: 59.7375, lon: 10.594 } };
  const restaurant = catalog.find((item) => item.id === "fagerstrand");
  const item = restaurant.categories[0].items[0];
  const price = item.variants[0].price;
  const payload = body({ restaurantId: restaurant.id,
    items: [{ itemId: item.id, variantId: item.variants[0].id, optionIds: [], quantity: 1 }],
    quotedTotal: price + 100 });
  const network = mockNetwork({ records: [record] });
  const stale = await send({ ...payload, quotedTotal: price + 250 }, network);
  assert.equal(stale.response.status, 409);
  const placed = await send(payload, network);
  assert.equal(placed.response.status, 200);
  assert.equal(placed.result.receipt.deliveryFee, 100);
  assert.match(network.messages[0].text, /Levering: 100 kr/);
});
test("Bjørnemyr address suggestions and verified checkout both use 100 kr", async () => {
  const record = {
    ...addressRecord,
    postnummer: "1453",
    poststed: "BJØRNEMYR",
    // The postal area wins even if the nearest anchor is across a zone border.
    representasjonspunkt: { lat: 59.8588, lon: 10.6634 },
  };
  const network = mockNetwork({ records: [record] });
  const suggestions = await searchAddresses("Bjørnemyrveien", network.fetchFn);
  assert.equal(suggestions[0].zone.fee, 100);
  const verified = await verifyAddress(suggestions[0], network.fetchFn);
  assert.equal(verified.zone.fee, 100);
  assert.equal(validateMenuOrder(body({ quotedTotal: 560 }), verified, openTime).total, 560);
  const stalePrice = await send(body({ quotedTotal: 535 }), network);
  assert.equal(stalePrice.response.status, 409);
  assert.equal(network.messages.length, 0);
  const placed = await send(body({ quotedTotal: 560 }), network);
  assert.equal(placed.response.status, 200);
  assert.equal(placed.result.receipt.deliveryFee, 100);
  assert.match(network.messages[0].text, /Levering: 100 kr/);
});
// The first row is a synthetic Tangen fixture; remaining rows are real
// address points from Kartverket's Geonorge address API, 27 October 2026.
// Include Varden addresses labelled NESODDTANGEN, so postal text cannot hide
// a regression to the former 75 kr fee. Tests never submit real orders.
for (const [street, code, number, postcode, place, lat, lon, fee, previousFee] of [
  ["Fjellstrand testadresse", 1235, 1, "1458", "FJELLSTRAND", 59.7952, 10.60834, 150, 100],
  ["Testveien", 1234, 12, "1450", "NESODDTANGEN", 59.8588, 10.6634, 100, 75],
  ["Hellvikalleen", 1790, 1, "1459", "NESODDEN", 59.844819, 10.690703, 100, 75],
  ["Hellvikalleen", 1790, 15, "1459", "NESODDEN", 59.846971, 10.690313, 100, 75],
  ["Hellvikveien", 1800, 101, "1459", "NESODDEN", 59.837405, 10.688936, 100, 75],
  ["Vardeveien", 3209, 10, "1452", "NESODDTANGEN", 59.853815, 10.652775, 100, 75],
  ["Vardeveien", 3209, 104, "1452", "NESODDTANGEN", 59.845802, 10.651148, 100, 75],
  ["Håkonskastet", 1075, 5, "1453", "BJØRNEMYR", 59.839352, 10.645170, 100, 75],
  ["Myklerudveien", 2261, 124, "1454", "FAGERSTRAND", 59.745974, 10.608878, 250, 175],
  ["Svestadveien", 2930, 10, "1458", "FJELLSTRAND", 59.776261, 10.594114, 150, 175],
  ["Blylagveien", 1220, 103, "1459", "NESODDEN", 59.777430, 10.703360, 150, 175],
]) {
  test(`${street} ${number} uses ${fee} kr in address lookup, orders and inquiries`, async () => {
    const record = {
      ...addressRecord,
      adressekode: code,
      nummer: number,
      adressetekst: `${street} ${number}`,
      postnummer: postcode,
      poststed: place,
      representasjonspunkt: { lat, lon },
    };
    const network = mockNetwork({ records: [record] });
    const [suggestion] = await searchAddresses(street, network.fetchFn);
    assert.equal(suggestion.zone.fee, fee);
    // Saved/caller-supplied prices are recalculated from authoritative data.
    const verified = await verifyAddress({ ...suggestion, zone: { fee: previousFee } }, network.fetchFn);
    assert.equal(verified.zone.fee, fee);
    const selection = { id: suggestion.id, streetAddress: suggestion.streetAddress };
    const stale = await send(body({ address: selection, quotedTotal: 460 + previousFee }), network);
    assert.equal(stale.response.status, 409);
    assert.equal(network.messages.length, 0);
    const placed = await send(body({ address: selection, quotedTotal: 460 + fee }), network);
    assert.equal(placed.response.status, 200);
    assert.equal(placed.result.receipt.deliveryFee, fee);
    assert.equal(placed.result.receipt.total, 460 + fee);
    assert.match(network.messages[0].text, new RegExp(`Levering: ${fee} kr`));
    const inquiry = await send(body({
      kind: "request",
      restaurantId: undefined,
      type: "Dagligvarer",
      place: "Kiwi Tangen",
      description: "Melk",
      address: selection,
      quotedTotal: undefined,
    }), network);
    assert.equal(inquiry.response.status, 200);
    assert.equal(inquiry.result.receipt.deliveryFee, fee);
    assert.match(network.messages[1].text, new RegExp(`Levering: ${fee} kr`));
  });
}
// Representative place points from Kartverket's place-name API, checked
// 24 October 2026. Delivery boundaries are the owner's business rule.
for (const [fee, locations] of [
  [100, [
    [59.82093, 10.62778], // Alværn
    [59.8343, 10.6418], // Bjørnemyr
    [59.82924, 10.69524], // Fjordvangen
    [59.8064, 10.6256],
    [59.814, 10.6768],
  ]],
  [150, [
    [59.7952, 10.60834], // Fjellstrand centre
    [59.77514, 10.59449], // Svestad grend
    [59.7648, 10.63744], // Svestad gard
    [59.77791, 10.70588], // Blylaget
    [59.783, 10.64], // Interior between the old sparse anchors
    [59.7912, 10.7054], // Eastern part of the marked area
  ]],
  [250, [
    [59.73746, 10.59404], // Fagerstrand
    [59.743, 10.6127],
    [59.7505, 10.6082],
    [59.7604, 10.5842],
    [59.7116, 10.6244],
  ]],
]) {
  test(`corrected ${fee} kr area uses the same price in suggestions, checkout and receipt`, async () => {
    for (const [lat, lon] of locations) {
      for (const [postnummer, poststed] of [["1453", "BJØRNEMYR"], ["1458", "FJELLSTRAND"]]) {
        assert.equal(deliveryZone(lat, lon).fee, fee);
        const record = {
          ...addressRecord,
          postnummer,
          poststed,
          representasjonspunkt: { lat, lon },
        };
        const network = mockNetwork({ records: [record] });
        const [suggestion] = await searchAddresses("Testveien", network.fetchFn);
        assert.equal(suggestion.zone.fee, fee);
        const verified = await verifyAddress(suggestion, network.fetchFn);
        assert.equal(verified.zone.fee, fee);
        const staleTotal = 460 + (fee === 100 ? 150 : 100);
        const stale = await send(body({ quotedTotal: staleTotal }), network);
        assert.equal(stale.response.status, 409);
        assert.equal(network.messages.length, 0);
        const placed = await send(body({ quotedTotal: 460 + fee }), network);
        assert.equal(placed.response.status, 200);
        assert.equal(placed.result.receipt.deliveryFee, fee);
        assert.equal(placed.result.receipt.total, 460 + fee);
        assert.match(network.messages[0].text, new RegExp(`Levering: ${fee} kr`));
      }
    }
  });
}
test("drawn area's northern edge keeps Fjellstrand and Svestad at 150 kr", () => {
  // The western edge is below Fjellstrand centre. Same postcode on both sides.
  assert.equal(deliveryZone(59.7921, 10.60834, "1458", "FJELLSTRAND").fee, 150);
  assert.equal(deliveryZone(59.7919, 10.60834, "1458", "FJELLSTRAND").fee, 150);
  assert.equal(deliveryZone(59.792, 10.60834, "1458", "FJELLSTRAND").fee, 150);
  // The northern boundary curves towards the east as in the owner's sketch.
  assert.equal(deliveryZone(59.803, 10.71, "1453", "BJØRNEMYR").fee, 100);
  assert.equal(deliveryZone(59.801, 10.71, "1453", "BJØRNEMYR").fee, 150);
});
test("opening hours use Oslo time, including winter, and close at the exact cutoff", () => {
  assert.deepEqual(osloTime(new Date("2026-09-30T13:45:00Z")), { day: 3, minute: 945 });
  assert.deepEqual(osloTime(new Date("2026-12-30T14:45:00Z")), { day: 3, minute: 945 });
  assert.equal(openingStatus(signalen, new Date("2026-09-30T13:44:59Z")).open, false);
  assert.equal(openingStatus(signalen, new Date("2026-09-30T13:45:00Z")).open, true);
  assert.equal(openingStatus(signalen, new Date("2026-09-30T18:44:59Z")).open, true);
  assert.equal(openingStatus(signalen, closedTime).open, false);
  assert.equal(openingStatus({ hours: null }, openTime).open, false);
  assert.equal(
    openingStatus(
      catalog.find((r) => r.id === "bistro"),
      new Date("2026-09-28T16:00:00Z"),
    ).open,
    false,
  );
});
test("Flaskebekk Bistro is closed for its holiday and reopens on 7 November", async () => {
  const bistro = catalog.find((r) => r.id === "bistro");
  const during = new Date("2026-10-16T16:00:00Z");
  const lastDay = new Date("2026-11-06T16:00:00Z");
  const returned = new Date("2026-11-07T13:00:00Z");
  assert.equal(openingStatus(bistro, during).open, false);
  assert.match(openingStatus(bistro, lastDay).text, /Feriestengt.*7\. november/);
  assert.equal(openingStatus(bistro, returned).open, true);
  const item = bistro.categories[0].items[0];
  const blockedMenu = await send(body({
    restaurantId: "bistro",
    items: [{ itemId: item.id, variantId: item.variants[0].id, optionIds: [], quantity: 1 }],
    quotedTotal: undefined,
  }), mockNetwork(), { now: () => during });
  assert.equal(blockedMenu.response.status, 409);
  assert.match(blockedMenu.result.error, /Feriestengt/);
  assert.equal(blockedMenu.messages.length, 0);
  const blockedRequest = await send(body({
    kind: "request",
    restaurantId: undefined,
    type: "Restaurant",
    place: "Flaskebekk Bistro",
    description: "Mat fra Bistro",
  }), mockNetwork(), { now: () => during });
  assert.equal(blockedRequest.response.status, 409);
  assert.equal(blockedRequest.messages.length, 0);
});
test("only numbered, geocoded addresses in Nesodden can be selected", () => {
  assert.equal(normalizeAddress({ ...addressRecord, kommunenummer: "0301" }), null);
  assert.equal(normalizeAddress({ ...addressRecord, nummer: 0 }), null);
  assert.equal(normalizeAddress({ ...addressRecord, representasjonspunkt: {} }), null);
  assert.equal(address.label, "Testveien 12, 1450 NESODDTANGEN");
});
test("autocomplete filters non-Nesodden results and duplicates, and skips short queries", async () => {
  const network = mockNetwork({
    records: [addressRecord, addressRecord, { ...addressRecord, kommunenummer: "0301" }],
  });
  assert.equal((await searchAddresses("Testveien", network.fetchFn)).length, 1);
  assert.deepEqual(
    await searchAddresses("Te", () => assert.fail("Short queries must not call the provider")),
    [],
  );
});
test("partial street names use wildcard search, including when a house number is present", async () => {
  const queries = [];
  const fetchFn = async (url) => {
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get("kommunenummer"), "3212");
    queries.push(parsed.searchParams.get("sok"));
    return Response.json({ adresser: [addressRecord] });
  };
  for (const query of ["Hasl", "Haslev", " Haslev   11 "])
    assert.equal((await searchAddresses(query, fetchFn)).length, 1);
  assert.deepEqual(queries, ["Hasl*", "Haslev*", "Haslev* 11"]);
});
test("checkout re-fetches the address and ignores client supplied delivery fee and coordinates", async () => {
  const network = mockNetwork({
    records: [{ ...addressRecord, representasjonspunkt: { lat: 59.7375, lon: 10.594 } }],
  });
  const result = await verifyAddress(
    { ...address, zone: { fee: 0 }, latitude: 0, longitude: 0 },
    network.fetchFn,
  );
  assert.equal(result.zone.fee, 250);
  await assert.rejects(() => verifyAddress({ ...address, id: "0301:1234:12:" }, network.fetchFn));
  await assert.rejects(() => verifyAddress({ ...address, id: "3212:9999:12:" }, network.fetchFn));
});
test("address provider failures return a useful 503 response", async () => {
  const response = await addressHandler(
    new Request("https://example.com/api/addresses?q=Testveien"),
    async () => {
      throw new Error("Provider unavailable");
    },
  );
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /Adresseoppslaget/);
});
test("server prices include chosen toppings and quantity, never caller supplied prices", () => {
  const option = signalen.categories[0].items[0].options.find((o) => o.id === "glutenfriendly");
  assert.ok(option);
  const payload = body({ quotedTotal: 640 });
  payload.items[0].optionIds = [option.id];
  payload.items[0].unitPrice = 1;
  const order = validateMenuOrder(payload, address, openTime);
  assert.equal(order.subtotal, 540);
  assert.equal(order.total, 640);
  assert.throws(
    () => validateMenuOrder({ ...payload, quotedTotal: 1 }, address, openTime),
    /Prisen er endret/,
  );
});
for (const [label, edit] of [
  [
    "fractional quantity",
    (p) => {
      p.items[0].quantity = 1.5;
    },
  ],
  [
    "zero quantity",
    (p) => {
      p.items[0].quantity = 0;
    },
  ],
  [
    "excessive quantity",
    (p) => {
      p.items[0].quantity = 21;
    },
  ],
  [
    "unknown item",
    (p) => {
      p.items[0].itemId = "unknown";
    },
  ],
  [
    "unknown variant",
    (p) => {
      p.items[0].variantId = "unknown";
    },
  ],
  [
    "unknown topping",
    (p) => {
      p.items[0].optionIds = ["unknown"];
    },
  ],
  [
    "duplicate toppings",
    (p) => {
      p.items[0].optionIds = ["glutenfriendly", "glutenfriendly"];
    },
  ],
  [
    "duplicate cart line",
    (p) => {
      p.items.push({ ...p.items[0] });
    },
  ],
])
  test(`rejects ${label} without sending Telegram`, async () => {
    const payload = body();
    edit(payload);
    const outcome = await send(payload);
    assert.ok([400, 409].includes(outcome.response.status));
    assert.equal(outcome.messages.length, 0);
    assert.equal(outcome.result.success, undefined);
  });
test("a closed restaurant cannot be ordered from through a direct API request", async () => {
  const outcome = await send(body(), mockNetwork(), { now: () => closedTime });
  assert.equal(outcome.response.status, 409);
  assert.equal(outcome.messages.length, 0);
});
test("a restaurant closing during checkout is checked again before sending", async () => {
  let calls = 0;
  const outcome = await send(body(), mockNetwork(), {
    now: () => (calls++ === 0 ? openTime : closedTime),
  });
  assert.equal(outcome.response.status, 409);
  assert.equal(outcome.messages.length, 0);
});
test("unknown menu prices cannot create a priced order", async () => {
  const outcome = await send(body({ restaurantId: "finnes-ikke" }));
  assert.equal(outcome.response.status, 400);
  assert.equal(outcome.messages.length, 0);
});
test("a successful receipt and Telegram message contain the same canonical total", async () => {
  const outcome = await send(body());
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.success, true);
  assert.equal(outcome.result.receipt.total, 560);
  assert.equal(outcome.messages.length, 1);
  assert.equal(outcome.messages[0].chat_id, "test-chat");
  assert.match(outcome.messages[0].text, /2 × Margherita/);
  assert.match(outcome.messages[0].text, /TOTALT: 560 kr/);
  assert.match(outcome.messages[0].text, /Testveien 12/);
});
test("a typed address submits with canonical goods prices and unconfirmed delivery", async () => {
  const outcome = await send(
    body({
      address: undefined,
      addressText: "Ukjentveien 12, Nesodden",
      quotedTotal: undefined,
    }),
  );
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.receipt.address.label, "Ukjentveien 12, Nesodden");
  assert.equal(outcome.result.receipt.address.verified, false);
  assert.equal(outcome.result.receipt.subtotal, 460);
  assert.equal(outcome.result.receipt.deliveryFee, null);
  assert.equal(outcome.result.receipt.total, null);
  assert.match(outcome.messages[0].text, /2 × Margherita/);
  assert.match(outcome.messages[0].text, /Levering: Fra adressen/);
  assert.match(outcome.messages[0].text, /TOTALT: Bekreftes med kunden/);
});
for (const [label, network, selection] of [
  ["provider outage", { addressFailure: true }, address],
  ["unrecognized address", { records: [] }, address],
  ["address outside Nesodden", {}, { ...address, id: "0301:1234:12:", zone: { fee: 0 } }],
])
  test(`${label} keeps the request and marks delivery for confirmation`, async () => {
    const outcome = await send(
      body({ address: selection, addressText: "Min adresse 12" }),
      mockNetwork(network),
    );
    assert.equal(outcome.response.status, 200);
    assert.equal(outcome.result.receipt.address.label, "Min adresse 12");
    assert.equal(outcome.result.receipt.deliveryFee, null);
    assert.equal(outcome.result.receipt.total, null);
    assert.equal(outcome.messages.length, 1);
    assert.match(outcome.messages[0].text, /Min adresse 12/);
    assert.match(outcome.messages[0].text, /Levering: Fra adressen/);
  });
test("an empty address still requires the customer to enter an address", async () => {
  const outcome = await send(body({ address: undefined, addressText: "   " }));
  assert.equal(outcome.response.status, 400);
  assert.equal(outcome.messages.length, 0);
});
test("retries and concurrent submissions with the same request ID send once", async () => {
  const payload = body();
  const network = mockNetwork();
  const results = await Promise.all([send(payload, network), send(payload, network)]);
  assert.ok(results.every((r) => r.result.success));
  assert.equal(network.messages.length, 1);
  const retry = await send(payload, network);
  assert.equal(retry.result.receipt.reference, results[0].result.receipt.reference);
  const changed = await send({ ...payload, note: "Changed request" }, network);
  assert.equal(changed.response.status, 409);
  assert.equal(network.messages.length, 1);
});
for (const [label, settings] of [
  ["HTTP error", { telegramStatus: 502, telegramBody: { ok: false } }],
  ["Telegram ok=false", { telegramBody: { ok: false } }],
  ["network interruption", { failure: true }],
])
  test(`${label} never produces a success receipt`, async () => {
    const outcome = await send(body(), mockNetwork(settings));
    assert.equal(outcome.response.status, 502);
    assert.equal(outcome.result.success, undefined);
  });
test("Noe annet sends an inquiry with a known delivery fee and unconfirmed goods total", async () => {
  const outcome = await send(
    body({
      kind: "request",
      restaurantId: undefined,
      type: "Dagligvarer",
      place: "Kiwi Tangen",
      description: "2 liter melk",
    }),
  );
  assert.equal(outcome.result.receipt.total, null);
  assert.equal(outcome.result.receipt.deliveryFee, 100);
  assert.match(outcome.messages[0].text, /endelig total må bekreftes/);
});
test("Noe annet can submit a typed address without a selected suggestion", async () => {
  const outcome = await send(
    body({
      kind: "request",
      restaurantId: undefined,
      type: "Dagligvarer",
      place: "Kiwi Tangen",
      description: "2 liter melk",
      address: undefined,
      addressText: "Ny gate 7",
    }),
  );
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.receipt.deliveryFee, null);
  assert.match(outcome.messages[0].text, /Ny gate 7/);
  assert.match(outcome.messages[0].text, /Levering: Fra adressen/);
});
test("the legacy free-text API also survives an address provider outage", async () => {
  const outcome = await send(
    {
      fullName: "Test Kunde",
      phone: "40000000",
      deliveryAddress: "Ukjent gate 7",
      deliveryType: "Dagligvarer",
      deliveryPlace: "Kiwi Tangen",
      description: "Melk",
    },
    mockNetwork({ addressFailure: true }),
  );
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.receipt.deliveryFee, null);
  assert.match(outcome.messages[0].text, /Ukjent gate 7/);
});
// Mama Greek ble tatt ut av siden 21.11.2026, derfor bare O' Sole Mio her.
test("O' Sole Mio uses the supplied hours on every day of the week", () => {
  const sole = catalog.find((r) => r.id === "osolemio");
  for (let offset = 0; offset < 7; offset++) {
    const base = new Date(new Date("2026-09-27T00:00:00Z").getTime() + offset * 86400000);
    const at = (minute) => new Date(base.getTime() + (minute - 120) * 60000);
    // O' Sole Mio: søndag 15 til 21, stengt mandag og tirsdag, ellers 15.30 til 21.30
    if (offset === 1 || offset === 2) {
      assert.equal(sole.hours[offset], null);
      for (const minute of [600, 960, 1200]) assert.equal(openingStatus(sole, at(minute)).open, false);
    }
    const start = offset === 0 ? 900 : 930;
    const end = offset === 0 ? 1260 : 1290;
    if (offset !== 1 && offset !== 2) assert.deepEqual(sole.hours[offset], [start, end]);
    const cases = [];
    if (offset !== 1 && offset !== 2) cases.push([sole, start, end]);
    for (const [r, opening, closing] of cases) {
      assert.equal(openingStatus(r, at(opening - 1)).open, false);
      assert.equal(openingStatus(r, at(opening)).open, true);
      assert.equal(openingStatus(r, at(closing - 1)).open, true);
      assert.equal(openingStatus(r, at(closing)).open, false);
    }
  }
});
for (const [restaurantId, place, closing] of [
])
  test(`${place} accepts requests while open and rejects closed requests even with an unknown address`, async () => {
    const payload = body({
      kind: "request",
      restaurantId,
      place,
      type: "Restaurant",
      description: "Mat",
      address: undefined,
      addressText: "Ukjent gate 7",
    });
    const open = await send(payload);
    assert.equal(open.response.status, 200);
    const closedPayload = { ...payload, requestId: crypto.randomUUID() };
    const closed = await send(closedPayload, mockNetwork(), { now: () => new Date(closing) });
    assert.equal(closed.response.status, 409);
    assert.equal(closed.messages.length, 0);
    const freeText = await send(
      { ...closedPayload, restaurantId: undefined, requestId: crypto.randomUUID() },
      mockNetwork(),
      { now: () => new Date(closing) },
    );
    assert.equal(freeText.response.status, 409);
    assert.equal(freeText.messages.length, 0);
    let calls = 0;
    const closingDuringSend = await send(
      { ...payload, requestId: crypto.randomUUID() },
      mockNetwork(),
      {
        now: () => (calls++ === 0 ? openTime : new Date(closing)),
      },
    );
    assert.equal(closingDuringSend.response.status, 409);
    assert.equal(closingDuringSend.messages.length, 0);
  });
test("an inquiry cannot bypass a known restaurant's closing time", async () => {
  const outcome = await send(
    body({
      kind: "request",
      restaurantId: undefined,
      type: "Restaurant",
      place: "Signalen Sjøbad – Trattoria al Mare",
      description: "Pizza",
    }),
    mockNetwork(),
    { now: () => closedTime },
  );
  assert.equal(outcome.response.status, 409);
  assert.equal(outcome.messages.length, 0);
});
test("the existing mobile app's free-text API remains usable during opening hours", async () => {
  const payload = {
    fullName: "Test Kunde",
    phone: "40000000",
    deliveryAddress: "Testveien 12, 1450 NESODDTANGEN",
    deliveryType: "Restauranter",
    deliveryPlace: "Signalen Sjøbad – Trattoria al Mare",
    description: "Margherita",
  };
  const outcome = await send(payload);
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.receipt.total, null);
  const closed = await send(payload, mockNetwork(), { now: () => closedTime });
  assert.equal(closed.response.status, 409);
});
test("missing credentials, malformed bodies, invalid phones and foreign origins cannot send", async () => {
  const network = mockNetwork();
  assert.equal((await send(body(), network, { env: {} })).response.status, 503);
  assert.equal((await send("{", network)).response.status, 400);
  assert.equal((await send(body({ phone: "abc" }), network)).response.status, 400);
  assert.equal(
    (
      await orderHandler(request(body(), { headers: { Origin: "https://foreign.example" } }), {
        env,
        fetchFn: network.fetchFn,
      })
    ).status,
    403,
  );
  const options = await orderHandler(
    new Request("https://example.com/api/send", {
      method: "OPTIONS",
      headers: { Origin: "https://example.com" },
    }),
    { env: {} },
  );
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("Access-Control-Allow-Origin"), "https://example.com");

  const localOptions = await orderHandler(
    new Request("https://example.com/api/send", {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:8081" },
    }),
    { env: {} },
  );
  assert.equal(localOptions.status, 204);
  assert.equal(localOptions.headers.get("Access-Control-Allow-Origin"), "http://localhost:8081");
  assert.equal(network.messages.length, 0);
});
test("all recognized restaurants in a legacy multi-place inquiry must be open", async () => {
  const payload = {
    fullName: "Test Kunde",
    phone: "40000000",
    deliveryAddress: "Testveien 12",
    deliveryType: "Restauranter",
    deliveryPlace: "JAFS Nesodden, Signalen Sjøbad",
    description: "Mat fra begge steder",
  };
  const outcome = await send(payload, mockNetwork(), {
    now: () => new Date("2026-09-30T19:00:00Z"),
  });
  assert.equal(outcome.response.status, 409);
  assert.equal(outcome.messages.length, 0);
});
test("every menu has unique IDs, finite prices and existing local image files", () => {
  assert.equal(catalog[0].id, "signalen");
  assert.ok(catalog.some((r) => r.id === "bistro"));
  assert.equal(
    catalog.some((r) => /Flasken Kjøkken/.test(r.name)),
    false,
  );
  for (const r of catalog) {
    assert.ok(existsSync(new URL(`../public${r.image}`, import.meta.url)), r.image);
    const items = r.categories.flatMap((c) => c.items);
    assert.equal(new Set(items.map((item) => item.id)).size, items.length, r.id);
    for (const item of items) {
      for (const price of [...item.variants, ...item.options])
        assert.ok(Number.isInteger(price.price) && price.price >= 0, `${r.id}: ${item.name}`);
      if (item.image)
        assert.ok(existsSync(new URL(`../public${item.image}`, import.meta.url)), item.image);
    }
  }
});

// Addresses typed by hand, without tapping a suggestion.
const lettered = normalizeAddress({
  ...addressRecord,
  adressekode: 1235,
  bokstav: "B",
  adressetekst: "Testveien 12B",
});
test("a typed address only matches one exact suggestion", () => {
  const list = [address, lettered];
  assert.equal(matchTypedAddress("Testveien 12", list), address);
  assert.equal(matchTypedAddress("  testveien   12 ", list), address);
  assert.equal(matchTypedAddress("Testveien 12, 1450 Nesoddtangen", list), address);
  assert.equal(matchTypedAddress("Testveien 12 1450", list), address);
  assert.equal(matchTypedAddress("Testveien 12, Nesodden", list), address);
  assert.equal(matchTypedAddress("Testveien 12 B", list), lettered);
  assert.equal(matchTypedAddress("testveien 12b, 1450 NESODDTANGEN", list), lettered);
  for (const text of [
    "Testveien 1",
    "Testveien 120",
    "Testveien",
    "Testveien 12 C",
    "Testveien 12, 1454 Fagerstrand",
    "Testveien 12, leilighet 3",
    "Te",
    "",
  ])
    assert.equal(matchTypedAddress(text, list), null, text);
  assert.equal(matchTypedAddress("Testveien 12", [address, { ...address, id: "x" }]), null);
  assert.equal(matchTypedAddress("Testveien 12", []), null);
});
test("extra words after a comma keep the match, a different postcode cancels it", () => {
  assert.deepEqual(resolveTypedAddress("Testveien 12", [address]), { address, exact: true });
  assert.deepEqual(resolveTypedAddress("Testveien 12, leilighet 3, ring på", [address]), {
    address,
    exact: false,
  });
  assert.equal(resolveTypedAddress("Testveien 12, 1454 Fagerstrand", [address]), null);
  assert.equal(resolveTypedAddress("Testveien 12 leilighet 3", [address]), null);
  assert.equal(resolveTypedAddress("Ukjentveien 12, Nesodden", [address]), null);
});
test("a typed address that is found gets delivery price and total from the server", async () => {
  const outcome = await send(
    body({ address: undefined, addressText: "testveien 12", quotedTotal: undefined }),
  );
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.receipt.address.label, "Testveien 12, 1450 NESODDTANGEN");
  assert.equal(outcome.result.receipt.address.zone.id, "tangen");
  assert.equal(outcome.result.receipt.deliveryFee, 100);
  assert.equal(outcome.result.receipt.total, 560);
  assert.match(outcome.messages[0].text, /Leveringsområde: Tangen/);
  assert.match(outcome.messages[0].text, /Levering: 100 kr/);
  assert.match(outcome.messages[0].text, /TOTALT: 560 kr/);
});
test("a typed address with extra words keeps the customer's words and still gets a price", async () => {
  const outcome = await send(
    body({
      address: undefined,
      addressText: "Testveien 12, leilighet 3",
      quotedTotal: undefined,
    }),
  );
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.receipt.address.label, "Testveien 12, leilighet 3");
  assert.equal(outcome.result.receipt.deliveryFee, 100);
  assert.match(outcome.messages[0].text, /Leveringsadresse: Testveien 12, leilighet 3/);
});
test("a typed address is priced from the pickup place as well", async () => {
  const outcome = await send(
    body({
      kind: "request",
      restaurantId: undefined,
      type: "Dagligvarer",
      place: "Kiwi Tangen",
      description: "2 liter melk",
      address: undefined,
      addressText: "Testveien 12",
      quotedTotal: undefined,
    }),
  );
  assert.equal(outcome.response.status, 200);
  assert.equal(outcome.result.receipt.deliveryFee, 100);
});
test("a typed address is never blocked by a failing or slow address lookup", async () => {
  const failing = await send(
    body({ address: undefined, addressText: "Testveien 12", quotedTotal: undefined }),
    mockNetwork({ addressFailure: true }),
  );
  assert.equal(failing.response.status, 200);
  assert.equal(failing.result.receipt.deliveryFee, null);
  assert.equal(failing.messages.length, 1);
  const messages = [];
  const started = Date.now();
  const response = await orderHandler(
    request(body({ address: undefined, addressText: "Testveien 12", quotedTotal: undefined })),
    {
      env,
      now: () => openTime,
      fetchFn: async (url, options) => {
        if (new URL(url).hostname === "ws.geonorge.no") return new Promise(() => {});
        messages.push(JSON.parse(options.body));
        return Response.json({ ok: true });
      },
    },
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.receipt.deliveryFee, null);
  assert.equal(messages.length, 1);
  assert.ok(Date.now() - started < 6000);
});
test("a house letter typed with a space is searched as one house number", async () => {
  const searched = [];
  const fetchFn = async (url) => {
    searched.push(new URL(url).searchParams.get("sok"));
    return Response.json({ adresser: [] });
  };
  await searchAddresses("Testveien 12 B", fetchFn);
  await searchAddresses("testveien 12 b, 1450 Nesoddtangen", fetchFn);
  await searchAddresses("Testveien 12 Bjørnemyr", fetchFn);
  assert.deepEqual(searched, [
    "Testveien* 12B",
    "testveien* 12b, 1450 Nesoddtangen*",
    "Testveien* 12 Bjørnemyr*",
  ]);
});

// Juletilbudet til Fagerstrand Grill: to pizzaer gir stor Cola og to rømmedressinger.
const fagerstrand = catalog.find((restaurant) => restaurant.id === "fagerstrand");
const kategori = (id) => fagerstrand.categories.find((category) => category.id === id).items;
const linje = (item, quantity) => ({ itemId: item.id, variantId: item.variants[0].id, optionIds: [], quantity });

test("juletilbud: ingenting gratis med én pizza eller med andre varer", () => {
  assert.deepEqual(campaignGifts(fagerstrand, [linje(kategori("pizza")[0], 1)]), []);
  assert.deepEqual(campaignGifts(fagerstrand, [linje(kategori("burger")[0], 4)]), []);
  assert.deepEqual(campaignGifts(signalen, [linje(signalen.categories[0].items[0], 4)]), []);
});

test("juletilbud: to pizzaer gir ett sett, også to ulike pizzaer", () => {
  const forventet = [
    { name: "Juletilbud: Stor Cola", quantity: 1 },
    { name: "Juletilbud: Rømmedressing", quantity: 2 },
  ];
  assert.deepEqual(campaignGifts(fagerstrand, [linje(kategori("pizza")[0], 2)]), forventet);
  assert.deepEqual(
    campaignGifts(fagerstrand, [linje(kategori("pizza")[0], 1), linje(kategori("pizza")[1], 1)]),
    forventet,
  );
  assert.deepEqual(campaignGifts(fagerstrand, [linje(kategori("pizza")[0], 3)]), forventet);
});

test("juletilbud: fire pizzaer gir to Cola og fire dressinger", () => {
  assert.deepEqual(campaignGifts(fagerstrand, [linje(kategori("pizza")[0], 4)]), [
    { name: "Juletilbud: Stor Cola", quantity: 2 },
    { name: "Juletilbud: Rømmedressing", quantity: 4 },
  ]);
});

test("juletilbud: gratislinjene følger med i bestillingen og endrer ikke prisen", () => {
  const pizza = kategori("pizza")[0];
  const order = validateMenuOrder(
    { restaurantId: "fagerstrand", items: [linje(pizza, 2)] },
    { label: "Testveien 12", zone: null },
    openTime,
  );
  assert.equal(order.subtotal, pizza.variants[0].price * 2);
  assert.equal(order.lines.length, 3);
  assert.deepEqual(
    order.lines.slice(1).map((line) => [line.quantity, line.name, line.lineTotal]),
    [[1, "Juletilbud: Stor Cola", 0], [2, "Juletilbud: Rømmedressing", 0]],
  );
});

test("Pio Pio three-pizza deal requires all three choices and allows the same pizza again", () => {
  const line = { itemId: "pio-m2", variantId: "0", quantity: 1 };
  const order = (optionIds) => validateMenuOrder({
    restaurantId: "pio-pio", items: [{ ...line, optionIds }],
  }, address, openTime);
  const choices = ["pizza-1-vesuvio", "pizza-2-vesuvio", "pizza-3-diablo"];
  assert.throws(() => order(choices.slice(0, 2)), /tilvalg/);
  assert.throws(() => order([...choices, "pizza-1-diablo"]), /tilvalg/);
  const receipt = order(choices);
  assert.deepEqual(receipt.lines[0].options, ["Vesuvio", "Vesuvio", "Diablo"]);
  assert.equal(receipt.subtotal, 599);
  assert.equal(receipt.total, 699);
});

test("Viva Napoli calculates pizza extras for the chosen size", () => {
  const order = (variantId, optionIds) => validateMenuOrder({
    restaurantId: "viva-napoli", items: [{ itemId: "pizza-1", quantity: 1, variantId, optionIds }],
  }, address, openTime);
  const smallFries = "g3794173-27919759";
  const largeFries = "g3794174-27919763";
  assert.equal(order("liten", [smallFries]).subtotal, 200);
  assert.equal(order("stor", [largeFries]).total, 440);
  assert.throws(() => order("liten", [largeFries]), /tilvalg/);
});
