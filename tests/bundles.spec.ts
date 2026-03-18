import { test, expect } from "@playwright/test";
import * as fs from "node:fs";
import { Buffer } from "node:buffer";
import { parse } from "csv-parse/sync";
import { XMLParser } from "fast-xml-parser";
import { resolveProductCode } from "../src/catalog";

const CSV_PATH = (
  process.env.CSV_PATH || "./data/emerald_test_numbers.updated.csv"
).trim();
const USERNAME = (process.env.EMERALD_USERNAME || "").trim();
const PASSWORD = (process.env.EMERALD_PASSWORD || "").trim();
const BASIC_AUTH =
  (process.env.BASIC_AUTH || "false").trim().toLowerCase() === "true";

if (!USERNAME || !PASSWORD) {
  console.warn(
    "[warn] USERNAME/PASSWORD are not set in environment. Tests will likely fail to authenticate.",
  );
}

// Helpers
function xmlEscape(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildReference(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ts =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}_` +
    `${String(now.getMilliseconds()).padStart(3, "0")}`;
  return `Automated Bundle_${ts}`;
}

function buildXmlBody(params: {
  msisdn: string;
  providerCode: number;
  amount: number;
  quantity: number;
  productCode: number | null;
  reference: string;
  extRef?: string;
}) {
  const {
    msisdn,
    providerCode,
    amount,
    quantity,
    productCode,
    reference,
    extRef,
  } = params;
  const pc = productCode ?? 0;

  // Escape strings that go into XML
  const u = xmlEscape(USERNAME);
  const p = xmlEscape(PASSWORD);
  const m = xmlEscape(msisdn);
  const r = xmlEscape(reference);
  const e = xmlEscape(extRef ?? "");

  return `<?xml version="1.0" encoding="UTF-8"?>
<methodCall>
  <methodName>load_bundle</methodName>
  <params>
    <param><value><string>${u}</string></value></param>
    <param><value><string>${p}</string></value></param>
    <param><value><struct>
      <member><name>MSISDN</name><value><string>${m}</string></value></member>
      <member><name>ProviderCode</name><value><int>${providerCode}</int></value></member>
      <member><name>Currency</name><value><int>710</int></value></member>
      <member><name>Amount</name><value><int>${amount}</int></value></member>
      <member><name>ProductCode</name><value><int>${pc}</int></value></member>
      <member><name>Quantity</name><value><int>${quantity}</int></value></member>
      <member><name>Reference</name><value><string>${r}</string></value></member>
      <member><name>ExtRef</name><value><string>${e}</string></value></member>
    </struct></value></param>
  </params>
</methodCall>`;
}

function rowsFromCsv(path: string) {
  const text = fs.readFileSync(path, "utf-8");
  return parse(text, { columns: true, skip_empty_lines: true, trim: true });
}

// Load dataset once
const rows: Array<{
  msisdn: string;
  providerCode: string;
  amount: string;
  quantity: string;
  extRef?: string;
}> = rowsFromCsv(CSV_PATH);

// ───────────────────────────────────────────────────────────────────────────────

test.describe("Automate Bundles", () => {
  for (const [index, row] of rows.entries()) {
    const msisdn = String(row.msisdn);
    const providerCode = Number(row.providerCode);
    const amount = Number(row.amount);
    const quantity = Number(row.quantity);
    const extRef = row.extRef || "";

    test(`Row ${index + 1}: MSISDN ${msisdn} provider ${providerCode} amount ${amount} quantity ${quantity}`, async ({
      request,
    }) => {
      console.log("[creds-check]", {
        user: USERNAME ? `${USERNAME.slice(0, 3)}***` : "",
        passLen: PASSWORD.length,
      });
      const productCode = resolveProductCode(providerCode, amount, quantity);
      console.log("[catalogue-check]", {
        providerCode,
        amount,
        quantity,
        productCode,
      });
      if (productCode === null) {
        test.fail(
          true,
          `No product match for providerCode=${providerCode}, amount=${amount}, quantity=${quantity}`,
        );
      }

      const reference = buildReference();
      const xml = buildXmlBody({
        msisdn,
        providerCode,
        amount,
        quantity,
        productCode,
        reference,
        extRef,
      });
      const headers: Record<string, string> = {
        Accept: "text/xml",
        "Content-Type": "text/xml; charset=UTF-8",
        Connection: "keep-alive",
      };
      if (BASIC_AUTH) {
        headers.Authorization =
          "Basic " + Buffer.from(`${USERNAME}:${PASSWORD}`).toString("base64");
      }

      // Request
      const res = await request.post("transaction", { headers, data: xml });

      // Transport level
      expect(
        res.ok(),
        `HTTP ${res.status()} for MSISDN ${msisdn}`,
      ).toBeTruthy();
      const bodyText = await res.text();

      // Quick visibility in console
      console.log("[debug] status=", res.status(), "len=", bodyText.length);
      console.log("[debug] head=", bodyText.slice(0, 200).replace(/\s+/g, " "));

      // Attach raw response to the report
      await test.info().attach(`response-row-${index + 1}.xml`, {
        body: Buffer.from(bodyText, "utf-8"),
        contentType: "text/xml",
      });

      // XML parsing
      const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "",
        trimValues: false,
        parseTagValue: true,
      });
      const parsed = parser.parse(bodyText);

      function membersToMap(members: any[]): Record<string, any> {
        return members.reduce(
          (m, x) => {
            m[x.name] = x.value;
            return m;
          },
          {} as Record<string, any>,
        );
      }

      // Success path
      let members =
        parsed?.methodResponse?.params?.param?.value?.struct?.member;
      if (!members && Array.isArray(parsed?.methodResponse?.params?.param)) {
        members = parsed.methodResponse.params.param[0]?.value?.struct?.member;
      }

      // Fault path
      const faultMembers = parsed?.methodResponse?.fault?.value?.struct?.member;

      if (!members && !faultMembers) {
        throw new Error(
          `XML does not contain expected members. First 500 chars: ${bodyText.slice(0, 500)}`,
        );
      }

      if (faultMembers) {
        const fault = Array.isArray(faultMembers)
          ? membersToMap(faultMembers)
          : {};
        throw new Error(`XML-RPC Fault. Details: ${JSON.stringify(fault)}`);
      }

      const fields = Array.isArray(members) ? membersToMap(members) : {};
      expect(fields).toHaveProperty("Status");

      const statusVal = Number(fields.Status?.int ?? fields.Status);
      const statusCodeVal = fields.StatusCode
        ? Number(fields.StatusCode.int ?? fields.StatusCode)
        : undefined;
      const description =
        fields.Description?.string ?? fields.Description ?? "";

      if (statusVal !== 1) {
        console.error(
          "[failure]",
          JSON.stringify(
            {
              row: index + 1,
              msisdn,
              providerCode,
              productCode,
              amount,
              quantity,
              extRef,
              statusVal,
              statusCodeVal,
              description,
            },
            null,
            2,
          ),
        );
      }

      expect(
        statusVal,
        `Business Status expected 1 but got ${statusVal}. StatusCode=${statusCodeVal}; Description=${description}`,
      ).toBe(1);
    });
  }
});
