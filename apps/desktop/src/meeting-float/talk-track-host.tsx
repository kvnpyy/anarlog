import { generateText } from "ai";
import { useEffect, useRef } from "react";

import {
  commands as windowsCommands,
  events as windowsEvents,
  type TalkTrackState,
} from "@anlg/plugin-windows";

import {
  isOtherSpeakerChannel,
  isRecorderChannel,
  parseTalkTrackReply,
  TALK_TRACK_COOLDOWN_MS,
  TALK_TRACK_QUIET_MS,
  talkTrackSampleReady,
} from "./talk-track";

import { useLanguageModel } from "~/ai/hooks/useLLMConnection";
import { setSettingValue } from "~/settings/queries";
import { useConfigValue } from "~/shared/config";
import { useLatestRef } from "~/shared/hooks/useLatestRef";
import { useMountEffect } from "~/shared/hooks/useMountEffect";
import { listenerStore } from "~/store/zustand/listener/instance";

// The host is mounted with the shell, outside AuthProvider. The model hook
// throws there, which blanks the whole window. The layout sets this once
// sign-in context exists.
let talkTrackModel: ReturnType<typeof useLanguageModel> = null;

export function TalkTrackModelBridge() {
  const model = useLanguageModel();

  useEffect(() => {
    talkTrackModel = model;
    return () => {
      if (talkTrackModel === model) {
        talkTrackModel = null;
      }
    };
  }, [model]);

  return null;
}

const INTRO_SEEN_KEY = "acorn:talk-tracks-intro-seen";

type LiveSegment = {
  id: string;
  text: string;
  key?: { channel?: string };
};

export function TalkTrackHost() {
  const enabled = useConfigValue("talk_tracks_enabled") !== false;
  const enabledRef = useLatestRef(enabled);
  const introOpen = useRef(false);
  const shownTipId = useRef<string | null>(null);

  const publish = async (state: TalkTrackState) => {
    await windowsCommands.talkTrackUpdate(state);
  };
  const hide = async () => {
    await windowsCommands.talkTrackHide();
  };

  useMountEffect(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    void windowsEvents.talkTrackDismiss
      .listen(() => {
        if (introOpen.current) {
          introOpen.current = false;
          try {
            localStorage.setItem(INTRO_SEEN_KEY, "1");
          } catch {
            // The card can still close if storage is unavailable.
          }
        }
        shownTipId.current = null;
        void hide();
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
          return;
        }
        unlisteners.push(unlisten);
      });

    void windowsEvents.talkTrackEnabled
      .listen(({ payload }) => {
        void setSettingValue("talk_tracks_enabled", payload.enabled);
        if (!payload.enabled && !introOpen.current) {
          void hide();
        }
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
          return;
        }
        unlisteners.push(unlisten);
      });

    let introSeen = true;
    try {
      introSeen = localStorage.getItem(INTRO_SEEN_KEY) === "1";
    } catch {
      introSeen = true;
    }
    if (!introSeen) {
      introOpen.current = true;
      publish({
        kind: "intro",
        cue: "",
        line: "",
        enabled: enabledRef.current,
      });
    }

    let judgedText = "";
    let pendingText = "";
    let pendingRecorder = "";
    let lastChangeAt = 0;
    let lastShownAt = 0;
    let judgeTimer: ReturnType<typeof setTimeout> | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let judgeGeneration = 0;

    const clearJudgeTimer = () => {
      if (judgeTimer) {
        clearTimeout(judgeTimer);
        judgeTimer = null;
      }
    };

    const judge = async () => {
      const languageModel = talkTrackModel;
      const text = pendingText;
      const recorder = pendingRecorder;
      const now = Date.now();
      if (
        cancelled ||
        introOpen.current ||
        !enabledRef.current ||
        !languageModel ||
        !talkTrackSampleReady({
          text,
          judgedText,
          now,
          lastChangeAt,
          lastShownAt,
        })
      ) {
        const cooldownLeft =
          lastShownAt > 0 ? TALK_TRACK_COOLDOWN_MS - (now - lastShownAt) : 0;
        if (!cancelled && enabledRef.current && cooldownLeft > 0) {
          judgeTimer = setTimeout(() => {
            void judge();
          }, cooldownLeft);
        } else if (
          !cancelled &&
          enabledRef.current &&
          now - lastChangeAt < TALK_TRACK_QUIET_MS
        ) {
          judgeTimer = setTimeout(() => {
            void judge();
          }, TALK_TRACK_QUIET_MS);
        }
        return;
      }

      judgedText = text;
      const generation = ++judgeGeneration;
      try {
        const result = await generateText({
          model: languageModel,
          maxRetries: 0,
          maxOutputTokens: 28,
          system:
            "You help the person recording a live call. Reply with exactly NONE when nothing important was missed. Otherwise reply with one sentence of at most 14 words they could say to clarify or confirm something they skipped. No quotes or preamble.",
          prompt: `Other person: ${text}\nPerson recording: ${recorder || "(nothing recent)"}`,
        });
        const line = parseTalkTrackReply(result.text);
        if (
          !line ||
          cancelled ||
          generation !== judgeGeneration ||
          introOpen.current ||
          !enabledRef.current
        ) {
          return;
        }
        lastShownAt = Date.now();
        shownTipId.current = String(generation);
        await publish({
          kind: "tip",
          cue: "",
          line,
          enabled: true,
        });
        if (hideTimer) {
          clearTimeout(hideTimer);
        }
        hideTimer = setTimeout(() => {
          if (shownTipId.current === String(generation)) {
            shownTipId.current = null;
            void hide();
          }
        }, 18_000);
      } catch (error) {
        console.error("[talk-track] failed to judge the call", error);
      }
    };

    const unsubscribe = listenerStore.subscribe((state) => {
      if (cancelled || introOpen.current || !enabledRef.current) {
        return;
      }
      if (state.live.status !== "active") {
        clearJudgeTimer();
        pendingText = "";
        pendingRecorder = "";
        judgedText = "";
        if (shownTipId.current) {
          shownTipId.current = null;
          void hide();
        }
        return;
      }

      const segments = state.liveSegments as LiveSegment[];
      const text = transcriptFor(segments, isOtherSpeakerChannel);
      const recorder = transcriptFor(segments, isRecorderChannel);
      if (text === pendingText) {
        return;
      }
      pendingText = text;
      pendingRecorder = recorder;
      lastChangeAt = Date.now();
      clearJudgeTimer();
      judgeTimer = setTimeout(() => {
        void judge();
      }, TALK_TRACK_QUIET_MS);
    });

    return () => {
      cancelled = true;
      judgeGeneration += 1;
      clearJudgeTimer();
      if (hideTimer) {
        clearTimeout(hideTimer);
      }
      unsubscribe();
      unlisteners.forEach((unlisten) => unlisten());
      void hide();
    };
  });

  useEffect(() => {
    if (!enabled && !introOpen.current && shownTipId.current) {
      shownTipId.current = null;
      void hide();
    }
  }, [enabled]);

  return null;
}

function transcriptFor(
  segments: LiveSegment[],
  include: (channel: string | undefined) => boolean,
) {
  return segments
    .filter(
      (segment) =>
        include(segment.key?.channel) && segment.text.trim().length > 0,
    )
    .map((segment) => segment.text.replace(/\s+/g, " ").trim())
    .join(" ")
    .slice(-700);
}
