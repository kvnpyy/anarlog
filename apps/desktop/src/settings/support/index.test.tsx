import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getVersion: vi.fn(() => Promise.resolve("1.2.3")),
  platform: vi.fn(() => "macos"),
  openUrl: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: mocks.getVersion,
}));

vi.mock("@tauri-apps/plugin-os", () => ({
  platform: mocks.platform,
}));

vi.mock("@anlg/plugin-opener2", () => ({
  commands: {
    openUrl: mocks.openUrl,
  },
}));

import { SettingsSupport } from ".";

describe("SettingsSupport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders support section with contact button", () => {
    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <SettingsSupport />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Get Help")).toBeTruthy();
    expect(screen.getByText("Contact Support")).toBeTruthy();
  });

  it("opens mailto link with version and platform info when contact button is clicked", () => {
    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <SettingsSupport />
      </QueryClientProvider>,
    );

    const contactButton = screen.getByText("Contact Support");
    fireEvent.click(contactButton);

    expect(mocks.openUrl).toHaveBeenCalledWith(
      expect.stringContaining("mailto:hello@useacorn.app"),
      null,
    );
    expect(mocks.openUrl).toHaveBeenCalledWith(
      expect.stringContaining("subject=Acorn%20support"),
      null,
    );
    expect(mocks.openUrl).toHaveBeenCalledWith(
      expect.stringContaining("Version%3A%201.2.3"),
      null,
    );
  });
});
