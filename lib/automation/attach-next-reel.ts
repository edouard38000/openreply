import { prisma } from "@/lib/db/client";
import {
  createInstagramContext,
  hasInstagramCredentials,
  getUserMedia,
  getMediaById,
  type InstagramMedia,
} from "@/lib/instagram/provider";
import { nextReelCutoff } from "@/lib/automation/next-reel";

function isReel(media: InstagramMedia): boolean {
  return media.media_product_type === "REELS";
}

export type AttachNextReelResult = {
  checked: number;
  bound: number;
  failedAccounts: number;
};

/**
 * Bind each active "next reel" campaign to the earliest reel published after
 * it started waiting (nextReelCutoff). A paused campaign takes no reel. Kept
 * outside the HTTP route so the long-running worker can run the same check on
 * every comment-poll interval.
 */
export async function attachPendingNextReels(): Promise<AttachNextReelResult> {
  const pending = await prisma.automation.findMany({
    where: { pendingNextReel: true, isActive: true },
    include: { instagramAccount: true },
  });

  // Group by connected account so we fetch each account's media only once.
  const byAccount = new Map<
    string,
    {
      account: (typeof pending)[number]["instagramAccount"];
      automations: typeof pending;
    }
  >();
  for (const automation of pending) {
    const key = automation.instagramAccountId;
    const entry = byAccount.get(key);
    if (entry) entry.automations.push(automation);
    else
      byAccount.set(key, {
        account: automation.instagramAccount,
        automations: [automation],
      });
  }

  let checked = 0;
  let bound = 0;
  const failures: string[] = [];

  for (const { account, automations } of byAccount.values()) {
    checked += automations.length;
    if (!account || !hasInstagramCredentials(account)) continue;

    let reels: InstagramMedia[];
    try {
      const context = await createInstagramContext(account);
      const media = await getUserMedia({ context, limit: 25 });
      reels = media
        .filter(isReel)
        .sort(
          (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );
    } catch (error) {
      failures.push(account.id);
      console.error("[attach-next-reel] media fetch failed", account.id, error);
      continue;
    }

    // A reel some campaign is already bound to is not another one's next reel.
    // Read before binding, so campaigns waiting together can share a reel.
    const taken = await prisma.automation.findMany({
      where: { instagramAccountId: account.id, postId: { in: reels.map((reel) => reel.id) } },
      select: { postId: true },
    });
    const takenIds = new Set(taken.map((automation) => automation.postId));

    for (const automation of automations) {
      // The "next" reel = the earliest one posted after the campaign started waiting.
      const cutoff = nextReelCutoff(automation);
      const nextReel = reels.find(
        (reel) => new Date(reel.timestamp) > cutoff && !takenIds.has(reel.id)
      );
      if (!nextReel) continue;

      // Guarded so a campaign a comment already bound to a trial reel is
      // not moved to a later reel, and one paused meanwhile takes none.
      const result = await prisma.automation.updateMany({
        where: { id: automation.id, pendingNextReel: true, isActive: true },
        data: {
          postId: nextReel.id,
          postUrl: nextReel.permalink ?? null,
          pendingNextReel: false,
        },
      });
      bound += result.count;
    }
  }

  return { checked, bound, failedAccounts: failures.length };
}

// Media ids already looked up and found not to be a reel (kept for good), or
// whose lookup failed (kept 10 minutes), so comments on such posts cost one
// Graph call per post, not one per comment.
const SKIP_MEDIA = new Map<string, number>();
const SKIP_MEDIA_MAX = 1000;
const FAILED_LOOKUP_TTL_MS = 10 * 60 * 1000;
// Reels already looked up, for the same reason. An older reel is not skipped
// for good: a campaign switched on later may still take it.
const SEEN_REELS = new Map<string, InstagramMedia>();

function skipMedia(mediaId: string, ttlMs = Infinity) {
  if (SKIP_MEDIA.size >= SKIP_MEDIA_MAX) SKIP_MEDIA.clear();
  SKIP_MEDIA.set(mediaId, Date.now() + ttlMs);
}

function isSkipped(mediaId: string) {
  const until = SKIP_MEDIA.get(mediaId);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  SKIP_MEDIA.delete(mediaId);
  return false;
}

/** Test hook: forget the media already looked up. */
export function resetNotNewReelCache() {
  SKIP_MEDIA.clear();
  SEEN_REELS.clear();
}

/**
 * Bind active "next reel" campaigns to the post a comment was left on, when
 * that post is a reel published after the campaign started waiting.
 *
 * Trial reels (shown to non-followers first) never appear in the account's
 * media list, so attachPendingNextReels cannot find them and the campaign
 * stays pending while every comment on the trial reel is dropped. Comment
 * webhooks do fire for trial reels, so the first comment is where the reel
 * can be seen: read that one media item and bind it there.
 *
 * Returns how many campaigns were bound. Never throws: a failed lookup leaves
 * the campaigns pending, exactly as before.
 */
export async function bindPendingNextReelFromComment(args: {
  instagramAccountId: string;
  accountConnectionId?: string;
  mediaId: string;
  originalMediaId?: string;
}): Promise<number> {
  try {
    return await bindFromComment(args);
  } catch (error) {
    console.error("[attach-next-reel] bind from comment failed", args.mediaId, error);
    return 0;
  }
}

async function bindFromComment({
  instagramAccountId,
  accountConnectionId,
  mediaId,
  originalMediaId,
}: {
  instagramAccountId: string;
  accountConnectionId?: string;
  mediaId: string;
  originalMediaId?: string;
}): Promise<number> {
  // A comment on an ad of an existing post is never the first sign of a new reel.
  if (originalMediaId) return 0;
  if (isSkipped(mediaId)) return 0;

  const scope = {
    ...(accountConnectionId ? { instagramAccountId: accountConnectionId } : {}),
    instagramAccount: { instagramId: instagramAccountId },
  };

  const pending = await prisma.automation.findMany({
    where: { ...scope, pendingNextReel: true, isActive: true },
    include: { instagramAccount: true },
    orderBy: { createdAt: "asc" },
  });
  if (pending.length === 0) return 0;

  // A post some campaign is already bound to is a known post, not a new reel.
  const alreadyBound = await prisma.automation.findFirst({
    where: { ...scope, postId: mediaId },
    select: { id: true },
  });
  if (alreadyBound) return 0;

  const account = pending[0].instagramAccount;
  if (!account || !hasInstagramCredentials(account)) return 0;
  // Zernio has no single-media endpoint, so there is nothing to look up.
  if (account.provider === "ZERNIO") return 0;

  let media: InstagramMedia | null;
  try {
    const context = await createInstagramContext(account);
    media = SEEN_REELS.get(mediaId) ?? (await getMediaById({ context, mediaId }));
  } catch (error) {
    console.error("[attach-next-reel] media lookup failed", mediaId, error);
    skipMedia(mediaId, FAILED_LOOKUP_TTL_MS);
    return 0;
  }
  if (!media) return 0;
  const postedAt = new Date(media.timestamp);
  if (!isReel(media) || Number.isNaN(postedAt.getTime())) {
    skipMedia(mediaId);
    return 0;
  }
  if (SEEN_REELS.size >= SKIP_MEDIA_MAX) SEEN_REELS.clear();
  SEEN_REELS.set(mediaId, media);

  let bound = 0;
  for (const automation of pending) {
    if (postedAt <= nextReelCutoff(automation)) continue;
    // Guarded so a campaign a concurrent poll already bound to another reel,
    // or one paused meanwhile, is left alone.
    const result = await prisma.automation.updateMany({
      where: { id: automation.id, pendingNextReel: true, isActive: true },
      data: {
        postId: media.id || mediaId,
        postUrl: media.permalink ?? null,
        pendingNextReel: false,
      },
    });
    bound += result.count;
  }
  if (bound > 0) {
    console.log(
      `[attach-next-reel] bound ${bound} campaign(s) to reel ${mediaId} from its first comment`
    );
  }
  return bound;
}
