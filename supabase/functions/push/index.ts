// Хөгжил баг — push мэдэгдэл илгээгч (Supabase Edge Function «push»)
// Өгөгдлийн сангийн trigger (setup.sql, 6-р хэсэг) шинэ бичлэг бүрт {coll, id} илгээнэ.
// Функц өгөгдлийг өөрөө дахин уншдаг, нэг мэдэгдлийг нэг л удаа илгээдэг тул гаднаас хуурч болохгүй.
// Push-ийн түлхүүрийг (VAPID) анх ажиллахдаа өөрөө үүсгээд push_config хүснэгтэд хадгална — Secrets тохируулах шаардлагагүй.
// GET хүсэлт → апп-д нийтийн түлхүүрийг өгнө.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
let keys: { public_key: string; private_key: string } | null = null;
async function vapid() {
  if (keys) return keys;
  let { data } = await sb.from("push_config").select("public_key,private_key").eq("id", 1).maybeSingle();
  if (!data) {
    const k = webpush.generateVAPIDKeys();
    await sb.from("push_config").upsert({ id: 1, public_key: k.publicKey, private_key: k.privateKey }, { onConflict: "id", ignoreDuplicates: true });
    ({ data } = await sb.from("push_config").select("public_key,private_key").eq("id", 1).maybeSingle());
  }
  if (!data) throw new Error("push_config хүснэгт алга — setup.sql-ийг дахин ажиллуулна уу");
  keys = data;
  webpush.setVapidDetails("mailto:info@enternews.mn", data.public_key, data.private_key);
  return keys;
}
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };

const UNITS: Record<string, string> = { all: "Ерөнхий", admin: "Захиргаа, эфир", tv: "Хөгжил ТВ", news: "Enter News", studio: "Хөгжил Studio" };
const LT: Record<string, string> = { annual: "Ээлжийн амралт", sick: "Өвчтэй", personal: "Хувийн чөлөө", trip: "Томилолт", remote: "Гэрээс ажиллах" };
const cut = (s: unknown, n = 120) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
type Note = { uid: string; key: string; title: string; body: string; go: string; tag?: string };
const ok = (m = "ok") => new Response(m, { headers: { "Content-Type": "text/plain" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method === "GET") {
    try { const k = await vapid(); return new Response(JSON.stringify({ publicKey: k.public_key }), { headers: { ...CORS, "Content-Type": "application/json" } }); }
    catch (e) { return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: { ...CORS, "Content-Type": "application/json" } }); }
  }
  await vapid();
  let coll = "", id = "";
  try { ({ coll, id } = await req.json()); } catch { /* */ }
  if (!coll || !id) return new Response("bad request", { status: 400 });

  const { data: row } = await sb.from("docs").select("data,uid,updated_at").eq("coll", coll).eq("id", id).maybeSingle();
  if (!row) return ok("no row");
  if (Date.now() - Date.parse(row.updated_at) > 10 * 60_000) return ok("old");
  const d = row.data || {};

  const [{ data: profs }, { data: mems }] = await Promise.all([
    sb.from("profiles").select("id,approved,is_admin"),
    sb.from("docs").select("id,data").eq("coll", "members"),
  ]);
  const active = new Set((profs || []).filter((p) => p.approved).map((p) => p.id as string));
  const admins = new Set((profs || []).filter((p) => p.approved && p.is_admin).map((p) => p.id as string));
  const M: Record<string, any> = {};
  for (const m of mems || []) M[m.id] = m.data || {};
  const name = (u: string) => (M[u]?.name || "Хамт олон").trim();
  const all = [...active];
  const notes: Note[] = [];
  const add = (uids: string[], except: string | undefined, n: Omit<Note, "uid" | "key">, kind: string) => {
    for (const u of new Set(uids)) if (u && u !== except && active.has(u)) notes.push({ ...n, uid: u, key: `${coll}:${id}:${kind}:${u}` });
  };

  if (coll === "messages") {
    const ch = d.ch || "all", from = d.uid, text = d.text || (d.fname ? "📎 " + d.fname : "");
    const mentioned = all.filter((u) => M[u]?.name && String(text).includes("@" + M[u].name.trim()));
    add(mentioned, from, { title: `@ ${name(from)} таныг дурдлаа`, body: cut(text), go: "chat:" + ch }, "mention");
    const members = ch === "all" ? all : all.filter((u) => M[u]?.unit === ch);
    add(members.filter((u) => !mentioned.includes(u)), from, { title: `💬 ${name(from)} · ${UNITS[ch] || ch}`, body: cut(text), go: "chat:" + ch, tag: "chat-" + ch }, "msg");
  } else if (coll === "tasks") {
    const whos: string[] = d.whos || (d.who ? [d.who] : []);
    if (d.status !== "done") add(whos, d.by, { title: "📋 Танд шинэ ажил оноолоо", body: `${name(d.by)}: ${cut(d.title, 100)}${d.due ? " · " + d.due : ""}`, go: "task:" + id }, "assign");
  } else if (coll === "comments") {
    const { data: t } = await sb.from("docs").select("data").eq("coll", "tasks").eq("id", d.taskId).maybeSingle();
    if (t) {
      const td = t.data || {}, whos: string[] = [...(td.whos || (td.who ? [td.who] : [])), td.by];
      add(whos, d.uid, { title: `💬 ${name(d.uid)} сэтгэгдэл бичлээ`, body: `${cut(td.title, 50)}: ${cut(d.text, 90)}`, go: "task:" + d.taskId }, "c");
    }
  } else if (coll === "anns") {
    add(all, d.uid, { title: (d.important === "1" ? "❗ Чухал зарлал" : "📢 Шинэ зарлал"), body: cut(d.title), go: "ann:" + id }, "new");
  } else if (coll === "leaves") {
    if (d.status === "pending") {
      const mgrs = all.filter((u) => admins.has(u) || M[u]?.mgr === true);
      add(mgrs, d.uid, { title: `🗓 ${name(d.uid)} чөлөө хүсэж байна`, body: `${LT[d.type] || "чөлөө"} · ${d.from} – ${d.to}`, go: "hr:leave" }, "pending");
    } else if (d.status === "approved" || d.status === "rejected") {
      add([d.uid], d.decidedBy, { title: d.status === "approved" ? "✅ Таны чөлөөний хүсэлт зөвшөөрөгдлөө" : "✕ Таны чөлөөний хүсэлт татгалзагдлаа", body: `${d.from} – ${d.to}`, go: "hr:leave" }, d.status);
    }
  } else if (coll === "meetings") {
    add(d.attendees || [], d.uid, { title: "🤝 Хурлын тэмдэглэл", body: cut(d.title), go: "notice" }, "new");
  }
  if (!notes.length) return ok("nothing");

  // Давхардлаас сэргийлэх: шинээр бүртгэгдсэн түлхүүрүүдэд л илгээнэ
  const { data: fresh } = await sb.from("push_log").upsert(notes.map((n) => ({ key: n.key })), { onConflict: "key", ignoreDuplicates: true }).select("key");
  const send = new Set((fresh || []).map((r) => r.key));
  const todo = notes.filter((n) => send.has(n.key));
  if (!todo.length) return ok("dup");

  const { data: subs } = await sb.from("push_subs").select("endpoint,uid,sub").in("uid", [...new Set(todo.map((n) => n.uid))]);
  let sent = 0;
  await Promise.all(todo.flatMap((n) => (subs || []).filter((s) => s.uid === n.uid).map(async (s) => {
    try {
      await webpush.sendNotification(s.sub, JSON.stringify({ title: n.title, body: n.body, go: n.go, tag: n.tag }), { TTL: 86400 });
      sent++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await sb.from("push_subs").delete().eq("endpoint", s.endpoint); // хуучирсан төхөөрөмж
      else console.error("push fail", e?.statusCode, e?.body);
    }
  })));
  if (Math.random() < 0.02) await sb.from("push_log").delete().lt("at", new Date(Date.now() - 30 * 864e5).toISOString());
  return ok("sent " + sent);
});
