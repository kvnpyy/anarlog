#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ACORN_RELEASES_REPO = "kvnpyy/acorn-releases";
export const LEGACY_ANARLOG_REPO = "kvnpyy/anarlog";
export const CANONICAL_FEED_URL = `https://github.com/${ACORN_RELEASES_REPO}/releases/latest/download/latest.json`;

const REQUIRED_PLATFORMS = [
  "darwin-aarch64",
  "windows-x86_64-nsis",
  "windows-x86_64",
];

export function feedUrlForRepoTag(repo, tag) {
  return `https://github.com/${repo}/releases/download/${tag}/latest.json`;
}

export function parseSemver(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(
    String(version).trim(),
  );
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
    raw: `${match[1]}.${match[2]}.${match[3]}`,
  };
}

export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) {
    throw new Error(`Invalid semver: ${a} or ${b}`);
  }
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) {
      return left[key] > right[key] ? 1 : -1;
    }
  }
  if (left.prerelease === right.prerelease) {
    return 0;
  }
  if (left.prerelease && !right.prerelease) {
    return -1;
  }
  if (!left.prerelease && right.prerelease) {
    return 1;
  }
  return left.prerelease > right.prerelease ? 1 : -1;
}

export function validateFeedShape(feed, expectedVersion) {
  const issues = [];
  if (!feed || typeof feed !== "object") {
    return ["Feed is not a JSON object"];
  }
  if (!feed.version) {
    issues.push("Missing top-level version");
  } else if (expectedVersion && feed.version !== expectedVersion) {
    issues.push(
      `Feed version ${feed.version} does not match expected ${expectedVersion}`,
    );
  }
  const platforms = feed.platforms;
  if (!platforms || typeof platforms !== "object") {
    issues.push("Missing platforms object");
    return issues;
  }
  for (const key of REQUIRED_PLATFORMS) {
    const entry = platforms[key];
    if (!entry) {
      issues.push(`Missing platform ${key}`);
      continue;
    }
    if (!entry.url || typeof entry.url !== "string") {
      issues.push(`Platform ${key} is missing url`);
    }
    if (!entry.signature || typeof entry.signature !== "string") {
      issues.push(`Platform ${key} is missing signature`);
    }
  }
  return issues;
}

async function fetchJson(url, init = {}) {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.json();
}

async function assertDownloadable(url) {
  const head = await fetch(url, { method: "HEAD" });
  if (head.status === 405) {
    const range = await fetch(url, { headers: { Range: "bytes=0-0" } });
    if (!range.ok) {
      throw new Error(`Artifact not reachable (${range.status})`);
    }
    return;
  }
  if (!head.ok) {
    throw new Error(`Artifact not reachable (${head.status})`);
  }
}

export async function loadFeedFromUrl(url) {
  return fetchJson(url);
}

export async function validatePublishedFeed({
  repo = ACORN_RELEASES_REPO,
  tag,
  expectedVersion,
  checkArtifacts = true,
}) {
  const releaseTag = tag ?? "latest";
  const url =
    releaseTag === "latest"
      ? `https://github.com/${repo}/releases/latest/download/latest.json`
      : feedUrlForRepoTag(repo, releaseTag);

  const feed = await loadFeedFromUrl(url);
  const version = expectedVersion ?? feed.version;
  const issues = validateFeedShape(feed, version);

  if (checkArtifacts && issues.length === 0) {
    for (const key of REQUIRED_PLATFORMS) {
      const artifactUrl = feed.platforms[key].url;
      try {
        await assertDownloadable(artifactUrl);
      } catch (error) {
        issues.push(`Platform ${key}: ${error.message} (${artifactUrl})`);
      }
    }
  }

  return { url, feed, issues, version };
}

export async function compareLegacyMirror(expectedVersion) {
  const [canonical, legacy] = await Promise.all([
    validatePublishedFeed({ expectedVersion, checkArtifacts: false }),
    validatePublishedFeed({
      repo: LEGACY_ANARLOG_REPO,
      expectedVersion: undefined,
      checkArtifacts: false,
    }).catch((error) => ({
      url: `https://github.com/${LEGACY_ANARLOG_REPO}/releases/latest/download/latest.json`,
      feed: null,
      issues: [error.message],
      version: null,
    })),
  ]);

  const warnings = [];
  if (
    legacy.feed?.version &&
    compareSemver(legacy.feed.version, canonical.feed.version) < 0
  ) {
    warnings.push(
      `Legacy mirror ${LEGACY_ANARLOG_REPO} latest.json is ${legacy.feed.version} but canonical feed is ${canonical.feed.version}. Installs that still point at kvnpyy/anarlog cannot auto-update past the mirror.`,
    );
  }
  if (legacy.issues?.length) {
    warnings.push(
      `Legacy mirror feed could not be read: ${legacy.issues.join("; ")}`,
    );
  }

  return { canonical, legacy, warnings };
}

async function main() {
  const versionArg = process.argv.find(
    (arg, index) => process.argv[index - 1] === "--version",
  );
  const tagArg = process.argv.find(
    (arg, index) => process.argv[index - 1] === "--tag",
  );
  const checkMirror = process.argv.includes("--check-legacy-mirror");
  const skipArtifacts = process.argv.includes("--skip-artifact-head");

  const expectedVersion = versionArg ?? undefined;
  const tag = tagArg ?? (expectedVersion ? `v${expectedVersion}` : "latest");

  const result = await validatePublishedFeed({
    tag,
    expectedVersion,
    checkArtifacts: !skipArtifacts,
  });

  if (result.issues.length > 0) {
    console.error(`Invalid updater feed at ${result.url}:`);
    for (const issue of result.issues) {
      console.error(`  - ${issue}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`OK ${result.url} (version ${result.feed.version})`);
  for (const key of REQUIRED_PLATFORMS) {
    console.log(`  ${key}: ${result.feed.platforms[key].url}`);
  }

  if (checkMirror) {
    const mirror = await compareLegacyMirror(result.feed.version);
    for (const warning of mirror.warnings) {
      console.warn(`WARN ${warning}`);
    }
    if (mirror.warnings.length > 0) {
      process.exitCode = 2;
    }
  }
}

const invokedDirectly =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  await main();
}
