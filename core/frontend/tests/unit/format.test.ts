import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  buildingLabel,
  compareBuildings,
  formatDate,
  formatDateTime,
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

describe("formatDateTime with a named zone", () => {
  test("converts to that zone and writes its name", () => {
    // A server and a browser both render this before hydration, so it must not depend on either.
    assert.equal(formatDateTime("2026-12-01T10:30:00.000Z", t, "UTC").includes("10:30"), true);
    assert.match(formatDateTime("2026-12-01T10:30:00.000Z", t, "UTC"), /UTC/);
    assert.match(formatDateTime("2026-12-01T10:30:00.000Z", t, "Europe/Berlin"), /11:30/);
  });

  test("joins the date and the time itself, so every engine writes the same text", () => {
    // Safari joins a date and a time with "at" where Node writes a comma, and the
    // server's text must equal the browser's at hydration. Play Safari here.
    const Real = Intl.DateTimeFormat;
    class SafariLike extends Real {
      private readonly asked: Intl.DateTimeFormatOptions;
      constructor(locales?: string | string[], options: Intl.DateTimeFormatOptions = {}) {
        super(locales, options);
        this.asked = options;
      }
      override format(date?: Date | number): string {
        const { hour, minute, timeZoneName, ...rest } = this.asked;
        if (!rest.month || !hour) return super.format(date);
        const locale = this.resolvedOptions().locale;
        const day = new Real(locale, rest).format(date);
        const time = new Real(locale, { hour, minute, timeZoneName, timeZone: rest.timeZone }).format(date);
        return `${day} at ${time}`;
      }
    }
    const iso = "2026-12-04T09:31:00.000Z";
    Intl.DateTimeFormat = SafariLike as unknown as typeof Intl.DateTimeFormat;
    try {
      assert.equal(formatDateTime(iso, t, "UTC"), "4 Dec 2026, 09:31 UTC");
      assert.equal(formatDateTime(iso, de, "UTC"), "4. Dez. 2026, 09:31 UTC");
      assert.equal(formatDateTime(iso, ru, "UTC"), "4 дек. 2026 г., 09:31 UTC");
    } finally {
      Intl.DateTimeFormat = Real;
    }
  });
});

describe("in another language", () => {
  test("dates follow the dictionary they are given", () => {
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
