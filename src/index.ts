import { Bot, webhookCallback } from "grammy";

interface Env {
  DB: any;
  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const bot = new Bot(env.BOT_TOKEN);

    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET)
        return new Response("forbidden", { status: 403 });
      await bot.api.setWebhook(`${url.origin}/webhook`, {
        secret_token: env.WEBHOOK_SECRET,
      });
      return new Response("webhook OK");
    }

    bot.command("start", async (ctx) => {
      const u = ctx.from!;
      await env.DB.prepare(
        "INSERT OR IGNORE INTO users (id, username, name, created_at) VALUES (?, ?, ?, ?)"
      ).bind(u.id, u.username ?? null, u.first_name, Date.now()).run();
      await ctx.reply("سلام! به دادپرس خوش آمدی ⚖️");
    });

    if (url.pathname === "/webhook")
      return webhookCallback(bot, "cloudflare-mod", {
        secretToken: env.WEBHOOK_SECRET,
      })(request);

    return new Response("dadpors is running");
  },
};
