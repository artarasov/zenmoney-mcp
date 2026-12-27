import { describe, it, expect, vi, beforeEach } from "vitest";
import { ZenState } from "../src/state.js";
import type { DiffResponse, ZenMoneyAPI } from "../src/api.js";
import {
  makeDiffResponse,
  makeTransaction,
  USD,
  EUR,
  CHECKING,
  SAVINGS,
  EURO_CARD,
  ARCHIVED_ACCOUNT,
  FOOD,
  RESTAURANTS,
  SALARY,
  MERCHANT_CAFE,
  COMPANY_BANK,
  USER,
} from "./fixtures.js";

function createApi(resp = makeDiffResponse()) {
  return {
    diff: vi.fn().mockResolvedValue(resp),
    suggest: vi.fn(),
  } as unknown as ZenMoneyAPI;
}

describe("ZenState", () => {
  describe("sync", () => {
    it("should mark state as synced after successful sync", async () => {
      const api = createApi();
      const state = new ZenState(api);
      expect(state.isSynced).toBe(false);

      await state.sync();
      expect(state.isSynced).toBe(true);
    });

    it("should populate all entity arrays from diff response", async () => {
      const api = createApi();
      const state = new ZenState(api);
      await state.sync();

      expect(state.accounts).toHaveLength(4);
      expect(state.tags).toHaveLength(3);
      expect(state.merchants).toHaveLength(1);
      expect(state.instruments).toHaveLength(3);
      expect(state.companies).toHaveLength(1);
      expect(state.users).toHaveLength(1);
    });

    it("should update serverTimestamp", async () => {
      const api = createApi();
      const state = new ZenState(api);
      expect(state.serverTimestamp).toBe(0);

      await state.sync();
      expect(state.serverTimestamp).toBe(1700000000);
    });

    it("should call diff with forceFetch on first sync", async () => {
      const api = createApi();
      const state = new ZenState(api);
      await state.sync();

      expect(api.diff).toHaveBeenCalledWith(
        expect.objectContaining({
          serverTimestamp: 0,
          forceFetch: expect.arrayContaining(["instrument", "account", "transaction"]),
        })
      );
    });

    it("should call diff with forceFetch when forceFull=true", async () => {
      const api = createApi();
      const state = new ZenState(api);

      // First sync
      await state.sync();
      vi.mocked(api.diff).mockResolvedValue(makeDiffResponse({ serverTimestamp: 1700000001 }));

      // Second sync with forceFull
      await state.sync(true);
      expect(api.diff).toHaveBeenLastCalledWith(
        expect.objectContaining({
          serverTimestamp: 0,
          forceFetch: expect.any(Array),
        })
      );
    });

    it("should replace state on forceFull instead of merging into it", async () => {
      const api = createApi(
        makeDiffResponse({
          transaction: [makeTransaction({ id: "tx-gone", outcome: 5 })],
        })
      );
      const state = new ZenState(api);
      await state.sync();
      expect(state.transactions).toHaveLength(1);

      // The full snapshot no longer has the savings account or the transaction
      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({
          serverTimestamp: 1700000001,
          account: [CHECKING, EURO_CARD, ARCHIVED_ACCOUNT],
          transaction: [],
        })
      );
      await state.sync(true);

      expect(state.transactions).toHaveLength(0);
      expect(state.accounts.map((a) => a.id)).not.toContain("acc-savings");
      expect(state.serverTimestamp).toBe(1700000001);
    });

    it("should keep existing state when a forceFull sync fails", async () => {
      const api = createApi(
        makeDiffResponse({
          transaction: [makeTransaction({ id: "tx-kept", outcome: 5 })],
        })
      );
      const state = new ZenState(api);
      await state.sync();

      vi.mocked(api.diff).mockRejectedValue(new Error("network down"));
      await expect(state.sync(true)).rejects.toThrow("network down");

      expect(state.isSynced).toBe(true);
      expect(state.transactions.map((t) => t.id)).toEqual(["tx-kept"]);
      expect(state.accounts).toHaveLength(4);
      expect(state.serverTimestamp).toBe(1700000000);
    });

    it("should do incremental sync on subsequent calls", async () => {
      const api = createApi();
      const state = new ZenState(api);
      await state.sync();

      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({ serverTimestamp: 1700000001, account: [], tag: [], instrument: [], merchant: [], company: [], user: [], transaction: [], deletion: [] })
      );
      await state.sync();

      expect(api.diff).toHaveBeenLastCalledWith(
        expect.objectContaining({ serverTimestamp: 1700000000 })
      );
      // Should NOT have forceFetch on incremental sync
      const lastCall = vi.mocked(api.diff).mock.calls[1][0];
      expect(lastCall).not.toHaveProperty("forceFetch");
    });
  });

  describe("concurrent exchanges", () => {
    function changesSince(serverTimestamp: number, balance: number) {
      return makeDiffResponse({
        serverTimestamp,
        instrument: [],
        company: [],
        user: [],
        tag: [],
        merchant: [],
        account: [{ ...CHECKING, balance }],
        transaction: [],
        deletion: [],
      });
    }

    it("should apply responses in call order even if they arrive out of order", async () => {
      const api = createApi();
      const state = new ZenState(api);
      await state.sync();

      let releaseFirst!: (resp: DiffResponse) => void;
      vi.mocked(api.diff)
        .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = resolve)))
        .mockResolvedValueOnce(changesSince(1700000002, 222));

      const first = state.sync();
      const write = state.write({ transaction: [makeTransaction({ id: "tx-new", outcome: 1 })] });
      // Give an unserialized second request every chance to go out and resolve first
      await new Promise((resolve) => setTimeout(resolve, 0));
      releaseFirst(changesSince(1700000001, 111));
      await Promise.all([first, write]);

      const calls = vi.mocked(api.diff).mock.calls;
      expect(calls[2][0].serverTimestamp).toBe(1700000001);
      expect(state.serverTimestamp).toBe(1700000002);
      expect(state.accounts.find((a) => a.id === "acc-checking")?.balance).toBe(222);
    });

    it("should keep going after a failed exchange", async () => {
      const api = createApi();
      const state = new ZenState(api);
      await state.sync();

      vi.mocked(api.diff)
        .mockRejectedValueOnce(new Error("network down"))
        .mockResolvedValueOnce(changesSince(1700000005, 5));

      await expect(state.sync()).rejects.toThrow("network down");
      await state.sync();

      expect(state.serverTimestamp).toBe(1700000005);
    });
  });

  describe("mergeEntities", () => {
    it("should update existing entities on incremental sync", async () => {
      const api = createApi();
      const state = new ZenState(api);
      await state.sync();

      const updatedChecking = { ...CHECKING, balance: 9999 };
      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({
          serverTimestamp: 1700000001,
          account: [updatedChecking],
          tag: [],
          instrument: [],
          merchant: [],
          company: [],
          user: [],
          transaction: [],
          deletion: [],
        })
      );
      await state.sync();

      const acc = state.accounts.find((a) => a.id === "acc-checking");
      expect(acc?.balance).toBe(9999);
      // Other accounts still present
      expect(state.accounts).toHaveLength(4);
    });

    it("should add new entities on incremental sync", async () => {
      const api = createApi();
      const state = new ZenState(api);
      await state.sync();

      const newAccount = { ...CHECKING, id: "acc-new", title: "New Account" };
      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({
          serverTimestamp: 1700000001,
          account: [newAccount],
          tag: [],
          instrument: [],
          merchant: [],
          company: [],
          user: [],
          transaction: [],
          deletion: [],
        })
      );
      await state.sync();

      expect(state.accounts).toHaveLength(5);
    });
  });

  describe("mergeTransactions", () => {
    it("should add transactions from sync", async () => {
      const tx = makeTransaction({ id: "tx-1", outcome: 50, date: "2026-03-20" });
      const api = createApi(makeDiffResponse({ transaction: [tx] }));
      const state = new ZenState(api);
      await state.sync();

      expect(state.transactions).toHaveLength(1);
      expect(state.transactions[0].id).toBe("tx-1");
    });

    it("should remove deleted transactions", async () => {
      const tx = makeTransaction({ id: "tx-1", outcome: 50 });
      const api = createApi(makeDiffResponse({ transaction: [tx] }));
      const state = new ZenState(api);
      await state.sync();

      const deletedTx = makeTransaction({ id: "tx-1", deleted: true });
      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({
          serverTimestamp: 1700000001,
          transaction: [deletedTx],
          account: [],
          tag: [],
          instrument: [],
          merchant: [],
          company: [],
          user: [],
          deletion: [],
        })
      );
      await state.sync();

      expect(state.transactions).toHaveLength(0);
    });

    it("should update existing transactions", async () => {
      const tx = makeTransaction({ id: "tx-1", outcome: 50, comment: "old" });
      const api = createApi(makeDiffResponse({ transaction: [tx] }));
      const state = new ZenState(api);
      await state.sync();

      const updatedTx = makeTransaction({ id: "tx-1", outcome: 100, comment: "new" });
      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({
          serverTimestamp: 1700000001,
          transaction: [updatedTx],
          account: [],
          tag: [],
          instrument: [],
          merchant: [],
          company: [],
          user: [],
          deletion: [],
        })
      );
      await state.sync();

      expect(state.transactions).toHaveLength(1);
      expect(state.transactions[0].outcome).toBe(100);
      expect(state.transactions[0].comment).toBe("new");
    });
  });

  describe("deleted transactions", () => {
    it("should keep transactions the server marks deleted apart from live ones", async () => {
      const api = createApi(
        makeDiffResponse({
          transaction: [
            makeTransaction({ id: "tx-live", outcome: 1 }),
            makeTransaction({ id: "tx-dead", outcome: 2, deleted: true }),
          ],
        })
      );
      const state = new ZenState(api);
      await state.sync();

      expect(state.transactions.map((t) => t.id)).toEqual(["tx-live"]);
      expect(state.getDeletedTransactions().map((t) => t.id)).toEqual(["tx-dead"]);
    });

    it("should record a transaction removed through a deletion entry", async () => {
      const api = createApi(
        makeDiffResponse({ transaction: [makeTransaction({ id: "tx-1", outcome: 1 })] })
      );
      const state = new ZenState(api);
      await state.sync();

      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({
          serverTimestamp: 1700000001,
          deletion: [{ id: "tx-1", object: "transaction", stamp: 1, user: 1 }],
        })
      );
      await state.sync();

      expect(state.transactions).toHaveLength(0);
      expect(state.getDeletedTransactions()).toEqual([
        expect.objectContaining({ id: "tx-1", deleted: true }),
      ]);
    });

    it("should drop deleted transactions a full sync no longer returns", async () => {
      const api = createApi(
        makeDiffResponse({
          transaction: [makeTransaction({ id: "tx-dead", outcome: 2, deleted: true })],
        })
      );
      const state = new ZenState(api);
      await state.sync();

      vi.mocked(api.diff).mockResolvedValue(
        makeDiffResponse({ serverTimestamp: 1700000001, transaction: [] })
      );
      await state.sync(true);

      expect(state.getDeletedTransactions()).toHaveLength(0);
    });
  });

  describe("deletion", () => {
    it("should apply deletions from diff response", async () => {
      const api = createApi(
        makeDiffResponse({
          deletion: [{ object: "account", id: "acc-checking", stamp: 1000, user: 1 }],
        })
      );
      const state = new ZenState(api);
      await state.sync();

      expect(state.accounts.find((a) => a.id === "acc-checking")).toBeUndefined();
      expect(state.accounts).toHaveLength(3);
    });

    it("should apply tag deletions", async () => {
      const api = createApi(
        makeDiffResponse({
          deletion: [{ object: "tag", id: "tag-food", stamp: 1000, user: 1 }],
        })
      );
      const state = new ZenState(api);
      await state.sync();

      expect(state.tags.find((t) => t.id === "tag-food")).toBeUndefined();
    });

    it("should apply merchant deletions", async () => {
      const api = createApi(
        makeDiffResponse({
          deletion: [{ object: "merchant", id: "merchant-cafe", stamp: 1000, user: 1 }],
        })
      );
      const state = new ZenState(api);
      await state.sync();

      expect(state.merchants).toHaveLength(0);
    });

    it("should apply transaction deletions", async () => {
      const tx = makeTransaction({ id: "tx-del" });
      const api = createApi(
        makeDiffResponse({
          transaction: [tx],
          deletion: [{ object: "transaction", id: "tx-del", stamp: 1000, user: 1 }],
        })
      );
      const state = new ZenState(api);
      await state.sync();

      expect(state.transactions).toHaveLength(0);
    });
  });

  describe("lookup helpers", () => {
    let state: ZenState;

    beforeEach(async () => {
      const api = createApi();
      state = new ZenState(api);
      await state.sync();
    });

    it("getActiveAccounts should exclude archived", () => {
      const active = state.getActiveAccounts();
      expect(active).toHaveLength(3);
      expect(active.find((a) => a.id === "acc-archived")).toBeUndefined();
    });

    it("getInstrument should find by id", () => {
      expect(state.getInstrument(1)?.shortTitle).toBe("USD");
      expect(state.getInstrument(2)?.shortTitle).toBe("EUR");
      expect(state.getInstrument(999)).toBeUndefined();
    });

    it("getCompany should find by id", () => {
      expect(state.getCompany(1)?.title).toBe("Test Bank");
      expect(state.getCompany(999)).toBeUndefined();
    });

    it("getUser should return primary user (parent=null)", () => {
      const user = state.getUser();
      expect(user?.id).toBe(1);
      expect(user?.parent).toBeNull();
    });

    it("findAccountByName should do case-insensitive partial match", () => {
      expect(state.findAccountByName("check")?.id).toBe("acc-checking");
      expect(state.findAccountByName("CHECK")?.id).toBe("acc-checking");
      expect(state.findAccountByName("euro")?.id).toBe("acc-euro");
      expect(state.findAccountByName("nonexistent")).toBeUndefined();
    });

    it("findTagByName should do case-insensitive partial match", () => {
      expect(state.findTagByName("food")?.id).toBe("tag-food");
      expect(state.findTagByName("FOOD")?.id).toBe("tag-food");
      expect(state.findTagByName("restaur")?.id).toBe("tag-restaurants");
      expect(state.findTagByName("nonexistent")).toBeUndefined();
    });

    it("findMerchantByName should do case-insensitive partial match", () => {
      expect(state.findMerchantByName("corner")?.id).toBe("merchant-cafe");
      expect(state.findMerchantByName("CAFE")?.id).toBe("merchant-cafe");
      expect(state.findMerchantByName("nonexistent")).toBeUndefined();
    });

    it("findTransaction should find by id", async () => {
      const tx = makeTransaction({ id: "tx-1", outcome: 10 });
      state.upsertTransaction(tx);
      expect(state.findTransaction("tx-1")).toBe(tx);
      expect(state.findTransaction("nonexistent")).toBeUndefined();
    });

    it("upsertTransaction should replace an existing transaction in place", () => {
      const first = makeTransaction({ id: "tx-1", outcome: 10 });
      const second = makeTransaction({ id: "tx-2", outcome: 20 });
      state.upsertTransaction(first);
      state.upsertTransaction(second);

      const updated = { ...first, outcome: 99 };
      state.upsertTransaction(updated);

      expect(state.transactions).toHaveLength(2);
      expect(state.transactions[0]).toBe(updated);
      expect(state.findTransaction("tx-1")!.outcome).toBe(99);
      expect(state.findTransaction("tx-2")!.outcome).toBe(20);
    });

    it("upsertTransaction should append an unknown transaction", () => {
      expect(state.transactions).toHaveLength(0);
      state.upsertTransaction(makeTransaction({ id: "tx-new", outcome: 5 }));
      expect(state.transactions).toHaveLength(1);
    });

    it("getTagHierarchy should group parent and children", () => {
      const hierarchy = state.getTagHierarchy();
      const foodGroup = hierarchy.find((h) => h.parent.id === "tag-food");
      expect(foodGroup).toBeDefined();
      expect(foodGroup!.children).toHaveLength(1);
      expect(foodGroup!.children[0].id).toBe("tag-restaurants");

      const salaryGroup = hierarchy.find((h) => h.parent.id === "tag-salary");
      expect(salaryGroup).toBeDefined();
      expect(salaryGroup!.children).toHaveLength(0);
    });
  });
});
