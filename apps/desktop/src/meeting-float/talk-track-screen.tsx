import { useEffect, useState } from "react";

import {
  commands as windowsCommands,
  events as windowsEvents,
  type TalkTrackState,
} from "@anlg/plugin-windows";

import { TalkTrackCard } from "./talk-track-card";

export function TalkTrackScreen() {
  const [state, setState] = useState<TalkTrackState | null>(null);

  useEffect(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    void (async () => {
      const result = await windowsCommands.talkTrackCurrentState();
      if (cancelled || result.status === "error" || !result.data) {
        return;
      }
      setState(result.data);
    })();

    void windowsEvents.talkTrackOverlayState
      .listen((event) => {
        if (!cancelled) {
          setState(event.payload.state);
        }
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
          return;
        }
        unlisteners.push(unlisten);
      });

    return () => {
      cancelled = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  if (!state) {
    return <div className="h-screen w-screen bg-transparent" />;
  }

  return (
    <div className="h-screen w-screen bg-transparent">
      <TalkTrackCard
        kind={state.kind}
        cue={state.cue}
        line={state.line}
        enabled={state.enabled}
        onEnabledChange={(enabled) => {
          setState((current) => (current ? { ...current, enabled } : current));
          void windowsEvents.talkTrackEnabled.emit({ enabled });
        }}
        onDismiss={() => {
          void windowsEvents.talkTrackDismiss.emit({});
        }}
      />
    </div>
  );
}
