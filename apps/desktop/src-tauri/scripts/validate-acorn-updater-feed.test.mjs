import assert from "node:assert/strict";
import test from "node:test";

import {
  compareSemver,
  validateFeedShape,
} from "./validate-acorn-updater-feed.mjs";
import { defaultReleaseTag } from "./write-acorn-latest-json.mjs";

test("default release tag matches GitHub v-tag convention", () => {
  assert.equal(defaultReleaseTag("0.1.28"), "v0.1.28");
  assert.equal(defaultReleaseTag(undefined), undefined);
});

test("semver comparison treats legacy 1.4.x as newer than Acorn 0.1.x", () => {
  assert.equal(compareSemver("1.4.13", "0.1.28"), 1);
  assert.equal(compareSemver("0.1.28", "0.1.27"), 1);
});

test("validateFeedShape requires mac and windows updater keys", () => {
  const issues = validateFeedShape(
    {
      version: "0.1.28",
      platforms: {
        "darwin-aarch64": {
          url: "https://example.com/mac.tar.gz",
          signature: "sig",
        },
      },
    },
    "0.1.28",
  );

  assert.ok(issues.some((issue) => issue.includes("windows-x86_64-nsis")));
});

test("validateFeedShape passes a complete feed", () => {
  const feed = {
    version: "0.1.28",
    platforms: {
      "darwin-aarch64": { url: "https://example.com/a", signature: "sa" },
      "windows-x86_64-nsis": { url: "https://example.com/w", signature: "sw" },
      "windows-x86_64": { url: "https://example.com/w", signature: "sw" },
    },
  };

  assert.deepEqual(validateFeedShape(feed, "0.1.28"), []);
});
