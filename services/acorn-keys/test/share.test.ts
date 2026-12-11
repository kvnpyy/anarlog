import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeMailbox, normalizeShareCode } from "../src/share";
import {
  call,
  EMAIL_DAY,
  mockFetch,
  postJson,
  registerInstall,
  usage,
  withLimits,
} from "./helpers";

type SentEmail = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
};

let sent: SentEmail[] = [];
let resendStatus = 200;

beforeEach(() => {
  sent = [];
  resendStatus = 200;
  mockFetch(async (request) => {
    expect(request.url).toBe("https://api.resend.com/emails");
    expect(request.headers.get("authorization")).toBe("Bearer test-resend-key");
    sent.push(await request.json());
    return Response.json({ id: "email_1" }, { status: resendStatus });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function newCode(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 24);
}

async function post<T>(
  path: string,
  token: string,
  body: unknown,
  testEnv: Env = env,
): Promise<{ status: number; body: T }> {
  const { response } = await call(path, postJson(token, body), testEnv);
  return { status: response.status, body: await response.json<T>() };
}

async function verify(token: string, code: string, email: string) {
  const request = await post<{ status: string }>(
    "/v1/share/verify/request",
    token,
    { code, referred_email: email },
  );
  expect(request.body.status).toBe("sent");
  const otp = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
  return post<{
    status: string;
    qualified_count: number;
    granted_referrer: boolean;
  }>("/v1/share/verify/confirm", token, {
    code,
    referred_email: email,
    otp,
  });
}

async function proStatus(installId: string) {
  return env.LIMITER.getByName(`install:${installId}`).proStatus();
}

describe("share normalization", () => {
  it("normalizes codes and mailboxes", () => {
    expect(normalizeShareCode("ABCD-1234-abcd-5678-ef90-1234")).toBe(
      "abcd1234abcd5678ef901234",
    );
    expect(normalizeShareCode("abcd")).toBeNull();
    expect(normalizeMailbox(" Jane+acorn@Example.com ")).toBe(
      "jane@example.com",
    );
    expect(normalizeMailbox("nope")).toBeNull();
  });
});

describe("share codes", () => {
  it("only lets the owner send invites, to at most five people, with the fixed template", async () => {
    const owner = await registerInstall();
    const other = await registerInstall();
    const code = newCode();
    expect(
      (
        await post("/v1/share/register", owner.token, {
          code,
          referrer_email: "kevin@acme.io",
        })
      ).status,
    ).toBe(200);

    const stranger = await post("/v1/share/invites", other.token, {
      code,
      recipient_emails: ["a@b.co"],
    });
    expect(stranger.status).toBe(403);

    const recipients = [
      "1@x.co",
      "2@x.co",
      "3@x.co",
      "4@x.co",
      "5@x.co",
      "6@x.co",
      "1@X.co",
    ];
    const result = await post<{ sent: string[]; failed: string[] }>(
      "/v1/share/invites",
      owner.token,
      {
        code,
        recipient_emails: recipients,
        subject: "ignored",
        html: "<script>ignored</script>",
      },
    );
    expect(result.status).toBe(200);
    expect(result.body.sent).toEqual([
      "1@x.co",
      "2@x.co",
      "3@x.co",
      "4@x.co",
      "5@x.co",
    ]);
    expect(sent).toHaveLength(5);
    expect(sent[0]).toMatchObject({
      from: "Acorn <shares@useacorn.app>",
      to: ["1@x.co"],
      subject: "You’re invited to Acorn",
    });
    expect(sent[0].text).toContain(code.slice(0, 4) + "-");
    expect(sent[0].html).not.toContain("<script>");
    expect((await usage(owner.installId, [EMAIL_DAY]))["email:day"]).toBe(5);
  });

  it("refuses a code registered by another email, but follows the same email to a new install", async () => {
    const first = await registerInstall();
    const reinstall = await registerInstall();
    const squatter = await registerInstall();
    const code = newCode();
    await post("/v1/share/register", first.token, {
      code,
      referrer_email: "kevin@acme.io",
    });

    expect(
      (
        await post("/v1/share/register", squatter.token, {
          code,
          referrer_email: "evil@acme.io",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await post("/v1/share/register", reinstall.token, {
          code,
          referrer_email: "Kevin@acme.io",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post("/v1/share/invites", first.token, {
          code,
          recipient_emails: ["a@b.co"],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await post("/v1/share/invites", reinstall.token, {
          code,
          recipient_emails: ["a@b.co"],
        })
      ).status,
    ).toBe(200);
  });

  it("caps invite emails per install per day", async () => {
    const capped = withLimits({ email: { perInstallDaily: 2 } });
    const owner = await registerInstall(capped);
    const code = newCode();
    await post(
      "/v1/share/register",
      owner.token,
      { code, referrer_email: "kevin@acme.io" },
      capped,
    );

    const blocked = await post(
      "/v1/share/invites",
      owner.token,
      { code, recipient_emails: ["1@x.co", "2@x.co", "3@x.co"] },
      capped,
    );
    expect(blocked.status).toBe(402);
    expect(sent).toHaveLength(0);
    expect(
      (
        await post(
          "/v1/share/invites",
          owner.token,
          { code, recipient_emails: ["1@x.co", "2@x.co"] },
          capped,
        )
      ).status,
    ).toBe(200);
  });

  it("refunds emails Resend didn't send", async () => {
    const owner = await registerInstall();
    const code = newCode();
    await post("/v1/share/register", owner.token, {
      code,
      referrer_email: "kevin@acme.io",
    });
    resendStatus = 500;
    const result = await post("/v1/share/invites", owner.token, {
      code,
      recipient_emails: ["1@x.co"],
    });
    expect(result.status).toBe(502);
    expect((await usage(owner.installId, [EMAIL_DAY]))["email:day"]).toBe(0);
  });
});

describe("share verification", () => {
  it("grants the invitee 30 days and the referrer 90 days after two work emails", async () => {
    const owner = await registerInstall();
    const code = newCode();
    await post("/v1/share/register", owner.token, {
      code,
      referrer_email: "kevin@acme.io",
    });

    const firstInvitee = await registerInstall();
    const first = await verify(firstInvitee.token, code, "ann@globex.com");
    expect(first.body).toEqual({
      status: "ok",
      qualified_count: 1,
      granted_referrer: false,
    });
    expect((await proStatus(firstInvitee.installId)).pro).toBe(true);
    expect((await proStatus(owner.installId)).pro).toBe(false);

    const secondInvitee = await registerInstall();
    const second = await verify(secondInvitee.token, code, "bob@initech.com");
    expect(second.body).toEqual({
      status: "ok",
      qualified_count: 2,
      granted_referrer: true,
    });
    const ownerPro = await proStatus(owner.installId);
    expect(ownerPro.pro).toBe(true);
    expect(ownerPro.until! - Date.now()).toBeGreaterThan(89 * 86_400_000);

    const thirdInvitee = await registerInstall();
    const third = await post<{ status: string }>(
      "/v1/share/verify/request",
      thirdInvitee.token,
      {
        code,
        referred_email: "cy@hooli.com",
      },
    );
    expect(third.body.status).toBe("full");

    const status = await call(`/v1/share/status?code=${code}`, {
      token: owner.token,
    });
    expect(await status.response.json()).toEqual({
      code,
      qualified_count: 2,
      granted: true,
    });
  });

  it("rejects personal, self, and already-used emails", async () => {
    const owner = await registerInstall();
    const code = newCode();
    await post("/v1/share/register", owner.token, {
      code,
      referrer_email: "kevin@acme.io",
    });
    const invitee = await registerInstall();

    const ask = (email: string) =>
      post<{ status: string }>("/v1/share/verify/request", invitee.token, {
        code,
        referred_email: email,
      });
    expect((await ask("someone@gmail.com")).body.status).toBe("personal");
    expect((await ask("kevin+alt@acme.io")).body.status).toBe("self");

    await verify(invitee.token, code, "dee@umbrella.com");
    const otherCode = newCode();
    const otherOwner = await registerInstall();
    await post("/v1/share/register", otherOwner.token, {
      code: otherCode,
      referrer_email: "zed@acme.io",
    });
    const reuse = await post<{ status: string }>(
      "/v1/share/verify/request",
      invitee.token,
      {
        code: otherCode,
        referred_email: "dee@umbrella.com",
      },
    );
    expect(reuse.body.status).toBe("duplicate");
  });

  it("expires the code after five wrong guesses and enforces a resend cooldown", async () => {
    const owner = await registerInstall();
    const code = newCode();
    await post("/v1/share/register", owner.token, {
      code,
      referrer_email: "kevin@acme.io",
    });
    const invitee = await registerInstall();
    const email = "eve@stark.com";

    expect(
      (
        await post<{ status: string }>(
          "/v1/share/verify/request",
          invitee.token,
          { code, referred_email: email },
        )
      ).body.status,
    ).toBe("sent");
    expect(
      (
        await post<{ status: string }>(
          "/v1/share/verify/request",
          invitee.token,
          { code, referred_email: email },
        )
      ).body.status,
    ).toBe("cooldown");

    const realOtp = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
    const wrongOtp = realOtp === "000000" ? "111111" : "000000";
    const statuses: string[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push(
        (
          await post<{ status: string }>(
            "/v1/share/verify/confirm",
            invitee.token,
            { code, referred_email: email, otp: wrongOtp },
          )
        ).body.status,
      );
    }
    expect(statuses).toEqual([
      "mismatch",
      "mismatch",
      "mismatch",
      "mismatch",
      "expired",
    ]);
    const late = await post<{ status: string }>(
      "/v1/share/verify/confirm",
      invitee.token,
      { code, referred_email: email, otp: realOtp },
    );
    expect(late.body.status).toBe("expired");
    expect((await proStatus(invitee.installId)).pro).toBe(false);
  });
});
