import { describe, it, expect, vi, afterEach } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm";
import { ContentReportDAL } from "../content-report.dal";
import { ConflictError, DALError } from "../errors";

vi.mock("@sentry/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/nextjs")>()),
  captureException: vi.fn(),
}));

class ProbeDAL extends ContentReportDAL {
  map(error: unknown): never {
    this.handleError(error, "ContentReportDAL.probe");
  }
}

/**
 * NFR 3: report notes, snapshots and admin notes are never logged or sent to
 * Sentry. drizzle's `DrizzleQueryError` repeats every bound value, so a failed
 * insert or claim would otherwise carry that text into both.
 */
describe("ContentReportDAL error redaction (NFR 3)", () => {
  const probe = new ProbeDAL();
  const PRIVATE_NOTE = "private-note-7f3a he keeps messaging my kids";
  const PRIVATE_SNAPSHOT = "private-snapshot-9c1e listing description";

  const failedInsert = (code: string) =>
    new DrizzleQueryError(
      'insert into "content_reports" ("note", "snapshot") values ($1, $2)',
      [PRIVATE_NOTE, JSON.stringify({ description: PRIVATE_SNAPSHOT })],
      Object.assign(new Error("driver failure"), { code }),
    );

  const everythingSent = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .flat()
      .map((arg) =>
        arg instanceof Error
          ? `${arg.message} ${JSON.stringify((arg as DrizzleQueryError).params ?? [])}`
          : JSON.stringify(arg),
      )
      .join("\n");

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("keeps bound values out of the console log and Sentry", () => {
    vi.stubEnv("NODE_ENV", "production");
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => probe.map(failedInsert("42P01"))).toThrow(DALError);

    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    const sent = `${everythingSent(consoleSpy)}\n${everythingSent(
      vi.mocked(Sentry.captureException),
    )}`;
    expect(sent).toContain("content_reports");
    expect(sent).not.toContain(PRIVATE_NOTE);
    expect(sent).not.toContain(PRIVATE_SNAPSHOT);
  });

  it("still maps the driver code on .cause", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => probe.map(failedInsert("23505"))).toThrow(ConflictError);
  });

  it("passes other errors through unchanged", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const conflict = new ConflictError("already resolved");
    expect(() => probe.map(conflict)).toThrow(conflict);
  });
});
