import { prisma } from "@/lib/db/client";
import {
  createInstagramContext,
  hasInstagramCredentials,
  getUserMedia,
  getMediaById,
  type InstagramMedia,
} from "@/lib/instagram/provider";

function isReel(media: InstagramMedia): boolean {
  return media.media_product_type === "REELS";
}

export type AttachNextReelResult = {
  checked: number;
  bound: number;
  failedAccounts: number;
};

/**
 * Bind each pending "next reel" campaign to the earliest reel published after
 * it was created. Kept outside the HTTP route so the long-running worker can
 * run the same check on every comment-poll interval.
 */
export async function attachPendingNextReels(): Promise<AttachNextReelResult> {
  const pending = await prisma.automation.findMany({
    where: { pendingNextReel: true },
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

    for (const automation of automations) {
      // The "next" reel = the earliest one posted after the campaign was created.
      const nextReel = reels.find(
        (reel) => new Date(reel.timestamp) > automation.createdAt
      );
      if (!nextReel) continue;

      await prisma.automation.update({
        where: { id: automation.id },
        data: {
          postId: nextReel.id,
          postUrl: nextReel.permalink ?? null,
          pendingNextReel: false,
        },
      });
      bound += 1;
    }
  }

  return { checked, bound, failedAccounts: failures.length };
}

// Media ids already looked up and found not to be a new reel, so comments on
// old posts cost one Graph call per post, not one per comment.
const NOT_A_NEW_REEL = new Set<string>();
const NOT_A_NEW_REEL_MAX = 1000;

function rememberNotNewReel(mediaId: string) {
  if (NOT_A_NEW_REEL.size >= NOT_A_NEW_REEL_MAX) NOT_A_NEW_REEL.clear();
  NOT_A_NEW_REEL.add(mediaId);
}

/** Test hook: forget the media ids remembered as not new reels. */
export function resetNotNewReelCache() {
  NOT_A_NEW_REEL.clear();
}

/**
 * Bind pending "next reel" campaigns to the post a comment was left on, when
 * that post is a reel published after the campaign was created.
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
export async function bindPendingNextReelFromComment({
  instagramAccountId,
  accountConnectionId,
  mediaId,
}: {
  instagramAccountId: string;
  accountConnectionId?: string;
  mediaId: string;
}): Promise<number> {
  const scope = {
    ...(accountConnectionId ? { instagramAccountId: accountConnectionId } : {}),
    instagramAccount: { instagramId: instagramAccountId },
  };

  const pending = await prisma.automation.findMany({
    where: { ...scope, pendingNextReel: true },
    include: { instagramAccount: true },
    orderBy: { createdAt: "asc" },
  });
  if (pending.length === 0) return 0;
  if (NOT_A_NEW_REEL.has(mediaId)) return 0;

  // A post some campaign is already bound to is a known post, not a new reel.
  const alreadyBound = await prisma.automation.findFirst({
    where: { ...scope, postId: mediaId },
    select: { id: true },
  });
  if (alreadyBound) return 0;

  const account = pending[0].instagramAccount;
  if (!account || !hasInstagramCredentials(account)) return 0;

  let media: InstagramMedia | null;
  try {
    const context = await createInstagramContext(account);
    media = await getMediaById({ context, mediaId });
  } catch (error) {
    console.error("[attach-next-reel] media lookup failed", mediaId, error);
    return 0;
  }
  if (!media) return 0;
  const postedAt = new Date(media.timestamp);
  if (!isReel(media) || Number.isNaN(postedAt.getTime())) {
    rememberNotNewReel(mediaId);
    return 0;
  }
  // Older than every pending campaign: it can never become their next reel.
  if (pending.every((automation) => postedAt <= automation.createdAt)) {
    rememberNotNewReel(mediaId);
    return 0;
  }

  let bound = 0;
  for (const automation of pending) {
    if (postedAt <= automation.createdAt) continue;
    // Guard on pendingNextReel so a concurrent poll that already bound the
    // campaign to another reel is left alone.
    const result = await prisma.automation.updateMany({
      where: { id: automation.id, pendingNextReel: true },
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
