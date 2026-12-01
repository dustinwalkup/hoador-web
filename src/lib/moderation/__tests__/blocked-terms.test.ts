import { describe, it, expect } from "vitest";
import {
  BLOCKED_TERMS,
  SENTINEL_BLOCKED_TERM,
  findBlockedTerm,
  assertAllowedText,
} from "../blocked-terms";
import { ContentNotAllowedError, ValidationError } from "@/dal/errors";
import { handleApiError } from "@/lib/api/route-helpers";

describe("findBlockedTerm", () => {
  it("includes the harmless sentinel in the list", () => {
    expect(BLOCKED_TERMS).toContain("hoadorblockedtermtest");
    expect(SENTINEL_BLOCKED_TERM).toBe("hoadorblockedtermtest");
  });

  it("matches the sentinel", () => {
    expect(findBlockedTerm("this has hoadorblockedtermtest in it")).toBe(
      "hoadorblockedtermtest",
    );
  });

  it("folds case", () => {
    expect(findBlockedTerm("HoadorBlockedTermTest")).toBe(
      "hoadorblockedtermtest",
    );
  });

  it("matches across punctuation boundaries", () => {
    expect(findBlockedTerm("(hoadorblockedtermtest)")).not.toBeNull();
    expect(findBlockedTerm("wow,hoadorblockedtermtest!")).not.toBeNull();
    expect(findBlockedTerm("a-hoadorblockedtermtest-b")).not.toBeNull();
  });

  it("normalizes with NFKC (full-width letters)", () => {
    expect(
      findBlockedTerm("ｈｏａｄｏｒｂｌｏｃｋｅｄｔｅｒｍｔｅｓｔ"),
    ).not.toBeNull();
  });

  it("does not match when embedded in a longer word", () => {
    expect(findBlockedTerm("xhoadorblockedtermtestx")).toBeNull();
  });

  it("returns null for empty text", () => {
    expect(findBlockedTerm("")).toBeNull();
  });

  it.each([
    "stopcock",
    "drill bit",
    "nailed it",
    "screw",
    "screwdriver",
    "hoe",
    "cocktail",
    "Scunthorpe",
    "assassin",
    "therapist",
    "button",
    "Dickens novel",
    "class assignment",
    "grape",
    "peacock",
    "cockpit",
    "Essex",
    "Sussex",
    "Middlesex",
    "analysis",
    "bass guitar",
    "shiitake mushrooms",
    "Hancock",
    "Cumberland",
    "pass the butter",
    "titmouse",
    "Wilcox",
    "hello",
    "Looking for a plumber to fix a leaking stopcock",
    "Lawn mower, barely used, 5 hp",
    "Garden hoe and rake set",
    "Anyone have Spic and Span I can borrow?",
    "There's a chink in the fence by the gate",
  ])("lets everyday phrase %s through", (phrase) => {
    expect(findBlockedTerm(phrase)).toBeNull();
  });
});

describe("assertAllowedText", () => {
  it("passes clean text and ignores null and undefined", () => {
    expect(() =>
      assertAllowedText({ title: "Need a ladder", description: undefined }),
    ).not.toThrow();
    expect(() => assertAllowedText({ bio: null })).not.toThrow();
  });

  it("throws ContentNotAllowedError naming the field", () => {
    try {
      assertAllowedText({
        title: "fine",
        description: "hoadorblockedtermtest",
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ContentNotAllowedError);
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ContentNotAllowedError).field).toBe("description");
      expect((e as ContentNotAllowedError).code).toBe("CONTENT_NOT_ALLOWED");
      expect((e as Error).message).not.toMatch(/[–—]/);
    }
  });
});

describe("handleApiError with ContentNotAllowedError", () => {
  it("returns 400 with code and details.field", async () => {
    const res = handleApiError(new ContentNotAllowedError("bio"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("CONTENT_NOT_ALLOWED");
    expect(body.details).toEqual({ field: "bio" });
    // Req 9.2 copy, verbatim: the app shows it under the field.
    expect(body.error).toBe(
      "Please reword this. It contains language that isn't allowed on Hoador.",
    );
  });
});
