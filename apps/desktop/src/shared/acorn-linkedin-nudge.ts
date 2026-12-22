export type AcornLinkedInNudgeState = {
  isBillingReady: boolean;
  isPro: boolean;
  linkedinGrantedAt: string;
  nudgeDismissedAt: string;
};

export function shouldShowAcornLinkedInNudge({
  isBillingReady,
  isPro,
  linkedinGrantedAt,
  nudgeDismissedAt,
}: AcornLinkedInNudgeState): boolean {
  if (!isBillingReady) {
    return false;
  }
  if (isPro) {
    return false;
  }
  if (linkedinGrantedAt) {
    return false;
  }
  if (nudgeDismissedAt) {
    return false;
  }
  return true;
}
