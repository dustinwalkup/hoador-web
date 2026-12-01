import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import Stripe from "stripe";
import { SESSION_EXPIRED_MESSAGE } from "@/features/auth/constants";
import {
  getCurrentUserId,
  requireAuth,
  getCurrentUser,
  getAuthenticatedUser,
} from "@/features/auth/utils/session";
import { requireAdmin } from "@/features/auth/utils/guards";
import { getClientIP, getUserAgent } from "@/lib/utils/request-context";
import { getRequestContext } from "@/lib/logger";
import { stripeErrorResponseMessage } from "@/services/stripe/payment-error-message";
import {
  DALError,
  NotFoundError,
  ValidationError,
  ContentNotAllowedError,
  ConflictError,
  ServiceBookingPaymentFailedError,
  ConversationArchivedError,
  NeedLimitReachedError,
  RateLimitedError,
  SubscriptionLimitReachedError,
  CannotMessageSelfError,
  RentalRequestNotPendingError,
  RentalDatesUnavailableError,
  CounterpartyUnavailableError,
  BookingStartPassedError,
  ServiceNotYetDueError,
  VisibilityPrimaryLockedError,
  isListingEligibilityError,
  MessagingUnavailableError,
  CannotBlockSelfError,
  CannotReportOwnContentError,
  ReportAlreadyResolvedError,
} from "@/dal/errors";
import { PaymentSetupRequiredError } from "@/features/payments/lib/errors";
import { AccountDeletionBlockedError } from "@/features/users/lib/account-deletion-errors";
import { ListingDeletionBlockedError } from "@/features/listings/lib/listing-deletion-errors";
import { isDisputeError } from "@/features/disputes/lib/dispute-errors";
import { setSentryUser } from "@/lib/sentry/user-context";

/**
 * Error class for unauthorized access at the API layer
 * This is NOT a DAL error - it's used for auth failures in API routes
 */
export class UnauthorizedError extends Error {
  public code = "UNAUTHORIZED";
  public statusCode = 401;

  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/**
 * Handle API errors consistently
 * Maps DAL errors to appropriate HTTP status codes and user-friendly messages
 */
export function handleApiError(
  error: unknown,
): NextResponse<{ error: string; details?: unknown }> {
  console.error("API error:", error);

  // Set user context for Sentry from the already-resolved ALS slot.
  // withRequestLogging populates this via getCurrentUser on first access, so
  // error paths don't kick off a second auth chain just to tag the error.
  const ctxUser = getRequestContext()?.user;
  if (ctxUser) {
    setSentryUser(ctxUser as Parameters<typeof setSentryUser>[0]);
  }

  // Only capture unexpected errors (500+) in production
  const shouldCaptureError =
    process.env.NODE_ENV === "production" &&
    !(error instanceof UnauthorizedError) &&
    !(error instanceof NotFoundError) &&
    !(error instanceof ValidationError) &&
    !(error instanceof ConflictError) &&
    !(error instanceof ConversationArchivedError) &&
    !(error instanceof ServiceNotYetDueError) &&
    !(error instanceof RentalRequestNotPendingError) &&
    !(error instanceof RentalDatesUnavailableError) &&
    !(error instanceof CounterpartyUnavailableError) &&
    !(error instanceof BookingStartPassedError) &&
    !(error instanceof CannotMessageSelfError) &&
    !(error instanceof VisibilityPrimaryLockedError) &&
    !(error instanceof NeedLimitReachedError) &&
    !(error instanceof RateLimitedError) &&
    !(error instanceof SubscriptionLimitReachedError) &&
    !(error instanceof PaymentSetupRequiredError) &&
    !(error instanceof AccountDeletionBlockedError) &&
    !(error instanceof ListingDeletionBlockedError) &&
    // A declined card is an expected user outcome, not an incident — the
    // curated message below is what the user needs; Sentry doesn't (ARCH-05).
    !(error instanceof Stripe.errors.StripeCardError) &&
    // A refused filing — window closed, rate limit hit, dispute already open —
    // is an expected user outcome, not an incident (P-E13-3).
    !isDisputeError(error) &&
    // A listing that failed an eligibility (re-)check is an expected refusal (BIZ-08).
    !isListingEligibilityError(error) &&
    // Blocking refusals are expected user outcomes (HOA-127).
    !(error instanceof MessagingUnavailableError) &&
    !(error instanceof CannotBlockSelfError) &&
    // A refused report (own content) is an expected outcome (HOA-127).
    !(error instanceof CannotReportOwnContentError) &&
    // So is an admin losing a resolve race to another admin (HOA-127).
    !(error instanceof ReportAlreadyResolvedError);

  if (shouldCaptureError) {
    const ctx = getRequestContext();
    Sentry.captureException(error, {
      tags: {
        error_type: error instanceof DALError ? "dal_error" : "api_error",
        ...(ctx?.requestId && { requestId: ctx.requestId }),
        ...(ctx?.userId != null && { userId: String(ctx.userId) }),
        ...(ctx?.route && { route: ctx.route }),
        ...(process.env.NODE_ENV && {
          environment: process.env.NODE_ENV,
        }),
      },
    });
  }

  // Handle DAL errors with specific status codes
  if (error instanceof UnauthorizedError) {
    return NextResponse.json(
      { error: error.message || "Unauthorized" },
      { status: 401 },
    );
  }

  if (error instanceof NotFoundError) {
    return NextResponse.json(
      { error: error.message || "Resource not found" },
      { status: 404 },
    );
  }

  // Before the generic ValidationError branch so `code` survives.
  if (error instanceof ContentNotAllowedError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        details: { field: error.field },
      },
      { status: 400 },
    );
  }

  if (error instanceof ValidationError) {
    return NextResponse.json(
      {
        error: error.message || "Validation failed",
        details: error.field ? { field: error.field } : undefined,
      },
      { status: 400 },
    );
  }

  // Before the generic ConflictError/DALError branches so the machine-readable
  // `code` survives — mobile branches on it to offer "unarchive to reply"
  // rather than parsing the message (its rule #8).
  if (error instanceof ConversationArchivedError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof CannotMessageSelfError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  // Content safety (HOA-127): before the generic DALError branch so `code`
  // survives. Mobile branches on MESSAGING_UNAVAILABLE to restore the draft.
  if (
    error instanceof MessagingUnavailableError ||
    error instanceof CannotBlockSelfError
  ) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  // Content safety, filing a report (HOA-127): keeps CANNOT_REPORT_OWN_CONTENT.
  // REPORT_LIMIT_REACHED is a RateLimitedError and keeps its code below.
  if (error instanceof CannotReportOwnContentError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  // Content safety, resolving a report (HOA-127): keeps REPORT_ALREADY_RESOLVED,
  // on which the admin UI refetches.
  if (error instanceof ReportAlreadyResolvedError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof VisibilityPrimaryLockedError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof RentalRequestNotPendingError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof RentalDatesUnavailableError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof CounterpartyUnavailableError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof BookingStartPassedError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof ServiceNotYetDueError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof NeedLimitReachedError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  // ARCH-07: durable per-key limits. `Retry-After` so a client can back off
  // for the actual remaining window rather than guess.
  if (error instanceof RateLimitedError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      {
        status: error.statusCode,
        headers: { "Retry-After": String(error.retryAfterSeconds) },
      },
    );
  }

  if (error instanceof SubscriptionLimitReachedError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  if (error instanceof ConflictError) {
    return NextResponse.json(
      { error: error.message || "Conflict" },
      { status: 409 },
    );
  }

  if (error instanceof ServiceBookingPaymentFailedError) {
    return NextResponse.json(
      {
        error: error.message || "Payment failed",
        // The class has carried this code since it was written and the body
        // dropped it, so the only machine-readable signal was `paymentFailed`.
        // Mobile derives `ApiError.code` from the `error` field when it is
        // SCREAMING_SNAKE_CASE, which a human message never is — leaving the
        // app to branch on prose, which its rule #8 forbids (mobile P-E9-6).
        // `error` keeps the message so existing surfaces still render it.
        code: error.code,
        paymentFailed: true,
      },
      { status: 400 },
    );
  }

  if (error instanceof PaymentSetupRequiredError) {
    return NextResponse.json(
      {
        error: error.code,
        onboardingStatus: error.details.onboardingStatus,
        ...(error.details.missingCapabilities && {
          missingCapabilities: error.details.missingCapabilities,
        }),
        ...(error.details.reason && { reason: error.details.reason }),
      },
      { status: error.statusCode },
    );
  }

  if (error instanceof AccountDeletionBlockedError) {
    return NextResponse.json(
      { error: error.code, blockers: error.details.blockers },
      { status: error.statusCode },
    );
  }

  // These are standalone `Error`s, not `DALError`s, so no earlier branch claims
  // them — which is the point: `DISPUTE_ALREADY_EXISTS` used to be thrown as a
  // `ConflictError` and lost its payload to the generic 409 branch above.
  // `DISPUTE_ALREADY_EXISTS` carries the `disputeId`
  // Req 19.1.3 needs to route to, and `DISPUTE_RATE_LIMITED` the counts Req
  // 19.1.4 asks to be shown (P-E13-3). `error` stays the human message so the
  // web hooks, which throw `new Error(body.error)`, keep rendering prose.
  if (isDisputeError(error)) {
    return NextResponse.json(
      { error: error.message, code: error.code, ...error.details },
      { status: error.statusCode },
    );
  }

  // Standalone `Error`s like the dispute family above: the same `code` a quote
  // endpoint returns as a blocker, re-raised at create/approve/accept (BIZ-08).
  if (isListingEligibilityError(error)) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.statusCode },
    );
  }

  // Same body shape as the account-deletion blocker above, deliberately: a
  // client that already renders one blocker list renders this one unchanged.
  if (error instanceof ListingDeletionBlockedError) {
    return NextResponse.json(
      { error: error.code, blockers: error.details.blockers },
      { status: error.statusCode },
    );
  }

  if (error instanceof DALError) {
    return NextResponse.json(
      { error: error.message || "An error occurred" },
      { status: error.statusCode || 500 },
    );
  }

  // ARCH-05: raw Stripe SDK errors (attach/set-default payment method, and
  // any future direct-to-Stripe route that funnels its error here) can
  // otherwise carry request/account detail in `.message`. Curated mapping
  // already exists and is used elsewhere (rental-payments.ts) — reuse it.
  if (error instanceof Stripe.errors.StripeError) {
    const ctx = getRequestContext();
    return NextResponse.json(
      {
        error: stripeErrorResponseMessage(error),
        // Same as the generic 500 below: support can find the logged error.
        ...(ctx?.requestId && { requestId: ctx.requestId }),
      },
      { status: 500 },
    );
  }

  // Handle standard Error objects
  if (error instanceof Error) {
    // Check for common error patterns
    if (error.message.includes("not found")) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }

    if (
      error.message.includes("Unauthorized") ||
      error.message.includes("Authentication")
    ) {
      return NextResponse.json({ error: error.message }, { status: 401 });
    }

    // Unclassified 500: could be a raw driver error from a route that
    // queries `db` directly (availability route's `db.insert`) or an
    // unwrapped Stripe error — both can carry SQL, params or account detail
    // in `.message` (SEC-16). Already logged above; never in the body.
    const ctx = getRequestContext();
    return NextResponse.json(
      {
        error: "An unexpected error occurred",
        ...(ctx?.requestId && { requestId: ctx.requestId }),
      },
      { status: 500 },
    );
  }

  // Fallback for unknown errors
  return NextResponse.json(
    { error: "An unexpected error occurred" },
    { status: 500 },
  );
}

/**
 * Capture a non-critical error in Sentry without failing the request.
 * Use for fire-and-forget side effects (notifications, emails, PDF generation, etc.)
 * where the primary operation succeeded but a secondary action failed.
 */
export function captureNonCriticalError(
  error: unknown,
  context: { route: string; action: string },
): void {
  console.error(`[${context.route}] ${context.action}:`, error);
  const reqCtx = getRequestContext();
  Sentry.captureException(error, {
    level: "warning",
    tags: {
      error_type: "non_critical",
      route: context.route,
      action: context.action,
      ...(reqCtx?.requestId && { requestId: reqCtx.requestId }),
      ...(reqCtx?.userId != null && { userId: String(reqCtx.userId) }),
      ...(process.env.NODE_ENV && {
        environment: process.env.NODE_ENV,
      }),
    },
  });
}

/** Options shared by the session-requiring route helpers. */
export interface AuthGateOptions {
  /**
   * Let a suspended or inactive account through. Only for the few routes such
   * a user still needs: reading their own status (`GET /api/profile`, which the
   * mobile app routes to its "account isn't active" screen) and unsubscribing
   * the device during the forced sign-out that follows. Verify any new use
   * against the actual caller.
   */
  allowRestricted?: boolean;
  /**
   * Let a session whose email isn't verified yet through. Only for the routes
   * an email signup calls from the verify-email step: reading its own status
   * (`GET /api/profile`, which the mobile funnel routes on), unsubscribing the
   * device on sign-out, and storing Apple tokens straight after a social
   * sign-in. Verify any new use against the actual caller.
   */
  allowUnverifiedEmail?: boolean;
}

export type RestrictedAccountCode = "ACCOUNT_SUSPENDED" | "ACCOUNT_INACTIVE";

/**
 * Admin suspension (and self-deactivation, which also covers anonymized
 * accounts) must stop the API, not just the web pages (SEC-01). The onboarding
 * statuses stay unrestricted here: they are a funnel, not a sanction.
 */
function restrictedStatusCode(user: {
  status?: string | null;
}): RestrictedAccountCode | null {
  if (user.status === "suspended") return "ACCOUNT_SUSPENDED";
  if (user.status === "inactive") return "ACCOUNT_INACTIVE";
  return null;
}

function restrictedAccountResponse(code: RestrictedAccountCode) {
  return NextResponse.json(
    { error: "This account is no longer active.", code },
    { status: 403 },
  );
}

/**
 * A session exists from sign-up (`autoSignIn`), before the email is proven.
 * The proxy used to bounce such sessions off `/api/*` as a side effect of its
 * own session check; that check is gone (PERF-03), so the gate lives here.
 * Only `emailVerified === false` counts: a social sign-in at
 * `pending_verification` has a provider-verified email and is mid-funnel.
 */
function unverifiedEmailResponse(user: {
  emailVerified?: boolean | null;
}): NextResponse<{ error: string }> | null {
  if (user.emailVerified !== false) return null;
  return NextResponse.json(
    { error: "Verify your email to continue.", code: "EMAIL_NOT_VERIFIED" },
    { status: 403 },
  );
}

/** The 403 an authenticated session is refused with, or null to proceed. */
function authGateResponse(
  user: { status?: string | null; emailVerified?: boolean | null },
  options: AuthGateOptions,
): NextResponse<{ error: string }> | null {
  const code = !options.allowRestricted && restrictedStatusCode(user);
  if (code) return restrictedAccountResponse(code);
  if (!options.allowUnverifiedEmail) return unverifiedEmailResponse(user);
  return null;
}

/**
 * Require authentication in API routes
 * Returns NextResponse with 401 if not authenticated, 403 if the account is
 * suspended or inactive (unless `allowRestricted`) or its email is unverified
 * (unless `allowUnverifiedEmail`), otherwise returns null
 */
export async function requireAuthResponse(
  options: AuthGateOptions = {},
): Promise<NextResponse<{
  error: string;
}> | null> {
  const result = await getAuthenticatedUser();
  if (!result) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 },
    );
  }
  return authGateResponse(result.user, options);
}

/**
 * Require admin privileges in API routes
 * Returns NextResponse with 403 if not admin, otherwise returns null
 */
export async function requireAdminResponse(): Promise<NextResponse<{
  error: string;
}> | null> {
  try {
    await requireAdmin();
    return null;
  } catch (error) {
    if (error instanceof Error && error.message.includes("Admin")) {
      return NextResponse.json(
        { error: "Admin privileges required" },
        { status: 403 },
      );
    }
    // If it's an auth error, return 401
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 },
    );
  }
}

/**
 * Parse FormData or JSON from request
 * Supports both Content-Type: application/json and multipart/form-data
 */
export async function parseFormData(
  request: NextRequest,
): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type") || "";

  // Handle JSON requests
  if (contentType.includes("application/json")) {
    try {
      return await request.json();
    } catch {
      throw new ValidationError("Invalid JSON in request body");
    }
  }

  // Handle FormData requests
  if (
    contentType.includes("multipart/form-data") ||
    contentType.includes("application/x-www-form-urlencoded")
  ) {
    const formData = await request.formData();
    const result: Record<string, unknown> = {};

    for (const [key, value] of formData.entries()) {
      // Handle multiple values for the same key (e.g., checkboxes)
      if (result[key]) {
        if (Array.isArray(result[key])) {
          (result[key] as unknown[]).push(value);
        } else {
          result[key] = [result[key], value];
        }
      } else {
        result[key] = value;
      }
    }

    return result;
  }

  // Try to parse as JSON as fallback
  try {
    return await request.json();
  } catch {
    throw new ValidationError("Unsupported content type");
  }
}

/**
 * Extract client IP address from request
 * Re-exports from request-context for convenience
 */
export { getClientIP };

/**
 * Extract user agent from request
 * Re-exports from request-context for convenience
 */
export { getUserAgent };

/**
 * Get authenticated user ID for API routes
 * Returns null if not authenticated (use requireAuthResponse for error handling)
 */
export { getCurrentUserId };

/**
 * Get authenticated user for API routes
 * Returns null if not authenticated
 */
export { getCurrentUser };

/**
 * Require authentication and return user
 * Throws error if not authenticated (use requireAuthResponse for API routes)
 */
export { requireAuth };

/**
 * Require admin privileges
 * Throws error if not admin (use requireAdminResponse for API routes)
 */
export { requireAdmin };

/**
 * Get authenticated user with admin check for API routes
 * Returns NextResponse with 401 if not authenticated, 403 if the account is
 * suspended or inactive (unless `allowRestricted`) or its email is unverified
 * (unless `allowUnverifiedEmail`), otherwise returns user data
 */
export async function getAuthenticatedUserResponse(
  options: AuthGateOptions = {},
): Promise<
  | NextResponse<{ error: string }>
  | {
      user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;
      userId: string;
      isAdmin: boolean;
    }
> {
  const result = await getAuthenticatedUser();
  if (!result) {
    return NextResponse.json(
      { error: SESSION_EXPIRED_MESSAGE },
      { status: 401 },
    );
  }
  return authGateResponse(result.user, options) ?? result;
}
