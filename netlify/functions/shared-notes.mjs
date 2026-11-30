// AugustApka – notatki udostępniane rocznikowi (widoczne dla wszystkich zalogowanych, z podpisem autora)
// Trzymane w Netlify Blobs (nie w plikach strony), więc widzą je tylko osoby z kontem.
// Każdy zalogowany może dodać notatkę; autor może ją poprawić lub usunąć; administrator może usunąć każdą
// i oznaczyć jako sprawdzoną. Administrator: ADMIN_EMAILS (po przecinku) albo właściciel listy rocznika (people).
import { connectLambda, getStore } from "@netlify/blobs";

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  body: JSON.stringify(body),
});
const SID = /^[a-z0-9_-]{1,30}$/;
const cut = (s, n) => (typeof s === "string" ? s : "").slice(0, n);

export const handler = async (event, context) => {
  const user = context.clientContext && context.clientContext.user;
  if (!user || !user.sub) return json(401, { error: "Niezalogowany" });
  connectLambda(event);
  const store = getStore("augustapka-shared");

  // kto jest administratorem
  const admins = (process.env.ADMIN_EMAILS || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  const email = (user.email || "").toLowerCase();
  let isAdmin = admins.includes(email);
  if (!admins.length) {
    try { const ppl = await getStore("augustapka-people").get("list", { type: "json" }); isAdmin = !!(ppl && ppl.owner === user.sub); } catch {}
  }
  let names = {};
  try { names = (await getStore("augustapka-people").get("names", { type: "json" })) || {}; } catch {}
  const author = cut(names[user.sub] || "", 80);   // imię i nazwisko nadane przez administratora w panelu aplikacji

  const view = (list) => list.map((n) => ({ id: n.id, sid: n.sid, t: n.t, md: n.md, author: n.author, at: n.at, upd: n.upd || null,
    ok: !!n.ok, okBy: n.okBy || null, mine: n.sub === user.sub }));

  if (event.httpMethod === "GET") {
    const sid = (event.queryStringParameters || {}).sid || "";
    if (!SID.test(sid)) return json(400, { error: "Zły przedmiot" });
    const list = (await store.get("n/" + sid, { type: "json" })) || [];
    return json(200, { notes: view(list), admin: isAdmin });
  }

  if (event.httpMethod !== "POST") return json(405, { error: "Metoda niedozwolona" });
  let b;
  try { b = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "")); } catch { return json(400, { error: "Zły format" }); }
  const sid = b && b.sid;
  if (!SID.test(sid || "")) return json(400, { error: "Zły przedmiot" });
  const key = "n/" + sid;
  const list = (await store.get(key, { type: "json" })) || [];
  const now = new Date(Date.now() + 3600e3).toISOString().slice(0, 10);   // ~czas polski
  const find = () => list.findIndex((n) => n.id === b.id);

  if (b.action === "add") {
    if (!author) return json(403, { error: "Twoje konto nie ma jeszcze imienia i nazwiska – nadaje je administrator. Napisz do niego." });
    const t = cut(b.t, 200).trim(), md = cut(b.md, 60000);
    if (!t || md.trim().length < 10) return json(400, { error: "Dodaj tytuł i treść notatki" });
    if (list.length >= 500) return json(400, { error: "Za dużo notatek w tym przedmiocie" });
    list.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), sid, t, md, author, sub: user.sub, at: now, ok: false });
  } else if (b.action === "edit") {
    const i = find(); if (i < 0) return json(404, { error: "Nie ma takiej notatki" });
    if (list[i].sub !== user.sub) return json(403, { error: "Poprawić może tylko autor" });
    const t = cut(b.t, 200).trim(), md = cut(b.md, 60000);
    if (!t || md.trim().length < 10) return json(400, { error: "Dodaj tytuł i treść notatki" });
    Object.assign(list[i], { t, md, upd: now, ok: false, okBy: null });   // po zmianie trzeba sprawdzić jeszcze raz
  } else if (b.action === "del") {
    const i = find(); if (i < 0) return json(404, { error: "Nie ma takiej notatki" });
    if (list[i].sub !== user.sub && !isAdmin) return json(403, { error: "Usunąć może autor albo administrator" });
    list.splice(i, 1);
  } else if (b.action === "ok") {
    if (!isAdmin) return json(403, { error: "Tylko administrator" });
    const i = find(); if (i < 0) return json(404, { error: "Nie ma takiej notatki" });
    list[i].ok = !!b.ok; list[i].okBy = b.ok ? (author || "administrator") : null;
  } else return json(400, { error: "Nieznana akcja" });

  await store.setJSON(key, list);
  return json(200, { notes: view(list), admin: isAdmin });
};
