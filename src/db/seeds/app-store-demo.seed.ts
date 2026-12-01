/**
 * App Store screenshot neighborhood.
 *
 * Builds "Maple Ridge", a self-contained community in its own network ("App
 * Store Demo"), so store screenshots show believable neighbors, items and
 * services instead of UAT fixtures. Isolation is two-way: every demo user gets
 * a visibility row for Maple Ridge only, and `ownerVisibleToViewerHome` fails
 * closed, so Kansas City Metro members never see this data and the demo viewer
 * never sees theirs.
 *
 * The viewer is Jordan Ellis (password login, printed at the end). Four
 * neighbors, each with a profile photo from public/images/mock/users, own the
 * items, services and needs; a history of completed rentals and bookings
 * gives them real released reviews, and their aggregate ratings are computed
 * from those rows rather than invented.
 *
 * **This script is ADDITIVE. It never truncates.** Every row hangs off a demo
 * user (`dustinwalkup+demo-*@gmail.com`, so any email lands in our own inbox)
 * or the demo community. A re-run removes those first; `--clean` removes them
 * and stops.
 *
 * Photos are relative paths into hoador-web's `public/images`, which the app
 * resolves against its API base (see mobile `lib/image-url.ts`).
 *
 * Perishable: the two pending requests in Jordan's "Needs you" expire 60h
 * after a run, and every date is relative to today. Re-run before a shoot.
 *
 * `--review` seeds only what a store reviewer needs: the people, items,
 * services, needs and message threads. It skips every rental, booking,
 * payment and review, so nothing has a date for the business crons to act on
 * (deposit holds, expiry, reminders, payouts to the fake Connect account) and
 * no fake revenue reaches the admin numbers. Production runs those crons, so
 * it takes `--review` only; `main` refuses the full set there.
 *
 * Usage (DATABASE_URL from .env.local; DEMO_VIEWER_PASSWORD overrides the
 * viewer's password, DEMO_ASSET_ORIGIN the avatar host):
 *   bunx tsx src/db/seeds/app-store-demo.seed.ts
 *   bunx tsx src/db/seeds/app-store-demo.seed.ts --review
 *   bunx tsx src/db/seeds/app-store-demo.seed.ts --clean
 */

import "dotenv/config";
import { hashPassword } from "better-auth/crypto";
import { eq, sql } from "drizzle-orm";

import { db } from "../db-seed";
import { calculateServiceFee } from "../../constants/payments";
import { calculateRentalPricing } from "../../features/rentals/lib/pricing";
import { blindReviews } from "../schemas/blind-reviews.schema";
import {
  communities,
  communityMemberships,
  communityNetworks,
  communityVisibility,
} from "../schemas/communities.schema";
import { userLegalAcceptances } from "../schemas/legal-documents.schema";
import { payments } from "../schemas/payments.schema";
import { rentalPaymentLifecycle } from "../schemas/rental-payment-lifecycle.schema";
import { servicePaymentLifecycle } from "../schemas/service-payment-lifecycle.schema";
import { listingImages, listings } from "../schemas/listings.schema";
import { conversations, messages } from "../schemas/messages.schema";
import { neighborhoodNeeds } from "../schemas/neighborhood-needs.schema";
import { rentalRequests, rentals } from "../schemas/rentals.schema";
import {
  serviceBookings,
  serviceListings,
  serviceProviderProfiles,
} from "../schemas/services.schema";
import {
  account,
  user,
  userAddresses,
  userPreferences,
} from "../schemas/user.schema";

const EMAIL_PREFIX = "dustinwalkup+demo-";
const EMAIL_DOMAIN = "@gmail.com";
const VIEWER_PASSWORD = process.env.DEMO_VIEWER_PASSWORD ?? "Test@123";
const NETWORK_SLUG = "app-store-demo";
const COMMUNITY_NAME = "Maple Ridge";
/** Production's Neon host (plans/backend-audit/13-production-cutover.md). */
const PROD_HOST_MARKER = "ep-orange-unit";

/**
 * Avatars are stored absolute: the app's `Avatar` takes its URI as-is (real
 * uploads are absolute Blob URLs), unlike listing photos, which go through
 * `resolveImageUrl`. Point this at the deployment the app talks to.
 */
const ASSET_ORIGIN =
  process.env.DEMO_ASSET_ORIGIN ?? "https://staging-hoador-web.vercel.app";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MINUTE = 60 * 1000;

/** A day offset from today, at local midnight — matching how the app books. */
function day(offset: number): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
}

/** `YYYY-MM-DD` from local components — never `toISOString`, which shifts. */
function dayString(offset: number): string {
  const d = day(offset);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const ago = (ms: number) => new Date(Date.now() - ms);
const money = (n: number) => n.toFixed(2);

// ── Catalog ids (shared across environments; see e2e.seed.ts) ───────────────

const LISTING_CATEGORY = {
  powerTools: "ce4622d8-e9cf-40c2-8fbc-d99495aad651",
  gardening: "f36e4c44-1f07-4abf-8d4c-ecc5ed0fcb90",
  ladders: "fe211c30-81b4-46b6-94b2-6fde2aebd68f",
  cleaning: "7f193d36-b821-498e-87e2-0eac45a78ffa",
  automotive: "6b38e3ed-1b05-44c0-9e7f-645f4c029758",
  party: "252eb012-ed42-495e-a0e0-b958610ec6f7",
  misc: "99a5cce9-e320-4a34-ad35-3583522e8f69",
  kids: "886d768f-bad8-496d-b225-9abb59fe89df",
} as const;

const SERVICE_CATEGORY = {
  cleaning: "2d5e8b1a-3f7c-4e0d-9a2b-5c8f1d4e7a03",
  handyman: "7a1c4f8e-2b5d-4a3c-8e1f-9b6d3a0c5e2f",
  lawn: "8f3c7a2e-1d4b-4e9f-a5c8-2b6d0e3f7190",
  moving: "9b3f6c0e-2a5d-4b8f-81e4-7a9d2b5c8f0a",
  petCare: "5c9f2a6d-4e8b-4f1e-a3c7-8d2b0f5a9c1e",
  tutoring: "1f4a7c9b-6d2e-4f0c-95a8-3b1e7f9c2d4a",
} as const;

// ── People ──────────────────────────────────────────────────────────────────

/** South Kansas City. Offsets keep everyone within about a mile. */
const BASE = { lat: 38.939, lng: -94.608 };

type Person = {
  key: string;
  first: string;
  last: string;
  street: string;
  dLat: number;
  dLng: number;
  /** Months since joining, for "Member since". */
  joinedMonthsAgo: number;
  bio: string;
  /** Profile photo, from public/images/mock/users. */
  avatar: string;
};

const PEOPLE: readonly Person[] = [
  {
    key: "jordan",
    first: "Jordan",
    last: "Ellis",
    street: "8701 Maple Ridge Dr",
    dLat: 0,
    dLng: 0,
    joinedMonthsAgo: 7,
    bio: "Weekend DIYer and backyard host. Happy to lend what I have.",
    avatar: "/images/mock/users/dustin.PNG",
  },
  {
    key: "maya",
    first: "Maya",
    last: "Brooks",
    street: "8644 Linden Ln",
    dLat: 0.004,
    dLng: 0.003,
    joinedMonthsAgo: 14,
    bio: "Gardener, dog person and early riser. I take pride in a clean edge.",
    avatar: "/images/mock/users/avatar2.jpg",
  },
  {
    key: "marcus",
    first: "Marcus",
    last: "Reed",
    street: "8812 Birch Ct",
    dLat: -0.006,
    dLng: 0.005,
    joinedMonthsAgo: 11,
    bio: "If it plugs in, I probably own one. Glad to help with small fixes too.",
    avatar: "/images/mock/users/alex.webp",
  },
  {
    key: "linda",
    first: "Linda",
    last: "Hayes",
    street: "8590 Aspen Way",
    dLat: 0.009,
    dLng: -0.004,
    joinedMonthsAgo: 20,
    bio: "Lake weekends in summer, dinner parties the rest of the year.",
    avatar: "/images/mock/users/avatar3.jpg",
  },
  {
    key: "sofia",
    first: "Sofia",
    last: "Alvarez",
    street: "8533 Willow Bend",
    dLat: 0.012,
    dLng: 0.008,
    joinedMonthsAgo: 12,
    bio: "Teacher by day. Our backyard hosts half the block's birthday parties.",
    avatar: "/images/mock/users/avatar1.jpg",
  },
];

const idOf = (key: string) => `demo-${key}`;
const emailOf = (key: string) => `${EMAIL_PREFIX}${key}${EMAIL_DOMAIN}`;

// ── Items ───────────────────────────────────────────────────────────────────

type Item = {
  key: string;
  owner: string;
  name: string;
  category: string;
  dailyRate: number;
  deposit: number;
  condition: "new" | "good" | "fair";
  image: string;
  description: string;
  instructions?: string;
  delivery?: { mode: "both_available" | "delivery_only"; fee: number };
};

/** Browse sorts newest first, so this order is the order on screen. */
const ITEMS: readonly Item[] = [
  {
    key: "kayak",
    owner: "linda",
    name: "Kayak with Paddle",
    category: LISTING_CATEGORY.misc,
    dailyRate: 35,
    deposit: 100,
    condition: "good",
    image: "/images/stock/kayak.webp",
    description:
      "Nimble 9 ft kayak that is a blast on the lake. Comes with a paddle, two life jackets and foam blocks for your roof rack.",
    instructions:
      "Rinse with the hose before returning. Paddle hangs in the garage.",
  },
  {
    key: "tent",
    owner: "sofia",
    name: "10 x 20 ft Party Tent",
    category: LISTING_CATEGORY.party,
    dailyRate: 55,
    deposit: 150,
    condition: "good",
    image: "/images/mock/tools/party-tent.jpg",
    description:
      "Sets up in about 30 minutes with two people. Sidewalls included for breezy evenings, plus stakes and sandbags.",
    delivery: { mode: "both_available", fee: 20 },
  },
  {
    key: "washer",
    owner: "marcus",
    name: "Electric Pressure Washer",
    category: LISTING_CATEGORY.cleaning,
    dailyRate: 30,
    deposit: 75,
    condition: "good",
    image: "/images/mock/tools/pressure-washer.jpg",
    description:
      "2,000 PSI with three nozzles and a patio cleaner attachment. Perfect for decks, driveways and siding.",
    instructions:
      "50 ft extension cord included. Please drain the hose after use.",
  },
  {
    key: "rider",
    owner: "maya",
    name: "Riding Lawn Mower",
    category: LISTING_CATEGORY.gardening,
    dailyRate: 65,
    deposit: 200,
    condition: "good",
    image: "/images/stock/riding-lawn-mower.jpg",
    description:
      "42 inch deck, freshly sharpened blades and a full tank. I can drop it off and show you the controls.",
    delivery: { mode: "both_available", fee: 15 },
  },
  {
    key: "drill",
    owner: "marcus",
    name: "Cordless Drill and Bit Set",
    category: LISTING_CATEGORY.powerTools,
    dailyRate: 12,
    deposit: 40,
    condition: "good",
    image: "/images/mock/tools/cordless-drill.jpg",
    description:
      "20V drill with two batteries, a charger and a 30 piece bit set. Enough for shelves, curtain rods and furniture.",
  },
  {
    key: "ladder",
    owner: "marcus",
    name: "24 ft Extension Ladder",
    category: LISTING_CATEGORY.ladders,
    dailyRate: 20,
    deposit: 60,
    condition: "good",
    image: "/images/mock/tools/ladder.jpg",
    description:
      "Aluminum extension ladder that reaches most two-story gutters. Rubber feet and a stabilizer bar included.",
  },
  {
    key: "trailer",
    owner: "linda",
    name: "5 x 8 Utility Trailer",
    category: LISTING_CATEGORY.automotive,
    dailyRate: 45,
    deposit: 150,
    condition: "good",
    image: "/images/stock/trailer.webp",
    description:
      "Great for mulch runs, moving a couch or hauling yard waste. 2 inch ball hitch with a fold-down ramp gate.",
  },
  {
    key: "hedge",
    owner: "maya",
    name: "Electric Hedge Trimmer",
    category: LISTING_CATEGORY.gardening,
    dailyRate: 15,
    deposit: 40,
    condition: "good",
    image: "/images/mock/tools/hedge-trimmer.jpg",
    description:
      "Lightweight 22 inch trimmer that makes quick work of boxwoods and privacy hedges.",
  },
  {
    key: "tables",
    owner: "sofia",
    name: "Round Banquet Tables (set of 6)",
    category: LISTING_CATEGORY.party,
    dailyRate: 40,
    deposit: 100,
    condition: "good",
    image: "/images/mock/tools/party-tables.webp",
    description:
      "Six 60 inch round tables that seat eight each. Linens available on request.",
    delivery: { mode: "both_available", fee: 20 },
  },
  {
    key: "chafing",
    owner: "linda",
    name: "Chafing Dish Set",
    category: LISTING_CATEGORY.party,
    dailyRate: 18,
    deposit: 50,
    condition: "good",
    image: "/images/mock/tools/catering-warmers.jpg",
    description:
      "Four full-size stainless chafing dishes with lids and fuel holders. Keeps a buffet warm for hours.",
  },
  {
    key: "wheelbarrow",
    owner: "maya",
    name: "Steel Wheelbarrow",
    category: LISTING_CATEGORY.gardening,
    dailyRate: 10,
    deposit: 30,
    condition: "good",
    image: "/images/mock/tools/wheelbarrow.jpg",
    description:
      "6 cubic foot tray with a never-flat tire. Ideal for mulch and soil.",
  },
  {
    key: "garden-tools",
    owner: "maya",
    name: "Rake and Garden Tool Set",
    category: LISTING_CATEGORY.gardening,
    dailyRate: 8,
    deposit: 0,
    condition: "good",
    image: "/images/mock/tools/garden-tools.jpg",
    description:
      "Leaf rake, bow rake, spade and hoe. Everything you need for a fall cleanup.",
  },
  // Jordan's own, listed earlier, so they sit at the end of Browse.
  {
    key: "folding-tables",
    owner: "jordan",
    name: "Folding Tables (set of 4)",
    category: LISTING_CATEGORY.party,
    dailyRate: 15,
    deposit: 40,
    condition: "good",
    image: "/images/mock/tools/Table-Rental.jpg",
    description:
      "Four 6 ft folding tables. Easy to carry and they fit in an SUV.",
  },
  {
    key: "orchard-ladder",
    owner: "jordan",
    name: "Orchard Ladder",
    category: LISTING_CATEGORY.ladders,
    dailyRate: 15,
    deposit: 50,
    condition: "good",
    image: "/images/mock/tools/tall ladder.webp",
    description:
      "12 ft tripod ladder that is steady on lawns and garden beds. Great for trimming trees.",
  },
  {
    key: "stroller",
    owner: "jordan",
    name: "Jogging Stroller",
    category: LISTING_CATEGORY.kids,
    dailyRate: 10,
    deposit: 40,
    condition: "good",
    image: "/images/stock/stroller.webp",
    description: "Folds flat for the trunk. Great for visiting grandparents.",
  },
];

// ── Services ────────────────────────────────────────────────────────────────

type Service = {
  key: string;
  provider: string;
  title: string;
  category: string;
  pricingType: "fixed" | "hourly";
  price: number;
  photos: string[];
  description: string;
  notes?: string;
  /** Completed past bookings, each reviewed by the client. */
  history: number;
  comments: readonly string[];
};

const SERVICES: readonly Service[] = [
  {
    key: "lawn",
    provider: "maya",
    title: "Lawn Mowing and Edging",
    category: SERVICE_CATEGORY.lawn,
    pricingType: "fixed",
    price: 45,
    photos: ["/images/mock/tools/lawn-mower2.jpg"],
    description:
      "Mow, edge and blow off the walks for a typical Maple Ridge yard. I bring my own equipment and haul away the clippings.",
    notes: "Leave the gate unlatched or add the code to your booking.",
    history: 11,
    comments: [
      "Yard looks better than when I do it. The edges were perfect.",
      "Showed up right on time and cleaned up every clipping.",
      "Maya is reliable and easy to schedule. Already booked her again.",
      "Great job on a really overgrown backyard.",
      "Friendly, fast and careful around the flower beds.",
    ],
  },
  {
    key: "handyman",
    provider: "marcus",
    title: "Handyman Help",
    category: SERVICE_CATEGORY.handyman,
    pricingType: "hourly",
    price: 40,
    photos: ["/images/mock/tools/tools-pegboard.jpg"],
    description:
      "Shelves, TV mounts, leaky faucets, sticky doors and drywall patches. Bring the list and I will bring the tools.",
    history: 8,
    comments: [
      "Mounted our TV and hid all the cords. Really clean work.",
      "Fixed a leaky faucet and a sticky door in one visit.",
      "Fair, fast and friendly. Highly recommend Marcus.",
      "Explained everything he was doing. Great experience.",
    ],
  },
  {
    key: "dogs",
    provider: "maya",
    title: "Dog Walking (30 min)",
    category: SERVICE_CATEGORY.petCare,
    pricingType: "fixed",
    price: 20,
    photos: [],
    description:
      "A 30 minute neighborhood walk with fresh water and a treat when we get back. Photos sent after every walk.",
    history: 14,
    comments: [
      "Our pup goes nuts when Maya comes over. Love the photo updates.",
      "Super dependable while we were at work all week.",
      "Maya was wonderful with our anxious rescue.",
      "Always on time, and the dogs come home happy and tired.",
    ],
  },
  {
    key: "cleaning",
    provider: "linda",
    title: "Home Cleaning",
    category: SERVICE_CATEGORY.cleaning,
    pricingType: "fixed",
    price: 95,
    photos: ["/images/mock/tools/cleaning-brush.jpg"],
    description:
      "Kitchen, bathrooms, dusting and floors for homes up to 2,000 sq ft. Eco-friendly supplies included.",
    history: 6,
    comments: [
      "Kitchen and bathrooms sparkled. Worth every penny.",
      "Thorough and careful with our things.",
      "The house smelled amazing. Booking monthly now.",
    ],
  },
  {
    key: "tutoring",
    provider: "sofia",
    title: "Math and Reading Tutoring",
    category: SERVICE_CATEGORY.tutoring,
    pricingType: "hourly",
    price: 30,
    photos: [],
    description:
      "Elementary and middle school math and reading. Patient, fun and focused on building confidence.",
    history: 5,
    comments: [
      "Our daughter actually looks forward to math now.",
      "Sofia is patient and so encouraging.",
      "Reading level jumped a full grade this semester.",
    ],
  },
  {
    key: "moving",
    provider: "marcus",
    title: "Moving Help",
    category: SERVICE_CATEGORY.moving,
    pricingType: "hourly",
    price: 35,
    photos: [],
    description:
      "An extra set of strong hands for loading, unloading and rearranging furniture. I have a dolly and moving blankets.",
    history: 4,
    comments: [
      "Made moving day so much easier. Careful with our piano too.",
      "Strong, quick and in a good mood the whole time.",
    ],
  },
  {
    key: "bikes",
    provider: "jordan",
    title: "Bike Tune-Ups",
    category: SERVICE_CATEGORY.handyman,
    pricingType: "fixed",
    price: 35,
    photos: [],
    description:
      "Brakes, gears, chain and tire check for kids' and adult bikes. Usually done the same day.",
    history: 3,
    comments: [
      "Shifting is smooth as butter now. Thanks Jordan!",
      "Quick turnaround and fair price.",
    ],
  },
];

const RENTAL_COMMENTS: readonly string[] = [
  "Everything was clean and ready at pickup. Easy handoff.",
  "Worked perfectly and saved me a trip to the rental store.",
  "Super friendly and showed me how to use it.",
  "Great condition, exactly as described.",
  "Flexible on pickup time. Would rent again.",
  "So much easier than buying one I would use twice a year.",
];

/** Mostly fives with the occasional four, so ratings read as earned. */
const RATING_PATTERN = [5, 5, 5, 4, 5, 5, 5, 5, 4, 5, 5, 5] as const;

// ── Cleanup ─────────────────────────────────────────────────────────────────

/**
 * Remove every demo row. Order follows the foreign keys: blind reviews,
 * payments and service bookings refuse (RESTRICT / NO ACTION) a parent delete,
 * so they go first; deleting the users then cascades listings, services,
 * needs, requests, rentals, conversations, memberships and sessions.
 */
async function clean(): Promise<void> {
  const demoUsers = sql`(SELECT id FROM "user" WHERE email LIKE ${`${EMAIL_PREFIX}%${EMAIL_DOMAIN}`})`;
  const demoRentals = sql`(SELECT id FROM rentals WHERE owner_id IN ${demoUsers} OR renter_id IN ${demoUsers})`;
  const demoRequests = sql`(SELECT id FROM rental_requests WHERE owner_id IN ${demoUsers} OR renter_id IN ${demoUsers})`;

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`DELETE FROM blind_reviews WHERE reviewer_id IN ${demoUsers} OR reviewee_id IN ${demoUsers}`,
    );
    await tx.execute(
      sql`DELETE FROM conversations WHERE user1_id IN ${demoUsers} OR user2_id IN ${demoUsers}`,
    );
    await tx.execute(
      sql`DELETE FROM payments WHERE payer_id IN ${demoUsers} OR payee_id IN ${demoUsers} OR rental_id IN ${demoRentals}`,
    );
    await tx.execute(
      sql`DELETE FROM rental_payment_lifecycle WHERE rental_id IN ${demoRentals}`,
    );
    await tx.execute(
      sql`DELETE FROM rental_agreement_documents WHERE rental_request_id IN ${demoRequests}`,
    );
    await tx.execute(
      sql`DELETE FROM user_legal_acceptances WHERE rental_request_id IN ${demoRequests}`,
    );
    await tx.execute(
      sql`DELETE FROM service_bookings WHERE requester_id IN ${demoUsers} OR provider_id IN ${demoUsers}`,
    );
    const removed = await tx.execute(
      sql`DELETE FROM "user" WHERE id IN ${demoUsers} RETURNING id`,
    );
    await tx.execute(
      sql`DELETE FROM communities WHERE network_id IN (SELECT id FROM community_networks WHERE slug = ${NETWORK_SLUG})`,
    );
    await tx.execute(
      sql`DELETE FROM community_networks WHERE slug = ${NETWORK_SLUG}`,
    );
    console.log(
      `🧹 Removed ${removed.rowCount ?? 0} demo user(s) and their data`,
    );
  });
}

// ── Seed ────────────────────────────────────────────────────────────────────

/**
 * The newest published version of each legal document on this database.
 * Accepting anything older sends the viewer to a re-acceptance screen at
 * sign-in (prod's privacy policy is past 1.0).
 */
async function currentLegalVersions(): Promise<
  Record<"tos" | "privacy" | "community", string>
> {
  const rows = await db
    .execute<{
      id: string;
      version: string;
    }>(
      sql`SELECT DISTINCT ON (id) id, version FROM legal_documents ORDER BY id, published_at DESC`,
    )
    .then((r) => r.rows);
  const of = (id: string) => rows.find((r) => r.id === id)?.version ?? "1.0";
  return { tos: of("tos"), privacy: of("privacy"), community: of("community") };
}

async function seed({ reviewOnly }: { reviewOnly: boolean }): Promise<void> {
  const now = new Date();
  const hashed = await hashPassword(VIEWER_PASSWORD);
  const legal = await currentLegalVersions();

  const [network] = await db
    .insert(communityNetworks)
    .values({
      name: "App Store Demo",
      slug: NETWORK_SLUG,
      description:
        "Isolated demo neighborhood for store screenshots. Not visible to Kansas City Metro.",
    })
    .returning();
  const [community] = await db
    .insert(communities)
    .values({
      name: COMMUNITY_NAME,
      city: "Kansas City",
      state: "MO",
      networkId: network.id,
      latitude: String(BASE.lat),
      longitude: String(BASE.lng),
    })
    .returning();

  // People: the viewer can sign in; neighbors exist only as counterparties.
  for (const [i, p] of PEOPLE.entries()) {
    const id = idOf(p.key);
    const joined = new Date(now);
    joined.setMonth(joined.getMonth() - p.joinedMonthsAgo);
    await db.insert(user).values({
      id,
      name: `${p.first} ${p.last}`,
      email: emailOf(p.key),
      emailVerified: true,
      firstName: p.first,
      lastName: p.last,
      status: "active",
      userType: "standard",
      phone: `816555${String(1000 + i).slice(-4)}`,
      bio: p.bio,
      image: `${ASSET_ORIGIN}${p.avatar}`,
      profileImageUrl: `${ASSET_ORIGIN}${p.avatar}`,
      tosVersion: legal.tos,
      tosAcceptedAt: joined,
      privacyVersion: legal.privacy,
      privacyAcceptedAt: joined,
      communityVersion: legal.community,
      communityAcceptedAt: joined,
      // Jordan reads as payout-ready so Earnings opens on "Payouts are set
      // up". The account id is fake: the Payouts tab's embedded Stripe view
      // will fail to load for it, and nothing else here calls Stripe. Not in
      // review mode, where a payout cron could try to transfer to it.
      ...(p.key === "jordan" && !reviewOnly
        ? {
            stripeConnectedAccountId: "acct_demo_jordan",
            connectOnboardingComplete: true,
            connectChargesEnabled: true,
            connectPayoutsEnabled: true,
          }
        : {}),
      createdAt: joined,
      updatedAt: now,
    });
    if (p.key === "jordan") {
      await db.insert(account).values({
        id: `acc-${id}`,
        accountId: id,
        providerId: "credential",
        userId: id,
        password: hashed,
        createdAt: joined,
        updatedAt: now,
      });
    }
    await db.insert(userAddresses).values({
      userId: id,
      street: p.street,
      city: "Kansas City",
      state: "MO",
      zipCode: "64114",
      country: "US",
      latitude: (BASE.lat + p.dLat).toFixed(8),
      longitude: (BASE.lng + p.dLng).toFixed(8),
      isPrimary: true,
    });
    await db.insert(userPreferences).values({ userId: id });
    await db.insert(communityMemberships).values({
      userId: id,
      communityId: community.id,
      role: "member",
      isPrimary: true,
      verificationStatus: "verified",
      verifiedAt: joined,
    });
    await db.insert(communityVisibility).values({
      userId: id,
      communityId: community.id,
      isVisible: true,
    });
    for (const documentId of ["tos", "privacy"] as const) {
      await db.insert(userLegalAcceptances).values({
        userId: id,
        documentId,
        version: legal[documentId],
        acceptedAt: joined,
        ipAddress: "127.0.0.1",
        userAgent: "app-store-demo seed",
        method: "email",
      });
    }
  }
  console.log(`✅ ${PEOPLE.length} people in ${COMMUNITY_NAME}`);

  // Items, newest first in Browse.
  const listingIds = new Map<string, string>();
  const itemByKey = new Map(ITEMS.map((it) => [it.key, it]));
  for (const [i, it] of ITEMS.entries()) {
    const created =
      it.owner === "jordan" ? ago((40 + i) * DAY) : ago((i + 1) * 3 * HOUR);
    const [row] = await db
      .insert(listings)
      .values({
        ownerId: idOf(it.owner),
        communityId: community.id,
        categoryId: it.category,
        name: it.name,
        description: it.description,
        condition: it.condition,
        dailyRate: money(it.dailyRate),
        securityDeposit: money(it.deposit),
        instructions: it.instructions ?? null,
        deliveryMode: it.delivery?.mode ?? "pickup_only",
        deliveryFee: money(it.delivery?.fee ?? 0),
        deliveryRadius: it.delivery ? 3 : 0,
        status: "available",
        isActive: true,
        approvalStatus: "approved",
        reviewedAt: created,
        createdAt: created,
        updatedAt: created,
      })
      .returning({ id: listings.id });
    listingIds.set(it.key, row.id);
    await db.insert(listingImages).values({
      listingId: row.id,
      imageUrl: it.image,
      blobPathname: `app-store-demo/${it.key}`,
      orderIndex: 0,
    });
  }
  console.log(`✅ ${ITEMS.length} items`);

  // Services, newest first in Browse.
  const serviceIds = new Map<string, { id: string; price: number }>();
  for (const [i, s] of SERVICES.entries()) {
    const created =
      s.provider === "jordan" ? ago(60 * DAY) : ago((i + 1) * 5 * HOUR);
    const [row] = await db
      .insert(serviceListings)
      .values({
        communityId: community.id,
        providerId: idOf(s.provider),
        categoryId: s.category,
        title: s.title,
        description: s.description,
        pricingType: s.pricingType,
        price: money(s.price),
        photos: s.photos,
        serviceNotes: s.notes ?? null,
        ownerPoliciesAcknowledged: true,
        status: "active",
        createdAt: created,
        updatedAt: created,
      })
      .returning({ id: serviceListings.id });
    serviceIds.set(s.key, { id: row.id, price: s.price });
  }
  console.log(`✅ ${SERVICES.length} services`);

  // Everything with a date or a payment. Review mode stops before it (see
  // the header): the business crons would act on it, and it is fake revenue.
  if (!reviewOnly) {
    // ── Review history ──────────────────────────────────────────────────────
    const neighbors = PEOPLE.map((p) => p.key);
    const clientsFor = (owner: string) =>
      neighbors.filter((k) => k !== owner && k !== "jordan");
    let reviewSeq = 0;

    async function review(
      ref: { rentalId: string } | { serviceBookingId: string },
      reviewer: string,
      reviewee: string,
      comment: string,
      at: Date,
    ) {
      const rating = RATING_PATTERN[reviewSeq++ % RATING_PATTERN.length];
      await db.insert(blindReviews).values({
        ...ref,
        reviewerId: idOf(reviewer),
        revieweeId: idOf(reviewee),
        rating,
        comment,
        submittedAt: at,
        releasedAt: at,
        reviewWindowEndAt: new Date(at.getTime() + 7 * DAY),
      });
    }

    /**
     * The charge behind a confirmed rental or booking, and its owner transfer:
     * what Earnings (payee) and Payment history (payer) list. `platformFee` is
     * everything Hoador keeps, so `amount - platformFee` is the owner's payout.
     */
    async function settle(opts: {
      ref: { rentalId: string } | { serviceBookingId: string };
      payer: string;
      payee: string;
      amount: number;
      platformFee: number;
      paidAt: Date;
      /** Paid out after completion; still held while the rental is upcoming. */
      transferred: boolean;
    }) {
      const { ref, paidAt, transferred } = opts;
      const transferredAt = transferred
        ? new Date(paidAt.getTime() + 5 * DAY)
        : null;
      await db.insert(payments).values({
        ...ref,
        payerId: idOf(opts.payer),
        payeeId: idOf(opts.payee),
        amount: money(opts.amount),
        platformFee: money(opts.platformFee),
        status: "succeeded",
        paymentType: "rentalId" in ref ? "rental_charge" : "service_charge",
        paidAt,
        createdAt: paidAt,
        updatedAt: paidAt,
      } as typeof payments.$inferInsert);
      const transfer = {
        ownerTransferStatus: transferred ? "completed" : "pending",
        payoutStatus: transferred ? "completed" : "pending",
        // Earnings reads a completed transfer with no id as "no payout made".
        stripeTransferId: transferred
          ? `tr_demo_${Math.random().toString(36).slice(2, 14)}`
          : null,
        ownerTransferredAt: transferredAt,
        createdAt: paidAt,
        updatedAt: transferredAt ?? paidAt,
      } as const;
      if ("rentalId" in ref) {
        await db.insert(rentalPaymentLifecycle).values({
          rentalId: ref.rentalId,
          ...(transferred ? { depositHoldStatus: "released" } : {}),
          ...transfer,
        } as typeof rentalPaymentLifecycle.$inferInsert);
      } else {
        await db.insert(servicePaymentLifecycle).values({
          bookingId: ref.serviceBookingId,
          providerPayout: money(opts.amount - opts.platformFee),
          ...transfer,
        } as typeof servicePaymentLifecycle.$inferInsert);
      }
    }

    /** Hoador keeps the client's service fee plus 20% of the price. */
    const serviceSplit = (price: number) => {
      const fee = calculateServiceFee(price);
      return {
        fee,
        total: price + fee,
        platformFee: fee + Math.round(price * 20) / 100,
      };
    };

    for (const s of SERVICES) {
      const svc = serviceIds.get(s.key)!;
      const clients = clientsFor(s.provider);
      for (let k = 0; k < s.history; k++) {
        const client = clients[k % clients.length];
        const offset = -(6 + 9 * k);
        // Hourly history bookings run two hours.
        const price = s.pricingType === "hourly" ? svc.price * 2 : svc.price;
        const split = serviceSplit(price);
        const [booking] = await db
          .insert(serviceBookings)
          .values({
            listingId: svc.id,
            requesterId: idOf(client),
            providerId: idOf(s.provider),
            communityId: community.id,
            proposedDate: dayString(offset),
            proposedTime: "10:00",
            hours: s.pricingType === "hourly" ? "2.00" : null,
            servicePrice: money(price),
            serviceFee: money(split.fee),
            totalAmount: money(split.total),
            status: "completed",
            paymentStatus: "succeeded",
            acceptedAt: day(offset - 2),
            completedAt: new Date(day(offset).getTime() + 12 * HOUR),
            expiresAt: day(offset),
            createdAt: day(offset - 3),
            updatedAt: day(offset),
          } as typeof serviceBookings.$inferInsert)
          .returning({ id: serviceBookings.id });
        await settle({
          ref: { serviceBookingId: booking.id },
          payer: client,
          payee: s.provider,
          amount: split.total,
          platformFee: split.platformFee,
          paidAt: day(offset - 2),
          transferred: true,
        });
        await review(
          { serviceBookingId: booking.id },
          client,
          s.provider,
          s.comments[k % s.comments.length],
          new Date(day(offset + 1).getTime() + 18 * HOUR),
        );
      }
    }

    /** Past completed rentals of each neighbor's items, each reviewed. */
    const RENTAL_HISTORY: Record<string, number> = {
      kayak: 6,
      tent: 7,
      washer: 9,
      rider: 4,
      drill: 5,
      ladder: 4,
      trailer: 5,
      hedge: 3,
      tables: 4,
      chafing: 3,
      wheelbarrow: 2,
      "garden-tools": 2,
      // Jordan's own, so Earnings has a history.
      "folding-tables": 3,
      "orchard-ladder": 2,
      stroller: 2,
    };

    async function insertRental(opts: {
      itemKey: string;
      renter: string;
      startOffset: number;
      endOffset: number;
      status: "pending" | "approved" | "completed";
      message?: string;
      expiresInHours?: number;
    }) {
      const it = itemByKey.get(opts.itemKey)!;
      const listingId = listingIds.get(opts.itemKey)!;
      const totalDays = opts.endOffset - opts.startOffset + 1;
      const pricing = calculateRentalPricing({
        listing: {
          dailyRate: money(it.dailyRate),
          weeklyRate: null,
          monthlyRate: null,
          deliveryFee: money(it.delivery?.fee ?? 0),
          setupFee: null,
          securityDeposit: money(it.deposit),
        },
        totalDays,
        deliveryRequested: false,
        setupRequested: false,
      });
      // Confirmed three days before the start, but never in the future.
      const confirmedAt = new Date(
        Math.min(day(opts.startOffset - 3).getTime(), Date.now() - DAY),
      );
      const created =
        opts.status === "pending"
          ? ago(3 * HOUR)
          : new Date(confirmedAt.getTime() - DAY);
      const [req] = await db
        .insert(rentalRequests)
        .values({
          listingId,
          renterId: idOf(opts.renter),
          ownerId: idOf(it.owner),
          startDate: day(opts.startOffset),
          endDate: day(opts.endOffset),
          totalDays,
          dailyRate: money(pricing.dailyRate),
          totalAmount: money(pricing.totalAmount),
          securityDeposit: money(pricing.securityDeposit),
          deliveryRequested: false,
          deliveryFee: "0.00",
          setupRequested: false,
          setupFee: "0.00",
          serviceFee: money(pricing.serviceFee),
          applicationFeeAmount: money(pricing.applicationFeeAmount),
          ownerPayout: money(pricing.ownerPayout),
          platformNetRevenue: money(pricing.platformNetRevenue),
          message: opts.message ?? null,
          status: opts.status,
          paymentStatus: opts.status === "pending" ? "pending" : "succeeded",
          approvedAt: opts.status === "pending" ? null : confirmedAt,
          expiresAt: new Date(Date.now() + (opts.expiresInHours ?? 72) * HOUR),
          createdAt: created,
          updatedAt: created,
        } as typeof rentalRequests.$inferInsert)
        .returning({ id: rentalRequests.id });
      if (opts.status === "pending")
        return { requestId: req.id, rentalId: null };

      const [rental] = await db
        .insert(rentals)
        .values({
          requestId: req.id,
          listingId,
          renterId: idOf(opts.renter),
          ownerId: idOf(it.owner),
          startDate: day(opts.startOffset),
          endDate: day(opts.endOffset),
          actualStartDate:
            opts.status === "completed" ? day(opts.startOffset) : null,
          actualEndDate:
            opts.status === "completed" ? day(opts.endOffset) : null,
          totalAmount: money(pricing.totalAmount),
          securityDeposit: money(pricing.securityDeposit),
          setupRequested: false,
          status: opts.status,
        } as typeof rentals.$inferInsert)
        .returning({ id: rentals.id });
      await settle({
        ref: { rentalId: rental.id },
        payer: opts.renter,
        payee: it.owner,
        amount: pricing.totalAmount,
        platformFee: pricing.applicationFeeAmount,
        paidAt: confirmedAt,
        transferred: opts.status === "completed",
      });
      return { requestId: req.id, rentalId: rental.id };
    }

    for (const [itemKey, count] of Object.entries(RENTAL_HISTORY)) {
      const it = itemByKey.get(itemKey)!;
      const renters = clientsFor(it.owner);
      for (let k = 0; k < count; k++) {
        const start = -(12 + 11 * k);
        const renter = renters[(k + itemKey.length) % renters.length];
        const { rentalId } = await insertRental({
          itemKey,
          renter,
          startOffset: start,
          endOffset: start + 1,
          status: "completed",
        });
        await review(
          { rentalId: rentalId! },
          renter,
          it.owner,
          RENTAL_COMMENTS[(k + itemKey.length) % RENTAL_COMMENTS.length],
          new Date(day(start + 2).getTime() + 19 * HOUR),
        );
      }
    }

    // ── Jordan's week ───────────────────────────────────────────────────────
    // Needs you: a rental request on Jordan's tables and a booking request.
    await insertRental({
      itemKey: "folding-tables",
      renter: "linda",
      startOffset: 9,
      endOffset: 10,
      status: "pending",
      expiresInHours: 60,
      message:
        "Hi Jordan! We're hosting a birthday party in the backyard. Could I borrow these for the weekend?",
    });
    const bikes = serviceIds.get("bikes")!;
    const bikeFee = calculateServiceFee(bikes.price);
    await db.insert(serviceBookings).values({
      listingId: bikes.id,
      requesterId: idOf("marcus"),
      providerId: idOf("jordan"),
      communityId: community.id,
      proposedDate: dayString(5),
      proposedTime: "10:00",
      notes: "My daughter's chain keeps slipping. Could you take a look?",
      servicePrice: money(bikes.price),
      serviceFee: money(bikeFee),
      totalAmount: money(bikes.price + bikeFee),
      status: "pending",
      expiresAt: new Date(Date.now() + 60 * HOUR),
      createdAt: ago(5 * HOUR),
      updatedAt: ago(5 * HOUR),
    } as typeof serviceBookings.$inferInsert);

    // Coming up: pick up Marcus's washer tomorrow, Maya mows Saturday-ish,
    // Sofia borrows Jordan's orchard ladder later in the week.
    await insertRental({
      itemKey: "washer",
      renter: "jordan",
      startOffset: 1,
      endOffset: 2,
      status: "approved",
      message: "Planning to finally clean the deck this weekend!",
    });
    const lawn = serviceIds.get("lawn")!;
    const lawnFee = calculateServiceFee(lawn.price);
    await db.insert(serviceBookings).values({
      listingId: lawn.id,
      requesterId: idOf("jordan"),
      providerId: idOf("maya"),
      communityId: community.id,
      proposedDate: dayString(3),
      proposedTime: "09:00",
      notes: "Back gate code is 4321. Thanks!",
      servicePrice: money(lawn.price),
      serviceFee: money(lawnFee),
      totalAmount: money(lawn.price + lawnFee),
      status: "accepted",
      paymentStatus: "succeeded",
      acceptedAt: ago(1 * DAY),
      expiresAt: ago(1 * DAY),
      createdAt: ago(2 * DAY),
      updatedAt: ago(1 * DAY),
    } as typeof serviceBookings.$inferInsert);
    await insertRental({
      itemKey: "orchard-ladder",
      renter: "sofia",
      startOffset: 5,
      endOffset: 6,
      status: "approved",
      message: "Time to trim the pear tree. Thanks for lending it!",
    });

    // A past rental so Jordan has a review of their own.
    const tentRental = await insertRental({
      itemKey: "tent",
      renter: "jordan",
      startOffset: -24,
      endOffset: -23,
      status: "completed",
    });
    await review(
      { rentalId: tentRental.rentalId! },
      "sofia",
      "jordan",
      "Jordan took great care of the tent and returned it early. Welcome anytime!",
      new Date(day(-22).getTime() + 17 * HOUR),
    );
  }

  // ── Neighbors are looking for ───────────────────────────────────────────
  const NEEDS = [
    {
      by: "maya",
      type: "rental" as const,
      category: LISTING_CATEGORY.cleaning,
      title: "Carpet cleaner for the weekend",
      description:
        "Spilled coffee on the living room rug. Need a carpet cleaner Saturday or Sunday.",
      start: 3,
      end: 4,
      postedHoursAgo: 2,
    },
    {
      by: "marcus",
      type: "service" as const,
      category: SERVICE_CATEGORY.handyman,
      title: "Help hanging holiday lights",
      description:
        "Two-story house. I have the lights and a ladder, I just need a second pair of hands for an afternoon.",
      start: 10,
      end: 10,
      postedHoursAgo: 6,
    },
    {
      by: "linda",
      type: "rental" as const,
      category: LISTING_CATEGORY.kids,
      title: "Travel crib for Thanksgiving week",
      description:
        "The grandkids are visiting for three nights. Looking for a clean travel crib.",
      start: 22,
      end: 25,
      postedHoursAgo: 20,
    },
    {
      by: "sofia",
      type: "service" as const,
      category: SERVICE_CATEGORY.petCare,
      title: "Cat sitter while we travel",
      description:
        "Need someone to feed our cat and scoop the litter for four days.",
      start: 55,
      end: 58,
      postedHoursAgo: 30,
    },
  ];
  for (const n of NEEDS) {
    const posted = ago(n.postedHoursAgo * HOUR);
    await db.insert(neighborhoodNeeds).values({
      createdByUserId: idOf(n.by),
      communityId: community.id,
      type: n.type,
      categoryId: n.category,
      title: n.title,
      description: n.description,
      neededStartDate: dayString(n.start),
      neededEndDate: dayString(n.end),
      status: "open",
      createdAt: posted,
      updatedAt: posted,
    } as typeof neighborhoodNeeds.$inferInsert);
  }
  console.log(`✅ ${NEEDS.length} open needs`);

  // ── Messages ────────────────────────────────────────────────────────────
  type Thread = {
    with: string;
    listingKey?: string;
    serviceKey?: string;
    /** [sender, minutes ago, text] */
    lines: readonly (readonly [string, number, string])[];
    jordanReadMinutesAgo: number;
  };
  const THREADS: readonly Thread[] = [
    {
      with: "marcus",
      listingKey: "washer",
      lines: [
        [
          "jordan",
          52,
          "Hi Marcus! Thanks for approving. Is 9am tomorrow okay for pickup?",
        ],
        [
          "marcus",
          41,
          "9 works. It'll be by the garage with the patio cleaner attachment.",
        ],
        ["jordan", 39, "Perfect, thank you!"],
        [
          "marcus",
          6,
          "Extra nozzles are in the side pocket. Have fun with the deck!",
        ],
      ] as const,
      jordanReadMinutesAgo: 30,
    },
    {
      with: "maya",
      serviceKey: "lawn",
      lines: [
        [
          "maya",
          26 * 60,
          "See you Saturday at 9. Anything special along the back fence?",
        ],
        [
          "jordan",
          25 * 60,
          "Just the usual. Gate code is on the booking. Thanks Maya!",
        ],
      ] as const,
      jordanReadMinutesAgo: 25 * 60,
    },
  ];
  for (const t of THREADS) {
    const last = Math.min(...t.lines.map((l) => l[1]));
    const [conv] = await db
      .insert(conversations)
      .values({
        user1Id: idOf("jordan"),
        user2Id: idOf(t.with),
        lastMessageAt: ago(last * MINUTE),
        user1LastReadAt: ago(t.jordanReadMinutesAgo * MINUTE),
        user2LastReadAt: ago(last * MINUTE),
        createdAt: ago(Math.max(...t.lines.map((l) => l[1])) * MINUTE),
      })
      .returning({ id: conversations.id });
    const listingId = t.listingKey ? listingIds.get(t.listingKey) : undefined;
    const serviceListingId = t.serviceKey
      ? serviceIds.get(t.serviceKey)?.id
      : undefined;
    for (const [sender, minutes, content] of t.lines) {
      await db.insert(messages).values({
        conversationId: conv.id,
        senderId: idOf(sender),
        content,
        listingId: listingId ?? null,
        serviceListingId: serviceListingId ?? null,
        createdAt: ago(minutes * MINUTE),
      } as typeof messages.$inferInsert);
    }
  }
  console.log(`✅ ${THREADS.length} conversations`);

  // ── Ratings, computed from the released reviews just written ────────────
  for (const p of PEOPLE) {
    const id = idOf(p.key);
    const [all] = await db
      .execute<{
        avg: string | null;
        n: number;
      }>(
        sql`SELECT round(avg(rating)::numeric, 2)::text AS avg, count(*)::int AS n FROM blind_reviews WHERE reviewee_id = ${id} AND released_at IS NOT NULL`,
      )
      .then((r) => r.rows);
    await db
      .update(user)
      .set({ reviewAggregateRating: all.avg, reviewCount: all.n })
      .where(eq(user.id, id));

    if (SERVICES.some((s) => s.provider === p.key)) {
      const [svc] = await db
        .execute<{
          avg: string | null;
          n: number;
        }>(
          sql`SELECT round(avg(rating)::numeric, 2)::text AS avg, count(*)::int AS n FROM blind_reviews WHERE reviewee_id = ${id} AND service_booking_id IS NOT NULL AND released_at IS NOT NULL`,
        )
        .then((r) => r.rows);
      await db.insert(serviceProviderProfiles).values({
        userId: id,
        bio: p.bio,
        aggregateRating: svc.avg,
        reviewCount: svc.n,
      });
    }
    console.log(
      `   ⭐ ${p.first.padEnd(7)} ${all.avg ?? "-"} (${all.n} reviews)`,
    );
  }
}

async function main(): Promise<void> {
  const host = (process.env.DATABASE_URL ?? "").split("@")[1]?.split("/")[0];
  const cleanOnly = process.argv.includes("--clean");
  const review = process.argv.includes("--review");
  console.log(`\n📸 App Store demo neighborhood (${COMMUNITY_NAME})`);
  console.log(`   database : ${host ?? "(unknown)"}`);
  console.log(`   mode     : ${review ? "review" : "full"}\n`);

  if (host?.includes(PROD_HOST_MARKER) && !cleanOnly && !review) {
    throw new Error(
      "production runs the business crons; seed it with --review only",
    );
  }

  await clean();
  if (cleanOnly) return;
  await seed({ reviewOnly: review });

  console.log(`\n🎉 Sign in as ${emailOf("jordan")} / ${VIEWER_PASSWORD}`);
  if (!review) {
    console.log(
      "   Perishable: the pending requests expire in ~60h and dates are relative to today.\n",
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("\n❌ App Store demo seed failed:", err.message ?? err);
    process.exit(1);
  });
