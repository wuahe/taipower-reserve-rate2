# 台電供電餘裕率追蹤

TypeScript 全棧網頁服務，每 10 分鐘抓取台電官方資料，記錄即時供電餘裕率、即時負載、供電能力與備轉容量，並以整天曲線呈現。

<img src="docs/screenshot.png" alt="台電供電餘裕率追蹤截圖" width="100%">

## 公開網址

[https://taipower.albowu.com/](https://taipower.albowu.com/)

## 功能

- 顯示指定日期的供電餘裕率整天曲線。
- 同圖顯示供電餘裕率、即時負載、供電能力。
- 顯示最新值、最高、最低、平均、筆數與最後更新時間。
- 日期選擇器會將沒有資料的日期顯示為灰色。
- 前端每 1 分鐘刷新，後端每 10 分鐘抓取一次資料。
- 抓取失敗時保留既有資料，並顯示最近抓取狀態。
- 使用 PostgreSQL 保存資料，服務重啟或重新部署後不會遺失歷史資料。

## 資料來源

主要資料來源是台電官方開放資料：

[https://service.taipower.com.tw/data/opendata/apply/file/d006020/001.json](https://service.taipower.com.tw/data/opendata/apply/file/d006020/001.json)

預設備援來源：

- [https://www.taipower.com.tw/d006/loadGraph/loadGraph/data/loadpara.json](https://www.taipower.com.tw/d006/loadGraph/loadGraph/data/loadpara.json)
- [https://www.taipower.com.tw/2289/2363/2367/2368/10266/normalPost](https://www.taipower.com.tw/2289/2363/2367/2368/10266/normalPost)
- [https://www.taipower.com.tw/2289/2363/2367/2368/10265/normalPost](https://www.taipower.com.tw/2289/2363/2367/2368/10265/normalPost)

若台電官方站台回傳 WAF challenge 或暫時無法解析，系統不會改抓第三方來源。

### 海外主機：透過台灣中繼站

自 2026-11-27 17:30 起，台電 Open Data 拒絕海外 IP 連線（東京主機出現 `fetch failed`），官網備援網址則對程式請求一律回 403。因此預設來源的第一順位是 Cloud Run `asia-east1` 上的中繼站 `taipower-relay`（原始碼在 `relay/`）：

```text
https://taipower-relay-937804833115.asia-east1.run.app/opendata/d006020/001.json
```

- 中繼站以 IP 白名單（`ALLOWED_IPS`，目前是東京主機 `43.165.188.111`）或 `x-relay-token` 金鑰放行；其他來源回 401，程式會自動改抓台電原始網址，所以在台灣跑不受影響。
- 東京主機換 IP 時，要更新中繼站的 `ALLOWED_IPS`：`gcloud run services update taipower-relay --region asia-east1 --project money-cloud-run1 --update-env-vars ALLOWED_IPS=<新 IP>`。
- 不在白名單的海外主機可改用金鑰：設定 `TAIPOWER_RELAY_TOKEN`，金鑰只會以 `x-relay-token` 標頭送給非 `taipower.com.tw` 網域的來源。
- 中繼站回傳的 JSON 與台電原始檔相同，只允許抓 `d006020/001.json` 與 `d006001/001.json`，並快取 60 秒。每個來源預設 20 秒逾時（`TAIPOWER_SOURCE_TIMEOUT_MS`）。

## 計算方式

本專案顯示的是「即時供電餘裕率」，不是台電預估尖峰備轉容量率。

```text
供電餘裕率 = (供電能力 - 即時負載) / 供電能力 × 100%
```

使用欄位：

- `curr_load`：即時負載。
- `real_hr_maxi_sply_capacity`：即時供電能力。
- `publish_time`：資料發布時間。

## API

| 路徑 | 說明 |
| --- | --- |
| `/api/latest` | 最新成功資料與最近抓取狀態。 |
| `/api/today` | 今天的資料點與統計。 |
| `/api/today?date=YYYY-MM-DD` | 指定日期的資料點與統計。 |
| `/api/dates?month=YYYY-MM` | 指定月份中有資料的日期。 |
| `/api/status` | 服務診斷狀態。 |
| `/api/debug` | 與 `/api/status` 相同，用於線上除錯。 |
| `/healthz` | 健康檢查。 |

## 本機開發

```bash
npm install
npm run dev
```

開啟：

```text
http://localhost:3000
```

正式模式：

```bash
npm run build
npm start
```

未設定資料庫時，資料會存到 `data/reserve-readings.json`。

## 部署

部署在東京主機的 Dokploy：app `taipower-rate2`（Nixpacks 建置，連接埠 3000），同一個 Dokploy 專案裡有 PostgreSQL 服務 `taipower-db`。Dokploy 監看 `main` 分支，合併 PR 後約 2 分鐘自動上線。

環境變數要從 Dokploy 後台或 Dokploy API 修改，改完要重新部署。不要直接改 Dokploy 自己的資料庫，因為環境變數在裡面是加密存放的。

目前設定的環境變數：`NODE_ENV`、`TZ`、`DATABASE_URL`、`NOTIFY_WEBHOOK_URL`、`NOTIFY_WEBHOOK_TOKEN`。其他可用的變數：

| 變數 | 建議值 | 說明 |
| --- | --- | --- |
| `NODE_ENV` | `production` | 正式環境。 |
| `DATABASE_URL` | `postgresql://…` | PostgreSQL 連線字串；沒設時改存本機 JSON 檔。 |
| `COLLECT_INTERVAL_MS` | `600000` | 每 10 分鐘抓一次。 |
| `DATABASE_SSL` | `false` | 同一台主機的 PostgreSQL 不需要 SSL；連線字串含 `sslmode=require` 時會自動開啟。 |
| `DATABASE_CONNECT_TIMEOUT_MS` | `3000` | 資料庫連線逾時。 |
| `DATABASE_INIT_MAX_ATTEMPTS` | `3` | 啟動時資料庫連線重試次數。 |
| `DATABASE_INIT_RETRY_DELAY_MS` | `1000` | 啟動時資料庫重試間隔。 |
| `NOTIFY_WEBHOOK_URL`、`NOTIFY_WEBHOOK_TOKEN` | n8n 通知中心 | 低備轉通知；沒設就不發。 |
| `TAIPOWER_RELAY_TOKEN` | 中繼站金鑰 | 選填；不在中繼站 IP 白名單的海外主機才需要。 |

## 測試

```bash
npm test
```

測試內容包含設定解析、資料去重、日期查詢、台電 JSON 解析與即時供電餘裕率重算。
