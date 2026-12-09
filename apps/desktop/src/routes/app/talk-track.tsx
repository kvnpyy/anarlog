import { createFileRoute } from "@tanstack/react-router";

import { TalkTrackScreen } from "~/meeting-float/talk-track-screen";

export const Route = createFileRoute("/app/talk-track")({
  component: TalkTrackScreen,
});
