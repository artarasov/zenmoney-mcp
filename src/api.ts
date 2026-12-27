const API_BASE = "https://api.zenmoney.ru";

/**
 * Covers the whole exchange, body included. A first sync downloads the full
 * history, hence generous; the point is that a hung request must end, because
 * the calls queued behind it wait.
 */
const DEFAULT_TIMEOUT_MS = 60_000;

/** ZENMONEY_TIMEOUT_MS, or the default when it is unset or not a usable number. */
function timeoutFromEnv(): number {
  const value = Number(process.env.ZENMONEY_TIMEOUT_MS);
  // Above 2^31-1 Node's timers overflow and fire at once
  return Number.isInteger(value) && value > 0 && value <= 2 ** 31 - 1 ? value : DEFAULT_TIMEOUT_MS;
}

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

export class ZenMoneyAPI {
  private token: string;
  private timeoutMs: number;

  constructor(token: string, timeoutMs = timeoutFromEnv()) {
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  private async request<T>(path: string, body: unknown): Promise<T> {
    try {
      return await this.send<T>(path, body);
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(
          `ZenMoney API did not answer within ${this.timeoutMs / 1000} s. If this was a change, it may still have been saved: run sync_data and check before repeating it.`
        );
      }
      throw error;
    }
  }

  private async send<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`ZenMoney API error ${response.status}: ${text}`);
    }

    return response.json() as Promise<T>;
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
