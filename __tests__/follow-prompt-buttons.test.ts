import { afterEach, describe, expect, it, vi } from "vitest";
import { followPromptLinkButtons } from "@/lib/instagram/follow-prompt-buttons";
import {
  postbackWithLinkButtons,
  sendDirectMessageWithButton,
  sendPrivateReplyWithButton,
} from "@/lib/meta/client";

describe("follow prompt profile button", () => {
  it("links to the connected account's profile by default", () => {
    expect(followPromptLinkButtons("creator", {})).toEqual([
      { title: "Go to profile", url: "https://www.instagram.com/creator/" },
    ]);
    expect(followPromptLinkButtons("@some.user_1", {})[0].url).toBe(
      "https://www.instagram.com/some.user_1/"
    );
  });

  it("takes the label and URL from the environment", () => {
    expect(
      followPromptLinkButtons("ignored", {
        FOLLOW_PROMPT_PROFILE_BUTTON_LABEL: "Follow me",
        FOLLOW_PROMPT_PROFILE_URL: "https://instagram.com/other",
      })
    ).toEqual([{ title: "Follow me", url: "https://instagram.com/other" }]);
  });

  it("can be turned off, and skips unusable usernames", () => {
    expect(followPromptLinkButtons("a", { FOLLOW_PROMPT_PROFILE_BUTTON: "off" })).toEqual([]);
    expect(followPromptLinkButtons("", {})).toEqual([]);
    expect(followPromptLinkButtons("bad/name?x", {})).toEqual([]);
  });

  it("puts the postback first and caps the template at 3 buttons", () => {
    const link = { title: "Go to profile", url: "https://www.instagram.com/x/" };
    expect(postbackWithLinkButtons("i'm following", "followcheck:a", [link])).toEqual([
      { type: "postback", title: "i'm following", payload: "followcheck:a" },
      { type: "web_url", url: link.url, title: "Go to profile" },
    ]);
    expect(postbackWithLinkButtons("t", "p", [link, link, link])).toHaveLength(3);
    expect(postbackWithLinkButtons("t", "p")).toHaveLength(1);
  });
});

describe("Meta follow prompt sends", () => {
  const fetchMock = vi.fn();
  afterEach(() => vi.unstubAllGlobals());

  function sentButtons() {
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    return body.message.attachment.payload.buttons;
  }

  it.each([
    ["DM", sendDirectMessageWithButton],
    ["private reply", sendPrivateReplyWithButton],
  ])("%s carries both buttons", async (_name, send) => {
    fetchMock.mockReset().mockResolvedValue(
      new Response(JSON.stringify({ recipient_id: "r", message_id: "m" }))
    );
    vi.stubGlobal("fetch", fetchMock);
    await send("token", "ig", "target", "follow me", "i'm following", "followcheck:a", [
      { title: "Go to profile", url: "https://www.instagram.com/creator/" },
    ]);
    expect(sentButtons()).toEqual([
      { type: "postback", title: "i'm following", payload: "followcheck:a" },
      {
        type: "web_url",
        url: "https://www.instagram.com/creator/",
        title: "Go to profile",
      },
    ]);
  });
});
