const FOLDER_SPACE_REGEX = /\s+/g;

export function folderComparisonKey(path: string | null | undefined): string {
  return folderDisplayName(path).toLowerCase().replace(FOLDER_SPACE_REGEX, " ");
}

export function folderPathsEquivalent(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const leftKey = folderComparisonKey(left);
  const rightKey = folderComparisonKey(right);
  return Boolean(leftKey) && leftKey === rightKey;
}

export function pickCanonicalFolderPath(
  storedPaths: readonly string[],
  preferred: string,
): string {
  const normalized = normalizeFolderPath(preferred);
  if (normalized === null) {
    return preferred;
  }

  const preferredKey = folderComparisonKey(normalized);
  if (!preferredKey) {
    return normalized;
  }

  for (const stored of storedPaths) {
    if (folderPathsEquivalent(stored, normalized)) {
      return folderDisplayName(stored) || normalized;
    }
  }

  return normalized;
}

export function normalizeFolderPath(path: string): string | null {
  const replaced = path.replace(/\\/g, "/").trim();
  if (!replaced) {
    return "";
  }

  if (replaced.includes("/") || replaced === "." || replaced === "..") {
    return null;
  }

  return replaced;
}

export function folderDisplayName(path: string | null | undefined): string {
  const replaced = (path ?? "").replace(/\\/g, "/").trim();
  if (!replaced) {
    return "";
  }

  const first = replaced.replace(/^\/+/, "").split("/")[0] ?? "";
  if (!first || first === "." || first === "..") {
    return "";
  }

  return first;
}

export function collectFolderPaths(paths: Iterable<string>): string[] {
  const collected = new Map<string, string>();

  for (const path of paths) {
    const name = folderDisplayName(path);
    if (!name) {
      continue;
    }
    const key = folderComparisonKey(name);
    if (!collected.has(key)) {
      collected.set(key, name);
    }
  }

  return [...collected.values()].sort((left, right) =>
    left.localeCompare(right),
  );
}

export function folderMatchesPath(
  stored: string | null | undefined,
  selected: string,
): boolean {
  return Boolean(selected) && folderPathsEquivalent(stored, selected);
}
