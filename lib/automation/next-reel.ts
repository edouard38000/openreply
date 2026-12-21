/**
 * The moment a "next reel" campaign starts waiting: its next reel is the first
 * reel posted after this. A campaign switched to "next reel" by an edit waits
 * from that edit, so a reel posted between its creation and the switch is
 * never taken for it.
 */
export function nextReelCutoff(campaign: {
  createdAt: Date;
  nextReelSince?: Date | null;
}): Date {
  return campaign.nextReelSince ?? campaign.createdAt;
}

/**
 * The nextReelSince to store when a campaign is saved: the save time when the
 * save switches it to "next reel" from another trigger, otherwise undefined
 * (leave the column as it is). Saving a campaign that is already waiting keeps
 * its cutoff, so an unrelated edit never pushes its next reel later.
 */
export function nextReelSinceOnSave(
  wasPending: boolean,
  willBePending: boolean | undefined,
  now: Date
): Date | undefined {
  return willBePending === true && !wasPending ? now : undefined;
}

export type TriggerScope = "specific" | "any" | "next";

/**
 * The trigger fields a campaign save sends. An edit of a campaign that was
 * already set to "next reel" when the form loaded sends none of them: the
 * campaign may have been bound to its reel since, and resending
 * pendingNextReel would unbind it and restart its wait.
 */
export function triggerFieldsForSave(
  scope: TriggerScope,
  loadedScope: TriggerScope | null,
  postId: string | null,
  postUrl: string | null
):
  | Record<string, never>
  | {
      postId: string | null;
      postUrl: string | null;
      matchAnyPost: boolean;
      pendingNextReel: boolean;
    } {
  if (scope === "next" && loadedScope === "next") return {};
  return {
    postId: scope === "specific" ? postId : null,
    postUrl: scope === "specific" ? postUrl : null,
    matchAnyPost: scope === "any",
    pendingNextReel: scope === "next",
  };
}
