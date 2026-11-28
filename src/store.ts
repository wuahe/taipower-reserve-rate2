import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { taipeiDateKey, taipeiDayRange } from "./time.js";
import type { DailyPeak, ReserveReading } from "./types.js";

export interface ReadingStore {
  readonly kind: "postgres" | "file";
  init(): Promise<void>;
  upsert(reading: ReserveReading): Promise<void>;
  latestSuccess(): Promise<ReserveReading | null>;
  lastFetch(): Promise<ReserveReading | null>;
  today(date?: Date): Promise<ReserveReading[]>;
  between(start: Date, end: Date): Promise<ReserveReading[]>;
  /** 這則通知是否已經發過（key 例：low:2026-11-05T08:00:00.000Z） */
  hasNotified(key: string): Promise<boolean>;
  markNotified(key: string): Promise<void>;
  datesWithData(month: Date): Promise<string[]>;
  /** 台電公告的每日尖峰；同一天重複寫入會覆蓋 */
  upsertDailyPeak(peak: DailyPeak): Promise<void>;
  dailyPeak(dateKey: string): Promise<DailyPeak | null>;
}

export class FileStore implements ReadingStore {
  readonly kind = "file";
  /** 檔案模式只用於本機開發，通知紀錄放記憶體即可 */
  private readonly notified = new Set<string>();
  private readonly peakFilePath: string;

  constructor(private readonly filePath: string) {
    this.peakFilePath = path.join(path.dirname(filePath), "daily-peaks.json");
  }

  async init(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      await readFile(this.filePath, "utf8");
    } catch {
      await writeFile(this.filePath, "[]\n", "utf8");
    }
  }

  async upsert(reading: ReserveReading): Promise<void> {
    const readings = await this.readAll();
    const index = readings.findIndex((item) => item.observedAt === reading.observedAt);
    if (index >= 0) {
      readings[index] = reading;
    } else {
      readings.push(reading);
    }
    readings.sort((a, b) => new Date(a.observedAt).getTime() - new Date(b.observedAt).getTime());
    await writeFile(this.filePath, `${JSON.stringify(readings, null, 2)}\n`, "utf8");
  }

  async latestSuccess(): Promise<ReserveReading | null> {
    const readings = await this.readAll();
    return readings
      .filter((item) => item.status === "ok" && typeof item.reserveRate === "number")
      .sort(descObservedAt)[0] ?? null;
  }

  async lastFetch(): Promise<ReserveReading | null> {
    const readings = await this.readAll();
    return readings.sort(descCreatedAt)[0] ?? null;
  }

  async today(date = new Date()): Promise<ReserveReading[]> {
    const { start, end } = taipeiDayRange(date);
    return this.between(start, end);
  }

  async between(start: Date, end: Date): Promise<ReserveReading[]> {
    const readings = await this.readAll();
    return readings.filter((item) => {
      const observedAt = new Date(item.observedAt);
      return observedAt >= start && observedAt < end;
    });
  }

  async hasNotified(key: string): Promise<boolean> {
    return this.notified.has(key);
  }

  async markNotified(key: string): Promise<void> {
    this.notified.add(key);
  }

  async upsertDailyPeak(peak: DailyPeak): Promise<void> {
    const peaks = await this.readPeaks();
    const index = peaks.findIndex((item) => item.date === peak.date);
    if (index >= 0) peaks[index] = peak;
    else peaks.push(peak);
    peaks.sort((a, b) => a.date.localeCompare(b.date));
    await writeFile(this.peakFilePath, `${JSON.stringify(peaks, null, 2)}\n`, "utf8");
  }

  async dailyPeak(dateKey: string): Promise<DailyPeak | null> {
    return (await this.readPeaks()).find((item) => item.date === dateKey) ?? null;
  }

  private async readPeaks(): Promise<DailyPeak[]> {
    try {
      const parsed = JSON.parse(await readFile(this.peakFilePath, "utf8")) as DailyPeak[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async datesWithData(month: Date): Promise<string[]> {
    const { start, end } = taipeiMonthRange(month);
    const readings = await this.readAll();
    const dates = new Set<string>();
    for (const item of readings) {
      if (item.status !== "ok" || typeof item.reserveRate !== "number") continue;
      const observedAt = new Date(item.observedAt);
      if (observedAt >= start && observedAt < end) {
        dates.add(taipeiDateKey(observedAt));
      }
    }
    return [...dates].sort();
  }

  private async readAll(): Promise<ReserveReading[]> {
    const text = await readFile(this.filePath, "utf8");
    const parsed = JSON.parse(text) as ReserveReading[];
    return Array.isArray(parsed) ? parsed : [];
  }
}

export class PostgresStore implements ReadingStore {
  readonly kind = "postgres";
  private readonly pool: Pool;

  constructor(databaseUrl: string, ssl: boolean, connectTimeoutMs: number) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: connectTimeoutMs,
      ssl: ssl ? { rejectUnauthorized: false } : false
    });
  }

  async init(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS reserve_readings (
        observed_at timestamptz PRIMARY KEY,
        reserve_mw numeric,
        reserve_rate numeric,
        source_url text NOT NULL,
        status text NOT NULL,
        message text,
        raw jsonb,
        created_at timestamptz NOT NULL
      );
    `);
    await this.pool.query("CREATE INDEX IF NOT EXISTS reserve_readings_created_at_idx ON reserve_readings (created_at DESC);");
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS notifications_sent (
        key text PRIMARY KEY,
        sent_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS daily_peaks (
        date date PRIMARY KEY,
        peak_rate numeric NOT NULL,
        reserve_mw numeric,
        supply_mw numeric,
        peak_load_mw numeric,
        indicator text,
        source_url text NOT NULL,
        created_at timestamptz NOT NULL
      );
    `);
  }

  async upsertDailyPeak(peak: DailyPeak): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO daily_peaks (date, peak_rate, reserve_mw, supply_mw, peak_load_mw, indicator, source_url, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (date) DO UPDATE SET
          peak_rate = EXCLUDED.peak_rate,
          reserve_mw = EXCLUDED.reserve_mw,
          supply_mw = EXCLUDED.supply_mw,
          peak_load_mw = EXCLUDED.peak_load_mw,
          indicator = EXCLUDED.indicator,
          source_url = EXCLUDED.source_url,
          created_at = EXCLUDED.created_at;
      `,
      [peak.date, peak.peakRate, peak.reserveMw, peak.supplyMw, peak.peakLoadMw, peak.indicator, peak.sourceUrl, peak.createdAt]
    );
  }

  async dailyPeak(dateKey: string): Promise<DailyPeak | null> {
    const result = await this.pool.query(
      `
        SELECT to_char(date, 'YYYY-MM-DD') AS date_key, peak_rate, reserve_mw, supply_mw, peak_load_mw, indicator, source_url, created_at
        FROM daily_peaks WHERE date = $1::date;
      `,
      [dateKey]
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
    return {
      date: String(row.date_key),
      peakRate: Number(row.peak_rate),
      reserveMw: num(row.reserve_mw),
      supplyMw: num(row.supply_mw),
      peakLoadMw: num(row.peak_load_mw),
      indicator: row.indicator === null ? null : String(row.indicator),
      sourceUrl: String(row.source_url),
      createdAt: new Date(row.created_at as string).toISOString()
    };
  }

  async hasNotified(key: string): Promise<boolean> {
    const result = await this.pool.query("SELECT 1 FROM notifications_sent WHERE key = $1;", [key]);
    return (result.rowCount ?? 0) > 0;
  }

  async markNotified(key: string): Promise<void> {
    await this.pool.query("INSERT INTO notifications_sent (key) VALUES ($1) ON CONFLICT (key) DO NOTHING;", [key]);
  }

  async upsert(reading: ReserveReading): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO reserve_readings (
          observed_at, reserve_mw, reserve_rate, source_url, status, message, raw, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
        ON CONFLICT (observed_at) DO UPDATE SET
          reserve_mw = EXCLUDED.reserve_mw,
          reserve_rate = EXCLUDED.reserve_rate,
          source_url = EXCLUDED.source_url,
          status = EXCLUDED.status,
          message = EXCLUDED.message,
          raw = EXCLUDED.raw,
          created_at = EXCLUDED.created_at;
      `,
      [
        reading.observedAt,
        reading.reserveMw,
        reading.reserveRate,
        reading.sourceUrl,
        reading.status,
        reading.message,
        JSON.stringify(reading.raw ?? null),
        reading.createdAt
      ]
    );
  }

  async latestSuccess(): Promise<ReserveReading | null> {
    const result = await this.pool.query(
      `
        SELECT * FROM reserve_readings
        WHERE status = 'ok' AND reserve_rate IS NOT NULL
        ORDER BY observed_at DESC
        LIMIT 1;
      `
    );
    return result.rows[0] ? rowToReading(result.rows[0]) : null;
  }

  async lastFetch(): Promise<ReserveReading | null> {
    const result = await this.pool.query("SELECT * FROM reserve_readings ORDER BY created_at DESC LIMIT 1;");
    return result.rows[0] ? rowToReading(result.rows[0]) : null;
  }

  async today(date = new Date()): Promise<ReserveReading[]> {
    const { start, end } = taipeiDayRange(date);
    return this.between(start, end);
  }

  async between(start: Date, end: Date): Promise<ReserveReading[]> {
    const result = await this.pool.query(
      `
        SELECT * FROM reserve_readings
        WHERE observed_at >= $1 AND observed_at < $2
        ORDER BY observed_at ASC;
      `,
      [start.toISOString(), end.toISOString()]
    );
    return result.rows.map(rowToReading);
  }

  async datesWithData(month: Date): Promise<string[]> {
    const { start, end } = taipeiMonthRange(month);
    const result = await this.pool.query(
      `
        SELECT DISTINCT to_char(observed_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS date
        FROM reserve_readings
        WHERE observed_at >= $1
          AND observed_at < $2
          AND status = 'ok'
          AND reserve_rate IS NOT NULL
        ORDER BY date ASC;
      `,
      [start.toISOString(), end.toISOString()]
    );
    return result.rows.map((row) => String(row.date));
  }
}

export function createStore(
  databaseUrl: string | null,
  dataFile: string,
  databaseSsl = false,
  databaseConnectTimeoutMs = 3000
): ReadingStore {
  return databaseUrl
    ? new PostgresStore(databaseUrl, databaseSsl, databaseConnectTimeoutMs)
    : new FileStore(dataFile);
}

function descObservedAt(a: ReserveReading, b: ReserveReading): number {
  return new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime();
}

function descCreatedAt(a: ReserveReading, b: ReserveReading): number {
  return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
}

function rowToReading(row: Record<string, unknown>): ReserveReading {
  return {
    observedAt: new Date(row.observed_at as string).toISOString(),
    reserveMw: row.reserve_mw === null ? null : Number(row.reserve_mw),
    reserveRate: row.reserve_rate === null ? null : Number(row.reserve_rate),
    sourceUrl: String(row.source_url),
    status: row.status === "ok" ? "ok" : "error",
    message: row.message === null ? null : String(row.message),
    raw: row.raw ?? null,
    createdAt: new Date(row.created_at as string).toISOString()
  };
}

function taipeiMonthRange(date: Date): { start: Date; end: Date } {
  const key = taipeiDateKey(date);
  const [year, month] = key.split("-").map(Number);
  const start = taipeiDayRange(new Date(`${year}-${String(month).padStart(2, "0")}-01T12:00:00+08:00`)).start;
  const endMonth = month === 12 ? 1 : month + 1;
  const endYear = month === 12 ? year + 1 : year;
  const end = taipeiDayRange(new Date(`${endYear}-${String(endMonth).padStart(2, "0")}-01T12:00:00+08:00`)).start;
  return { start, end };
}
