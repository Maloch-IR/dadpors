import { Api, Composer, Context, InlineKeyboard } from "grammy";
import { COURSES } from "./keyboards";
import { historyPages, logEvent } from "./history";
import { permsOf, removeMember, dropRole, Perm } from "./roles";
import { publish, preview, getPost, getDraft, saveDraft } from "./channel";

export const HOUR = 3600000;
export const code = (id: number) => `Q-${id + 1000}`;

const REASONS = [
  "سؤال بیش از حد آسان است.",
  "سؤال خارج از حیطه‌ی حقوق است.",
  "سؤال نامفهوم است.",
  "سؤال تکراری است.",
  "تحقیق کلاسی است.",
  "مربوط به پرونده‌ی واقعی است.",
];

export const STATUS: Record<string, string> = {
  pending: "🟡 در انتظار پاسخ",
  held: "⏸ تعلیق",
  need_info: "❓ منتظر توضیح پرسشگر",
  answered: "🟢 پاسخ داده شد",
  rejected: "🔴 رد شد",
  closed: "⚪️ بسته",
};

export const getSetting = async (db: any, key: string): Promise<string | null> =>
  (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first())?.value ?? null;
export const setSetting = (db: any, key: string, value: string) =>
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(key, value).run();
const delSetting = (db: any, key: string) =>
  db.prepare("DELETE FROM settings WHERE key = ?").bind(key).run();

export const getQ = (db: any, id: number) =>
  db.prepare("SELECT q.*, u.term FROM questions q JOIN users u ON u.id = q.user_id WHERE q.id = ?")
    .bind(id).first();

export const cardKb = (q: any) => {
  if (q.status === "pending")
    return new InlineKeyboard()
      .text("✅ ثبت پاسخ نهایی", `c:ans:${q.id}`).row()
      .text("⏸ تعلیق", `c:hold:${q.id}`).text("❓ توضیح بیشتر", `c:info:${q.id}`).row()
      .text("♻️ تکراری", `c:dup:${q.id}`).text("🚫 رد", `c:rej:${q.id}`).row()
      .text("🧵 سیر پرسش", `c:hist:${q.id}`).text("⛔ بلاک", `c:block:${q.id}`);
  if (q.status === "held")
    return new InlineKeyboard()
      .text("✅ ثبت پاسخ نهایی", `c:ans:${q.id}`).row()
      .text("🤷 جواب پیدا نشد", `c:nf:${q.id}`).row()
      .text("🧵 سیر پرسش", `c:hist:${q.id}`);
  return new InlineKeyboard().text("🧵 سیر پرسش", `c:hist:${q.id}`);
};

const cardText = async (db: any, q: any) => {
  const { results } = await db
    .prepare("SELECT kind, text FROM messages WHERE question_id = ? ORDER BY id")
    .bind(q.id).all();
  const join = (f: (k: string) => boolean) =>
    results.filter((m: any) => f(m.kind) && m.text).map((m: any) => m.text).join("\n");
  const question = join((k) => ["text", "photo", "voice"].includes(k));
  const opinion = join((k) => k.startsWith("opinion"));
  const hasOpinion = results.some((m: any) => m.kind.startsWith("opinion"));
  return [
    `📌 سؤال ${code(q.id)}`,
    `📚 ${q.course} | ترم ${q.term} | ${q.type === "study" ? "شیوه‌ی مطالعه" : "سؤال درسی"}`,
    "",
    `سؤال:\n${question.slice(-2500) || "(پیوست)"}`,
    "",
    `نظر پرسشگر:\n${opinion.slice(0, 900) || (hasOpinion ? "(پیوست)" : "نظری ندارم")}`,
    "",
    `وضعیت: ${STATUS[q.status]}`,
  ].join("\n");
};

export async function sendCard(db: any, api: Api, qid: number) {
  const group = await getSetting(db, "group_id");
  if (!group) return;
  const q = await getQ(db, qid);
  const card = await api.sendMessage(Number(group), await cardText(db, q), { reply_markup: cardKb(q) });
  await db.prepare("UPDATE questions SET card_msg_id = ? WHERE id = ?").bind(card.message_id, qid).run();
  const { results } = await db
    .prepare("SELECT kind, text, file_id FROM messages WHERE question_id = ? AND file_id IS NOT NULL ORDER BY id")
    .bind(qid).all();
  const extra = { reply_parameters: { message_id: card.message_id } };
  for (const m of results as any[]) {
    const caption = m.kind.startsWith("opinion") ? "نظر پرسشگر" : "پیوست سؤال";
    if (m.kind.endsWith("photo")) await api.sendPhoto(Number(group), m.file_id, { ...extra, caption });
    else await api.sendVoice(Number(group), m.file_id, { ...extra, caption });
  }
}

export async function refreshCard(db: any, api: Api, qid: number) {
  const q = await getQ(db, qid);
  const group = Number(await getSetting(db, "group_id"));
  if (!group || !q.card_msg_id) return;
  await api.editMessageText(group, q.card_msg_id, await cardText(db, q), { reply_markup: cardKb(q) })
    .catch(() => {});
}

// دکمه‌های زیر پاسخ برای پرسشگر
const askerKb = (qid: number) =>
  new InlineKeyboard().text("✅ جوابم را گرفتم", `ok:${qid}`).text("💬 سؤال تکمیلی", `more:${qid}`);

export function council(db: any, adminId: number) {
  const c = new Composer<Context>();
  const can = async (id: number | undefined, p: Perm) => (await permsOf(db, id, adminId)).includes(p);

  const refresh = (api: Api, qid: number) => refreshCard(db, api, qid);

  // تغییر وضعیت فقط اگر سؤال هنوز باز باشد (جلوگیری از دوبار اجرا)
  const move = async (qid: number, to: string, deadline: number | null = null) => {
    const r = await db.prepare(
      "UPDATE questions SET status = ?, deadline = ?, closed_at = ? " +
      "WHERE id = ? AND status IN ('pending','held')"
    ).bind(to, deadline, ["answered", "rejected", "closed"].includes(to) ? Date.now() : null, qid).run();
    return r.meta.changes > 0;
  };

  c.command("setgroup", async (ctx) => {
    if (!(await can(ctx.from?.id, "settings"))) return;
    await setSetting(db, "group_id", String(ctx.chat.id));
    await ctx.reply("این گروه به‌عنوان شورا ثبت شد ✅");
  });

  c.command(["setdeputy", "setbackup"], async (ctx) => {
    if (!(await can(ctx.from?.id, "council"))) return;
    const target = ctx.message?.reply_to_message?.from;
    if (!target || target.is_bot) return ctx.reply("این دستور را روی پیام همان عضو ریپلای کن.");
    const role = ctx.message!.text!.startsWith("/setdeputy") ? "deputy" : "backup";
    // یک نفر هم‌زمان قائم‌مقام و جانشین نباشد
    const other = role === "deputy" ? "backup" : "deputy";
    if ((await getSetting(db, other)) === String(target.id)) await delSetting(db, other);
    await db.prepare("INSERT OR IGNORE INTO council (user_id, role) VALUES (?, ?)").bind(target.id, target.first_name).run();
    await setSetting(db, role, String(target.id));
    await ctx.reply(`${target.first_name} ${role === "deputy" ? "قائم‌مقام" : "جانشین"} شد ✅`);
  });

  c.command(["removedeputy", "removebackup"], async (ctx) => {
    if (!(await can(ctx.from?.id, "council"))) return;
    const role = ctx.message!.text!.startsWith("/removedeputy") ? "deputy" : "backup";
    const id = await getSetting(db, role);
    if (!id) return ctx.reply("کسی این سمت را ندارد.");
    const note = await dropRole(db, Number(id));
    await ctx.reply(`سمت ${role === "deputy" ? "قائم‌مقام" : "جانشین"} برداشته شد. ${note}`);
  });

  c.command(["addmember", "delmember"], async (ctx) => {
    if (!(await can(ctx.from?.id, "council"))) return;
    const t = ctx.message?.reply_to_message?.from;
    if (!t || t.is_bot) return ctx.reply("این دستور را روی پیام همان عضو ریپلای کن.");
    if (ctx.message!.text!.startsWith("/addmember")) {
      await db.prepare("INSERT OR REPLACE INTO council (user_id, role) VALUES (?, ?)").bind(t.id, t.first_name).run();
      await ctx.reply(`${t.first_name} عضو شورا شد ✅`);
    } else {
      const note = await removeMember(db, t.id);
      await ctx.reply(`${t.first_name} از شورا حذف شد. ${note}`);
    }
  });

  // سیر پرسش: همه‌ی اعضای شورا می‌توانند ببینند
  c.callbackQuery(/^c:(hist|files):(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![2]);
    const member = await db.prepare("SELECT user_id FROM council WHERE user_id = ?").bind(ctx.from.id).first();
    const roles = [await getSetting(db, "deputy"), await getSetting(db, "backup")];
    if (String(ctx.chat?.id) !== (await getSetting(db, "group_id")) || (!member && !roles.includes(String(ctx.from.id))))
      return ctx.answerCallbackQuery({ text: "فقط اعضای شورا.", show_alert: true });
    await ctx.answerCallbackQuery();
    const q = await getQ(db, qid);
    const extra = { reply_parameters: { message_id: q.card_msg_id, allow_sending_without_reply: true } };
    const { results } = await db.prepare(
      "SELECT kind, file_id FROM messages WHERE question_id = ? AND file_id IS NOT NULL ORDER BY id"
    ).bind(qid).all();
    if (ctx.match![1] === "files") {
      for (const m of results as any[]) {
        if (m.kind.endsWith("photo")) await ctx.api.sendPhoto(ctx.chat!.id, m.file_id, extra);
        else await ctx.api.sendVoice(ctx.chat!.id, m.file_id, extra);
      }
      return;
    }
    const pages = await historyPages(db, qid, STATUS[q.status]);
    for (let i = 0; i < pages.length; i++) {
      const last = i === pages.length - 1;
      await ctx.api.sendMessage(ctx.chat!.id, pages[i], {
        ...extra,
        parse_mode: "HTML",
        reply_markup: last && results.length
          ? new InlineKeyboard().text("📎 دیدن پیوست‌ها", `c:files:${qid}`) : undefined,
      });
    }
  });

  // دکمه‌ها فقط در گروه شورا و فقط برای قائم‌مقام یا جانشین
  c.callbackQuery(/^c:/, async (ctx, next) => {
    const allowed = [await getSetting(db, "deputy"), await getSetting(db, "backup")];
    const inGroup = String(ctx.chat?.id) === (await getSetting(db, "group_id"));
    if (!inGroup || !allowed.includes(String(ctx.from.id)))
      return ctx.answerCallbackQuery({ text: "فقط قائم‌مقام می‌تواند از این دکمه استفاده کند.", show_alert: true });
    await next();
  });

  const prompt = async (ctx: Context, action: string, qid: number, text: string) => {
    const name = ctx.from!.first_name;
    const m = await ctx.reply(`${name}، ${text}\n(روی همین پیام ریپلای کن)`, {
      entities: [{ type: "text_mention", offset: 0, length: name.length, user: ctx.from! }],
      reply_markup: { force_reply: true, selective: true },
    });
    await setSetting(db, `prompt:${m.message_id}`, JSON.stringify({ action, qid }));
  };

  c.callbackQuery(/^c:(ans|info):(\d+)$/, async (ctx) => {
    const [, action, id] = ctx.match as RegExpMatchArray;
    await ctx.answerCallbackQuery();
    await prompt(ctx, action, Number(id), action === "ans"
      ? `پاسخ نهایی ${code(Number(id))} را در یک پیام بفرست (متن، عکس یا ویس).`
      : `چه چیزی در ${code(Number(id))} مبهم است؟`);
  });

  c.callbackQuery(/^c:hold:(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![1]);
    await ctx.answerCallbackQuery();
    const q = await getQ(db, qid);
    if (q.status !== "pending" || !(await move(qid, "held", Date.now() + 48 * HOUR))) return;
    await logEvent(db, qid, "تعلیق ۴۸ ساعته");
    await ctx.api.sendMessage(q.user_id,
      `⏸ سؤال ${code(qid)} به دلیل وجود اختلاف نظر، از استادان پرسیده می‌شود و پاسخ آن حداقل ۴۸ ساعت زمان می‌برد.`);
    await refresh(ctx.api, qid);
  });

  c.callbackQuery(/^c:nf:(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![1]);
    await ctx.answerCallbackQuery();
    if (!(await move(qid, "closed"))) return;
    await logEvent(db, qid, "جواب پیدا نشد و تیکت بسته شد");
    await ctx.api.sendMessage((await getQ(db, qid)).user_id, `سؤال ${code(qid)}: متأسفانه جواب پیدا نشد.`);
    await refresh(ctx.api, qid);
  });

  c.callbackQuery(/^c:rej:(\d+)$/, async (ctx) => {
    const id = ctx.match![1];
    const kb = new InlineKeyboard();
    REASONS.forEach((r, i) => kb.text(r, `c:why:${id}:${i}`).row());
    kb.text("✍️ دلیل دلخواه", `c:custom:${id}`).row()
      .text("🔁 تغییر درس", `c:courses:${id}`).text("↩️ بازگشت", `c:back:${id}`);
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: kb });
  });

  const reject = async (api: Api, qid: number, reason: string) => {
    if (!(await move(qid, "rejected"))) return;
    await logEvent(db, qid, `رد شد: ${reason}`);
    await api.sendMessage((await getQ(db, qid)).user_id,
      `🔴 سؤال ${code(qid)} رد شد.\nدلیل: ${reason}\nنیم امتیاز به سهمیه‌ات برگشت.`);
    await refresh(api, qid);
  };

  c.callbackQuery(/^c:why:(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await reject(ctx.api, Number(ctx.match![1]), REASONS[Number(ctx.match![2])]);
  });

  c.callbackQuery(/^c:custom:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await prompt(ctx, "reject", Number(ctx.match![1]), "دلیل رد را بنویس.");
  });

  c.callbackQuery(/^c:courses:(\d+)$/, async (ctx) => {
    const id = ctx.match![1];
    const kb = new InlineKeyboard();
    COURSES.forEach((name, i) => {
      kb.text(name, `c:setc:${id}:${i}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row().text("↩️ بازگشت", `c:back:${id}`);
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: kb });
  });

  c.callbackQuery(/^c:setc:(\d+):(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![1]);
    await db.prepare("UPDATE questions SET course = ? WHERE id = ?")
      .bind(COURSES[Number(ctx.match![2])], qid).run();
    await logEvent(db, qid, `درس تغییر کرد: ${COURSES[Number(ctx.match![2])]}`);
    await ctx.answerCallbackQuery("درس عوض شد.");
    await refresh(ctx.api, qid);
  });

  c.callbackQuery(/^c:back:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await refresh(ctx.api, Number(ctx.match![1]));
  });

  c.callbackQuery(/^c:block:(\d+)$/, async (ctx) => {
    const id = ctx.match![1];
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard()
        .text("⛔ بله، بلاک شود", `c:blockok:${id}`).text("↩️ بازگشت", `c:back:${id}`),
    });
  });

  c.callbackQuery(/^c:blockok:(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![1]);
    await ctx.answerCallbackQuery();
    const q = await getQ(db, qid);
    await db.prepare("UPDATE users SET blocked = 1, state = NULL WHERE id = ?").bind(q.user_id).run();
    if (await move(qid, "rejected")) await logEvent(db, qid, "رد و مسدود شد");
    await refresh(ctx.api, qid);
  });

  c.callbackQuery(/^c:send:(\d+):(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![1]);
    const msgId = Number(ctx.match![2]);
    const raw = await getSetting(db, `answer:${msgId}`);
    await ctx.answerCallbackQuery();
    if (!raw) return;
    const a = JSON.parse(raw);
    const q = await getQ(db, qid);
    if (!(await move(qid, "answered"))) return ctx.editMessageText("این سؤال دیگر باز نیست.");
    try {
      await ctx.api.sendMessage(q.user_id,
        `🟢 پاسخ سؤال ${code(qid)}`);
      await ctx.api.copyMessage(q.user_id, ctx.chat!.id, msgId, { reply_markup: askerKb(qid) });
    } catch (e) {
      // اگر ارسال نشد، سؤال دوباره باز شود
      await db.prepare("UPDATE questions SET status = ?, closed_at = NULL WHERE id = ?").bind(q.status, qid).run();
      return ctx.reply("ارسال ناموفق بود. شاید پرسشگر ربات را بسته باشد.");
    }
    await db.prepare(
      "INSERT INTO messages (question_id, sender_id, kind, text, file_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(qid, a.from, `answer:${a.kind}`, a.text, a.file_id, Date.now()).run();
    await delSetting(db, `answer:${msgId}`);
    await ctx.editMessageText(`📤 پاسخ ${code(qid)} ارسال شد.`);
    await refresh(ctx.api, qid);
  });

  c.callbackQuery(/^c:dup:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await prompt(ctx, "dup", Number(ctx.match![1]), "کد سؤال قبلی را بنویس (مثلاً Q-1005).");
  });

  const answersOf = async (qid: number) =>
    (await db.prepare("SELECT kind, text, file_id FROM messages WHERE question_id = ? AND kind LIKE 'answer:%' ORDER BY id")
      .bind(qid).all()).results as any[];

  const sendAnswers = async (api: Api, chat: number, list: any[]) => {
    for (const m of list) {
      if (!m.file_id) await api.sendMessage(chat, m.text);
      else if (m.kind.endsWith("photo")) await api.sendPhoto(chat, m.file_id, { caption: m.text ?? undefined });
      else await api.sendVoice(chat, m.file_id, { caption: m.text ?? undefined });
    }
  };

  c.callbackQuery(/^c:dupok:(\d+):(\d+)$/, async (ctx) => {
    const qid = Number(ctx.match![1]);
    const old = Number(ctx.match![2]);
    const post = await getPost(db, old);
    const list = post
      ? [{ kind: "answer:text", text: `پاسخ در کانال: ${post.link}`, file_id: null }]
      : await answersOf(old);
    await ctx.answerCallbackQuery();
    const q = await getQ(db, qid);
    if (!(await move(qid, "answered"))) return ctx.editMessageText("این سؤال دیگر باز نیست.");
    await setSetting(db, `dup:${qid}`, String(old)); // نیم امتیاز
    await logEvent(db, qid, `تکراری؛ مشابه ${code(old)}`);
    await ctx.api.sendMessage(q.user_id, `🟢 پاسخ سؤال ${code(qid)} (مشابه آن قبلاً پرسیده شده)`);
    await sendAnswers(ctx.api, q.user_id, list);
    await ctx.api.sendMessage(q.user_id, "اگر سؤال دیگری داری، از دکمه‌ها استفاده کن.", { reply_markup: askerKb(qid) });
    await db.batch(list.map((m) =>
      db.prepare("INSERT INTO messages (question_id, sender_id, kind, text, file_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(qid, ctx.from.id, m.kind, m.text, m.file_id, Date.now())));
    await ctx.editMessageText(`📤 پاسخ قبلی برای ${code(qid)} ارسال شد.`);
    await refresh(ctx.api, qid);
  });

  c.callbackQuery(/^c:pub:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const result = await publish(db, ctx.api, Number(ctx.match![1]), ctx.me.username!);
    // اگر متن ناقص بود، پیش‌نمایش و دکمه‌ها بمانند
    if (/منتشر شد|ویرایش شد/.test(result)) await ctx.editMessageText(result);
    else await ctx.reply(result);
  });

  c.callbackQuery(/^c:p([qas]):(\d+)$/, async (ctx) => {
    const [, field, id] = ctx.match as RegExpMatchArray;
    await ctx.answerCallbackQuery();
    const what = { q: "متن تازه‌ی پرسش", a: "متن تازه‌ی پاسخ", s: "منبع (برای حذف منبع، یک خط تیره - بفرست)" }[field as "q" | "a" | "s"];
    await prompt(ctx, `p${field}`, Number(id), `${what} برای ${code(Number(id))} را بنویس.`);
  });

  // اصلاح پست منتشرشده: /edit Q-1001
  c.command("edit", async (ctx) => {
    const allowed = [await getSetting(db, "deputy"), await getSetting(db, "backup")];
    if (String(ctx.chat.id) !== (await getSetting(db, "group_id")) || !allowed.includes(String(ctx.from?.id))) return;
    const qid = Number(ctx.match.replace(/\D/g, "")) - 1000;
    if (!(await getPost(db, qid))) return ctx.reply("پستی با این کد پیدا نشد. مثال: /edit Q-1001");
    await preview(db, ctx.api, qid);
  });

  c.callbackQuery("c:discard", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText("لغو شد.");
  });

  // ریپلای قائم‌مقام به درخواست ربات
  c.on(["message:text", "message:photo", "message:voice"], async (ctx) => {
    const replyTo = ctx.message.reply_to_message?.message_id;
    if (!replyTo) return;
    const raw = await getSetting(db, `prompt:${replyTo}`);
    if (!raw) return;
    const allowed = [await getSetting(db, "deputy"), await getSetting(db, "backup")];
    if (!allowed.includes(String(ctx.from.id))) return;
    const { action, qid } = JSON.parse(raw);
    const m = ctx.message;

    if (action === "ans") {
      const a = {
        from: ctx.from.id,
        kind: m.photo ? "photo" : m.voice ? "voice" : "text",
        text: m.text ?? m.caption ?? null,
        file_id: m.photo?.at(-1)?.file_id ?? m.voice?.file_id ?? null,
      };
      await setSetting(db, `answer:${m.message_id}`, JSON.stringify(a));
      await delSetting(db, `prompt:${replyTo}`);
      return ctx.reply(`این پیام به‌عنوان پاسخ ${code(qid)} ارسال شود؟`, {
        reply_parameters: { message_id: m.message_id },
        reply_markup: new InlineKeyboard()
          .text("📤 ارسال", `c:send:${qid}:${m.message_id}`).text("❌ انصراف", "c:discard"),
      });
    }

    if (!m.text) return ctx.reply("لطفاً متن بنویس.");
    await delSetting(db, `prompt:${replyTo}`);
    if (action === "reject") return reject(ctx.api, qid, m.text);
    if (action === "dup") {
      const old = Number(m.text.replace(/\D/g, "")) - 1000;
      const post = await getPost(db, old);
      const list = await answersOf(old);
      if (!post && !list.length) return ctx.reply("برای این کد پاسخی پیدا نشد. دوباره «تکراری» را بزن.");
      if (post) await ctx.reply(`پست مربوط: ${post.link}`);
      else await sendAnswers(ctx.api, ctx.chat.id, list);
      return ctx.reply(`همین پاسخ برای ${code(qid)} ارسال شود؟`, {
        reply_markup: new InlineKeyboard().text("📤 ارسال", `c:dupok:${qid}:${old}`).text("❌ انصراف", "c:discard"),
      });
    }

    if (action === "pq" || action === "pa" || action === "ps") {
      const d = await getDraft(db, qid);
      const value = m.text.trim();
      d[action === "pq" ? "q" : action === "pa" ? "a" : "source"] = action === "ps" && value === "-" ? "" : value;
      await saveDraft(db, qid, d);
      return preview(db, ctx.api, qid);
    }

    const q = await getQ(db, qid);
    const r = await db.prepare(
      "UPDATE questions SET status = 'need_info', deadline = ? WHERE id = ? AND status = 'pending'"
    ).bind(Date.now() + 48 * HOUR, qid).run();
    if (!r.meta.changes) return ctx.reply("این سؤال دیگر در انتظار پاسخ نیست.");
    await logEvent(db, qid, m.text, "clarify");
    await ctx.api.sendMessage(q.user_id, `❓ شورا درباره‌ی سؤال ${code(qid)} توضیح خواسته:\n\n${m.text}`, {
      reply_markup: new InlineKeyboard().text("✍️ ارسال توضیح", `info:${qid}`),
    });
    await refresh(ctx.api, qid);
    await ctx.reply("برای پرسشگر فرستاده شد ✅");
  });

  return c;
}
