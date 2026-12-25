import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma, mockGetMediaById, mockGetUserMedia, mockCreateContext } = vi.hoisted(() => ({
  mockPrisma: {
    automation: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  mockGetMediaById: vi.fn(),
  mockGetUserMedia: vi.fn(),
  mockCreateContext: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/instagram/provider", () => ({
  createInstagramContext: mockCreateContext,
  hasInstagramCredentials: () => true,
  getUserMedia: mockGetUserMedia,
  getMediaById: mockGetMediaById,
}));

import {
  attachPendingNextReels,
  bindPendingNextReelFromComment,
  resetNotNewReelCache,
} from "../lib/automation/attach-next-reel";

const account = { id: "acct_1", instagramId: "ig_1", provider: "META" };
const pendingCampaign = (id: string, createdAt: string, nextReelSince?: string) => ({
  id,
  createdAt: new Date(createdAt),
  nextReelSince: nextReelSince ? new Date(nextReelSince) : null,
  instagramAccountId: account.id,
  pendingNextReel: true,
  instagramAccount: account,
});
const args = { instagramAccountId: "ig_1", accountConnectionId: "acct_1", mediaId: "trial_reel" };

beforeEach(() => {
  vi.clearAllMocks();
  resetNotNewReelCache();
  mockCreateContext.mockResolvedValue({ provider: "META", accessToken: "t" });
  mockPrisma.automation.findFirst.mockResolvedValue(null);
  mockPrisma.automation.updateMany.mockResolvedValue({ count: 1 });
});

describe("bindPendingNextReelFromComment", () => {
  it("binds a trial reel posted after the campaign was created", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-11T08:00:00Z"),
    ]);
    mockGetMediaById.mockResolvedValue({
      id: "trial_reel",
      media_type: "VIDEO",
      media_product_type: "REELS",
      timestamp: "2026-12-11T08:57:00+0000",
      permalink: "https://www.instagram.com/reel/abc/",
    });

    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(1);
    expect(mockPrisma.automation.updateMany).toHaveBeenCalledWith({
      where: { id: "c1", pendingNextReel: true, isActive: true },
      data: {
        postId: "trial_reel",
        postUrl: "https://www.instagram.com/reel/abc/",
        pendingNextReel: false,
      },
    });
  });

  it("does nothing without a pending campaign", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([]);
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    expect(mockGetMediaById).not.toHaveBeenCalled();
  });

  it("leaves a post some campaign is already bound to alone", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-11T08:00:00Z"),
    ]);
    mockPrisma.automation.findFirst.mockResolvedValue({ id: "other" });
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    expect(mockGetMediaById).not.toHaveBeenCalled();
  });

  it("does not bind a reel older than the campaign, and remembers it", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-11T08:00:00Z"),
    ]);
    mockGetMediaById.mockResolvedValue({
      id: "trial_reel",
      media_type: "VIDEO",
      media_product_type: "REELS",
      timestamp: "2026-12-01T10:00:00+0000",
    });
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    expect(mockGetMediaById).toHaveBeenCalledTimes(1);
    expect(mockPrisma.automation.updateMany).not.toHaveBeenCalled();
  });

  it("does not bind a post that is not a reel", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-11T08:00:00Z"),
    ]);
    mockGetMediaById.mockResolvedValue({
      id: "trial_reel",
      media_type: "CAROUSEL_ALBUM",
      media_product_type: "FEED",
      timestamp: "2026-12-11T09:00:00+0000",
    });
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    expect(mockPrisma.automation.updateMany).not.toHaveBeenCalled();
  });

  it("binds only the campaigns created before the reel", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("old", "2026-12-11T08:00:00Z"),
      pendingCampaign("newer", "2026-12-11T10:00:00Z"),
    ]);
    mockGetMediaById.mockResolvedValue({
      id: "trial_reel",
      media_type: "VIDEO",
      media_product_type: "REELS",
      timestamp: "2026-12-11T09:00:00+0000",
    });
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(1);
    expect(mockPrisma.automation.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.automation.updateMany.mock.calls[0][0].where.id).toBe("old");
  });

  it("keeps the campaign pending when the media lookup fails", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-11T08:00:00Z"),
    ]);
    mockGetMediaById.mockRejectedValue(new Error("boom"));
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    expect(mockPrisma.automation.updateMany).not.toHaveBeenCalled();
  });

  it("never looks up a comment on an ad of an existing post", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-11T08:00:00Z"),
    ]);
    await expect(
      bindPendingNextReelFromComment({ ...args, originalMediaId: "bound_post" })
    ).resolves.toBe(0);
    expect(mockGetMediaById).not.toHaveBeenCalled();
  });

  it("remembers a failed lookup instead of retrying on every comment", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-11T08:00:00Z"),
    ]);
    mockGetMediaById.mockRejectedValue(new Error("rate limited"));
    await bindPendingNextReelFromComment(args);
    await bindPendingNextReelFromComment(args);
    expect(mockGetMediaById).toHaveBeenCalledTimes(1);
  });

  it("skips Zernio accounts, which have no single-media lookup", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      { ...pendingCampaign("c1", "2026-12-11T08:00:00Z"), instagramAccount: { ...account, provider: "ZERNIO" } },
    ]);
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    expect(mockCreateContext).not.toHaveBeenCalled();
  });

  it("never throws when the database fails", async () => {
    mockPrisma.automation.findMany.mockRejectedValue(new Error("db down"));
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
  });
});

// 21 Dec 2026: a campaign made on 10 Dec, bound to a post, then switched to
// "next reel" on 21 Dec was bound at once to a reel posted on 20 Dec, before
// the switch. A campaign switched to "next reel" waits from the switch.
const reel = (id: string, timestamp: string) => ({
  id,
  media_type: "VIDEO",
  media_product_type: "REELS",
  timestamp,
  permalink: `https://www.instagram.com/reel/${id}/`,
});

describe("a campaign switched to next reel after it was made", () => {
  const switched = () =>
    pendingCampaign("c1", "2026-12-10T08:00:00Z", "2026-12-21T22:00:00Z");

  it("skips a reel posted before the switch (cron)", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([switched()]);
    mockGetUserMedia.mockResolvedValue([reel("dec20", "2026-12-20T18:00:00+0000")]);
    await expect(attachPendingNextReels()).resolves.toMatchObject({ bound: 0 });
    expect(mockPrisma.automation.updateMany).not.toHaveBeenCalled();
  });

  it("binds the first reel posted after the switch (cron)", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([switched()]);
    mockGetUserMedia.mockResolvedValue([
      reel("dec22", "2026-12-22T18:00:00+0000"),
      reel("dec20", "2026-12-20T18:00:00+0000"),
    ]);
    await expect(attachPendingNextReels()).resolves.toMatchObject({ bound: 1 });
    expect(mockPrisma.automation.updateMany.mock.calls[0][0].data.postId).toBe("dec22");
  });

  it("still counts from creation when it was made as next reel (cron)", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([
      pendingCampaign("c1", "2026-12-10T08:00:00Z"),
    ]);
    mockGetUserMedia.mockResolvedValue([reel("dec20", "2026-12-20T18:00:00+0000")]);
    await expect(attachPendingNextReels()).resolves.toMatchObject({ bound: 1 });
  });

  it("skips a reel posted before the switch (first comment)", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([switched()]);
    mockGetMediaById.mockResolvedValue(reel("trial_reel", "2026-12-20T18:00:00+0000"));
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(0);
    expect(mockPrisma.automation.updateMany).not.toHaveBeenCalled();
  });

  it("binds a reel posted after the switch (first comment)", async () => {
    mockPrisma.automation.findMany.mockResolvedValue([switched()]);
    mockGetMediaById.mockResolvedValue(reel("trial_reel", "2026-12-22T18:00:00+0000"));
    await expect(bindPendingNextReelFromComment(args)).resolves.toBe(1);
  });
});
