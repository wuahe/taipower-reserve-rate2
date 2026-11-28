import type { AlertNotifier } from "./alerts.js";
import type { AppConfig } from "./config.js";
import { dailyPeakFromReading } from "./daily.js";
import type { ReadingStore } from "./store.js";
import { fetchTaipowerReserve } from "./taipower.js";
import type { ReserveReading } from "./types.js";

export class Collector {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly config: AppConfig,
    private readonly store: ReadingStore,
    private readonly notifier: AlertNotifier | null = null
  ) {}

  start(): void {
    void this.collectOnce();
    this.timer = setInterval(() => {
      void this.collectOnce();
    }, this.config.collectIntervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async collectOnce(): Promise<ReserveReading | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const reading = await fetchTaipowerReserve(this.config.sourceUrls, new Date(), {
        relayToken: this.config.relayToken,
        timeoutMs: this.config.sourceTimeoutMs
      });
      await this.store.upsert(reading);
      const label = reading.status === "ok" ? `${reading.reserveRate}%` : reading.message;
      console.log(`[collector] ${reading.status} ${reading.observedAt} ${label ?? ""}`);
      const peak = dailyPeakFromReading(reading);
      if (peak) {
        // 昨日尖峰寫入失敗不影響即時資料
        await this.store.upsertDailyPeak(peak).catch((error) => console.error("[collector] daily peak failed", error));
      }
      if (reading.status === "ok" && this.notifier) {
        // 通知失敗不影響資料收集
        await this.notifier.check().catch((error) => console.error("[alerts] check failed", error));
      }
      return reading;
    } finally {
      this.running = false;
    }
  }
}
