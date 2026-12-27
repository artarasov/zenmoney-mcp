import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, Transaction, ZenMoneyAPI } from "../src/api.js";
import type { ZenState } from "../src/state.js";
import { registerDebtTools } from "../src/tools/debts.js";
import { CHECKING, EURO_CARD, makeDiffResponse, makeTransaction } from "./fixtures.js";
import { connectPair, createMcpPair, createSyncedState, getTextContent } from "./helpers.js";

const DEBT_ACCOUNT: Account = { ...CHECKING, id: "acc-debt", type: "debt", title: "Debts" };
const LOAN = {
  direction: "lend",
  counterparty: "Anna",
  account: "Euro Card",
  amount: 50,
  date: "2026-03-20",
};

let api: ZenMoneyAPI;
let state: ZenState;
let pair: Awaited<ReturnType<typeof createMcpPair>>;

async function setup(transaction: Transaction[] = [], account = [CHECKING, EURO_CARD, DEBT_ACCOUNT]) {
  ({ api, state } = await createSyncedState({ transaction, account }));
  vi.mocked(api.diff).mockClear();
  vi.mocked(api.diff).mockResolvedValue(
    makeDiffResponse({ serverTimestamp: 1700000001, account: [], merchant: [] })
  );
  pair = await createMcpPair();
  registerDebtTools(pair.server, state);
  await connectPair(pair);
}

const call = (name: string, args: Record<string, unknown> = {}) =>
  pair.client.callTool({ name, arguments: args });

describe("add_debt", () => {
  beforeEach(() => setup());

  it.each([
    ["lend", "acc-euro", "acc-debt"],
    ["repay_sent", "acc-euro", "acc-debt"],
    ["borrow", "acc-debt", "acc-euro"],
    ["repay_received", "acc-debt", "acc-euro"],
  ])("should record %s as a transfer from %s to %s", async (direction, from, to) => {
    const result = await call("add_debt", { ...LOAN, direction, comment: "for the trip" });

    expect(result.isError).toBeFalsy();
    expect(vi.mocked(api.diff).mock.calls[0][0].transaction).toEqual([
      expect.objectContaining({
        outcomeAccount: from,
        incomeAccount: to,
        outcome: 50,
        income: 50,
        outcomeInstrument: 2,
        incomeInstrument: 2,
        payee: "Anna",
        merchant: null,
        comment: "for the trip",
        date: "2026-03-20",
      }),
    ]);
    const text = getTextContent(result);
    expect(text).toContain(`Direction: ${direction}`);
    expect(text).toContain("Amount: 50 EUR");
  });

  it("should link a merchant with exactly this name", async () => {
    await call("add_debt", { ...LOAN, counterparty: "corner cafe" });
    await call("add_debt", { ...LOAN, counterparty: "Corner" });

    const sent = vi.mocked(api.diff).mock.calls.map(([req]) => req.transaction![0].merchant);
    expect(sent).toEqual(["merchant-cafe", null]);
  });

  it.each([
    ["an unknown account", { account: "Nope" }, "not found"],
    ["the debt account", { account: "Debts" }, "is the debt account itself"],
    ["a blank counterparty", { counterparty: " " }, "counterparty"],
    ["a zero amount", { amount: 0 }, "amount"],
    ["an unknown direction", { direction: "give" }, "direction"],
    ["an impossible date", { date: "2026-02-30" }, "real calendar day"],
  ])("should reject %s", async (_name, args, message) => {
    const result = await call("add_debt", { ...LOAN, ...args });

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain(message);
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should explain what to do without a debt account", async () => {
    await setup([], [CHECKING, EURO_CARD]);

    const result = await call("add_debt", LOAN);

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toContain("There is no debt account");
    expect(api.diff).not.toHaveBeenCalled();
  });

  it("should handle API errors", async () => {
    vi.mocked(api.diff).mockRejectedValue(new Error("offline"));

    const result = await call("add_debt", LOAN);

    expect(result.isError).toBe(true);
    expect(getTextContent(result)).toBe("Failed to add debt: offline");
    expect(state.transactions).toEqual([]);
  });

  it("should show up in list_debts", async () => {
    await call("add_debt", LOAN);
    await call("add_debt", { ...LOAN, direction: "repay_received", amount: 20 });

    expect(getTextContent(await call("list_debts"))).toBe("Debts (1):\n\n- Anna owes you 30 EUR");
  });
});

describe("list_debts", () => {
  let nextId = 0;
  const lent = (payee: string | null, amount: number, overrides: Partial<Transaction> = {}) =>
    makeTransaction({
      id: `tx-${nextId++}`,
      payee,
      outcomeAccount: "acc-checking",
      incomeAccount: "acc-debt",
      outcome: amount,
      income: amount,
      ...overrides,
    });
  const received = (payee: string | null, amount: number, overrides: Partial<Transaction> = {}) =>
    lent(payee, amount, {
      outcomeAccount: "acc-debt",
      incomeAccount: "acc-checking",
      ...overrides,
    });

  async function list(transactions: Transaction[], args: Record<string, unknown> = {}) {
    await setup(transactions);
    return getTextContent(await call("list_debts", args));
  }

  it("should keep a balance per person, ignoring case", async () => {
    const text = await list([lent("Anna", 100), received("anna ", 30), received("Boris", 40)]);
    expect(text).toBe("Debts (2):\n\n- Anna owes you 70 USD\n- You owe Boris 40 USD");
  });

  it("should keep currencies apart", async () => {
    const euros = { outcomeAccount: "acc-euro", outcomeInstrument: 2, incomeInstrument: 2 };
    const text = await list([lent("Anna", 100), lent("Anna", 50, euros)]);
    expect(text).toBe("Debts (2):\n\n- Anna owes you 100 USD\n- Anna owes you 50 EUR");
  });

  it("should count the ordinary account's side when the two differ", async () => {
    const text = await list([lent("Anna", 50, { outcomeInstrument: 2, income: 54 })]);
    expect(text).toContain("Anna owes you 50 EUR");
  });

  it("should name a person by merchant, then by payee", async () => {
    const text = await list([
      lent("alias", 10, { merchant: "merchant-cafe" }),
      received("Corner Cafe", 4),
      lent("Boris", 5, { merchant: "merchant-gone" }),
      lent(null, 3),
    ]);
    expect(text).toContain("Corner Cafe owes you 6 USD");
    expect(text).toContain("Boris owes you 5 USD");
    expect(text).toContain("(unknown) owes you 3 USD");
  });

  it("should list settled debts only on request", async () => {
    const paidBack = [lent("Anna", 0.1), lent("Anna", 0.2), received("Anna", 0.3)];
    expect(await list(paidBack)).toBe("No debts found.");
    expect(await list(paidBack, { include_settled: true })).toBe(
      "Debts (1):\n\n- Anna: settled (USD)"
    );
  });

  it("should filter by name", async () => {
    const text = await list([lent("Anna", 1), lent("Boris", 2)], { counterparty: "BOR" });
    expect(text).toBe("Debts (1):\n\n- Boris owes you 2 USD");
  });

  it("should ignore ordinary transactions", async () => {
    const text = await list([
      makeTransaction({ id: "expense", outcome: 10, payee: "Shop" }),
      makeTransaction({ id: "transfer", outcome: 10, income: 10, incomeAccount: "acc-savings" }),
    ]);
    expect(text).toBe("No debts found.");
  });
});
