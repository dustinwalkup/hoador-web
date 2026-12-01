import { test, expect } from "@playwright/test";
import { login } from "../auth/helpers";
import { E2E_USER_ADMIN } from "../auth/constants";

/**
 * HOA-127 task 5.9: one report, from filing to resolution (test plan § 8).
 * V reports O's listing through the API (the website has no report button in
 * v1), an admin removes it in the queue, O sees the reason, and V blocking O
 * makes the website listing page not-found (Req 7.9).
 */

const VIEWER_EMAIL = "safety_viewer@e2e.test";
const OWNER_EMAIL = "safety_owner@e2e.test";
const REMOVAL_REASON = "Removed in E2E: this listing breaks the content rules.";

test.describe("Content safety: report to resolution", () => {
  test("report, admin removal, owner sees reason, block hides listing", async ({
    browser,
    request,
  }) => {
    test.setTimeout(90_000);

    const listingName = `[E2E] Safety listing ${Date.now()}`;

    // 1. Seed: V and O share a community (seed users); an approved listing for O.
    const seeded = await request.post("/api/test/create-listing", {
      data: { email: OWNER_EMAIL, name: listingName },
    });
    expect(seeded.status()).toBe(201);
    const { id: listingId } = (await seeded.json()) as { id: string };

    const viewerCtx = await browser.newContext();
    const adminCtx = await browser.newContext();
    const ownerCtx = await browser.newContext();

    try {
      // 2. V reports the listing through the API.
      const viewerPage = await viewerCtx.newPage();
      await login(viewerPage, VIEWER_EMAIL);
      const reportRes = await viewerCtx.request.post("/api/reports", {
        data: {
          targetType: "listing",
          targetId: listingId,
          reason: "dangerous_illegal",
        },
      });
      expect(reportRes.status(), await reportRes.text()).toBe(201);
      const { reportId } = (await reportRes.json()) as { reportId: string };

      // 3. Admin finds it in the queue, opens it and removes the content.
      const adminPage = await adminCtx.newPage();
      await login(adminPage, E2E_USER_ADMIN);
      await adminPage.goto("/admin/dashboard/reports");
      const row = adminPage.getByTestId("report-row").first();
      await expect(row).toBeVisible();
      await expect(row).toContainText(/\d+\s*(s|sec|m|min|h|hr|d)|just now/i);
      await row.click();
      await expect(adminPage).toHaveURL(
        new RegExp(`/admin/dashboard/reports/${reportId}$`),
      );

      await adminPage.getByRole("button", { name: "Resolve" }).click();
      await adminPage
        .getByRole("radio", { name: "Content removed", exact: true })
        .check();
      await adminPage.locator("#removal-reason").fill(REMOVAL_REASON);
      await adminPage.getByRole("button", { name: "Resolve report" }).click();
      await expect(
        adminPage.getByRole("button", { name: "Resolve report" }),
      ).toBeHidden();

      // 4. O sees the listing as needing changes, with the reason.
      const ownerPage = await ownerCtx.newPage();
      await login(ownerPage, OWNER_EMAIL);
      await ownerPage.goto(`/dashboard/listings/${listingId}/edit`);
      await expect(ownerPage.getByText("Revisions Requested")).toBeVisible();
      await expect(ownerPage.getByText(REMOVAL_REASON)).toBeVisible();

      // 5. V blocks O; O's listing page on the website is not-found. The
      // removed listing is already hidden from V, so assert the block on a
      // second listing that is still approved.
      const secondName = `${listingName} (still live)`;
      const second = await request.post("/api/test/create-listing", {
        data: { email: OWNER_EMAIL, name: secondName },
      });
      expect(second.status()).toBe(201);
      const { id: secondId, ownerId } = (await second.json()) as {
        id: string;
        ownerId: string;
      };

      await viewerPage.goto(`/dashboard/listings/${secondId}`);
      await expect(viewerPage.getByText(secondName).first()).toBeVisible();

      const blockRes = await viewerCtx.request.post("/api/blocks", {
        data: { userId: ownerId },
      });
      expect(blockRes.status(), await blockRes.text()).toBe(201);

      await viewerPage.goto(`/dashboard/listings/${secondId}`);
      await expect(viewerPage.getByText("Tool Not Found")).toBeVisible();
      await expect(viewerPage.getByText(secondName)).toHaveCount(0);
    } finally {
      await viewerCtx.close();
      await adminCtx.close();
      await ownerCtx.close();
    }
  });
});
