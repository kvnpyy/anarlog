import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setAcornProEntitlement: vi.fn(),
  acornConsumeProInvite: vi.fn(),
}));

vi.mock("./acorn-pro", () => ({
  setAcornProEntitlement: mocks.setAcornProEntitlement,
}));

vi.mock("~/types/tauri.gen", () => ({
  commands: {
    acornConsumeProInvite: mocks.acornConsumeProInvite,
  },
}));

import {
  hashAcornProInviteCode,
  normalizeAcornProInviteCode,
  redeemAcornProInvite,
} from "./acorn-pro-invite";

describe("acorn Pro invite codes", () => {
  beforeEach(() => {
    mocks.setAcornProEntitlement.mockReset().mockResolvedValue(undefined);
    mocks.acornConsumeProInvite.mockReset().mockResolvedValue({
      status: "ok",
      data: "ok",
    });
  });

  it("normalizes spacing, dashes, and case", () => {
    expect(normalizeAcornProInviteCode(" acorn-ab12-cd34 ")).toBe(
      "ACORNAB12CD34",
    );
  });

  it("sends only the hash of the normalized code to the key server", async () => {
    expect(await redeemAcornProInvite("acorn-test-code-0001", false)).toBe(
      "ok",
    );
    expect(mocks.acornConsumeProInvite).toHaveBeenCalledWith(
      await hashAcornProInviteCode("ACORN-TEST-CODE-0001"),
    );
    expect(mocks.setAcornProEntitlement).toHaveBeenCalledWith(true, "invite");
  });

  it("skips the server for short codes and existing Pro", async () => {
    expect(await redeemAcornProInvite("short", false)).toBe("invalid");
    expect(await redeemAcornProInvite("ACORN-TEST-CODE-0001", true)).toBe(
      "already_pro",
    );
    expect(mocks.acornConsumeProInvite).not.toHaveBeenCalled();
    expect(mocks.setAcornProEntitlement).not.toHaveBeenCalled();
  });

  it.each(["used", "invalid"] as const)(
    "does not grant Pro when the server says %s",
    async (status) => {
      mocks.acornConsumeProInvite.mockResolvedValue({
        status: "ok",
        data: status,
      });

      expect(await redeemAcornProInvite("ACORN-TEST-CODE-0001", false)).toBe(
        status,
      );
      expect(mocks.setAcornProEntitlement).not.toHaveBeenCalled();
    },
  );

  it("surfaces key server errors", async () => {
    mocks.acornConsumeProInvite.mockResolvedValue({
      status: "error",
      error: "Couldn’t reach Acorn’s servers.",
    });

    await expect(
      redeemAcornProInvite("ACORN-TEST-CODE-0001", false),
    ).rejects.toThrow("Couldn’t reach Acorn’s servers.");
    expect(mocks.setAcornProEntitlement).not.toHaveBeenCalled();
  });
});
