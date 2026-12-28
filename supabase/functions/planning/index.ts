// New Hope Band songbook: the next services from Planning Center.
//
// Why this exists: the app is public code, so it can never hold the Planning
// Center key. The key lives here, in Supabase > Edge Functions > Secrets, as
// PCO_ID and PCO_SECRET. This function only READS, and hands out only dates,
// song titles, keys and tempo. No names of people, no notes, no files.

const API = "https://api.planningcenteronline.com/services/v2";
const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const DAY = 86400000;
const FRESH = 60000; // the whole band opens the app at once: ask at most once a minute
const MAX_TYPES = 8;

let last: { at: number; body: string } | null = null;
let asking: Promise<string> | null = null;

class Stop extends Error {}

async function get(path: string): Promise<any> {
  // spaces and line breaks picked up while copying a key are a classic
  const id = (Deno.env.get("PCO_ID") || "").trim();
  const secret = (Deno.env.get("PCO_SECRET") || "").trim();
  if (!id || !secret) throw new Stop("no_key");
  const r = await fetch(API + path, {
    headers: {
      Authorization: "Basic " + btoa(id + ":" + secret),
      "User-Agent": "New Hope Band songbook (https://avdey7.github.io/chn.songs/)",
    },
  });
  if (r.status === 401) throw new Stop("bad_key");
  if (r.status === 403) throw new Stop("no_access");
  if (r.status === 429) throw new Stop("busy");
  if (!r.ok) throw new Stop("planning_center_" + r.status);
  return await r.json();
}

async function readPlans(): Promise<string> {
  const types = (await get("/service_types?per_page=25")).data
    .filter((t: any) => !t.attributes.archived_at && !t.attributes.deleted_at)
    .slice(0, MAX_TYPES);
  if (!types.length) throw new Stop("no_access");

  const now = Date.now();
  const lists = await Promise.all(types.map(async (t: any) => {
    const at = "/service_types/" + t.id + "/plans?";
    const [next, past] = await Promise.all([
      get(at + "filter=future&order=sort_date&per_page=3"),
      // a service that has begun is "past" there, and still today's for the band
      get(at + "filter=past&order=-sort_date&per_page=1"),
    ]);
    const seen = new Set();
    return [...past.data, ...next.data]
      .filter((p: any) => {
        const when = Date.parse(p.attributes.sort_date || "");
        if (seen.has(p.id) || !(when > now - 1.25 * DAY) || when > now + 21 * DAY) return false;
        seen.add(p.id);
        return true;
      })
      .map((p: any) => ({ type: t, plan: p }));
  }));

  const plans = await Promise.all(lists.flat().map(async ({ type, plan }: any) => {
    const j = await get(
      "/service_types/" + type.id + "/plans/" + plan.id + "/items?include=song,arrangement,key&per_page=100",
    );
    const inc = new Map((j.included || []).map((x: any) => [x.type + ":" + x.id, x.attributes]));
    const rel = (it: any, name: string) => {
      const d = it.relationships && it.relationships[name] && it.relationships[name].data;
      return d ? { id: String(d.id), a: (inc.get(d.type + ":" + d.id) || {}) as any } : null;
    };
    const songs = j.data
      .filter((it: any) => it.attributes.item_type === "song" || rel(it, "song"))
      .sort((a: any, b: any) => (a.attributes.sequence || 0) - (b.attributes.sequence || 0))
      .map((it: any) => {
        const song = rel(it, "song"), arr = rel(it, "arrangement"), key = rel(it, "key");
        return {
          id: String(it.id),
          song: song ? song.id : "",
          title: String((song && song.a.title) || it.attributes.title || ""),
          key: String(it.attributes.key_name || (key && key.a.starting_key) || ""),
          bpm: Math.round(Number(arr && arr.a.bpm) * 100) / 100 || 0, // 63.5 matters to a click track
          meter: String((arr && arr.a.meter) || ""),
        };
      });
    return {
      id: String(plan.id),
      type: String(type.attributes.name || ""),
      date: String(plan.attributes.sort_date),
      dates: String(plan.attributes.dates || plan.attributes.short_dates || ""),
      songs,
    };
  }));

  return JSON.stringify({
    plans: plans.filter((p) => p.songs.length).sort((a, b) => (a.date < b.date ? -1 : 1)),
    at: new Date().toISOString(),
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: HEADERS });
  if (last && Date.now() - last.at < FRESH) return new Response(last.body, { headers: HEADERS });
  try {
    asking = asking || readPlans().finally(() => (asking = null));
    const body = await asking;
    last = { at: Date.now(), body };
    return new Response(body, { headers: HEADERS });
  } catch (e) {
    if (last) return new Response(last.body, { headers: HEADERS }); // older is better than nothing
    const why = e instanceof Stop ? e.message : "no_answer";
    if (!(e instanceof Stop)) console.error(e);
    return new Response(JSON.stringify({ error: why }), { headers: HEADERS });
  }
});
