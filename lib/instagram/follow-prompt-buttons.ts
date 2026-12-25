import type { LinkButton } from "@/lib/meta/client";

type Env = Record<string, string | undefined>;

/**
 * The web_url button sent beside the follow prompt's "I'm following" postback
 * button, so people can open the account's profile and follow in one tap.
 *
 * On by default for every campaign. Environment:
 * - FOLLOW_PROMPT_PROFILE_BUTTON=off turns it off;
 * - FOLLOW_PROMPT_PROFILE_BUTTON_LABEL sets the title (default "Go to profile");
 * - FOLLOW_PROMPT_PROFILE_URL sets the link (default the connected account's
 *   profile, https://www.instagram.com/<username>/).
 */
export function followPromptLinkButtons(
  username: string | null | undefined,
  env: Env = process.env
): LinkButton[] {
  const toggle = env.FOLLOW_PROMPT_PROFILE_BUTTON?.trim().toLowerCase();
  if (toggle && ["off", "false", "0", "no"].includes(toggle)) return [];

  const title = env.FOLLOW_PROMPT_PROFILE_BUTTON_LABEL?.trim() || "Go to profile";
  const override = env.FOLLOW_PROMPT_PROFILE_URL?.trim();
  if (override) return [{ title, url: override }];

  const handle = username?.trim().replace(/^@/, "");
  if (!handle || !/^[A-Za-z0-9._]+$/.test(handle)) return [];
  return [{ title, url: `https://www.instagram.com/${handle}/` }];
}
