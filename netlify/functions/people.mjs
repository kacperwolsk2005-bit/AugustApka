// AugustApka – lista urodzin i imienin rocznika + „kim jestem na liście” (tylko dla zalogowanych)
// Lista jest trzymana w Netlify Blobs, a nie w plikach strony, więc nikt spoza rocznika jej nie zobaczy.
import { connectLambda, getStore } from "@netlify/blobs";

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  body: JSON.stringify(body),
});
const DM = /^(0[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])$/;
const DMY = /^(0[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])\.(19|20)\d\d$/;

export const handler = async (event, context) => {
  const user = context.clientContext && context.clientContext.user;
  if (!user || !user.sub) return json(401, { error: "Niezalogowany" });
  connectLambda(event);
  const store = getStore("augustapka-people");
  const rec = (await store.get("list", { type: "json" })) || { osoby: [], owner: null, updatedAt: null };
  rec.claims = rec.claims || {};   // { sub konta: "Imię Nazwisko" }

  // administrator: adresy z ADMIN_EMAILS (po przecinku), a jeśli ich nie ustawiono – osoba, która jako pierwsza zapisała listę
  const admins = (process.env.ADMIN_EMAILS || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  const email = (user.email || "").toLowerCase();
  const isAdmin = admins.length ? admins.includes(email) : (!rec.owner || rec.owner === user.sub);
  const names = new Set(rec.osoby.map((p) => p.imie));
  // „kim jestem na liście” wynika z imienia i nazwiska nadanego przez administratora w Netlify Identity
  // (nie da się już samemu wskazać – ktoś wybierał kolegę). Kolejność słów i wielkość liter nie mają znaczenia.
  const key = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l")
    .split(/[^a-z0-9]+/).filter(Boolean).sort().join(" ");
  const myKey = key((user.user_metadata || {}).full_name);
  const meName = () => { if (!myKey) return null; const p = rec.osoby.find((o) => key(o.imie) === myKey); return p ? p.imie : null; };
  const out = (extra) => json(200, {
    osoby: rec.osoby, admin: isAdmin, updatedAt: rec.updatedAt,
    me: meName(), myName: (user.user_metadata || {}).full_name || null,
    taken: [], ...extra,
  });

  if (event.httpMethod === "GET") return out();
  if (event.httpMethod !== "PUT" && event.httpMethod !== "POST") return json(405, { error: "Metoda niedozwolona" });
  let body;
  try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "{}")); }
  catch { return json(400, { error: "Zły format" }); }

  // samodzielne wskazywanie siebie wyłączone – imię nadaje administrator w Netlify Identity
  if (body.action === "claim" || body.action === "unclaim" || body.action === "release")
    return json(403, { error: "Imię i nazwisko nadaje administrator w Netlify – napisz do niego, jeśli jest błędne" });

  if (!isAdmin) return json(403, { error: "Tylko administrator może zmieniać listę" });
  if (!Array.isArray(body.osoby)) return json(400, { error: "Brak listy" });
  const osoby = body.osoby.slice(0, 200).map((p) => ({
    imie: String(p.imie || "").trim().slice(0, 80),
    imieniny: DM.test(String(p.imieniny || "").trim()) ? String(p.imieniny).trim() : "",
    urodziny: DMY.test(String(p.urodziny || "").trim()) ? String(p.urodziny).trim() : "",
  })).filter((p) => p.imie && (p.imieniny || p.urodziny || body.allowEmpty));
  const saved = { osoby, owner: rec.owner || user.sub, updatedAt: Date.now(), claims: rec.claims };
  await store.setJSON("list", saved);
  Object.assign(rec, saved); names.clear(); osoby.forEach((p) => names.add(p.imie));
  return out({ ok: true });
};
