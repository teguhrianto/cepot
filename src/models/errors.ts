import { APICallError } from "ai";
import { BudgetExhaustedError } from "../runtime/budget";
import { MissingProviderKeyError } from "./providers";
import { formatModelSpec, type ModelSpec } from "./specs";

export type FailureKind = "quota_exhausted" | "rate_limited" | "unavailable" | "bad_request" | "missing_key" | "other";

export interface ModelFailure {
  spec: ModelSpec;
  kind: FailureKind;
}

/**
 * Every model of a role failed. The message names each spec and its failure kind only, never an
 * upstream body (which can echo a key back).
 */
export class AllModelsFailedError extends Error {
  readonly failures: ModelFailure[];
  /** Every model is out of its daily quota or has no key, so retrying today won't help. */
  readonly allQuota: boolean;

  constructor(failures: ModelFailure[]) {
    const list = failures.map((f) => `${formatModelSpec(f.spec)} (${f.kind})`).join(", ");
    super(`All models failed: ${list || "no models to try"}`);
    this.name = "AllModelsFailedError";
    this.failures = failures.map((f) => ({ spec: { ...f.spec }, kind: f.kind }));
    this.allQuota = failures.length > 0 && failures.every((f) => f.kind === "quota_exhausted" || f.kind === "missing_key");
  }
}

const MAX_CAUSE_DEPTH = 5;
const ABORT_NAMES = new Set(["AbortError", "TimeoutError", "ResponseAborted"]);
const NETWORK_CODES = new Set([
  "ConnectionRefused",
  "ConnectionClosed",
  "FailedToOpenSocket",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const NETWORK_MESSAGE = /^(fetch failed|failed to fetch|network ?error|cannot connect to api\b)/i;

type ErrorLike = { name?: unknown; message?: unknown; code?: unknown; statusCode?: unknown; status?: unknown; responseBody?: unknown };

/** The error and its `cause` chain, objects only, without cycles. */
function chain(err: unknown): ErrorLike[] {
  const out: ErrorLike[] = [];
  const seen = new Set<unknown>();
  let current = err;
  while (current !== null && typeof current === "object" && !seen.has(current) && out.length < MAX_CAUSE_DEPTH) {
    seen.add(current);
    out.push(current as ErrorLike);
    current = (current as { cause?: unknown }).cause;
  }
  return out;
}

function httpStatus(e: ErrorLike): number | undefined {
  const status = APICallError.isInstance(e) ? e.statusCode : (e.statusCode ?? e.status);
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Why a model call failed. Reads the HTTP status and the message and response body of the error and its causes. */
export function classifyModelError(err: unknown): FailureKind {
  if (err instanceof MissingProviderKeyError) return "missing_key";

  const errors = chain(err);
  const status = errors.map(httpStatus).find((s) => s !== undefined);
  const text = [typeof err === "string" ? err : "", ...errors.flatMap((e) => [str(e.message), str(e.responseBody)])].join("\n");

  if (status === 429 && /free-models-per-day|daily/i.test(text)) return "quota_exhausted";
  if (/\b4006\b|neurons|daily free allocation/i.test(text)) return "quota_exhausted";
  if (status === 429 || /rate[- ]limit/i.test(text)) return "rate_limited";

  const aborted = errors.some((e) => typeof e.name === "string" && ABORT_NAMES.has(e.name));
  const network =
    status === undefined &&
    errors.some((e) => (typeof e.code === "string" && NETWORK_CODES.has(e.code)) || NETWORK_MESSAGE.test(str(e.message)));
  if ((status !== undefined && status >= 500) || aborted || network) return "unavailable";

  if (status === 400) return "bad_request";
  return "other";
}

/**
 * The BudgetExhaustedError behind `err`, if any. Providers can wrap it: workers-ai-provider turns
 * whatever `binding.run` throws into an APICallError with the original as `cause`.
 */
export function findBudgetExhausted(err: unknown): BudgetExhaustedError | undefined {
  return chain(err).find((e): e is BudgetExhaustedError => e instanceof BudgetExhaustedError);
}
