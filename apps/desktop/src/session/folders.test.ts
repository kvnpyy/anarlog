import { describe, expect, it } from "vitest";

import {
  collectFolderPaths,
  folderComparisonKey,
  folderDisplayName,
  folderMatchesPath,
  folderPathsEquivalent,
  normalizeFolderPath,
  pickCanonicalFolderPath,
} from "./folders";

describe("folder paths", () => {
  it("normalizes a single folder name and empty values", () => {
    expect(normalizeFolderPath("")).toBe("");
    expect(normalizeFolderPath("   ")).toBe("");
    expect(normalizeFolderPath("work")).toBe("work");
    expect(normalizeFolderPath("  meetings  ")).toBe("meetings");
  });

  it("rejects nested, traversal, and absolute paths", () => {
    expect(normalizeFolderPath("/work")).toBeNull();
    expect(normalizeFolderPath("work/meetings")).toBeNull();
    expect(normalizeFolderPath("work/meetings/")).toBeNull();
    expect(normalizeFolderPath(String.raw`work\meetings`)).toBeNull();
    expect(normalizeFolderPath("work//meetings")).toBeNull();
    expect(normalizeFolderPath("../work")).toBeNull();
    expect(normalizeFolderPath("work/../meetings")).toBeNull();
    expect(normalizeFolderPath("./work")).toBeNull();
    expect(normalizeFolderPath(".")).toBeNull();
    expect(normalizeFolderPath("..")).toBeNull();
  });

  it("lists unique top-level folder names", () => {
    expect(
      collectFolderPaths(["work/meetings", "personal", "work", ""]),
    ).toEqual(["personal", "work"]);
  });

  it("displays the top-level name from stored paths", () => {
    expect(folderDisplayName("work")).toBe("work");
    expect(folderDisplayName("work/meetings")).toBe("work");
    expect(folderDisplayName("")).toBe("");
    expect(folderDisplayName(null)).toBe("");
  });

  it("matches a selected folder against stored paths", () => {
    expect(folderMatchesPath("work/meetings", "work")).toBe(true);
    expect(folderMatchesPath("personal", "work")).toBe(false);
  });

  it("treats folder names as equivalent regardless of casing", () => {
    expect(folderComparisonKey("Standups")).toBe("standups");
    expect(folderPathsEquivalent("Standups", "standups")).toBe(true);
    expect(folderMatchesPath("standups", "Standups")).toBe(true);
    expect(collectFolderPaths(["Standups", "standups", "Acme"])).toEqual([
      "Acme",
      "Standups",
    ]);
  });

  it("reuses an existing stored folder path when casing differs", () => {
    expect(pickCanonicalFolderPath(["standups"], "Standups")).toBe("standups");
    expect(pickCanonicalFolderPath([], "Clients")).toBe("Clients");
  });
});
