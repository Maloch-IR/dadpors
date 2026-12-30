import { InlineKeyboard, Keyboard } from "grammy";

export const COURSES = [
  "مدنی", "جزا", "اساسی", "اداری", "تجارت", "بین‌الملل",
  "آیین دادرسی مدنی", "آیین دادرسی کیفری", "اصول فقه", "متون فقه", "سایر",
];

export const MENU = {
  ask: "❓ پرسش جدید",
  mine: "📂 سؤال‌های من",
  quota: "📊 سهمیه‌ی من",
  help: "ℹ️ راهنما",
};

export const mainMenu = new Keyboard()
  .text(MENU.ask).text(MENU.mine).row()
  .text(MENU.quota).text(MENU.help)
  .resized().persistent();

export const termKb = () => {
  const kb = new InlineKeyboard();
  for (let t = 1; t <= 8; t++) {
    kb.text(`ترم ${t}`, `term:${t}`);
    if (t % 4 === 0) kb.row();
  }
  return kb;
};

export const typeKb = () =>
  new InlineKeyboard()
    .text("📘 سؤال درسی", "type:lesson")
    .text("🧭 شیوه‌ی مطالعه", "type:study").row()
    .text("❌ انصراف", "cancel");

export const courseKb = () => {
  const kb = new InlineKeyboard();
  COURSES.forEach((c, i) => {
    kb.text(c, `course:${i}`);
    if (i % 2 === 1) kb.row();
  });
  return kb.row().text("❌ انصراف", "cancel");
};

export const doneKb = () =>
  new InlineKeyboard().text("✅ تمام شد", "done").text("❌ انصراف", "cancel");

export const opinionKb = () =>
  new InlineKeyboard().text("نظری ندارم", "noop").text("❌ انصراف", "cancel");

export const publishKb = () =>
  new InlineKeyboard().text("اجازه می‌دهم", "pub:1").text("اجازه نمی‌دهم", "pub:0");

export const previewKb = () =>
  new InlineKeyboard()
    .text("📤 ارسال", "send").row()
    .text("✏️ ویرایش", "edit").text("❌ انصراف", "cancel");
