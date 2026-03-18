import { defineConfig } from "@playwright/test";
import * as dotenv from "dotenv";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// ── Robust .env loading (override OS vars like Windows USERNAME shadowing) ──
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, ".env"), override: true });

// Base URL (your XML-RPC endpoint)
const baseURL = process.env.BASE_URL || "https://10.8.9.12:7002/xmlrpc/";

// ── Ortoni report config (matches your other project’s style) ──
const ortoniReportConfig = {
  base64Image: true,
  title: "Emerald Bundles – API Matrix",
  showProject: true,
  filename: "OrtoniHtmlReport",
  authorName: "Lufuno Nelushi",
  preferredTheme: "dark",
  folderPath: "html-report",
  projectName: "Emerald Playwright – Bundles",
};

export default defineConfig({
  testDir: "./tests",

  // Your calls are API-only; keep timeouts/tuning reasonable for network IO
  timeout: 120_000,
  expect: { timeout: 20_000 },

  // Matrix runs produce business reports; keep a single worker for determinism
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,

  use: {
    baseURL,
    extraHTTPHeaders: { "Content-Type": "text/xml" },
    ignoreHTTPSErrors: true, // internal/self-signed TLS
    trace: "on-first-retry", // trace only when a retry happens
    screenshot: "off",
    video: "off",
  },

  // Reporters: console + HTML + Ortoni + Allure + JSON + JUnit
  reporter: [
    ["line"], // compact CLI
    ["list"], // verbose CLI
    ["html", { open: "never", outputFolder: "playwright-report" }],
    ["ortoni-report", ortoniReportConfig], // Ortoni HTML
    [
      "allure-playwright",
      {
        // Allure results
        detail: true,
        outputFolder: "allure-results",
        suiteTitle: true,
        categories: [
          { name: "Outdated tests", messageRegex: ".*FileNotFound.*" },
        ],
        environmentInfo: { framework: "playwright", type: "api" },
      },
    ],
    ["json", { outputFile: "reports/results.json" }], // for BI/ETL
    ["junit", { outputFile: "reports/results.xml" }], // CI parsing
  ],

  // Keep run artifacts in a stable folder (you already attach CSVs/XMLs)
  outputDir: "test-results",

  // Minimal “project” to match Ortoni’s ‘showProject’ = true
  projects: [
    {
      name: "api",
      use: {
        // no browser/device; bare APIRequestContext via test fixtures
      },
    },
  ],
});
