import { useMutation } from "@tanstack/react-query";

import {
  grantLinkedInFollow,
  LINKEDIN_CHECK_MS,
  openLinkedInCompanyPage,
} from "~/auth/acorn-linkedin";

export function useAcornLinkedInFollow() {
  return useMutation({
    mutationFn: async () => {
      await openLinkedInCompanyPage();
      await new Promise((resolve) =>
        window.setTimeout(resolve, LINKEDIN_CHECK_MS),
      );
      await grantLinkedInFollow();
    },
  });
}
