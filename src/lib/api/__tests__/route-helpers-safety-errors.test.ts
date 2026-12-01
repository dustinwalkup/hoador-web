import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleApiError } from "../route-helpers";
import { CannotBlockSelfError, MessagingUnavailableError } from "@/dal/errors";

/**
 * `handleApiError` for the blocking errors (HOA-127 task 2.3). Kept apart from
 * `route-helpers.test.ts` so parallel lanes don't edit one file. Both bodies
 * carry `code`, which mobile branches on (design § Error Handling).
 */

vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUserId: vi.fn(),
  getCurrentUser: vi.fn(),
  requireAuth: vi.fn(),
  getAuthenticatedUser: vi.fn(),
}));

vi.mock("@/features/auth/utils/guards", () => ({
  requireAdmin: vi.fn(),
}));

vi.mock("@sentry/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/nextjs")>()),
  captureException: vi.fn(),
}));

import * as Sentry from "@sentry/nextjs";

describe("handleApiError: blocking errors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives MessagingUnavailableError a 403 with its code and copy", async () => {
    const response = handleApiError(new MessagingUnavailableError());

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "You can't message this person.",
      code: "MESSAGING_UNAVAILABLE",
    });
  });

  it("gives CannotBlockSelfError a 400 with its code", async () => {
    const response = handleApiError(new CannotBlockSelfError());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "You can't block yourself.",
      code: "CANNOT_BLOCK_SELF",
    });
  });

  // Expected refusals, not incidents.
  it.each([
    ["MessagingUnavailableError", new MessagingUnavailableError()],
    ["CannotBlockSelfError", new CannotBlockSelfError()],
  ])("does not send %s to Sentry in production", (_name, error) => {
    vi.stubEnv("NODE_ENV", "production");

    handleApiError(error);

    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it("keeps the copy free of em dashes", () => {
    expect(new MessagingUnavailableError().message).not.toContain("—");
    expect(new CannotBlockSelfError().message).not.toContain("—");
  });
});
