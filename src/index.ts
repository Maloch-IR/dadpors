import { Bot, webhookCallback } from "grammy";
import { student } from "./student";
import { council, sendCard, refreshCard } from "./council";
import { admin } from "./admin";
import { runCron } from "./cron";

interface Env {
  DB: any;
  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  ADMIN_ID: string;
}

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await runCron(env.DB, new Bot(env.BOT_TOKEN).api, Number(env.ADMIN_ID));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET)
        return new Response("forbidden", { status: 403 });
      await new Bot(env.BOT_TOKEN).api.setWebhook(`${url.origin}/webhook`, {
        secret_token: env.WEBHOOK_SECRET,
      });
      return new Response("webhook OK");
    }

    if (url.pathname !== "/webhook") return new Response("dadpors v5");

    try {
      const bot = new Bot(env.BOT_TOKEN);
      bot.command("id", (ctx) => ctx.reply(`آیدی تو: ${ctx.from?.id}`));
      bot.chatType(["group", "supergroup"]).use(council(env.DB, Number(env.ADMIN_ID)));
      bot.chatType("private").use(admin(env.DB, Number(env.ADMIN_ID)));
      bot.chatType("private").use(student(
        env.DB,
        (qid) => sendCard(env.DB, bot.api, qid),
        (qid) => refreshCard(env.DB, bot.api, qid),
      ));
      return await webhookCallback(bot, "cloudflare-mod", {
        secretToken: env.WEBHOOK_SECRET,
      })(request);
    } catch (e: any) {
      console.error(e?.error ?? e);
      // متن خطا برای مدیر هم فرستاده شود
      await new Bot(env.BOT_TOKEN).api
        .sendMessage(env.ADMIN_ID, "⚠️ خطا: " + String(e?.error?.message ?? e?.message ?? e).slice(0, 1000))
        .catch(() => {});
      return new Response("ok");
    }
  },
};
