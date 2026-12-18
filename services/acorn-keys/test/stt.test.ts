import { waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LIMITS } from "../src/config";
import { billedChannels, upstreamListenUrl } from "../src/stt";
import {
  call,
  mockFetch,
  registerInstall,
  STT_DAY,
  usage,
  withLimits,
} from "./helpers";

const PATH = "/v1/stt/deepgram/listen";

afterEach(() => {
  vi.restoreAllMocks();
});

function nextEvent<T extends keyof WebSocketEventMap>(
  socket: WebSocket,
  type: T,
): Promise<WebSocketEventMap[T]> {
  return new Promise((resolve) =>
    socket.addEventListener(type, resolve, { once: true }),
  );
}

/** Stands in for Deepgram's websocket and hands the test the far end. */
function mockDeepgramSocket() {
  const upstream: { peer?: WebSocket; request?: Request } = {};
  const spy = mockFetch((request) => {
    const pair = new WebSocketPair();
    pair[1].accept();
    upstream.peer = pair[1];
    upstream.request = request;
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
  return { upstream, spy };
}

describe("Deepgram URL allowlist", () => {
  it("keeps transcription options and drops callbacks, paid add-ons, and unknown params", () => {
    const url = upstreamListenUrl(
      new URL(
        "https://keys.test/v1/stt/deepgram/listen?model=nova-3&language=en&channels=2&multichannel=true&keyterm=Acorn&callback=https://evil.test&provider=x&topics=true&sentiment=false&tag=abc",
      ),
      DEFAULT_LIMITS,
    );
    expect(url.origin + url.pathname).toBe(
      "https://api.deepgram.com/v1/listen",
    );
    expect([...url.searchParams.keys()].sort()).toEqual(
      [
        "channels",
        "keyterm",
        "language",
        "model",
        "multichannel",
        "sentiment",
      ].sort(),
    );
    expect(url.searchParams.get("sentiment")).toBe("false");
    expect(billedChannels(url)).toBe(2);
  });

  it("requires a single Nova model", () => {
    const parse = (query: string) =>
      upstreamListenUrl(
        new URL(`https://keys.test/listen?${query}`),
        DEFAULT_LIMITS,
      );
    expect(() => parse("model=whisper-large")).toThrowError(/Nova/);
    expect(() => parse("language=en")).toThrowError(/Nova/);
    expect(() => parse("model=nova-3&model=enhanced")).toThrowError(/Nova/);
  });

  it("bills mono unless multichannel is on", () => {
    expect(billedChannels(new URL("https://x/?channels=2"))).toBe(1);
    expect(
      billedChannels(new URL("https://x/?channels=2&multichannel=true")),
    ).toBe(2);
  });
});

describe("batch transcription", () => {
  it("forwards audio with the server key and bills Deepgram's duration per channel", async () => {
    const { installId, token } = await registerInstall();
    const spy = mockFetch(() =>
      Response.json({
        metadata: { duration: 125.4, channels: 2 },
        results: {},
      }),
    );

    const audio = new Uint8Array(16_000);
    const { response } = await call(
      `${PATH}?model=nova-3&multichannel=true&channels=2&callback=https://evil.test`,
      {
        method: "POST",
        token,
        headers: {
          "content-type": "audio/mpeg",
          "content-length": String(audio.byteLength),
        },
        body: audio,
      },
    );
    expect(response.status).toBe(200);

    const [input, init] = spy.mock.calls[0];
    const upstreamRequest = new Request(input, init);
    expect(upstreamRequest.headers.get("authorization")).toBe(
      "Token test-deepgram-key",
    );
    expect(new URL(upstreamRequest.url).searchParams.has("callback")).toBe(
      false,
    );
    expect((await usage(installId, [STT_DAY]))["stt:seconds:day"]).toBe(251);
  });

  it("refuses uploads past the daily cap before contacting Deepgram", async () => {
    const capped = withLimits({ stt: { freeDailySeconds: 30 } });
    const { token } = await registerInstall(capped);
    const spy = mockFetch(() => Response.json({ metadata: { duration: 1 } }));
    const { response } = await call(
      `${PATH}?model=nova-3`,
      {
        method: "POST",
        token,
        headers: { "content-length": "8" },
        body: new Uint8Array(8),
      },
      capped,
    );
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      error: { code: "quota_exceeded" },
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("requires a Content-Length", async () => {
    const { token } = await registerInstall();
    const { response } = await call(`${PATH}?model=nova-3`, {
      method: "POST",
      token,
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(4));
          c.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
    expect(response.status).toBe(411);
  });

  it("reserves PCM duration for stereo wav uploads, not mp3 byte rate", async () => {
    const capped = withLimits({ stt: { freeDailySeconds: 8000 } });
    const { token } = await registerInstall(capped);
    const spy = mockFetch(() =>
      Response.json({
        metadata: { duration: 600, channels: 2 },
        results: {},
      }),
    );
    const tenMinStereo = 10 * 60 * 16_000 * 2 * 2;
    const { response } = await call(
      `${PATH}?model=nova-3&multichannel=true&channels=2&sample_rate=16000&encoding=linear16`,
      {
        method: "POST",
        token,
        headers: {
          "content-type": "audio/wav",
          "content-length": String(tenMinStereo),
        },
        body: new Uint8Array(256),
      },
      capped,
    );
    expect(response.status).toBe(200);
    expect(spy).toHaveBeenCalled();
  });
});

describe("live transcription", () => {
  it("requires a websocket upgrade", async () => {
    const { token } = await registerInstall();
    const { response } = await call(`${PATH}?model=nova-3`, { token });
    expect(response.status).toBe(426);
  });

  it("bridges both directions and settles to the connection time", async () => {
    const { installId, token } = await registerInstall();
    const { upstream } = mockDeepgramSocket();

    const { response, ctx } = await call(
      `${PATH}?model=nova-3&multichannel=true&channels=2`,
      { token, headers: { upgrade: "websocket" } },
      undefined,
      { waitForBackground: false },
    );
    expect(response.status).toBe(101);
    expect(upstream.request?.headers.get("authorization")).toBe(
      "Token test-deepgram-key",
    );
    expect((await usage(installId, [STT_DAY]))["stt:seconds:day"]).toBe(120);

    const client = response.webSocket!;
    client.accept();
    const upstreamPeer = upstream.peer!;

    const toUpstream = nextEvent(upstreamPeer, "message");
    client.send("audio-bytes");
    expect((await toUpstream).data).toBe("audio-bytes");

    const toClient = nextEvent(client, "message");
    upstreamPeer.send('{"type":"Results"}');
    expect((await toClient).data).toBe('{"type":"Results"}');

    const upstreamClosed = nextEvent(upstreamPeer, "close");
    client.close(1000, "done");
    expect((await upstreamClosed).code).toBe(1000);
    await waitOnExecutionContext(ctx);

    const billed = (await usage(installId, [STT_DAY]))["stt:seconds:day"];
    expect(billed).toBeGreaterThanOrEqual(0);
    expect(billed).toBeLessThanOrEqual(4);
  });

  it("asks Deepgram to finish and closes the client when the cap runs out mid-session", async () => {
    const capped = withLimits({
      stt: { meterChunkSeconds: 0.05, freeDailySeconds: 0.12 },
    });
    const { token } = await registerInstall(capped);
    const { upstream } = mockDeepgramSocket();

    const { response, ctx } = await call(
      `${PATH}?model=nova-3`,
      { token, headers: { upgrade: "websocket" } },
      capped,
      { waitForBackground: false },
    );
    const client = response.webSocket!;
    client.accept();
    const upstreamPeer = upstream.peer!;
    const clientClosed = nextEvent(client, "close");

    upstreamPeer.addEventListener("message", (event) => {
      if (event.data === JSON.stringify({ type: "CloseStream" })) {
        upstreamPeer.close(1000, "finalized");
      }
    });

    const closed = await clientClosed;
    expect(closed.code).toBe(1008);
    expect(closed.reason).toMatch(/included transcription/);
    await waitOnExecutionContext(ctx);
  });

  it("limits reconnect storms", async () => {
    const limited = withLimits({ stt: { connectionsPerHour: 1 } });
    const { token } = await registerInstall(limited);
    mockDeepgramSocket();
    const open = () =>
      call(
        `${PATH}?model=nova-3`,
        { token, headers: { upgrade: "websocket" } },
        limited,
        { waitForBackground: false },
      );

    const first = await open();
    expect(first.response.status).toBe(101);
    const second = await open();
    expect(second.response.status).toBe(429);
    first.response.webSocket!.accept();
    first.response.webSocket!.close(1000, "done");
  });
});
