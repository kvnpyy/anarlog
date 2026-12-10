import { Trans } from "@lingui/react/macro";
import { Envelope } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { platform } from "@tauri-apps/plugin-os";

import { commands as openerCommands } from "@anlg/plugin-opener2";
import { Button } from "@anlg/ui/components/ui/button";

import { PRODUCT_NAME, SUPPORT_EMAIL } from "~/shared/product";

export function SettingsSupport() {
  const currentPlatform = platform();
  const { data: version } = useQuery({
    queryKey: ["tauri", "app-version"],
    queryFn: getVersion,
    staleTime: Infinity,
  });

  const handleContactSupport = () => {
    const subject = encodeURIComponent(`${PRODUCT_NAME} support`);
    const body = encodeURIComponent(
      `\n\n---\nVersion: ${version ?? "unknown"}\nOS: ${currentPlatform}`,
    );
    void openerCommands.openUrl(
      `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`,
      null,
    );
  };

  return (
    <div className="flex flex-col gap-8">
      <section>
        <h2 className="mb-4 text-sm font-medium">
          <Trans>Get Help</Trans>
        </h2>
        <p className="text-muted-foreground mb-4 text-sm">
          <Trans>
            Need assistance? Contact our support team and we'll get back to you
            as soon as possible.
          </Trans>
        </p>
        <Button
          onClick={handleContactSupport}
          variant="outline"
          className="gap-2"
        >
          <Envelope className="size-4" />
          <Trans>Contact Support</Trans>
        </Button>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">
          <Trans>System Information</Trans>
        </h2>
        {version ? (
          <p className="text-muted-foreground text-sm">
            <Trans>Version</Trans> {version}
          </p>
        ) : null}
        <p className="text-muted-foreground text-sm">
          <Trans>Platform</Trans>: {currentPlatform}
        </p>
        <p className="text-muted-foreground text-xs">
          <Trans>
            This information will be included automatically when you contact
            support.
          </Trans>
        </p>
      </section>
    </div>
  );
}
