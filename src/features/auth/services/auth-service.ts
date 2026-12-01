import { tryCatch } from "@walkup/walkup-utils";
import { communityDAL, legalDocumentDAL, userDAL } from "@/dal";
import { ConflictError, NotFoundError, ValidationError } from "@/dal/errors";
import { LEGAL_DOCUMENT_IDS } from "@/constants/legal-documents";
import { auth } from "@/services/better-auth";
import { getSession } from "@/features/auth/utils/session";

/**
 * Context passed from API routes for audit and legal recording.
 */
export interface AuthRequestContext {
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Auth service: business logic and orchestration for authentication
 * and onboarding operations. Delegates data access to DALs.
 */
export class AuthService {
  /**
   * Sign up a new user with email/password, optionally recording legal acceptances.
   *
   * @throws ConflictError if email already exists
   * @throws Error if account creation fails
   */
  static async signUpWithEmail(
    data: {
      email: string;
      password: string;
      firstName: string;
      lastName: string;
    },
    legalDocumentsAccepted: boolean,
    context: AuthRequestContext,
  ): Promise<{ redirect: string; userId: string }> {
    const { data: authResult, error: authError } = await tryCatch(
      auth.api.signUpEmail({
        body: {
          email: data.email,
          password: data.password,
          name: `${data.firstName} ${data.lastName}`,
        },
      }),
    );

    if (authError) {
      if (authError.message?.includes("already exists")) {
        throw new ConflictError(
          "An account with this email already exists. Please sign in instead.",
        );
      }
      throw new Error("Failed to create account. Please try again.");
    }

    if (!authResult?.user) {
      throw new Error("Failed to create account. Please try again.");
    }

    const userId = authResult.user.id;

    if (legalDocumentsAccepted) {
      await this.recordLegalAcceptances(userId, context, {
        acceptanceMethod: "email",
        useSignupVariant: true,
      });
    } else {
      console.error("Legal documents not accepted, skipping recording");
    }

    return {
      redirect: `/verify-email?email=${encodeURIComponent(data.email)}`,
      userId,
    };
  }

  /**
   * Accept legal documents for OAuth flow users.
   * Records acceptances, updates status, and sets profile photo if available.
   */
  static async acceptLegalDocuments(
    userId: string,
    context: AuthRequestContext,
  ): Promise<{ redirect: string; isNewSignup: boolean }> {
    await this.recordLegalAcceptances(userId, context, {
      acceptanceMethod: "oauth_google",
      useSignupVariant: false,
    });

    // Update user status from pending_verification to email_verified.
    // The transition from pending_verification → email_verified is the
    // canonical "Google signup just completed" signal — it fires exactly
    // once per user and only on the Google OAuth path. Existing users
    // re-accepting updated legal docs will already be email_verified or
    // further along, so we won't fire CompleteRegistration for them.
    const userProfile = await userDAL.getUserById(userId);
    const isNewSignup = userProfile.status === "pending_verification";
    if (isNewSignup) {
      await userDAL.updateUserStatus(userId, "email_verified");
    }

    // Copy the Google photo only on a brand-new signup. An existing user keeps
    // their current photo, or the empty one an admin cleared (HOA-127, D-CS-12).
    if (isNewSignup) {
      const session = await getSession();
      if (session?.user?.image) {
        await userDAL.updateUserProfilePhoto(userId, session.user.image);
      }
    }

    return { redirect: "/community-select", isNewSignup };
  }

  /**
   * Join a community using a join code during onboarding.
   *
   * @throws ConflictError if user already in a community
   * @throws NotFoundError if join code is invalid
   * @throws ValidationError if DAL rejects the join
   */
  static async joinCommunity(
    userId: string,
    joinCode: string,
  ): Promise<{ redirect: string }> {
    // Check if user is already in a community
    const existingMembership = await communityDAL.getMembershipForUser(userId);

    if (existingMembership) {
      throw new ConflictError(
        "You are already a member of a community. Please leave your current community first.",
      );
    }

    // Validate join code and get community
    const { data: community, error: validateError } = await tryCatch(
      communityDAL.validateJoinCodeForSignup(joinCode.trim()),
    );

    if (validateError) {
      throw new Error("Unable to validate join code. Please try again.");
    }

    if (!community) {
      throw new NotFoundError(
        "Invalid join code. Please check with your community administrator.",
      );
    }

    // Join the community
    const { data: communityInfo, error: joinError } = await tryCatch(
      communityDAL.joinCommunityForNewUser(userId, community.id),
    );

    if (joinError) {
      if (joinError instanceof ValidationError) {
        throw joinError;
      }
      throw new Error("Unable to join community. Please try again.");
    }

    if (!communityInfo) {
      throw new Error("Failed to join community. Please try again.");
    }

    // Update user status - critical for correct flow progression
    const { error: statusError } = await tryCatch(
      userDAL.updateUserStatus(userId, "incomplete_profile"),
    );

    if (statusError) {
      throw new Error("Failed to update account status. Please try again.");
    }

    return { redirect: "/onboarding" };
  }

  /**
   * Set the user's primary community during the post-verification
   * community-select flow (the canonical replacement for `/join-code`).
   *
   * Creates a pending-verification primary membership, eagerly initializes
   * the user's per-community visibility rows for that community's network,
   * then advances the user's status so onboarding can proceed.
   *
   * @throws ValidationError if `communityId` is empty or the community is inactive
   * @throws ConflictError if the user already has a primary community
   * @throws NotFoundError if the community does not exist
   */
  static async selectPrimaryCommunity(
    userId: string,
    communityId: string,
  ): Promise<{ redirect: string }> {
    if (!communityId || communityId.trim().length === 0) {
      throw new ValidationError("communityId is required");
    }

    // Creates the primary membership; the DAL enforces the one-primary
    // invariant and rejects inactive / unknown communities.
    const { community } = await communityDAL.selectPrimaryCommunity(
      userId,
      communityId.trim(),
    );

    // Eagerly create visibility rows for every active community in this
    // community's network. Standalone communities (no network) skip this.
    if (community.networkId) {
      await communityDAL.initializeUserVisibility(userId, community.networkId);
    }

    // Advance status only after the membership exists — critical for
    // correct flow progression into onboarding.
    await userDAL.updateUserStatus(userId, "incomplete_profile");

    return { redirect: "/onboarding" };
  }

  /**
   * Record legal document acceptances for TOS and Privacy Policy.
   * Shared by signUpWithEmail and acceptLegalDocuments.
   */
  private static async recordLegalAcceptances(
    userId: string,
    context: AuthRequestContext,
    options: {
      acceptanceMethod: "email" | "oauth_google";
      useSignupVariant: boolean;
    },
  ): Promise<void> {
    try {
      const documentVersions = await legalDocumentDAL.getAllCurrentVersions();

      const acceptancePromises = [];

      const recordFn = options.useSignupVariant
        ? legalDocumentDAL.recordAcceptanceForSignup.bind(legalDocumentDAL)
        : legalDocumentDAL.recordAcceptance.bind(legalDocumentDAL);

      if (documentVersions[LEGAL_DOCUMENT_IDS.TOS]) {
        const tosVersion = documentVersions[LEGAL_DOCUMENT_IDS.TOS];
        acceptancePromises.push(
          recordFn(
            userId,
            LEGAL_DOCUMENT_IDS.TOS,
            tosVersion.version,
            context.ipAddress,
            context.userAgent,
            options.acceptanceMethod,
          ),
        );
      } else {
        console.warn("No TOS document version found");
      }

      if (documentVersions[LEGAL_DOCUMENT_IDS.PRIVACY]) {
        const privacyVersion = documentVersions[LEGAL_DOCUMENT_IDS.PRIVACY];
        acceptancePromises.push(
          recordFn(
            userId,
            LEGAL_DOCUMENT_IDS.PRIVACY,
            privacyVersion.version,
            context.ipAddress,
            context.userAgent,
            options.acceptanceMethod,
          ),
        );
      } else {
        console.warn("No Privacy document version found");
      }

      await Promise.all(acceptancePromises);

      const updateFn = options.useSignupVariant
        ? userDAL.updateLegalAcceptancesForSignup.bind(userDAL)
        : userDAL.updateLegalAcceptances.bind(userDAL);

      await updateFn(userId, {
        tosVersion: documentVersions[LEGAL_DOCUMENT_IDS.TOS]?.version,
        tosAcceptedAt: new Date(),
        privacyVersion: documentVersions[LEGAL_DOCUMENT_IDS.PRIVACY]?.version,
        privacyAcceptedAt: new Date(),
      });
    } catch {
      throw new Error("Failed to record legal acceptances. Please try again.");
    }
  }
}
