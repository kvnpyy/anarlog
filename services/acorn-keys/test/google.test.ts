import { afterEach, describe, expect, it, vi } from "vitest";

import { googleTokenForm } from "../src/google";
import {
  call,
  mockFetch,
  postJson,
  registerInstall,
  withLimits,
} from "./helpers";

const VERIFIER = "a".repeat(43);
const PATH = "/v1/google/token";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Google token form", () => {
  it("adds the client credentials server-side and ignores client-supplied ones", () => {
    const form = googleTokenForm(
      {
        grant_type: "authorization_code",
        code: "4/abc",
        code_verifier: VERIFIER,
        redirect_uri: "http://127.0.0.1:53682/auth/callback",
        client_id: "attacker",
        client_secret: "attacker",
      },
      "client-id",
      "client-secret",
    );
    expect(Object.fromEntries(form)).toEqual({
      client_id: "client-id",
      client_secret: "client-secret",
      grant_type: "authorization_code",
      code: "4/abc",
      code_verifier: VERIFIER,
      redirect_uri: "http://127.0.0.1:53682/auth/callback",
    });
  });

  it("requires PKCE and a loopback redirect for code exchanges", () => {
    const base = {
      grant_type: "authorization_code",
      code: "4/abc",
      redirect_uri: "http://127.0.0.1:1/auth/callback",
    };
    expect(() => googleTokenForm(base, "id", "secret")).toThrowError(/PKCE/);
    expect(() =>
      googleTokenForm(
        {
          ...base,
          code_verifier: VERIFIER,
          redirect_uri: "https://evil.test/auth/callback",
        },
        "id",
        "secret",
      ),
    ).toThrowError(/this computer/);
  });

  it("supports refresh and rejects other grants", () => {
    expect(
      googleTokenForm(
        { grant_type: "refresh_token", refresh_token: "1//r" },
        "id",
        "s",
      ).get("refresh_token"),
    ).toBe("1//r");
    expect(() =>
      googleTokenForm({ grant_type: "client_credentials" }, "id", "s"),
    ).toThrowError(/Unsupported/);
  });
});

describe("Google token proxy", () => {
  it("passes Google's response through without caching", async () => {
    const { token } = await registerInstall();
    const spy = mockFetch(() =>
      Response.json({ access_token: "ya29", expires_in: 3599 }),
    );
    const { response } = await call(
      PATH,
      postJson(token, { grant_type: "refresh_token", refresh_token: "1//r" }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      access_token: "ya29",
      expires_in: 3599,
    });
    const [input, init] = spy.mock.calls[0];
    const form = new URLSearchParams(await new Request(input, init).text());
    expect(form.get("client_secret")).toBe("test-google-client-secret");
  });

  it("passes Google errors through so the app can ask the user to reconnect", async () => {
    const { token } = await registerInstall();
    mockFetch(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
    const { response } = await call(
      PATH,
      postJson(token, { grant_type: "refresh_token", refresh_token: "1//r" }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_grant" });
  });

  it("rate limits token requests", async () => {
    const limited = withLimits({ google: { requestsPerHour: 1 } });
    const { token } = await registerInstall(limited);
    mockFetch(() => Response.json({ access_token: "ya29" }));
    const body = { grant_type: "refresh_token", refresh_token: "1//r" };
    expect(
      (await call(PATH, postJson(token, body), limited)).response.status,
    ).toBe(200);
    expect(
      (await call(PATH, postJson(token, body), limited)).response.status,
    ).toBe(429);
  });
});
