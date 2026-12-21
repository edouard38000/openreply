import { describe, it, expect } from "vitest";
import { nextReelCutoff, nextReelSinceOnSave } from "../lib/automation/next-reel";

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

describe("nextReelCutoff", () => {
  it("is the switch time when there is one, else the creation time", () => {
    const createdAt = new Date("2026-12-10T08:00:00Z");
    expect(nextReelCutoff({ createdAt, nextReelSince: now })).toBe(now);
    expect(nextReelCutoff({ createdAt, nextReelSince: null })).toBe(createdAt);
    expect(nextReelCutoff({ createdAt })).toBe(createdAt);
  });
});
