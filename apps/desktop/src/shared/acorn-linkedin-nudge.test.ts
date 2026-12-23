import { describe, expect, it } from "vitest";

import { shouldShowAcornLinkedInNudge } from "./acorn-linkedin-nudge";

const eligible = {
  isBillingReady: true,
  isPro: false,
  linkedinGrantedAt: "",
  nudgeDismissedAt: "",
};

describe("shouldShowAcornLinkedInNudge", () => {
  it("shows for free users who have not claimed or dismissed", () => {
    expect(shouldShowAcornLinkedInNudge(eligible)).toBe(true);
  });

  it("waits until billing is ready", () => {
    expect(
      shouldShowAcornLinkedInNudge({ ...eligible, isBillingReady: false }),
    ).toBe(false);
  });

  it("hides for active Pro users", () => {
    expect(shouldShowAcornLinkedInNudge({ ...eligible, isPro: true })).toBe(
      false,
    );
  });

  it("hides after the LinkedIn promo was claimed", () => {
    expect(
      shouldShowAcornLinkedInNudge({
        ...eligible,
        linkedinGrantedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("stays hidden after the user dismisses the nudge", () => {
    expect(
      shouldShowAcornLinkedInNudge({
        ...eligible,
        nudgeDismissedAt: "2026-01-02T00:00:00.000Z",
      }),
    ).toBe(false);
  });
});
