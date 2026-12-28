// Saves everything the band has in Supabase into plain files. Run every night by
// .github/workflows/backup.yml, which keeps them on the "backup" branch.
//   node scripts/backup.mjs <folder>
// It reads what any visitor of the app can read (the public key in app.js), so
// there is no password here and none is needed.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const out = process.argv[2] || "backup";
const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "app.js"), "utf8");
const url = process.env.BACKUP_URL || /SB_URL\s*=\s*"([^"]+)"/.exec(app)[1];
const key = /SB_KEY\s*=\s*"([^"]+)"/.exec(app)[1];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function page(path) {
  for (let i = 1; ; i++) {
    let why;
    try {
      const r = await fetch(url + "/rest/v1/" + path, { headers: { apikey: key, Authorization: "Bearer " + key } });
      if (r.ok) return await r.json();
      why = "answer " + r.status;
    } catch (e) {
      why = String((e.cause && e.cause.code) || e.message);
    }
    if (i === 4) throw new Error("Could not read " + path.split("?")[0] + ": " + why);
    await wait(i * (Number(process.env.BACKUP_WAIT) || 15000));
  }
}
// Supabase hands out at most 1000 rows at a time
async function table(name, order) {
  const rows = [];
  for (;;) {
    const some = await page(name + "?select=*&order=" + order + "&limit=500&offset=" + rows.length);
    rows.push(...some);
    if (some.length < 500) return rows;
  }
}

const songs = await table("songs", "num,id");
const band = await table("band", "id");
// an empty answer is a fault, never a backup
if (!songs.length) throw new Error("Supabase answered with no songs at all. Nothing was saved.");

const file = (n) => join(out, n);
const was = existsSync(file("songs.json")) ? JSON.parse(readFileSync(file("songs.json"), "utf8")).length : 0;

// brings back what was deleted and leaves every song that still exists alone
const sql = (name, rows) => {
  const body = JSON.stringify(rows);
  let tag = "$b$";
  while (body.includes(tag)) tag = "$b" + tag.length + tag.slice(2);
  return `insert into public.${name}\nselect * from jsonb_populate_recordset(null::public.${name}, ${tag}${body}${tag}::jsonb)\non conflict (id) do nothing;\n`;
};

mkdirSync(out, { recursive: true });
writeFileSync(file("songs.json"), JSON.stringify(songs, null, 1) + "\n");
writeFileSync(file("band.json"), JSON.stringify(band, null, 1) + "\n");
writeFileSync(
  file("restore-deleted.sql"),
  "-- Supabase > SQL Editor > paste > Run. Brings back deleted songs, playback marks\n" +
    "-- and song links from this backup. Whatever still exists is not touched.\n" + sql("songs", songs) + (band.length ? sql("band", band) : ""),
);
writeFileSync(
  file("README.md"),
  "# Backup of the songbook\n\nMade every night. Older days: open a file here and press History.\n\n" +
    `Last run: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC\n\nSongs: ${songs.length}\n\nPlayback marks and song links: ${band.length}\n\n` +
    "To bring back deleted songs, paste `restore-deleted.sql` into Supabase > SQL Editor and press Run. Songs that still exist are not touched.\n",
);
console.log(`Saved ${songs.length} songs, ${band.length} marks and links (last time: ${was} songs)`);
// saved all the same (older days are in the history), but somebody should look
if (songs.length < was * 0.8) {
  writeFileSync(file(".alarm"), "");
  console.log(`::error::${was - songs.length} songs disappeared since the last backup`);
}
