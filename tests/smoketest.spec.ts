import { test, expect } from "@playwright/test";

test("preflight xml shape", async ({ request, baseURL }) => {
  const ping = `<methodCall>
    <methodName>system.listMethods</methodName>
    <params></params>
  </methodCall>`;
  const r = await request.post("transaction", {
    headers: { Accept: "text/xml" },
    data: ping,
  });
  const text = await r.text();
  console.log("[preflight]", text.slice(0, 500).replace(/\s+/g, " "));
  expect(r.status()).toBeGreaterThan(0);
});
