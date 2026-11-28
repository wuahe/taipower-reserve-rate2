// Taiwan relay: fetches Taipower Open Data from asia-east1 and hands it to the Tokyo server.
// Only the whitelisted files below can be requested, so this is not an open proxy.
const http = require('http');
const crypto = require('crypto');

const BASE = 'https://service.taipower.com.tw/data/opendata/apply/file/';
const ALLOWED = new Set(['d006020/001.json', 'd006001/001.json']);
const TOKEN = process.env.RELAY_TOKEN || '';
// Hosts allowed without a token, e.g. the Tokyo server (comma-separated IPs).
const ALLOWED_IPS = new Set((process.env.ALLOWED_IPS || '').split(',').map((s) => s.trim()).filter(Boolean));
const CACHE_MS = 60 * 1000;
const cache = new Map(); // file -> { at, status, body, contentType }

// Cloud Run's front end appends the real client IP as the last X-Forwarded-For entry;
// anything before it is client-supplied and must not be trusted.
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '');
  const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : req.socket.remoteAddress || '';
}

function allowed(req) {
  return tokenOk(req) || ALLOWED_IPS.has(clientIp(req));
}

function tokenOk(req) {
  const got = req.headers['x-relay-token'] || '';
  if (!TOKEN || got.length !== TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(TOKEN));
}

async function load(file) {
  const hit = cache.get(file);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ...hit, cached: true };
  const res = await fetch(BASE + file, {
    headers: { 'User-Agent': 'taipower-relay/1.0' },
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.text();
  const entry = { at: Date.now(), status: res.status, body, contentType: res.headers.get('content-type') || 'application/json' };
  if (res.ok) cache.set(file, entry);
  return { ...entry, cached: false };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (!allowed(req)) { res.writeHead(401); return res.end('unauthorized'); }

  const file = url.pathname.replace(/^\/opendata\//, '');
  if (!url.pathname.startsWith('/opendata/') || !ALLOWED.has(file)) {
    res.writeHead(404); return res.end('not found');
  }
  try {
    const r = await load(file);
    res.writeHead(r.status, {
      'Content-Type': r.contentType,
      'Cache-Control': 'no-store',
      'X-Relay-Cache': r.cached ? 'hit' : 'miss',
      'X-Relay-Fetched-At': new Date(r.at).toISOString(),
    });
    res.end(r.body);
  } catch (e) {
    console.error('upstream error', file, e.cause?.code || e.message);
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'upstream', detail: String(e.cause?.code || e.name) }));
  }
}).listen(process.env.PORT || 8080, () => console.log('relay up'));
