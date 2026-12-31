import { Api, InlineKeyboard } from "grammy";
import { getSetting, setSetting, code } from "./council";

type Draft = { q: string; a: string; source: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const getPost = async (db: any, qid: number): Promise<{ msg: number; link: string; channel: string } | null> => {
  const v = await getSetting(db, `post:${qid}`);
  return v ? JSON.parse(v) : null;
};

// متن پیش‌فرض: اولین پرسش و آخرین پاسخ (قائم‌مقام می‌تواند هر دو را عوض کند)
export async function getDraft(db: any, qid: number): Promise<Draft> {
  const saved = await getSetting(db, `draft:${qid}`);
  if (saved) return JSON.parse(saved);
  const { results } = await db.prepare("SELECT kind, text FROM messages WHERE question_id = ? ORDER BY id").bind(qid).all();
  const rows = results as any[];
  const end = rows.findIndex((m) => m.kind === "clarify" || m.kind.startsWith("answer"));
  const q = rows.slice(0, end < 0 ? rows.length : end)
    .filter((m) => ["text", "photo", "voice"].includes(m.kind) && m.text).map((m) => m.text).join("\n");
  const a = rows.filter((m) => m.kind.startsWith("answer")).at(-1)?.text ?? "";
  return { q, a, source: "" };
}

export const saveDraft = (db: any, qid: number, d: Draft) => setSetting(db, `draft:${qid}`, JSON.stringify(d));

const postText = (course: string, qid: number, d: Draft) =>
  [
    `📚 #${course.replace(/[\s\u200c]+/g, "_")} | ${code(qid)}`,
    `<b>❓ پرسش</b>\n${esc(d.q || "— (بنویسید)")}`,
    `<b>✅ پاسخ</b>\n${esc(d.a || "— (بنویسید)")}`,
    ...(d.source ? [`📎 <b>منبع:</b> ${esc(d.source)}`] : []),
    "<i>پاسخ آموزشی است و مشاوره‌ی حقوقی نیست.</i>",
  ].join("\n\n");

export async function preview(db: any, api: Api, qid: number) {
  const q = await db.prepare("SELECT * FROM questions WHERE id = ? AND publish = 1").bind(qid).first();
  const group = Number(await getSetting(db, "group_id"));
  if (!q || !group) return;
  const d = await getDraft(db, qid);
  const posted = await getPost(db, qid);
  const long = d.q.length + d.a.length + d.source.length > 3700;
  const kb = new InlineKeyboard()
    .text(posted ? "💾 ذخیره‌ی تغییرات در کانال" : "📢 انتشار", `c:pub:${qid}`).row()
    .text("✏️ تغییر پرسش", `c:pq:${qid}`).text("✏️ تغییر پاسخ", `c:pa:${qid}`).row()
    .text(d.source ? "📎 تغییر منبع" : "📎 افزودن منبع", `c:ps:${qid}`)
    .text(posted ? "❌ انصراف" : "❌ منتشر نشود", "c:discard");
  const text = long
    ? `⚠️ متن ${code(qid)} برای یک پست طولانی است. پرسش یا پاسخ را کوتاه کنید.`
    : `👀 پیش‌نمایش پست:\n\n${postText(q.course, qid, d)}`;
  await api.sendMessage(group, text, {
    parse_mode: "HTML",
    reply_markup: kb,
    reply_parameters: { message_id: q.card_msg_id, allow_sending_without_reply: true },
  });
}

// پس از بسته شدن تیکت، پیش‌نمایش برای قائم‌مقام فرستاده می‌شود
export async function offerPublish(db: any, api: Api, qid: number) {
  const q = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(qid).first();
  if (!q?.publish || q.status !== "closed" || !(await getSetting(db, "pub_channel"))) return;
  if (await getSetting(db, `dup:${qid}`)) return;
  if (!(await db.prepare("SELECT 1 AS x FROM messages WHERE question_id = ? AND kind LIKE 'answer:%'").bind(qid).first())) return;
  await preview(db, api, qid);
}

export async function publish(db: any, api: Api, qid: number, botName: string): Promise<string> {
  const q = await db.prepare("SELECT * FROM questions WHERE id = ? AND publish = 1").bind(qid).first();
  if (!q) return "پرسشگر اجازه‌ی انتشار نداده است.";
  const d = await getDraft(db, qid);
  if (!d.q || !d.a) return "اول متن پرسش و پاسخ را کامل کنید.";
  if (d.q.length + d.a.length + d.source.length > 3700) return "متن طولانی است.";
  const extra = {
    parse_mode: "HTML" as const,
    reply_markup: new InlineKeyboard().url("❓ تو هم بپرس", `https://t.me/${botName}?start=ask`),
  };
  const posted = await getPost(db, qid);
  if (posted) {
    await api.editMessageText(posted.channel, posted.msg, postText(q.course, qid, d), extra);
    return `💾 پست ویرایش شد:\n${posted.link}`;
  }
  const channel = await getSetting(db, "pub_channel");
  if (!channel) return "کانال انتشار تنظیم نشده است.";
  // فقط یک بار منتشر شود
  const claim = await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')").bind(`pub:${qid}`).run();
  if (!claim.meta.changes) return "قبلاً منتشر شده است.";
  try {
    const m = await api.sendMessage(channel, postText(q.course, qid, d), extra);
    const link = `https://t.me/${channel.slice(1)}/${m.message_id}`;
    await setSetting(db, `post:${qid}`, JSON.stringify({ msg: m.message_id, link, channel }));
    return `📢 منتشر شد:\n${link}`;
  } catch (e) {
    await db.prepare("DELETE FROM settings WHERE key = ?").bind(`pub:${qid}`).run();
    throw e;
  }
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
