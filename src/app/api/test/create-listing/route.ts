import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/db";
import { user as userTable } from "@/db/schemas/user.schema";
import { communityMemberships } from "@/db/schemas/communities.schema";
import { listingCategories, listings } from "@/db/schemas/listings.schema";

export const dynamic = "force-dynamic";

/**
 * POST /api/test/create-listing
 *
 * Test-only route. Returns 404 when E2E_TEST is not set.
 * Seeds an approved, available listing for a user in their primary community.
 * Used by E2E tests that need a listing without going through the UI flow.
 *
 * Body (JSON):
 *   email - email of the user who will own the listing
 *   name  - listing name
 */
export async function POST(request: NextRequest) {
  if (process.env.NODE_ENV === "production" || process.env.E2E_TEST !== "1") {
    return new Response(null, { status: 404 });
  }

  const { email, name } = (await request.json()) as {
    email?: string;
    name?: string;
  };

  if (!email || !name) {
    return Response.json(
      { error: "email and name are required" },
      { status: 400 },
    );
  }

  const [found] = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.email, email))
    .limit(1);

  if (!found) {
    return Response.json({ error: "user not found" }, { status: 404 });
  }

  const [membership] = await db
    .select({ communityId: communityMemberships.communityId })
    .from(communityMemberships)
    .where(eq(communityMemberships.userId, found.id))
    .limit(1);

  if (!membership) {
    return Response.json(
      { error: "user has no community membership" },
      { status: 422 },
    );
  }

  const [category] = await db
    .select({ id: listingCategories.id })
    .from(listingCategories)
    .limit(1);

  if (!category) {
    return Response.json(
      { error: "no listing categories seeded" },
      { status: 422 },
    );
  }

  const [listing] = await db
    .insert(listings)
    .values({
      ownerId: found.id,
      communityId: membership.communityId,
      categoryId: category.id,
      name,
      description: "Automated E2E test listing.",
      condition: "good",
      dailyRate: "10.00",
      status: "available",
      isActive: true,
      approvalStatus: "approved",
    })
    .returning();

  return Response.json(listing, { status: 201 });
}
