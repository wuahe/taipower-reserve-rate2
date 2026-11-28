import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { dailyPeakFromReading, findOutages, rocDateToKey } from "../src/daily.js";
import { FileStore } from "../src/store.js";
import { parseReservePayload } from "../src/taipower.js";
import type { ReserveReading } from "../src/types.js";

const OFFICIAL = JSON.stringify({
  success: "true",
  result: { resource_id: "-" },
  records: [
    { curr_load: "2732.2", curr_util_rate: "73" },
    {
      fore_maxi_sply_capacity: "3662.7",
      fore_peak_dema_load: "2880.0",
      fore_peak_resv_capacity: "782.7",
      fore_peak_resv_rate: "27.18",
      fore_peak_resv_indicator: "G",
      fore_peak_hour_range: "17:00-19:00",
      publish_time: "115.11.28(六)18:50"
    },
    {
      yday_date: "115.11.27",
      yday_maxi_sply_capacity: "4011.6",
      yday_peak_dema_load: "3255.5",
      yday_peak_resv_capacity: "756.1",
      yday_peak_resv_rate: "23.23",
      yday_peak_resv_indicator: "G"
    },
    { real_hr_maxi_sply_capacity: "3727.4", real_hr_peak_time: "2026.11.28 04:14" }
  ]
});

function readingFrom(payload: string): ReserveReading {
  const parsed = parseReservePayload(payload, "fixture", new Date("2026-11-28T10:52:00.000Z"));
  assert.ok(parsed);
  return {
    observedAt: parsed.observedAt.toISOString(),
    reserveMw: parsed.reserveMw,
    reserveRate: parsed.reserveRate,
    sourceUrl: "fixture",
    status: "ok",
    message: null,
    raw: parsed.raw,
    createdAt: "2026-11-28T10:52:00.000Z"
  };
}

test("parseReservePayload keeps yesterday's peak fields outside the instant candidate", () => {
  const reading = readingFrom(OFFICIAL);
  const raw = reading.raw as { candidate: Record<string, unknown>; yesterday: Record<string, unknown> };
  assert.equal(raw.candidate.yday_peak_resv_rate, undefined);
  assert.equal(raw.yesterday.yday_peak_resv_rate, "23.23");
  assert.equal(raw.yesterday.yday_date, "115.11.27");
});

test("dailyPeakFromReading converts Taipower's yesterday peak to MW", () => {
  const peak = dailyPeakFromReading(readingFrom(OFFICIAL));
  assert.deepEqual(peak, {
    date: "2026-11-27",
    peakRate: 23.23,
    reserveMw: 7561,
    supplyMw: 40116,
    peakLoadMw: 32555,
    indicator: "G",
    sourceUrl: "fixture",
    createdAt: "2026-11-28T10:52:00.000Z"
  });
});

test("dailyPeakFromReading ignores failed or old readings without yesterday fields", () => {
  const ok = readingFrom(OFFICIAL);
  assert.equal(dailyPeakFromReading({ ...ok, status: "error" }), null);
  assert.equal(dailyPeakFromReading({ ...ok, raw: { candidate: {} } }), null);
  assert.equal(dailyPeakFromReading({ ...ok, raw: null }), null);
});

test("rocDateToKey converts ROC dates", () => {
  assert.equal(rocDateToKey("115.11.27"), "2026-11-27");
  assert.equal(rocDateToKey("115.1.5"), "2026-01-05");
  assert.equal(rocDateToKey("nope"), null);
});

function point(observedAt: string, status: "ok" | "error"): ReserveReading {
  return {
    observedAt,
    reserveMw: status === "ok" ? 1000 : null,
    reserveRate: status === "ok" ? 20 : null,
    sourceUrl: "fixture",
    status,
    message: status === "error" ? "fetch failed" : null,
    raw: null,
    createdAt: observedAt
  };
}

test("findOutages merges consecutive failures and labels the known incident", () => {
  const readings = [
    point("2026-11-27T09:10:00.000Z", "ok"),
    point("2026-11-27T09:20:00.000Z", "error"),
    point("2026-11-27T09:30:00.000Z", "error"),
    point("2026-11-27T09:40:00.000Z", "error"),
    point("2026-11-27T09:50:00.000Z", "ok"),
    point("2026-05-01T02:00:00.000Z", "error")
  ];
  const outages = findOutages(readings);
  assert.equal(outages.length, 2);
  assert.equal(outages[0].startAt, "2026-05-01T02:00:00.000Z");
  assert.equal(outages[0].reason, "抓取台電資料失敗");
  assert.deepEqual(
    { start: outages[1].startAt, end: outages[1].endAt, count: outages[1].pointCount },
    { start: "2026-11-27T09:20:00.000Z", end: "2026-11-27T09:50:00.000Z", count: 3 }
  );
  assert.match(outages[1].reason, /封鎖海外 IP/);
});

test("findOutages splits failures separated by more than 20 minutes", () => {
  const outages = findOutages(
    [point("2026-05-01T02:00:00.000Z", "error"), point("2026-05-01T02:40:00.000Z", "error")],
    []
  );
  assert.equal(outages.length, 2);
});

test("FileStore stores one daily peak per date", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "taipei-power-"));
  const store = new FileStore(path.join(dir, "readings.json"));
  await store.init();
  const peak = dailyPeakFromReading(readingFrom(OFFICIAL));
  assert.ok(peak);
  await store.upsertDailyPeak(peak);
  await store.upsertDailyPeak({ ...peak, peakRate: 24 });
  assert.equal((await store.dailyPeak("2026-11-27"))?.peakRate, 24);
  assert.equal(await store.dailyPeak("2026-11-26"), null);
});
