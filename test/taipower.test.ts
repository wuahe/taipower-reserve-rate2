import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSourceHeaders,
  fetchTaipowerReserve,
  normalizeReadingInstantReserve,
  parseReservePayload,
  RELAY_TOKEN_HEADER
} from "../src/taipower.js";
import type { ReserveReading } from "../src/types.js";

test("parseReservePayload parses HTML text with reserve rate", () => {
  const parsed = parseReservePayload(
    "<div>更新時間 2026/05/29 15:40 備轉容量率 12.34% 備轉容量 345.6 萬瓩</div>",
    "fixture",
    new Date("2026-05-29T07:50:00.000Z")
  );
  assert.equal(parsed?.observedAt.toISOString(), "2026-05-29T07:40:00.000Z");
  assert.equal(parsed?.reserveRate, 12.34);
  assert.equal(parsed?.reserveMw, 3456);
});

test("parseReservePayload parses JSON object", () => {
  const parsed = parseReservePayload(
    JSON.stringify({
      updateTime: "2026-05-29 15:50",
      operatingReserveRate: "11.22",
      operatingReserve: "2800 MW"
    }),
    "fixture",
    new Date("2026-05-29T07:55:00.000Z")
  );
  assert.equal(parsed?.observedAt.toISOString(), "2026-05-29T07:50:00.000Z");
  assert.equal(parsed?.reserveRate, 11.22);
  assert.equal(parsed?.reserveMw, 2800);
});

test("parseReservePayload parses official d006020 JSON", () => {
  const parsed = parseReservePayload(
    JSON.stringify({
      success: "true",
      result: { resource_id: "-" },
      records: [
        { curr_load: "3765.8", curr_util_rate: "80" },
        {
          fore_maxi_sply_capacity: "4531.0",
          fore_peak_dema_load: "3950.0",
          fore_peak_resv_capacity: "581.0",
          fore_peak_resv_rate: "14.71",
          fore_peak_resv_indicator: "G",
          fore_peak_hour_range: "13:00-16:00",
          publish_time: "115.05.29(五)16:10"
        },
        {
          yday_date: "115.05.28",
          yday_peak_resv_capacity: "860.3",
          yday_peak_resv_rate: "20.76"
        },
        {
          real_hr_maxi_sply_capacity: "4070.6",
          real_hr_peak_time: "2026.05.29 14:42"
        }
      ],
      yesterday: "not used"
    }),
    "fixture",
    new Date("2026-05-29T08:12:00.000Z")
  );
  assert.equal(parsed?.observedAt.toISOString(), "2026-05-29T08:10:00.000Z");
  assert.equal(parsed?.reserveRate.toFixed(2), "7.49");
  assert.equal(parsed?.reserveMw, 3048);
  assert.deepEqual((parsed?.raw as { candidate: Record<string, unknown> }).candidate.curr_load, "3765.8");
  assert.equal((parsed?.raw as { candidate: Record<string, unknown> }).candidate.yday_peak_resv_rate, undefined);
});

test("normalizeReadingInstantReserve recalculates old stored official readings", () => {
  const reading: ReserveReading = {
    observedAt: "2026-05-29T08:10:00.000Z",
    reserveMw: 5810,
    reserveRate: 14.71,
    sourceUrl: "fixture",
    status: "ok",
    message: null,
    raw: {
      sourceUrl: "fixture",
      candidate: {
        curr_load: "3765.8",
        real_hr_maxi_sply_capacity: "4070.6",
        curr_util_rate: "80"
      }
    },
    createdAt: "2026-05-29T08:11:00.000Z"
  };

  const normalized = normalizeReadingInstantReserve(reading);
  assert.equal(normalized?.reserveRate?.toFixed(2), "7.49");
  assert.equal(normalized?.reserveMw, 3048);
});

test("buildSourceHeaders sends relay token only to non-Taipower hosts", () => {
  const relay = buildSourceHeaders("https://taipower-relay.example.run.app/opendata/d006020/001.json", "secret");
  assert.equal(relay[RELAY_TOKEN_HEADER], "secret");

  const official = buildSourceHeaders("https://service.taipower.com.tw/data/opendata/apply/file/d006020/001.json", "secret");
  assert.equal(official[RELAY_TOKEN_HEADER], undefined);

  const noToken = buildSourceHeaders("https://taipower-relay.example.run.app/opendata/d006020/001.json", null);
  assert.equal(noToken[RELAY_TOKEN_HEADER], undefined);
});

test("fetchTaipowerReserve reports a timeout instead of hanging", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      // AbortSignal.timeout 的計時器不會撐住事件迴圈，這裡用一般計時器讓測試等到逾時
      const keepAlive = setTimeout(() => {}, 1_000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(keepAlive);
        reject(init.signal?.reason);
      });
    })) as typeof fetch;
  try {
    const reading = await fetchTaipowerReserve(["https://relay.example/opendata/d006020/001.json"], new Date(), {
      relayToken: "secret",
      timeoutMs: 50
    });
    assert.equal(reading.status, "error");
    assert.match(reading.message ?? "", /relay\.example/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
