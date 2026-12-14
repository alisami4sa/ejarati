import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

test("PWA installation assets are public but rental pages still require auth", async () => {
  for (const path of ["/sw.js", "/manifest.webmanifest"]) {
    const response = await proxy(new NextRequest(`https://example.test${path}`));
    assert.equal(response.headers.get("x-middleware-next"), "1");
  }
  const response = await proxy(new NextRequest("https://example.test/dashboard"));
  assert.equal(response.headers.get("location"), "https://example.test/login");
});

test("worker removes old private caches and does not intercept rental pages", async () => {
  const handlers = new Map<string, (event: object) => void>();
  const deleted: string[] = [];
  let precached: string[] = [];
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL,
    self: {
      location: { origin: "https://example.test" },
      addEventListener: (name: string, listener: (event: object) => void) =>
        handlers.set(name, listener),
      skipWaiting: () => {},
      clients: { claim: () => {} },
    },
    caches: {
      open: async () => ({ addAll: (keys: string[]) => { precached = [...keys]; } }),
      keys: async () => ["ejarati-shell-v1", "ejarati-shell-v2", "unrelated"],
      delete: async (key: string) => deleted.push(key),
    },
  });
  for (const event of ["install", "activate"]) {
    await new Promise((resolve) => handlers.get(event)?.({ waitUntil: resolve }));
  }
  assert.deepEqual(precached, ["/icons/icon-192.png", "/icons/icon-512.png"]);
  assert.deepEqual(deleted, ["ejarati-shell-v1"]);
  for (const path of ["/dashboard", "/flats/example", "/api/cron/rent-reminders"]) {
    handlers.get("fetch")?.({
      request: { method: "GET", url: `https://example.test${path}`, mode: "navigate" },
      respondWith: () => assert.fail("private or dynamic content must not be intercepted"),
    });
  }
});
