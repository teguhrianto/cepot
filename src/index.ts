import { Agent } from "agents";

export class CepotAgent extends Agent<Env> {}

export default {
  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
