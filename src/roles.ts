import { getSetting, setSetting } from "./council";

export const PERMS = {
  stats: "📊 آمار",
  users: "👥 کاربران و بلاک",
  council: "🎓 مدیریت شورا",
  settings: "⚙️ تنظیمات",
  cast: "✉️ پیام همگانی",
  export: "💾 خروجی دیتابیس",
  admins: "👮 مدیریت ادمین‌ها",
};
export type Perm = keyof typeof PERMS;
export const ALL = Object.keys(PERMS) as Perm[];

export type Admin = { name: string; perms: Perm[] };

export const getAdmin = async (db: any, id: number): Promise<Admin | null> => {
  const v = await getSetting(db, `admin:${id}`);
  return v ? JSON.parse(v) : null;
};
export const saveAdmin = (db: any, id: number, a: Admin) => setSetting(db, `admin:${id}`, JSON.stringify(a));
export const removeAdmin = (db: any, id: number) =>
  db.prepare("DELETE FROM settings WHERE key = ?").bind(`admin:${id}`).run();

// مالک همه‌ی دسترسی‌ها را دارد
export const permsOf = async (db: any, id: number | undefined, owner: number): Promise<Perm[]> => {
  if (!id) return [];
  if (id === owner) return ALL;
  return (await getAdmin(db, id))?.perms ?? [];
};

// حذف عضو از شورا؛ اگر قائم‌مقام بود، جانشین جای او را می‌گیرد
export async function removeMember(db: any, id: number): Promise<string> {
  await db.prepare("DELETE FROM council WHERE user_id = ?").bind(id).run();
  return dropRole(db, id);
}

export async function dropRole(db: any, id: number): Promise<string> {
  const del = (key: string) => db.prepare("DELETE FROM settings WHERE key = ?").bind(key).run();
  const backup = await getSetting(db, "backup");
  if (backup === String(id)) await del("backup");
  if ((await getSetting(db, "deputy")) !== String(id)) return "";
  await del("deputy");
  if (backup && backup !== String(id)) {
    await setSetting(db, "deputy", backup);
    await del("backup");
    return "جانشین به‌طور خودکار قائم‌مقام شد. جانشین تازه تعیین کنید.";
  }
  return "⚠️ شورا الان قائم‌مقام ندارد و دکمه‌ها کار نمی‌کنند. یک قائم‌مقام تعیین کنید.";
}
