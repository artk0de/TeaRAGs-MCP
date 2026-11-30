import { createServer, type Server } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { portAcceptsConnection } from "../../../../../src/core/adapters/embeddings/utils/port-accepts-connection.js";

async function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as { port: number }).port);
    });
  });
}

describe("portAcceptsConnection", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        async (server) =>
          new Promise<void>((resolve) =>
            server.close(() => {
              resolve();
            }),
          ),
      ),
    );
  });

  it("is true for a listening port even when the server never answers a byte", async () => {
    // A server that accepts and then says nothing: the busy llama-server of GitHub #11.
    const server = createServer(() => {});
    servers.push(server);
    const port = await listen(server);

    expect(await portAcceptsConnection(`http://127.0.0.1:${port}`, 1_000)).toBe(true);
  });

  it("is false for a port nothing listens on", async () => {
    const server = createServer();
    const port = await listen(server);
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );

    expect(await portAcceptsConnection(`http://127.0.0.1:${port}`, 1_000)).toBe(false);
  });

  it("is false for a URL it cannot parse", async () => {
    expect(await portAcceptsConnection("not a url", 1_000)).toBe(false);
  });
});
