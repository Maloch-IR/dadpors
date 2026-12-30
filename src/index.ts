import { Bot, webhookCallback } from "grammy";
import { student } from "./student";

interface Env {
  DB: any;
  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
}

const why = (e: any) => String(e?.error?.stack ?? e?.stack ?? e);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const allowed = url.searchParams.get("key") === env.WEBHOOK_SECRET;

    if (url.pathname === "/debug") {
      if (!allowed) return new Response("forbidden", { status: 403 });
      const out: string[] = ["VERSION debug-3"];
      const check = async (name: string, fn: () => Promise<any>) => {
        try {
          out.push(`${name}: ${JSON.stringify(await fn())}`);
        } catch (e) {
          out.push(`${name} ERROR: ${why(e)}`);
        }
      };
      out.push(`BOT_TOKEN set: ${!!env.BOT_TOKEN}`, `DB bound: ${!!env.DB}`);
      await check("tables", async () =>
        (await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='table'").all()).results);
      await check("bot", async () => (await new Bot(env.BOT_TOKEN).api.getMe()).username);
      await check("webhook", () => new Bot(env.BOT_TOKEN).api.getWebhookInfo());
      await check("last error", () =>
        env.DB.prepare("SELECT value FROM settings WHERE key='last_error'").first());
      return new Response(out.join("\n\n"));
    }

    if (url.pathname === "/setup") {
      if (!allowed) return new Response("forbidden", { status: 403 });
      await new Bot(env.BOT_TOKEN).api.setWebhook(`${url.origin}/webhook`, {
        secret_token: env.WEBHOOK_SECRET,
      });
      return new Response("webhook OK");
    }

    if (url.pathname !== "/webhook") return new Response("dadpors debug-3");

    try {
      const bot = new Bot(env.BOT_TOKEN);
      bot.chatType("private").use(student(env.DB));
      return await webhookCallback(bot, "cloudflare-mod", {
        secretToken: env.WEBHOOK_SECRET,
      })(request);
    } catch (e) {
      console.error(why(e));
      await env.DB?.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('last_error', ?)")
        .bind(why(e).slice(0, 2000)).run().catch(() => {});
      return new Response("ok");
    }
  },
};
