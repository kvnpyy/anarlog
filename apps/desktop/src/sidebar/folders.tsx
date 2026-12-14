import { Trans, useLingui } from "@lingui/react/macro";
import { FolderSimple, Sparkle } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { sonnerToast } from "@anlg/ui/components/ui/toast";
import { cn } from "@anlg/utils";

import { OrganizeFoldersDialog } from "./organize-folders-dialog";

import { clearFolderAssignments, useFolderSummaries } from "~/session/queries";
import { useNativeContextMenu } from "~/shared/hooks/useNativeContextMenu";
import { DestructiveConfirmationDialog } from "~/shared/ui/destructive-confirmation-dialog";
import { useFolderFilter } from "~/store/zustand/folder-filter";

export function SidebarFolders() {
  const { t } = useLingui();
  const folders = useFolderSummaries();
  const activeFolderPath = useFolderFilter((state) => state.activeFolderPath);
  const setActiveFolderPath = useFolderFilter(
    (state) => state.setActiveFolderPath,
  );
  const toggleActiveFolderPath = useFolderFilter(
    (state) => state.toggleActiveFolderPath,
  );
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [folderToDelete, setFolderToDelete] = useState<string | null>(null);
  const items = useMemo(
    () => [
      { path: null as string | null, count: null as number | null },
      ...folders,
    ],
    [folders],
  );

  const deleteMutation = useMutation({
    mutationFn: (folderPath: string) => clearFolderAssignments(folderPath),
    onSuccess: (cleared, folderPath) => {
      if (activeFolderPath && activeFolderPath === folderPath) {
        setActiveFolderPath(null);
      }
      setFolderToDelete(null);
      sonnerToast.success(
        cleared === 1
          ? t`Removed 1 meeting from its folder`
          : t`Removed ${cleared} meetings from "${folderPath}"`,
      );
    },
    onError: (error) => {
      sonnerToast.error(
        error instanceof Error ? error.message : t`Could not remove the folder`,
      );
    },
  });

  return (
    <div
      data-sidebar-folders
      className="border-border/70 shrink-0 border-b px-2 pb-2"
    >
      <div className="flex h-8 items-center gap-1 px-1">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs font-medium">
          <Trans>Folders</Trans>
        </span>
        <button
          type="button"
          aria-label={t`Organize meetings into folders`}
          title={t`Organize`}
          className={cn([
            "text-muted-foreground hover:bg-accent hover:text-foreground",
            "inline-flex size-6 shrink-0 items-center justify-center rounded-full transition-colors",
          ])}
          onClick={() => setOrganizeOpen(true)}
        >
          <Sparkle size={13} />
        </button>
      </div>
      <div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
        {items.map((item) => {
          const selected = item.path
            ? activeFolderPath === item.path
            : activeFolderPath === null;
          const label = item.path ?? t`All notes`;
          if (!item.path) {
            return (
              <button
                key="all-notes"
                type="button"
                aria-pressed={selected}
                className={cn([
                  "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left text-sm",
                  selected
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                ])}
                onClick={() => setActiveFolderPath(null)}
              >
                <FolderSimple
                  className="size-3.5 shrink-0 opacity-70"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">{label}</span>
              </button>
            );
          }

          return (
            <SidebarFolderItem
              key={item.path}
              path={item.path}
              count={item.count ?? 0}
              selected={selected}
              onSelect={() => toggleActiveFolderPath(item.path!)}
              onDelete={() => setFolderToDelete(item.path!)}
            />
          );
        })}
      </div>
      <OrganizeFoldersDialog
        open={organizeOpen}
        onOpenChange={setOrganizeOpen}
      />
      <DestructiveConfirmationDialog
        open={folderToDelete != null}
        onOpenChange={(open) => {
          if (!open) {
            setFolderToDelete(null);
          }
        }}
        title={t`Remove folder "${folderToDelete ?? ""}"?`}
        description={
          <Trans>
            Meetings in this folder stay in All notes. Only the folder label is
            removed.
          </Trans>
        }
        confirmLabel={t`Remove folder`}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (folderToDelete) {
            deleteMutation.mutate(folderToDelete);
          }
        }}
      />
    </div>
  );
}

function SidebarFolderItem({
  path,
  count,
  selected,
  onSelect,
  onDelete,
}: {
  path: string;
  count: number;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  const contextMenu = useMemo(
    () => [
      {
        id: `delete-folder-${path}`,
        text: t`Remove folder…`,
        action: onDelete,
      },
    ],
    [onDelete, path, t],
  );
  const showContextMenu = useNativeContextMenu(contextMenu);

  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cn([
        "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left text-sm",
        selected
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      ])}
      onClick={onSelect}
      onContextMenu={(event) => {
        onSelect();
        void showContextMenu(event);
      }}
    >
      <FolderSimple
        className="size-3.5 shrink-0 opacity-70"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate">{path}</span>
      <span className="text-muted-foreground text-[11px] tabular-nums">
        {count}
      </span>
    </button>
  );
}
