import {
  ZenMoneyAPI,
  type Account,
  type Tag,
  type Merchant,
  type Company,
  type Instrument,
  type Transaction,
  type User,
  type DiffRequest,
  type DiffResponse,
} from "./api.js";

const DEFAULT_SYNC_TTL_S = 30;

/** ZENMONEY_SYNC_TTL in seconds, or the default when it is unset or not a usable number. */
function syncTtlFromEnv(): number {
  const value = process.env.ZENMONEY_SYNC_TTL?.trim();
  const seconds = Number(value);
  return (value && seconds >= 0 ? seconds : DEFAULT_SYNC_TTL_S) * 1000;
}

type WriteChanges = Pick<DiffRequest, "transaction" | "deletion">;

export class ZenState {
  private api: ZenMoneyAPI;
  serverTimestamp = 0;
  accounts: Account[] = [];
  tags: Tag[] = [];
  merchants: Merchant[] = [];
  companies: Company[] = [];
  instruments: Instrument[] = [];
  transactions: Transaction[] = [];
  users: User[] = [];
  /**
   * Transactions the server reports as deleted. Kept apart from
   * `transactions`, which only ever holds live ones, so that a listing can
   * show them on request when reconciling a balance or an import.
   */
  private deletedTransactions = new Map<string, Transaction>();
  private synced = false;
  private queue: Promise<unknown> = Promise.resolve();
  private syncTtlMs: number;
  /** When the state last caught up with the server, as Date.now() */
  private caughtUpAt = 0;
  /** Set when a write failed: the server may have saved it all the same */
  private writeInDoubt = false;
  private refreshing: Promise<unknown> | undefined;

  constructor(api: ZenMoneyAPI, syncTtlMs = syncTtlFromEnv()) {
    this.api = api;
    this.syncTtlMs = syncTtlMs;
  }

  get isSynced(): boolean {
    return this.synced;
  }

  /** Milliseconds since the state last caught up with the server. */
  get age(): number {
    return Date.now() - this.caughtUpAt;
  }

  /**
   * Sync unless the state is younger than the TTL. Calls that come while such
   * a sync is running wait for it instead of starting their own.
   */
  async ensureFresh(): Promise<void> {
    if (this.synced && !this.writeInDoubt && this.age < this.syncTtlMs) return;
    this.refreshing ??= this.sync().finally(() => {
      this.refreshing = undefined;
    });
    await this.refreshing;
  }

  async sync(forceFull = false): Promise<DiffResponse> {
    const resp = await this.serialize(async () => {
      const timestamp = forceFull ? 0 : this.serverTimestamp;

      const req: any = {
        currentClientTimestamp: Math.floor(Date.now() / 1000),
        serverTimestamp: timestamp,
      };

      if (timestamp === 0) {
        req.forceFetch = [
          "instrument",
          "company",
          "account",
          "tag",
          "merchant",
          "transaction",
          "user",
        ];
      }

      const resp = await this.api.diff(req);
      if (forceFull) this.clear();
      this.applyDiff(resp);
      return resp;
    });
    this.synced = true;
    return resp;
  }

  /**
   * Send local changes and apply the server's response. `beforeApply` runs
   * once the server has accepted the request and before the response is
   * merged, so a version of the same object in the response wins.
   *
   * Pass `changes` as a function when they are derived from local state: it
   * runs when this write's turn comes, after the exchanges queued before it
   * have been applied. A throw from it rejects the write without sending.
   */
  write(
    changes: WriteChanges | (() => WriteChanges),
    beforeApply?: () => void
  ): Promise<DiffResponse> {
    return this.serialize(async () => {
      // An earlier write in the queue may have been saved without us knowing:
      // catch up first, or old copies would overwrite it
      if (this.writeInDoubt) {
        this.applyDiff(
          await this.api.diff({
            currentClientTimestamp: Math.floor(Date.now() / 1000),
            serverTimestamp: this.serverTimestamp,
          })
        );
      }

      const request = {
        currentClientTimestamp: Math.floor(Date.now() / 1000),
        serverTimestamp: this.serverTimestamp,
        ...(typeof changes === "function" ? changes() : changes),
      };
      const resp = await this.api.diff(request).catch((error) => {
        this.writeInDoubt = true;
        throw error;
      });
      beforeApply?.();
      this.applyDiff(resp);
      return resp;
    });
  }

  /**
   * Run /v8/diff/ exchanges one at a time, in call order. Each request
   * carries serverTimestamp and each response moves it; with two in flight
   * (MCP clients do call tools in parallel) the older response could land
   * last, move serverTimestamp back and overwrite newer data with older.
   */
  private serialize<T>(exchange: () => Promise<T>): Promise<T> {
    const result = this.queue.then(exchange);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /**
   * A full sync returns the complete current state, so it replaces what we
   * hold instead of being merged into it: merging would keep accounts,
   * categories and transactions the server no longer has. Called only once
   * the response is in, so a failed request leaves the old state intact.
   */
  private clear(): void {
    this.accounts = [];
    this.tags = [];
    this.merchants = [];
    this.companies = [];
    this.instruments = [];
    this.transactions = [];
    this.deletedTransactions.clear();
    this.users = [];
  }

  /**
   * Fold a /v8/diff/ response into local state. Writes go through this too:
   * the response to a write carries everything that changed on the server
   * since serverTimestamp (recomputed balances, edits from other devices),
   * and moving serverTimestamp forward without applying it would hide those
   * changes from every later incremental sync.
   */
  private applyDiff(resp: DiffResponse): void {
    this.serverTimestamp = resp.serverTimestamp;
    this.caughtUpAt = Date.now();
    this.writeInDoubt = false;
    this.mergeEntities("instruments", resp.instrument, (e) => e.id);
    this.mergeEntities("accounts", resp.account, (e) => e.id);
    this.mergeEntities("tags", resp.tag, (e) => e.id);
    this.mergeEntities("merchants", resp.merchant, (e) => e.id);
    this.mergeEntities("companies", resp.company, (e) => e.id);
    this.mergeEntities("users", resp.user, (e) => e.id);
    this.mergeTransactions(resp.transaction);

    if (resp.deletion) {
      for (const del of resp.deletion) {
        this.applyDeletion(del.object, del.id);
      }
    }
  }

  private mergeEntities<T>(
    field: keyof this,
    incoming: T[],
    getId: (e: T) => string | number
  ): void {
    if (!incoming || incoming.length === 0) return;

    const arr = this[field] as T[];
    const map = new Map<string | number, T>();
    for (const item of arr) {
      map.set(getId(item), item);
    }
    for (const item of incoming) {
      map.set(getId(item), item);
    }
    (this[field] as T[]) = Array.from(map.values());
  }

  /**
   * Merge transactions from a response, or our own once the server has
   * accepted them. One marked deleted leaves the live list.
   */
  mergeTransactions(incoming: Transaction[]): void {
    if (!incoming || incoming.length === 0) return;

    const map = new Map<string, Transaction>();
    for (const t of this.transactions) {
      map.set(t.id, t);
    }
    for (const t of incoming) {
      if (t.deleted) {
        map.delete(t.id);
        this.deletedTransactions.set(t.id, t);
      } else {
        map.set(t.id, t);
        this.deletedTransactions.delete(t.id);
      }
    }
    this.transactions = Array.from(map.values());
  }

  private applyDeletion(objectType: string, id: string): void {
    switch (objectType) {
      case "transaction": {
        const gone = this.transactions.find((t) => t.id === id);
        if (gone) this.deletedTransactions.set(id, { ...gone, deleted: true });
        this.transactions = this.transactions.filter((t) => t.id !== id);
        break;
      }
      case "account":
        this.accounts = this.accounts.filter((a) => a.id !== id);
        break;
      case "tag":
        this.tags = this.tags.filter((t) => t.id !== id);
        break;
      case "merchant":
        this.merchants = this.merchants.filter((m) => m.id !== id);
        break;
    }
  }

  getDeletedTransactions(): Transaction[] {
    return Array.from(this.deletedTransactions.values());
  }

  getActiveAccounts(): Account[] {
    return this.accounts.filter((a) => !a.archive);
  }

  getInstrument(id: number): Instrument | undefined {
    return this.instruments.find((i) => i.id === id);
  }

  getCompany(id: number): Company | undefined {
    return this.companies.find((c) => c.id === id);
  }

  getUser(): User | undefined {
    return this.users.find((u) => u.parent === null) ?? this.users[0];
  }

  findTransaction(id: string): Transaction | undefined {
    return this.transactions.find((t) => t.id === id);
  }

  upsertTransaction(tx: Transaction): void {
    const idx = this.transactions.findIndex((t) => t.id === tx.id);
    if (idx >= 0) {
      this.transactions[idx] = tx;
    } else {
      this.transactions.push(tx);
    }
  }

  findAccountByName(name: string): Account | undefined {
    const lower = name.toLowerCase();
    return this.accounts.find(
      (a) => a.title.toLowerCase().includes(lower)
    );
  }

  findTagByName(name: string): Tag | undefined {
    const lower = name.toLowerCase();
    return this.tags.find(
      (t) => t.title.toLowerCase().includes(lower)
    );
  }

  findMerchantByName(name: string): Merchant | undefined {
    const lower = name.toLowerCase();
    return this.merchants.find(
      (m) => m.title.toLowerCase().includes(lower)
    );
  }

  getTagHierarchy(): { parent: Tag; children: Tag[] }[] {
    const parentTags = this.tags.filter((t) => !t.parent);
    return parentTags.map((parent) => ({
      parent,
      children: this.tags.filter((t) => t.parent === parent.id),
    }));
  }
}
