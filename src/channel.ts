import { Api, InlineKeyboard } from "grammy";
import { getSetting, code } from "./council";

// پس از بسته شدن تیکت، از قائم‌مقام اجازه‌ی انتشار گرفته می‌شود
export async function offerPublish(db: any, api: Api, qid: number) {
  const q = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(qid).first();
  const group = Number(await getSetting(db, "group_id"));
  if (!q?.publish || q.status !== "closed" || !group || !(await getSetting(db, "pub_channel"))) return;
  const answered = await db.prepare("SELECT 1 AS x FROM messages WHERE question_id = ? AND kind LIKE 'answer:%'").bind(qid).first();
  if (!answered) return;
  await api.sendMessage(group,
    `📢 ${code(qid)} بسته شد و پرسشگر اجازه‌ی انتشار داده است.\nاگر اطلاعات شخصی ندارد، منتشرش کنید.`, {
      reply_parameters: { message_id: q.card_msg_id, allow_sending_without_reply: true },
      reply_markup: new InlineKeyboard().text("📢 انتشار", `c:pub:${qid}`).text("❌ منتشر نشود", "c:discard"),
    });
}

export async function publish(db: any, api: Api, qid: number): Promise<boolean> {
  const channel = await getSetting(db, "pub_channel");
  const q = await db.prepare("SELECT * FROM questions WHERE id = ? AND publish = 1").bind(qid).first();
  if (!channel || !q) return false;
  // فقط یک بار منتشر شود
  const claim = await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')").bind(`pub:${qid}`).run();
  if (!claim.meta.changes) return false;
  const { results } = await db.prepare(
    "SELECT kind, text, file_id FROM messages WHERE question_id = ? ORDER BY id"
  ).bind(qid).all();
  // نظر پرسشگر و رویدادها منتشر نمی‌شوند
  const items = (results as any[]).filter((m) => /^(text|photo|voice|clarify|answer:)/.test(m.kind));
  const label = (k: string) => k.startsWith("answer") ? "✅ پاسخ" : k === "clarify" ? "❔ شورا پرسید" : "❓ پرسش";
  const body = `📚 ${q.course} | ${code(qid)}\n\n` +
    items.filter((m) => m.text).map((m) => `${label(m.kind)}:\n${m.text}`).join("\n\n") +
    "\n\nپاسخ آموزشی است و مشاوره‌ی حقوقی نیست.";
  try {
    for (let i = 0; i < body.length; i += 4000) await api.sendMessage(channel, body.slice(i, i + 4000));
    for (const m of items.filter((m) => m.file_id)) {
      const caption = `${label(m.kind)} | ${code(qid)}`;
      if (m.kind.endsWith("photo")) await api.sendPhoto(channel, m.file_id, { caption });
      else await api.sendVoice(channel, m.file_id, { caption });
    }
  } catch (e) {
    await db.prepare("DELETE FROM settings WHERE key = ?").bind(`pub:${qid}`).run();
    throw e;
  }
  return true;
}

// جوین اجباری: اگر کاربر عضو نباشد، لینک کانال را برمی‌گرداند
export async function mustJoin(db: any, api: Api, userId: number): Promise<string | null> {
  const channel = await getSetting(db, "join_channel");
  if (!channel || (await getSetting(db, "join_on")) !== "1") return null;
  const from = Number((await getSetting(db, "join_from")) ?? 2);
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM questions WHERE user_id = ?").bind(userId).first()).n;
  if (n + 1 < from) return null;
  try {
    const m: any = await api.getChatMember(channel, userId);
    const joined = ["creator", "administrator", "member"].includes(m.status) || (m.status === "restricted" && m.is_member);
    return joined ? null : `https://t.me/${channel.slice(1)}`;
  } catch (e) {
    console.error("join check", e); // اگر ربات ادمین کانال نباشد، دانشجو معطل نماند
    return null;
  }
}
