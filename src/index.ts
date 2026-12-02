import { Agent, getAgentByName } from "agents";
import { ConfigError, parseConfig, type CepotConfig } from "./config";
import { checkAccess } from "./security/access";
import { timingSafeEqual } from "./security/timing-safe";
import { parseUpdate } from "./telegram/parse";
import type { ParsedUpdate } from "./telegram/types";

export class CepotAgent extends Agent<Env> {
  async receiveUpdate(_update: ParsedUpdate): Promise<"queued" | "duplicate"> {
    return "queued";
  }
}

const WEBHOOK_PREFIX = "/telegram/";
const SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";

const notFound = () => new Response("Not found", { status: 404 });
const ok = () => new Response("ok");

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method !== "POST" || !pathname.startsWith(WEBHOOK_PREFIX)) return notFound();

    let config: CepotConfig;
    try {
      config = parseConfig(env as unknown as Record<string, unknown>);
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      console.error("cepot: config error:", err.variable);
      return new Response("Server misconfigured", { status: 500 });
    }

    if (!timingSafeEqual(pathname.slice(WEBHOOK_PREFIX.length), config.webhookPathSecret)) return notFound();
    if (!timingSafeEqual(request.headers.get(SECRET_HEADER) ?? "", config.webhookSecretToken)) {
      return new Response("Unauthorized", { status: 401 });
    }

    // From here on always answer 200: a non-2xx makes Telegram retry the same update.
    const body: unknown = await request.json().catch(() => null);
    const update = parseUpdate(body);
    if (!update || checkAccess(update, config) === "ignore") return ok();

    const agent = await getAgentByName(env.CEPOT, "main");
    await agent.receiveUpdate(update);
    return ok();
  },
} satisfies ExportedHandler<Env>;
