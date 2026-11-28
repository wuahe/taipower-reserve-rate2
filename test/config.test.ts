import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";

function withEnv(values: Record<string, string | undefined>, run: () => void): void {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("loadConfig uses DATABASE_URL", () => {
  withEnv({ DATABASE_URL: " postgresql://user:pass@taipower-db:5432/taipower " }, () => {
    const config = loadConfig();
    assert.equal(config.databaseUrl, "postgresql://user:pass@taipower-db:5432/taipower");
    assert.equal(config.databaseConnectionSource, "DATABASE_URL");
    assert.equal(config.databaseInitMaxAttempts, 3);
  });
});

test("loadConfig falls back to file storage without DATABASE_URL", () => {
  withEnv({ DATABASE_URL: undefined, POSTGRES_HOST: "ignored", POSTGRES_URI: "postgresql://ignored/db" }, () => {
    const config = loadConfig();
    assert.equal(config.databaseUrl, null);
    assert.equal(config.databaseConnectionSource, null);
    assert.equal(config.databaseInitMaxAttempts, 1);
  });
});

test("loadConfig tries the Taiwan relay before the official Taipower URL by default", () => {
  withEnv({ TAIPOWER_SOURCE_URLS: undefined }, () => {
    const config = loadConfig();
    assert.match(config.sourceUrls[0], /taipower-relay-.*\.run\.app\/opendata\/d006020\/001\.json$/);
    assert.equal(config.sourceUrls[1], "https://service.taipower.com.tw/data/opendata/apply/file/d006020/001.json");
  });
});