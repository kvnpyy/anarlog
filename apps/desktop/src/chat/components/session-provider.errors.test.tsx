import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { beginCloudsyncActivity, endCloudsyncActivity } from "@anlg/plugin-db";

import { ChatContent } from "./content";
import { ChatSession, type ChatSessionRenderProps } from "./session-provider";

import type { PersistedChatMessage } from "~/chat/store/persisted-messages";
import type { AnlgUIMessage } from "~/chat/types";

const mocks = vi.hoisted(() => ({
  createChatGroupWithMessage: vi.fn().mockResolvedValue(undefined),
  deleteChatMessage: vi.fn().mockResolvedValue(undefined),
  deleteChatMessagesExcept: vi.fn().mockResolvedValue(undefined),
  flushDatabaseWritesByPrefix: vi.fn().mockResolvedValue(undefined),
  getChatMessageGroupId: vi.fn().mockResolvedValue(null),
  persistedMessages: [] as PersistedChatMessage[],
  replaceChatMessage: vi.fn().mockResolvedValue(undefined),
  sendMessages: vi.fn(),
  setChatGroupTitleIfCurrent: vi.fn().mockResolvedValue(undefined),
  transport: {} as {
    sendMessages: (options: unknown) => Promise<unknown>;
    reconnectToStream: () => Promise<unknown>;
  },
  upsertChatMessage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/ai/hooks", () => ({
  useLanguageModel: () => undefined,
}));

vi.mock("@anlg/ui/components/ui/toast", () => ({
  sonnerToast: { error: vi.fn() },
}));

vi.mock("~/chat/context/use-chat-context-pipeline", () => ({
  useChatContextPipeline: () => ({
    contextEntities: [],
    pendingRefs: [],
  }),
}));

vi.mock("~/chat/store/queries", () => ({
  createChatGroupWithMessage: mocks.createChatGroupWithMessage,
  deleteChatMessage: mocks.deleteChatMessage,
  deleteChatMessagesExcept: mocks.deleteChatMessagesExcept,
  getChatMessageGroupId: mocks.getChatMessageGroupId,
  replaceChatMessage: mocks.replaceChatMessage,
  setChatGroupTitleIfCurrent: mocks.setChatGroupTitleIfCurrent,
  upsertChatMessage: mocks.upsertChatMessage,
  usePersistedChatMessages: () => mocks.persistedMessages,
}));

// Like the real hook, hand out a new transport object on every render.
vi.mock("~/chat/transport/use-transport", () => ({
  useTransport: () => ({
    transport: {
      sendMessages: (options: unknown) => mocks.transport.sendMessages(options),
      reconnectToStream: () => mocks.transport.reconnectToStream(),
    },
    isSystemPromptReady: true,
  }),
}));

vi.mock("./input", () => ({
  ChatMessageInput: ({
    disabled,
    isStreaming,
    onSendMessage,
  }: {
    disabled?: boolean;
    isStreaming?: boolean;
    onSendMessage: (
      content: string,
      parts: Array<{ type: "text"; text: string }>,
    ) => void;
  }) => (
    <button
      type="button"
      data-streaming={isStreaming ? "true" : "false"}
      disabled={disabled}
      onClick={() =>
        onSendMessage("Follow-up", [{ type: "text", text: "Follow-up" }])
      }
    >
      Send follow-up
    </button>
  ),
}));

vi.mock("./context-bar", () => ({
  ContextBar: () => null,
}));

vi.mock("~/chat/components/message/normal", () => ({
  NormalMessage: ({ message }: { message: AnlgUIMessage }) => (
    <p data-testid={`message-${message.role}`}>
      {message.parts
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("")}
    </p>
  ),
}));

vi.mock("~/contexts/shell", () => ({
  useShell: () => ({ chat: { mode: "FloatingOpen" } }),
}));

vi.mock("~/db/write-queue", () => ({
  flushDatabaseWritesByPrefix: mocks.flushDatabaseWritesByPrefix,
}));

vi.mock("~/shared/owner-user", () => ({
  useOwnerUserId: () => "owner-1",
}));

const userMessage: AnlgUIMessage = {
  id: "user-1",
  role: "user",
  parts: [{ type: "text", text: "Question" }],
};

function errorStream(errorText: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "start" });
      controller.enqueue({ type: "error", errorText });
      controller.close();
    },
  });
}

function textStream(text: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "start" });
      controller.enqueue({ type: "text-start", id: "t" });
      controller.enqueue({ type: "text-delta", id: "t", delta: text });
      controller.enqueue({ type: "text-end", id: "t" });
      controller.enqueue({ type: "finish" });
      controller.close();
    },
  });
}

function renderHarness() {
  let current: ChatSessionRenderProps | undefined;
  render(
    <ChatSession chatGroupId="group-1" sessionId="session-1" unstyled>
      {(props) => {
        current = props;
        return null;
      }}
    </ChatSession>,
  );
  return {
    get props() {
      if (!current) {
        throw new Error("ChatSession did not render");
      }
      return current;
    },
  };
}

describe("ChatSession model errors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(beginCloudsyncActivity).mockReset().mockResolvedValue(undefined);
    vi.mocked(endCloudsyncActivity).mockReset().mockResolvedValue(undefined);
    mocks.persistedMessages = [];
    mocks.sendMessages = vi.fn();
    mocks.transport = {
      sendMessages: mocks.sendMessages,
      reconnectToStream: vi.fn().mockResolvedValue(null),
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("ends in the error state with the provider's message", async () => {
    const message =
      "You've used today's included Acorn AI. It resets at midnight UTC.";
    mocks.sendMessages.mockResolvedValue(errorStream(message));
    const harness = renderHarness();

    harness.props.sendMessage(userMessage, { chatGroupId: "group-1" });

    await waitFor(() => expect(harness.props.status).toBe("error"));
    expect(harness.props.error?.message).toBe(message);
    expect(mocks.sendMessages).toHaveBeenCalledOnce();
  });

  it("ends in the error state when the request itself fails", async () => {
    mocks.sendMessages.mockRejectedValue(
      new Error("Couldn't reach Acorn's AI service."),
    );
    const harness = renderHarness();

    harness.props.sendMessage(userMessage, { chatGroupId: "group-1" });

    await waitFor(() => expect(harness.props.status).toBe("error"));
    expect(harness.props.error?.message).toBe(
      "Couldn't reach Acorn's AI service.",
    );
  });

  it("can retry after an error", async () => {
    mocks.sendMessages
      .mockResolvedValueOnce(errorStream("Rate limited"))
      .mockResolvedValueOnce(textStream("Recovered answer"));
    const harness = renderHarness();

    harness.props.sendMessage(userMessage, { chatGroupId: "group-1" });
    await waitFor(() => expect(harness.props.status).toBe("error"));

    harness.props.regenerate();

    await waitFor(() => expect(harness.props.status).toBe("ready"));
    expect(mocks.sendMessages).toHaveBeenCalledTimes(2);
    expect(harness.props.error).toBeUndefined();
    expect(JSON.stringify(harness.props.messages)).toContain(
      "Recovered answer",
    );
  });

  it("keeps chatting after an error", async () => {
    mocks.sendMessages
      .mockResolvedValueOnce(errorStream("Network error"))
      .mockResolvedValueOnce(textStream("Second answer"));
    const harness = renderHarness();

    harness.props.sendMessage(userMessage, { chatGroupId: "group-1" });
    await waitFor(() => expect(harness.props.status).toBe("error"));

    harness.props.sendMessage(
      { id: "user-2", role: "user", parts: [{ type: "text", text: "Again" }] },
      { chatGroupId: "group-1" },
    );

    await waitFor(() => expect(harness.props.status).toBe("ready"));
    expect(JSON.stringify(harness.props.messages)).toContain("Second answer");
  });

  describe("in the chat panel", () => {
    function renderPanel() {
      let sendCount = 0;
      render(
        <ChatSession chatGroupId="group-1" sessionId="session-1" unstyled>
          {(props) => (
            <ChatContent
              {...props}
              model={{} as never}
              handleSendMessage={(_content, parts, send) => {
                sendCount += 1;
                send(
                  { id: `user-${sendCount}`, role: "user", parts },
                  { chatGroupId: "group-1" },
                );
              }}
            />
          )}
        </ChatSession>,
      );
    }

    const thinking = () =>
      document.querySelector("[data-chat-thinking-status]");
    const input = () => screen.getByRole("button", { name: "Send follow-up" });

    it("leaves the thinking state and shows the key server's message", async () => {
      const message =
        "You've used today's included Acorn AI. It resets at midnight UTC, or add your own API key in Settings → AI.";
      let finishRequest!: () => void;
      mocks.sendMessages.mockReturnValue(
        new Promise<ReadableStream>((resolve) => {
          finishRequest = () => resolve(errorStream(message));
        }),
      );
      renderPanel();

      fireEvent.click(input());
      await waitFor(() => expect(thinking()).toBeTruthy());
      expect(input().dataset.streaming).toBe("true");

      finishRequest();

      expect(await screen.findByText(message)).toBeTruthy();
      expect(thinking()).toBeNull();
      expect(input().dataset.streaming).toBe("false");
      expect(screen.getByTestId("message-user").textContent).toBe("Follow-up");
    });

    it("retries from the error message", async () => {
      mocks.sendMessages
        .mockResolvedValueOnce(errorStream("Too many requests right now."))
        .mockResolvedValueOnce(textStream("Here is the answer."));
      renderPanel();

      fireEvent.click(input());
      await screen.findByText("Too many requests right now.");

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByText("Here is the answer.")).toBeTruthy();
      expect(screen.queryByText("Too many requests right now.")).toBeNull();
      expect(thinking()).toBeNull();
    });

    it("keeps chatting after an error", async () => {
      mocks.sendMessages
        .mockRejectedValueOnce(new Error("Couldn’t reach Acorn’s AI service."))
        .mockResolvedValueOnce(textStream("Back online."));
      renderPanel();

      fireEvent.click(input());
      await screen.findByText("Couldn’t reach Acorn’s AI service.");
      expect(thinking()).toBeNull();

      fireEvent.click(input());

      expect(await screen.findByText("Back online.")).toBeTruthy();
      expect(thinking()).toBeNull();
      expect(mocks.sendMessages).toHaveBeenCalledTimes(2);
    });
  });
});
