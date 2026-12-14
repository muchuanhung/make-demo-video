import assert from "node:assert/strict";
import test from "node:test";
import { retryAfter } from "./http.mjs";

test("429 要等多久：有 retryDelay 照它，沒有就 10、20、40 秒；其他錯誤不重試", () => {
  const body = { error: { code: 429, details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "17s" }] } };
  assert.equal(retryAfter(429, body, 0), 17);
  assert.equal(retryAfter(429, { error: { code: 429 } }, 0), 10);
  assert.equal(retryAfter(429, null, 2), 40);
  assert.equal(retryAfter(429, null, 3), null, "最多重試 3 次");
  assert.equal(retryAfter(400, null, 0), null);
  assert.equal(retryAfter(503, null, 0), 10, "伺服器忙也重試");
});
