import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";

/**
 * Messaging and blocks against a REAL Postgres (HOA-127 task 3.7). The real
 * route handlers run end to end; only the session, the request logger and the
 * "new message" notification are mocked.
 *
 * - Starting a conversation and sending in one fail with
 *   `MESSAGING_UNAVAILABLE`, in both directions and to a suspended person
 *   (Req 7.3, 5.2), and write nothing.
 * - The thread still loads and lists its messages, with `canReply` and
 *   `blockedByViewer` telling each side what to show (Req 7.4).
 * - Unblocking restores sending, unless a block the other way remains
 *   (Req 8.2).
 *
 * Requirements: 5.2, 7.3, 7.4, 8.2
 */

type SessionUser = { id: string; status: string; emailVerified: boolean };
let currentUser: SessionUser | null = null;

vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUser: async () => currentUser,
  getCurrentUserId: async () => currentUser?.id ?? null,
  requireAuth: async () => currentUser,
  getAuthenticatedUser: async () =>
    currentUser
      ? { user: currentUser, userId: currentUser.id, isAdmin: false }
      : null,
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (handler: unknown) => handler,
}));

vi.mock("@/features/messages/notifications/message-received", () => ({
  sendMessageReceivedNotification: vi.fn(async () => undefined),
}));

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  suspend,
  type BlockDirection,
} from "@/test/integration/factories";
import { POST as startConversation } from "@/app/api/messages/conversations/route";
import { POST as sendInConversation } from "@/app/api/messages/conversations/[conversationId]/messages/route";
import { GET as getConversation } from "@/app/api/messages/conversations/[conversationId]/route";

const as = (userId: string) => {
  currentUser = { id: userId, status: "active", emailVerified: true };
};

const json = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function respond(res: Response) {
  return { status: res.status, body: await res.json() };
}

const start = (recipientId: string, message = "Is this still available?") =>
  startConversation(
    json("/api/messages/conversations", {
      recipientId,
      message,
      listingName: "Pressure washer",
    }),
  );

const send = (conversationId: string, content = "Hello again") =>
  sendInConversation(
    json(`/api/messages/conversations/${conversationId}/messages`, {
      content,
    }),
    { params: Promise.resolve({ conversationId }) },
  );

const details = (conversationId: string) =>
  getConversation(
    new NextRequest(
      `http://localhost/api/messages/conversations/${conversationId}`,
    ),
    { params: Promise.resolve({ conversationId }) },
  );

const UNAVAILABLE = {
  status: 403,
  body: {
    error: "You can't message this person.",
    code: "MESSAGING_UNAVAILABLE",
  },
};

/** V and O with one conversation holding one message from each. */
async function pairWithThread() {
  const s = await blockScenario();
  as(s.v.id);
  const started = await respond(await start(s.o.id, "Hello from V"));
  expect(started.status).toBe(200);
  const conversationId: string = started.body.conversationId;
  as(s.o.id);
  expect((await send(conversationId, "Hello from O")).status).toBe(200);
  return { ...s, conversationId };
}

async function messageCount(conversationId: string) {
  const rows = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conversationId));
  return rows.length;
}

/** What each side should be told, by who blocked whom (Req 7.4). */
const REPLY_STATE: Record<
  BlockDirection,
  {
    v: { canReply: boolean; blockedByViewer: boolean };
    o: typeof REPLY_STATE.none.v;
  }
> = {
  none: {
    v: { canReply: true, blockedByViewer: false },
    o: { canReply: true, blockedByViewer: false },
  },
  v_blocks_o: {
    v: { canReply: false, blockedByViewer: true },
    o: { canReply: false, blockedByViewer: false },
  },
  o_blocks_v: {
    v: { canReply: false, blockedByViewer: false },
    o: { canReply: false, blockedByViewer: true },
  },
  both: {
    v: { canReply: false, blockedByViewer: true },
    o: { canReply: false, blockedByViewer: true },
  },
};

beforeEach(() => {
  currentUser = null;
});

describe("messaging across a block (real DB)", () => {
  it("lets V and O message each other and reply with no block", async () => {
    const s = await pairWithThread();

    for (const [viewer, side] of [
      [s.v, "v"],
      [s.o, "o"],
    ] as const) {
      as(viewer.id);
      const res = await respond(await details(s.conversationId));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject(REPLY_STATE.none[side]);
    }
  });

  describe.each(BLOCKED_DIRECTIONS)("when the block is %s", (direction) => {
    it("refuses a new conversation either way and writes nothing", async () => {
      const s = await blockScenario();
      await s.setDirection(direction);

      as(s.v.id);
      expect(await respond(await start(s.o.id))).toEqual(UNAVAILABLE);
      as(s.o.id);
      expect(await respond(await start(s.v.id))).toEqual(UNAVAILABLE);

      expect(await db.select().from(schema.conversations)).toEqual([]);
    });

    it("refuses a message in the existing thread from either side", async () => {
      const s = await pairWithThread();
      await s.setDirection(direction);

      as(s.v.id);
      expect(await respond(await send(s.conversationId))).toEqual(UNAVAILABLE);
      as(s.o.id);
      expect(await respond(await send(s.conversationId))).toEqual(UNAVAILABLE);

      expect(await messageCount(s.conversationId)).toBe(2);
    });

    it("still loads the thread for both, with the reply state for each side", async () => {
      const s = await pairWithThread();
      await s.setDirection(direction);

      for (const [viewer, side] of [
        [s.v, "v"],
        [s.o, "o"],
      ] as const) {
        as(viewer.id);
        const res = await respond(await details(s.conversationId));

        expect(res.status).toBe(200);
        expect(
          res.body.messages.map((m: { content: string }) => m.content),
        ).toEqual(["Hello from V", "Hello from O"]);
        expect(res.body).toMatchObject(REPLY_STATE[direction][side]);
      }
    });
  });

  // Req 5.2: nobody starts or continues a conversation with a suspended
  // person; the thread stays readable, with no hint of a block.
  it("refuses messages to a suspended person and says the viewer can't reply", async () => {
    const s = await pairWithThread();
    await suspend(s.o.id);

    as(s.v.id);
    expect(await respond(await start(s.o.id))).toEqual(UNAVAILABLE);
    expect(await respond(await send(s.conversationId))).toEqual(UNAVAILABLE);
    const res = await respond(await details(s.conversationId));

    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(2);
    expect(res.body).toMatchObject({ canReply: false, blockedByViewer: false });
    expect(await messageCount(s.conversationId)).toBe(2);
  });

  // Req 8.2: unblocking restores sending at once.
  it("lets V send again once V removes the block", async () => {
    const s = await pairWithThread();
    await s.setDirection("v_blocks_o");
    await s.setDirection("none");

    as(s.v.id);
    expect((await send(s.conversationId)).status).toBe(200);
    expect(await respond(await details(s.conversationId))).toMatchObject({
      body: REPLY_STATE.none.v,
    });
  });

  // Req 8.2 edge: with blocks both ways, one person unblocking changes
  // nothing for sending.
  it("keeps refusing when V unblocks but O's block remains", async () => {
    const s = await pairWithThread();
    await s.setDirection("both");
    await s.setDirection("o_blocks_v");

    as(s.v.id);
    expect(await respond(await send(s.conversationId))).toEqual(UNAVAILABLE);
    expect(await respond(await details(s.conversationId))).toMatchObject({
      body: { canReply: false, blockedByViewer: false },
    });
  });
});
