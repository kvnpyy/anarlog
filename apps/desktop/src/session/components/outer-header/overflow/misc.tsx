import { CircleNotch, FolderOpen } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { platform } from "@tauri-apps/plugin-os";

import { DropdownMenuItem } from "@anlg/ui/components/ui/dropdown-menu";

import { openMeetingFolder } from "~/session/meeting-files";

export function ShowInFolder({ sessionId }: { sessionId: string }) {
  const label = platform() === "macos" ? "Show in Finder" : "Show in folder";
  const { mutate, isPending } = useMutation({
    mutationFn: () => openMeetingFolder(sessionId),
  });

  return (
    <DropdownMenuItem
      onClick={(e) => {
        e.preventDefault();
        mutate();
      }}
      disabled={isPending}
      className="cursor-pointer"
    >
      {isPending ? (
        <CircleNotch className="animate-spin" />
      ) : (
        <FolderOpen data-testid="show-in-folder-icon" />
      )}
      <span>{isPending ? "Opening..." : label}</span>
    </DropdownMenuItem>
  );
}
