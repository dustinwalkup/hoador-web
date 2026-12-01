import { NextRequest, NextResponse } from "next/server";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import { tryCatch } from "@walkup/walkup-utils";
import { SESSION_EXPIRED_MESSAGE } from "@/features/auth/constants";
import { getCurrentUserId } from "@/features/auth/utils/session";
import { userDAL } from "@/dal";
import { onboardingSchema } from "@/features/onboarding/schemas/validation";
import { isOwnProfileImagePath } from "@/features/users/lib/profile-image";
import { assertAllowedText } from "@/lib/moderation/blocked-terms";
import { handleApiError, parseFormData } from "@/lib/api/route-helpers";

/**
 * Complete user onboarding
 * POST /api/onboarding
 */
async function postHandler(request: NextRequest) {
  try {
    const userId = await getCurrentUserId();
    if (!userId) {
      return NextResponse.json(
        { error: SESSION_EXPIRED_MESSAGE },
        { status: 401 },
      );
    }

    // Parse form data
    const body = await parseFormData(request);

    // Extract and structure form data
    const userData = {
      firstName: (body.firstName as string) || "",
      lastName: (body.lastName as string) || "",
      phone: (body.phone as string) || "",
      bio: (body.bio as string) || "",
      profileImageUrl: (body.profileImageUrl as string) || "",
      address: {
        street: (body.street as string) || "",
        city: (body.city as string) || "",
        state: (body.state as string) || "",
        zipCode: (body.zipCode as string) || "",
      },
    };

    // Validate with schema
    let validatedData;
    try {
      validatedData = onboardingSchema.parse(userData);
    } catch {
      return NextResponse.json(
        { error: "Please check your information and try again." },
        { status: 400 },
      );
    }

    // Separate address from user profile data
    const { address, ...profileData } = validatedData;

    assertAllowedText({ bio: profileData.bio });

    // Same rule as PATCH /api/profile (SEC-11): keep only the caller's own
    // avatar blob. An empty value is dropped too — the upload route now writes
    // the column itself, and "" would overwrite the avatar it just set.
    if (
      !profileData.profileImageUrl ||
      !isOwnProfileImagePath(profileData.profileImageUrl, userId)
    ) {
      delete profileData.profileImageUrl;
    }

    // Step 1: Update user profile (critical - must succeed). Only from
    // `incomplete_profile`: anything else is a 409, so a suspended account
    // cannot reactivate itself by re-posting onboarding (SEC-01).
    const { data: updatedUser, error: userError } = await tryCatch(
      userDAL.completeOnboarding(userId, profileData),
    );

    if (userError) {
      console.error("User profile update error:", userError);

      if (userError.message?.includes("Unauthorized")) {
        return NextResponse.json(
          { error: "You don't have permission to update this profile." },
          { status: 403 },
        );
      }

      if (userError.message?.includes("not found")) {
        return NextResponse.json(
          { error: "User account not found." },
          { status: 404 },
        );
      }

      return handleApiError(userError);
    }

    if (!updatedUser) {
      return NextResponse.json(
        { error: "Failed to update user profile. Please try again." },
        { status: 500 },
      );
    }

    // Step 2: Update address (non-critical, log warning if fails)
    if (
      address &&
      address.street &&
      address.city &&
      address.state &&
      address.zipCode
    ) {
      const { error: addressError } = await tryCatch(
        userDAL.updateUserPrimaryAddress(userId, address),
      );

      if (addressError) {
        console.warn("Address update failed during onboarding:", addressError);
        // Don't fail the request, but return a warning
        return NextResponse.json({
          success: true,
          redirect: "/dashboard",
          warning:
            "Profile updated, but address update failed. You can update it later.",
        });
      }
    }

    // Success! Return redirect URL
    return NextResponse.json({
      success: true,
      redirect: "/dashboard",
      data: {
        user: {
          id: updatedUser.id,
          email: updatedUser.email,
          firstName: updatedUser.firstName,
          lastName: updatedUser.lastName,
        },
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
export const POST = withRequestLogging(postHandler, "POST /api/onboarding");
