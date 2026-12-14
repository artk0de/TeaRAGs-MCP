import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  EmbeddingEndpointFailure,
  EmbeddingServerBatchFailure,
  RateLimitConfig,
} from "../../../../../src/core/adapters/embeddings/base.js";
import {
  EMBEDDING_ENDPOINT_DOWN_VERDICT_TTL_MS,
  EmbeddingEndpointDownVerdictStore,
} from "../../../../../src/core/adapters/embeddings/endpoint-down-verdicts.js";
import {
  isEmbeddingProviderUnavailable,
  isProviderRecoveryWaitSpent,
} from "../../../../../src/core/adapters/embeddings/errors.js";
import {
  LlamaServerContextOverflowError,
  LlamaServerModelMismatchError,
  LlamaServerResponseError,
  LlamaServerUnavailableError,
} from "../../../../../src/core/adapters/embeddings/llama-server/errors.js";
import {
  LlamaServerEmbeddings,
  type LlamaServerEmbeddingsDeps,
} from "../../../../../src/core/adapters/embeddings/llama-server/provider.js";

const PEER_A = "http://gpu:8081";
const PEER_B = "http://gpu:8082";
const FALLBACK = "http://127.0.0.1:8080";
const MODEL = "unclemusclez/jina-embeddings-v2-base-code:latest";

type EmbedOutcome = "refused" | "reset" | Response;

/** One fake llama-server. Every field is mutable so a test can flip it mid-run. */
interface FakeLlamaServer {
  health: boolean;
  /** Override the `/health` answer (a foreign process on the port); undefined → llama-server's `{status:"ok"}`. */
  healthResponse?: () => Response;
  /** Fail the connection itself with this errno code (EHOSTUNREACH, ETIMEDOUT, ...). */
  connectError?: string;
  /** `/props` body, or 404 when undefined. */
  props?: Record<string, unknown>;
  /** Override the `/v1/embeddings` answer; undefined → embed every text. */
  embed?: (texts: string[]) => EmbedOutcome | undefined;
  /** Real-time delay of every `/v1/embeddings` answer, per text in the request. */
  delayMsPerText?: number;
}

interface RecordedRequest {
  url: string;
  path: string;
  method: string;
  headers: Record<string, string>;
  input?: string[];
  model?: string;
}

/** Vector for "t<N>": [N, 0.5] — the first component proves reassembly order. */
function vectorFor(text: string): number[] {
  return [Number(text.replace(/\D/g, "") || "0"), 0.5];
}

function refused(): Error {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
  });
}

function socketReset(): Error {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
  });
}

function fakeCluster(servers: Record<string, FakeLlamaServer>) {
  const requests: RecordedRequest[] = [];
  const inFlight = new Map<string, number>();
  const peakInFlight = new Map<string, number>();
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const target = new URL(input instanceof Request ? input.url : input);
    const base = `${target.protocol}//${target.host}`;
    const server = servers[base];
    const method = init?.method ?? "GET";
    const headers = { ...(init?.headers as Record<string, string> | undefined) };
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { input?: string[]; model?: string }) : {};
    requests.push({ url: base, path: target.pathname, method, headers, input: body.input, model: body.model });
    if (!server) throw refused();
    if (server.connectError) {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error(`connect ${server.connectError}`), { code: server.connectError }),
      });
    }
    if (target.pathname === "/health") {
      if (!server.health) throw refused();
      if (server.healthResponse) return server.healthResponse();
      return Response.json({ status: "ok" });
    }
    if (!server.health) throw refused();
    if (target.pathname === "/props") {
      return server.props ? Response.json(server.props) : new Response("Not Found", { status: 404 });
    }
    if (target.pathname === "/v1/embeddings") {
      const texts = body.input ?? [];
      if (server.delayMsPerText !== undefined) {
        const current = (inFlight.get(base) ?? 0) + 1;
        inFlight.set(base, current);
        peakInFlight.set(base, Math.max(peakInFlight.get(base) ?? 0, current));
        await new Promise((resolve) => setTimeout(resolve, (server.delayMsPerText ?? 0) * texts.length));
        inFlight.set(base, (inFlight.get(base) ?? 1) - 1);
      }
      const outcome = server.embed?.(texts);
      if (outcome === "refused") throw refused();
      if (outcome === "reset") throw socketReset();
      if (outcome) return outcome;
      return Response.json({
        object: "list",
        data: texts.map((text, index) => ({ object: "embedding", index, embedding: vectorFor(text) })),
      });
    }
    return new Response("Not Found", { status: 404 });
  };
  const embedCalls = (url?: string) =>
    requests.filter((r) => r.path === "/v1/embeddings" && (url === undefined || r.url === url));
  /** Texts one endpoint embedded (or was asked to embed). */
  const embeddedTexts = (url: string) => embedCalls(url).flatMap((r) => r.input ?? []);
  return {
    fetch: fetchFn,
    requests,
    embedCalls,
    embeddedTexts,
    peakInFlight: (url: string) => peakInFlight.get(url) ?? 0,
  };
}

function requestUrl(input: string | URL | Request): string {
  return input instanceof Request ? input.url : input.toString();
}

function texts(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `t${i}`);
}

/** Controllable clock + timers: sleep advances the clock, the probe interval is fired by hand. */
function fakeTime() {
  let now = 1_000_000;
  const intervals: (() => void)[] = [];
  const deps: Required<Pick<LlamaServerEmbeddingsDeps, "now" | "sleep" | "setInterval" | "clearInterval">> = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    setInterval: (fn: () => void) => {
      intervals.push(fn);
      return { unref() {} } as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval: () => {
      intervals.length = 0;
    },
  };
  return {
    deps,
    advance(ms: number) {
      now += ms;
    },
    async fireProbe() {
      for (const fn of [...intervals]) fn();
      // Let the probe's fetches settle.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    },
    intervalCount: () => intervals.length,
  };
}

function healthy(props?: Record<string, unknown>): FakeLlamaServer {
  return { health: true, props };
}

function makeProvider(
  cluster: ReturnType<typeof fakeCluster>,
  options: {
    peers?: string;
    fallbacks?: string;
    apiKey?: string;
    rateLimit?: RateLimitConfig;
    model?: string;
    dimensions?: number;
    time?: ReturnType<typeof fakeTime>;
    log?: string[];
    verdicts?: EmbeddingEndpointDownVerdictStore;
  } = {},
): LlamaServerEmbeddings {
  const time = options.time ?? fakeTime();
  return new LlamaServerEmbeddings(
    options.model ?? MODEL,
    options.dimensions,
    { failoverConsecutiveFailures: 3, unavailableRetryMaxWaitMs: 0, ...options.rateLimit },
    options.peers ?? `${PEER_A},${PEER_B}`,
    options.fallbacks,
    options.apiKey,
    {
      fetch: cluster.fetch,
      ...time.deps,
      log: (line) => {
        (options.log ?? []).push(line);
      },
      endpointDownVerdicts: options.verdicts,
    },
  );
}

describe("LlamaServerEmbeddings", () => {
  describe("fan-out", () => {
    it("spreads one batch over both peers and returns vectors in input order", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy(), [PEER_B]: healthy() });
      const provider = makeProvider(cluster);

      const results = await provider.embedBatch(texts(8));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(results[0].dimensions).toBe(2);
      expect(cluster.embedCalls(PEER_A).length).toBeGreaterThan(0);
      expect(cluster.embedCalls(PEER_B).length).toBeGreaterThan(0);
    });

    it("keeps each endpoint's /props total_slots requests in flight, and no more", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { ...healthy({ total_slots: 2 }), delayMsPerText: 2 },
        [PEER_B]: { ...healthy({ total_slots: 2 }), delayMsPerText: 2 },
      });
      const provider = makeProvider(cluster);

      await provider.embedBatch(texts(32));

      expect(cluster.peakInFlight(PEER_A)).toBe(2);
      expect(cluster.peakInFlight(PEER_B)).toBe(2);
    });

    it("treats a /props 404 as one slot and still embeds", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { ...healthy(), delayMsPerText: 2 },
        [PEER_B]: { ...healthy(), delayMsPerText: 2 },
      });
      const provider = makeProvider(cluster);

      const results = await provider.embedBatch(texts(6));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5]);
      expect(cluster.peakInFlight(PEER_A)).toBe(1);
      expect(cluster.peakInFlight(PEER_B)).toBe(1);
    });

    it("sends the configured model with the input", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy() });
      const provider = makeProvider(cluster, { peers: PEER_A });

      await provider.embedBatch(["t1"]);

      expect(cluster.embedCalls(PEER_A)[0].model).toBe(MODEL);
      expect(cluster.embedCalls(PEER_A)[0].method).toBe("POST");
    });

    it("returns an empty list for an empty batch without touching the network", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy() });
      const provider = makeProvider(cluster, { peers: PEER_A });

      expect(await provider.embedBatch([])).toEqual([]);
      expect(cluster.requests).toHaveLength(0);
    });

    it("embed(text) goes through the same path", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy() });
      const provider = makeProvider(cluster, { peers: PEER_A });

      expect((await provider.embed("t42")).embedding).toEqual([42, 0.5]);
    });
  });

  describe("work stealing", () => {
    it("lets a fast endpoint drain the queue while a slow one serves a single micro-batch", async () => {
      // 40 texts, 2 slots -> 8 micro-batches of 5. A pre-split by (unmeasured,
      // equal) throughput would hand the slow endpoint 20 texts = 400ms.
      const cluster = fakeCluster({
        [PEER_A]: { ...healthy(), delayMsPerText: 1 },
        [PEER_B]: { ...healthy(), delayMsPerText: 20 },
      });
      const provider = makeProvider(cluster);

      const started = Date.now();
      const results = await provider.embedBatch(texts(40));
      const elapsedMs = Date.now() - started;

      expect(results.map((r) => r.embedding[0])).toEqual(Array.from({ length: 40 }, (_, i) => i));
      expect(cluster.embeddedTexts(PEER_B).length).toBeLessThanOrEqual(5);
      expect(cluster.embeddedTexts(PEER_A).length).toBeGreaterThanOrEqual(35);
      // The tail is one slow micro-batch (~100ms), not a proportional share (~400ms).
      expect(elapsedMs).toBeLessThan(300);
    });

    it("re-queues a micro-batch whose endpoint failed mid-batch onto the other endpoint, order intact", async () => {
      let callsOnA = 0;
      let lostOnA: string[] = [];
      const cluster = fakeCluster({
        [PEER_A]: {
          health: true,
          delayMsPerText: 1,
          embed: (input) => {
            callsOnA += 1;
            if (callsOnA < 2) return undefined;
            lostOnA = input;
            return "refused";
          },
        },
        [PEER_B]: { ...healthy(), delayMsPerText: 1 },
      });
      const provider = makeProvider(cluster);

      const results = await provider.embedBatch(texts(24));

      expect(results.map((r) => r.embedding[0])).toEqual(Array.from({ length: 24 }, (_, i) => i));
      expect(lostOnA.length).toBeGreaterThan(0);
      const servedByB = new Set(cluster.embeddedTexts(PEER_B));
      for (const text of lostOnA) expect(servedByB.has(text)).toBe(true);
      expect(provider.getBaseUrl()).toBe(PEER_B);
    });

    it("waits when every endpoint fails mid-batch, then finishes the remaining micro-batches and reports recovery", async () => {
      const down = { value: true };
      const failing = (): FakeLlamaServer => {
        const server: FakeLlamaServer = {
          health: true,
          embed: () => {
            if (!down.value) return undefined;
            server.health = false;
            return "refused";
          },
        };
        return server;
      };
      const serverA = failing();
      const serverB = failing();
      const cluster = fakeCluster({ [PEER_A]: serverA, [PEER_B]: serverB });
      const time = fakeTime();
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { unavailableRetryMaxWaitMs: 60_000, unavailableRetryBaseDelayMs: 1_000 },
        `${PEER_A},${PEER_B}`,
        undefined,
        undefined,
        {
          fetch: cluster.fetch,
          ...time.deps,
          sleep: async (ms) => {
            await time.deps.sleep(ms);
            down.value = false;
            serverA.health = true;
            serverB.health = true;
          },
          log: () => {},
        },
      );
      const events: string[] = [];
      provider.onRecoveryWait = (event) => events.push(event.state);

      const results = await provider.embedBatch(texts(12));

      expect(results.map((r) => r.embedding[0])).toEqual(Array.from({ length: 12 }, (_, i) => i));
      expect(events).toEqual(["waiting", "recovered"]);
    });
  });

  describe("authorization", () => {
    it("sends Authorization: Bearer <key> to every endpoint when an API key is set", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy({ total_slots: 1 }), [PEER_B]: healthy() });
      const provider = makeProvider(cluster, { apiKey: "s3cret" });

      await provider.embedBatch(texts(4));

      expect(cluster.requests.length).toBeGreaterThan(0);
      for (const request of cluster.requests) expect(request.headers.Authorization).toBe("Bearer s3cret");
    });

    it("sends no Authorization header without an API key", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy({ total_slots: 1 }), [PEER_B]: healthy() });
      const provider = makeProvider(cluster);

      await provider.embedBatch(texts(4));

      for (const request of cluster.requests) expect(request.headers.Authorization).toBeUndefined();
    });

    it("propagates a 401 as a response error without failing the endpoint over", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { health: true, embed: () => new Response('{"error":{"code":401}}', { status: 401 }) },
      });
      const provider = makeProvider(cluster, { peers: PEER_A });

      const error = await provider.embedBatch(["t1"]).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LlamaServerResponseError);
      expect((error as LlamaServerResponseError).responseStatus).toBe(401);
      expect(provider.getBaseUrl()).toBe(PEER_A);
    });
  });

  describe("endpoint failure", () => {
    it("re-splits a refused peer's texts onto the other peer in the same call and marks it unhealthy", async () => {
      const serverA: FakeLlamaServer = { health: true, embed: () => "refused" };
      const cluster = fakeCluster({ [PEER_A]: serverA, [PEER_B]: healthy() });
      const time = fakeTime();
      const provider = makeProvider(cluster, { time });

      const results = await provider.embedBatch(texts(6));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5]);
      expect(provider.getBaseUrl()).toBe(PEER_B);
      // The failback probe is armed once an endpoint fails.
      expect(time.intervalCount()).toBe(1);

      const before = cluster.embedCalls(PEER_A).length;
      await provider.embedBatch(texts(4));
      expect(cluster.embedCalls(PEER_A).length).toBe(before);
    });

    it("serves from the fallback tier when every peer is down, and returns to the peers once a probe succeeds", async () => {
      const serverA: FakeLlamaServer = { health: false };
      const serverB: FakeLlamaServer = { health: false };
      const cluster = fakeCluster({ [PEER_A]: serverA, [PEER_B]: serverB, [FALLBACK]: healthy() });
      const time = fakeTime();
      const provider = makeProvider(cluster, { fallbacks: FALLBACK, time });

      const results = await provider.embedBatch(texts(4));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3]);
      expect(cluster.embedCalls(FALLBACK).length).toBeGreaterThan(0);
      expect(provider.getBaseUrl()).toBe(FALLBACK);

      serverA.health = true;
      serverB.health = true;
      time.advance(60_000);
      await time.fireProbe();

      const fallbackCalls = cluster.embedCalls(FALLBACK).length;
      await provider.embedBatch(texts(4));
      expect(cluster.embedCalls(FALLBACK).length).toBe(fallbackCalls);
      expect(provider.getBaseUrl()).toBe(PEER_A);
    });

    it("throws the unavailable error once no endpoint answered for longer than the wait budget", async () => {
      const cluster = fakeCluster({ [PEER_A]: { health: false }, [PEER_B]: { health: false } });
      const time = fakeTime();
      const provider = makeProvider(cluster, {
        time,
        rateLimit: { unavailableRetryMaxWaitMs: 10_000, unavailableRetryBaseDelayMs: 1_000 },
      });

      const error = await provider.embedBatch(texts(2)).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LlamaServerUnavailableError);
      expect(isProviderRecoveryWaitSpent(error)).toBe(true);
      expect((error as LlamaServerUnavailableError).recoveryWaitMs).toBeGreaterThanOrEqual(10_000);
      expect((error as Error).message).toContain(PEER_A);
    });

    it("throws at once with no wait budget", async () => {
      const cluster = fakeCluster({ [PEER_A]: { health: false } });
      const provider = makeProvider(cluster, { peers: PEER_A });

      const error = await provider.embedBatch(texts(2)).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LlamaServerUnavailableError);
      expect((error as LlamaServerUnavailableError).recoveryWaitMs).toBe(0);
    });

    it("recovers inside the wait when a peer comes back", async () => {
      const serverA: FakeLlamaServer = { health: false };
      const cluster = fakeCluster({ [PEER_A]: serverA });
      const time = fakeTime();
      let sleeps = 0;
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { unavailableRetryMaxWaitMs: 60_000, unavailableRetryBaseDelayMs: 1_000 },
        PEER_A,
        undefined,
        undefined,
        {
          fetch: cluster.fetch,
          ...time.deps,
          sleep: async (ms) => {
            sleeps += 1;
            await time.deps.sleep(ms);
            serverA.health = true;
          },
          log: () => {},
        },
      );

      const results = await provider.embedBatch(texts(2));

      expect(results).toHaveLength(2);
      expect(sleeps).toBeGreaterThan(0);
    });

    describe("per-call recovery budget", () => {
      it("throws after one direct reprobe and no sleep when the call allows no recovery wait", async () => {
        const cluster = fakeCluster({ [PEER_A]: { health: false }, [PEER_B]: { health: false } });
        const time = fakeTime();
        let sleeps = 0;
        const provider = makeProvider(cluster, {
          time: {
            ...time,
            deps: {
              ...time.deps,
              sleep: async (ms) => {
                sleeps += 1;
                await time.deps.sleep(ms);
              },
            },
          },
          rateLimit: { unavailableRetryMaxWaitMs: 240_000, unavailableRetryBaseDelayMs: 1_000 },
        });

        const error = await provider.embedBatch(texts(2), { maxRecoveryWaitMs: 0 }).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(LlamaServerUnavailableError);
        expect(isEmbeddingProviderUnavailable(error)).toBe(true);
        expect((error as LlamaServerUnavailableError).recoveryWaitMs).toBe(0);
        expect(sleeps).toBe(0);
        const healthProbes = cluster.requests.filter((r) => r.path === "/health");
        expect(healthProbes.map((r) => r.url).sort()).toEqual([PEER_A, PEER_B]);
      });

      it("embeds when an endpoint answers that one reprobe", async () => {
        const serverA: FakeLlamaServer = { health: true, embed: () => "refused" };
        const cluster = fakeCluster({ [PEER_A]: serverA });
        const time = fakeTime();
        const provider = makeProvider(cluster, {
          peers: PEER_A,
          time,
          rateLimit: { unavailableRetryMaxWaitMs: 240_000, failoverConsecutiveFailures: 1 },
        });
        // The first embed fails and marks the peer failed; the reprobe finds it back.
        let attempts = 0;
        serverA.embed = () => (attempts++ === 0 ? "refused" : undefined);

        const results = await provider.embed("t7", { maxRecoveryWaitMs: 0 });

        expect(results.embedding[0]).toBe(7);
      });

      it("waits no longer than the call allows when that is below the configured budget", async () => {
        const cluster = fakeCluster({ [PEER_A]: { health: false } });
        const time = fakeTime();
        const provider = makeProvider(cluster, {
          peers: PEER_A,
          time,
          rateLimit: { unavailableRetryMaxWaitMs: 240_000, unavailableRetryBaseDelayMs: 1_000 },
        });

        const error = await provider.embedBatch(texts(1), { maxRecoveryWaitMs: 5_000 }).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(LlamaServerUnavailableError);
        expect((error as LlamaServerUnavailableError).recoveryWaitMs).toBeGreaterThanOrEqual(5_000);
        expect((error as LlamaServerUnavailableError).recoveryWaitMs).toBeLessThan(10_000);
      });
    });

    it("counts a 5xx unrelated to size as a transient endpoint failure and moves the texts", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { health: true, embed: () => new Response("model loading", { status: 503 }) },
        [PEER_B]: healthy(),
      });
      const provider = makeProvider(cluster);

      const results = await provider.embedBatch(texts(4));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3]);
    });

    it("keeps a healthy peer ahead of fallback after another peer fails in the call", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { health: true, embed: () => new Response("model loading", { status: 503 }) },
        [PEER_B]: healthy(),
        [FALLBACK]: healthy(),
      });
      const provider = makeProvider(cluster);

      const results = await provider.embedBatch(texts(4));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3]);
      expect(cluster.embedCalls(PEER_B).length).toBeGreaterThan(0);
      expect(cluster.embedCalls(FALLBACK)).toHaveLength(0);
    });

    describe("a peer that answers /health but fails every post (bd hgghf)", () => {
      /** Every bounded test gets this timeout; the livelock it guards against spun forever. */
      const LIVELOCK_TIMEOUT_MS = 5_000;
      /**
       * Breaks a livelock so a regression fails on its assertions instead of
       * hanging: past this many posts the peer stops answering at all.
       */
      const SPIN_BREAKER_POSTS = 50;

      function failingPeer(outcome: () => Response): FakeLlamaServer {
        const server: FakeLlamaServer = { health: true };
        let posts = 0;
        server.embed = () => {
          posts += 1;
          if (posts >= SPIN_BREAKER_POSTS) server.health = false;
          return outcome();
        };
        return server;
      }

      const transientFailures: [string, () => Response][] = [
        ["503", () => new Response("loading model", { status: 503 })],
        ["429", () => new Response("too many requests", { status: 429 })],
        ["a malformed body", () => Response.json({ object: "list", data: [] })],
      ];

      for (const [label, outcome] of transientFailures) {
        it(
          `serves the call from the fallback when the only peer answers ${label} on every post`,
          async () => {
            const cluster = fakeCluster({ [PEER_A]: failingPeer(outcome), [FALLBACK]: healthy() });
            const provider = makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK });

            const results = await provider.embedBatch(texts(4));

            expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3]);
            expect(cluster.embedCalls(PEER_A)).toHaveLength(1);
            expect(cluster.embedCalls(FALLBACK).length).toBeGreaterThan(0);
          },
          LIVELOCK_TIMEOUT_MS,
        );
      }

      it(
        "gives up within the wait budget when no fallback is configured",
        async () => {
          const cluster = fakeCluster({
            [PEER_A]: failingPeer(() => new Response("loading model", { status: 503 })),
          });
          const time = fakeTime();
          const provider = makeProvider(cluster, {
            peers: PEER_A,
            time,
            rateLimit: { unavailableRetryMaxWaitMs: 10_000, unavailableRetryBaseDelayMs: 1_000 },
          });

          const error = await provider.embedBatch(texts(2)).catch((e: unknown) => e);

          expect(error).toBeInstanceOf(LlamaServerUnavailableError);
          expect((error as LlamaServerUnavailableError).recoveryWaitMs).toBeGreaterThanOrEqual(10_000);
          // One post per backoff step, never a retry the wait did not pace.
          expect(cluster.embedCalls(PEER_A).length).toBeLessThan(SPIN_BREAKER_POSTS);
        },
        LIVELOCK_TIMEOUT_MS,
      );

      it(
        "uses the peer again on a later call once it serves",
        async () => {
          const serverA = failingPeer(() => new Response("loading model", { status: 503 }));
          const cluster = fakeCluster({ [PEER_A]: serverA, [FALLBACK]: healthy() });
          const provider = makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK });
          await provider.embedBatch(texts(2));

          serverA.embed = undefined;
          const fallbackPosts = cluster.embedCalls(FALLBACK).length;
          const results = await provider.embedBatch(texts(2));

          expect(results.map((r) => r.embedding[0])).toEqual([0, 1]);
          expect(cluster.embedCalls(FALLBACK)).toHaveLength(fallbackPosts);
          expect(provider.getBaseUrl()).toBe(PEER_A);
        },
        LIVELOCK_TIMEOUT_MS,
      );

      it(
        "re-admits a peer the failures took out of service once the failback probe finds it serving",
        async () => {
          const serverA = failingPeer(() => new Response("loading model", { status: 503 }));
          const cluster = fakeCluster({ [PEER_A]: serverA, [FALLBACK]: healthy() });
          const time = fakeTime();
          const provider = makeProvider(cluster, {
            peers: PEER_A,
            fallbacks: FALLBACK,
            time,
            rateLimit: { failoverConsecutiveFailures: 1 },
          });
          await provider.embedBatch(texts(2));
          expect(provider.getBaseUrl()).toBe(FALLBACK);

          serverA.embed = undefined;
          time.advance(60_000);
          await time.fireProbe();
          const fallbackPosts = cluster.embedCalls(FALLBACK).length;
          await provider.embedBatch(texts(2));

          expect(cluster.embedCalls(FALLBACK)).toHaveLength(fallbackPosts);
          expect(provider.getBaseUrl()).toBe(PEER_A);
        },
        LIVELOCK_TIMEOUT_MS,
      );
    });
  });

  describe("size failure", () => {
    it("retries a batch the server fails on size in halves, notifies observers, and keeps the endpoint healthy", async () => {
      const cluster = fakeCluster({
        [PEER_A]: {
          health: true,
          embed: (input) =>
            input.length > 2
              ? new Response(
                  '{"error":{"code":500,"message":"input (1503 tokens) is too large to process. increase the physical batch size"}}',
                  { status: 500 },
                )
              : undefined,
        },
      });
      const provider = makeProvider(cluster, { peers: PEER_A });
      const events: unknown[] = [];
      const detach = provider.observeServerBatchFailures((event) => events.push(event));

      // One slot -> four micro-batches of 4 equal-length texts, each failing once on size.
      const input = Array.from({ length: 16 }, (_, i) => `t${String(i).padStart(2, "0")}`);
      const results = await provider.embedBatch(input);

      expect(results.map((r) => r.embedding[0])).toEqual(Array.from({ length: 16 }, (_, i) => i));
      expect(events.length).toBeGreaterThan(0);
      for (const event of events) {
        expect(event).toEqual({
          failedSize: 4,
          retrySize: 2,
          endpointUrl: PEER_A,
          cause: expect.stringMatching(/^HTTP 500: /),
        });
      }
      expect(provider.getBaseUrl()).toBe(PEER_A);

      const observed = events.length;
      detach();
      await provider.embedBatch(input);
      expect(events).toHaveLength(observed);
    });

    it("treats a socket reset on a multi-text request as a size failure", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { health: true, embed: (input) => (input.length > 1 ? "reset" : undefined) },
      });
      const provider = makeProvider(cluster, { peers: PEER_A });
      const events: unknown[] = [];
      provider.observeServerBatchFailures((event) => events.push(event));

      // One slot -> four micro-batches of 2 texts, each reset once.
      const results = await provider.embedBatch(texts(8));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(events.length).toBeGreaterThan(0);
      for (const event of events) {
        expect(event).toEqual({
          failedSize: 2,
          retrySize: 1,
          endpointUrl: PEER_A,
          cause: expect.stringMatching(/^UND_ERR_SOCKET: /),
        });
      }
    });

    it("reports a single text the server rejects on size as a context overflow", async () => {
      const cluster = fakeCluster({
        [PEER_A]: {
          health: true,
          embed: () => new Response('{"error":{"message":"input is too large to process"}}', { status: 500 }),
        },
      });
      const provider = makeProvider(cluster, { peers: PEER_A });

      const error = await provider.embedBatch(["t1"]).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LlamaServerContextOverflowError);
      expect((error as LlamaServerContextOverflowError).code).toBe("INFRA_LLAMA_SERVER_CONTEXT_OVERFLOW");
      expect(provider.getBaseUrl()).toBe(PEER_A);
    });
  });

  describe("model check", () => {
    const OTHER_MODEL = { total_slots: 1, model_path: "/models/nomic-embed-text@latest-0123456789ab.gguf" };
    const SAME_MODEL = { total_slots: 1, model_path: "/models/jina-embeddings-v2-base-code@latest-33a8a1b6a1cb.gguf" };

    it("sends every text to the peer serving the configured model when the other serves another", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy(OTHER_MODEL), [PEER_B]: healthy(SAME_MODEL) });
      const log: string[] = [];
      const provider = makeProvider(cluster, { log });

      const first = await provider.embedBatch(texts(6));
      const second = await provider.embedBatch(texts(6));

      expect(first.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5]);
      expect(second.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5]);
      expect(cluster.embedCalls(PEER_A)).toHaveLength(0);
      expect(cluster.embedCalls(PEER_B).length).toBeGreaterThan(0);
      const warnings = log.filter((line) => line.includes("fetch-model"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(PEER_A);
      expect(warnings[0]).toContain(OTHER_MODEL.model_path);
      expect(warnings[0]).toContain(`EMBEDDING_MODEL=${MODEL}`);
      expect(warnings[0]).toContain("tea-rags llama-server command");
    });

    it("checks every endpoint, not only the one whose /props was read first", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy(SAME_MODEL), [PEER_B]: healthy(OTHER_MODEL) });
      const log: string[] = [];
      const provider = makeProvider(cluster, { log });

      await provider.embedBatch(texts(6));

      expect(cluster.embedCalls(PEER_B)).toHaveLength(0);
      expect(cluster.embedCalls(PEER_A).length).toBeGreaterThan(0);
      const warnings = log.filter((line) => line.includes("fetch-model"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(PEER_B);
    });

    it("serves from the fallback when every peer serves another model", async () => {
      const cluster = fakeCluster({
        [PEER_A]: healthy(OTHER_MODEL),
        [PEER_B]: healthy(OTHER_MODEL),
        [FALLBACK]: healthy(SAME_MODEL),
      });
      const provider = makeProvider(cluster, { fallbacks: FALLBACK });

      const results = await provider.embedBatch(texts(4));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3]);
      expect(cluster.embedCalls(PEER_A)).toHaveLength(0);
      expect(cluster.embedCalls(PEER_B)).toHaveLength(0);
      expect(cluster.embedCalls(FALLBACK).length).toBeGreaterThan(0);
    });

    it("fails with a typed error naming each endpoint's model, without a recovery wait, when none serves it", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy(OTHER_MODEL), [PEER_B]: healthy(OTHER_MODEL) });
      const log: string[] = [];
      const time = fakeTime();
      const provider = makeProvider(cluster, { log, time, rateLimit: { unavailableRetryMaxWaitMs: 60_000 } });
      const waits: unknown[] = [];
      provider.onRecoveryWait = (event) => waits.push(event);
      const started = time.deps.now();

      const error = await provider.embedBatch(texts(4)).catch((e: unknown) => e);
      const again = await provider.embedBatch(texts(4)).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LlamaServerModelMismatchError);
      expect(again).toBeInstanceOf(LlamaServerModelMismatchError);
      const mismatch = error as LlamaServerModelMismatchError;
      expect(mismatch.code).toBe("INFRA_LLAMA_SERVER_MODEL_MISMATCH");
      expect(mismatch.message).toContain(`${PEER_A} serves ${OTHER_MODEL.model_path}`);
      expect(mismatch.message).toContain(`${PEER_B} serves ${OTHER_MODEL.model_path}`);
      expect(mismatch.message).toContain(MODEL);
      expect(cluster.embedCalls()).toHaveLength(0);
      expect(waits).toEqual([]);
      expect(time.deps.now()).toBe(started);
      expect(log.filter((line) => line.includes("fetch-model"))).toHaveLength(2);
    });

    it("waits for a down endpoint as an outage when the only other one serves another model", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy(OTHER_MODEL), [PEER_B]: { health: false } });
      const provider = makeProvider(cluster);

      const error = await provider.embedBatch(texts(2)).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LlamaServerUnavailableError);
      expect(cluster.embedCalls(PEER_A)).toHaveLength(0);
    });

    it("keeps sending to an endpoint whose model is a content-addressed blob", async () => {
      const blob = {
        model_path:
          "/Users/x/.ollama/models/blobs/sha256-33a8a1b6a1cbba662f292d32bb55f8d109c0e6cb02de2d243a1b70705ea20986",
      };
      const cluster = fakeCluster({ [PEER_A]: healthy(blob), [PEER_B]: healthy(SAME_MODEL) });
      const provider = makeProvider(cluster);

      await provider.embedBatch(texts(8));

      expect(cluster.embedCalls(PEER_A).length).toBeGreaterThan(0);
      expect(cluster.embedCalls(PEER_B).length).toBeGreaterThan(0);
    });

    it("accepts a GGUF whose file name carries the model name", async () => {
      const props = { model_path: "/models/jina-embeddings-v2-base-code@latest-33a8a1b6a1cb.gguf" };
      const cluster = fakeCluster({ [PEER_A]: healthy(props) });
      const log: string[] = [];
      const provider = makeProvider(cluster, { peers: PEER_A, log });

      await provider.embedBatch(texts(2));

      expect(log.filter((line) => line.includes("fetch-model"))).toEqual([]);
    });

    it("accepts a content-addressed blob it cannot judge by name", async () => {
      const props = {
        model_path:
          "/Users/x/.ollama/models/blobs/sha256-33a8a1b6a1cbba662f292d32bb55f8d109c0e6cb02de2d243a1b70705ea20986",
      };
      const cluster = fakeCluster({ [PEER_A]: healthy(props) });
      const log: string[] = [];
      const provider = makeProvider(cluster, { peers: PEER_A, log });

      await provider.embedBatch(texts(2));

      expect(log.filter((line) => line.includes("fetch-model"))).toEqual([]);
    });
  });

  describe("model info", () => {
    it("reports the per-slot context and the registry width", async () => {
      const cluster = fakeCluster({
        [PEER_A]: healthy({ total_slots: 4, default_generation_settings: { n_ctx: 8192 } }),
      });
      const provider = makeProvider(cluster, { peers: PEER_A });

      expect(await provider.resolveModelInfo()).toEqual({ model: MODEL, contextLength: 8192, dimensions: 768 });
    });

    it("probes one embed for the width of a model the registry does not know", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy({ default_generation_settings: { n_ctx: 512 } }) });
      const provider = makeProvider(cluster, { peers: PEER_A, model: "acme/unknown-embedder" });

      const info = await provider.resolveModelInfo();

      expect(info).toEqual({ model: "acme/unknown-embedder", contextLength: 512, dimensions: 2 });
      expect(provider.getDimensions()).toBe(2);
    });

    it("keeps a pinned width", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy({ default_generation_settings: { n_ctx: 512 } }) });
      const provider = makeProvider(cluster, { peers: PEER_A, model: "acme/unknown-embedder", dimensions: 1024 });

      expect((await provider.resolveModelInfo())?.dimensions).toBe(1024);
      expect(cluster.embedCalls()).toHaveLength(0);
    });

    it("returns undefined when /props does not report a context", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy() });
      const provider = makeProvider(cluster, { peers: PEER_A });

      expect(await provider.resolveModelInfo()).toBeUndefined();
    });
  });

  describe("identity and health", () => {
    it("names itself llama-server and exposes the configured endpoint labels", () => {
      const cluster = fakeCluster({});
      const provider = makeProvider(cluster, { fallbacks: FALLBACK });

      expect(provider.getProviderName()).toBe("llama-server");
      expect(provider.getModel()).toBe(MODEL);
      expect(provider.getDimensions()).toBe(768);
      expect(provider.getBaseUrl()).toBe(PEER_A);
      expect(provider.getPrimaryBaseUrl()).toBe(`${PEER_A},${PEER_B}`);
      expect(provider.getFallbackBaseUrl()).toBe(FALLBACK);
    });

    it("reports no fallback when none is configured", async () => {
      const provider = makeProvider(fakeCluster({}));

      expect(provider.getFallbackBaseUrl()).toBeUndefined();
      expect(await provider.checkFallbackHealth()).toBeUndefined();
    });

    it("probes /health per tier", async () => {
      const cluster = fakeCluster({ [PEER_A]: { health: false }, [PEER_B]: { health: false }, [FALLBACK]: healthy() });
      const provider = makeProvider(cluster, { fallbacks: FALLBACK });

      expect(await provider.checkPrimaryHealth()).toBe(false);
      expect(await provider.checkFallbackHealth()).toBe(true);
      expect(await provider.checkHealth()).toBe(true);
      expect(cluster.requests.every((r) => r.path === "/health")).toBe(true);
    });

    it("checkHealth is false when no endpoint answers", async () => {
      const provider = makeProvider(fakeCluster({}), { fallbacks: FALLBACK });

      expect(await provider.checkHealth()).toBe(false);
    });
    describe("foreign process on the port (bd 1xnmd)", () => {
      const anycable = (): FakeLlamaServer => ({
        health: true,
        healthResponse: () => new Response("OK", { status: 200, headers: { "content-type": "text/plain" } }),
      });

      it("never counts a /health 200 that is not llama-server-shaped as healthy", async () => {
        const provider = makeProvider(fakeCluster({ [FALLBACK]: anycable() }), { peers: PEER_A, fallbacks: FALLBACK });

        expect(await provider.checkFallbackHealth()).toBe(false);
      });

      it("names the foreign holder, the port and what it answered - not a llama 404", async () => {
        const provider = makeProvider(fakeCluster({ [FALLBACK]: anycable() }), { peers: PEER_A, fallbacks: FALLBACK });

        await provider.checkFallbackHealth();
        const reason = provider.getFallbackUnavailableReason();

        expect(reason).toContain("port 8080 is held by a non-llama-server process");
        expect(reason).toContain("200");
        expect(reason).toContain("OK");
        expect(reason).not.toContain("404");
      });

      it("treats a /health 404 as a foreign server too", async () => {
        const server: FakeLlamaServer = { health: true, healthResponse: () => new Response("nope", { status: 404 }) };
        const provider = makeProvider(fakeCluster({ [FALLBACK]: server }), { peers: PEER_A, fallbacks: FALLBACK });

        await provider.checkFallbackHealth();

        expect(provider.getFallbackUnavailableReason()).toContain("non-llama-server process");
      });

      it("leaves a healthy llama-server without a reason", async () => {
        const provider = makeProvider(fakeCluster({ [FALLBACK]: healthy() }), { peers: PEER_A, fallbacks: FALLBACK });

        expect(await provider.checkFallbackHealth()).toBe(true);
        expect(provider.getFallbackUnavailableReason()).toBeUndefined();
      });
    });
    describe("why an unreachable endpoint is unavailable (bd fembu)", () => {
      const reasonFor = async (connectError: string) => {
        const server: FakeLlamaServer = { health: true, connectError };
        const provider = makeProvider(fakeCluster({ [FALLBACK]: server }), { peers: PEER_A, fallbacks: FALLBACK });
        await provider.checkFallbackHealth();
        return provider.getFallbackUnavailableReason();
      };

      it("EHOSTUNREACH names the macOS Local Network permission", async () => {
        const reason = await reasonFor("EHOSTUNREACH");

        expect(reason).toContain("EHOSTUNREACH");
        expect(reason).toContain("host unreachable");
        expect(reason).toContain("Local Network permission");
      });

      it("ECONNREFUSED says nothing is listening", async () => {
        expect(await reasonFor("ECONNREFUSED")).toMatch(/ECONNREFUSED.*nothing listening/);
      });

      it("ETIMEDOUT says the connection timed out", async () => {
        expect(await reasonFor("ETIMEDOUT")).toMatch(/ETIMEDOUT.*timed out/);
      });

      it("ENOTFOUND says the host name does not resolve", async () => {
        expect(await reasonFor("ENOTFOUND")).toMatch(/ENOTFOUND.*not resolve/);
      });

      it("keeps an unmapped errno code visible", async () => {
        expect(await reasonFor("EPIPE")).toContain("EPIPE");
      });

      it("reports an aborted probe (AbortSignal.timeout) as a timeout", async () => {
        const fetch = async () => {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        };
        const provider = new LlamaServerEmbeddings(
          MODEL,
          undefined,
          { failoverConsecutiveFailures: 3 },
          PEER_A,
          FALLBACK,
          undefined,
          {
            fetch: fetch as unknown as typeof globalThis.fetch,
            ...fakeTime().deps,
            // Hermetic: the default probe TCP-connects to FALLBACK (127.0.0.1:8080),
            // so any local process on 8080 turned this "gone" endpoint into "busy".
            portAcceptsConnection: async () => false,
          },
        );

        await provider.checkFallbackHealth();

        expect(provider.getFallbackUnavailableReason()).toContain("timed out");
      });
    });
  });

  describe("cross-process endpoint-down verdict (bd w1bz7)", () => {
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    /** A verdict file shared by every provider of one test — each provider stands for a fresh process. */
    function sharedVerdicts(time: ReturnType<typeof fakeTime>) {
      const dir = mkdtempSync(join(tmpdir(), "llama-verdicts-"));
      dirs.push(dir);
      const file = join(dir, "embedding-endpoint-health.json");
      return { file, open: () => new EmbeddingEndpointDownVerdictStore(file, { now: time.deps.now }) };
    }

    const unreachable = (): FakeLlamaServer => ({ health: true, connectError: "EHOSTUNREACH" });
    const requestsTo = (cluster: ReturnType<typeof fakeCluster>, url: string) =>
      cluster.requests.filter((r) => r.url === url);

    it("a connect-class failure leaves a verdict, and a fresh provider skips that primary within the TTL", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      const cluster = fakeCluster({ [PEER_A]: unreachable(), [FALLBACK]: healthy() });

      await makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK, time, verdicts: verdicts.open() }).embedBatch(
        texts(3),
      );
      expect(
        verdicts
          .open()
          .liveVerdicts()
          .map((v) => v.url),
      ).toEqual([PEER_A]);

      const before = requestsTo(cluster, PEER_A).length;
      time.advance(EMBEDDING_ENDPOINT_DOWN_VERDICT_TTL_MS - 1_000);
      const fresh = makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK, time, verdicts: verdicts.open() });
      const results = await fresh.embedBatch(texts(3));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2]);
      expect(requestsTo(cluster, PEER_A).length).toBe(before);
      expect(fresh.getBaseUrl()).toBe(FALLBACK);
    });

    it("a fresh provider re-probes the primary once the TTL has passed", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      verdicts.open().markDown(PEER_A, "EHOSTUNREACH");
      const cluster = fakeCluster({ [PEER_A]: healthy(), [FALLBACK]: healthy() });

      time.advance(EMBEDDING_ENDPOINT_DOWN_VERDICT_TTL_MS);
      await makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK, time, verdicts: verdicts.open() }).embedBatch(
        texts(2),
      );

      expect(cluster.embeddedTexts(PEER_A)).toEqual(["t0", "t1"]);
      expect(cluster.embedCalls(FALLBACK)).toEqual([]);
    });

    it("a down-marked primary is still probed in the background and served again once it answers", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      verdicts.open().markDown(PEER_A, "EHOSTUNREACH");
      const cluster = fakeCluster({ [PEER_A]: healthy(), [FALLBACK]: healthy() });
      const provider = makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK, time, verdicts: verdicts.open() });

      expect(provider.getBaseUrl()).toBe(FALLBACK);
      time.advance(30_000);
      await time.fireProbe();

      expect(requestsTo(cluster, PEER_A).map((r) => r.path)).toEqual(["/health"]);
      expect(provider.getBaseUrl()).toBe(PEER_A);
      // The healthy probe withdraws the verdict for every other process too.
      expect(verdicts.open().liveVerdicts()).toEqual([]);
    });

    it.each([
      ["HTTP 503", () => new Response("overloaded", { status: 503 })],
      ["HTTP 500", () => new Response("internal", { status: 500 })],
      ["HTTP 429", () => new Response("slow down", { status: 429 })],
      ["a malformed body", () => Response.json({ data: [] })],
    ])("%s never marks the endpoint down", async (_label, answer) => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      const cluster = fakeCluster({ [PEER_A]: { health: true, embed: answer }, [PEER_B]: healthy() });

      await makeProvider(cluster, { time, verdicts: verdicts.open() }).embedBatch(texts(4));

      expect(cluster.embedCalls(PEER_A).length).toBeGreaterThan(0);
      expect(verdicts.open().liveVerdicts()).toEqual([]);
    });

    it("a caller error (HTTP 4xx) and a model mismatch never mark the endpoint down", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      const cluster = fakeCluster({
        [PEER_A]: { health: true, embed: () => new Response("bad key", { status: 401 }) },
        [PEER_B]: healthy({ model_path: "/models/some-other-model.gguf" }),
      });

      await expect(
        makeProvider(cluster, { peers: PEER_A, time, verdicts: verdicts.open() }).embedBatch(texts(2)),
      ).rejects.toThrow();
      await expect(
        makeProvider(cluster, { peers: PEER_B, time, verdicts: verdicts.open() }).embedBatch(texts(2)),
      ).rejects.toThrow();

      expect(verdicts.open().liveVerdicts()).toEqual([]);
    });

    it("a /props timeout marks the endpoint down", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      // The post fails too (without a connect error), so no success withdraws the verdict.
      const cluster = fakeCluster({
        [PEER_A]: { health: true, embed: () => new Response("busy", { status: 503 }) },
        [PEER_B]: healthy(),
      });
      const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const target = input instanceof Request ? input.url : input.toString();
        if (target === `${PEER_A}/props`) {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        return cluster.fetch(input, init);
      };
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { failoverConsecutiveFailures: 3, unavailableRetryMaxWaitMs: 0 },
        `${PEER_A},${PEER_B}`,
        undefined,
        undefined,
        { fetch: fetchFn, ...time.deps, log: () => {}, endpointDownVerdicts: verdicts.open() },
      );

      await provider.embedBatch(texts(4));

      expect(
        verdicts
          .open()
          .liveVerdicts()
          .map((v) => v.url),
      ).toEqual([PEER_A]);
    });

    it("when every endpoint, fallback included, is marked down, every one is still tried", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      const store = verdicts.open();
      for (const url of [PEER_A, PEER_B, FALLBACK]) store.markDown(url, "EHOSTUNREACH");
      const cluster = fakeCluster({ [PEER_A]: healthy(), [PEER_B]: healthy(), [FALLBACK]: healthy() });
      const provider = makeProvider(cluster, { fallbacks: FALLBACK, time, verdicts: verdicts.open() });

      const results = await provider.embedBatch(texts(8));

      expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(cluster.embedCalls(PEER_A).length).toBeGreaterThan(0);
      expect(cluster.embedCalls(PEER_B).length).toBeGreaterThan(0);
    });

    it("a lone endpoint marked down is still tried", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      verdicts.open().markDown(PEER_A, "EHOSTUNREACH");
      const cluster = fakeCluster({ [PEER_A]: healthy() });

      await makeProvider(cluster, { peers: PEER_A, time, verdicts: verdicts.open() }).embedBatch(texts(2));

      expect(cluster.embeddedTexts(PEER_A)).toEqual(["t0", "t1"]);
    });

    it("a corrupt verdict file is ignored", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      writeFileSync(verdicts.file, "garbage{", "utf-8");
      const cluster = fakeCluster({ [PEER_A]: healthy(), [FALLBACK]: healthy() });

      await makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK, time, verdicts: verdicts.open() }).embedBatch(
        texts(2),
      );

      expect(cluster.embeddedTexts(PEER_A)).toEqual(["t0", "t1"]);
    });

    it("a status probe still reports a down-marked primary unavailable, with its live reason", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      verdicts.open().markDown(PEER_A, "EHOSTUNREACH");
      const cluster = fakeCluster({ [PEER_A]: unreachable(), [FALLBACK]: healthy() });
      const provider = makeProvider(cluster, { peers: PEER_A, fallbacks: FALLBACK, time, verdicts: verdicts.open() });

      expect(await provider.checkPrimaryHealth()).toBe(false);
      expect(provider.getPrimaryUnavailableReason()).toContain("EHOSTUNREACH");
    });

    it("a status probe that finds the primary unreachable leaves a verdict for the next process", async () => {
      const time = fakeTime();
      const verdicts = sharedVerdicts(time);
      const cluster = fakeCluster({ [PEER_A]: unreachable(), [FALLBACK]: healthy() });

      await makeProvider(cluster, {
        peers: PEER_A,
        fallbacks: FALLBACK,
        time,
        verdicts: verdicts.open(),
      }).checkPrimaryHealth();

      expect(
        verdicts
          .open()
          .liveVerdicts()
          .map((v) => v.url),
      ).toEqual([PEER_A]);
    });

    describe("status probe reads a live verdict instead of re-probing (bd sm1ow)", () => {
      it("issues no /health to a peer with a live verdict and reports the verdict with its age", async () => {
        const time = fakeTime();
        const verdicts = sharedVerdicts(time);
        const store = verdicts.open();
        for (const url of [PEER_A, PEER_B]) store.markDown(url, "ETIMEDOUT: connection timed out");
        time.advance(42_000);
        const cluster = fakeCluster({ [PEER_A]: healthy(), [PEER_B]: healthy(), [FALLBACK]: healthy() });
        const provider = makeProvider(cluster, { fallbacks: FALLBACK, time, verdicts: verdicts.open() });

        const [active, primary] = await Promise.all([provider.checkHealth(), provider.checkPrimaryHealth()]);

        expect(active).toBe(true);
        expect(primary).toBe(false);
        expect(requestsTo(cluster, PEER_A)).toEqual([]);
        expect(requestsTo(cluster, PEER_B)).toEqual([]);
        const reason = provider.getPrimaryUnavailableReason();
        expect(reason).toContain(`${PEER_A}: ${PEER_A} is unreachable: ETIMEDOUT: connection timed out`);
        expect(reason).toContain("(cached verdict, age 42 s)");
      });

      it("probes a peer whose verdict has expired", async () => {
        const time = fakeTime();
        const verdicts = sharedVerdicts(time);
        verdicts.open().markDown(PEER_A, "ETIMEDOUT: connection timed out");
        time.advance(EMBEDDING_ENDPOINT_DOWN_VERDICT_TTL_MS);
        const cluster = fakeCluster({ [PEER_A]: healthy() });
        const provider = makeProvider(cluster, { peers: PEER_A, time, verdicts: verdicts.open() });

        expect(await provider.checkPrimaryHealth()).toBe(true);
        expect(requestsTo(cluster, PEER_A).map((r) => r.path)).toEqual(["/health"]);
      });

      it("probes a peer without a verdict, and its live failure carries no cached-verdict note", async () => {
        const time = fakeTime();
        const verdicts = sharedVerdicts(time);
        const cluster = fakeCluster({ [PEER_A]: unreachable(), [PEER_B]: healthy() });
        const provider = makeProvider(cluster, { time, verdicts: verdicts.open() });

        expect(await provider.checkPrimaryHealth()).toBe(true);
        expect(requestsTo(cluster, PEER_A).map((r) => r.path)).toEqual(["/health"]);
        expect(requestsTo(cluster, PEER_B).map((r) => r.path)).toEqual(["/health"]);
        expect(provider.getPrimaryUnavailableReason()).not.toContain("cached verdict");
      });
    });
  });

  describe("cross-call slot cap", () => {
    it("never has more than an endpoint's total_slots requests in flight across concurrent embedBatch calls", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { ...healthy({ total_slots: 2 }), delayMsPerText: 2 },
        [PEER_B]: { ...healthy({ total_slots: 2 }), delayMsPerText: 2 },
      });
      const provider = makeProvider(cluster);

      const calls = Array.from({ length: 4 }, async (_, c) =>
        provider.embedBatch(Array.from({ length: 8 }, (_, i) => `t${c * 8 + i}`)),
      );
      const results = await Promise.all(calls);

      expect(results.flat().map((r) => r.embedding[0])).toEqual(Array.from({ length: 32 }, (_, i) => i));
      expect(cluster.peakInFlight(PEER_A)).toBe(2);
      expect(cluster.peakInFlight(PEER_B)).toBe(2);
    });

    it("arms the request timeout only once the slot lease is held, so queueing behind a slow request is not timed", async () => {
      const cluster = fakeCluster({ [PEER_A]: { ...healthy({ total_slots: 1 }), delayMsPerText: 5 } });
      const timeline: string[] = [];
      const fetchFn: typeof fetch = async (input, init) => {
        const embeds = requestUrl(input).endsWith("/v1/embeddings");
        if (embeds) timeline.push("send");
        const response = await cluster.fetch(input, init);
        if (embeds) timeline.push("answer");
        return response;
      };
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { unavailableRetryMaxWaitMs: 0 },
        PEER_A,
        undefined,
        undefined,
        {
          fetch: fetchFn,
          ...fakeTime().deps,
          log: () => {},
          requestTimeoutSignal: (ms) => {
            timeline.push("arm");
            return AbortSignal.timeout(ms);
          },
        },
      );

      await Promise.all([provider.embedBatch(["t1"]), provider.embedBatch(["t2"]), provider.embedBatch(["t3"])]);

      expect(timeline).toEqual(["arm", "send", "answer", "arm", "send", "answer", "arm", "send", "answer"]);
    });
  });

  describe("failure causes", () => {
    it("names the HTTP status and body excerpt of a size failure on the event", async () => {
      const body = `{"error":{"message":"input is too large to process"}}${"x".repeat(400)}`;
      const cluster = fakeCluster({
        [PEER_A]: {
          health: true,
          embed: (input) => (input.length > 1 ? new Response(body, { status: 500 }) : undefined),
        },
      });
      const provider = makeProvider(cluster, { peers: PEER_A });
      const events: EmbeddingServerBatchFailure[] = [];
      provider.observeServerBatchFailures((event) => events.push(event));

      // One slot -> four micro-batches of 2 texts, each failing once on size.
      await provider.embedBatch(texts(8));

      expect(events).toHaveLength(4);
      expect(events[0].cause).toBe(`HTTP 500: ${body.slice(0, 200)}`);
    });

    it("names the socket error code of a reset on the size-failure event", async () => {
      const cluster = fakeCluster({
        [PEER_A]: { health: true, embed: (input) => (input.length > 1 ? "reset" : undefined) },
      });
      const provider = makeProvider(cluster, { peers: PEER_A });
      const events: EmbeddingServerBatchFailure[] = [];
      provider.observeServerBatchFailures((event) => events.push(event));

      await provider.embedBatch(texts(8));

      expect(events[0].cause).toMatch(/^UND_ERR_SOCKET: /);
      expect(events[0].cause).toContain("other side closed");
    });

    it("reports every endpoint failure with its kind, reason and time on the wire, until detached", async () => {
      const time = fakeTime();
      let outcome: "5xx" | "refused" = "5xx";
      const cluster = fakeCluster({
        [PEER_A]: {
          health: true,
          embed: () => (outcome === "refused" ? "refused" : new Response("model loading", { status: 503 })),
        },
        [PEER_B]: healthy(),
      });
      const fetchFn: typeof fetch = async (input, init) => {
        if (requestUrl(input) === `${PEER_A}/v1/embeddings`) time.advance(250);
        return cluster.fetch(input, init);
      };
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { failoverConsecutiveFailures: 3, unavailableRetryMaxWaitMs: 0 },
        `${PEER_A},${PEER_B}`,
        undefined,
        undefined,
        { fetch: fetchFn, ...time.deps, log: () => {} },
      );
      const events: EmbeddingEndpointFailure[] = [];
      const detach = provider.observeEndpointFailures((event) => events.push(event));

      await provider.embedBatch(texts(4));
      outcome = "refused";
      await provider.embedBatch(texts(4));

      expect(events).toEqual([
        { endpointUrl: PEER_A, kind: "transient", reason: "HTTP 503: model loading", elapsedMs: 250 },
        { endpointUrl: PEER_A, kind: "refused", reason: expect.stringContaining("ECONNREFUSED"), elapsedMs: 250 },
      ]);

      detach();
      await provider.embedBatch(texts(4));
      expect(events).toHaveLength(2);
    });
  });

  describe("busy endpoint is slow, not down (GitHub #11)", () => {
    const timeoutAbort = (): DOMException =>
      new DOMException("The operation was aborted due to timeout", "TimeoutError");
    /** Texts of `chars` characters each; the leading digits keep `vectorFor` meaningful. */
    const largeTexts = (n: number, chars: number): string[] =>
      Array.from({ length: n }, (_, i) => `t${i}`.padEnd(chars, "x"));
    const OLD_DEADLINE = (texts: number): number => 30_000 + texts * 200;

    it("gives a large request on an endpoint of unknown speed more than the per-text deadline", async () => {
      const cluster = fakeCluster({ [PEER_A]: healthy() });
      const deadlines: number[] = [];
      const fetchFn: typeof fetch = async (input, init) => {
        if (requestUrl(input).endsWith("/v1/embeddings")) {
          // The deadline is armed right before its request: pair them by position.
          sizes.push((JSON.parse(init?.body as string) as { input: string[] }).input.length);
        }
        return cluster.fetch(input, init);
      };
      const sizes: number[] = [];
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { unavailableRetryMaxWaitMs: 0 },
        PEER_A,
        undefined,
        undefined,
        {
          fetch: fetchFn,
          ...fakeTime().deps,
          log: () => {},
          requestTimeoutSignal: (ms) => {
            deadlines.push(ms);
            return AbortSignal.timeout(ms);
          },
        },
      );

      // Chunks of ~4k chars — the CPU-host requests of the issue that never fit their per-text deadline.
      await provider.embedBatch(largeTexts(32, 4_000));

      expect(deadlines.length).toBeGreaterThan(0);
      deadlines.forEach((deadline, i) => {
        expect(deadline).toBeGreaterThan(OLD_DEADLINE(sizes[i]));
      });
    });

    it("retries a timed-out request with a longer deadline instead of the same one", async () => {
      const time = fakeTime();
      const cluster = fakeCluster({ [PEER_A]: healthy() });
      const deadlines: number[] = [];
      let timedOut = false;
      const fetchFn: typeof fetch = async (input, init) => {
        if (requestUrl(input).endsWith("/v1/embeddings") && !timedOut) {
          timedOut = true;
          time.advance(deadlines[deadlines.length - 1]);
          throw timeoutAbort();
        }
        return cluster.fetch(input, init);
      };
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { failoverConsecutiveFailures: 3, unavailableRetryMaxWaitMs: 3_600_000 },
        PEER_A,
        undefined,
        undefined,
        {
          fetch: fetchFn,
          ...time.deps,
          log: () => {},
          requestTimeoutSignal: (ms) => {
            deadlines.push(ms);
            return AbortSignal.timeout(ms);
          },
        },
      );

      await provider.embedBatch(largeTexts(4, 4_000));

      // The timed-out micro-batch returns to the front of the queue: deadlines[1] is its retry.
      expect(deadlines[1]).toBeGreaterThan(deadlines[0]);
    });

    it("keeps the per-text deadline on an endpoint measured fast", async () => {
      const time = fakeTime();
      const cluster = fakeCluster({ [PEER_A]: healthy() });
      const deadlines: number[] = [];
      const sizes: number[] = [];
      const fetchFn: typeof fetch = async (input, init) => {
        // 1ms per request: a GPU-class endpoint embedding megabytes per second.
        if (requestUrl(input).endsWith("/v1/embeddings")) {
          sizes.push((JSON.parse(init?.body as string) as { input: string[] }).input.length);
          time.advance(1);
        }
        return cluster.fetch(input, init);
      };
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { unavailableRetryMaxWaitMs: 0 },
        PEER_A,
        undefined,
        undefined,
        {
          fetch: fetchFn,
          ...time.deps,
          log: () => {},
          requestTimeoutSignal: (ms) => {
            deadlines.push(ms);
            return AbortSignal.timeout(ms);
          },
        },
      );

      await provider.embedBatch(largeTexts(32, 4_000));
      const measuredFrom = deadlines.length;
      await provider.embedBatch(largeTexts(32, 4_000));

      expect(deadlines.length).toBeGreaterThan(measuredFrom);
      for (let i = measuredFrom; i < deadlines.length; i++) expect(deadlines[i]).toBe(OLD_DEADLINE(sizes[i]));
    });

    it("a /health timeout on a port that accepts connections keeps the endpoint healthy and leaves no verdict", async () => {
      const time = fakeTime();
      const dir = mkdtempSync(join(tmpdir(), "llama-verdicts-"));
      try {
        const verdicts = () =>
          new EmbeddingEndpointDownVerdictStore(join(dir, "embedding-endpoint-health.json"), { now: time.deps.now });
        const fetchFn = async (): Promise<Response> => {
          throw timeoutAbort();
        };
        const provider = new LlamaServerEmbeddings(
          MODEL,
          undefined,
          { failoverConsecutiveFailures: 3 },
          PEER_A,
          undefined,
          undefined,
          {
            fetch: fetchFn as unknown as typeof globalThis.fetch,
            ...time.deps,
            log: () => {},
            endpointDownVerdicts: verdicts(),
            portAcceptsConnection: async () => true,
          },
        );

        expect(await provider.checkHealth()).toBe(true);
        expect(verdicts().liveVerdicts()).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("a /health timeout on a port that accepts no connection is still a down endpoint", async () => {
      const time = fakeTime();
      const fetchFn = async (): Promise<Response> => {
        throw timeoutAbort();
      };
      const provider = new LlamaServerEmbeddings(
        MODEL,
        undefined,
        { failoverConsecutiveFailures: 3 },
        PEER_A,
        undefined,
        undefined,
        {
          fetch: fetchFn as unknown as typeof globalThis.fetch,
          ...time.deps,
          log: () => {},
          portAcceptsConnection: async () => false,
        },
      );

      expect(await provider.checkHealth()).toBe(false);
      expect(provider.getPrimaryUnavailableReason()).toContain("timed out");
    });

    it("a /props timeout on a busy endpoint keeps its last known slot count and leaves no verdict", async () => {
      const time = fakeTime();
      const dir = mkdtempSync(join(tmpdir(), "llama-verdicts-"));
      try {
        const verdicts = () =>
          new EmbeddingEndpointDownVerdictStore(join(dir, "embedding-endpoint-health.json"), { now: time.deps.now });
        const cluster = fakeCluster({ [PEER_A]: healthy({ total_slots: 2 }) });
        let failed = false;
        let inFlight = 0;
        let peakAfterFailure = 0;
        const fetchFn: typeof fetch = async (input, init) => {
          const target = requestUrl(input);
          if (target.endsWith("/props") && failed) throw timeoutAbort();
          if (target.endsWith("/v1/embeddings")) {
            if (!failed) {
              failed = true;
              return new Response("busy", { status: 503 });
            }
            inFlight += 1;
            peakAfterFailure = Math.max(peakAfterFailure, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight -= 1;
          }
          return cluster.fetch(input, init);
        };
        const provider = new LlamaServerEmbeddings(
          MODEL,
          undefined,
          { failoverConsecutiveFailures: 3, unavailableRetryMaxWaitMs: 60_000 },
          PEER_A,
          undefined,
          undefined,
          {
            fetch: fetchFn,
            ...time.deps,
            log: () => {},
            endpointDownVerdicts: verdicts(),
            portAcceptsConnection: async () => true,
          },
        );

        const results = await provider.embedBatch(texts(8));

        expect(results.map((r) => r.embedding[0])).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(peakAfterFailure).toBe(2);
        expect(verdicts().liveVerdicts()).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
