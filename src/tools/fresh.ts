import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ZenState } from "../state.js";

/**
 * How long a reading tool waits for a sync when it has older data to show.
 * Well below the 60 s after which MCP clients usually give up on a call.
 */
const READ_WAIT_MS = 10_000;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type ToolHandler = (args: unknown, extra: { signal: AbortSignal }) => Promise<ToolResult>;
type RegisterTool = (
  name: string,
  description: string,
  schema: object,
  handler: ToolHandler
) => unknown;

/**
 * Make every tool registered after this call sync first when the data is older
 * than the TTL. sync_data is left alone, it syncs by itself.
 *
 * When that sync fails or drags on, a reading tool still answers from the data it has and
 * says how old it is. A writing tool refuses: it sends whole objects built
 * from local data, and old ones would overwrite edits made elsewhere.
 */
export function syncBeforeEachTool(server: McpServer, state: ZenState) {
  const register = server.tool.bind(server) as unknown as RegisterTool;
  const wrapped: RegisterTool = (name, description, schema, handler) =>
    register(
      name,
      description,
      schema,
      name === "sync_data" ? handler : withFreshData(state, handler, isReading(name))
    );
  server.tool = wrapped as unknown as typeof server.tool;
}

/** Any other name counts as writing, so a new tool is on the safe side. */
function isReading(name: string): boolean {
  return name.startsWith("list_") || name.startsWith("suggest_");
}

function withFreshData(state: ZenState, handler: ToolHandler, reading: boolean): ToolHandler {
  return async (args, extra) => {
    let failure: string | undefined;
    try {
      const fresh = state.ensureFresh();
      await (reading && state.isSynced ? withinReadWait(fresh) : fresh);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }

    // The sync can outlast the client's patience. It has then told the user
    // that the call failed, so saving anything now would be a surprise.
    if (extra.signal.aborted) return toolError("Cancelled, nothing was changed.");

    if (failure === undefined) return handler(args, extra);
    if (!state.isSynced) return toolError(`Could not load data from ZenMoney: ${failure}`);
    if (!reading) {
      return toolError(
        `Nothing was changed: could not get the latest data from ZenMoney first (${failure}). Try again later.`
      );
    }

    const result = await handler(args, extra);
    const note = `Note: could not sync with ZenMoney (${failure}). This is data from ${formatAge(state.age)} ago.`;
    return { ...result, content: [...result.content, { type: "text", text: note }] };
  };
}

/** The sync itself goes on, so a later call can find its result. */
async function withinReadWait(sync: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer in ${READ_WAIT_MS / 1000} s`)),
      READ_WAIT_MS
    );
  });
  try {
    await Promise.race([sync, tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

function toolError(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function formatAge(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 120) return `${minutes} min`;
  return `${Math.round(minutes / 60)} h`;
}
