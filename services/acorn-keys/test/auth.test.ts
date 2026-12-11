import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import {
  ipv6Prefix64,
  mintInstallToken,
  newInstallId,
  verifyInstallToken,
} from "../src/auth";
import { call, registerInstall, withLimits } from "./helpers";

describe("install tokens", () => {
  it("round-trips a signed token", async () => {
    const id = newInstallId();
    const token = await mintInstallToken("secret-a", id);
    expect(await verifyInstallToken("secret-a", token)).toBe(id);
  });

  it("rejects tokens signed with another secret, tampered ids, or bad shapes", async () => {
    const id = newInstallId();
    const token = await mintInstallToken("secret-a", id);
    expect(await verifyInstallToken("secret-b", token)).toBeNull();

    const [version, , signature] = token.split(".");
    expect(
      await verifyInstallToken(
        "secret-a",
        `${version}.${newInstallId()}.${signature}`,
      ),
    ).toBeNull();
    expect(await verifyInstallToken("secret-a", `${token}.extra`)).toBeNull();
    expect(await verifyInstallToken("secret-a", "acorn-hosted")).toBeNull();
    expect(
      await verifyInstallToken("secret-a", `acn0.${id}.${signature}`),
    ).toBeNull();
  });

  it("groups IPv6 clients by /64", () => {
    expect(ipv6Prefix64("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(ipv6Prefix64("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipv6Prefix64("2001:DB8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
  });
});

describe("authentication", () => {
  it("issues a token that authenticates later requests", async () => {
    const { installId, token } = await registerInstall();
    const { response } = await call("/v1/me", { token });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      install_id: installId,
      pro: false,
    });
  });

  it("rejects missing, forged, and placeholder tokens", async () => {
    const missing = await call("/v1/me");
    expect(missing.response.status).toBe(401);
    expect(await missing.response.json()).toMatchObject({
      error: { code: "missing_token" },
    });

    const forged = await mintInstallToken(
      "not-the-server-secret",
      newInstallId(),
    );
    const bad = await call("/v1/me", { token: forged });
    expect(bad.response.status).toBe(401);
    expect(await bad.response.json()).toMatchObject({
      error: { code: "invalid_token" },
    });

    const placeholder = await call("/v1/me", { token: "acorn-hosted" });
    expect(placeholder.response.status).toBe(401);
  });

  it("accepts Deepgram-style `Token` credentials", async () => {
    const { token } = await registerInstall();
    const { response } = await call("/v1/me", {
      headers: { authorization: `Token ${token}` },
    });
    expect(response.status).toBe(200);
  });

  it("blocks revoked installs", async () => {
    const { installId, token } = await registerInstall();
    await env.REVOKED.put(installId, "abuse");
    const { response } = await call("/v1/me", { token });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "revoked" } });
  });

  it("limits registrations per network and globally", async () => {
    const limited = withLimits({
      registrations: { perIpDaily: 2, globalDaily: 1000 },
    });
    const register = () =>
      call(
        "/v1/installs",
        { method: "POST", body: "{}", ip: "192.0.2.55" },
        limited,
      );

    expect((await register()).response.status).toBe(201);
    expect((await register()).response.status).toBe(201);
    const third = await register();
    expect(third.response.status).toBe(402);
    expect(await third.response.json()).toMatchObject({
      error: { code: "quota_exceeded" },
    });
    expect(third.response.headers.get("retry-after")).toMatch(/^\d+$/);

    const otherNetwork = await call(
      "/v1/installs",
      { method: "POST", body: "{}", ip: "192.0.2.56" },
      limited,
    );
    expect(otherNetwork.response.status).toBe(201);
  });
});
