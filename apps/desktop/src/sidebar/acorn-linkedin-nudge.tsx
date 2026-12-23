import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { CircleNotch, LinkedinLogo, X } from "@phosphor-icons/react";

import { Button } from "@anlg/ui/components/ui/button";
import { cn } from "@anlg/utils";

import { useBillingAccess } from "~/auth/billing-context";
import { useSetSettingValues } from "~/settings/queries";
import { useAcornLinkedInFollow } from "~/shared/acorn-linkedin-follow";
import { shouldShowAcornLinkedInNudge } from "~/shared/acorn-linkedin-nudge";
import { useConfigValues } from "~/shared/config";
import { PRODUCT_NAME } from "~/shared/product";

export function AcornLinkedInSidebarNudge() {
  const { isPro, isReady: isBillingReady } = useBillingAccess();
  const {
    acorn_linkedin_granted_at: linkedinGrantedAt,
    acorn_linkedin_nudge_dismissed_at: nudgeDismissedAt,
  } = useConfigValues([
    "acorn_linkedin_granted_at",
    "acorn_linkedin_nudge_dismissed_at",
  ]);
  const setSettingValues = useSetSettingValues();
  const follow = useAcornLinkedInFollow();

  const granted = Boolean(linkedinGrantedAt) || follow.isSuccess;
  const eligible = shouldShowAcornLinkedInNudge({
    isBillingReady,
    isPro,
    linkedinGrantedAt,
    nudgeDismissedAt,
  });

  if (granted || (!eligible && !follow.isPending)) {
    return null;
  }

  return (
    <div
      data-testid="acorn-linkedin-sidebar-nudge"
      className={cn([
        "group/linkedin-nudge border-border/70 bg-muted/30",
        "mx-2 mb-1 rounded-xl border p-3",
        "animate-linkedin-nudge-card-soft hover:[animation-play-state:paused]",
        "motion-reduce:animate-none",
      ])}
    >
      <div className="flex items-start gap-2">
        <span
          aria-hidden="true"
          className={cn([
            "flex size-8 shrink-0 items-center justify-center rounded-lg",
            "bg-[#0A66C2]/10 text-[#0A66C2]",
            "animate-linkedin-nudge-glow",
            "group-hover/linkedin-nudge:[animation-play-state:paused]",
            "motion-reduce:animate-none",
          ])}
        >
          <LinkedinLogo size={18} weight="fill" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm leading-5 font-medium">
            <Trans>Unlock 1 free month of Pro</Trans>
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs leading-4">
            <Trans>Just follow {PRODUCT_NAME} on LinkedIn.</Trans>
          </p>
          {follow.isPending ? (
            <p className="text-muted-foreground mt-2 flex items-center gap-2 text-xs">
              <CircleNotch
                className="size-3.5 animate-spin"
                aria-hidden="true"
              />
              Checking your follow…
            </p>
          ) : (
            <Button
              className="mt-2 h-7 rounded-full px-3 text-xs"
              onClick={() => follow.mutate()}
              type="button"
            >
              <Trans>Follow on LinkedIn</Trans>
            </Button>
          )}
          {follow.isError ? (
            <p className="text-destructive mt-1 text-xs">
              Couldn’t open LinkedIn. Try again.
            </p>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={t`Dismiss LinkedIn offer`}
          disabled={follow.isPending}
          onClick={() =>
            setSettingValues({
              acorn_linkedin_nudge_dismissed_at: new Date().toISOString(),
            })
          }
          className={cn([
            "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50",
            "inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
            follow.isPending && "pointer-events-none opacity-40",
          ])}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
