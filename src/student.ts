import { Composer, Context, InlineKeyboard } from "grammy";
import {
  COURSES, MENU, mainMenu, termKb, typeKb, courseKb,
  doneKb, opinionKb, publishKb, previewKb,
} from "./keyboards";
import { historyPages, logEvent } from "./history";
import { mustJoin, offerPublish } from "./channel";

const HELP = [
  "📖 آموزش دادپرس",
  "",
  "۱) قبل از پرسیدن، کانال پاسخ‌ها را بگرد. شاید جوابت آنجا باشد.",
  "۲) «❓ پرسش جدید» ← نوع ← درس ← سؤال (متن، عکس یا ویس) ← «تمام شد»",
  "۳) نظر خودت را بنویس یا «نظری ندارم» بزن، بعد اجازه‌ی انتشار را مشخص کن و «ارسال» را بزن.",
  "۴) پاسخ معمولاً تا ۱۲ ساعت می‌رسد. در صورت اختلاف نظر، حداقل ۴۸ ساعت طول می‌کشد.",
  "۵) زیر پاسخ: «جوابم را گرفتم» یا «سؤال تکمیلی». بعد از ۴۸ ساعت بی‌واکنشی، تیکت بسته می‌شود.",
  "",
  "🎟 سهمیه ماهانه است. سؤال ردشده یا تکراری نیم امتیاز حساب می‌شود.",
  "📂 سیر هر سؤال در «سؤال‌های من» است.",
  "پاسخ‌ها آموزشی است و مشاوره‌ی حقوقی نیست.",
].join("\n");

const MAX_PARTS = 10;

type Part = { kind: "text" | "photo" | "voice"; text: string | null; file_id: string | null };
type Draft = {
  step: "type" | "course" | "question" | "opinion" | "publish" | "preview" | "info" | "follow";
  qid?: number;
  type?: "lesson" | "study";
  course?: string;
  parts: Part[];
  opinion?: Part | null;
  publish?: number;
};

const STATUS: Record<string, string> = {
  pending: "🟡 در انتظار پاسخ",
  held: "⏸ تعلیق",
  need_info: "❓ منتظر توضیح تو",
  answered: "🟢 پاسخ داده شد",
  rejected: "🔴 رد شد",
  closed: "⚪️ بسته",
};

const monthKey = (ms: number) =>
  new Intl.DateTimeFormat("en-US-u-ca-persian", {
    year: "numeric", month: "numeric", timeZone: "Asia/Tehran",
  }).format(ms);

export function student(db: any, onSubmit: (qid: number) => Promise<void>, onChange: (qid: number) => Promise<void>) {
  const c = new Composer<Context>();

  const getUser = (id: number) =>
    db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();

  const setDraft = (id: number, d: Draft | null) =>
    db.prepare("UPDATE users SET state = ? WHERE id = ?")
      .bind(d ? JSON.stringify(d) : null, id).run();

  const getDraft = async (id: number): Promise<Draft | null> => {
    const u = await getUser(id);
    return u?.state ? JSON.parse(u.state) : null;
  };

  // سؤال ردشده نیم امتیاز حساب می‌شود
  const used = async (id: number) => {
    const { results } = await db
      .prepare(
        "SELECT q.status, q.created_at, s.value AS dup FROM questions q " +
        "LEFT JOIN settings s ON s.key = 'dup:' || q.id WHERE q.user_id = ? AND q.created_at > ?")
      .bind(id, Date.now() - 32 * 86400000).all();
    const now = monthKey(Date.now());
    return results
      .filter((q: any) => monthKey(q.created_at) === now)
      .reduce((s: number, q: any) => s + (q.status === "rejected" || q.dup ? 0.5 : 1), 0);
  };

  const setting = async (key: string): Promise<string | null> =>
    (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first())?.value ?? null;
  // سقف کلی به‌علاوه‌ی سهمیه‌ی اضافه‌ی همین کاربر
  const limitOf = async (id: number) =>
    Math.max(0, Number((await setting("limit")) ?? 10) + Number((await setting(`bonus:${id}`)) ?? 0));

  const askJoin = (ctx: Context, link: string) =>
    ctx.reply("برای ثبت سؤال، اول عضو کانال انجمن شو و بعد «عضو شدم» را بزن.", {
      reply_markup: new InlineKeyboard().url("📢 عضویت در کانال", link).row().text("✅ عضو شدم", "joined"),
    });

  // ثبت کاربر و بررسی بلاک
  c.use(async (ctx, next) => {
    const u = ctx.from;
    if (!u) return;
    await db.prepare(
      "INSERT INTO users (id, username, name, created_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET username = excluded.username, name = excluded.name"
    ).bind(u.id, u.username ?? null, u.first_name, Date.now()).run();
    if ((await getUser(u.id)).blocked) {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery();
      return;
    }
    await next();
  });

  // بررسی‌های پیش از پرسش؛ اگر مجاز نباشد خودش پیام می‌دهد
  const canAsk = async (ctx: Context) => {
    const id = ctx.from!.id;
    const off = await setting("bot_off");
    if (off) return void (await ctx.reply(off));
    if ((await used(id)) + 1 > (await limitOf(id))) return void (await ctx.reply("سهمیه‌ی این ماه تمام شده است."));
    const link = await mustJoin(db, ctx.api, id);
    if (link) return void (await askJoin(ctx, link));
    return true;
  };
  const askType = async (ctx: Context) => {
    await setDraft(ctx.from!.id, { step: "type", parts: [] });
    await ctx.reply("نوع پرسش را انتخاب کن:", { reply_markup: typeKb() });
  };
  const startAsk = async (ctx: Context) => {
    if (!(await getUser(ctx.from!.id)).term)
      return ctx.reply("اول ترمت را انتخاب کن:", { reply_markup: termKb() });
    await setDraft(ctx.from!.id, null);
    if (!(await canAsk(ctx))) return;
    const channel = await setting("pub_channel");
    if (!channel) return askType(ctx);
    await ctx.reply("🔎 اول کانال پاسخ‌ها را بگرد، شاید جواب سؤالت آنجا باشد. جست‌وجو با هشتگ درس یا کلمه‌ی کلیدی.", {
      reply_markup: new InlineKeyboard()
        .url("📚 کانال پاسخ‌ها", `https://t.me/${channel.slice(1)}`).row()
        .text("نبود، می‌پرسم ➡️", "goask"),
    });
  };

  c.callbackQuery("goask", async (ctx) => {
    await ctx.answerCallbackQuery();
    if (await canAsk(ctx)) await askType(ctx);
  });

  c.command("help", async (ctx) => {
    await setDraft(ctx.from!.id, null);
    await ctx.reply(HELP, { reply_markup: mainMenu });
  });

  c.command("start", async (ctx) => {
    await setDraft(ctx.from!.id, null);
    await ctx.reply(
      "سلام! به دادپرس خوش آمدی ⚖️\n\nسؤال‌ها و آیدی تلگرام شما برای پیگیری ذخیره می‌شود.\n\n📖 آموزش کامل ربات: /help",
      { reply_markup: mainMenu },
    );
    if (!(await getUser(ctx.from!.id)).term)
      await ctx.reply("ترم چندی؟", { reply_markup: termKb() });
    else if (ctx.match === "ask") await startAsk(ctx);
  });

  c.callbackQuery(/^term:([1-8])$/, async (ctx) => {
    await db.prepare("UPDATE users SET term = ? WHERE id = ?")
      .bind(Number(ctx.match![1]), ctx.from.id).run();
    await ctx.answerCallbackQuery();
    await ctx.editMessageText("ثبت شد ✅ از منوی پایین استفاده کن.");
  });

  c.hears(MENU.ask, startAsk);

  c.hears(MENU.mine, async (ctx) => {
    await setDraft(ctx.from!.id, null);
    const { results } = await db.prepare(
      "SELECT id, course, status FROM questions WHERE user_id = ? ORDER BY id DESC LIMIT 10"
    ).bind(ctx.from!.id).all();
    const kb = new InlineKeyboard();
    results.forEach((q: any) => kb.text(`🧵 سیر Q-${q.id + 1000}`, `myhist:${q.id}`).row());
    await ctx.reply(
      results.length
        ? results.map((q: any) => `Q-${q.id + 1000} | ${q.course} | ${STATUS[q.status]}`).join("\n")
        : "هنوز سؤالی نفرستاده‌ای.",
      { reply_markup: kb },
    );
  });

  c.hears(MENU.quota, async (ctx) => {
    await setDraft(ctx.from!.id, null);
    const limit = await limitOf(ctx.from!.id);
    const left = Math.max(0, limit - (await used(ctx.from!.id)));
    await ctx.reply(`سهمیه‌ی باقی‌مانده‌ی این ماه: ${left} از ${limit}`);
  });

  c.hears(MENU.help, async (ctx) => {
    await setDraft(ctx.from!.id, null);
    await ctx.reply(HELP);
  });

  c.callbackQuery(/^myhist:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const q = await db.prepare("SELECT id, status FROM questions WHERE id = ? AND user_id = ?")
      .bind(Number(ctx.match![1]), ctx.from.id).first();
    if (!q) return;
    for (const page of await historyPages(db, q.id, STATUS[q.status]))
      await ctx.reply(page, { parse_mode: "HTML" });
  });

  c.callbackQuery("joined", async (ctx) => {
    if (await mustJoin(db, ctx.api, ctx.from.id))
      return ctx.answerCallbackQuery({ text: "هنوز عضو کانال نیستی.", show_alert: true });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText("عضویت تأیید شد ✅ حالا «❓ پرسش جدید» را بزن.");
  });

  c.callbackQuery("cancel", async (ctx) => {
    await setDraft(ctx.from.id, null);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText("لغو شد.");
  });

  c.callbackQuery("edit", async (ctx) => {
    await setDraft(ctx.from.id, { step: "type", parts: [] });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText("از اول شروع می‌کنیم. نوع پرسش؟", { reply_markup: typeKb() });
  });

  // دکمه‌ی پیام‌های قدیمی نباید مرحله را به هم بزند
  const expect = async (ctx: Context, step: Draft["step"]) => {
    const d = await getDraft(ctx.from!.id);
    if (d?.step === step) {
      await ctx.answerCallbackQuery();
      return d;
    }
    await ctx.answerCallbackQuery("این دکمه دیگر فعال نیست.");
    return null;
  };

  c.callbackQuery(/^type:(lesson|study)$/, async (ctx) => {
    const d = await expect(ctx, "type");
    if (!d) return;
    d.type = ctx.match![1] as "lesson" | "study";
    d.step = "course";
    await setDraft(ctx.from.id, d);
    await ctx.editMessageText("درس را انتخاب کن:", { reply_markup: courseKb() });
  });

  c.callbackQuery(/^course:(\d+)$/, async (ctx) => {
    const d = await expect(ctx, "course");
    const course = COURSES[Number(ctx.match![1])];
    if (!d || !course) return;
    d.course = course;
    d.step = "question";
    await setDraft(ctx.from.id, d);
    await ctx.editMessageText(
      "سؤالت را بفرست (متن، عکس یا ویس). می‌توانی چند پیام بفرستی و در آخر «تمام شد» را بزنی.",
      { reply_markup: doneKb() },
    );
  });

  c.callbackQuery("done", async (ctx) => {
    const d = await expect(ctx, "question");
    if (!d) return;
    if (!d.parts.length) return ctx.reply("هنوز سؤالی نفرستاده‌ای.");
    d.step = "opinion";
    await setDraft(ctx.from.id, d);
    await ctx.reply("نظر یا جواب خودت چیست؟ در یک پیام بفرست.", { reply_markup: opinionKb() });
  });

  const askPublish = (ctx: Context) =>
    ctx.reply("اجازه می‌دهی سؤال و پاسخ، بدون نام تو، در کانال منتشر شود؟", {
      reply_markup: publishKb(),
    });

  c.callbackQuery("noop", async (ctx) => {
    const d = await expect(ctx, "opinion");
    if (!d) return;
    d.opinion = null;
    d.step = "publish";
    await setDraft(ctx.from.id, d);
    await askPublish(ctx);
  });

  c.callbackQuery(/^pub:([01])$/, async (ctx) => {
    const d = await expect(ctx, "publish");
    if (!d) return;
    d.publish = Number(ctx.match![1]);
    d.step = "preview";
    await setDraft(ctx.from.id, d);
    const text = d.parts.map((p) => p.text).filter(Boolean).join("\n");
    const files = d.parts.filter((p) => p.file_id).length;
    await ctx.editMessageText(
      (`پیش‌نمایش\n\nدرس: ${d.course}\nسؤال: ${text || "—"}`).slice(0, 3500) +
      `\nپیوست: ${files}\nنظر خودت: ${d.opinion ? (d.opinion.text ?? "پیوست") : "نظری ندارم"}`.slice(0, 500) +
      `\nانتشار: ${d.publish ? "بله" : "خیر"}`,
      { reply_markup: previewKb() },
    );
  });

  c.callbackQuery("send", async (ctx) => {
    const d = await expect(ctx, "preview");
    if (!d) return;
    const id = ctx.from.id;
    // جلوگیری از ثبت دوباره با دو بار زدن دکمه
    const claim = await db.prepare(
      "UPDATE users SET state = NULL WHERE id = ? AND state IS NOT NULL"
    ).bind(id).run();
    if (!claim.meta.changes) return;
    const off = await setting("bot_off");
    if (off) return ctx.editMessageText(off);
    if ((await used(id)) + 1 > (await limitOf(id))) return ctx.editMessageText("سهمیه‌ی این ماه تمام شده است.");

    const now = Date.now();
    const q = await db.prepare(
      "INSERT INTO questions (user_id, type, course, status, publish, deadline, created_at) " +
      "VALUES (?, ?, ?, 'pending', ?, ?, ?) RETURNING id"
    ).bind(id, d.type, d.course, d.publish, now + 12 * 3600000, now).first();

    const rows: [string, Part][] = d.parts.map((p) => [p.kind, p]);
    if (d.opinion) rows.push([`opinion:${d.opinion.kind}`, d.opinion]);
    await db.batch(rows.map(([kind, p]) =>
      db.prepare(
        "INSERT INTO messages (question_id, sender_id, kind, text, file_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(q.id, id, kind, p.text, p.file_id, now),
    ));
    await ctx.editMessageText(`✅ سؤالت ثبت شد.\nکد پیگیری: Q-${q.id + 1000}`);
    await onSubmit(q.id);
  });

  c.callbackQuery(/^info:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const qid = Number(ctx.match![1]);
    const q = await db.prepare(
      "SELECT id FROM questions WHERE id = ? AND user_id = ? AND status = 'need_info'"
    ).bind(qid, ctx.from.id).first();
    if (!q) return;
    await setDraft(ctx.from.id, { step: "info", qid, parts: [] });
    await ctx.reply("توضیحت را در یک پیام بفرست (متن، عکس یا ویس).");
  });

  c.callbackQuery(/^(ok|more):(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![2]);
    const q = await db.prepare(
      "SELECT id FROM questions WHERE id = ? AND user_id = ? AND status = 'answered'"
    ).bind(qid, ctx.from.id).first();
    if (!q) return ctx.answerCallbackQuery("این تیکت بسته شده است.");
    await ctx.answerCallbackQuery();
    if (ctx.match![1] === "ok") {
      await db.prepare("UPDATE questions SET status = 'closed' WHERE id = ?").bind(qid).run();
      await logEvent(db, qid, "پرسشگر جوابش را گرفت و تیکت بسته شد");
      await onChange(qid);
      await offerPublish(db, ctx.api, qid);
      return ctx.reply("خوشحالیم که کمک کرد ✅ تیکت بسته شد.");
    }
    await setDraft(ctx.from.id, { step: "follow", qid, parts: [] });
    await ctx.reply("سؤال تکمیلی‌ات را در یک پیام بفرست (متن، عکس یا ویس).");
  });

  c.on(["message:text", "message:photo", "message:voice"], async (ctx) => {
    const id = ctx.from.id;
    const m = ctx.message;
    const part: Part = m.photo
      ? { kind: "photo", text: m.caption ?? null, file_id: m.photo[m.photo.length - 1].file_id }
      : m.voice
        ? { kind: "voice", text: m.caption ?? null, file_id: m.voice.file_id }
        : { kind: "text", text: m.text!, file_id: null };

    const d = await getDraft(id);
    if (d?.step === "question") {
      // افزودن اتمی، تا عکس‌های آلبومی همدیگر را پاک نکنند
      const r = await db.prepare(
        "UPDATE users SET state = json_insert(state, '$.parts[#]', json(?)) " +
        "WHERE id = ? AND json_extract(state, '$.step') = 'question' " +
        "AND json_array_length(state, '$.parts') < ?"
      ).bind(JSON.stringify(part), id, MAX_PARTS).run();
      await ctx.reply(
        r.meta.changes ? "دریافت شد. اگر چیز دیگری نداری:" : `حداکثر ${MAX_PARTS} پیام.`,
        { reply_markup: doneKb() },
      );
    } else if (d?.step === "info" || d?.step === "follow") {
      await setDraft(id, null);
      const now = Date.now();
      const r = await db.prepare(
        "UPDATE questions SET status = 'pending', deadline = ?, closed_at = NULL WHERE id = ? AND status = ?"
      ).bind(now + 12 * 3600000, d.qid, d.step === "info" ? "need_info" : "answered").run();
      if (!r.meta.changes) return ctx.reply("این تیکت بسته شده است.");
      await db.prepare(
        "INSERT INTO messages (question_id, sender_id, kind, text, file_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(d.qid, id, part.kind, part.text, part.file_id, now).run();
      await ctx.reply("برای شورا فرستاده شد ✅");
      // کارت تازه با توضیح جدید
      await onSubmit(d.qid!);
    } else if (d?.step === "opinion") {
      d.opinion = part;
      d.step = "publish";
      await setDraft(id, d);
      await askPublish(ctx);
    } else {
      await ctx.reply("از دکمه‌ها استفاده کن.", { reply_markup: mainMenu });
    }
  });

  return c;
}
