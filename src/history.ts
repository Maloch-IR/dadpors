// سیر پرسش: یک پیام مرتب از آغاز تیکت تا الان
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const time = (ms: number) =>
  new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Tehran" }).format(ms);

export const logEvent = (db: any, qid: number, text: string, kind = "event") =>
  db.prepare("INSERT INTO messages (question_id, sender_id, kind, text, file_id, created_at) VALUES (?, 0, ?, ?, NULL, ?)")
    .bind(qid, kind, text, Date.now()).run();

export async function historyPages(db: any, qid: number, status: string): Promise<string[]> {
  const q = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(qid).first();
  const { results } = await db
    .prepare("SELECT kind, text, file_id, created_at FROM messages WHERE question_id = ? ORDER BY id")
    .bind(qid).all();

  const blocks = (results as any[]).map((m) => {
    if (m.kind === "event") return `▫️ <i>${esc(m.text)}</i> — ${time(m.created_at)}`;
    const title = m.kind === "clarify" ? "❓ شورا توضیح خواست"
      : m.kind.startsWith("answer") ? "🟢 پاسخ شورا"
      : m.kind.startsWith("opinion") ? "💭 نظر پرسشگر"
      : "🙋 پرسشگر";
    const file = m.file_id ? (m.kind.endsWith("photo") ? "📷 [عکس] " : "🎙 [صوت] ") : "";
    const text = (m.text ?? "").length > 700 ? m.text.slice(0, 700) + "…" : (m.text ?? "");
    return `<b>${title}</b> — ${time(m.created_at)}\n<blockquote>${file}${esc(text)}</blockquote>`;
  });

  const pages = [`🧵 <b>سیر پرسش Q-${qid + 1000}</b>\n📚 ${esc(q.course)} | آغاز: ${time(q.created_at)}`];
  for (const b of [...blocks, `📍 <b>وضعیت الان:</b> ${status}`]) {
    if (pages[pages.length - 1].length + b.length > 3800) pages.push(b);
    else pages[pages.length - 1] += "\n\n" + b;
  }
  return pages;
}
