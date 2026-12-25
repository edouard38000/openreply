import { describe, it, expect } from "vitest";
import {
  nextReelCutoff,
  nextReelSinceOnSave,
  nextReelSinceOnSwitchOn,
  triggerFieldsForSave,
} from "../lib/automation/next-reel";

const now = new Date("2026-12-21T22:00:00Z");

describe("nextReelSinceOnSave", () => {
  it("starts the wait when a save switches the campaign to next reel", () => {
    expect(nextReelSinceOnSave(false, true, now)).toBe(now);
  });

  it("keeps the wait of a campaign already waiting", () => {
    expect(nextReelSinceOnSave(true, true, now)).toBeUndefined();
  });

  it("leaves the column alone when the save is not about next reel", () => {
    expect(nextReelSinceOnSave(false, undefined, now)).toBeUndefined();
    expect(nextReelSinceOnSave(true, false, now)).toBeUndefined();
    expect(nextReelSinceOnSave(false, false, now)).toBeUndefined();
  });
});

describe("nextReelSinceOnSwitchOn", () => {
  const paused = { isActive: false, pendingNextReel: true };
  const twelveHoursBack = new Date("2026-12-21T10:00:00Z");

  it("looks 12 hours back when a waiting campaign is switched on", () => {
    expect(nextReelSinceOnSwitchOn(paused, { isActive: true }, now)).toEqual(twelveHoursBack);
  });

  it("looks 12 hours back when one save sets it to next reel and switches it on", () => {
    expect(
      nextReelSinceOnSwitchOn(
        { ...paused, pendingNextReel: false },
        { isActive: true, pendingNextReel: true },
        now
      )
    ).toEqual(twelveHoursBack);
  });

  it("keeps the wait of a campaign that was already on", () => {
    // The campaign editor sends isActive with every save.
    expect(
      nextReelSinceOnSwitchOn({ ...paused, isActive: true }, { isActive: true }, now)
    ).toBeUndefined();
  });

  it("leaves the column alone when the save does not switch a waiting campaign on", () => {
    expect(nextReelSinceOnSwitchOn(paused, {}, now)).toBeUndefined();
    expect(nextReelSinceOnSwitchOn(paused, { isActive: false }, now)).toBeUndefined();
    expect(
      nextReelSinceOnSwitchOn({ ...paused, pendingNextReel: false }, { isActive: true }, now)
    ).toBeUndefined();
    expect(
      nextReelSinceOnSwitchOn(paused, { isActive: true, pendingNextReel: false }, now)
    ).toBeUndefined();
  });
});

describe("nextReelCutoff", () => {
  it("is the switch time when there is one, else the creation time", () => {
    const createdAt = new Date("2026-12-10T08:00:00Z");
    expect(nextReelCutoff({ createdAt, nextReelSince: now })).toBe(now);
    expect(nextReelCutoff({ createdAt, nextReelSince: null })).toBe(createdAt);
    expect(nextReelCutoff({ createdAt })).toBe(createdAt);
  });
});

describe("triggerFieldsForSave", () => {
  it("sends nothing when an edit keeps a campaign that loaded as next reel", () => {
    // It may have been bound to its reel while the form was open.
    expect(triggerFieldsForSave("next", "next", null, null)).toEqual({});
  });

  it("switches a campaign to next reel when it loaded on a post", () => {
    expect(triggerFieldsForSave("next", "specific", "p1", "u1")).toEqual({
      postId: null,
      postUrl: null,
      matchAnyPost: false,
      pendingNextReel: true,
    });
  });

  it("creates a next reel campaign", () => {
    expect(triggerFieldsForSave("next", null, null, null)).toMatchObject({
      pendingNextReel: true,
    });
  });

  it("moves a next reel campaign onto a post", () => {
    expect(triggerFieldsForSave("specific", "next", "p1", "u1")).toEqual({
      postId: "p1",
      postUrl: "u1",
      matchAnyPost: false,
      pendingNextReel: false,
    });
  });
});
