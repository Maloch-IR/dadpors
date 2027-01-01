import { Api } from "grammy";
import { logEvent } from "./history";
import { offerPublish } from "./channel";
import { cardKb, refreshCard, getSetting, setSetting, code, HOUR } from "./council";

const REMIND_BEFORE = 3 * HOUR;
const CLOSE_AFTER = 48 * HOUR;

// پیام گروه با تگ همه‌ی اعضای شورا
async function tagCouncil(db: any, api: Api, group: number, text: string, replyTo: number, keyboard?: any) {
  const { results } = await db.prepare("SELECT user_id, role AS name FROM council").all();
  let body = text + "\n";
  const entities: any[] = [];
  for (const m of results as any[]) {
    entities.push({ type: "text_mention", offset: body.length, length: m.name.length, user: { id: m.user_id, is_bot: false, first_name: m.name } });
    body += m.name + " ";
  }
  await api.sendMessage(group, body, {
    entities,
    reply_markup: keyboard,
    reply_parameters: { message_id: replyTo, allow_sending_without_reply: true },
  });
}

// پیام همگانی: در هر اجرا ۲۰ نفر
async function broadcast(db: any, api: Api, adminId: number) {
  const raw = await getSetting(db, "cast");
  if (!raw) return;
  const job = JSON.parse(raw);
  const { results } = await db
    .prepare("SELECT id FROM users WHERE id > ? AND blocked = 0 ORDER BY id LIMIT 20")
    .bind(job.last).all();
  if (!results.length) {
    await setSetting(db, "cast", "");
    await api.sendMessage(job.from ?? adminId, `✉️ ارسال همگانی تمام شد. موفق: ${job.ok} | ناموفق: ${job.fail}`);
    return;
  }
  for (const u of results as any[]) {
    await api.copyMessage(u.id, job.from ?? adminId, job.msg).then(() => job.ok++, () => job.fail++);
    job.last = u.id;
  }
  await setSetting(db, "cast", JSON.stringify(job));
}

export async function runCron(db: any, api: Api, adminId: number) {
  await broadcast(db, api, adminId);
  // کارهای زمان‌دار فقط هر ۱۵ دقیقه
  if (new Date().getUTCMinutes() % 15 !== 0) return;
  const group = Number(await getSetting(db, "group_id"));
  const now = Date.now();
  const list = async (sql: string, ...args: any[]) =>
    (await db.prepare(sql + " LIMIT 8").bind(...args).all()).results as any[];
  // خطای یک سؤال (مثلاً کاربری که ربات را بسته) بقیه را متوقف نکند
  const each = async (rows: any[], fn: (q: any) => Promise<unknown>) => {
    for (const q of rows) await fn(q).catch((e) => console.error(q.id, e));
  };

  // ۱) تعلیق خودکار پس از پایان مهلت
  await each(await list("SELECT * FROM questions WHERE status = 'pending' AND deadline <= ?", now), async (q) => {
    const r = await db.prepare("UPDATE questions SET status = 'held', deadline = ? WHERE id = ? AND status = 'pending'")
      .bind(now + 48 * HOUR, q.id).run();
    if (!r.meta.changes) return;
    await logEvent(db, q.id, "مهلت تمام شد و خودکار تعلیق شد");
    await refreshCard(db, api, q.id);
    await api.sendMessage(q.user_id, `⏸ پاسخ سؤال ${code(q.id)} بیشتر زمان می‌برد (حداقل ۴۸ ساعت).`);
    if (group) await tagCouncil(db, api, group, `⏸ ${code(q.id)} در مهلت پاسخ داده نشد و تعلیق شد.`, q.card_msg_id);
  });

  // ۲) هشدار پیش از پایان مهلت (برای هر مهلت فقط یک بار)
  if (group) {
    await each(await list(
      "SELECT q.* FROM questions q LEFT JOIN settings s ON s.key = 'reminded:' || q.id " +
      "WHERE q.status = 'pending' AND q.deadline > ? AND q.deadline <= ? " +
      "AND (s.value IS NULL OR s.value != CAST(q.deadline AS TEXT))", now, now + REMIND_BEFORE,
    ), async (q) => {
      const hours = Math.max(1, Math.ceil((q.deadline - now) / HOUR));
      await tagCouncil(db, api, group,
        `⏰ ${code(q.id)} هنوز پاسخ داده نشده! اگر تا حدود ${hours} ساعت دیگر پاسخ ندهید، خودکار تعلیق می‌شود.`,
        q.card_msg_id);
      await setSetting(db, `reminded:${q.id}`, String(q.deadline));
    });
  }

  // یادآوری هر ۱۲ ساعت در دوره‌ی تعلیق، تا وقتی پاسخ یا «جواب پیدا نشد» ثبت شود
  if (group) {
    const { results } = await db.prepare("SELECT * FROM questions WHERE status = 'held' ORDER BY deadline LIMIT 30").all();
    let sent = 0;
    await each(results as any[], async (q) => {
      const n = Math.floor((now - (q.deadline - 48 * HOUR)) / (12 * HOUR));
      const mark = `${q.deadline}:${n}`;
      if (n < 1 || sent >= 5 || (await getSetting(db, `holdrem:${q.id}`)) === mark) return;
      sent++;
      const left = Math.ceil((q.deadline - now) / HOUR);
      const note = left > 0 ? `حدود ${left} ساعت از مهلت مانده.` : "مهلت ۴۸ ساعته تمام شده!";
      await tagCouncil(db, api, group,
        `🔎 ${code(q.id)} هنوز در تعلیق است. ${note}\nاگر جواب پیدا شد، قائم‌مقام از دکمه‌ی زیر ارسالش کند.`,
        q.card_msg_id, cardKb(q));
      await setSetting(db, `holdrem:${q.id}`, mark);
    });
  }

  // ۳) بستن خودکار تیکت بدون واکنش پرسشگر
  await each(await list(
    "SELECT * FROM questions WHERE (status = 'answered' AND closed_at <= ?) OR (status = 'need_info' AND deadline <= ?)",
    now - CLOSE_AFTER, now,
  ), async (q) => {
    const r = await db.prepare("UPDATE questions SET status = 'closed', closed_at = ? WHERE id = ? AND status = ?")
      .bind(now, q.id, q.status).run();
    if (!r.meta.changes) return;
    await logEvent(db, q.id, "به دلیل بی‌پاسخ ماندن خودکار بسته شد");
    await refreshCard(db, api, q.id);
    await offerPublish(db, api, q.id);
    await api.sendMessage(q.user_id, `⚪️ تیکت ${code(q.id)} به دلیل ۴۸ ساعت بی‌پاسخ ماندن بسته شد.`);
  });
}
