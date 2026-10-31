import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const root = resolve(__dirname, "../../prisma/migrations");
const sql = readFileSync(resolve(root, "20261027100000_allow_seal_delivery_receipt/migration.sql"), "utf8");

test("SEAL receipt migration leaves the applied receipt/confirmation artifacts byte-identical", () => {
  for (const [name, hash] of [
    ["20261004110000_store_open_delivery_receipt", "1ef3afb5e2d1eb15df5ac74ec29426212f3542520a17d0da14caa0b1c8f564ac"],
    ["20261022160000_open_confirmation_and_operator_cancel", "733e82b294ee8ff17ffb60d3a853cda4c608db16805b1c99484c5acf9345f36f"],
  ]) assert.equal(createHash("sha256").update(readFileSync(resolve(root, name!, "migration.sql"))).digest("hex"), hash);
});

test("SEAL receipt migration is bounded atomic constraint widening, not a trigger or data rewrite", () => {
  assert.match(sql, /^BEGIN;/mu); assert.match(sql, /^COMMIT;\s*$/mu);
  assert.match(sql, /SET LOCAL lock_timeout = '3s';/u);
  assert.match(sql, /SET LOCAL statement_timeout = '5s';/u);
  assert.match(sql, /SET LOCAL transaction_timeout = '60s';/u);
  assert.match(sql, /LOCK TABLE motion_commands IN ACCESS EXCLUSIVE MODE;/u);
  assert.equal((sql.match(/DROP CONSTRAINT motion_commands_receipt_check/gu) ?? []).length, 1);
  assert.equal((sql.match(/ADD CONSTRAINT motion_commands_receipt_check CHECK/gu) ?? []).length, 1);
  assert.match(sql, /type IN \('open', 'seal'\)/u);
  assert.match(sql, /char_length\(provider_tx_hash\) = 64/u);
  assert.match(sql, /provider_tx_hash ~ '\^\[0-9a-f\]\{64\}\$'/u);
  assert.doesNotMatch(sql, /^\s*(?:CREATE|UPDATE|INSERT|DELETE|TRUNCATE)\b/imu);
  assert.doesNotMatch(sql, /NOT VALID|DROP (?:TABLE|TRIGGER|FUNCTION)|DISABLE TRIGGER/iu);
});
