-- When a campaign was last switched to "next reel". Null on campaigns created
-- that way and never switched since: their next reel counts from createdAt.
ALTER TABLE "Automation" ADD COLUMN "nextReelSince" TIMESTAMP(3);
