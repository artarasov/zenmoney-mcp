import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZenMoneyAPI } from "../src/api.js";

const REQUEST = { currentClientTimestamp: 1, serverTimestamp: 1 };

let server: Server;

// Sends the client's requests to a local server that answers with `listener`
async function answerWith(listener: RequestListener) {
  server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
    realFetch(`http://127.0.0.1:${port}/`, init)
  );
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe("ZenMoneyAPI timeout", () => {
  it("should give up on a request that gets no answer", async () => {
    await answerWith(() => {});

    await expect(new ZenMoneyAPI("token", 100).diff(REQUEST)).rejects.toThrow(
      /did not answer within 0\.1 s.*may still have been saved/
    );
  });

  it("should give up on a response whose body never ends", async () => {
    await answerWith((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"serverTimestamp":');
    });

    await expect(new ZenMoneyAPI("token", 100).diff(REQUEST)).rejects.toThrow(
      "did not answer within"
    );
  });

  it("should take the timeout from ZENMONEY_TIMEOUT_MS", async () => {
    vi.stubEnv("ZENMONEY_TIMEOUT_MS", "100");
    await answerWith(() => {});

    await expect(new ZenMoneyAPI("token").diff(REQUEST)).rejects.toThrow(
      "did not answer within 0.1 s"
    );
  });

  it.each(["", "abc", "0", "-5", "1.5", "2147483648"])(
    "should use the default when ZENMONEY_TIMEOUT_MS is %j",
    async (value) => {
      vi.stubEnv("ZENMONEY_TIMEOUT_MS", value);
      const timeout = vi.spyOn(AbortSignal, "timeout");
      await answerWith((_req, res) => res.end('{"serverTimestamp":2}'));

      await new ZenMoneyAPI("token").diff(REQUEST);

      expect(timeout).toHaveBeenCalledWith(60_000);
    }
  );

  it("should return an answer that arrives in time", async () => {
    await answerWith((_req, res) => res.end('{"serverTimestamp":2}'));

    await expect(new ZenMoneyAPI("token", 5000).diff(REQUEST)).resolves.toEqual({
      serverTimestamp: 2,
    });
  });
});
