import { Trans } from "@lingui/react/macro";
import { Sparkle, X } from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";

import { cn } from "@anlg/utils";

export function TalkTrackCard({
  kind,
  cue,
  line,
  enabled: _enabled,
  onEnabledChange: _onEnabledChange,
  onDismiss,
}: {
  kind: "intro" | "tip";
  cue: string;
  line: string;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onDismiss: () => void;
}) {
  if (kind === "intro") {
    return (
      <IntroCard
        enabled={_enabled}
        onEnabledChange={_onEnabledChange}
        onDismiss={onDismiss}
      />
    );
  }

  return (
    <section className={cn([glassClass, "flex items-start gap-2 px-2.5 py-2"])}>
      <p className="min-w-0 flex-1 text-[13px] leading-snug font-semibold">
        {line || cue}
      </p>
      <DismissButton onDismiss={onDismiss} />
    </section>
  );
}

function IntroCard({
  enabled,
  onEnabledChange,
  onDismiss,
}: {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onDismiss: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const rise = reduceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 };

  return (
    <motion.section
      className={cn([
        glassClass,
        "relative flex h-full w-full flex-col justify-between overflow-hidden px-2.5 py-2",
      ])}
      initial={reduceMotion ? false : { opacity: 0, y: -10, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 420, damping: 28 }}
    >
      <motion.div
        aria-hidden
        className="absolute inset-x-0 top-0 h-0.5 origin-left bg-neutral-950 dark:bg-neutral-50"
        initial={reduceMotion ? false : { scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ delay: 0.12, duration: 0.45, ease: "easeOut" }}
      />
      <div className="flex items-start gap-2">
        <motion.div
          className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-neutral-950 text-white dark:bg-neutral-50 dark:text-neutral-950"
          initial={reduceMotion ? false : { scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{
            type: "spring",
            stiffness: 500,
            damping: 18,
            delay: 0.08,
          }}
        >
          <Sparkle className="size-3.5" weight="fill" />
        </motion.div>
        <div className="min-w-0 flex-1">
          <motion.p
            className="text-[11px] font-medium tracking-wide text-neutral-500 uppercase dark:text-neutral-400"
            initial={rise}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.16, duration: 0.28 }}
          >
            <Trans>New</Trans>
          </motion.p>
          <motion.p
            className="mt-0.5 text-[13px] leading-snug font-medium"
            initial={rise}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.24, duration: 0.32 }}
          >
            <Trans>
              A note appears only when you may have missed something to say. It
              stays off Meet and Zoom shares.
            </Trans>
          </motion.p>
        </div>
        <DismissButton onDismiss={onDismiss} />
      </div>
      <motion.div
        initial={rise}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.36, duration: 0.28 }}
      >
        <TrackSwitch enabled={enabled} onEnabledChange={onEnabledChange} />
      </motion.div>
    </motion.section>
  );
}

const glassClass = cn([
  "h-full w-full rounded-[14px] border-[0.5px] backdrop-blur-md",
  "border-[rgba(31,28,26,0.16)] bg-[rgba(219,217,209,0.88)] text-[rgb(20,18,16)]",
  "dark:border-[rgba(255,255,255,0.18)] dark:bg-[rgba(78,80,72,0.9)] dark:text-white",
]);

function DismissButton({ onDismiss }: { onDismiss: () => void }) {
  return (
    <button
      type="button"
      aria-label="Dismiss"
      className="text-current opacity-45 hover:opacity-80"
      onClick={onDismiss}
    >
      <X className="size-3.5" />
    </button>
  );
}

function TrackSwitch({
  enabled,
  onEnabledChange,
}: {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 text-[12px] opacity-70">
      <span>
        <Trans>Show talk tracks</Trans>
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={enabled}
        onChange={(event) => onEnabledChange(event.target.checked)}
        className="accent-neutral-900 dark:accent-neutral-100"
      />
    </label>
  );
}
