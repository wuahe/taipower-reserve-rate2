export interface AppConfig {
  port: number;
  collectIntervalMs: number;
  databaseUrl: string | null;
  databaseConnectionSource: string | null;
  databaseSsl: boolean;
  databaseConnectTimeoutMs: number;
  databaseInitMaxAttempts: number;
  databaseInitRetryDelayMs: number;
  dataFile: string;
  sourceUrls: string[];
  /** 台灣中繼站金鑰（TAIPOWER_RELAY_TOKEN）；海外主機透過中繼站抓台電時使用 */
  relayToken: string | null;
  sourceTimeoutMs: number;
  nodeEnv: string;
  /** n8n 通知中心的 Webhook 網址；沒設就不發通知 */
  notifyWebhookUrl: string | null;
  notifyWebhookToken: string | null;
  notifyTokenHeader: string;
  notifyThreshold: number;
  notifySevereThreshold: number;
  siteUrl: string;
}

// 台電自 2026-11-27 起擋海外 IP；東京主機先走 Cloud Run 台灣中繼站（以 IP 白名單放行），
// 在台灣的主機中繼站會回 401，自動改抓台電原始網址。
export const relaySourceUrl = "https://taipower-relay-937804833115.asia-east1.run.app/opendata/d006020/001.json";

const defaultSourceUrls = [
  relaySourceUrl,
  "https://service.taipower.com.tw/data/opendata/apply/file/d006020/001.json",
  "https://www.taipower.com.tw/d006/loadGraph/loadGraph/data/loadpara.json",
  "https://www.taipower.com.tw/2289/2363/2367/2368/10266/normalPost",
  "https://www.taipower.com.tw/2289/2363/2367/2368/10265/normalPost"
];

function numberFromEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function listFromEnv(name: string, fallback: string[]): string[] {
  const value = process.env[name];
  if (!value) return fallback;
  const urls = value
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  return urls.length > 0 ? urls : fallback;
}

function firstEnv(...names: string[]): string | null {
  return firstNamedEnv(...names)?.value ?? null;
}

function firstNamedEnv(...names: string[]): { name: string; value: string } | null {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return { name, value };
  }
  return null;
}

function buildPostgresUrlFromParts(): { source: string; url: string } | null {
  const host = firstNamedEnv("POSTGRES_HOST", "POSTGRESQL_HOST");
  const username = firstNamedEnv("POSTGRES_USERNAME", "POSTGRESQL_USERNAME", "POSTGRES_USER", "PGUSER");
  const password = firstNamedEnv("POSTGRES_PASSWORD", "POSTGRESQL_PASSWORD", "PGPASSWORD");
  const database = firstNamedEnv("POSTGRES_DATABASE", "POSTGRESQL_DATABASE", "POSTGRES_DB", "PGDATABASE");

  if (!host || !username || !password || !database) return null;

  const port = firstEnv("POSTGRES_PORT", "POSTGRESQL_PORT", "PGPORT") ?? "5432";
  const url = `postgresql://${encodeURIComponent(username.value)}:${encodeURIComponent(password.value)}@${host.value}:${port}/${encodeURIComponent(database.value)}`;
  return {
    source: `${host.name}+${username.name}+${password.name}+${database.name}`,
    url
  };
}

function resolveDatabaseUrl(): { source: string | null; url: string | null } {
  const componentUrl = buildPostgresUrlFromParts();
  if (componentUrl) {
    return componentUrl;
  }

  const generatedUrl = firstNamedEnv("DATABASE_URL", "POSTGRES_URI", "POSTGRES_CONNECTION_STRING");
  return {
    source: generatedUrl?.name ?? null,
    url: generatedUrl?.value ?? null
  };
}

export function loadConfig(): AppConfig {
  const database = resolveDatabaseUrl();
  const databaseUrl = database.url;
  const databaseInitMaxAttempts = numberFromEnv("DATABASE_INIT_MAX_ATTEMPTS", databaseUrl ? 3 : 1);
  return {
    port: numberFromEnv("PORT", 3000),
    collectIntervalMs: numberFromEnv("COLLECT_INTERVAL_MS", 10 * 60 * 1000),
    databaseUrl,
    databaseConnectionSource: database.source,
    databaseSsl: process.env.DATABASE_SSL === "true" || Boolean(databaseUrl?.includes("sslmode=require")),
    databaseConnectTimeoutMs: numberFromEnv("DATABASE_CONNECT_TIMEOUT_MS", 3000),
    databaseInitMaxAttempts,
    databaseInitRetryDelayMs: numberFromEnv("DATABASE_INIT_RETRY_DELAY_MS", 1000),
    dataFile: process.env.DATA_FILE?.trim() || "data/reserve-readings.json",
    sourceUrls: listFromEnv("TAIPOWER_SOURCE_URLS", defaultSourceUrls),
    relayToken: process.env.TAIPOWER_RELAY_TOKEN?.trim() || null,
    sourceTimeoutMs: numberFromEnv("TAIPOWER_SOURCE_TIMEOUT_MS", 20_000),
    nodeEnv: process.env.NODE_ENV?.trim() || "development",
    notifyWebhookUrl: process.env.NOTIFY_WEBHOOK_URL?.trim() || null,
    notifyWebhookToken: process.env.NOTIFY_WEBHOOK_TOKEN?.trim() || null,
    notifyTokenHeader: process.env.NOTIFY_TOKEN_HEADER?.trim() || "X-Notify-Token",
    notifyThreshold: numberFromEnv("NOTIFY_THRESHOLD", 10),
    notifySevereThreshold: numberFromEnv("NOTIFY_SEVERE_THRESHOLD", 6),
    siteUrl: process.env.SITE_URL?.trim() || "https://taipower.albowu.com"
  };
}
