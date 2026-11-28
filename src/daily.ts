import type { DailyPeak, OutageWindow, ReserveReading } from "./types.js";

const TEN_MINUTES = 10 * 60_000;
/** 兩筆失敗間隔超過這個時間，就視為兩段不同的中斷 */
const OUTAGE_MERGE_MS = 20 * 60_000;

/**
 * 已知的事件。中斷區段和這些時間重疊時，用這裡的說明取代一般的「抓取失敗」。
 * 時間用 UTC。
 */
export const KNOWN_INCIDENTS: Array<{ start: string; end: string; note: string }> = [
  {
    start: "2026-11-27T09:20:00.000Z",
    end: "2026-11-28T10:30:00.000Z",
    note: "台電封鎖海外 IP，改走台灣中繼站前無法取得資料"
  }
];

/**
 * 從台電 d006020 的 yday_* 欄位取出「昨日尖峰」。
 * 這是台電公告的正式數字，備轉容量率公式為（供電能力 − 尖峰負載）÷ 尖峰負載，
 * 跟本站的即時供電餘裕率（÷ 供電能力）不同，不能混在同一條曲線上。
 */
export function dailyPeakFromReading(reading: ReserveReading): DailyPeak | null {
  if (reading.status !== "ok") return null;
  const raw = reading.raw;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const yesterday = (raw as Record<string, unknown>).yesterday;
  if (!yesterday || typeof yesterday !== "object" || Array.isArray(yesterday)) return null;
  const fields = yesterday as Record<string, unknown>;

  const date = rocDateToKey(fields.yday_date);
  const peakRate = toNumber(fields.yday_peak_resv_rate);
  if (!date || peakRate === null) return null;

  const tenMw = (value: unknown) => {
    const parsed = toNumber(value);
    return parsed === null ? null : Math.round(parsed * 10 * 1000) / 1000;
  };
  const indicator = typeof fields.yday_peak_resv_indicator === "string" ? fields.yday_peak_resv_indicator.trim() || null : null;

  return {
    date,
    peakRate,
    reserveMw: tenMw(fields.yday_peak_resv_capacity),
    supplyMw: tenMw(fields.yday_maxi_sply_capacity),
    peakLoadMw: tenMw(fields.yday_peak_dema_load),
    indicator,
    sourceUrl: reading.sourceUrl,
    createdAt: reading.createdAt
  };
}

/** 把連續的失敗紀錄合併成中斷區段，讓前端把缺口畫成「資料中斷」而不是空白 */
export function findOutages(readings: ReserveReading[], incidents = KNOWN_INCIDENTS): OutageWindow[] {
  const errors = readings
    .filter((reading) => reading.status !== "ok")
    .map((reading) => ({ time: new Date(reading.observedAt).getTime(), message: reading.message }))
    .filter((item) => Number.isFinite(item.time))
    .sort((a, b) => a.time - b.time);

  const groups: Array<{ start: number; last: number; count: number; message: string | null }> = [];
  for (const item of errors) {
    const current = groups.at(-1);
    if (current && item.time - current.last <= OUTAGE_MERGE_MS) {
      if (item.time !== current.last) current.count += 1;
      current.last = item.time;
      current.message = item.message ?? current.message;
    } else {
      groups.push({ start: item.time, last: item.time, count: 1, message: item.message });
    }
  }

  return groups.map((group) => {
    const end = group.last + TEN_MINUTES;
    const incident = incidents.find((known) => Date.parse(known.start) < end && Date.parse(known.end) > group.start);
    return {
      startAt: new Date(group.start).toISOString(),
      endAt: new Date(end).toISOString(),
      pointCount: group.count,
      reason: incident ? incident.note : "抓取台電資料失敗",
      message: group.message
    };
  });
}

/** 「115.11.27」→「2026-11-27」 */
export function rocDateToKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{2,3})[./-](\d{1,2})[./-](\d{1,2})/);
  if (!match) return null;
  const [, y, m, d] = match;
  return `${Number(y) + 1911}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const parsed = Number(value.replace(/,/g, "").trim());
  return value.trim() !== "" && Number.isFinite(parsed) ? parsed : null;
}
