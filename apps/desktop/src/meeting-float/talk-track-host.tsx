import { generateText } from "ai";
import { useEffect, useRef } from "react";

import {
  commands as windowsCommands,
  events as windowsEvents,
  type TalkTrackState,
} from "@anlg/plugin-windows";

import { isOtherSpeakerChannel, talkTrackForLine } from "./talk-track";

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

    const unsubscribe = listenerStore.subscribe((state) => {
      if (cancelled || introOpen.current || !enabledRef.current) {
        return;
      }
      if (state.live.status !== "active") {
        if (shownTipId.current) {
          shownTipId.current = null;
          void hide();
        }
        return;
      }

      const segment = [...(state.liveSegments as LiveSegment[])]
        .reverse()
        .find(
          (item) =>
            item.text.trim().length > 0 &&
            isOtherSpeakerChannel(item.key?.channel),
        );
      if (!segment || segment.id === shownTipId.current) {
        return;
      }

      const tip = talkTrackForLine(segment.id, segment.text);
      if (!tip) {
        return;
      }

      shownTipId.current = tip.id;
      publish({
        kind: "tip",
        cue: tip.cue,
        line: tip.line,
        enabled: true,
      });

      const languageModel = talkTrackModel;
      if (!languageModel) {
        return;
      }

      void generateText({
        model: languageModel,
        maxRetries: 0,
        maxOutputTokens: 40,
        system:
          "Write one short sentence the user can say next on a live call. No quotes or preamble.",
        prompt: `They just said: ${segment.text}\nSituation: ${tip.cue}`,
      })
        .then((result) => {
          const line = result.text.replace(/\s+/g, " ").trim();
          if (!line || shownTipId.current !== tip.id || introOpen.current) {
            return;
          }
          publish({
            kind: "tip",
            cue: tip.cue,
            line,
            enabled: true,
          });
        })
        .catch((error) => {
          console.error("[talk-track] failed to write a line", error);
        });
    });

    return () => {
      cancelled = true;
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
