import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  folders: [] as Array<{ path: string; count: number }>,
  activeFolderPath: null as string | null,
  setActiveFolderPath: vi.fn(),
  toggleActiveFolderPath: vi.fn(),
  clearFolderAssignments: vi.fn(),
  nativeContextMenus: [] as Array<unknown>,
}));

vi.mock("./organize-folders-dialog", () => ({
  OrganizeFoldersDialog: () => null,
}));

vi.mock("~/session/queries", () => ({
  useFolderSummaries: () => mocks.folders,
  useSmartFolderSuggestions: () => [],
  assignSessionsToFolder: vi.fn(),
  clearFolderAssignments: mocks.clearFolderAssignments,
}));

vi.mock("~/store/zustand/folder-filter", () => ({
  useFolderFilter: (
    selector: (state: {
      activeFolderPath: string | null;
      setActiveFolderPath: typeof mocks.setActiveFolderPath;
      toggleActiveFolderPath: typeof mocks.toggleActiveFolderPath;
    }) => unknown,
  ) =>
    selector({
      activeFolderPath: mocks.activeFolderPath,
      setActiveFolderPath: mocks.setActiveFolderPath,
      toggleActiveFolderPath: mocks.toggleActiveFolderPath,
    }),
}));

vi.mock("~/shared/hooks/useNativeContextMenu", () => ({
  useNativeContextMenu: (items: unknown) => {
    mocks.nativeContextMenus.push(items);
    return vi.fn();
  },
}));

import { SidebarFolders } from "./folders";

function renderSidebarFolders() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SidebarFolders />
    </QueryClientProvider>,
  );
}

describe("SidebarFolders", () => {
  beforeEach(() => {
    mocks.folders = [
      { path: "Standups", count: 4 },
      { path: "Acme", count: 2 },
    ];
    mocks.activeFolderPath = null;
    mocks.setActiveFolderPath.mockClear();
    mocks.toggleActiveFolderPath.mockClear();
    mocks.clearFolderAssignments.mockReset().mockResolvedValue(4);
    mocks.nativeContextMenus = [];
  });

  afterEach(() => {
    cleanup();
  });

  it("lists folders with counts and lets the user select one", () => {
    renderSidebarFolders();

    fireEvent.click(screen.getByRole("button", { name: /Standups/ }));

    expect(mocks.toggleActiveFolderPath).toHaveBeenCalledWith("Standups");
    expect(screen.getByText("4")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Organize meetings into folders" }),
    ).toBeTruthy();
  });

  it("clears the folder filter from All notes", () => {
    mocks.activeFolderPath = "Standups";

    renderSidebarFolders();

    fireEvent.click(screen.getByRole("button", { name: "All notes" }));

    expect(mocks.setActiveFolderPath).toHaveBeenCalledWith(null);
  });

  it("exposes a context menu action to remove a folder after confirmation", async () => {
    renderSidebarFolders();

    const menu = mocks.nativeContextMenus.find((items) =>
      JSON.stringify(items).includes("delete-folder-Acme"),
    ) as Array<{ action: () => void }>;
    expect(menu).toBeTruthy();

    menu.find((item) => "action" in item)?.action();
    expect(
      await screen.findByText(/Meetings in this folder stay in All notes/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove folder" }));

    await waitFor(() =>
      expect(mocks.clearFolderAssignments).toHaveBeenCalledWith("Acme"),
    );
  });
});
