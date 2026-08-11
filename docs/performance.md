# Storefront performance

## Automated Lighthouse budgets

Pull requests and pushes to `main` audit the production storefront through the complete Go, PostgreSQL, Redis, and Next.js stack. The performance job seeds a deterministic live drop, builds the standalone Next.js server, and audits these routes:

- archive: `/drops`;
- product: `/drops/dmsdy-ss25-001`.

The machine-readable thresholds live in [`lighthouse-budget.json`](../lighthouse-budget.json). The runner uses Lighthouse 13.4.1 with its default mobile profile and the Chromium revision pinned by Playwright. Node.js 22.19 or newer is required.

Each route is audited three times. Lighthouse's `computeMedianRun` selects the existing run closest to the median first contentful paint and time to interactive; it does not calculate a separate median for every metric. Performance, LCP, CLS, TBT, and transfer budgets are evaluated from that representative run. Accessibility, Best Practices, and SEO must score 100 in every run.

### Calibration baseline and guardrails

The guardrails were calibrated on 29 July 2026 from a local Windows production build with the seeded API available. The representative run used for calibration was:

| Route | Representative score | LCP | CLS | TBT | JavaScript | Images |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `/drops` | 92 | 2.946 s | 0 | 173 ms | 154.4 KiB | 1.1 KiB |
| `/drops/dmsdy-ss25-001` | 84 | 3.096 s | 0 | 417 ms | 208.3 KiB | 79.0 KiB |

The regression budgets deliberately include limited operating-system and CI headroom:

| Route | Minimum performance | Maximum LCP | Maximum CLS | Maximum TBT | Maximum JavaScript | Maximum images |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `/drops` | 90 | 3.2 s | 0.02 | 350 ms | 192 KiB | 32 KiB |
| `/drops/dmsdy-ss25-001` | 80 | 4.0 s | 0.02 | 600 ms | 240 KiB | 96 KiB |

The archive image ceiling is intentionally far below one product image. It guards the mobile breakpoint from downloading the desktop-only preview. The product ceiling is based on the real responsive hero image, not the earlier fallback page that transferred no product image.

Before Chrome starts, the runner verifies the catalog and product JSON through the Next.js same-origin proxy and confirms expected content in both rendered routes. A backend failure therefore cannot produce a false green audit of the lightweight fallback UI.

## Reports and failures

Run the same gate locally:

```bash
npm run test:performance
```

The command writes `lighthouse-reports/summary.json` plus HTML and JSON reports for every run. The directory is ignored by Git. CI uploads the reports and both server logs for 14 days even when a threshold fails.

The runner accepts these environment overrides:

| Variable | Purpose | Default |
| --- | --- | --- |
| `LIGHTHOUSE_BASE_URL` | Origin of an already running production web server | `http://127.0.0.1:3000` |
| `LIGHTHOUSE_BUDGET_CONFIG` | Budget file relative to the repository root | `lighthouse-budget.json` |
| `LIGHTHOUSE_REPORT_DIR` | Report directory inside the repository | `lighthouse-reports` |
| `CHROME_PATH` | Explicit Chrome or Chromium executable | Auto-detected |

## Local production setup

First start PostgreSQL and Redis, apply `migrations/migrate.sql`, load `seed_drops.sql`, and run the Go API on `127.0.0.1:8080` with the required secrets from `.env`.

Build and prepare the standalone web server on macOS or Linux:

```bash
API_ORIGIN=http://127.0.0.1:8080 npm run build
mkdir -p .next/standalone/.next
cp -R public .next/standalone/public
cp -R .next/static .next/standalone/.next/static
HOSTNAME=127.0.0.1 PORT=3000 node .next/standalone/server.js
```

PowerShell equivalent:

```powershell
$env:API_ORIGIN = "http://127.0.0.1:8080"
npm run build
New-Item -ItemType Directory -Force .next/standalone/.next | Out-Null
Copy-Item -Recurse -Force public .next/standalone/public
Copy-Item -Recurse -Force .next/static .next/standalone/.next/static
$env:HOSTNAME = "127.0.0.1"
$env:PORT = "3000"
node .next/standalone/server.js
```

In another terminal, run `npm run test:performance`. To match CI's browser revision, install Playwright Chromium and set `CHROME_PATH` to `chromium.executablePath()`.

## Updating budgets

Treat a budget change as a reviewed performance decision:

1. Measure the same production build and seeded state at least three times.
2. Inspect the representative report and every individual quality score.
3. Increase to five runs before changing a threshold because of unexplained variance.
4. Give timings and transfer sizes only enough headroom for repeatability.
5. Record intentional asset, framework, Lighthouse, or Chromium changes in the pull request.

Never calibrate image or transfer budgets from fallback content, a missing API, or a development server.

## Product image baseline

The versioned product sources were reduced from 2.62 MiB to 161.6 KiB, a 94% reduction. Files with a `.jpg` extension that actually contained transparent PNG data were converted to transparent AVIF at their native dimensions with quality 72 and 4:4:4 chroma sampling. Visual inspection confirmed that garment edges, hardware, texture, and transparency remain intact.

Next.js still generates responsive variants at request time. The archive and initial product image use high-priority eager loading with accurate viewport `sizes`; gallery thumbnails and non-initial slides remain lazy. Only the active full-size gallery image is mounted, reducing the initial full-size gallery layers from six to one. The archive mounts one full-size preview instead of two.

## GPU and motion budget

- Fullscreen duplicate image blurs were replaced by static gradients.
- Runtime SVG turbulence was replaced by lightweight CSS texture gradients.
- The ticker, spinners, and status pulses use CSS animations covered by the global reduced-motion rule.
- The ticker and CRT vignette are disabled on reduced-motion devices; the vignette is also removed on small screens.
- The critical-stock fullscreen glow is static instead of running an infinite opacity animation.
