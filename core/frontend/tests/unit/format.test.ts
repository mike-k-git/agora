import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  buildingLabel,
  compareBuildings,
  formatDate,
  formatDateTime,
  formatDuration,
  formatRelative,
  isPast,
  percentage,
  tenureLabel,
  toDateTimeLocalValue,
} from "@/lib/format";
import { de } from "@/lib/i18n/de";
import { en as t } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";

const unit = (label: string | null, role: "OWNER" | "TENANT" = "OWNER") => ({
  membershipId: `m-${label}`,
  unitId: `u-${label}`,
  unit: label,
  unitRole: role,
});

describe("tenureLabel", () => {
  test("names the first unit and counts the rest", () => {
    assert.match(tenureLabel({ units: [unit("1A")] }, t), /1A/);
    const many = tenureLabel({ units: [unit("1A"), unit("2B", "TENANT")] }, t);
    assert.match(many, /1A/);
    assert.match(many, /1/, "the second is counted, not named");
    assert.doesNotMatch(many, /2B/);
  });

  test("the role comes from the first unit", () => {
    const owner = tenureLabel({ units: [unit("1A", "OWNER")] }, t);
    const tenant = tenureLabel({ units: [unit("1A", "TENANT")] }, t);
    assert.notEqual(owner, tenant);
  });

  test("a building held without a unit says so rather than rendering blank", () => {
    const label = tenureLabel({ units: [] }, t);
    assert.ok(label.length > 0);
    assert.doesNotMatch(label, /undefined|null/);
  });

  test("a unit with no number of its own does not print null", () => {
    assert.doesNotMatch(tenureLabel({ units: [unit(null)] }, t), /null/);
  });
});

describe("buildingLabel", () => {
  test("a building with no name still gets a label", () => {
    const label = buildingLabel({ orgName: null }, t);
    assert.ok(label.length > 0);
    assert.doesNotMatch(label, /null/);
  });
});

describe("compareBuildings", () => {
  test("orders by name and tolerates a missing one", () => {
    const sorted = [{ orgName: "Zed" }, { orgName: null }, { orgName: "Alpha" }].sort(
      compareBuildings,
    );
    assert.equal(sorted[sorted.length - 1].orgName, "Zed");
    assert.doesNotThrow(() => [{ orgName: null }, { orgName: null }].sort(compareBuildings));
  });
});

/**
 * Dates and numbers are fixed against an explicit `from`, never against the
 * clock: a test whose answer changes at midnight is a test that fails for
 * whoever runs it at midnight.
 */
const NOON = Date.parse("2026-07-26T12:00:00Z");
const at = (offsetMs: number) => new Date(NOON + offsetMs).toISOString();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("formatDate and formatDateTime", () => {
  test("render a date, and the time only where it is asked for", () => {
    const iso = at(0);
    assert.ok(formatDate(iso, t).length > 0);
    assert.ok(formatDateTime(iso, t).length > formatDate(iso, t).length);
  });
});

describe("formatRelative", () => {
  test("picks the unit the distance deserves", () => {
    assert.match(formatRelative(at(-5 * MINUTE), t, NOON), /minute/);
    assert.match(formatRelative(at(-5 * HOUR), t, NOON), /hour/);
    assert.match(formatRelative(at(-5 * DAY), t, NOON), /day/);
  });

  test("distinguishes past from future", () => {
    assert.notEqual(
      formatRelative(at(-2 * HOUR), t, NOON),
      formatRelative(at(2 * HOUR), t, NOON),
    );
  });

  test("beyond a month it stops counting days", () => {
    assert.doesNotMatch(formatRelative(at(-200 * DAY), t, NOON), /day/);
  });
});

describe("formatDuration", () => {
  test("is unsigned, and singular where it should be", () => {
    assert.equal(formatDuration(at(-1 * MINUTE), t, NOON), "1 minute");
    assert.equal(formatDuration(at(90 * MINUTE), t, NOON), "2 hours");
    assert.equal(formatDuration(at(3 * DAY), t, NOON), "3 days");
  });

  test("never rounds a real gap down to zero", () => {
    // "0 minutes left" on a vote that is still open reads as closed.
    assert.equal(formatDuration(at(1_000), t, NOON), "1 minute");
  });
});

describe("in another language", () => {
  test("durations and dates follow the dictionary they are given", () => {
    assert.equal(formatDuration(at(3 * DAY), de, NOON), "3 Tage");
    assert.equal(formatDuration(at(3 * DAY), ru, NOON), "3 дня");
    assert.equal(formatDate(at(0), de), "26. Juli 2026");
    assert.match(formatDate(at(0), ru), /июл/);
  });
});

describe("isPast", () => {
  test("compares against the moment it is given", () => {
    assert.equal(isPast(at(-1), NOON), true);
    assert.equal(isPast(at(1), NOON), false);
  });
});

describe("percentage", () => {
  test("rounds for display and clamps to a legible range", () => {
    assert.equal(percentage(1, 3), 33);
    assert.equal(percentage(2, 2), 100);
    assert.equal(percentage(5, 2), 100, "clamped rather than reported as 250%");
    assert.equal(percentage(-1, 2), 0);
  });

  test("an empty total is zero, not a division by it", () => {
    assert.equal(percentage(1, 0), 0);
    assert.equal(percentage(0, 0), 0);
  });
});

describe("toDateTimeLocalValue", () => {
  test("pads every field, because the input rejects a short one", () => {
    assert.equal(toDateTimeLocalValue(new Date(2026, 0, 2, 3, 4)), "2026-01-02T03:04");
  });
});
