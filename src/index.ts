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

    if (url.pathname !== "/webhook") return new Response("dadpors debug");

    const copy = request.clone();
    try {
      bot.chatType("private").use(student(env.DB));
      bot.catch((e) => { throw e.error; });
      return await webhookCallback(bot, "cloudflare-mod", {
        secretToken: env.WEBHOOK_SECRET,
      })(request);
    } catch (e: any) {
      console.error(e);
      const update: any = await copy.json();
      const chat =
        update.message?.chat.id ?? update.callback_query?.message?.chat.id;
      if (chat)
        await bot.api.sendMessage(chat, "خطا: " + String(e?.error?.message ?? e?.message ?? e));
      return new Response("ok");
    }
  },
};
