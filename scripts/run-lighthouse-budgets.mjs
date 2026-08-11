import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import process from "node:process";

import * as chromeLauncher from "chrome-launcher";
import lighthouse from "lighthouse";
import { computeMedianRun } from "lighthouse/core/lib/median-run.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configPath = path.resolve(
  projectRoot,
  process.env.LIGHTHOUSE_BUDGET_CONFIG ?? "lighthouse-budget.json",
);
const reportDirectory = path.resolve(
  projectRoot,
  process.env.LIGHTHOUSE_REPORT_DIR ?? "lighthouse-reports",
);
const requiredCategories = ["performance", "accessibility", "best-practices", "seo"];
const requiredAudits = [
  "largest-contentful-paint",
  "cumulative-layout-shift",
  "total-blocking-time",
];
const requiredResources = ["script", "image"];
const perRunCategories = requiredCategories.filter((category) => category !== "performance");

function assertFiniteNumber(value, label, { minimum = 0, maximum = Infinity } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be a number between ${minimum} and ${maximum}`);
  }
}

function validateConfig(config) {
  if (config.schemaVersion !== 1) throw new Error("Unsupported Lighthouse budget schema version");
  if (!Number.isInteger(config.numberOfRuns) || config.numberOfRuns < 3) {
    throw new Error("numberOfRuns must be an integer of at least 3");
  }
  if (!Array.isArray(config.routes) || config.routes.length === 0) {
    throw new Error("At least one Lighthouse route is required");
  }
  if (
    typeof config.preflight?.catalogPath !== "string"
    || !config.preflight.catalogPath.startsWith("/")
    || typeof config.preflight?.productPath !== "string"
    || !config.preflight.productPath.startsWith("/")
    || typeof config.preflight?.expectedDropId !== "string"
    || config.preflight.expectedDropId.length === 0
  ) {
    throw new Error("A seeded catalog preflight configuration is required");
  }

  const routeNames = new Set();
  for (const route of config.routes) {
    if (!/^[a-z0-9-]+$/.test(route.name ?? "")) {
      throw new Error(`Invalid route name: ${route.name}`);
    }
    if (routeNames.has(route.name)) throw new Error(`Duplicate route name: ${route.name}`);
    routeNames.add(route.name);
    if (typeof route.path !== "string" || !route.path.startsWith("/")) {
      throw new Error(`${route.name}.path must start with /`);
    }
    if (typeof route.expectedText !== "string" || route.expectedText.length === 0) {
      throw new Error(`${route.name}.expectedText is required`);
    }

    for (const category of requiredCategories) {
      if (!(category in (route.budgets?.categories ?? {}))) {
        throw new Error(`${route.name}.categories.${category} is required`);
      }
    }
    for (const audit of requiredAudits) {
      if (!(audit in (route.budgets?.audits ?? {}))) {
        throw new Error(`${route.name}.audits.${audit} is required`);
      }
    }
    for (const resourceType of requiredResources) {
      if (!(resourceType in (route.budgets?.resources ?? {}))) {
        throw new Error(`${route.name}.resources.${resourceType} is required`);
      }
    }

    for (const [category, minimumScore] of Object.entries(route.budgets?.categories ?? {})) {
      assertFiniteNumber(minimumScore, `${route.name}.categories.${category}`, {
        minimum: 0,
        maximum: 1,
      });
    }
    for (const [audit, maximumValue] of Object.entries(route.budgets?.audits ?? {})) {
      assertFiniteNumber(maximumValue, `${route.name}.audits.${audit}`);
    }
    for (const [resourceType, maximumBytes] of Object.entries(route.budgets?.resources ?? {})) {
      assertFiniteNumber(maximumBytes, `${route.name}.resources.${resourceType}`);
    }
  }
}

function resourceTransferSize(lhr, resourceType) {
  const items = lhr.audits["resource-summary"]?.details?.items;
  if (!Array.isArray(items)) return null;
  const item = items.find((candidate) => candidate.resourceType === resourceType);
  return typeof item?.transferSize === "number" ? item.transferSize : null;
}

function extractMetrics(lhr, route) {
  const categories = Object.fromEntries(
    Object.keys(route.budgets.categories).map((category) => [
      category,
      lhr.categories[category]?.score ?? null,
    ]),
  );
  const audits = Object.fromEntries(
    Object.keys(route.budgets.audits).map((audit) => [
      audit,
      lhr.audits[audit]?.numericValue ?? null,
    ]),
  );
  const resources = Object.fromEntries(
    Object.keys(route.budgets.resources).map((resourceType) => [
      resourceType,
      resourceTransferSize(lhr, resourceType),
    ]),
  );
  return { categories, audits, resources };
}

function evaluateBudgets(route, metrics, { categories = Object.keys(route.budgets.categories) } = {}) {
  const checks = [];
  for (const category of categories) {
    const minimumScore = route.budgets.categories[category];
    checks.push({
      metric: `categories.${category}`,
      actual: metrics.categories[category],
      limit: minimumScore,
      comparison: "minimum",
      passed: typeof metrics.categories[category] === "number"
        && metrics.categories[category] >= minimumScore,
    });
  }
  for (const [audit, maximumValue] of Object.entries(route.budgets.audits)) {
    checks.push({
      metric: `audits.${audit}`,
      actual: metrics.audits[audit],
      limit: maximumValue,
      comparison: "maximum",
      passed: typeof metrics.audits[audit] === "number"
        && metrics.audits[audit] <= maximumValue,
    });
  }
  for (const [resourceType, maximumBytes] of Object.entries(route.budgets.resources)) {
    checks.push({
      metric: `resources.${resourceType}`,
      actual: metrics.resources[resourceType],
      limit: maximumBytes,
      comparison: "maximum",
      passed: typeof metrics.resources[resourceType] === "number"
        && metrics.resources[resourceType] <= maximumBytes,
    });
  }
  return checks;
}

function formatMetric(metric, value) {
  if (typeof value !== "number") return "missing";
  if (metric.startsWith("categories.")) return value.toFixed(2);
  if (metric === "audits.cumulative-layout-shift") return value.toFixed(3);
  if (metric.startsWith("resources.")) return `${(value / 1024).toFixed(1)} KiB`;
  return `${Math.round(value)} ms`;
}

function printRun(routeName, runNumber, metrics) {
  const values = [
    `performance=${formatMetric("categories.performance", metrics.categories.performance)}`,
    `accessibility=${formatMetric("categories.accessibility", metrics.categories.accessibility)}`,
    `best-practices=${formatMetric("categories.best-practices", metrics.categories["best-practices"])}`,
    `seo=${formatMetric("categories.seo", metrics.categories.seo)}`,
    `LCP=${formatMetric("audits.largest-contentful-paint", metrics.audits["largest-contentful-paint"])}`,
    `CLS=${formatMetric("audits.cumulative-layout-shift", metrics.audits["cumulative-layout-shift"])}`,
    `TBT=${formatMetric("audits.total-blocking-time", metrics.audits["total-blocking-time"])}`,
    `script=${formatMetric("resources.script", metrics.resources.script)}`,
    `image=${formatMetric("resources.image", metrics.resources.image)}`,
  ];
  console.log(`[${routeName}] run ${runNumber}: ${values.join(", ")}`);
}

async function verifyRoute(url, expectedText) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  const body = await response.text();
  if (!body.includes(expectedText)) {
    throw new Error(`${url} did not contain the expected seeded content: ${expectedText}`);
  }
}

async function fetchJSON(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

async function verifySeededCatalog(baseUrl, preflight) {
  const catalogUrl = new URL(preflight.catalogPath, baseUrl).href;
  const productUrl = new URL(preflight.productPath, baseUrl).href;
  const [catalog, product] = await Promise.all([
    fetchJSON(catalogUrl),
    fetchJSON(productUrl),
  ]);

  if (
    !Array.isArray(catalog)
    || !catalog.some((drop) => drop?.id === preflight.expectedDropId)
  ) {
    throw new Error(`${catalogUrl} did not contain seeded drop ${preflight.expectedDropId}`);
  }
  if (product?.id !== preflight.expectedDropId) {
    throw new Error(`${productUrl} did not return seeded drop ${preflight.expectedDropId}`);
  }
}

const config = JSON.parse(await readFile(configPath, "utf8"));
validateConfig(config);
const baseUrl = new URL(process.env.LIGHTHOUSE_BASE_URL ?? config.baseUrl);
const relativeReportDirectory = path.relative(projectRoot, reportDirectory);
if (
  relativeReportDirectory === ""
  || relativeReportDirectory === ".."
  || relativeReportDirectory.startsWith(`..${path.sep}`)
  || path.isAbsolute(relativeReportDirectory)
) {
  throw new Error("LIGHTHOUSE_REPORT_DIR must resolve to a directory inside the project");
}

await rm(reportDirectory, { recursive: true, force: true });
await mkdir(reportDirectory, { recursive: true });

const routeSummaries = [];
let fatalError = null;
const warnings = [];
let chrome = null;
try {
  await verifySeededCatalog(baseUrl, config.preflight);
  for (const route of config.routes) {
    await verifyRoute(new URL(route.path, baseUrl).href, route.expectedText);
  }

  chrome = await chromeLauncher.launch({
    chromeFlags: ["--headless=new", "--no-sandbox", "--disable-dev-shm-usage"],
  });

  for (const route of config.routes) {
    const url = new URL(route.path, baseUrl).href;
    const lhrs = [];
    const runs = [];

    for (let runIndex = 0; runIndex < config.numberOfRuns; runIndex += 1) {
      console.log(`[${route.name}] Lighthouse run ${runIndex + 1}/${config.numberOfRuns}: ${url}`);
      const result = await lighthouse(url, {
        port: chrome.port,
        output: "html",
        logLevel: "error",
        onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
        locale: "en-US",
        maxWaitForLoad: 60_000,
        disableFullPageScreenshot: true,
      });
      if (!result) throw new Error(`Lighthouse returned no result for ${url}`);

      const stem = `${route.name}-run-${runIndex + 1}`;
      if (typeof result.report !== "string") {
        throw new Error(`Lighthouse returned an unexpected report format for ${url}`);
      }
      await writeFile(
        path.join(reportDirectory, `${stem}.report.html`),
        result.report,
        "utf8",
      );
      await writeFile(
        path.join(reportDirectory, `${stem}.report.json`),
        JSON.stringify(result.lhr, null, 2),
        "utf8",
      );
      if (result.lhr.runtimeError) {
        throw new Error(
          `Lighthouse runtime error for ${url}: `
          + `${result.lhr.runtimeError.code} ${result.lhr.runtimeError.message}`,
        );
      }

      lhrs.push(result.lhr);
      const metrics = extractMetrics(result.lhr, route);
      const qualityChecks = evaluateBudgets(route, metrics, { categories: perRunCategories })
        .filter((check) => check.metric.startsWith("categories."));
      runs.push({
        run: runIndex + 1,
        metrics,
        qualityChecks,
        qualityPassed: qualityChecks.every((check) => check.passed),
      });
      printRun(route.name, runIndex + 1, metrics);
    }

    const representative = computeMedianRun(lhrs);
    const representativeRun = lhrs.indexOf(representative) + 1;
    const metrics = extractMetrics(representative, route);
    const checks = evaluateBudgets(route, metrics);
    const passed = checks.every((check) => check.passed)
      && runs.every((run) => run.qualityPassed);

    console.log(`[${route.name}] representative run: ${representativeRun}/${config.numberOfRuns}`);
    for (const run of runs.filter((candidate) => !candidate.qualityPassed)) {
      for (const check of run.qualityChecks.filter((candidate) => !candidate.passed)) {
        console.log(
          `  FAIL run ${run.run} ${check.metric}: `
          + `${formatMetric(check.metric, check.actual)} < `
          + formatMetric(check.metric, check.limit),
        );
      }
    }
    for (const check of checks) {
      const operator = check.comparison === "minimum" ? ">=" : "<=";
      console.log(
        `  ${check.passed ? "PASS" : "FAIL"} ${check.metric}: `
        + `${formatMetric(check.metric, check.actual)} ${operator} `
        + formatMetric(check.metric, check.limit),
      );
    }

    routeSummaries.push({
      name: route.name,
      path: route.path,
      url,
      representativeRun,
      lighthouseVersion: representative.lighthouseVersion,
      runs,
      metrics,
      budgets: route.budgets,
      checks,
      passed,
    });
  }
} catch (error) {
  fatalError = error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack }
    : { name: "Error", message: String(error) };
  console.error(fatalError.message);
} finally {
  if (chrome) {
    try {
      await chrome.kill();
    } catch (error) {
      const warning = error instanceof Error ? error.message : String(error);
      warnings.push(`Chrome cleanup: ${warning}`);
      console.warn(`Chrome cleanup warning: ${warning}`);
    }
  }
}

const summary = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  configPath: path.relative(projectRoot, configPath),
  numberOfRuns: config.numberOfRuns,
  routes: routeSummaries,
  error: fatalError,
  warnings,
  passed: !fatalError
    && routeSummaries.length === config.routes.length
    && routeSummaries.every((route) => route.passed),
};
await writeFile(
  path.join(reportDirectory, "summary.json"),
  JSON.stringify(summary, null, 2),
  "utf8",
);

if (!summary.passed) {
  console.error(`Lighthouse budgets failed. Reports: ${reportDirectory}`);
  process.exitCode = 1;
} else {
  console.log(`Lighthouse budgets passed. Reports: ${reportDirectory}`);
}
