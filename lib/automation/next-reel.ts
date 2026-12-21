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
