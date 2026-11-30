/**
 * Does an HTTP endpoint's port accept a TCP connection?
 *
 * An HTTP request that timed out says nothing about WHY: the host may be gone
 * (no SYN-ACK ever arrives) or the server may be alive and too busy to answer
 * in time. The kernel completes the handshake from the listen backlog however
 * loaded the process is, so a completed connect separates the two (GitHub #11:
 * a CPU-only llama-server saturated by embedding work missed its 3s `/health`
 * probe and was declared down while it kept serving).
 */

import { createConnection } from "node:net";

const DEFAULT_PORT_BY_PROTOCOL: Readonly<Record<string, number>> = { "http:": 80, "https:": 443 };

/** True once a TCP connection to `url`'s host and port completes within `timeoutMs`; false otherwise. */
export async function portAcceptsConnection(url: string, timeoutMs: number): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const port = parsed.port === "" ? DEFAULT_PORT_BY_PROTOCOL[parsed.protocol] : Number(parsed.port);
  if (port === undefined || !Number.isFinite(port)) return false;
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");

  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host, port });
    const settle = (accepted: boolean): void => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(timeoutMs, () => {
      settle(false);
    });
    socket.once("connect", () => {
      settle(true);
    });
    socket.once("error", () => {
      settle(false);
    });
  });
}
