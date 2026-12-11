import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(
            fileURLToPath(new URL("./migrations", import.meta.url)),
          ),
          INSTALL_TOKEN_SECRET: "test-install-token-secret",
          ANTHROPIC_API_KEY: "test-anthropic-key",
          DEEPGRAM_API_KEY: "test-deepgram-key",
          RESEND_API_KEY: "test-resend-key",
          GOOGLE_CLIENT_SECRET: "test-google-client-secret",
          LEGACY_INVITE_LEDGER_URL: "",
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
