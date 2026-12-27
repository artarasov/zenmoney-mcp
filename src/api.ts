const API_BASE = "https://api.zenmoney.ru";

/**
 * Covers the whole exchange, body included. A first sync downloads the full
 * history, hence generous; the point is that a hung request must end, because
 * the calls queued behind it wait.
 */
const DEFAULT_TIMEOUT_MS = 60_000;

export interface DiffRequest {
  currentClientTimestamp: number;
  serverTimestamp: number;
  forceFetch?: string[];
  instrument?: any[];
  company?: any[];
  user?: any[];
  account?: any[];
  tag?: any[];
  merchant?: any[];
  budget?: any[];
  reminder?: any[];
  reminderMarker?: any[];
  transaction?: any[];
  deletion?: any[];
}

export interface DiffResponse {
  serverTimestamp: number;
  instrument: Instrument[];
  company: any[];
  user: User[];
  account: Account[];
  tag: Tag[];
  merchant: Merchant[];
  budget: any[];
  reminder: any[];
  reminderMarker: any[];
  transaction: Transaction[];
  deletion: any[];
}

export interface Instrument {
  id: number;
  changed: number;
  title: string;
  shortTitle: string;
  symbol: string;
  rate: number;
}

export interface User {
  id: number;
  changed: number;
  login: string;
  currency: number;
  parent: number | null;
  country: number;
  countryCode: string;
  email: string;
}

export interface Account {
  id: string;
  changed: number;
  user: number;
  instrument: number | null;
  company: number | null;
  type: string;
  title: string;
  syncID: string[] | null;
  balance: number | null;
  startBalance: number | null;
  creditLimit: number | null;
  inBalance: boolean;
  savings: boolean | null;
  enableCorrection: boolean;
  enableSMS: boolean;
  archive: boolean;
  private: boolean;
}

export interface Tag {
  id: string;
  changed: number;
  user: number;
  title: string;
  parent: string | null;
  icon: string | null;
  picture: string | null;
  color: number | null;
  showIncome: boolean;
  showOutcome: boolean;
  budgetIncome: boolean;
  budgetOutcome: boolean;
  required: boolean | null;
}

export interface Merchant {
  id: string;
  changed: number;
  user: number;
  title: string;
}

export interface Company {
  id: number;
  changed: number;
  title: string;
  country: number | null;
  fullTitle: string | null;
  www: string | null;
}

export interface Transaction {
  id: string;
  changed: number;
  created: number;
  user: number;
  deleted: boolean;
  hold: boolean | null;
  viewed: boolean;
  incomeInstrument: number;
  incomeAccount: string;
  income: number;
  incomeBankID: string | null;
  outcomeInstrument: number;
  outcomeAccount: string;
  outcome: number;
  outcomeBankID: string | null;
  opIncome: number | null;
  opIncomeInstrument: number | null;
  opOutcome: number | null;
  opOutcomeInstrument: number | null;
  tag: string[] | null;
  merchant: string | null;
  payee: string | null;
  originalPayee: string | null;
  comment: string | null;
  date: string;
  mcc: number | null;
  latitude: number | null;
  longitude: number | null;
  reminderMarker: string | null;
  qrCode: string | null;
}

export interface SuggestRequest {
  payee?: string;
  merchant?: string;
}

export interface SuggestResponse {
  tag?: string[] | null;
  merchant?: string | null;
  payee?: string | null;
}

/** Failures that usually pass on their own: rate limiting and a gateway between restarts. */
const RETRY_STATUSES = [429, 502, 503, 504];
const RETRY_DELAYS_MS = [500, 2000];
/** If the server asks to wait longer than this, report the error instead. */
const MAX_RETRY_AFTER_MS = 10_000;

const MAYBE_SAVED =
  "If this was a change, it may still have been saved: run sync_data and check before repeating it.";

export class ZenMoneyAPI {
  private token: string;
  private timeoutMs: number;

  constructor(token: string, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Repeats a request that failed for a passing reason. Sending the same body
   * again is safe for writes too: every object in it carries its own id, so
   * the server cannot take it for a second transaction. All attempts share one
   * timeout, so the caller never waits much longer than for a single one.
   */
  private async request<T>(path: string, body: unknown): Promise<T> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    // Whether some attempt may have been processed although it failed
    let maybeSaved = false;

    for (let attempt = 0; ; attempt++) {
      let failure: string;
      let delay: number | undefined = RETRY_DELAYS_MS[attempt];

      try {
        const response = await this.send(path, body, signal);
        if (response.ok) return (await response.json()) as T;

        failure = `ZenMoney API error ${response.status}: ${await response.text()}`;
        if (response.status >= 500) maybeSaved = true;
        if (!RETRY_STATUSES.includes(response.status)) {
          delay = undefined;
        } else if (delay !== undefined) {
          delay = retryAfterMs(response) ?? delay;
          if (delay > MAX_RETRY_AFTER_MS) delay = undefined;
        }
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") {
          throw new Error(
            `ZenMoney API did not answer within ${this.timeoutMs / 1000} s. ${MAYBE_SAVED}`
          );
        }
        // fetch reports a connection that failed or broke off as a TypeError
        // with a cause; without one it did not like the request itself
        if (!(error instanceof TypeError && error.cause)) throw error;
        failure = `Connection to ZenMoney API failed: ${error.message}`;
        maybeSaved = true;
      }

      if (delay === undefined) {
        throw new Error(maybeSaved ? `${failure}. ${MAYBE_SAVED}` : failure);
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  private send(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    return fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  }

  async diff(req: DiffRequest): Promise<DiffResponse> {
    return this.request<DiffResponse>("/v8/diff/", req);
  }

  async suggest(
    items: SuggestRequest[]
  ): Promise<SuggestResponse[]> {
    return this.request<SuggestResponse[]>("/v8/suggest/", items);
  }
}

/** Retry-After is either a number of seconds or a date. */
function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isNaN(seconds) ? Date.parse(header) - Date.now() : seconds * 1000;
  return Number.isNaN(ms) ? undefined : Math.max(ms, 0);
}
