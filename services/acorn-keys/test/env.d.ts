declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    ANALYTICS_ADMIN_TOKEN?: string;
  }
}
