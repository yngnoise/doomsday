import { expect, test } from "@playwright/test";

const galleryDropID = "dmsdy-ss25-001";

function liveDropID() {
  const value = process.env.E2E_LIVE_DROP_ID;
  if (!value) throw new Error("E2E_LIVE_DROP_ID was not initialized by global setup");
  return value;
}

test("custom pointer and product zoom update through compositor-friendly values", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`/drops/${liveDropID()}`);

  const photoArea = page.getByTestId("product-photo-area").filter({ visible: true });
  await expect(photoArea).toBeVisible();
  const bounds = await photoArea.boundingBox();
  expect(bounds).not.toBeNull();
  if (!bounds) return;

  await page.mouse.move(
    bounds.x + bounds.width * 0.75,
    bounds.y + bounds.height * 0.25,
  );

  const cursor = page.getByTestId("custom-cursor-crosshair");
  await expect(cursor).toBeVisible();
  // The first move can enable the progressively enhanced cursor before the
  // product viewer has attached its own pointer handler. Move once more after
  // hydration so the zoom assertion is deterministic.
  await page.mouse.move(
    bounds.x + bounds.width * 0.75,
    bounds.y + bounds.height * 0.25,
  );
  await expect.poll(() => photoArea.evaluate((element) =>
    element.style.getPropertyValue("--zoom-origin"),
  )).toMatch(/^7\d(?:\.\d+)?% 2\d(?:\.\d+)?%$/);
});

test("product gallery mounts one full-size image and gates continuous effects", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/drops/${galleryDropID}`);

  const photoArea = page.getByTestId("product-photo-area").filter({ visible: true });
  await expect(photoArea).toBeVisible();
  await expect(photoArea.locator('img[alt^="Product photo"]')).toHaveCount(1);
  await expect(photoArea.getByAltText("Product photo 1")).toBeVisible();

  await page.getByRole("button", { name: "Thumb 2" }).click();
  await expect(photoArea.locator('img[alt^="Product photo"]')).toHaveCount(1);
  await expect(photoArea.getByAltText("Product photo 2")).toBeVisible();
  await expect(photoArea.getByAltText("Product photo 1")).toHaveCount(0);

  const ticker = page.locator(".ticker-track");
  await expect(ticker).toBeVisible();
  expect(await ticker.evaluate(element => getComputedStyle(element).animationName)).toBe("none");
  expect(await page.locator(".crt-overlay").evaluate(element =>
    getComputedStyle(element, "::after").display,
  )).toBe("none");
});
