import { setAcornProEntitlement } from "./acorn-pro";

import { commands as desktopCommands } from "~/types/tauri.gen";

const encoder = new TextEncoder();
const MIN_INVITE_CODE_LENGTH = 12;

export function normalizeAcornProInviteCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function hashAcornProInviteCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(normalizeAcornProInviteCode(code)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export type RedeemAcornProInviteResult =
  | "ok"
  | "invalid"
  | "already_pro"
  | "used";

// Acorn's key server owns the invite list and marks each code redeemed once.
export async function redeemAcornProInvite(
  code: string,
  alreadyPro: boolean,
): Promise<RedeemAcornProInviteResult> {
  if (alreadyPro) {
    return "already_pro";
  }

  if (normalizeAcornProInviteCode(code).length < MIN_INVITE_CODE_LENGTH) {
    return "invalid";
  }

  const digest = await hashAcornProInviteCode(code);
  const consumed = await desktopCommands.acornConsumeProInvite(digest);
  if (consumed.status === "error") {
    throw new Error(consumed.error);
  }
  if (consumed.data === "used" || consumed.data === "invalid") {
    return consumed.data;
  }

  await setAcornProEntitlement(true, "invite");
  return "ok";
}
