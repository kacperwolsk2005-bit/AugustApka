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
  // „kim jestem na liście” wynika z imienia i nazwiska nadanego przez administratora w panelu aplikacji
  // (nie da się już samemu wskazać – ktoś wybierał kolegę). Kolejność słów i wielkość liter nie mają znaczenia.
  const key = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l")
    .split(/[^a-z0-9]+/).filter(Boolean).sort().join(" ");
  // imiona nadaje administrator w panelu aplikacji: klucz "names" = { sub konta: "Imię Nazwisko" }
  const nameMap = (await store.get("names", { type: "json" })) || {};
  const myNm = () => nameMap[user.sub] || null;
  // rejestr kont (żeby administrator widział, komu nadać imię) – zapis najwyżej raz dziennie na konto
  const today = new Date().toISOString().slice(0, 10);
  const signup = String((user.user_metadata || {}).full_name || "").slice(0, 80);
  try {
    const a = await store.get("acct/" + user.sub, { type: "json" });
    if (!a || a.seen !== today || a.email !== (user.email || "") || a.signup !== signup)
      await store.setJSON("acct/" + user.sub, { sub: user.sub, email: user.email || "", signup, first: (a && a.first) || today, seen: today });
  } catch {}
  const meName = () => { const myKey = key(myNm()); if (!myKey) return null; const p = rec.osoby.find((o) => key(o.imie) === myKey); return p ? p.imie : null; };
  const out = (extra) => json(200, {
    osoby: rec.osoby, admin: isAdmin, updatedAt: rec.updatedAt,
    me: meName(), myName: myNm(), taken: [], ...extra,
  });
  // wszyscy użytkownicy z Netlify Identity (token administratora, który Netlify daje funkcji) – także ci, którzy jeszcze nie otworzyli aplikacji
  let idStatus = "";
  const idUsers = async () => {
    const id = context.clientContext && context.clientContext.identity;
    if (!id || !id.url || !id.token) { idStatus = "Netlify nie dał funkcji dostępu do listy użytkowników (brak tokenu Identity)"; return []; }
    try { const r = await fetch(id.url + "/admin/users", { headers: { authorization: "Bearer " + id.token } });   // bez parametrów – tak jak w dokumentacji Netlify
      if (!r.ok) { let t = ""; try { t = (await r.text()).slice(0, 160); } catch {} idStatus = "Netlify Identity odpowiedziało błędem HTTP " + r.status + (t ? " (" + t + ")" : ""); return []; }
      const j = await r.json(); const u = Array.isArray(j.users) ? j.users : []; idStatus = "ok:" + u.length; return u; }
    catch (e) { idStatus = "Błąd połączenia z Netlify Identity: " + (e && e.message); return []; }
  };
  const accounts = async () => {
    const { blobs } = await store.list({ prefix: "acct/" });
    const reg = {};
    for (const b of blobs) { const a = await store.get(b.key, { type: "json" }); if (a && a.sub) reg[a.sub] = a; }
    const ids = await idUsers();
    for (const u of ids) if (u && u.id && !reg[u.id]) {
      reg[u.id] = { sub: u.id, email: u.email || "", signup: String((u.user_metadata || {}).full_name || "").slice(0, 80), first: String(u.created_at || "").slice(0, 10), seen: "" };
      try { await store.setJSON("acct/" + u.id, reg[u.id]); } catch {}
    }
    // jednorazowo: przejmij imiona ustawione wcześniej przez administratora w Netlify (potem już tylko panel)
    if (ids.length && !(await store.get("names-imported"))) {
      const used = new Set(Object.values(nameMap).map(key));
      for (const u of ids) { const nm = String((u.user_metadata || {}).full_name || "").trim().replace(/\s+/g, " ").slice(0, 80);
        if (nm && !nameMap[u.id] && !used.has(key(nm))) { nameMap[u.id] = nm; used.add(key(nm)); } }
      await store.setJSON("names", nameMap); await store.set("names-imported", today);
    }
    const out = Object.values(reg).map((a) => ({ ...a, name: nameMap[a.sub] || "" }));
    return out.sort((x, y) => (x.name || "~" + x.email).localeCompare(y.name || "~" + y.email, "pl"));
  };

  // administrator otwiera aplikację → jednorazowe przejęcie imion z Netlify dzieje się od razu
  if (event.httpMethod === "GET" && isAdmin && !(event.queryStringParameters || {}).accounts && !(await store.get("names-imported"))) { try { await accounts(); } catch {} }
  if (event.httpMethod === "GET") return isAdmin && (event.queryStringParameters || {}).accounts ? out({ accounts: await accounts(), idStatus }) : out();
  if (event.httpMethod !== "PUT" && event.httpMethod !== "POST") return json(405, { error: "Metoda niedozwolona" });
  let body;
  try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "{}")); }
  catch { return json(400, { error: "Zły format" }); }

  // samodzielne wskazywanie siebie wyłączone – imię nadaje administrator w Netlify Identity
  if (body.action === "claim" || body.action === "unclaim" || body.action === "release")
    return json(403, { error: "Imię i nazwisko nadaje administrator – napisz do niego, jeśli jest błędne" });
  if (body.action === "setName") {           // administrator nadaje imię kontu
    if (!isAdmin) return json(403, { error: "Tylko administrator" });
    const sub = String(body.sub || ""), nm = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 80);
    if (!(await store.get("acct/" + sub))) return json(404, { error: "Nie ma takiego konta" });
    if (nm && Object.entries(nameMap).some(([s, v]) => s !== sub && key(v) === key(nm))) return json(409, { error: "To imię ma już inne konto – najpierw je tam zmień" });
    if (nm) nameMap[sub] = nm; else delete nameMap[sub];
    await store.setJSON("names", nameMap);
    return out({ ok: true, accounts: await accounts(), idStatus });
  }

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
