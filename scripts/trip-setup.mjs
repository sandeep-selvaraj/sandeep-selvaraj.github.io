// Creates a trip password and the SQL that sets up its storage.
//   node scripts/trip-setup.mjs
// Run it again for a second trip; the old one keeps its own password.
import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { deriveTrip } from '../public/trip/crypto.js';

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const group = () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
const generated = [group(), group(), group(), group()].join('-');

const rl = createInterface({ input: process.stdin, output: process.stdout });
const typed = (await rl.question('Trip password (press Enter to generate a strong one): ')).trim();
rl.close();
if (typed && typed.length < 14) {
  console.error('Use at least 14 characters. The page is public, so a short password can be guessed.');
  process.exit(1);
}
const password = typed || generated;

const { room } = await deriveTrip(password);
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const out = here('../trip-setup.local.sql');
fs.writeFileSync(out,
  fs.readFileSync(here('./trip-schema.sql'), 'utf8') +
  `\ninsert into public.trip_rooms (room) values ('${room}') on conflict do nothing;\n`,
  { mode: 0o600 });

console.log(`
Password:  ${password}
Save it now. It isn't stored anywhere and can't be recovered.

Next: paste the contents of this file into the Supabase SQL editor and run it:
  ${out}
`);
