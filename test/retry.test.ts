import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZenMoneyAPI } from "../src/api.js";

const REQUEST = {
  currentClientTimestamp: 1,
  serverTimestamp: 1,
  transaction: [{ id: "tx-1" }],
};

const ok = () => new Response('{"serverTimestamp":2}');
const failed = (status: number, headers?: Record<string, string>) =>
  new Response("try later", { status, headers });
const dropped = (message: string) => new TypeError(message, { cause: new Error("ECONNRESET") });

const fetchMock = vi.fn<typeof fetch>();
let startedAt: number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  startedAt = Date.now();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

// Runs the request with waits skipped, and tells how long they took
async function diff() {
  const result = new ZenMoneyAPI("token").diff(REQUEST).then(
    (value) => ({ value, error: undefined }),
    (error: Error) => ({ value: undefined, error: error.message })
  );
  await vi.runAllTimersAsync();
  return { ...(await result), waited: Date.now() - startedAt };
}

describe("ZenMoneyAPI retries", () => {
  it.each([429, 502, 503, 504])("should repeat the same request after a %i", async (status) => {
    fetchMock.mockResolvedValueOnce(failed(status)).mockResolvedValueOnce(ok());

    expect(await diff()).toMatchObject({ value: { serverTimestamp: 2 }, waited: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]!.body).toBe(fetchMock.mock.calls[0][1]!.body);
  });

  it("should repeat after a failed connection", async () => {
    fetchMock.mockRejectedValueOnce(dropped("fetch failed")).mockResolvedValueOnce(ok());

    expect(await diff()).toMatchObject({ value: { serverTimestamp: 2 } });
  });

  it("should repeat when the connection breaks in the middle of the answer", async () => {
    const broken = new ReadableStream({
      start: (controller) => controller.error(dropped("terminated")),
    });
    fetchMock.mockResolvedValueOnce(new Response(broken)).mockResolvedValueOnce(ok());

    expect(await diff()).toMatchObject({ value: { serverTimestamp: 2 } });
  });

  it("should give up after two repeats and warn that a change may be saved", async () => {
    fetchMock.mockImplementation(async () => failed(503));

    const { error, waited } = await diff();

    expect(error).toMatch(/ZenMoney API error 503: try later.*may still have been saved/);
    expect(waited).toBe(2500);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("should warn about a change that an earlier attempt may have saved", async () => {
    fetchMock
      .mockRejectedValueOnce(dropped("fetch failed"))
      .mockResolvedValueOnce(failed(400));

    expect((await diff()).error).toMatch(/error 400.*may still have been saved/);
  });

  it.each([400, 401, 500])("should not repeat after a %i", async (status) => {
    fetchMock.mockResolvedValueOnce(failed(status));

    expect((await diff()).error).toContain(`ZenMoney API error ${status}: try later`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("should not repeat a request that fetch refuses to send", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Cannot convert argument to a ByteString"));

    expect((await diff()).error).toBe("Cannot convert argument to a ByteString");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("should give all attempts one timeout to share", async () => {
    fetchMock.mockResolvedValueOnce(failed(503)).mockResolvedValueOnce(ok());

    await diff();

    const [first, second] = fetchMock.mock.calls.map(([, init]) => init!.signal);
    expect(first).toBeInstanceOf(AbortSignal);
    expect(second).toBe(first);
  });

  it("should not repeat after a timeout", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));

    expect((await diff()).error).toContain("did not answer within 60 s");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("should wait as long as Retry-After says", async () => {
    fetchMock
      .mockResolvedValueOnce(failed(429, { "Retry-After": "3" }))
      .mockImplementationOnce(async () =>
        failed(503, { "Retry-After": new Date(Date.now() + 5000).toUTCString() })
      )
      .mockResolvedValueOnce(ok());

    const { value, waited } = await diff();

    expect(value).toEqual({ serverTimestamp: 2 });
    // The date form has whole seconds only
    expect(waited).toBeGreaterThan(3000 + 3900);
    expect(waited).toBeLessThanOrEqual(3000 + 5000);
  });

  it("should report the error at once when Retry-After is too long", async () => {
    fetchMock.mockResolvedValueOnce(failed(429, { "Retry-After": "60" }));

    expect(await diff()).toMatchObject({
      error: "ZenMoney API error 429: try later",
      waited: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
