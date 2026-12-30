import { Composer, Context, InlineKeyboard, InputFile } from "grammy";
import { MENU } from "./keyboards";
import { code, getSetting, setSetting } from "./council";

const PAGE = 8;
const home = () =>
  new InlineKeyboard()
    .text("📊 آمار", "a:stats").text("👥 کاربران", "a:users:0").row()
    .text("⛔ بلاک‌شده‌ها", "a:blocked:0").text("🎓 شورا", "a:council").row()
    .text("📚 سقف ماهانه", "a:ask:limit").text("✉️ پیام همگانی", "a:ask:cast").row()
    .text("💾 خروجی", "a:export").text("🔌 روشن / خاموش", "a:power").row()
    .text("📢 کانال و جوین اجباری", "a:channels");
const back = () => new InlineKeyboard().text("↩️ پنل", "a:home");

export function admin(db: any, adminId: number) {
  const c = new Composer<Context>();
  const only = c.filter((ctx) => ctx.from?.id === adminId);

  const all = async (sql: string, ...a: any[]) =>
    (await db.prepare(sql).bind(...a).all()).results as any[];
  const one = (sql: string, ...a: any[]) => db.prepare(sql).bind(...a).first();
  const wait = (v: string) => setSetting(db, "admin_wait", v);
  const show = async (ctx: Context, text: string, kb = back()) => {
    await ctx.editMessageText(text.slice(0, 4000), { reply_markup: kb }).catch(() => {});
  };

  only.command("admin", async (ctx) => {
    await wait("");
    await ctx.reply("پنل مدیر:", { reply_markup: home() });
  });

  only.callbackQuery(/^a:/, async (ctx, next) => {
    await ctx.answerCallbackQuery();
    await next();
  });

  only.callbackQuery("a:home", async (ctx) => {
    await wait("");
    await show(ctx, "پنل مدیر:", home());
  });

  only.callbackQuery("a:stats", async (ctx) => {
    const day = 86400000, now = Date.now();
    const n = async (sql: string, ...a: any[]) => (await one(sql, ...a)).n;
    const count = (ms: number) => n("SELECT COUNT(*) n FROM questions WHERE created_at > ?", now - ms);
    const status = await all("SELECT status, COUNT(*) n FROM questions GROUP BY status");
    const courses = await all("SELECT course, COUNT(*) n FROM questions GROUP BY course ORDER BY n DESC LIMIT 5");
    const avg = await n(
      "SELECT AVG(a.t - q.created_at) n FROM questions q JOIN " +
      "(SELECT question_id, MIN(created_at) t FROM messages WHERE kind LIKE 'answer:%' GROUP BY question_id) a " +
      "ON a.question_id = q.id");
    await show(ctx, [
      `کاربران: ${await n("SELECT COUNT(*) n FROM users")}`,
      `سؤال‌ها: امروز ${await count(day)} | هفته ${await count(7 * day)} | ماه ${await count(30 * day)}`,
      `دیرکرد (تعلیق‌شده): ${await n("SELECT COUNT(*) n FROM questions WHERE status = 'held'")}`,
      `میانگین زمان پاسخ: ${avg ? (avg / 3600000).toFixed(1) + " ساعت" : "—"}`,
      "", "وضعیت‌ها:", ...status.map((s) => `• ${s.status}: ${s.n}`),
      "", "درس‌های پرسؤال:", ...courses.map((s) => `• ${s.course}: ${s.n}`),
    ].join("\n"));
  });

  // فهرست کاربران و بلاک‌شده‌ها
  only.callbackQuery(/^a:(users|blocked):(\d+)$/, async (ctx) => {
    const [, kind, p] = ctx.match as RegExpMatchArray;
    const page = Number(p);
    const rows = await all(
      `SELECT id, name, term FROM users ${kind === "blocked" ? "WHERE blocked = 1" : ""} ` +
      "ORDER BY created_at DESC LIMIT ? OFFSET ?", PAGE + 1, page * PAGE);
    const kb = new InlineKeyboard();
    rows.slice(0, PAGE).forEach((u) => kb.text(`${u.name} | ترم ${u.term ?? "—"}`, `a:user:${u.id}`).row());
    if (page > 0) kb.text("⬅️ قبلی", `a:${kind}:${page - 1}`);
    if (rows.length > PAGE) kb.text("بعدی ➡️", `a:${kind}:${page + 1}`);
    kb.row().text("🔎 جست‌وجو", "a:ask:find").text("↩️ پنل", "a:home");
    await show(ctx, rows.length ? "یک کاربر را انتخاب کن:" : "کسی در این فهرست نیست.", kb);
  });

  const userView = async (id: number): Promise<[string, InlineKeyboard]> => {
    const u = await one("SELECT * FROM users WHERE id = ?", id);
    if (!u) return ["کاربر پیدا نشد.", back()];
    const qs = await all("SELECT id, course, status FROM questions WHERE user_id = ? ORDER BY id DESC LIMIT 10", id);
    const bonus = (await getSetting(db, `bonus:${id}`)) ?? "0";
    return [
      [
        `${u.name} ${u.username ? "@" + u.username : ""}`,
        `آیدی: ${u.id} | ترم ${u.term ?? "—"}`,
        `سهمیه‌ی اضافه‌ی هر ماه: ${bonus}`,
        u.blocked ? "⛔ بلاک است" : "✅ فعال",
        "", ...qs.map((q) => `${code(q.id)} | ${q.course} | ${q.status}`),
      ].join("\n"),
      new InlineKeyboard()
        .text(u.blocked ? "✅ رفع بلاک" : "⛔ بلاک", `a:block:${id}:${u.blocked ? 0 : 1}`).row()
        .text("➕ ۱ سهمیه", `a:bonus:${id}:1`).text("➖ ۱ سهمیه", `a:bonus:${id}:-1`).row()
        .text("↩️ پنل", "a:home"),
    ];
  };

  only.callbackQuery(/^a:user:(\d+)$/, async (ctx) => show(ctx, ...(await userView(Number(ctx.match![1])))));

  only.callbackQuery(/^a:block:(\d+):([01])$/, async (ctx) => {
    const id = Number(ctx.match![1]);
    await db.prepare("UPDATE users SET blocked = ?, state = NULL WHERE id = ?").bind(Number(ctx.match![2]), id).run();
    await show(ctx, ...(await userView(id)));
  });

  only.callbackQuery(/^a:bonus:(\d+):(-?1)$/, async (ctx) => {
    const id = Number(ctx.match![1]);
    const v = Number((await getSetting(db, `bonus:${id}`)) ?? 0) + Number(ctx.match![2]);
    await setSetting(db, `bonus:${id}`, String(v));
    await show(ctx, ...(await userView(id)));
  });

  const councilView = async (): Promise<[string, InlineKeyboard]> => {
    const deputy = await getSetting(db, "deputy");
    const backup = await getSetting(db, "backup");
    const kb = new InlineKeyboard();
    const lines = (await all("SELECT user_id, role AS name FROM council")).map((m) => {
      kb.text(`❌ حذف ${m.name}`, `a:del:${m.user_id}`).row();
      const role = String(m.user_id) === deputy ? " (قائم‌مقام)" : String(m.user_id) === backup ? " (جانشین)" : "";
      return `• ${m.name}${role}`;
    });
    kb.text("↩️ پنل", "a:home");
    return [[...lines, "", "افزودن و تعیین نقش: در گروه روی پیام عضو ریپلای کن:", "/addmember /setdeputy /setbackup"].join("\n"), kb];
  };
  only.callbackQuery("a:council", async (ctx) => show(ctx, ...(await councilView())));
  only.callbackQuery(/^a:del:(\d+)$/, async (ctx) => {
    const id = ctx.match![1];
    await db.prepare("DELETE FROM council WHERE user_id = ?").bind(Number(id)).run();
    await db.prepare("DELETE FROM settings WHERE key IN ('deputy','backup') AND value = ?").bind(id).run();
    await show(ctx, ...(await councilView()));
  });

  const channelView = async (): Promise<[string, InlineKeyboard]> => {
    const on = (await getSetting(db, "join_on")) === "1";
    return [
      [
        `کانال انتشار: ${(await getSetting(db, "pub_channel")) || "تنظیم نشده"}`,
        `کانال جوین اجباری: ${(await getSetting(db, "join_channel")) || "تنظیم نشده"}`,
        `جوین اجباری: ${on ? "روشن" : "خاموش"}`,
        `از سؤال شماره‌ی: ${(await getSetting(db, "join_from")) ?? "2"}`,
      ].join("\n"),
      new InlineKeyboard()
        .text("کانال انتشار", "a:ask:pubch").text("کانال جوین", "a:ask:joinch").row()
        .text(on ? "جوین: خاموش کن" : "جوین: روشن کن", "a:join").text("از سؤال چندم", "a:ask:joinfrom").row()
        .text("↩️ پنل", "a:home"),
    ];
  };
  only.callbackQuery("a:channels", async (ctx) => show(ctx, ...(await channelView())));
  only.callbackQuery("a:join", async (ctx) => {
    await setSetting(db, "join_on", (await getSetting(db, "join_on")) === "1" ? "0" : "1");
    await show(ctx, ...(await channelView()));
  });

  only.callbackQuery(/^a:ask:(limit|cast|find|off|pubch|joinch|joinfrom)$/, async (ctx) => {
    const what = ctx.match![1];
    await wait(what);
    const limit = (await getSetting(db, "limit")) ?? "10";
    await show(ctx, {
      limit: `سقف فعلی: ${limit}. عدد جدید را بفرست.`,
      cast: "پیامی را که باید برای همه برود بفرست (متن، عکس، فایل، ...).",
      find: "آیدی عددی یا یوزرنیم کاربر را بفرست.",
      pubch: "یوزرنیم کانال انتشار را بفرست (مثلاً @mychannel). ربات باید ادمین آن باشد.",
      joinch: "یوزرنیم کانال جوین اجباری را بفرست (مثلاً @mychannel). ربات باید ادمین آن باشد.",
      joinfrom: "از سؤال چندمِ هر کاربر عضویت اجباری شود؟ (۱ یعنی از اولین سؤال)",
      off: "متنی را که هنگام خاموشی به دانشجو نشان داده شود بفرست.",
    }[what]!);
  });

  only.callbackQuery("a:power", async (ctx) => {
    const off = await getSetting(db, "bot_off");
    const kb = off
      ? new InlineKeyboard().text("🟢 روشن کن", "a:on").text("↩️ پنل", "a:home")
      : new InlineKeyboard().text("🔴 خاموش کن", "a:ask:off").text("↩️ پنل", "a:home");
    await show(ctx, off ? "ربات خاموش است (پرسش جدید بسته است)." : "ربات روشن است.", kb);
  });
  only.callbackQuery("a:on", async (ctx) => {
    await setSetting(db, "bot_off", "");
    await show(ctx, "ربات روشن شد 🟢");
  });

  only.callbackQuery(/^a:cast:(\d+)$/, async (ctx) => {
    if (await getSetting(db, "cast")) return show(ctx, "یک پیام همگانی هنوز در حال ارسال است.");
    await setSetting(db, "cast", JSON.stringify({ msg: Number(ctx.match![1]), last: 0, ok: 0, fail: 0 }));
    await show(ctx, "ارسال شروع شد و در دسته‌های ۲۰ تایی انجام می‌شود. گزارش پایان را می‌فرستم.");
  });

  only.callbackQuery("a:export", async (ctx) => {
    const cell = (v: unknown) => {
      let s = v == null ? "" : String(v);
      if (/^[=+\-@]/.test(s)) s = "'" + s; // جلوگیری از اجرای فرمول در اکسل
      return `"${s.replace(/"/g, '""')}"`;
    };
    const send = async (name: string, sql: string) => {
      const rows = await all(sql);
      if (!rows.length) return;
      const csv = "\uFEFF" + [Object.keys(rows[0]).join(","), ...rows.map((r) => Object.values(r).map(cell).join(","))].join("\n");
      await ctx.replyWithDocument(new InputFile(new TextEncoder().encode(csv), name));
    };
    await send("users.csv", "SELECT id, username, name, term, blocked, created_at FROM users");
    await send("questions.csv", "SELECT * FROM questions");
    await send("messages.csv", "SELECT * FROM messages");
  });

  // پاسخ مدیر به درخواست‌های پنل
  only.on("message", async (ctx, next) => {
    const what = await getSetting(db, "admin_wait");
    const text = ctx.message.text?.trim();
    if (!what) return next();
    if (text && (text.startsWith("/") || (Object.values(MENU) as string[]).includes(text))) {
      await wait("");
      return next();
    }
    await wait("");
    if (what === "cast")
      return ctx.reply("این پیام برای همه ارسال شود؟", {
        reply_parameters: { message_id: ctx.message.message_id },
        reply_markup: new InlineKeyboard().text("📤 ارسال", `a:cast:${ctx.message.message_id}`).text("❌ انصراف", "a:home"),
      });
    if (!text) return ctx.reply("فقط متن. دوباره از پنل امتحان کن.", { reply_markup: back() });
    const num = () => Number(text.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))));
    if (what === "pubch" || what === "joinch") {
      if (!/^@\w{4,}$/.test(text)) return ctx.reply("یوزرنیم باید با @ شروع شود.", { reply_markup: back() });
      const m = await ctx.api.getChatMember(text, ctx.me.id).catch(() => null);
      if (m?.status !== "administrator")
        return ctx.reply("اول ربات را ادمین این کانال کن.", { reply_markup: back() });
      await setSetting(db, what === "pubch" ? "pub_channel" : "join_channel", text);
      return ctx.reply("کانال ثبت شد ✅", { reply_markup: back() });
    }
    if (what === "joinfrom") {
      const n = num();
      if (!Number.isInteger(n) || n < 1) return ctx.reply("عدد معتبر نیست.", { reply_markup: back() });
      await setSetting(db, "join_from", String(n));
      return ctx.reply("ثبت شد ✅", { reply_markup: back() });
    }
    if (what === "limit") {
      const n = num();
      if (!Number.isInteger(n) || n < 0 || n > 1000) return ctx.reply("عدد معتبر نیست.", { reply_markup: back() });
      await setSetting(db, "limit", String(n));
      return ctx.reply(`سقف ماهانه ${n} شد ✅`, { reply_markup: back() });
    }
    if (what === "off") {
      await setSetting(db, "bot_off", text);
      return ctx.reply("ربات برای پرسش جدید خاموش شد 🔴", { reply_markup: back() });
    }
    const u = await one("SELECT id FROM users WHERE id = ? OR lower(username) = lower(?)",
      Number(text) || 0, text.replace("@", ""));
    const [t, kb] = await userView(u?.id ?? 0);
    await ctx.reply(t, { reply_markup: kb });
  });

  return c;
}
