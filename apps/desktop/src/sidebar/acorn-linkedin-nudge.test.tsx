import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  billing: { isPro: false, isReady: true },
  config: {
    acorn_linkedin_granted_at: "",
    acorn_linkedin_nudge_dismissed_at: "",
  },
  setSettingValues: vi.fn(),
  openLinkedInCompanyPage: vi.fn(),
  grantLinkedInFollow: vi.fn(),
}));

vi.mock("~/auth/billing-context", () => ({
  useBillingAccess: () => mocks.billing,
}));

vi.mock("~/shared/config", () => ({
  useConfigValues: () => mocks.config,
}));

vi.mock("~/settings/queries", () => ({
  useSetSettingValues: () => mocks.setSettingValues,
}));

vi.mock("~/auth/acorn-linkedin", async () => ({
  ...(await vi.importActual<typeof import("~/auth/acorn-linkedin")>(
    "~/auth/acorn-linkedin",
  )),
  openLinkedInCompanyPage: mocks.openLinkedInCompanyPage,
  grantLinkedInFollow: mocks.grantLinkedInFollow,
}));

import { AcornLinkedInSidebarNudge } from "./acorn-linkedin-nudge";

function renderNudge() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <AcornLinkedInSidebarNudge />
    </QueryClientProvider>,
  );
}

describe("AcornLinkedInSidebarNudge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.billing = { isPro: false, isReady: true };
    mocks.config.acorn_linkedin_granted_at = "";
    mocks.config.acorn_linkedin_nudge_dismissed_at = "";
    mocks.setSettingValues.mockReset();
    mocks.openLinkedInCompanyPage.mockReset().mockResolvedValue(undefined);
    mocks.grantLinkedInFollow.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("renders for eligible free users", () => {
    renderNudge();
    expect(screen.getByTestId("acorn-linkedin-sidebar-nudge")).toBeTruthy();
    expect(screen.getByText("Unlock 1 free month of Pro")).toBeTruthy();
    expect(screen.getByText("Just follow Acorn on LinkedIn.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Follow on LinkedIn" }),
    ).toBeTruthy();
  });

  it("hides for Pro users", () => {
    mocks.billing.isPro = true;
    renderNudge();
    expect(screen.queryByTestId("acorn-linkedin-sidebar-nudge")).toBeNull();
  });

  it("persists dismissal", () => {
    renderNudge();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss LinkedIn offer" }),
    );
    expect(mocks.setSettingValues).toHaveBeenCalledWith({
      acorn_linkedin_nudge_dismissed_at: expect.any(String),
    });
  });

  it("runs the same follow flow as Settings", async () => {
    renderNudge();
    fireEvent.click(screen.getByRole("button", { name: "Follow on LinkedIn" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(mocks.openLinkedInCompanyPage).toHaveBeenCalledOnce();
    expect(mocks.grantLinkedInFollow).toHaveBeenCalledOnce();
  });
});
