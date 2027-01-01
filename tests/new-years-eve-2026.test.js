import test from "node:test";
import assert from "node:assert/strict";
import catalog from "../shared/catalog.json" with { type: "json" };
import { newYearsEveClosed, openingStatus } from "../shared/order-rules.js";
import { orderHandler, validateMenuOrder } from "../shared/order-service.js";

const start = new Date("2026-12-30T23:00:00Z");
const end = new Date("2026-12-31T22:59:59.999Z");
const next = new Date("2027-01-01T16:00:00Z");
test("New Year's Eve closes every restaurant and menu checkout for the entire Oslo day", () => {
  for (const restaurant of catalog) {
    for (const date of [start, new Date("2026-12-31T16:00:00Z"), end]) {
      assert.deepEqual(openingStatus(restaurant, date), {
        open: false, known: true, text: "Stengt på nyttårsaften",
      });
      assert.throws(() => validateMenuOrder({ restaurantId: restaurant.id }, {}, date), { status: 409 });
    }
    const hours = restaurant.hours[5];
    assert.equal(openingStatus(restaurant, next).open, !["fagerstrand", "tonys", "jonathan", "osolemio", "signalen"].includes(restaurant.id) && !!hours && hours[0] <= 1020 && hours[1] > 1020);
  }
  assert.equal(newYearsEveClosed(new Date(start.getTime() - 1)), false);
  assert.equal(newYearsEveClosed(new Date(end.getTime() + 1)), false);
  assert.equal(newYearsEveClosed(new Date("2027-12-31T16:00:00Z")), false);
  assert.match(openingStatus(catalog.find(r => r.id === "jafs"), new Date("2026-12-30T22:30:00Z")).text, /fredag/);
});

test("all free-text and legacy orders are rejected without sending to Telegram", async () => {
  const payload = {
    requestId: crypto.randomUUID(), fullName: "Test Kunde", phone: "40000000",
    addressText: "Testveien 12", description: "Test",
  };
  for (const body of [
    { ...payload, kind: "request", type: "Dagligvarer", place: "Kiwi Tangen" },
    { ...payload, kind: "request", type: "Annet", place: "Ukjent butikk" },
    { ...payload, deliveryType: "Dagligvarer", deliveryPlace: "Kiwi Tangen" },
  ]) {
    const response = await orderHandler(new Request("https://example.com/api/send", {
      method: "POST", body: JSON.stringify(body),
    }), {
      env: { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "test" },
      now: () => start,
      fetchFn: async (url) => {
        assert.equal(new URL(url).hostname, "ws.geonorge.no");
        return Response.json({ adresser: [] });
      },
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /nyttårsaften/);
  }
});

test("Fagerstrand Grill is closed only on January 1 in Oslo", () => {
  const grill = catalog.find(r => r.id === "fagerstrand");
  for (const date of [
    new Date("2026-12-31T23:00:00Z"),
    new Date("2027-01-01T16:00:00Z"),
    new Date("2027-01-01T22:59:59.999Z"),
  ]) {
    assert.deepEqual(openingStatus(grill, date), { open: false, known: true, text: "Stengt i dag" });
    assert.throws(() => validateMenuOrder({ restaurantId: grill.id }, {}, date), { status: 409 });
  }
  assert.notEqual(openingStatus(grill, new Date("2027-01-01T23:00:00Z")).text, "Stengt i dag");
  assert.equal(openingStatus(grill, new Date("2027-01-02T10:00:00Z")).open, true);
  assert.match(openingStatus(grill, new Date("2026-12-30T22:30:00Z")).text, /lørdag/);
});

test("Both sushi restaurants, O Sole Mio and Signalen are closed only on January 1 in Oslo", () => {
  for (const id of ["tonys", "jonathan", "osolemio", "signalen"]) {
    const restaurant = catalog.find(r => r.id === id);
    for (const date of [
      new Date("2026-12-31T23:00:00Z"),
      new Date("2027-01-01T16:00:00Z"),
      new Date("2027-01-01T22:59:59.999Z"),
    ]) {
      assert.deepEqual(openingStatus(restaurant, date), { open: false, known: true, text: "Stengt i dag" });
      assert.throws(() => validateMenuOrder({ restaurantId: id }, {}, date), { status: 409 });
    }
    assert.notEqual(openingStatus(restaurant, new Date("2027-01-01T23:00:00Z")).text, "Stengt i dag");
    assert.equal(openingStatus(restaurant, new Date("2027-01-02T16:00:00Z")).open, true);
    assert.match(openingStatus(restaurant, new Date("2026-12-30T22:30:00Z")).text, /lørdag/);
  }
});
