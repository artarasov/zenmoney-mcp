import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Account, DiffResponse, Tag, ZenMoneyAPI } from "../src/api.js";
import { ZenState } from "../src/state.js";
import { registerTransactionTools } from "../src/tools/transactions.js";
import {
  makeDiffResponse,
  makeTransaction,
  CHECKING,
  SAVINGS,
  EURO_CARD,
  FOOD,
  RESTAURANTS,
  SALARY,
} from "./fixtures.js";
import { getTextContent } from "./helpers.js";

let server: McpServer;
let client: Client;
let api: ZenMoneyAPI;
let state: ZenState;

async function setup(opts?: {
  synced?: boolean;
  transactions?: ReturnType<typeof makeTransaction>[];
  tags?: Tag[];
  accounts?: Account[];
}) {
  const diffResp = makeDiffResponse({
    transaction: opts?.transactions ?? [],
    ...(opts?.tags ? { tag: opts.tags } : {}),
    ...(opts?.accounts ? { account: opts.accounts } : {}),
  });

  api = {
    diff: vi.fn().mockResolvedValue(diffResp),
    suggest: vi.fn(),
  } as unknown as ZenMoneyAPI;

  state = new ZenState(api);
  if (opts?.synced !== false) {
    await state.sync();
    // Reset mock so tool calls are tracked separately. A write is answered
    // with what changed since the last sync, which here is nothing.
    vi.mocked(api.diff).mockClear();
    vi.mocked(api.diff).mockResolvedValue(
      emptyDiff(diffResp.serverTimestamp + 1)
    );
  }

  server = new McpServer({ name: "test", version: "1.0.0" });
  registerTransactionTools(server, api, state);

  client = new Client({ name: "test-client", version: "1.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
}

function emptyDiff(serverTimestamp: number) {
  return makeDiffResponse({
    serverTimestamp,
    instrument: [],
    company: [],
    user: [],
    account: [],
    tag: [],
    merchant: [],
    transaction: [],
    deletion: [],
  });
}

async function callTool(name: string, args: Record<string, unknown>) {
  return client.callTool({ name, arguments: args });
}

describe("add_expense", () => {
  beforeEach(() => setup());

  it("should create an expense transaction", async () => {
    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 42.5,
      date: "2026-03-20",
    });

    const text = getTextContent(result);
    expect(text).toContain("Expense added");
    expect(text).toContain("42.5 USD");
    expect(text).toContain("Checking");
    expect(text).toContain("2026-03-20");

    // Verify API was called with correct transaction shape
    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [
          expect.objectContaining({
            outcome: 42.5,
            income: 0,
            outcomeAccount: "acc-checking",
            incomeAccount: "acc-checking",
            outcomeInstrument: 1,
            incomeInstrument: 1,
            date: "2026-03-20",
          }),
        ],
      })
    );
  });

  it("should resolve account by UUID", async () => {
    const result = await callTool("add_expense", {
      account: "acc-checking",
      amount: 10,
      date: "2026-03-20",
    });
    expect(getTextContent(result)).toContain("Expense added");
  });

  it("should attach category", async () => {
    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 25,
      date: "2026-03-20",
      category: "Food",
    });

    const text = getTextContent(result);
    expect(text).toContain("Food");

    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [expect.objectContaining({ tag: ["tag-food"] })],
      })
    );
  });

  it("should attach payee and comment", async () => {
    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 15,
      date: "2026-03-20",
      payee: "Coffee Shop",
      comment: "morning coffee",
    });

    const text = getTextContent(result);
    expect(text).toContain("Coffee Shop");
    expect(text).toContain("morning coffee");
  });

  it("should error when account not found", async () => {
    const result = await callTool("add_expense", {
      account: "Nonexistent",
      amount: 10,
      date: "2026-03-20",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("not found");
  });

  it("should error when not synced", async () => {
    await setup({ synced: false });

    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 10,
      date: "2026-03-20",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("not synced");
  });

  it("should handle API errors", async () => {
    vi.mocked(api.diff).mockRejectedValue(new Error("Network error"));

    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 10,
      date: "2026-03-20",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("Network error");
  });

  it("should use account instrument for currency", async () => {
    const result = await callTool("add_expense", {
      account: "Euro Card",
      amount: 100,
      date: "2026-03-20",
    });

    const text = getTextContent(result);
    expect(text).toContain("100 EUR");

    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [
          expect.objectContaining({
            outcomeInstrument: 2,
            incomeInstrument: 2,
          }),
        ],
      })
    );
  });

  it("should push transaction to local state on success", async () => {
    const before = state.transactions.length;
    await callTool("add_expense", {
      account: "Checking",
      amount: 10,
      date: "2026-03-20",
    });
    expect(state.transactions.length).toBe(before + 1);
  });
});

describe("add_income", () => {
  beforeEach(() => setup());

  it("should create an income transaction", async () => {
    const result = await callTool("add_income", {
      account: "Checking",
      amount: 3000,
      date: "2026-03-01",
    });

    const text = getTextContent(result);
    expect(text).toContain("Income added");
    expect(text).toContain("3000 USD");

    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [
          expect.objectContaining({
            income: 3000,
            outcome: 0,
            incomeAccount: "acc-checking",
            outcomeAccount: "acc-checking",
          }),
        ],
      })
    );
  });

  it("should error when account not found", async () => {
    const result = await callTool("add_income", {
      account: "Nonexistent",
      amount: 100,
      date: "2026-03-01",
    });
    expect(result.isError).toBe(true);
  });

  it("should error when not synced", async () => {
    await setup({ synced: false });
    const result = await callTool("add_income", {
      account: "Checking",
      amount: 100,
      date: "2026-03-01",
    });
    expect(result.isError).toBe(true);
  });
});

describe("add_transfer", () => {
  beforeEach(() => setup());

  it("should reject a transfer to the same account", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "acc-checking",
      amount: 10,
      date: "2026-03-20",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("same account");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should create a same-currency transfer", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Savings",
      amount: 500,
      date: "2026-03-20",
    });

    const text = getTextContent(result);
    expect(text).toContain("Transfer added");
    expect(text).toContain("Checking");
    expect(text).toContain("Savings");
    expect(text).toContain("500 USD");

    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [
          expect.objectContaining({
            outcome: 500,
            income: 500,
            outcomeAccount: "acc-checking",
            incomeAccount: "acc-savings",
            outcomeInstrument: 1,
            incomeInstrument: 1,
          }),
        ],
      })
    );
  });

  it("should create a cross-currency transfer with both amounts", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Euro Card",
      outcome_amount: 1000,
      income_amount: 920,
      date: "2026-03-20",
    });

    const text = getTextContent(result);
    expect(text).toContain("Transfer added");
    expect(text).toContain("1000 USD");
    expect(text).toContain("920 EUR");

    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [
          expect.objectContaining({
            outcome: 1000,
            income: 920,
            outcomeAccount: "acc-checking",
            incomeAccount: "acc-euro",
            outcomeInstrument: 1,
            incomeInstrument: 2,
          }),
        ],
      })
    );
  });

  it("should error on cross-currency transfer without income_amount", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Euro Card",
      amount: 1000,
      date: "2026-03-20",
    });

    expect(result.isError).toBe(true);
    const text = getTextContent(result);
    expect(text).toContain("Cross-currency");
    expect(text).toContain("USD");
    expect(text).toContain("EUR");
    expect(text).toContain("income_amount");
  });

  it("should allow outcome_amount as alternative to amount", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Savings",
      outcome_amount: 200,
      date: "2026-03-20",
    });

    const text = getTextContent(result);
    expect(text).toContain("Transfer added");

    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [expect.objectContaining({ outcome: 200, income: 200 })],
      })
    );
  });

  it("should error when neither amount nor outcome_amount given", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Savings",
      date: "2026-03-20",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("outcome_amount");
  });

  it("should confirm both amounts when a same-currency transfer loses a fee", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Savings",
      outcome_amount: 100,
      income_amount: 90,
      date: "2026-03-20",
    });

    const text = getTextContent(result);
    expect(text).toContain("From amount: 100 USD");
    expect(text).toContain("To amount: 90 USD");
  });

  it("should attach comment", async () => {
    await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Savings",
      amount: 100,
      date: "2026-03-20",
      comment: "monthly savings",
    });

    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [expect.objectContaining({ comment: "monthly savings" })],
      })
    );
  });

  it("should error when source account not found", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Nonexistent",
      to_account: "Savings",
      amount: 100,
      date: "2026-03-20",
    });
    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("Source account");
  });

  it("should error when destination account not found", async () => {
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Nonexistent",
      amount: 100,
      date: "2026-03-20",
    });
    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("Destination account");
  });

  it("should error when not synced", async () => {
    await setup({ synced: false });
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Savings",
      amount: 100,
      date: "2026-03-20",
    });
    expect(result.isError).toBe(true);
  });

  it("should handle same-currency transfer with income_amount (both provided)", async () => {
    // Even for same currency, if income_amount is provided, use it
    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Savings",
      outcome_amount: 500,
      income_amount: 500,
      date: "2026-03-20",
    });

    expect(getTextContent(result)).toContain("Transfer added");
    expect(api.diff).toHaveBeenCalledWith(
      expect.objectContaining({
        transaction: [expect.objectContaining({ outcome: 500, income: 500 })],
      })
    );
  });
});

describe("list_transactions", () => {
  it("should list transactions", async () => {
    const txs = [
      makeTransaction({
        id: "tx-expense",
        outcome: 50,
        income: 0,
        outcomeAccount: "acc-checking",
        incomeAccount: "acc-checking",
        outcomeInstrument: 1,
        incomeInstrument: 1,
        tag: ["tag-food"],
        payee: "Grocery Store",
        date: "2026-03-20",
      }),
      makeTransaction({
        id: "tx-income",
        income: 3000,
        outcome: 0,
        incomeAccount: "acc-checking",
        outcomeAccount: "acc-checking",
        incomeInstrument: 1,
        outcomeInstrument: 1,
        date: "2026-03-01",
      }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    const text = getTextContent(result);

    expect(text).toContain("expense");
    expect(text).toContain("-50 USD");
    expect(text).toContain("Food");
    expect(text).toContain("Grocery Store");
    expect(text).toContain("income");
    expect(text).toContain("+3000 USD");
  });

  it("should list transfers between accounts", async () => {
    const txs = [
      makeTransaction({
        id: "tx-transfer",
        outcome: 500,
        income: 500,
        outcomeAccount: "acc-checking",
        incomeAccount: "acc-savings",
        outcomeInstrument: 1,
        incomeInstrument: 1,
        date: "2026-03-15",
      }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    const text = getTextContent(result);
    expect(text).toContain("transfer");
    expect(text).toContain("Checking");
    expect(text).toContain("Savings");
  });

  it("should show both amounts of a same-currency transfer when they differ", async () => {
    await setup({
      transactions: [
        makeTransaction({
          id: "tx-fee",
          outcome: 100,
          income: 90,
          outcomeAccount: "acc-checking",
          incomeAccount: "acc-savings",
          outcomeInstrument: 1,
          incomeInstrument: 1,
          date: "2026-03-15",
        }),
      ],
    });

    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    const text = getTextContent(result);
    expect(text).toContain("100 USD → 90 USD");
  });

  it("should display cross-currency transfers with both currencies", async () => {
    const txs = [
      makeTransaction({
        id: "tx-cross",
        outcome: 1000,
        income: 920,
        outcomeAccount: "acc-checking",
        incomeAccount: "acc-euro",
        outcomeInstrument: 1,
        incomeInstrument: 2,
        date: "2026-03-15",
      }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    const text = getTextContent(result);
    expect(text).toContain("transfer");
    expect(text).toContain("1000 USD");
    expect(text).toContain("920 EUR");
  });

  it("should filter by account", async () => {
    const txs = [
      makeTransaction({
        id: "tx-1",
        outcome: 50,
        outcomeAccount: "acc-checking",
        incomeAccount: "acc-checking",
        date: "2026-03-20",
      }),
      makeTransaction({
        id: "tx-2",
        outcome: 100,
        outcomeAccount: "acc-savings",
        incomeAccount: "acc-savings",
        date: "2026-03-20",
      }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      account: "Savings",
    });
    const text = getTextContent(result);
    expect(text).toContain("1)");
    expect(text).not.toContain("50");
  });

  it("should filter by category", async () => {
    const txs = [
      makeTransaction({
        id: "tx-food",
        outcome: 25,
        outcomeAccount: "acc-checking",
        incomeAccount: "acc-checking",
        tag: ["tag-food"],
        date: "2026-03-20",
      }),
      makeTransaction({
        id: "tx-nocat",
        outcome: 50,
        outcomeAccount: "acc-checking",
        incomeAccount: "acc-checking",
        tag: null,
        date: "2026-03-20",
      }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      category: "Food",
    });
    const text = getTextContent(result);
    expect(text).toContain("1)");
    expect(text).toContain("25");
  });

  it("should filter by date range", async () => {
    const txs = [
      makeTransaction({ id: "tx-recent", outcome: 10, date: "2026-03-25" }),
      makeTransaction({ id: "tx-old", outcome: 20, date: "2025-01-01" }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    const text = getTextContent(result);
    // Only the recent one should show
    expect(text).toContain("Transactions (1)");
  });

  it("should respect limit", async () => {
    const txs = Array.from({ length: 10 }, (_, i) =>
      makeTransaction({
        id: `tx-${i}`,
        outcome: i * 10,
        date: "2026-03-20",
      })
    );
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      limit: 3,
    });
    const text = getTextContent(result);
    expect(text).toContain("Transactions (3 of 10, raise limit to see the rest)");
  });

  it("should reject a limit that is not a positive integer", async () => {
    await setup({ transactions: [makeTransaction({ id: "tx-1", outcome: 10, date: "2026-03-20" })] });

    for (const limit of [0, -1, 2.5]) {
      const result = await callTool("list_transactions", {
        start_date: "2026-03-01",
        end_date: "2026-03-31",
        limit,
      });
      expect(result.isError).toBe(true);
    }
  });

  it("should order by date, then by creation time, newest first", async () => {
    const txs = [
      makeTransaction({ id: "tx-early", outcome: 1, date: "2026-03-20", created: 1000 }),
      makeTransaction({ id: "tx-older-day", outcome: 2, date: "2026-03-19", created: 3000 }),
      makeTransaction({ id: "tx-late", outcome: 3, date: "2026-03-20", created: 2000 }),
      makeTransaction({ id: "tx-mid", outcome: 4, date: "2026-03-20", created: 1500 }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
    });
    const ids = [...getTextContent(result).matchAll(/id: (\S+)/g)].map((m) => m[1]);
    expect(ids).toEqual(["tx-late", "tx-mid", "tx-early", "tx-older-day"]);
  });

  it("should not depend on sync order when date and creation time are equal", async () => {
    const twin = (id: string) =>
      makeTransaction({ id, outcome: 1, date: "2026-03-20", created: 1000 });
    const listed = async (txs: ReturnType<typeof makeTransaction>[]) => {
      await setup({ transactions: txs });
      const result = await callTool("list_transactions", {
        start_date: "2026-03-01",
        end_date: "2026-03-31",
        limit: 1,
      });
      return [...getTextContent(result).matchAll(/id: (\S+)/g)].map((m) => m[1]);
    };

    expect(await listed([twin("tx-b"), twin("tx-a")])).toEqual(["tx-a"]);
    expect(await listed([twin("tx-a"), twin("tx-b")])).toEqual(["tx-a"]);
  });

  it("should print transaction ids so they can be updated", async () => {
    await setup({
      transactions: [makeTransaction({ id: "tx-expense", outcome: 50, date: "2026-03-20" })],
    });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
    });

    expect(getTextContent(result)).toContain("id: tx-expense");
  });

  it("should mark transactions on hold", async () => {
    await setup({
      transactions: [
        makeTransaction({ id: "tx-held", outcome: 10, hold: true, date: "2026-03-20" }),
        makeTransaction({ id: "tx-settled", outcome: 20, hold: false, date: "2026-03-20" }),
      ],
    });

    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    const lines = getTextContent(result).split("\n");
    expect(lines.find((l) => l.includes("tx-held"))).toContain("[HOLD]");
    expect(lines.find((l) => l.includes("tx-settled"))).not.toContain("[HOLD]");
  });

  it("should print creation time and bank ids with show_provenance", async () => {
    await setup({
      transactions: [
        makeTransaction({
          id: "tx-imported",
          outcome: 10,
          created: 1773964800,
          outcomeBankID: "bank-op-42",
          date: "2026-03-20",
        }),
      ],
    });

    const plain = getTextContent(
      await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" })
    );
    expect(plain).not.toContain("bank-op-42");

    const text = getTextContent(
      await callTool("list_transactions", {
        start_date: "2026-03-01",
        end_date: "2026-03-31",
        show_provenance: true,
      })
    );
    expect(text).toContain("created: 2026-03-20T00:00:00Z, outcome bankID: bank-op-42");
    expect(text).not.toContain("income bankID");
  });

  it("should list a transaction without a usable creation time", async () => {
    await setup({
      transactions: [
        makeTransaction({
          id: "tx-undated",
          outcome: 10,
          created: undefined as unknown as number,
          outcomeBankID: "bank-op-43",
          date: "2026-03-20",
        }),
        makeTransaction({ id: "tx-dated", outcome: 20, created: 1773964800, date: "2026-03-20" }),
      ],
    });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      show_provenance: true,
    });

    expect(result.isError).toBeFalsy();
    const text = getTextContent(result);
    expect(text).toContain("created: unknown, outcome bankID: bank-op-43");
    expect(text).toContain("created: 2026-03-20T00:00:00Z");
  });

  it("should filter deleted transactions by an account or category that is gone", async () => {
    await setup({
      transactions: [
        makeTransaction({
          id: "tx-removed",
          outcome: 20,
          deleted: true,
          outcomeAccount: "acc-gone",
          incomeAccount: "acc-gone",
          tag: ["tag-gone"],
          date: "2026-03-20",
        }),
      ],
    });
    const range = { start_date: "2026-03-01", end_date: "2026-03-31", show_deleted: true };

    for (const filter of [{ account: "acc-gone" }, { category: "tag-gone" }]) {
      const result = await callTool("list_transactions", { ...range, ...filter });
      expect(result.isError, JSON.stringify(filter)).toBeFalsy();
      expect(getTextContent(result)).toContain("tx-removed");
    }

    const live = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      account: "acc-gone",
    });
    expect(live.isError).toBe(true);
  });

  it("should list deleted transactions only with show_deleted", async () => {
    await setup({
      transactions: [
        makeTransaction({ id: "tx-live", outcome: 10, date: "2026-03-20" }),
        makeTransaction({ id: "tx-removed", outcome: 20, deleted: true, date: "2026-03-20" }),
      ],
    });
    const range = { start_date: "2026-03-01", end_date: "2026-03-31" };

    const plain = getTextContent(await callTool("list_transactions", range));
    expect(plain).toContain("tx-live");
    expect(plain).not.toContain("tx-removed");

    const text = getTextContent(
      await callTool("list_transactions", { ...range, show_deleted: true })
    );
    const lines = text.split("\n");
    expect(lines.find((l) => l.includes("tx-removed"))).toContain("[DELETED]");
    expect(lines.find((l) => l.includes("tx-live"))).not.toContain("[DELETED]");
  });

  it("should show empty message when no transactions match", async () => {
    await setup({ transactions: [] });
    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    expect(getTextContent(result)).toContain("No transactions found");
  });

  it("should error when not synced", async () => {
    await setup({ synced: false });
    const result = await callTool("list_transactions", { start_date: "2026-03-01", end_date: "2026-03-31" });
    expect(result.isError).toBe(true);
  });

  it("should filter by explicit start_date and end_date range", async () => {
    const txs = [
      makeTransaction({ id: "tx-before", outcome: 10, date: "2025-12-31" }),
      makeTransaction({ id: "tx-jan-start", outcome: 20, date: "2026-01-01" }),
      makeTransaction({ id: "tx-jan-mid", outcome: 30, date: "2026-01-15" }),
      makeTransaction({ id: "tx-jan-end", outcome: 40, date: "2026-01-31" }),
      makeTransaction({ id: "tx-after", outcome: 50, date: "2026-02-01" }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", {
      start_date: "2026-01-01",
      end_date: "2026-01-31",
    });
    const text = getTextContent(result);
    expect(text).toContain("Transactions (3)");
    expect(text).toContain("2026-01-01");
    expect(text).toContain("2026-01-15");
    expect(text).toContain("2026-01-31");
    expect(text).not.toContain("2025-12-31");
    expect(text).not.toContain("2026-02-01");
  });

  it("should support start_date alone (defaults end to today)", async () => {
    const txs = [
      makeTransaction({ id: "tx-old", outcome: 10, date: "2025-06-01" }),
      makeTransaction({ id: "tx-new", outcome: 20, date: "2026-04-01" }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", {
      start_date: "2026-01-01",
    });
    const text = getTextContent(result);
    expect(text).toContain("Transactions (1)");
    expect(text).toContain("2026-04-01");
  });

  it("should support end_date alone (defaults start to unbounded)", async () => {
    const txs = [
      makeTransaction({ id: "tx-old", outcome: 10, date: "2024-06-01" }),
      makeTransaction({ id: "tx-mid", outcome: 20, date: "2025-06-01" }),
      makeTransaction({ id: "tx-future", outcome: 30, date: "2030-01-01" }),
    ];
    await setup({ transactions: txs });

    const result = await callTool("list_transactions", {
      end_date: "2025-12-31",
    });
    const text = getTextContent(result);
    expect(text).toContain("Transactions (2)");
    expect(text).not.toContain("2030-01-01");
  });

  it("should ignore days when start_date or end_date is provided", async () => {
    const txs = [
      makeTransaction({ id: "tx-old", outcome: 10, date: "2025-01-15" }),
    ];
    await setup({ transactions: txs });

    // days=30 from 2026-04-27 would exclude 2025-01-15, but explicit range includes it
    const result = await callTool("list_transactions", {
      days: 30,
      start_date: "2025-01-01",
      end_date: "2025-01-31",
    });
    const text = getTextContent(result);
    expect(text).toContain("Transactions (1)");
    expect(text).toContain("2025-01-15");
  });

  it("should error when start_date is after end_date", async () => {
    await setup({ transactions: [] });
    const result = await callTool("list_transactions", {
      start_date: "2026-02-01",
      end_date: "2026-01-01",
    });
    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("must be on or before");
  });

  it("should reject a negative or fractional days value", async () => {
    await setup({ transactions: [] });
    for (const days of [-5, 1.5]) {
      const result = await callTool("list_transactions", { days });
      expect(result.isError).toBe(true);
    }
  });

  it("should reject malformed date strings", async () => {
    await setup({ transactions: [] });
    const result = await callTool("list_transactions", {
      start_date: "01/15/2026",
    });
    expect(result.isError).toBe(true);
  });

  describe("day boundaries in the local timezone", () => {
    const originalTz = process.env.TZ;

    beforeEach(() => {
      // 01:30 on March 21 in Moscow is still March 20 in UTC
      process.env.TZ = "Europe/Moscow";
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-20T22:30:00Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
      process.env.TZ = originalTz;
    });

    it("should include today's transactions when only start_date is given", async () => {
      await setup({
        transactions: [makeTransaction({ id: "tx-today", outcome: 10, date: "2026-03-21" })],
      });

      const result = await callTool("list_transactions", { start_date: "2026-03-01" });
      expect(getTextContent(result)).toContain("tx-today");
    });

    it("should not count future-dated transactions as part of the last days", async () => {
      await setup({
        transactions: [
          makeTransaction({ id: "tx-today", outcome: 10, date: "2026-03-21" }),
          makeTransaction({ id: "tx-tomorrow", outcome: 20, date: "2026-03-22" }),
        ],
      });

      const text = getTextContent(await callTool("list_transactions", { days: 30 }));
      expect(text).toContain("tx-today");
      expect(text).not.toContain("tx-tomorrow");
    });

    it("should count days back from the local date", async () => {
      await setup({
        transactions: [
          makeTransaction({ id: "tx-edge", outcome: 10, date: "2026-03-20" }),
          makeTransaction({ id: "tx-outside", outcome: 20, date: "2026-03-19" }),
        ],
      });

      const result = await callTool("list_transactions", { days: 1 });
      const text = getTextContent(result);
      expect(text).toContain("tx-edge");
      expect(text).not.toContain("tx-outside");
    });
  });
});

describe("list_transactions filters", () => {
  const BAKERY: Tag = { ...FOOD, id: "tag-bakery", title: "Bakery", parent: "tag-restaurants" };
  const txs = [
    makeTransaction({ id: "tx-food", outcome: 10, tag: ["tag-food"], payee: "Grocery Store", created: 7 }),
    makeTransaction({ id: "tx-restaurant", outcome: 20, tag: ["tag-restaurants"], merchant: "merchant-cafe", created: 6 }),
    makeTransaction({ id: "tx-bakery", outcome: 30, tag: ["tag-bakery"], comment: "Birthday cake", created: 5 }),
    makeTransaction({ id: "tx-salary", income: 3000, tag: ["tag-salary"], created: 4 }),
    makeTransaction({ id: "tx-bare", outcome: 40, tag: null, hold: true, created: 3 }),
    makeTransaction({ id: "tx-empty-tags", outcome: 50, tag: [], hold: false, created: 2 }),
    makeTransaction({
      id: "tx-transfer",
      outcome: 100,
      income: 92,
      incomeAccount: "acc-euro",
      incomeInstrument: 2,
      created: 1,
    }),
  ];

  beforeEach(async () => {
    await setup({
      transactions: txs,
      tags: [FOOD, RESTAURANTS, SALARY, BAKERY],
    });
  });

  async function list(args: Record<string, unknown>) {
    const result = await callTool("list_transactions", {
      start_date: "2026-03-20",
      end_date: "2026-03-20",
      ...args,
    });
    const text = getTextContent(result);
    return {
      text,
      isError: result.isError,
      ids: Array.from(text.matchAll(/id: (tx-\S+)/g), (m) => m[1]),
    };
  }

  it.each([
    ["nothing", {}, txs.map((t) => t.id)],
    ["a category with everything under it", { category: "Food" }, ["tx-food", "tx-restaurant", "tx-bakery"]],
    ["a category alone", { category: "Food", include_subcategories: false }, ["tx-food"]],
    ["payee text", { query: "GROCERY" }, ["tx-food"]],
    ["comment text", { query: "cake" }, ["tx-bakery"]],
    ["merchant text", { query: "corner" }, ["tx-restaurant"]],
    ["blank text", { query: " " }, txs.map((t) => t.id)],
    ["expenses", { type: "expense" }, ["tx-food", "tx-restaurant", "tx-bakery", "tx-bare", "tx-empty-tags"]],
    ["income", { type: "income" }, ["tx-salary"]],
    ["transfers", { type: "transfer" }, ["tx-transfer"]],
    ["an inclusive amount range", { min_amount: 20, max_amount: 40 }, ["tx-restaurant", "tx-bakery", "tx-bare"]],
    ["the amount a transfer sent", { min_amount: 95, max_amount: 100 }, ["tx-transfer"]],
    ["the amount a transfer delivered to the account", { account: "Euro Card", max_amount: 92 }, ["tx-transfer"]],
    ["no category", { uncategorized: true }, ["tx-bare", "tx-empty-tags"]],
    ["holds", { hold: true }, ["tx-bare"]],
    ["settled", { hold: false }, txs.map((t) => t.id).filter((id) => id !== "tx-bare")],
    ["several filters at once", { category: "Food", type: "expense", min_amount: 15, query: "cake" }, ["tx-bakery"]],
  ])("should filter by %s", async (_name, args, expected) => {
    expect((await list(args)).ids).toEqual(expected);
  });

  it("should reject min_amount above max_amount", async () => {
    const { isError, text } = await list({ min_amount: 10, max_amount: 5 });
    expect(isError).toBe(true);
    expect(text).toContain("min_amount (10) must not be greater than max_amount (5)");
  });

  it("should page with limit and offset", async () => {
    const first = await list({ limit: 3 });
    expect(first.ids).toEqual(["tx-food", "tx-restaurant", "tx-bakery"]);
    expect(first.text).toContain("Transactions (3 of 7, raise limit to see the rest)");

    const second = await list({ limit: 3, offset: 3 });
    expect(second.ids).toEqual(["tx-salary", "tx-bare", "tx-empty-tags"]);
    expect(second.text).toContain("Transactions (4-6 of 7, next offset: 6)");

    const last = await list({ limit: 3, offset: 6 });
    expect(last.ids).toEqual(["tx-transfer"]);
    expect(last.text).toContain("Transactions (7-7 of 7)");
  });

  it("should say so when offset is past the end", async () => {
    const { isError, text } = await list({ offset: 7 });
    expect(isError).toBe(true);
    expect(text).toContain("Nothing at offset 7: only 7 transactions match");
  });
});

describe("date validation", () => {
  const EXPENSE = makeTransaction({ id: "tx-expense", outcome: 50, date: "2026-03-20" });

  beforeEach(() => setup({ transactions: [EXPENSE] }));

  it.each([
    ["add_expense", "date", { account: "Checking", amount: 10 }],
    ["add_income", "date", { account: "Checking", amount: 10 }],
    ["add_transfer", "date", { from_account: "Checking", to_account: "Savings", amount: 10 }],
    ["update_transaction", "date", { id: "tx-expense" }],
    ["list_transactions", "start_date", {}],
    ["list_transactions", "end_date", {}],
  ])("%s should reject an invalid %s", async (tool, field, args) => {
    for (const value of ["20.03.2026", "2026-3-20", "yesterday", "2026-02-30", "2026-13-01"]) {
      const result = await callTool(tool, { ...args, [field]: value });
      expect(result.isError, `${field}=${value}`).toBe(true);
    }
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should accept a start date early enough to mean everything", async () => {
    const result = await callTool("list_transactions", {
      start_date: "0001-01-01",
      end_date: "2026-03-31",
    });
    expect(result.isError).toBeFalsy();
    expect(getTextContent(result)).toContain("tx-expense");
  });

  it("should accept February 29 in a leap year", async () => {
    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 10,
      date: "2028-02-29",
    });
    expect(result.isError).toBeFalsy();
  });
});

describe("update_transaction", () => {
  const EXPENSE = makeTransaction({
    id: "tx-expense",
    outcome: 50,
    income: 0,
    outcomeAccount: "acc-checking",
    incomeAccount: "acc-checking",
    tag: ["tag-food"],
    payee: "Grocery Store",
    comment: "weekly shop",
    date: "2026-03-20",
  });

  const INCOME = makeTransaction({
    id: "tx-income",
    outcome: 0,
    income: 3000,
    outcomeAccount: "acc-checking",
    incomeAccount: "acc-checking",
    date: "2026-03-01",
  });

  const TRANSFER = makeTransaction({
    id: "tx-transfer",
    outcome: 500,
    income: 500,
    outcomeAccount: "acc-checking",
    incomeAccount: "acc-savings",
    date: "2026-03-10",
  });

  function sentTransaction() {
    const call = vi.mocked(api.diff).mock.calls.at(-1)![0] as any;
    return call.transaction[0];
  }

  it("should change the category by name", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      category: "Restaurants",
    });

    const text = getTextContent(result);
    expect(result.isError).toBeFalsy();
    expect(text).toContain("Transaction updated");
    expect(text).toContain("category: Food → Restaurants");
    expect(sentTransaction()).toMatchObject({
      id: "tx-expense",
      tag: ["tag-restaurants"],
      outcome: 50,
      date: "2026-03-20",
      payee: "Grocery Store",
    });
  });

  it("should change the category by UUID", async () => {
    await setup({ transactions: [EXPENSE] });

    await callTool("update_transaction", {
      id: "tx-expense",
      category: "tag-salary",
    });

    expect(sentTransaction().tag).toEqual(["tag-salary"]);
  });

  it("should match the category case-insensitively", async () => {
    await setup({ transactions: [EXPENSE] });

    await callTool("update_transaction", { id: "tx-expense", category: "restaurants" });

    expect(sentTransaction().tag).toEqual(["tag-restaurants"]);
  });

  it("should prefer an exact category title over a substring match", async () => {
    const CAR: Tag = { ...FOOD, id: "tag-car", title: "Car" };
    const CARSHARING: Tag = { ...FOOD, id: "tag-carsharing", title: "Carsharing" };
    await setup({ transactions: [EXPENSE], tags: [CAR, CARSHARING] });

    await callTool("update_transaction", { id: "tx-expense", category: "Car" });

    expect(sentTransaction().tag).toEqual(["tag-car"]);
  });

  it("should accept several categories", async () => {
    await setup({ transactions: [EXPENSE] });

    await callTool("update_transaction", {
      id: "tx-expense",
      category: ["Restaurants", "Salary"],
    });

    expect(sentTransaction().tag).toEqual(["tag-restaurants", "tag-salary"]);
  });

  it("should clear the category on an empty string", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      category: "",
    });

    expect(getTextContent(result)).toContain("category: Food → none");
    expect(sentTransaction().tag).toBeNull();
  });

  it("should clear the category on an empty array", async () => {
    await setup({ transactions: [EXPENSE] });

    await callTool("update_transaction", { id: "tx-expense", category: [] });

    expect(sentTransaction().tag).toBeNull();
  });

  it("should recategorize several transactions in one request", async () => {
    await setup({ transactions: [EXPENSE, INCOME] });

    const result = await callTool("update_transaction", {
      id: ["tx-expense", "tx-income"],
      category: "Restaurants",
    });

    const text = getTextContent(result);
    expect(text).toContain("2 transactions updated");
    expect(api.diff).toHaveBeenCalledTimes(1);
    const sent = (vi.mocked(api.diff).mock.calls.at(-1)![0] as any).transaction;
    expect(sent).toHaveLength(2);
    expect(sent.map((t: any) => t.id)).toEqual(["tx-expense", "tx-income"]);
    expect(sent.every((t: any) => t.tag[0] === "tag-restaurants")).toBe(true);
  });

  it("should reject an ambiguous category instead of guessing", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      category: "a",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("ambiguous");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should error on an unknown category", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      category: "Bicycles",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain('Category "Bicycles" not found');
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should error on an unknown transaction id without sending anything", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: ["tx-expense", "tx-missing"],
      category: "Restaurants",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("tx-missing");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should update local state and bump changed", async () => {
    await setup({ transactions: [EXPENSE] });

    await callTool("update_transaction", { id: "tx-expense", category: "Restaurants" });

    const stored = state.findTransaction("tx-expense")!;
    expect(stored.tag).toEqual(["tag-restaurants"]);
    expect(stored.changed).toBeGreaterThan(EXPENSE.changed);
    expect(state.transactions).toHaveLength(1);
  });

  it("should change the amount of an expense", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", { id: "tx-expense", amount: 75 });

    expect(getTextContent(result)).toContain("outcome: 50 USD → 75 USD");
    expect(sentTransaction()).toMatchObject({ outcome: 75, income: 0 });
  });

  it("should change the amount of an income", async () => {
    await setup({ transactions: [INCOME] });

    await callTool("update_transaction", { id: "tx-income", amount: 3500 });

    expect(sentTransaction()).toMatchObject({ income: 3500, outcome: 0 });
  });

  it("should reject amount on a transfer", async () => {
    await setup({ transactions: [TRANSFER] });

    const result = await callTool("update_transaction", { id: "tx-transfer", amount: 600 });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("outcome_amount");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should reject moving both sides of a transfer to the same account", async () => {
    await setup({ transactions: [TRANSFER] });

    // TRANSFER goes Checking -> Savings
    const result = await callTool("update_transaction", {
      id: "tx-transfer",
      to_account: "Checking",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("cannot be the same account");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should change both sides of a transfer", async () => {
    await setup({ transactions: [TRANSFER] });

    await callTool("update_transaction", {
      id: "tx-transfer",
      outcome_amount: 600,
      income_amount: 550,
    });

    expect(sentTransaction()).toMatchObject({ outcome: 600, income: 550 });
  });

  it("should change date, payee and comment", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      date: "2026-03-25",
      payee: "Corner Cafe",
      comment: "lunch",
    });

    const text = getTextContent(result);
    expect(text).toContain("date: 2026-03-20 → 2026-03-25");
    expect(text).toContain("payee: Grocery Store → Corner Cafe");
    expect(text).toContain("comment: weekly shop → lunch");
    // Corner Cafe is a known merchant, so the link is restored
    expect(sentTransaction()).toMatchObject({
      date: "2026-03-25",
      payee: "Corner Cafe",
      merchant: "merchant-cafe",
    });
  });

  it("should clear payee and comment on empty strings", async () => {
    await setup({ transactions: [EXPENSE] });

    await callTool("update_transaction", { id: "tx-expense", payee: "", comment: "" });

    expect(sentTransaction()).toMatchObject({
      payee: null,
      comment: null,
      merchant: null,
    });
  });

  it("should move a transaction to another account and follow its currency", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      account: "Euro Card",
    });

    expect(getTextContent(result)).toContain("account: Checking → Euro Card");
    expect(sentTransaction()).toMatchObject({
      incomeAccount: EURO_CARD.id,
      outcomeAccount: EURO_CARD.id,
      incomeInstrument: 2,
      outcomeInstrument: 2,
    });
  });

  it("should reject account on a transfer", async () => {
    await setup({ transactions: [TRANSFER] });

    const result = await callTool("update_transaction", {
      id: "tx-transfer",
      account: "Savings",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("from_account/to_account");
  });

  it("should move one side of a transfer", async () => {
    await setup({ transactions: [TRANSFER] });

    const result = await callTool("update_transaction", {
      id: "tx-transfer",
      from_account: "Euro Card",
    });

    expect(getTextContent(result)).toContain("from account: Checking → Euro Card");
    expect(sentTransaction()).toMatchObject({
      outcomeAccount: EURO_CARD.id,
      outcomeInstrument: 2,
      incomeAccount: SAVINGS.id,
    });
  });

  it("should refuse to make a transfer with a zero side", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      to_account: "Savings",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("zero amount on one side");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should turn an expense into a transfer when both sides are given", async () => {
    await setup({ transactions: [EXPENSE] });

    await callTool("update_transaction", {
      id: "tx-expense",
      to_account: "Savings",
      income_amount: 50,
    });

    expect(sentTransaction()).toMatchObject({
      outcomeAccount: CHECKING.id,
      incomeAccount: SAVINGS.id,
      outcome: 50,
      income: 50,
    });
  });

  it("should reject account together with from_account", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      account: "Savings",
      from_account: "Checking",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("not both");
  });

  it("should reject amount together with outcome_amount", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      amount: 10,
      outcome_amount: 20,
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("not both");
  });

  it("should error when no field is given", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", { id: "tx-expense" });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("Nothing to update");
  });

  it("should reject a malformed date", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      date: "20/03/2026",
    });

    expect(result.isError).toBe(true);
  });

  it("should error when not synced", async () => {
    await setup({ synced: false });

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      category: "Food",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("sync_data");
  });

  it("should keep local state untouched when the API fails", async () => {
    await setup({ transactions: [EXPENSE] });
    vi.mocked(api.diff).mockRejectedValueOnce(new Error("network down"));

    const result = await callTool("update_transaction", {
      id: "tx-expense",
      category: "Restaurants",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("network down");
    expect(state.findTransaction("tx-expense")!.tag).toEqual(["tag-food"]);
  });
});

describe("name resolution", () => {
  const SAVINGS_GOAL: Account = { ...SAVINGS, id: "acc-savings-goal", title: "Savings Goal" };
  const JOINT_SAVINGS: Account = { ...SAVINGS, id: "acc-joint-savings", title: "Joint Savings" };
  const OLD_SAVINGS: Account = { ...SAVINGS, id: "acc-old-savings", archive: true };

  const SPENDING = makeTransaction({
    id: "tx-spending",
    outcome: 50,
    outcomeAccount: "acc-checking",
    incomeAccount: "acc-checking",
    tag: ["tag-food"],
    date: "2026-03-20",
  });

  function sentTransaction() {
    const call = vi.mocked(api.diff).mock.calls.at(-1)![0] as any;
    return call.transaction[0];
  }

  it("should prefer an exact account title over a substring match", async () => {
    // "Savings Goal" comes first, so a first-substring-hit lookup picks it
    await setup({ accounts: [CHECKING, SAVINGS_GOAL, SAVINGS] });

    await callTool("add_expense", { account: "savings", amount: 10, date: "2026-03-20" });

    expect(sentTransaction().outcomeAccount).toBe("acc-savings");
  });

  it("should reject an ambiguous account name instead of guessing", async () => {
    await setup({ accounts: [CHECKING, SAVINGS_GOAL, JOINT_SAVINGS] });

    const result = await callTool("add_expense", { account: "Saving", amount: 10, date: "2026-03-20" });

    const text = getTextContent(result);
    expect(result.isError).toBe(true);
    expect(text).toContain("ambiguous");
    expect(text).toContain("Savings Goal (acc-savings-goal)");
    expect(text).toContain("Joint Savings (acc-joint-savings)");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should prefer an active account over an archived one with the same title", async () => {
    await setup({ accounts: [CHECKING, OLD_SAVINGS, SAVINGS] });

    await callTool("add_income", { account: "Savings", amount: 10, date: "2026-03-20" });

    expect(sentTransaction().incomeAccount).toBe("acc-savings");
  });

  it("should reject an ambiguous transfer destination", async () => {
    await setup({ accounts: [CHECKING, SAVINGS_GOAL, JOINT_SAVINGS] });

    const result = await callTool("add_transfer", {
      from_account: "Checking",
      to_account: "Saving",
      amount: 10,
      date: "2026-03-20",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain('Destination account "Saving" is ambiguous');
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should reject an ambiguous account when moving a transaction", async () => {
    await setup({ transactions: [SPENDING], accounts: [CHECKING, SAVINGS_GOAL, JOINT_SAVINGS] });

    const result = await callTool("update_transaction", { id: "tx-spending", account: "Saving" });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("ambiguous");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it.each(["add_expense", "add_income"])(
    "%s should error on an unknown category instead of saving it uncategorized",
    async (tool) => {
      await setup();

      const result = await callTool(tool, {
        account: "Checking",
        amount: 10,
        date: "2026-03-20",
        category: "Bicycles",
      });

      expect(result.isError).toBe(true);
      expect(getTextContent(result)).toContain('Category "Bicycles" not found');
      expect(api.diff).not.toHaveBeenCalled();
    }
  );

  it("should reject an ambiguous category when adding", async () => {
    await setup();

    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 10,
      date: "2026-03-20",
      category: "a",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("ambiguous");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should error on an unknown account filter instead of listing everything", async () => {
    await setup({ transactions: [SPENDING] });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      account: "Brokerage",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain('Account "Brokerage" not found');
  });

  it("should error on an unknown category filter", async () => {
    await setup({ transactions: [SPENDING] });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      category: "Bicycles",
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain('Category "Bicycles" not found');
  });

  it("should filter by the exactly named category, not the first substring hit", async () => {
    const CAR: Tag = { ...FOOD, id: "tag-car", title: "Car" };
    const CARSHARING: Tag = { ...FOOD, id: "tag-carsharing", title: "Carsharing" };
    await setup({
      tags: [CARSHARING, CAR],
      transactions: [
        makeTransaction({ id: "tx-car", outcome: 10, tag: ["tag-car"], date: "2026-03-20" }),
        makeTransaction({ id: "tx-share", outcome: 20, tag: ["tag-carsharing"], date: "2026-03-20" }),
      ],
    });

    const result = await callTool("list_transactions", {
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      category: "Car",
    });

    const text = getTextContent(result);
    expect(text).toContain("tx-car");
    expect(text).not.toContain("tx-share");
  });
});

describe("applying the response to a write", () => {
  // What the server sends back when another device changed things since our
  // last sync: a recomputed balance and a transaction we have not seen.
  function serverChanges(extra?: Partial<DiffResponse>) {
    return {
      ...emptyDiff(1700000100),
      account: [{ ...CHECKING, balance: 777 }],
      transaction: [
        makeTransaction({ id: "tx-from-phone", outcome: 3, date: "2026-03-19" }),
      ],
      ...extra,
    };
  }

  beforeEach(() =>
    setup({
      transactions: [makeTransaction({ id: "tx-existing", outcome: 50, date: "2026-03-20" })],
    })
  );

  it.each([
    ["add_expense", { account: "Checking", amount: 10, date: "2026-03-20" }],
    ["add_income", { account: "Checking", amount: 10, date: "2026-03-20" }],
    [
      "add_transfer",
      { from_account: "Checking", to_account: "Savings", amount: 10, date: "2026-03-20" },
    ],
    ["update_transaction", { id: "tx-existing", comment: "checked" }],
  ])("%s should merge server changes into state", async (tool, args) => {
    vi.mocked(api.diff).mockResolvedValueOnce(serverChanges());

    const result = await callTool(tool, args);

    expect(result.isError).toBeFalsy();
    expect(state.serverTimestamp).toBe(1700000100);
    expect(state.accounts.find((a) => a.id === "acc-checking")?.balance).toBe(777);
    expect(state.findTransaction("tx-from-phone")).toBeDefined();
  });

  it("should apply deletions that come back with a write", async () => {
    vi.mocked(api.diff).mockResolvedValueOnce(
      serverChanges({
        deletion: [{ id: "tx-existing", object: "transaction", stamp: 1, user: 1 }],
      })
    );

    await callTool("add_expense", { account: "Checking", amount: 10, date: "2026-03-20" });

    expect(state.findTransaction("tx-existing")).toBeUndefined();
  });

  it("should keep the server's version of the written transaction", async () => {
    vi.mocked(api.diff).mockResolvedValueOnce(
      serverChanges({
        transaction: [
          makeTransaction({ id: "tx-existing", outcome: 50, date: "2026-03-20", comment: "server copy" }),
        ],
      })
    );

    const result = await callTool("update_transaction", { id: "tx-existing", comment: "ours" });

    expect(state.findTransaction("tx-existing")?.comment).toBe("server copy");
    const text = getTextContent(result);
    expect(text).toContain("comment: none → server copy");
    expect(text).toContain("Warning: the server kept a different version (comment: ours → server copy)");
  });

  it("should warn when the server keeps a different version of a new transaction", async () => {
    vi.mocked(api.diff).mockImplementationOnce(async (req) => {
      const sent = req.transaction![0];
      return serverChanges({ transaction: [{ ...sent, outcome: 12 }] });
    });

    const result = await callTool("add_expense", { account: "Checking", amount: 10, date: "2026-03-20" });

    expect(getTextContent(result)).toContain("Warning: the server kept a different version (outcome: 10 USD → 12 USD)");
  });

  it("should tell apart two categories with the same title", async () => {
    const FOOD_TOO: Tag = { ...FOOD, id: "tag-food-too" };
    await setup({
      tags: [FOOD, FOOD_TOO],
      transactions: [
        makeTransaction({ id: "tx-existing", outcome: 50, tag: ["tag-food"], date: "2026-03-20" }),
      ],
    });
    vi.mocked(api.diff).mockImplementationOnce(async (req) =>
      serverChanges({ transaction: [{ ...req.transaction![0], tag: ["tag-food"] }] })
    );

    const result = await callTool("update_transaction", { id: "tx-existing", category: "tag-food-too" });

    expect(getTextContent(result)).toContain(
      "Warning: the server kept a different version (category: Food (tag-food-too) → Food (tag-food))"
    );
  });

  it("should not warn when the server echoes the write unchanged", async () => {
    vi.mocked(api.diff).mockImplementationOnce(async (req) => serverChanges({ transaction: req.transaction }));

    const result = await callTool("add_expense", { account: "Checking", amount: 10, date: "2026-03-20" });

    expect(getTextContent(result)).not.toContain("Warning");
  });

  it("should keep a new transaction the response does not include", async () => {
    vi.mocked(api.diff).mockResolvedValueOnce(serverChanges());

    const result = await callTool("add_expense", {
      account: "Checking",
      amount: 10,
      date: "2026-03-20",
    });

    const id = getTextContent(result).match(/ID: (\S+)/)![1];
    expect(state.findTransaction(id)?.outcome).toBe(10);
  });
});

describe("update_transaction queued behind another exchange", () => {
  const EXPENSE = makeTransaction({ id: "tx-1", outcome: 50, date: "2026-03-20" });

  // Holds the next /v8/diff/ exchange until released
  function holdNextExchange() {
    let release!: (resp: DiffResponse) => void;
    vi.mocked(api.diff).mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve))
    );
    return (resp: DiffResponse) => release(resp);
  }

  // A tool call travels through the transport before its handler runs; give
  // it time to validate against the current state and queue its write
  const reachQueue = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => setup({ transactions: [EXPENSE] }));

  it("should keep both of two parallel edits to one transaction", async () => {
    const releaseFirst = holdNextExchange();

    const first = callTool("update_transaction", { id: "tx-1", comment: "checked" });
    await vi.waitFor(() => expect(api.diff).toHaveBeenCalledTimes(1));
    const second = callTool("update_transaction", { id: "tx-1", payee: "Cafe" });
    await reachQueue();
    releaseFirst(emptyDiff(1700000001));
    await Promise.all([first, second]);

    const sent = vi.mocked(api.diff).mock.calls[1][0].transaction![0];
    expect(sent).toMatchObject({ comment: "checked", payee: "Cafe" });
    expect(state.findTransaction("tx-1")).toMatchObject({ comment: "checked", payee: "Cafe" });
  });

  it("should not bring back a transaction deleted by the exchange before it", async () => {
    const releaseSync = holdNextExchange();

    const sync = state.sync();
    await vi.waitFor(() => expect(api.diff).toHaveBeenCalledTimes(1));
    const update = callTool("update_transaction", { id: "tx-1", comment: "checked" });
    await reachQueue();
    releaseSync({
      ...emptyDiff(1700000001),
      deletion: [{ id: "tx-1", object: "transaction", stamp: 1, user: 1 }],
    });
    await sync;
    const result = await update;

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("not found: tx-1");
    expect(api.diff).toHaveBeenCalledTimes(1);
    expect(state.findTransaction("tx-1")).toBeUndefined();
  });
});

describe("delete_transaction", () => {
  const EXPENSE = makeTransaction({
    id: "tx-expense",
    outcome: 50,
    outcomeAccount: "acc-checking",
    incomeAccount: "acc-checking",
    date: "2026-03-20",
  });

  const INCOME = makeTransaction({
    id: "tx-income",
    outcome: 0,
    income: 3000,
    outcomeAccount: "acc-checking",
    incomeAccount: "acc-checking",
    date: "2026-03-01",
  });

  function sentTransactions() {
    return vi.mocked(api.diff).mock.calls.at(-1)![0].transaction!;
  }

  it("should mark the transaction deleted and drop it locally", async () => {
    await setup({ transactions: [EXPENSE, INCOME] });

    const result = await callTool("delete_transaction", { id: "tx-expense", confirm: true });

    const text = getTextContent(result);
    expect(result.isError).toBeFalsy();
    expect(text).toContain("Transaction deleted");
    expect(text).toContain("id: tx-expense");
    expect(text).toContain("cannot be undone");
    expect(sentTransactions()).toEqual([
      { ...EXPENSE, deleted: true, changed: expect.any(Number) },
    ]);
    expect(sentTransactions()[0].changed).toBeGreaterThan(EXPENSE.changed);
    expect(vi.mocked(api.diff).mock.calls.at(-1)![0]).not.toHaveProperty("deletion");
    expect(state.findTransaction("tx-expense")).toBeUndefined();
    expect(state.findTransaction("tx-income")).toBeDefined();
    expect(state.serverTimestamp).toBe(1700000001);
  });

  it("should apply the rest of the server's response", async () => {
    await setup({ transactions: [EXPENSE] });
    vi.mocked(api.diff).mockResolvedValueOnce({
      ...emptyDiff(1700000005),
      account: [{ ...CHECKING, balance: 1050 }],
    });

    await callTool("delete_transaction", { id: "tx-expense", confirm: true });

    expect(state.serverTimestamp).toBe(1700000005);
    expect(state.accounts.find((a) => a.id === "acc-checking")?.balance).toBe(1050);
  });

  it("should delete several transactions in one request", async () => {
    await setup({ transactions: [EXPENSE, INCOME] });

    const result = await callTool("delete_transaction", {
      id: ["tx-expense", "tx-income", "tx-expense"],
      confirm: true,
    });

    expect(getTextContent(result)).toContain("2 transactions deleted");
    expect(api.diff).toHaveBeenCalledTimes(1);
    expect(sentTransactions().map((t) => t.id)).toEqual(["tx-expense", "tx-income"]);
    expect(state.transactions).toHaveLength(0);
  });

  it("should report a transaction the server kept", async () => {
    await setup({ transactions: [EXPENSE, INCOME] });
    vi.mocked(api.diff).mockResolvedValueOnce({
      ...emptyDiff(1700000005),
      transaction: [{ ...EXPENSE, comment: "edited on the phone" }],
    });

    const result = await callTool("delete_transaction", {
      id: ["tx-expense", "tx-income"],
      confirm: true,
    });

    expect(result.isError).toBe(true);
    const [kept, deleted] = getTextContent(result).split("Deleted:");
    expect(kept).toContain("edited on the phone");
    expect(kept).not.toContain("tx-income");
    expect(deleted).toContain("tx-income");
    expect(state.findTransaction("tx-expense")).toBeDefined();
    expect(state.findTransaction("tx-income")).toBeUndefined();
  });

  it("should delete the version left by an edit queued before it", async () => {
    await setup({ transactions: [EXPENSE] });
    let release!: (resp: DiffResponse) => void;
    vi.mocked(api.diff).mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve))
    );

    const edit = callTool("update_transaction", { id: "tx-expense", comment: "duplicate" });
    await vi.waitFor(() => expect(api.diff).toHaveBeenCalledTimes(1));
    const removal = callTool("delete_transaction", { id: "tx-expense", confirm: true });
    // Give the call time to validate and queue its write
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.diff).toHaveBeenCalledTimes(1);
    release(emptyDiff(1700000001));
    await edit;

    expect((await removal).isError).toBeFalsy();
    expect(sentTransactions()[0]).toMatchObject({ comment: "duplicate", deleted: true });
    expect(state.findTransaction("tx-expense")).toBeUndefined();
  });

  it("should refuse without confirm: true", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("delete_transaction", { id: "tx-expense", confirm: false });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("confirm: true");
    expect(api.diff).not.toHaveBeenCalled();
    expect(state.findTransaction("tx-expense")).toBeDefined();
  });

  it("should delete nothing when any id is unknown", async () => {
    await setup({ transactions: [EXPENSE] });

    const result = await callTool("delete_transaction", {
      id: ["tx-expense", "tx-nope"],
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("tx-nope");
    expect(api.diff).not.toHaveBeenCalled();
    expect(state.findTransaction("tx-expense")).toBeDefined();
  });

  it("should keep the transaction locally when the API fails", async () => {
    await setup({ transactions: [EXPENSE] });
    vi.mocked(api.diff).mockRejectedValue(new Error("Network error"));

    const result = await callTool("delete_transaction", { id: "tx-expense", confirm: true });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("Network error");
    expect(state.findTransaction("tx-expense")).toBeDefined();
  });

  it("should error when not synced", async () => {
    await setup({ synced: false });

    const result = await callTool("delete_transaction", { id: "tx-expense", confirm: true });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("not synced");
  });
});
