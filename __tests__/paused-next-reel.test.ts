/**
 * Which campaigns take a new reel: only the ones that are switched on. A
 * paused copy never does, and a campaign switched on after the upload still
 * gets that reel.
 *
 * The save route, the duplicate, the poll and the first comment run for real
 * on one small in-memory table. Only the database and Instagram are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Row = Record<string, unknown>;

const { campaigns, prisma, getUserMedia, getMediaById } = vi.hoisted(() => {
  const campaigns: Row[] = [];
  const instagramAccount: Row = { id: "account", instagramId: "ig", provider: "META" };

  // The filters these paths use: a plain value, { in: [...] } and the account.
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([field, want]) => {
      if (field === "instagramAccount") return matches(instagramAccount, want as Row);
      if (want === null || typeof want !== "object") return row[field] === want;
      if ("in" in want) return (want.in as unknown[]).includes(row[field]);
      throw new Error(`This stand-in does not know the filter on ${field}`);
    });
  // Like Prisma, an undefined value leaves the column as it is.
  const write = (row: Row, data: Row) => {
    for (const [field, value] of Object.entries(data)) {
      if (value !== undefined) row[field] = value;
    }
    return { ...row };
  };
  const read = (row: Row, include: Row = {}) => ({
    ...row,
    ...(include.instagramAccount ? { instagramAccount } : {}),
    ...(include.trackedLinks ? { trackedLinks: [] } : {}),
  });

  type Query = { where: Row; data: Row; include?: Row };
  const prisma = {
    automation: {
      findMany: async ({ where, include }: Query) =>
        campaigns.filter((row) => matches(row, where)).map((row) => read(row, include)),
      findFirst: async ({ where, include }: Query) => {
        const row = campaigns.find((candidate) => matches(candidate, where));
        return row ? read(row, include) : null;
      },
      create: async ({ data }: Query) => {
        const row = { id: `campaign_${campaigns.length + 1}`, createdAt: new Date() };
        campaigns.push(row);
        return write(row, data);
      },
      update: async ({ where, data }: Query) =>
        write(campaigns.find((row) => matches(row, where))!, data),
      updateMany: async ({ where, data }: Query) => {
        const hits = campaigns.filter((row) => matches(row, where));
        hits.forEach((row) => write(row, data));
        return { count: hits.length };
      },
    },
    $transaction: (run: (tx: unknown) => unknown) => run(prisma),
  };
  return { campaigns, prisma, getUserMedia: vi.fn(), getMediaById: vi.fn() };
});

vi.mock("@/lib/db/client", () => ({ prisma }));
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: vi.fn() }));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: () => true,
  getCurrentWorkspaceContext: async () => ({ workspaceId: "workspace", role: "OWNER" }),
}));
vi.mock("@/lib/instagram/provider", () => ({
  createInstagramContext: async () => ({ provider: "META", accessToken: "t" }),
  hasInstagramCredentials: () => true,
  getUserMedia,
  getMediaById,
}));

import { PATCH } from "../app/api/automations/route";
import {
  attachPendingNextReels,
  bindPendingNextReelFromComment,
  resetNotNewReelCache,
} from "../lib/automation/attach-next-reel";
import { duplicateCampaign } from "../lib/campaigns/duplicate";

const clock = (time: string) => vi.setSystemTime(new Date(time));

/** A campaign waiting for the next reel, made now. */
const waiting = (name: string, settings: Row = {}) =>
  prisma.automation.create({
    where: {},
    data: {
      id: name,
      name,
      workspaceId: "workspace",
      instagramAccountId: "account",
      pendingNextReel: true,
      nextReelSince: null,
      postId: null,
      postUrl: null,
      isActive: true,
      ...settings,
    },
  });

/** A reel goes out now. A trial reel never shows in the account's media list. */
const listed: Row[] = [];
const uploaded = new Map<string, Row>();
const upload = (id: string, { trial = false } = {}) => {
  const reel = {
    id,
    media_type: "VIDEO",
    media_product_type: "REELS",
    timestamp: new Date().toISOString(),
    permalink: `https://www.instagram.com/reel/${id}/`,
  };
  uploaded.set(id, reel);
  if (!trial) listed.push(reel);
};

const comment = (mediaId: string) =>
  bindPendingNextReelFromComment({
    instagramAccountId: "ig",
    accountConnectionId: "account",
    mediaId,
  });

/** The switch in the campaigns list. */
const save = async (id: string, settings: Row) => {
  const response = await PATCH(
    new NextRequest(`https://example.com/api/automations?id=${id}`, {
      method: "PATCH",
      body: JSON.stringify(settings),
    })
  );
  expect(response.status).toBe(200);
};

const reelOf = (id: unknown) => campaigns.find((row) => row.id === id)?.postId;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  campaigns.length = 0;
  listed.length = 0;
  uploaded.clear();
  resetNotNewReelCache();
  getUserMedia.mockReset().mockImplementation(async () => [...listed]);
  getMediaById
    .mockReset()
    .mockImplementation(async ({ mediaId }: { mediaId: string }) => uploaded.get(mediaId));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a paused copy", () => {
  it("does not take the reel its original takes", async () => {
    clock("2026-12-20T09:00:00Z");
    await waiting("original");
    const copy = await duplicateCampaign({
      automationId: "original",
      workspaceId: "workspace",
    });

    clock("2026-12-20T18:00:00Z");
    upload("reel_20");
    await attachPendingNextReels();

    expect(reelOf("original")).toBe("reel_20");
    expect(reelOf(copy?.id)).toBeNull();
  });

  it("does not take a trial reel when someone comments on it", async () => {
    clock("2026-12-20T09:00:00Z");
    await waiting("original");
    const copy = await duplicateCampaign({
      automationId: "original",
      workspaceId: "workspace",
    });

    clock("2026-12-20T18:00:00Z");
    upload("trial_20", { trial: true });
    await comment("trial_20");

    expect(reelOf("original")).toBe("trial_20");
    expect(reelOf(copy?.id)).toBeNull();
  });
});

describe("a campaign paused while Instagram is being read", () => {
  beforeEach(async () => {
    clock("2026-12-20T09:00:00Z");
    await waiting("tonight");
    clock("2026-12-20T18:00:00Z");
    upload("reel_20");
  });

  it("does not take the reel found by the poll", async () => {
    getUserMedia.mockImplementation(async () => {
      await save("tonight", { isActive: false });
      return [...listed];
    });
    await attachPendingNextReels();
    expect(reelOf("tonight")).toBeNull();
  });

  it("does not take the reel found by a comment", async () => {
    getMediaById.mockImplementation(async () => {
      await save("tonight", { isActive: false });
      return uploaded.get("reel_20");
    });
    await comment("reel_20");
    expect(reelOf("tonight")).toBeNull();
  });
});

describe("a campaign switched on after the upload", () => {
  it("takes that reel, not one posted while it was paused", async () => {
    clock("2026-12-10T09:00:00Z");
    await waiting("tonight", { isActive: false });
    clock("2026-12-20T18:00:00Z");
    upload("reel_20");
    clock("2026-12-21T18:00:00Z");
    upload("reel_21");

    clock("2026-12-21T18:30:00Z");
    await save("tonight", { isActive: true });
    await attachPendingNextReels();

    expect(reelOf("tonight")).toBe("reel_21");
  });

  it("takes that reel when the campaign was only copied after it", async () => {
    clock("2026-12-20T09:00:00Z");
    await waiting("yesterday");
    clock("2026-12-20T18:00:00Z");
    upload("reel_20");
    await attachPendingNextReels();
    clock("2026-12-21T18:00:00Z");
    upload("reel_21");

    clock("2026-12-21T18:20:00Z");
    const copy = await duplicateCampaign({
      automationId: "yesterday",
      workspaceId: "workspace",
    });
    await save(copy!.id, { pendingNextReel: true });
    clock("2026-12-21T18:30:00Z");
    await save(copy!.id, { isActive: true });
    await attachPendingNextReels();

    expect(reelOf(copy!.id)).toBe("reel_21");
  });

  it("takes that reel when one save sets it to next reel and switches it on", async () => {
    clock("2026-12-21T18:00:00Z");
    upload("reel_21");
    clock("2026-12-21T18:20:00Z");
    await waiting("tonight", { isActive: false, pendingNextReel: false, postId: "reel_7" });

    clock("2026-12-21T18:30:00Z");
    await save("tonight", { isActive: true, pendingNextReel: true });
    await attachPendingNextReels();

    expect(reelOf("tonight")).toBe("reel_21");
  });

  it("takes a trial reel from its next comment, even one commented on before", async () => {
    clock("2026-12-20T09:00:00Z");
    await waiting("tonight", { isActive: false });
    clock("2026-12-21T18:00:00Z");
    upload("trial_21", { trial: true });
    clock("2026-12-21T18:10:00Z");
    await waiting("tomorrow");
    await comment("trial_21");

    clock("2026-12-21T18:30:00Z");
    await save("tonight", { isActive: true });
    await comment("trial_21");

    expect(reelOf("tonight")).toBe("trial_21");
    expect(reelOf("tomorrow")).toBeNull();
    // Instagram is asked about a post once, not once per comment.
    expect(getMediaById).toHaveBeenCalledTimes(1);
  });

  it("waits for its own reel when the last one already has a campaign", async () => {
    clock("2026-12-20T09:00:00Z");
    await waiting("yesterday");
    await waiting("today", { isActive: false });
    clock("2026-12-20T18:00:00Z");
    upload("reel_20");
    await attachPendingNextReels();

    clock("2026-12-20T18:30:00Z");
    await save("today", { isActive: true });
    await attachPendingNextReels();
    expect(reelOf("today")).toBeNull();

    clock("2026-12-21T18:00:00Z");
    upload("reel_21");
    await attachPendingNextReels();
    expect(reelOf("yesterday")).toBe("reel_20");
    expect(reelOf("today")).toBe("reel_21");
  });
});

describe("campaigns that are switched on", () => {
  it("share a reel when they wait for it together", async () => {
    clock("2026-12-20T09:00:00Z");
    await waiting("guide");
    await waiting("newsletter");
    clock("2026-12-20T18:00:00Z");
    upload("reel_20");
    await attachPendingNextReels();

    expect(reelOf("guide")).toBe("reel_20");
    expect(reelOf("newsletter")).toBe("reel_20");
  });
});
