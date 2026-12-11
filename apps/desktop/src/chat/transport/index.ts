import {
  type ChatTransport,
  convertToModelMessages,
  createUIMessageStream,
  type LanguageModel,
  smoothStream,
  stepCountIs,
  ToolLoopAgent,
  type ToolSet,
} from "ai";

import {
  type SessionContext,
  commands as templateCommands,
} from "@anlg/plugin-template";

import type { ContextRef } from "../context/entities";
import { getRecentLiveTranscriptContext } from "../context/live-transcript-snippet";
import { extractContextRefsFromMessages } from "../context/refs";
import { CONTEXT_TEXT_FIELD } from "../tools/context-text";
import type { AnlgUIMessage } from "../types";
import { chatErrorMessage } from "./error-message";
import {
  getMeetingIdsFromSearchOutput,
  hasContextText,
  isRecord,
  isToolOutputPart,
  MAX_TOOL_STEPS,
  MESSAGE_WINDOW_SIZE,
  MESSAGE_WINDOW_THRESHOLD,
  type ToolOutputPart,
} from "./helpers";

import { trackAnalyticsEvent } from "~/analytics";
import { questionNeedsSmarterModel, textFromUiMessage } from "~/chat/analysis";
import {
  draftUsesOtherPartyVoice,
  isEmailDraftRequest,
} from "~/chat/meeting-preface";

export type ResolvedChatContext =
  | { kind: "session"; context: SessionContext }
  | { kind: "text"; text: string };

export type ChatTurnPolicy = {
  dealAnalysisModel?: LanguageModel | null;
  senderName?: string | null;
  loadPreface?: (
    sessionIds: string[],
    userTexts: string[],
  ) => Promise<string | null>;
  reserveTurn?: () => Promise<
    { allowed: true } | { allowed: false; message: string }
  >;
};

export class CustomChatTransport implements ChatTransport<AnlgUIMessage> {
  constructor(
    private model: LanguageModel,
    private tools: ToolSet,
    private systemPrompt?: string,
    private resolveContextRef?: (
      ref: ContextRef,
    ) => Promise<ResolvedChatContext | null>,
    private policy?: ChatTurnPolicy,
  ) {}

  private async renderContextBlock(
    contextRefs: ContextRef[],
    cache: Map<string, string | null>,
  ): Promise<string | null> {
    if (!this.resolveContextRef || contextRefs.length === 0) {
      return null;
    }

    const cacheKey = JSON.stringify(contextRefs);
    if (cache.has(cacheKey)) {
      return cache.get(cacheKey) ?? null;
    }

    const seen = new Set<string>();
    const sessionContexts: SessionContext[] = [];
    const textContexts: string[] = [];
    for (const ref of contextRefs) {
      if (seen.has(ref.key)) continue;
      seen.add(ref.key);
      const context = await this.resolveContextRef(ref);
      if (!context) {
        continue;
      }

      if (context.kind === "session") {
        sessionContexts.push(context.context);
      } else if (context.text.trim()) {
        textContexts.push(context.text.trim());
      }
    }

    if (sessionContexts.length === 0 && textContexts.length === 0) {
      cache.set(cacheKey, null);
      return null;
    }

    const blocks: string[] = [];

    if (sessionContexts.length > 0) {
      // Rendered by Rust-side template engine via Tauri plugin
      const rendered = await templateCommands.render({
        contextBlock: { contexts: sessionContexts },
      });
      if (rendered.status === "ok" && rendered.data.trim()) {
        blocks.push(rendered.data.trim());
      }
    }

    if (textContexts.length > 0) {
      blocks.push(textContexts.join("\n\n"));
    }

    const result = blocks.length > 0 ? blocks.join("\n\n") : null;
    cache.set(cacheKey, result);
    return result;
  }

  private async hydrateMeetingSearchOutput(
    output: unknown,
    cache: Map<string, string | null>,
  ): Promise<unknown> {
    const sessionIds = getMeetingIdsFromSearchOutput(output);
    if (sessionIds.length === 0) return output;

    const refs: ContextRef[] = sessionIds.map((sessionId) => ({
      kind: "session" as const,
      key: `session:search:${sessionId}`,
      source: "tool" as const,
      sessionId,
    }));

    const contextText = await this.renderContextBlock(refs, cache);
    if (!contextText) return output;

    return {
      ...(isRecord(output) ? output : {}),
      [CONTEXT_TEXT_FIELD]: contextText,
    };
  }

  private async expandSearchMeetingsOutput(
    part: ToolOutputPart,
    cache: Map<string, string | null>,
  ): Promise<ToolOutputPart> {
    if (hasContextText(part.output)) {
      return part;
    }

    const output = await this.hydrateMeetingSearchOutput(part.output, cache);
    if (output === part.output) return part;

    return {
      ...part,
      output,
    };
  }

  private buildHydratingToolSet(cache: Map<string, string | null>): ToolSet {
    const meetingSearchTool = this.tools.search_meetings;
    if (!meetingSearchTool || typeof meetingSearchTool !== "object") {
      return this.tools;
    }

    const execute = (
      meetingSearchTool as {
        execute?: (...args: unknown[]) => Promise<unknown>;
      }
    ).execute;
    if (typeof execute !== "function") {
      return this.tools;
    }

    return {
      ...this.tools,
      search_meetings: {
        ...meetingSearchTool,
        execute: async (...args: unknown[]) => {
          const output = await execute(...args);
          if (hasContextText(output)) {
            return output;
          }
          return this.hydrateMeetingSearchOutput(output, cache);
        },
      },
    };
  }

  sendMessages: ChatTransport<AnlgUIMessage>["sendMessages"] = async (
    options,
  ) => {
    try {
      return await this.streamMessages(options);
    } catch (error) {
      if (options.abortSignal?.aborted) {
        throw error;
      }
      throw Object.assign(new Error(chatErrorMessage(error)), { cause: error });
    }
  };

  private streamMessages = async (
    options: Parameters<ChatTransport<AnlgUIMessage>["sendMessages"]>[0],
  ) => {
    const cache = new Map<string, string | null>();
    const tools = this.buildHydratingToolSet(cache);

    const effectiveContextRefs = extractContextRefsFromMessages(
      options.messages,
    );
    const persistedContextBlock = await this.renderContextBlock(
      effectiveContextRefs,
      cache,
    );

    let lastUserMessageIndex = -1;
    for (let i = options.messages.length - 1; i >= 0; i -= 1) {
      if (options.messages[i]?.role === "user") {
        lastUserMessageIndex = i;
        break;
      }
    }

    const liveTranscriptBlocks = collectLiveTranscriptBlocks(
      effectiveContextRefs,
      lastUserMessageIndex === -1
        ? undefined
        : options.messages[lastUserMessageIndex]?.metadata?.transcriptWindowMs,
    );
    const userTexts = options.messages.flatMap((message) =>
      message.role === "user" ? [textFromUiMessage(message)] : [],
    );
    const sessionIds = effectiveContextRefs.flatMap((ref) =>
      ref.kind === "session" ? [ref.sessionId] : [],
    );
    const preface = this.policy?.loadPreface
      ? await this.policy.loadPreface(sessionIds, userTexts)
      : null;
    const effectiveContextBlock = joinContextBlocks([
      preface,
      persistedContextBlock,
      ...liveTranscriptBlocks,
    ]);

    if (this.policy?.reserveTurn) {
      const decision = await this.policy.reserveTurn();
      if (!decision.allowed) {
        return createUIMessageStream<AnlgUIMessage>({
          originalMessages: options.messages,
          execute: ({ writer }) => {
            const id = "ai-usage-limit";
            writer.write({ type: "text-start", id });
            writer.write({ type: "text-delta", id, delta: decision.message });
            writer.write({ type: "text-end", id });
          },
        });
      }
    }

    const lastUserText =
      lastUserMessageIndex === -1
        ? ""
        : textFromUiMessage(options.messages[lastUserMessageIndex] ?? {});
    const model =
      this.policy?.dealAnalysisModel && questionNeedsSmarterModel(lastUserText)
        ? this.policy.dealAnalysisModel
        : this.model;

    const agent = new ToolLoopAgent({
      model,
      instructions: this.systemPrompt,
      tools,
      stopWhen: stepCountIs(MAX_TOOL_STEPS),
      prepareStep: async ({ messages }) => {
        if (messages.length > MESSAGE_WINDOW_THRESHOLD) {
          return { messages: messages.slice(-MESSAGE_WINDOW_SIZE) };
        }
        return {};
      },
    });

    const messagesWithContext: AnlgUIMessage[] = [];

    for (const [index, msg] of options.messages.entries()) {
      const modelMessage = applyHiddenModelPrompt(msg);
      if (msg.role === "user") {
        if (
          !effectiveContextBlock ||
          lastUserMessageIndex === -1 ||
          index !== lastUserMessageIndex
        ) {
          messagesWithContext.push(modelMessage);
          continue;
        }

        messagesWithContext.push({
          ...modelMessage,
          parts: [
            { type: "text" as const, text: `${effectiveContextBlock}\n\n` },
            ...modelMessage.parts,
          ],
        });
      } else if (msg.role === "assistant") {
        const expandedParts = await Promise.all(
          msg.parts.map((part) => {
            if (
              isToolOutputPart(part) &&
              (part.type === "tool-search_meetings" ||
                part.type === "tool-search_sessions")
            ) {
              return this.expandSearchMeetingsOutput(part, cache);
            }
            return part;
          }),
        );
        messagesWithContext.push({
          ...msg,
          parts: expandedParts as AnlgUIMessage["parts"],
        });
      } else {
        messagesWithContext.push(msg);
      }
    }

    const modelMessages = await convertToModelMessages(messagesWithContext);
    const senderName = this.policy?.senderName?.trim() ?? "";
    if (isEmailDraftRequest(lastUserText) && senderName) {
      const first = await agent.generate({
        messages: modelMessages,
        abortSignal: options.abortSignal,
      });
      let text = first.text.trim();
      if (
        draftUsesOtherPartyVoice(text, effectiveContextBlock ?? "", senderName)
      ) {
        const retry = await agent.generate({
          messages: await convertToModelMessages([
            ...messagesWithContext,
            {
              id: "wrong-voice-draft",
              role: "assistant",
              parts: [{ type: "text", text }],
            },
            {
              id: "wrong-voice-retry",
              role: "user",
              parts: [
                {
                  type: "text",
                  text: `That draft is in a recipient's voice. Rewrite it so ${senderName} is the only sender. Address the other people as you.`,
                },
              ],
            },
          ]),
          abortSignal: options.abortSignal,
        });
        text = retry.text.trim() || text;
      }
      return textOnlyUiMessageStream(text, options.messages);
    }

    const result = await agent.stream({
      messages: modelMessages,
      abortSignal: options.abortSignal,
      experimental_transform: smoothStream({
        chunking: "line",
        delayInMs: 250,
      }),
    });

    return result.toUIMessageStream({
      originalMessages: options.messages,
      messageMetadata: ({ part }: { part: { type: string } }) => {
        if (part.type === "start") {
          return { createdAt: Date.now() };
        }
      },
      onError: (error: unknown) => {
        console.error(error);
        trackAnalyticsEvent("chat_response_failed", {
          failure_stage: "response_stream",
        });
        return chatErrorMessage(error);
      },
    });
  };

  reconnectToStream: ChatTransport<AnlgUIMessage>["reconnectToStream"] =
    async () => {
      return null;
    };
}

function textOnlyUiMessageStream(
  text: string,
  originalMessages: AnlgUIMessage[],
) {
  return createUIMessageStream<AnlgUIMessage>({
    originalMessages,
    execute: ({ writer }) => {
      const id = "meeting-reply";
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: text });
      writer.write({ type: "text-end", id });
    },
  });
}

function collectLiveTranscriptBlocks(
  contextRefs: ContextRef[],
  windowMs?: number,
): string[] {
  const seen = new Set<string>();
  const blocks: string[] = [];

  for (const ref of contextRefs) {
    if (ref.kind !== "session" || seen.has(ref.sessionId)) {
      continue;
    }

    seen.add(ref.sessionId);
    const block = getRecentLiveTranscriptContext(ref.sessionId, windowMs);
    if (block) {
      blocks.push(block);
    }
  }

  return blocks;
}

function joinContextBlocks(blocks: Array<string | null>): string | null {
  const merged = blocks.filter((block): block is string => Boolean(block));
  return merged.length > 0 ? merged.join("\n\n") : null;
}

export function applyHiddenModelPrompt(message: AnlgUIMessage): AnlgUIMessage {
  if (message.role !== "user") {
    return message;
  }

  const modelPrompt = message.metadata?.modelPrompt?.trim();
  if (!modelPrompt) {
    return message;
  }

  let replaced = false;
  const parts = message.parts.map((part) => {
    if (part.type !== "text" || replaced) {
      return part;
    }
    replaced = true;
    return { ...part, text: modelPrompt };
  });

  return { ...message, parts };
}
