import { generateText } from "ai";
import { useEffect, useRef } from "react";

import {
  commands as windowsCommands,
  events as windowsEvents,
  type TalkTrackState,
} from "@anlg/plugin-windows";

import {
  applyTalkTrackLiveUpdate,
  buildTalkTrackPrompt,
  createTalkTrackHostState,
  createTalkTrackMeetingMetaLoader,
  markTalkTrackJudged,
  parseTalkTrackReply,
  recordTalkTrackShown,
  talkTrackGenerateRequestOptions,
  talkTrackJudgeDelayMs,
  talkTrackSampleReady,
  type TalkTrackHostState,
  type TalkTrackProfileContext,
  type TalkTrackSegment,
} from "./talk-track";

import { useLanguageModel } from "~/ai/hooks/useLLMConnection";
import { readUserProfile } from "~/chat/context/user-profile";
import { loadSessionContentSnapshot } from "~/session/content-queries";
import { setSettingValue } from "~/settings/queries";
import { useConfigValue, useConfigValues } from "~/shared/config";
import { useLatestRef } from "~/shared/hooks/useLatestRef";
import { useMountEffect } from "~/shared/hooks/useMountEffect";
import { listenerStore } from "~/store/zustand/listener/instance";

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

const PROFILE_KEYS = [
  "user_profile_name",
  "user_profile_role",
  "user_profile_department",
  "user_profile_context",
] as const;

type LiveSegment = TalkTrackSegment;

export function TalkTrackHost() {
  const enabled = useConfigValue("talk_tracks_enabled") !== false;
  const enabledRef = useLatestRef(enabled);
  const profileValues = useConfigValues([...PROFILE_KEYS]);
  const profileRef = useLatestRef(
    readUserProfile(profileValues) satisfies TalkTrackProfileContext,
  );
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

    let hostState: TalkTrackHostState = createTalkTrackHostState();
    const meetingMetaLoader = createTalkTrackMeetingMetaLoader((sessionId) =>
      loadSessionContentSnapshot(sessionId),
    );
    let judgeTimer: ReturnType<typeof setTimeout> | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let judgeGeneration = 0;

    const invalidateJudgeWork = () => {
      judgeGeneration += 1;
    };

    const clearJudgeTimer = () => {
      if (judgeTimer) {
        clearTimeout(judgeTimer);
        judgeTimer = null;
      }
    };

    const scheduleJudge = (delayMs: number) => {
      clearJudgeTimer();
      if (delayMs <= 0) {
        void judge();
        return;
      }
      judgeTimer = setTimeout(() => {
        void judge();
      }, delayMs);
    };

    const judge = async () => {
      const languageModel = talkTrackModel;
      const pending = hostState.pending;
      const now = Date.now();
      const segments = pending?.segments ?? [];
      if (
        cancelled ||
        introOpen.current ||
        !enabledRef.current ||
        !languageModel ||
        !pending
      ) {
        return;
      }
      if (
        !talkTrackSampleReady({
          segments,
          judgedRemoteEndMs: hostState.judgedRemoteEndMs,
          now,
          lastRemoteChangeAt: hostState.lastRemoteChangeAt,
          lastShownAt: hostState.lastShownAt,
        })
      ) {
        const delay = talkTrackJudgeDelayMs({
          now,
          lastRemoteChangeAt: hostState.lastRemoteChangeAt,
          lastShownAt: hostState.lastShownAt,
        });
        if (!cancelled && enabledRef.current && delay > 0) {
          scheduleJudge(delay);
        }
        return;
      }

      hostState = markTalkTrackJudged(hostState, segments);
      const generation = ++judgeGeneration;
      const sessionId = hostState.sessionId;
      try {
        if (!sessionId) {
          return;
        }
        const meeting = await meetingMetaLoader.resolveForJudge(
          sessionId,
          Date.now(),
        );
        if (
          cancelled ||
          generation !== judgeGeneration ||
          sessionId !== hostState.sessionId
        ) {
          return;
        }
        const { system, prompt, contextText } = buildTalkTrackPrompt({
          segments,
          profile: profileRef.current,
          meeting,
          priorTips: hostState.priorTips,
        });
        const result = await generateText({
          model: languageModel,
          ...talkTrackGenerateRequestOptions(),
          system,
          prompt,
        });
        if (
          cancelled ||
          generation !== judgeGeneration ||
          introOpen.current ||
          !enabledRef.current ||
          sessionId !== hostState.sessionId
        ) {
          return;
        }
        const line = parseTalkTrackReply(result.text, {
          contextText,
          priorTips: hostState.priorTips,
        });
        if (!line) {
          return;
        }
        hostState = recordTalkTrackShown(hostState, {
          segments,
          line,
          now: Date.now(),
        });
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
      if (cancelled || introOpen.current) {
        return;
      }
      if (!enabledRef.current) {
        invalidateJudgeWork();
        clearJudgeTimer();
        return;
      }
      const liveActive = state.live.status === "active";
      const sessionId = state.live.sessionId;
      const segments = state.liveSegments as LiveSegment[];
      if (
        hostState.sessionId &&
        sessionId &&
        hostState.sessionId !== sessionId
      ) {
        meetingMetaLoader.clear();
      }
      const update = applyTalkTrackLiveUpdate(hostState, {
        liveActive,
        sessionId,
        segments,
        now: Date.now(),
      });
      hostState = update.state;
      if (update.invalidateJudge) {
        invalidateJudgeWork();
      }
      if (!liveActive) {
        meetingMetaLoader.clear();
        clearJudgeTimer();
        if (shownTipId.current) {
          shownTipId.current = null;
          void hide();
        }
        return;
      }
      if (sessionId) {
        meetingMetaLoader.beginSession(sessionId);
      }
      if (update.resetTimers) {
        clearJudgeTimer();
      }
      if (update.scheduleJudgeInMs != null) {
        scheduleJudge(update.scheduleJudgeInMs);
      }
    });

    return () => {
      cancelled = true;
      invalidateJudgeWork();
      clearJudgeTimer();
      if (hideTimer) {
        clearTimeout(hideTimer);
      }
      unsubscribe();
      unlisteners.forEach((unlisten) => unlisten());
      meetingMetaLoader.clear();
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
