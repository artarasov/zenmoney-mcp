import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Account, Tag, Transaction, ZenMoneyAPI } from "../api.js";
import type { ZenState } from "../state.js";

/**
 * A YYYY-MM-DD string that is also a real calendar day. The format check
 * alone lets 2026-02-30 through to the API.
 */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
  .refine(isCalendarDate, "Date must be a real calendar day");

function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number);
  // setUTCFullYear, unlike Date.UTC, does not map years 0-99 to 1900-1999
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function registerTransactionTools(
  server: McpServer,
  api: ZenMoneyAPI,
  state: ZenState
) {
  server.tool(
    "add_expense",
    "Add an expense transaction to ZenMoney. Requires account name/id, amount, and date. Optionally accepts category, payee, and comment.",
    {
      account: z
        .string()
        .describe("Account name or UUID to deduct from"),
      amount: z.number().positive().describe("Expense amount (positive number)"),
      date: isoDate.describe("Transaction date in YYYY-MM-DD format"),
      category: z
        .string()
        .optional()
        .describe("Category name or UUID"),
      payee: z.string().optional().describe("Payee/merchant name"),
      comment: z.string().optional().describe("Transaction comment"),
    },
    async ({ account, amount, date, category, payee, comment }) => {
      if (!state.isSynced) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Data not synced yet. Please run sync_data first.",
            },
          ],
          isError: true,
        };
      }

      const accMatch = resolveAccountStrict(state, account);
      if ("error" in accMatch) return toolError(accMatch.error);
      const acc = accMatch.account;

      const instrumentId = acc.instrument ?? state.getUser()?.currency ?? 1;
      const user = state.getUser();
      if (!user) {
        return {
          content: [
            { type: "text" as const, text: "User not found. Run sync_data first." },
          ],
          isError: true,
        };
      }

      let tagIds: string[] | null = null;
      if (category) {
        const match = resolveTagStrict(state, category);
        if ("error" in match) return toolError(match.error);
        tagIds = [match.tag.id];
      }
      const now = Math.floor(Date.now() / 1000);

      const transaction = {
        id: randomUUID(),
        changed: now,
        created: now,
        user: user.id,
        deleted: false,
        hold: null,
        viewed: false,
        incomeInstrument: instrumentId,
        incomeAccount: acc.id,
        income: 0,
        incomeBankID: null as string | null,
        outcomeInstrument: instrumentId,
        outcomeAccount: acc.id,
        outcome: amount,
        outcomeBankID: null as string | null,
        opIncome: null as number | null,
        opIncomeInstrument: null as number | null,
        opOutcome: null as number | null,
        opOutcomeInstrument: null as number | null,
        tag: tagIds,
        merchant: null as string | null,
        payee: payee ?? null,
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

        const instr = state.getInstrument(instrumentId);
        const currency = instr?.shortTitle ?? "";
        const catName = tagIds
          ? tagIds
              .map((id) => state.tags.find((t) => t.id === id)?.title ?? id)
              .join(", ")
          : "uncategorized";

        return {
          content: [
            {
              type: "text" as const,
              text: `Expense added:\n- Amount: ${amount} ${currency}\n- Account: ${acc.title}\n- Date: ${date}\n- Category: ${catName}${payee ? `\n- Payee: ${payee}` : ""}${comment ? `\n- Comment: ${comment}` : ""}\n- ID: ${transaction.id}${serverVersionWarning(state, transaction)}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Failed to add expense: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.tool(
    "add_income",
    "Add an income transaction to ZenMoney.",
    {
      account: z.string().describe("Account name or UUID to credit"),
      amount: z.number().positive().describe("Income amount (positive number)"),
      date: isoDate.describe("Transaction date in YYYY-MM-DD format"),
      category: z.string().optional().describe("Category name or UUID"),
      payee: z.string().optional().describe("Payer name"),
      comment: z.string().optional().describe("Transaction comment"),
    },
    async ({ account, amount, date, category, payee, comment }) => {
      if (!state.isSynced) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Data not synced yet. Please run sync_data first.",
            },
          ],
          isError: true,
        };
      }

      const accMatch = resolveAccountStrict(state, account);
      if ("error" in accMatch) return toolError(accMatch.error);
      const acc = accMatch.account;

      const instrumentId = acc.instrument ?? state.getUser()?.currency ?? 1;
      const user = state.getUser();
      if (!user) {
        return {
          content: [
            { type: "text" as const, text: "User not found. Run sync_data first." },
          ],
          isError: true,
        };
      }

      let tagIds: string[] | null = null;
      if (category) {
        const match = resolveTagStrict(state, category);
        if ("error" in match) return toolError(match.error);
        tagIds = [match.tag.id];
      }
      const now = Math.floor(Date.now() / 1000);

      const transaction = {
        id: randomUUID(),
        changed: now,
        created: now,
        user: user.id,
        deleted: false,
        hold: null,
        viewed: false,
        incomeInstrument: instrumentId,
        incomeAccount: acc.id,
        income: amount,
        incomeBankID: null as string | null,
        outcomeInstrument: instrumentId,
        outcomeAccount: acc.id,
        outcome: 0,
        outcomeBankID: null as string | null,
        opIncome: null as number | null,
        opIncomeInstrument: null as number | null,
        opOutcome: null as number | null,
        opOutcomeInstrument: null as number | null,
        tag: tagIds,
        merchant: null as string | null,
        payee: payee ?? null,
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

        const instr = state.getInstrument(instrumentId);
        const currency = instr?.shortTitle ?? "";

        return {
          content: [
            {
              type: "text" as const,
              text: `Income added:\n- Amount: ${amount} ${currency}\n- Account: ${acc.title}\n- Date: ${date}\n- ID: ${transaction.id}${serverVersionWarning(state, transaction)}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Failed to add income: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.tool(
    "add_transfer",
    "Transfer money between two accounts in ZenMoney. For cross-currency transfers, specify both outcome_amount (source) and income_amount (destination). For same-currency transfers, just use outcome_amount (or amount as alias).",
    {
      from_account: z.string().describe("Source account name or UUID"),
      to_account: z.string().describe("Destination account name or UUID"),
      amount: z.number().positive().optional().describe("Transfer amount (alias for outcome_amount, for same-currency transfers)"),
      outcome_amount: z.number().positive().optional().describe("Amount debited from source account (in source account currency)"),
      income_amount: z.number().positive().optional().describe("Amount credited to destination account (in destination account currency). Required for cross-currency transfers."),
      date: isoDate.describe("Transaction date in YYYY-MM-DD format"),
      comment: z.string().optional().describe("Transfer comment"),
    },
    async ({ from_account, to_account, amount, outcome_amount, income_amount, date, comment }) => {
      if (!state.isSynced) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Data not synced yet. Please run sync_data first.",
            },
          ],
          isError: true,
        };
      }

      const fromMatch = resolveAccountStrict(state, from_account, "Source account");
      if ("error" in fromMatch) return toolError(fromMatch.error);
      const fromAcc = fromMatch.account;

      const toMatch = resolveAccountStrict(state, to_account, "Destination account");
      if ("error" in toMatch) return toolError(toMatch.error);
      const toAcc = toMatch.account;

      if (fromAcc.id === toAcc.id) {
        return toolError(
          `Source and destination are the same account (${fromAcc.title}). A transfer needs two different accounts.`
        );
      }

      const user = state.getUser();
      if (!user) {
        return {
          content: [
            { type: "text" as const, text: "User not found. Run sync_data first." },
          ],
          isError: true,
        };
      }

      const resolvedOutcome = outcome_amount ?? amount;
      if (!resolvedOutcome) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Either 'amount' or 'outcome_amount' must be provided.",
            },
          ],
          isError: true,
        };
      }

      const outcomeInstrument =
        fromAcc.instrument ?? user.currency ?? 1;
      const incomeInstrument =
        toAcc.instrument ?? user.currency ?? 1;
      const isCrossCurrency = outcomeInstrument !== incomeInstrument;

      if (isCrossCurrency && !income_amount) {
        const fromInstr = state.getInstrument(outcomeInstrument);
        const toInstr = state.getInstrument(incomeInstrument);
        return {
          content: [
            {
              type: "text" as const,
              text: `Cross-currency transfer: source account is ${fromInstr?.shortTitle ?? "?"} and destination is ${toInstr?.shortTitle ?? "?"}. Please provide income_amount (the amount in ${toInstr?.shortTitle ?? "destination currency"}).`,
            },
          ],
          isError: true,
        };
      }

      const resolvedIncome = income_amount ?? resolvedOutcome;
      const now = Math.floor(Date.now() / 1000);

      const transaction = {
        id: randomUUID(),
        changed: now,
        created: now,
        user: user.id,
        deleted: false,
        hold: null,
        viewed: false,
        incomeInstrument,
        incomeAccount: toAcc.id,
        income: resolvedIncome,
        incomeBankID: null as string | null,
        outcomeInstrument,
        outcomeAccount: fromAcc.id,
        outcome: resolvedOutcome,
        outcomeBankID: null as string | null,
        opIncome: null as number | null,
        opIncomeInstrument: null as number | null,
        opOutcome: null as number | null,
        opOutcomeInstrument: null as number | null,
        tag: null as string[] | null,
        merchant: null as string | null,
        payee: null as string | null,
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

        const fromInstr = state.getInstrument(outcomeInstrument);
        const toInstr = state.getInstrument(incomeInstrument);
        const amountLine =
          isCrossCurrency || resolvedIncome !== resolvedOutcome
            ? `- From amount: ${resolvedOutcome} ${fromInstr?.shortTitle ?? ""}\n- To amount: ${resolvedIncome} ${toInstr?.shortTitle ?? ""}`
            : `- Amount: ${resolvedOutcome} ${fromInstr?.shortTitle ?? ""}`;

        return {
          content: [
            {
              type: "text" as const,
              text: `Transfer added:\n- From: ${fromAcc.title}\n- To: ${toAcc.title}\n${amountLine}\n- Date: ${date}\n- ID: ${transaction.id}${serverVersionWarning(state, transaction)}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Failed to add transfer: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.tool(
    "list_transactions",
    "List transactions. By default returns the last 30 days; pass start_date/end_date for an arbitrary period (e.g. Jan 1–31). Sync must be done first.",
    {
      days: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .default(30)
        .describe("Number of days to look back from today (default 30). Ignored if start_date or end_date is provided."),
      start_date: isoDate
        .optional()
        .describe("Start of date range (inclusive), YYYY-MM-DD. If omitted while end_date is set, defaults to unbounded."),
      end_date: isoDate
        .optional()
        .describe("End of date range (inclusive), YYYY-MM-DD. If omitted while start_date is set, defaults to today."),
      account: z
        .string()
        .optional()
        .describe("Filter by account name or UUID"),
      category: z
        .string()
        .optional()
        .describe("Filter by category name or UUID, its subcategories included"),
      include_subcategories: z
        .boolean()
        .optional()
        .default(true)
        .describe("Set to false to match only the category itself, without its subcategories"),
      query: z
        .string()
        .optional()
        .describe("Text to find in the payee, comment or merchant name, case-insensitive"),
      type: z
        .enum(["expense", "income", "transfer"])
        .optional()
        .describe("Only expenses, only income or only transfers"),
      min_amount: z
        .number()
        .nonnegative()
        .optional()
        .describe(
          "Smallest amount to include, in the account's currency. A transfer is compared by the amount sent, or by the amount received when account is its destination."
        ),
      max_amount: z
        .number()
        .nonnegative()
        .optional()
        .describe("Largest amount to include, compared like min_amount"),
      uncategorized: z
        .boolean()
        .optional()
        .default(false)
        .describe("Only transactions without a category. Transfers are left out: they normally have none."),
      hold: z
        .boolean()
        .optional()
        .describe("true for only card holds the bank has not settled yet, false for only settled transactions"),
      limit: z
        .number()
        .int()
        .positive()
        .optional()
        .default(50)
        .describe("Max number of transactions to return (default 50)"),
      offset: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .default(0)
        .describe("Number of matching transactions to skip, to page through a long list"),
      show_provenance: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Add a line under each transaction with when it was created and the bank import ids (bankID). Useful to tell a bank import that came in twice from two real operations."
        ),
      show_deleted: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Also list transactions deleted on the server, marked [DELETED]. Useful when a balance does not add up or to check whether a duplicate was already removed."
        ),
    },
    async ({
      days,
      start_date,
      end_date,
      account,
      category,
      include_subcategories,
      query,
      type,
      min_amount,
      max_amount,
      uncategorized,
      hold,
      limit,
      offset,
      show_provenance,
      show_deleted,
    }) => {
      if (!state.isSynced) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Data not synced yet. Please run sync_data first.",
            },
          ],
          isError: true,
        };
      }

      if (min_amount !== undefined && max_amount !== undefined && min_amount > max_amount) {
        return toolError(`min_amount (${min_amount}) must not be greater than max_amount (${max_amount}).`);
      }

      let lowerBound: string;
      let upperBound: string;

      if (start_date || end_date) {
        lowerBound = start_date ?? "0000-01-01";
        upperBound = end_date ?? localDate(new Date());
        if (start_date && end_date && start_date > end_date) {
          return {
            content: [
              {
                type: "text" as const,
                text: `start_date (${start_date}) must be on or before end_date (${end_date}).`,
              },
            ],
            isError: true,
          };
        }
      } else {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - days);
        lowerBound = localDate(cutoff);
        upperBound = localDate(new Date());
      }

      const pool = show_deleted
        ? [...state.transactions, ...state.getDeletedTransactions()]
        : state.transactions;

      let filtered = pool.filter(
        (t) => t.date >= lowerBound && t.date <= upperBound
      );

      // A deleted transaction can point at an account or category that is
      // gone too, so an id that only the listed transactions still carry
      // is accepted as a filter
      let accId: string | undefined;
      if (account) {
        const match = resolveAccountStrict(state, account);
        if ("account" in match) accId = match.account.id;
        else if (pool.some((t) => t.incomeAccount === account || t.outcomeAccount === account))
          accId = account;
        else return toolError(match.error);
        filtered = filtered.filter(
          (t) => t.incomeAccount === accId || t.outcomeAccount === accId
        );
      }

      if (category) {
        const match = resolveTagStrict(state, category);
        let tagId: string;
        if ("tag" in match) tagId = match.tag.id;
        else if (pool.some((t) => t.tag?.includes(category))) tagId = category;
        else return toolError(match.error);
        const tagIds = include_subcategories
          ? withSubcategories(state, tagId)
          : new Set([tagId]);
        filtered = filtered.filter((t) => t.tag?.some((id) => tagIds.has(id)));
      }

      const needle = query?.trim().toLowerCase();
      if (needle) {
        const merchants = new Map(state.merchants.map((m) => [m.id, m.title]));
        filtered = filtered.filter((t) =>
          [t.payee, t.comment, t.merchant && merchants.get(t.merchant)].some(
            (text) => text?.toLowerCase().includes(needle)
          )
        );
      }

      if (type) {
        filtered = filtered.filter((t) => transactionType(t) === type);
      }

      if (min_amount !== undefined || max_amount !== undefined) {
        filtered = filtered.filter((t) => {
          const amount =
            transactionType(t) === "transfer"
              ? t.incomeAccount === accId
                ? t.income
                : t.outcome
              : Math.max(t.income, t.outcome);
          return amount >= (min_amount ?? 0) && amount <= (max_amount ?? Infinity);
        });
      }

      if (uncategorized) {
        filtered = filtered.filter(
          (t) => !t.tag?.length && transactionType(t) !== "transfer"
        );
      }

      if (hold !== undefined) {
        filtered = filtered.filter((t) => Boolean(t.hold) === hold);
      }

      // Newest first; within a day, the most recently created first, so the
      // order is stable across calls and a cut by limit is predictable.
      filtered.sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          b.created - a.created ||
          a.id.localeCompare(b.id)
      );
      const total = filtered.length;
      if (offset > 0 && offset >= total && total > 0) {
        return toolError(`Nothing at offset ${offset}: only ${total} transactions match.`);
      }
      filtered = filtered.slice(offset, offset + limit);

      const lines = filtered.map((t) =>
        show_provenance
          ? `${formatTransactionLine(state, t)}\n    ${formatProvenance(t)}`
          : formatTransactionLine(state, t)
      );
      const last = offset + lines.length;
      let count = `${lines.length}`;
      if (offset > 0) {
        count = `${offset + 1}-${last} of ${total}`;
        if (last < total) count += `, next offset: ${last}`;
      } else if (last < total) {
        count = `${lines.length} of ${total}, raise limit to see the rest`;
      }

      return {
        content: [
          {
            type: "text" as const,
            text:
              lines.length > 0
                ? `Transactions (${count}):\n\n${lines.join("\n")}`
                : "No transactions found in the given period.",
          },
        ],
      };
    }
  );

  server.tool(
    "update_transaction",
    "Change an existing transaction: its category, amount, date, payee, comment or account. Only the fields you pass are touched. Pass a single id or a list of ids to apply the same change to several transactions at once (handy for recategorizing). Ids come from list_transactions. Sync must be done first.",
    {
      id: z
        .union([z.string(), z.array(z.string())])
        .describe("Transaction UUID, or a list of UUIDs to update together"),
      category: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe(
          "New category name or UUID (or several). Pass an empty string or an empty array to remove the category."
        ),
      amount: z
        .number()
        .positive()
        .optional()
        .describe(
          "New amount for an expense or income. For transfers use outcome_amount/income_amount instead."
        ),
      outcome_amount: z
        .number()
        .nonnegative()
        .optional()
        .describe("New amount debited from the source account"),
      income_amount: z
        .number()
        .nonnegative()
        .optional()
        .describe("New amount credited to the destination account"),
      date: isoDate
        .optional()
        .describe("New transaction date in YYYY-MM-DD format"),
      payee: z
        .string()
        .optional()
        .describe(
          "New payee. Pass an empty string to clear it. The linked merchant is re-matched to the new payee."
        ),
      comment: z
        .string()
        .optional()
        .describe("New comment. Pass an empty string to clear it."),
      account: z
        .string()
        .optional()
        .describe(
          "Move the transaction to another account (name or UUID). Not valid for transfers — use from_account/to_account there."
        ),
      from_account: z
        .string()
        .optional()
        .describe("New source account of a transfer (name or UUID)"),
      to_account: z
        .string()
        .optional()
        .describe("New destination account of a transfer (name or UUID)"),
    },
    async ({
      id,
      category,
      amount,
      outcome_amount,
      income_amount,
      date,
      payee,
      comment,
      account,
      from_account,
      to_account,
    }) => {
      if (!state.isSynced) {
        return toolError("Data not synced yet. Please run sync_data first.");
      }

      const ids = Array.from(
        new Set((Array.isArray(id) ? id : [id]).map((v) => v.trim()))
      ).filter((v) => v !== "");
      if (ids.length === 0) {
        return toolError("No transaction id given.");
      }

      const touchesNothing =
        category === undefined &&
        amount === undefined &&
        outcome_amount === undefined &&
        income_amount === undefined &&
        date === undefined &&
        payee === undefined &&
        comment === undefined &&
        account === undefined &&
        from_account === undefined &&
        to_account === undefined;
      if (touchesNothing) {
        return toolError(
          "Nothing to update. Pass at least one of: category, amount, outcome_amount, income_amount, date, payee, comment, account, from_account, to_account."
        );
      }

      if (
        account !== undefined &&
        (from_account !== undefined || to_account !== undefined)
      ) {
        return toolError(
          "Use either 'account' (for a regular transaction) or 'from_account'/'to_account' (for a transfer), not both."
        );
      }

      if (
        amount !== undefined &&
        (outcome_amount !== undefined || income_amount !== undefined)
      ) {
        return toolError(
          "Use either 'amount' or 'outcome_amount'/'income_amount', not both."
        );
      }

      const user = state.getUser();
      if (!user) {
        return toolError("User not found. Run sync_data first.");
      }

      let tagIds: string[] | null | undefined;
      if (category !== undefined) {
        const wanted = (Array.isArray(category) ? category : [category])
          .map((c) => c.trim())
          .filter((c) => c !== "");
        if (wanted.length === 0) {
          tagIds = null;
        } else {
          const resolved: string[] = [];
          for (const name of wanted) {
            const match = resolveTagStrict(state, name);
            if ("error" in match) return toolError(match.error);
            resolved.push(match.tag.id);
          }
          tagIds = resolved;
        }
      }

      let bothAccount: Account | undefined;
      if (account !== undefined) {
        const match = resolveAccountStrict(state, account);
        if ("error" in match) return toolError(match.error);
        bothAccount = match.account;
      }

      let sourceAccount: Account | undefined;
      if (from_account !== undefined) {
        const match = resolveAccountStrict(state, from_account, "Source account");
        if ("error" in match) return toolError(match.error);
        sourceAccount = match.account;
      }

      let targetAccount: Account | undefined;
      if (to_account !== undefined) {
        const match = resolveAccountStrict(state, to_account, "Destination account");
        if ("error" in match) return toolError(match.error);
        targetAccount = match.account;
      }

      // Reads the transactions from state, so it runs once to validate and
      // again at this write's turn in the queue: an exchange queued before
      // it may have changed or deleted them in the meantime.
      const buildUpdates = ():
        | { originals: Transaction[]; updates: Transaction[] }
        | string => {
        const originals: Transaction[] = [];
        const missing: string[] = [];
        for (const txId of ids) {
          const tx = state.findTransaction(txId);
          if (tx) originals.push(tx);
          else missing.push(txId);
        }
        if (missing.length > 0) {
          return `Transaction${missing.length > 1 ? "s" : ""} not found: ${missing.join(", ")}. Use list_transactions to find ids, or run sync_data if the transaction was added elsewhere.`;
        }

        const now = Math.floor(Date.now() / 1000);
        const updates: Transaction[] = [];

        for (const tx of originals) {
          const next: Transaction = { ...tx, changed: now };
          const wasTransfer = tx.incomeAccount !== tx.outcomeAccount;

          if (tagIds !== undefined) next.tag = tagIds;
          if (date !== undefined) next.date = date;
          if (comment !== undefined) next.comment = comment === "" ? null : comment;
          if (payee !== undefined) {
            next.payee = payee === "" ? null : payee;
            const merchant = next.payee
              ? state.merchants.find(
                  (m) => m.title.toLowerCase() === next.payee!.toLowerCase()
                )
              : undefined;
            next.merchant = merchant?.id ?? null;
          }

          if (bothAccount) {
            if (wasTransfer) {
              return `Transaction ${tx.id} is a transfer — use from_account/to_account instead of account.`;
            }
            const instrument = bothAccount.instrument ?? user.currency ?? 1;
            next.incomeAccount = bothAccount.id;
            next.outcomeAccount = bothAccount.id;
            next.incomeInstrument = instrument;
            next.outcomeInstrument = instrument;
          }
          if (sourceAccount) {
            next.outcomeAccount = sourceAccount.id;
            next.outcomeInstrument = sourceAccount.instrument ?? user.currency ?? 1;
          }
          if (targetAccount) {
            next.incomeAccount = targetAccount.id;
            next.incomeInstrument = targetAccount.instrument ?? user.currency ?? 1;
          }
          if (wasTransfer && next.incomeAccount === next.outcomeAccount) {
            return `Transaction ${tx.id} is a transfer — from_account and to_account cannot be the same account.`;
          }

          if (amount !== undefined) {
            if (next.incomeAccount !== next.outcomeAccount) {
              return `Transaction ${tx.id} is a transfer — use outcome_amount and/or income_amount instead of amount.`;
            }
            if (tx.outcome > 0 && tx.income === 0) {
              next.outcome = amount;
            } else if (tx.income > 0 && tx.outcome === 0) {
              next.income = amount;
            } else {
              return `Cannot tell whether ${amount} is an expense or an income for transaction ${tx.id}. Pass outcome_amount or income_amount instead.`;
            }
          }
          if (outcome_amount !== undefined) next.outcome = outcome_amount;
          if (income_amount !== undefined) next.income = income_amount;

          if (
            next.incomeAccount !== next.outcomeAccount &&
            (next.income <= 0 || next.outcome <= 0)
          ) {
            return `Transaction ${tx.id} would be a transfer between two accounts with a zero amount on one side. Pass both outcome_amount and income_amount.`;
          }

          updates.push(next);
        }

        return { originals, updates };
      };

      const checked = buildUpdates();
      if (typeof checked === "string") return toolError(checked);
      let { originals, updates } = checked;

      try {
        await state.write(
          () => {
            const fresh = buildUpdates();
            if (typeof fresh === "string") throw new Error(fresh);
            ({ originals, updates } = fresh);
            return { transaction: updates };
          },
          () => {
            for (const next of updates) state.upsertTransaction(next);
          }
        );

        const blocks = updates.map((next, i) => {
          const held = state.findTransaction(next.id) ?? next;
          const changes = describeChanges(state, originals[i], held);
          const detail =
            changes.length > 0
              ? changes.map((c) => `    ${c}`).join("\n")
              : "    (no field actually changed)";
          return `- ${formatTransactionLine(state, held)}\n${detail}${serverVersionWarning(state, next, "\n    ")}`;
        });

        return {
          content: [
            {
              type: "text" as const,
              text: `${updates.length === 1 ? "Transaction updated" : `${updates.length} transactions updated`}:\n\n${blocks.join("\n")}`,
            },
          ],
        };
      } catch (error) {
        return toolError(
          `Failed to update transaction${updates.length > 1 ? "s" : ""}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  );

  server.tool(
    "delete_transaction",
    "Delete one or more transactions by id. This cannot be undone: ZenMoney does not let a deleted transaction be restored, so putting an operation back means adding it again as a new transaction. Ids come from list_transactions. Sync must be done first.",
    {
      id: z
        .union([z.string(), z.array(z.string())])
        .describe("Transaction UUID, or a list of UUIDs to delete together"),
      confirm: z
        .boolean()
        .describe(
          "Must be true. A guard against deleting on a guessed or mistyped id."
        ),
    },
    async ({ id, confirm }) => {
      if (!state.isSynced) {
        return toolError("Data not synced yet. Please run sync_data first.");
      }

      if (confirm !== true) {
        return toolError(
          "Refusing to delete without confirm: true. Deleting cannot be undone."
        );
      }

      const ids = Array.from(
        new Set((Array.isArray(id) ? id : [id]).map((v) => v.trim()))
      ).filter((v) => v !== "");
      if (ids.length === 0) {
        return toolError("No transaction id given.");
      }

      // Reads the transactions from state, so it runs once to validate and
      // again at this write's turn in the queue, like in update_transaction:
      // the deleted version must carry the latest fields.
      const findDoomed = (): Transaction[] | string => {
        const found: Transaction[] = [];
        const missing: string[] = [];
        for (const txId of ids) {
          const tx = state.findTransaction(txId);
          if (tx) found.push(tx);
          else missing.push(txId);
        }
        if (missing.length > 0) {
          return `Transaction${missing.length > 1 ? "s" : ""} not found: ${missing.join(", ")}. Nothing was deleted. Use list_transactions to find ids, or run sync_data if the transaction was added elsewhere.`;
        }
        return found;
      };

      const checked = findDoomed();
      if (typeof checked === "string") return toolError(checked);
      let doomed = checked;
      let marked: Transaction[] = [];

      try {
        await state.write(
          () => {
            const fresh = findDoomed();
            if (typeof fresh === "string") throw new Error(fresh);
            doomed = fresh;
            const now = Math.floor(Date.now() / 1000);
            marked = doomed.map((tx) => ({ ...tx, deleted: true, changed: now }));
            return { transaction: marked };
          },
          () => state.mergeTransactions(marked)
        );

        const list = (txs: Transaction[]) =>
          txs.map((tx) => `- ${formatTransactionLine(state, tx)}`).join("\n");

        // A live version in the response means the server kept a newer change
        // made elsewhere instead of our deletion
        const kept = doomed.flatMap((tx) => state.findTransaction(tx.id) ?? []);
        if (kept.length > 0) {
          const gone = doomed.filter((tx) => !state.findTransaction(tx.id));
          return toolError(
            `Not deleted, the server kept a newer version:\n\n${list(kept)}${gone.length > 0 ? `\n\nDeleted:\n\n${list(gone)}` : ""}`
          );
        }

        return {
          content: [
            {
              type: "text" as const,
              text: `${doomed.length === 1 ? "Transaction deleted" : `${doomed.length} transactions deleted`}:\n\n${list(doomed)}\n\nThis cannot be undone. To put an operation back, add it again as a new transaction.`,
            },
          ],
        };
      } catch (error) {
        return toolError(
          `Failed to delete transaction${doomed.length > 1 ? "s" : ""}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  );
}

/**
 * YYYY-MM-DD of the given moment in this machine's timezone. Transaction
 * dates are calendar days as the user sees them, while toISOString() gives the
 * UTC day, which east of Greenwich is still yesterday for the first hours
 * after midnight.
 */
function localDate(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

function toolError(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    isError: true,
  };
}

/**
 * Resolve a name or id to exactly one entity. An id or an exact title (case
 * insensitive) wins over a substring match, and an ambiguous name is reported
 * instead of silently resolving to whichever entity happens to come first:
 * with two accounts called "Mortgage", the first-hit lookup could put money
 * on either. `preferred` breaks a tie when exactly one candidate passes it.
 */
function resolveStrict<T extends { id: string; title: string }>(
  items: T[],
  nameOrId: string,
  preferred?: (item: T) => boolean
): { match: T } | { candidates: T[] } {
  const byId = items.find((i) => i.id === nameOrId);
  if (byId) return { match: byId };

  const lower = nameOrId.trim().toLowerCase();
  if (lower === "") return { candidates: [] };

  const pick = (matches: T[]): { match: T } | { candidates: T[] } => {
    if (matches.length === 1) return { match: matches[0] };
    const liked = preferred ? matches.filter(preferred) : [];
    if (liked.length === 1) return { match: liked[0] };
    return { candidates: matches };
  };

  const exact = items.filter((i) => i.title.toLowerCase() === lower);
  if (exact.length > 0) return pick(exact);

  const partial = items.filter((i) => i.title.toLowerCase().includes(lower));
  if (partial.length > 0) return pick(partial);

  return { candidates: [] };
}

function resolveTagStrict(
  state: ZenState,
  nameOrId: string
): { tag: Tag } | { error: string } {
  const r = resolveStrict(state.tags, nameOrId);
  if ("match" in r) return { tag: r.match };
  if (r.candidates.length > 0) {
    return { error: ambiguous("Category", nameOrId, r.candidates, "category id") };
  }
  return {
    error: `Category "${nameOrId}" not found. Use list_categories to see available categories.`,
  };
}

/** Like resolveTagStrict; an archived account loses a tie to an active one. */
function resolveAccountStrict(
  state: ZenState,
  nameOrId: string,
  label = "Account"
): { account: Account } | { error: string } {
  const r = resolveStrict(state.accounts, nameOrId, (a) => !a.archive);
  if ("match" in r) return { account: r.match };
  if (r.candidates.length > 0) {
    return { error: ambiguous(label, nameOrId, r.candidates, "account id") };
  }
  return {
    error: `${label} "${nameOrId}" not found. Use list_accounts to see available accounts.`,
  };
}

function ambiguous(
  label: string,
  input: string,
  matches: { id: string; title: string }[],
  idName: string
): string {
  const list = matches.map((m) => `${m.title} (${m.id})`).join(", ");
  return `${label} "${input}" is ambiguous — it matches: ${list}. Use the exact title or the ${idName}.`;
}

function tagTitles(state: ZenState, ids: string[] | null): string {
  if (!ids || ids.length === 0) return "none";
  return ids
    .map((id) => state.tags.find((t) => t.id === id)?.title ?? id)
    .join(", ");
}

function accountTitle(state: ZenState, id: string): string {
  return state.accounts.find((a) => a.id === id)?.title ?? id;
}

function currencyOf(state: ZenState, instrument: number): string {
  return state.getInstrument(instrument)?.shortTitle ?? "";
}

function transactionType(t: Transaction): "expense" | "income" | "transfer" | "other" {
  if (t.incomeAccount !== t.outcomeAccount) return "transfer";
  if (t.outcome > 0 && t.income === 0) return "expense";
  if (t.income > 0 && t.outcome === 0) return "income";
  return "other";
}

/** The category's id and the ids of everything nested under it. */
function withSubcategories(state: ZenState, tagId: string): Set<string> {
  const ids = new Set([tagId]);
  // Iterating a Set also visits what is added on the way, so this goes all
  // the way down and still ends if the data has a loop
  for (const id of ids) {
    for (const tag of state.tags) {
      if (tag.parent === id) ids.add(tag.id);
    }
  }
  return ids;
}

function formatTransactionLine(state: ZenState, t: Transaction): string {
  const type = transactionType(t);
  let amountStr = "";

  if (type === "transfer") {
    const from = accountTitle(state, t.outcomeAccount);
    const to = accountTitle(state, t.incomeAccount);
    if (t.outcomeInstrument !== t.incomeInstrument || t.outcome !== t.income) {
      amountStr = `${t.outcome} ${currencyOf(state, t.outcomeInstrument)} → ${t.income} ${currencyOf(state, t.incomeInstrument)} (${from} → ${to})`;
    } else {
      amountStr = `${t.outcome} (${from} → ${to})`;
    }
  } else if (type === "expense") {
    amountStr = `-${t.outcome} ${currencyOf(state, t.outcomeInstrument)}`;
  } else if (type === "income") {
    amountStr = `+${t.income} ${currencyOf(state, t.incomeInstrument)}`;
  }

  const cats = t.tag
    ? t.tag.map((id) => state.tags.find((tg) => tg.id === id)?.title ?? id).join(", ")
    : "";
  const payeeStr = t.payee ?? "";
  const commentStr = t.comment ? ` — "${t.comment}"` : "";
  // A hold is a card authorization the bank has not settled yet
  const holdStr = t.hold ? " [HOLD]" : "";
  const deletedStr = t.deleted ? " [DELETED]" : "";

  return `${t.date} | ${type.padEnd(8)} | ${amountStr.padEnd(20)} | ${cats.padEnd(15)} | ${payeeStr}${commentStr}${holdStr}${deletedStr} | id: ${t.id}`;
}

function formatProvenance(t: Transaction): string {
  // toISOString throws on an invalid date, which would fail the whole listing
  const date = new Date((t.created || NaN) * 1000);
  const created = Number.isNaN(date.getTime())
    ? "unknown"
    : date.toISOString().replace(".000Z", "Z");
  const parts = [`created: ${created}`];
  if (t.outcomeBankID) parts.push(`outcome bankID: ${t.outcomeBankID}`);
  if (t.incomeBankID) parts.push(`income bankID: ${t.incomeBankID}`);
  return parts.join(", ");
}

/**
 * ZenMoney keeps the newer version when an object changed on both sides,
 * and the write response then carries the server's copy instead of ours.
 * Returns a warning for the confirmation when the transaction now in state
 * is not what we sent, so the tool does not report a change that was not
 * kept.
 */
function serverVersionWarning(
  state: ZenState,
  sent: Transaction,
  prefix = "\n\n"
): string {
  const held = state.findTransaction(sent.id);
  if (!held) return `${prefix}Warning: the server's response deleted this transaction.`;
  const diff = describeChanges(state, sent, held);
  if (diff.length === 0) return "";
  return `${prefix}Warning: the server kept a different version (${diff.join("; ")}).`;
}

function describeChanges(
  state: ZenState,
  before: Transaction,
  after: Transaction
): string[] {
  const lines: string[] = [];

  const catsBefore = tagTitles(state, before.tag);
  const catsAfter = tagTitles(state, after.tag);
  if (catsBefore !== catsAfter) {
    lines.push(`category: ${catsBefore} → ${catsAfter}`);
  } else if ((before.tag ?? []).join() !== (after.tag ?? []).join()) {
    // Two categories can share a title; tell them apart by id
    lines.push(
      `category: ${catsBefore} (${(before.tag ?? []).join(", ")}) → ${catsAfter} (${(after.tag ?? []).join(", ")})`
    );
  }

  if (before.date !== after.date) {
    lines.push(`date: ${before.date} → ${after.date}`);
  }

  const wasSingleAccount = before.incomeAccount === before.outcomeAccount;
  const isSingleAccount = after.incomeAccount === after.outcomeAccount;
  if (wasSingleAccount && isSingleAccount) {
    if (before.outcomeAccount !== after.outcomeAccount) {
      lines.push(
        `account: ${accountTitle(state, before.outcomeAccount)} → ${accountTitle(state, after.outcomeAccount)}`
      );
    }
  } else {
    if (before.outcomeAccount !== after.outcomeAccount) {
      lines.push(
        `from account: ${accountTitle(state, before.outcomeAccount)} → ${accountTitle(state, after.outcomeAccount)}`
      );
    }
    if (before.incomeAccount !== after.incomeAccount) {
      lines.push(
        `to account: ${accountTitle(state, before.incomeAccount)} → ${accountTitle(state, after.incomeAccount)}`
      );
    }
  }

  if (
    before.outcome !== after.outcome ||
    before.outcomeInstrument !== after.outcomeInstrument
  ) {
    lines.push(
      `outcome: ${before.outcome} ${currencyOf(state, before.outcomeInstrument)} → ${after.outcome} ${currencyOf(state, after.outcomeInstrument)}`
    );
  }
  if (
    before.income !== after.income ||
    before.incomeInstrument !== after.incomeInstrument
  ) {
    lines.push(
      `income: ${before.income} ${currencyOf(state, before.incomeInstrument)} → ${after.income} ${currencyOf(state, after.incomeInstrument)}`
    );
  }

  if (before.payee !== after.payee) {
    lines.push(`payee: ${before.payee ?? "none"} → ${after.payee ?? "none"}`);
  }
  if (before.comment !== after.comment) {
    lines.push(`comment: ${before.comment ?? "none"} → ${after.comment ?? "none"}`);
  }

  return lines;
}
