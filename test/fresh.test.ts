import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ZenMoneyAPI } from "../src/api.js";
import { ZenState } from "../src/state.js";
import { registerAccountTools } from "../src/tools/accounts.js";
import { syncBeforeEachTool } from "../src/tools/fresh.js";
import { registerSyncTools } from "../src/tools/sync.js";
import { registerTransactionTools } from "../src/tools/transactions.js";
import { makeDiffResponse, makeTransaction } from "./fixtures.js";
import { connectPair, createMcpPair, createMockApi, getTextContent } from "./helpers.js";

const EXPENSE = { account: "Checking", amount: 5, date: "2026-03-20" };

let api: ZenMoneyAPI;
let pair: Awaited<ReturnType<typeof createMcpPair>>;
let now: number;

beforeEach(async () => {
  now = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  api = createMockApi();
  const state = new ZenState(api, 30_000);
  pair = await createMcpPair();
  syncBeforeEachTool(pair.server, state);
  registerSyncTools(pair.server, state);
  registerAccountTools(pair.server, state);
  registerTransactionTools(pair.server, api, state);
  await connectPair(pair);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const call = (name: string, args: Record<string, unknown> = {}) =>
  pair.client.callTool({ name, arguments: args });
const requests = () => vi.mocked(api.diff).mock.calls.map(([request]) => request);

describe("sync before each tool", () => {
  it("should load everything on the first call", async () => {
    expect(getTextContent(await call("list_accounts"))).toContain("Checking");
    expect(requests()).toEqual([expect.objectContaining({ serverTimestamp: 0 })]);
  });

  it("should sync again only when the data is older than the TTL", async () => {
    await call("list_accounts");
    now += 29_000;
    await call("list_accounts");
    expect(api.diff).toHaveBeenCalledTimes(1);

    now += 1_000;
    await call("list_accounts");
    expect(requests()[1]).toMatchObject({ serverTimestamp: 1700000000 });
    expect(api.diff).toHaveBeenCalledTimes(2);
  });

  it("should share one sync between parallel calls", async () => {
    await Promise.all([call("list_accounts"), call("list_transactions"), call("list_accounts")]);
    expect(api.diff).toHaveBeenCalledTimes(1);
  });

  it("should not sync twice for sync_data", async () => {
    await call("sync_data");
    expect(api.diff).toHaveBeenCalledTimes(1);
  });

  it("should count the response to a write as a sync", async () => {
    await call("list_accounts");
    now += 20_000;
    await call("add_expense", EXPENSE);
    now += 20_000;
    await call("list_accounts");
    expect(api.diff).toHaveBeenCalledTimes(2);
  });

  it("should sync after a failed write, which may have been saved", async () => {
    await call("list_accounts");
    vi.mocked(api.diff).mockRejectedValueOnce(new Error("did not answer"));
    await call("add_expense", EXPENSE);
    await call("list_accounts");
    expect(api.diff).toHaveBeenCalledTimes(3);
    expect(requests()[2]).not.toHaveProperty("transaction");

    await call("list_accounts");
    expect(api.diff).toHaveBeenCalledTimes(3);
  });

  it("should catch up before a write queued behind a failed one", async () => {
    vi.mocked(api.diff).mockResolvedValueOnce(
      makeDiffResponse({ transaction: [makeTransaction({ id: "tx-1", outcome: 5 })] })
    );
    await call("list_accounts");
    vi.mocked(api.diff)
      .mockRejectedValueOnce(new Error("did not answer"))
      .mockResolvedValueOnce(
        makeDiffResponse({
          transaction: [makeTransaction({ id: "tx-1", outcome: 5, comment: "saved" })],
        })
      );

    await Promise.all([
      call("update_transaction", { id: "tx-1", comment: "saved" }),
      call("update_transaction", { id: "tx-1", payee: "Shop" }),
    ]);

    expect(requests()).toHaveLength(4);
    expect(requests()[2]).not.toHaveProperty("transaction");
    expect(requests()[3].transaction![0]).toMatchObject({ comment: "saved", payee: "Shop" });
  });
});

describe("when the sync fails", () => {
  it("should read from the data it has and say how old it is", async () => {
    await call("list_accounts");
    now += 5 * 60_000;
    vi.mocked(api.diff).mockRejectedValueOnce(new Error("offline"));

    const result = await call("list_accounts");

    expect(result.isError).toBeFalsy();
    expect(getTextContent(result)).toContain("Checking");
    expect(getTextContent(result)).toContain(
      "Note: could not sync with ZenMoney (offline). This is data from 5 min ago."
    );
  });

  it("should read from the data it has when ZenMoney does not answer", async () => {
    await call("list_accounts");
    now += 5 * 60_000;
    vi.mocked(api.diff).mockReturnValueOnce(new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const pending = call("list_accounts");
    await vi.waitFor(() => expect(api.diff).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(10_000);
    const text = getTextContent(await pending);

    expect(text).toContain("Checking");
    expect(text).toContain("could not sync with ZenMoney (no answer in 10 s)");
  });

  it("should refuse to write", async () => {
    await call("list_accounts");
    now += 5 * 60_000;
    vi.mocked(api.diff).mockRejectedValueOnce(new Error("offline"));

    const result = await call("add_expense", EXPENSE);

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("Nothing was changed");
    expect(api.diff).toHaveBeenCalledTimes(2);
    expect(requests()[1]).not.toHaveProperty("transaction");
  });

  it("should report the error when there is no data yet", async () => {
    vi.mocked(api.diff).mockRejectedValueOnce(new Error("offline"));

    const result = await call("list_accounts");

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toBe("Could not load data from ZenMoney: offline");
  });
});

it("should not write when the call is cancelled during the sync", async () => {
  let answer!: () => void;
  vi.mocked(api.diff).mockImplementationOnce(
    () => new Promise((resolve) => (answer = () => resolve(makeDiffResponse())))
  );
  const cancel = new AbortController();
  const pending = pair.client
    .callTool({ name: "add_expense", arguments: EXPENSE }, undefined, { signal: cancel.signal })
    .catch(() => undefined);
  await vi.waitFor(() => expect(api.diff).toHaveBeenCalledTimes(1));

  cancel.abort();
  await pending;
  // A round trip, so that the server has seen the cancellation
  await pair.client.ping();
  answer();
  await call("list_accounts");

  expect(api.diff).toHaveBeenCalledTimes(1);
});

describe("ZENMONEY_SYNC_TTL", () => {
  it.each([
    [undefined, 30],
    ["", 30],
    ["soon", 30],
    ["-1", 30],
    ["0", 0],
    ["120", 120],
  ])("should turn %j into %i s", async (value, seconds) => {
    vi.stubEnv("ZENMONEY_SYNC_TTL", value);
    const state = new ZenState(api);
    await state.sync();
    vi.mocked(api.diff).mockClear();

    if (seconds > 0) {
      now += seconds * 1000 - 1;
      await state.ensureFresh();
      expect(api.diff).not.toHaveBeenCalled();
      now += 1;
    }
    await state.ensureFresh();
    expect(api.diff).toHaveBeenCalledTimes(1);
  });
});
