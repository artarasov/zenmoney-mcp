import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transaction } from "../api.js";
import type { ZenState } from "../state.js";
import {
  currencyOf,
  isoDate,
  resolveAccountStrict,
  serverVersionWarning,
  toolError,
} from "./transactions.js";

/**
 * ZenMoney keeps debts as transfers between an ordinary account and the one
 * account of type "debt", with the other person in the payee or merchant.
 */
export function registerDebtTools(server: McpServer, state: ZenState) {
  server.tool(
    "add_debt",
    "Record money lent, borrowed or paid back. Use the same counterparty name for a loan and its repayments, so that list_debts can match them.",
    {
      direction: z
        .enum(["lend", "borrow", "repay_received", "repay_sent"])
        .describe(
          "lend: you lent money; borrow: you borrowed it; repay_received: someone paid you back; repay_sent: you paid someone back"
        ),
      counterparty: z.string().trim().min(1).describe("Who the debt is with"),
      account: z
        .string()
        .describe("Account name or UUID the money left or came to, not the debt account"),
      amount: z.number().positive().describe("Amount in the currency of that account"),
      date: isoDate.describe("Transaction date in YYYY-MM-DD format"),
      comment: z.string().optional().describe("Transaction comment"),
    },
    async ({ direction, counterparty, account, amount, date, comment }) => {
      if (!state.isSynced) {
        return toolError("Data not synced yet. Please run sync_data first.");
      }

      const match = resolveAccountStrict(state, account);
      if ("error" in match) return toolError(match.error);
      const acc = match.account;
      if (acc.type === "debt") {
        return toolError(
          `${acc.title} is the debt account itself. Pass the account the money left or came to.`
        );
      }

      const debtAcc = state.accounts.find((a) => a.type === "debt");
      if (!debtAcc) {
        return toolError(
          "There is no debt account in ZenMoney yet. Add the first debt in the ZenMoney app, then run sync_data."
        );
      }

      const user = state.getUser();
      if (!user) {
        return toolError("User not found. Run sync_data first.");
      }

      const instrument = acc.instrument ?? user.currency ?? 1;
      const merchant = state.merchants.find(
        (m) => m.title.toLowerCase() === counterparty.toLowerCase()
      );
      const moneyLeaves = direction === "lend" || direction === "repay_sent";
      const now = Math.floor(Date.now() / 1000);

      const transaction: Transaction = {
        id: randomUUID(),
        changed: now,
        created: now,
        user: user.id,
        deleted: false,
        hold: null,
        viewed: false,
        incomeInstrument: instrument,
        incomeAccount: moneyLeaves ? debtAcc.id : acc.id,
        income: amount,
        incomeBankID: null,
        outcomeInstrument: instrument,
        outcomeAccount: moneyLeaves ? acc.id : debtAcc.id,
        outcome: amount,
        outcomeBankID: null,
        opIncome: null,
        opIncomeInstrument: null,
        opOutcome: null,
        opOutcomeInstrument: null,
        tag: null,
        merchant: merchant?.id ?? null,
        payee: counterparty,
        originalPayee: null,
        comment: comment ?? null,
        date,
        mcc: null,
        latitude: null,
        longitude: null,
        reminderMarker: null,
        qrCode: null,
      };

      try {
        await state.write({ transaction: [transaction] }, () =>
          state.upsertTransaction(transaction)
        );

        return {
          content: [
            {
              type: "text" as const,
              text: `Debt added:\n- Direction: ${direction}\n- Counterparty: ${counterparty}\n- Amount: ${amount} ${currencyOf(state, instrument)}\n- Account: ${acc.title}\n- Date: ${date}${comment ? `\n- Comment: ${comment}` : ""}\n- ID: ${transaction.id}${serverVersionWarning(state, transaction)}`,
            },
          ],
        };
      } catch (error) {
        return toolError(
          `Failed to add debt: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  );

  server.tool(
    "list_debts",
    "Show who owes you and whom you owe: the balance per person and currency, without conversion. Sync must be done first.",
    {
      counterparty: z
        .string()
        .optional()
        .describe("Only people whose name contains this text, case-insensitive"),
      include_settled: z
        .boolean()
        .optional()
        .default(false)
        .describe("Also list debts that are fully paid back"),
    },
    async ({ counterparty, include_settled }) => {
      if (!state.isSynced) {
        return toolError("Data not synced yet. Please run sync_data first.");
      }

      const debtAccounts = new Set(
        state.accounts.filter((a) => a.type === "debt").map((a) => a.id)
      );
      const merchants = new Map(state.merchants.map((m) => [m.id, m.title]));
      const wanted = counterparty?.trim().toLowerCase() ?? "";

      // Positive: they owe you. Negative: you owe them.
      const balances = new Map<string, { name: string; instrument: number; amount: number }>();
      for (const t of state.transactions) {
        const lent = debtAccounts.has(t.incomeAccount);
        if (lent === debtAccounts.has(t.outcomeAccount)) continue;

        const name =
          (t.merchant && merchants.get(t.merchant)?.trim()) || t.payee?.trim() || "(unknown)";
        if (!name.toLowerCase().includes(wanted)) continue;

        // The side of the ordinary account, that is the money that really moved
        const instrument = lent ? t.outcomeInstrument : t.incomeInstrument;
        const change = lent ? t.outcome : -t.income;
        const key = `${instrument} ${name.toLowerCase()}`;
        const balance = balances.get(key) ?? { name, instrument, amount: 0 };
        balance.amount = roundAmount(balance.amount + change);
        balances.set(key, balance);
      }

      const lines = Array.from(balances.values())
        .filter((b) => include_settled || b.amount !== 0)
        .sort((a, b) => a.name.localeCompare(b.name) || a.instrument - b.instrument)
        .map(({ name, instrument, amount }) => {
          const currency = currencyOf(state, instrument);
          if (amount === 0) return `- ${name}: settled (${currency})`;
          return amount > 0
            ? `- ${name} owes you ${amount} ${currency}`
            : `- You owe ${name} ${-amount} ${currency}`;
        });

      return {
        content: [
          {
            type: "text" as const,
            text:
              lines.length > 0
                ? `Debts (${lines.length}):\n\n${lines.join("\n")}`
                : "No debts found.",
          },
        ],
      };
    }
  );
}

/** Drops the floating-point tail: 0.1 + 0.2 - 0.3 must be a settled debt. */
function roundAmount(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
