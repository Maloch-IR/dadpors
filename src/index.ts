import { Bot, webhookCallback } from "grammy";
import { student } from "./student";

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

    bot
      .chatType("private")
      .errorBoundary(async (err) => {
        console.error(err.error);
        const msg = String((err.error as any)?.message ?? err.error);
        await err.ctx.reply("خطا: " + msg);
      })
      .use(student(env.DB));

    if (url.pathname === "/webhook")
      return webhookCallback(bot, "cloudflare-mod", {
        secretToken: env.WEBHOOK_SECRET,
      })(request);

    return new Response("dadpors is running");
  },
};
