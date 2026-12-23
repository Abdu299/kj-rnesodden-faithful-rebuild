import test from "node:test";
import assert from "node:assert/strict";
import catalog from "../shared/catalog.json" with { type: "json" };
import { openingStatus } from "../shared/order-rules.js";
import { validateMenuOrder } from "../shared/order-service.js";

const closedDays = {
  signalen: [23, 24, 25, 26, 27, 28, 29],
  bistro: [24, 25],
  tonys: [24, 25, 26],
  "viva-napoli": [24],
  osolemio: [24, 25, 26],
  "pio-pio": [24],
  fagerstrand: [25],
  jonathan: [24, 25, 26],
  jafs: [],
};

for (const [id, days] of Object.entries(closedDays)) {
  test(`Christmas 2026 availability and checkout: ${id}`, () => {
    const restaurant = catalog.find((r) => r.id === id);
    assert.ok(restaurant);
    for (let day = 22; day <= 30; day++) {
      const date = new Date(`2026-12-${day}T17:00:00+01:00`);
      const hours = restaurant.hours[date.getUTCDay()];
      const normallyOpen = !!hours && hours[0] <= 1020 && hours[1] > 1020;
      assert.equal(openingStatus(restaurant, date).open, normallyOpen && !days.includes(day), String(day));
      if (days.includes(day)) {
        assert.throws(() => validateMenuOrder({ restaurantId: id }, {}, date), { status: 409 });
      }
    }
  });
}

test("Oslo date boundaries and next opening", () => {
  const viva = catalog.find((r) => r.id === "viva-napoli");
  const status = (time) => openingStatus(viva, new Date(time)).text;
  assert.match(status("2026-12-23T22:59:59Z"), /fredag/);
  assert.match(status("2026-12-23T23:00:00Z"), /Julestengt/);
  assert.match(status("2026-12-24T22:59:59Z"), /Julestengt/);
  assert.doesNotMatch(status("2026-12-24T23:00:00Z"), /Julestengt/);
  assert.doesNotMatch(status("2027-12-24T16:00:00Z"), /Julestengt/);
});
