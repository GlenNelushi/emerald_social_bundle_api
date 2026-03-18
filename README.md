
# Emerald Playwright (TypeScript) – API Runner

This project converts your Postman collection into a Playwright TypeScript test suite that reads **test numbers from CSV** and calls the `transaction` endpoint using the same XML payload shape.

## Prerequisites
- Node.js 18+ (20 recommended)
- `git` (optional)

## Setup
```bash
cd emerald-playwright
cp .env.example .env
# Edit .env to set BASE_URL, USERNAME, PASSWORD
npm install
npm run prepare   # installs Playwright browsers/deps
```

Place your CSV in `./data/` (default file is `emerald_test_numbers.updated.csv`).
You can override the path through `CSV_PATH` in `.env`.

## Run tests
```bash
# headless
npm test

# with UI runner (filter/inspect retries, traces)
npm run test:ui
```

### CSV format
The suite expects a header row like:
```
msisdn,providerCode,amount,quantity,extRef
```

The provided sample is in `./data/emerald_test_numbers.updated.csv`.

### What the suite does
- Reads each row from the CSV and resolves **productCode** by looking up `{ providerCode, amount, quantity }` in the embedded catalogue derived from your Postman pre-request script.
- Builds the same XML body as Postman and posts to `BASE_URL + 'transaction'`.
- Asserts HTTP 200, validates an XML response is returned, and checks business `Status == 1`. When not `1`, it logs a structured failure payload with the row data.
- Runs serially (1 worker) to avoid rate-limiting.

### Configuration
- **BASE_URL** – e.g. `https://<host>/<path>/`
- **USERNAME, PASSWORD** – credentials injected into the XML
- **CSV_PATH** – path to CSV with test rows

### Notes
- Do **not** commit your real `.env` secrets to source control.
- If a `{ providerCode, amount, quantity }` triple is not in the catalogue, the test is marked failed with a clear message. Update `src/catalog.ts` if your catalogue changes.

### VS Code
Optional debug config (UI runner is usually enough). You can create `.vscode/launch.json` and run Playwright Test.
