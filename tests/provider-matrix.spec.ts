import { test, expect } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";
import { parse } from "csv-parse/sync";
import { XMLParser } from "fast-xml-parser";
import XLSX from "xlsx";

const BASE_CSV = (
  process.env.CSV_PATH || "./data/emerald_test_numbers.updated.csv"
).trim();
const USERNAME = (process.env.EMERALD_USERNAME || "").trim();
const PASSWORD = (process.env.EMERALD_PASSWORD || "").trim();
const BASIC_AUTH =
  (process.env.BASIC_AUTH || "false").trim().toLowerCase() === "true";

// default path to your uploaded file
const PRODUCT_CATALOG_PATH = (
  process.env.PRODUCT_CATALOG_PATH ||
  "./data/Emerald Product Catalogue v1.1 (1).xlsx"
).trim();

// Limit long runs if needed (e.g., set 10 while testing; remove/raise to run all)
const MAX_BUNDLES_PER_PROVIDER = Number(
  process.env.MAX_BUNDLES_PER_PROVIDER || Number.POSITIVE_INFINITY,
);

// Providers to include (Vodacom=100, MTN=101, Cell C=102, Telkom=103)
const TARGET_PROVIDERS = [100, 101, 102, 103];

// Helpers
function rowsFromCsv(pathLike: string) {
  const text = fs.readFileSync(pathLike, "utf-8");
  return parse(text, { columns: true, skip_empty_lines: true, trim: true });
}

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
  productCode: number;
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

  // Escape strings for XML
  const u = xmlEscape(USERNAME);
  const p = xmlEscape(PASSWORD);

  return `<?xml version="1.0" encoding="UTF-8"?>
<methodCall>
  <methodName>load_bundle</methodName>
  <params>
    <param><value><string>${u}</string></value></param>
    <param><value><string>${p}</string></value></param>
    <param><value><struct>
      <member><name>MSISDN</name><value><string>${xmlEscape(msisdn)}</string></value></member>
      <member><name>ProviderCode</name><value><int>${providerCode}</int></value></member>
      <member><name>Currency</name><value><int>710</int></value></member>
      <member><name>Amount</name><value><int>${amount}</int></value></member>
      <member><name>ProductCode</name><value><int>${productCode}</int></value></member>
      <member><name>Quantity</name><value><int>${quantity}</int></value></member>
      <member><name>Reference</name><value><string>${xmlEscape(reference)}</string></value></member>
      <member><name>ExtRef</name><value><string>${xmlEscape(extRef ?? "")}</string></value></member>
    </struct></value></param>
  </params>
</methodCall>`;
}

// Read datasets
const csvRows: Array<{
  msisdn: string;
  providerCode: string;
  amount: string;
  quantity: string;
  extRef?: string;
}> = rowsFromCsv(BASE_CSV);

// Map providerCode -> list of msisdns from CSV
const providerToMsisdns = new Map<number, string[]>();
for (const r of csvRows) {
  const pc = Number(r.providerCode);
  if (!providerToMsisdns.has(pc)) providerToMsisdns.set(pc, []);
  providerToMsisdns.get(pc)!.push(String(r.msisdn));
}

// Pick one random msisdn per provider
const providerRandomMsisdn = new Map<number, string>();
for (const pc of TARGET_PROVIDERS) {
  const list = providerToMsisdns.get(pc) || [];
  if (list.length === 0) {
    console.warn(`[warn] No MSISDNs found in CSV for provider ${pc}.`);
  } else {
    const idx = Math.floor(Math.random() * list.length);
    providerRandomMsisdn.set(pc, list[idx]);
  }
}

// Read Product Catalogue (Excel) → rows
// Using sheet “MNO Products - Final”; we’ll normalise header names
const wb = XLSX.readFile(PRODUCT_CATALOG_PATH);
const firstSheetName =
  wb.SheetNames.find((s) => s.toLowerCase().includes("mno products")) ||
  wb.SheetNames[0];
const sheet = wb.Sheets[firstSheetName];
const raw = XLSX.utils.sheet_to_json<any>(sheet, { defval: "" });

// Normalise headers and extract only what we need
type BundleRow = {
  providerName: string;
  providerCode: number;
  productCode: number;
  price: number;
  quantity: number;
  description: string;
};

function normaliseHeader(key: string) {
  return key.trim().toLowerCase().replace(/\s+/g, "_");
}

// Many catalogues have “Desription ” typo/trailing space; handle robustly.
const bundles: BundleRow[] = raw
  .map((r: any) => {
    const obj: Record<string, any> = {};
    for (const k of Object.keys(r)) obj[normaliseHeader(k)] = r[k];

    // header guesses
    const providerName = String(obj["provider"] ?? "");
    const providerCode = Number(
      obj["provider_code"] ?? obj["providercode"] ?? "",
    );
    const productCode = Number(obj["product_code"] ?? "");
    const price = Number(obj["price"] ?? obj["price_in_rands"] ?? 0); // NOTE: in your sheet "Price" is cents
    const quantity = Number(obj["quantity"] ?? "");
    const description = String(
      obj["desription"] ?? obj["description"] ?? obj["desription_"] ?? "",
    ).trim();

    return {
      providerName,
      providerCode,
      productCode,
      price,
      quantity,
      description,
    };
  })
  .filter(
    (b) =>
      TARGET_PROVIDERS.includes(b.providerCode) && b.productCode && b.quantity,
  );

// Group bundles by provider
const bundlesByProvider = new Map<number, BundleRow[]>();
for (const b of bundles) {
  if (!bundlesByProvider.has(b.providerCode))
    bundlesByProvider.set(b.providerCode, []);
  bundlesByProvider.get(b.providerCode)!.push(b);
}

// ───────────────────────────────────────────────────────────────────────────────
// Summary collector (one file per run)
const summaryRows: Array<{
  providerName: string;
  providerCode: number;
  msisdn: string;
  description: string;
  productCode: number;
  quantity: number;
  amount: number;
  status: number;
  statusCode?: number;
  responseDescription?: string;
}> = [];

function providerLabel(code: number) {
  switch (code) {
    case 100:
      return "Vodacom";
    case 101:
      return "MTN";
    case 102:
      return "Cell C";
    case 103:
      return "Telkom";
    default:
      return `Provider ${code}`;
  }
}

// ───────────────────────────────────────────────────────────────────────────────
// Generate tests per provider x bundle
for (const providerCode of TARGET_PROVIDERS) {
  const msisdn = providerRandomMsisdn.get(providerCode) || "";
  const list = (bundlesByProvider.get(providerCode) || []).slice(
    0,
    MAX_BUNDLES_PER_PROVIDER,
  );

  test.describe(`${providerLabel(providerCode)} (${providerCode}) – Matrix`, () => {
    for (const b of list) {
      // Title includes Description so you can see pass/fail at a glance
      test(`${providerLabel(providerCode)} – ${b.description} (prod:${b.productCode} qty:${b.quantity} amt:${b.price})`, async ({
        request,
      }) => {
        if (!USERNAME || !PASSWORD) {
          test.fail(true, "EMERALD_USERNAME/EMERALD_PASSWORD not set.");
        }
        if (!msisdn) {
          test.fail(
            true,
            `No MSISDN available in CSV for provider ${providerCode}.`,
          );
        }

        const reference = buildReference();
        const xml = buildXmlBody({
          msisdn,
          providerCode,
          amount: Number(b.price), // price in cents as per your sheet
          quantity: Number(b.quantity),
          productCode: Number(b.productCode),
          reference,
          extRef: `CAT_${b.productCode}_${b.quantity}_${b.price}`,
        });

        const headers: Record<string, string> = {
          Accept: "text/xml",
          "Content-Type": "text/xml; charset=UTF-8",
          Connection: "keep-alive",
        };
        if (BASIC_AUTH) {
          const basic = Buffer.from(`${USERNAME}:${PASSWORD}`).toString(
            "base64",
          );
          headers.Authorization = `Basic ${basic}`;
        }

        const res = await request.post("transaction", { headers, data: xml });
        expect(
          res.ok(),
          `HTTP ${res.status()} for provider ${providerCode}`,
        ).toBeTruthy();

        const bodyText = await res.text();
        await test
          .info()
          .attach(
            `response-${providerCode}-${b.productCode}-${b.quantity}.xml`,
            {
              body: Buffer.from(bodyText, "utf-8"),
              contentType: "text/xml",
            },
          );

        const parser = new XMLParser({
          ignoreAttributes: false,
          attributeNamePrefix: "",
        });
        const parsed = parser.parse(bodyText);

        // Success path
        let members =
          parsed?.methodResponse?.params?.param?.value?.struct?.member;
        if (!members && Array.isArray(parsed?.methodResponse?.params?.param)) {
          members =
            parsed.methodResponse.params.param[0]?.value?.struct?.member;
        }
        const faultMembers =
          parsed?.methodResponse?.fault?.value?.struct?.member;

        function membersToMap(m: any[]) {
          return m.reduce((acc: Record<string, any>, x: any) => {
            acc[x.name] = x.value;
            return acc;
          }, {});
        }

        if (faultMembers) {
          const fault = membersToMap(faultMembers);
          summaryRows.push({
            providerName: b.providerName || providerLabel(providerCode),
            providerCode,
            msisdn,
            description: b.description,
            productCode: b.productCode,
            quantity: b.quantity,
            amount: b.price,
            status: 0,
            statusCode: Number(fault.faultCode?.int ?? fault.faultCode),
            responseDescription: String(
              fault.faultString?.string ?? fault.faultString ?? "",
            ),
          });
          test.fail(true, `XML-RPC Fault: ${JSON.stringify(fault)}`);
          return;
        }

        if (!members) {
          summaryRows.push({
            providerName: b.providerName || providerLabel(providerCode),
            providerCode,
            msisdn,
            description: b.description,
            productCode: b.productCode,
            quantity: b.quantity,
            amount: b.price,
            status: -1,
            responseDescription: "Unexpected XML shape",
          });
          test.fail(true, "Unexpected XML shape");
          return;
        }

        const fields = membersToMap(members);
        const statusVal = Number(fields.Status?.int ?? fields.Status);
        const statusCodeVal = fields.StatusCode
          ? Number(fields.StatusCode.int ?? fields.StatusCode)
          : undefined;
        const description =
          fields.Description?.string ?? fields.Description ?? "";

        summaryRows.push({
          providerName: b.providerName || providerLabel(providerCode),
          providerCode,
          msisdn,
          description: b.description,
          productCode: b.productCode,
          quantity: b.quantity,
          amount: b.price,
          status: statusVal,
          statusCode: statusCodeVal,
          responseDescription: String(description),
        });

        expect(
          statusVal,
          `Expected success for ${b.description} but got ${statusVal} (code=${statusCodeVal}). Server: ${description}`,
        ).toBe(1);
      });
    }

    // One “after” test to emit a CSV/summary artifact per provider
    test.afterAll(async () => {
      const lines = [
        "providerName,providerCode,msisdn,bundleDescription,productCode,quantity,amount,status,statusCode,responseDescription",
        ...summaryRows
          .filter((r) => r.providerCode === providerCode)
          .map((r) =>
            [
              `"${r.providerName}"`,
              r.providerCode,
              r.msisdn,
              `"${(r.description || "").replace(/"/g, '""')}"`,
              r.productCode,
              r.quantity,
              r.amount,
              r.status,
              r.statusCode ?? "",
              `"${(r.responseDescription || "").replace(/"/g, '""')}"`,
            ].join(","),
          ),
      ];
      const out = lines.join("\n");
      await test.info().attach(`summary-${providerCode}.csv`, {
        body: Buffer.from(out, "utf-8"),
        contentType: "text/csv",
      });
    });
  });
}
