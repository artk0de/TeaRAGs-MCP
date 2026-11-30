/**
 * `QdrantPointStore` point reads, driven through a real `QdrantConnection` so
 * the connection's own failure classification (`call`) runs exactly as in
 * production; only the REST client underneath is a fake.
 *
 * `getPoint` answers `null` for any failure that is not a lost connection —
 * right for its lenient callers, wrong for a reader that must tell "the point is
 * absent" from "the read failed" (bd tea-rags-mcp-k8gac, F3-1): through it a
 * 500 or a timeout on the indexing marker read as "no pending seed", and a
 * `--force-enrichments` recompute stamped over the seed.
 */

import { describe, expect, it, vi } from "vitest";

import { InfraError } from "../../../../src/core/adapters/errors.js";
import { QdrantConnection, type EmbeddedDaemonProbe } from "../../../../src/core/adapters/qdrant/connection.js";
import {
  QdrantOperationError,
  QdrantRecoveringError,
  QdrantStartingError,
  QdrantUnavailableError,
} from "../../../../src/core/adapters/qdrant/errors.js";
import { QdrantPointStore } from "../../../../src/core/adapters/qdrant/point-store.js";

const URL = "http://127.0.0.1:6333";

/** A point store whose client answers `retrieve` with `retrieve`. */
function storeOver(retrieve: () => Promise<unknown>, daemon?: EmbeddedDaemonProbe) {
  const connection = new QdrantConnection(URL, undefined, undefined, daemon);
  const client = { retrieve: vi.fn(retrieve) };
  connection.client = client as never;
  // A transport retry installs a new client. Stay on the stub unless a test
  // replaces this to prove the dead socket is dropped.
  connection.createClient = () => client as never;
  return { store: new QdrantPointStore(connection), client, connection };
}

function daemonIn(phase: "starting" | "recovering"): EmbeddedDaemonProbe {
  return { startupPhase: () => phase, pid: 99999, storagePath: "/tmp/qdrant-test" };
}

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });
const abortError = () => Object.assign(new Error("The operation was aborted"), { name: "AbortError" });

describe("QdrantPointStore#getPointOrThrow", () => {
  it("answers the point, its id normalized on the way in", async () => {
    const { store, client } = storeOver(async () => [{ id: 7, payload: { k: "v" } }]);

    await expect(store.getPointOrThrow("col", 7)).resolves.toEqual({ id: 7, payload: { k: "v" } });
    expect(client.retrieve).toHaveBeenCalledWith("col", { ids: [7] });
  });

  it("answers null only when Qdrant answered and the point is not there", async () => {
    const { store } = storeOver(async () => []);

    await expect(store.getPointOrThrow("col", "marker")).resolves.toBeNull();
  });

  // Each of these came back `null` through `getPoint` — "absent" — and only a
  // refused connection reached the caller. A request timeout is NOT in this
  // table: a hung read is a transport failure now, retried on a fresh client
  // (the two tests below), not an answered business failure.
  const answeredFailures: { label: string; make: () => Error }[] = [
    { label: "an HTTP 500", make: () => httpError(500, "Internal Server Error") },
    { label: "an HTTP 503", make: () => httpError(503, "Service Unavailable") },
    { label: "a client error with no status", make: () => new Error("qdrant timeout") },
  ];

  for (const { label, make } of answeredFailures) {
    it(`throws a typed operation error on ${label}, keeping the client's error as cause`, async () => {
      const raw = make();
      const { store } = storeOver(async () => Promise.reject(raw));

      const read = store.getPointOrThrow("col", "marker");

      await expect(read).rejects.toBeInstanceOf(QdrantOperationError);
      await expect(read).rejects.toMatchObject({ code: "INFRA_QDRANT_OPERATION_FAILED", cause: raw });
    });
  }

  it("retries a hung read once on a fresh client and answers from it", async () => {
    const { store, client, connection } = storeOver(async () => Promise.reject(abortError()));
    const fresh = { retrieve: vi.fn().mockResolvedValue([{ id: 7, payload: { k: "fresh" } }]) };
    connection.createClient = () => fresh as never;

    await expect(store.getPointOrThrow("col", "marker")).resolves.toEqual({ id: 7, payload: { k: "fresh" } });
    expect(client.retrieve).toHaveBeenCalledTimes(1);
    expect(fresh.retrieve).toHaveBeenCalledTimes(1);
    expect(connection.client).toBe(fresh);
  });

  it("keeps a persistent hang typed as unavailability, the abort preserved as cause", async () => {
    const raw = abortError();
    const { store, client } = storeOver(async () => Promise.reject(raw));

    const read = store.getPointOrThrow("col", "marker");

    await expect(read).rejects.toBeInstanceOf(QdrantUnavailableError);
    await expect(read).rejects.toMatchObject({ code: "INFRA_QDRANT_UNAVAILABLE", cause: raw });
    expect(client.retrieve).toHaveBeenCalledTimes(2);
  });

  it("keeps a daemon that is still starting typed as starting", async () => {
    const { store } = storeOver(async () => Promise.reject(new TypeError("fetch failed")), daemonIn("starting"));

    await expect(store.getPointOrThrow("col", "marker")).rejects.toBeInstanceOf(QdrantStartingError);
  });

  it("keeps a daemon that is recovering shards typed as recovering", async () => {
    const { store } = storeOver(async () => Promise.reject(new TypeError("fetch failed")), daemonIn("recovering"));

    await expect(store.getPointOrThrow("col", "marker")).rejects.toBeInstanceOf(QdrantRecoveringError);
  });

  it("keeps a refused connection typed as unavailability", async () => {
    const { store } = storeOver(async () => Promise.reject(new TypeError("fetch failed")));

    await expect(store.getPointOrThrow("col", "marker")).rejects.toBeInstanceOf(QdrantUnavailableError);
  });

  it("never lets a raw client rejection through, even one that is not an Error", async () => {
    const { store } = storeOver(vi.fn().mockRejectedValue({ status: 500 }));

    const read = store.getPointOrThrow("col", "marker");

    await expect(read).rejects.toBeInstanceOf(InfraError);
    await expect(read).rejects.toMatchObject({ code: "INFRA_QDRANT_OPERATION_FAILED" });
  });
});

describe("QdrantPointStore#getPoint", () => {
  // The lenient read keeps its contract for its other callers: absence and an
  // answered failure look alike, a lost connection does not.
  it("answers null for an answered failure and for a daemon still starting", async () => {
    await expect(
      storeOver(async () => Promise.reject(httpError(500, "Internal Server Error"))).store.getPoint("col", 1),
    ).resolves.toBeNull();
    await expect(
      storeOver(async () => Promise.reject(new TypeError("fetch failed")), daemonIn("starting")).store.getPoint(
        "col",
        1,
      ),
    ).resolves.toBeNull();
  });

  it("still throws when the connection is refused", async () => {
    const { store } = storeOver(async () => Promise.reject(new TypeError("fetch failed")));

    await expect(store.getPoint("col", 1)).rejects.toBeInstanceOf(QdrantUnavailableError);
  });

  it("still throws when the read hangs through the fresh-client retry — unknown is not absent", async () => {
    const { store } = storeOver(async () => Promise.reject(abortError()));

    await expect(store.getPoint("col", 1)).rejects.toBeInstanceOf(QdrantUnavailableError);
  });
});

/**
 * `retrieveDenseVectors` (bd tea-rags-mcp-xi2r9, WTO-5): the working tree's
 * dense floor reuses the stored vector of a base point whose content a delta
 * row repeats byte for byte, so it reads points by id WITH their dense vector
 * and a narrowed payload. A hybrid collection names the dense vector `dense`.
 */
describe("QdrantPointStore#retrieveDenseVectors", () => {
  it("reads the points by stored id with the named payload and every vector", async () => {
    const { store, client } = storeOver(async () => [{ id: 7, payload: { content: "x" }, vector: [0.1, 0.2] }]);

    await store.retrieveDenseVectors("col", [7], ["content"]);

    expect(client.retrieve).toHaveBeenCalledWith("col", {
      ids: [7],
      with_payload: { include: ["content"] },
      with_vector: true,
    });
  });

  it("answers the bare vector of a single-vector collection and the dense one of a hybrid collection", async () => {
    const { store } = storeOver(async () => [
      { id: 1, payload: { content: "a" }, vector: [0.1, 0.2] },
      { id: 2, payload: { content: "b" }, vector: { dense: [0.3, 0.4], sparse: { indices: [1], values: [1] } } },
      { id: 3, payload: { content: "c" } },
    ]);

    await expect(store.retrieveDenseVectors("col", [1, 2, 3], ["content"])).resolves.toEqual([
      { id: 1, payload: { content: "a" }, vector: [0.1, 0.2] },
      { id: 2, payload: { content: "b" }, vector: [0.3, 0.4] },
      { id: 3, payload: { content: "c" } },
    ]);
  });

  it("asks nothing for no ids", async () => {
    const { store, client } = storeOver(async () => []);

    await expect(store.retrieveDenseVectors("col", [], ["content"])).resolves.toEqual([]);
    expect(client.retrieve).not.toHaveBeenCalled();
  });

  it("surfaces a failed read as an InfraError", async () => {
    const { store } = storeOver(async () => Promise.reject(httpError(500, "boom")));

    await expect(store.retrieveDenseVectors("col", [1], ["content"])).rejects.toBeInstanceOf(InfraError);
  });
});

/**
 * `getPoints` (bd tea-rags-mcp-4qdj0): find_symbol scrolls a lean payload over
 * the symbol filters' superset and hydrates only the rows that survive the
 * post-filters — one multi-id retrieve with the full payload, no vectors.
 */
describe("QdrantPointStore#getPoints", () => {
  it("reads the points by id in one retrieve, full payload and no vector", async () => {
    const { store, client } = storeOver(async () => [{ id: 7, payload: { content: "x" } }]);

    await store.getPoints("col", [7, 8]);

    expect(client.retrieve).toHaveBeenCalledTimes(1);
    expect(client.retrieve).toHaveBeenCalledWith("col", { ids: [7, 8], with_payload: true, with_vector: false });
  });

  it("answers in request order and leaves out an id Qdrant does not hold", async () => {
    const { store } = storeOver(async () => [
      { id: 3, payload: { content: "c" } },
      { id: 1, payload: { content: "a" } },
      { id: 4 },
    ]);

    await expect(store.getPoints("col", [1, 2, 3, 4])).resolves.toEqual([
      { id: 1, payload: { content: "a" } },
      { id: 3, payload: { content: "c" } },
      { id: 4, payload: {} },
    ]);
  });

  it("asks nothing for no ids", async () => {
    const { store, client } = storeOver(async () => []);

    await expect(store.getPoints("col", [])).resolves.toEqual([]);
    expect(client.retrieve).not.toHaveBeenCalled();
  });

  it("surfaces a failed read as an InfraError", async () => {
    const { store } = storeOver(async () => Promise.reject(httpError(500, "boom")));

    await expect(store.getPoints("col", [1])).rejects.toBeInstanceOf(InfraError);
  });
});
