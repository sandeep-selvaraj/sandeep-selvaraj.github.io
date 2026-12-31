// Shared by the page and scripts/trip-setup.mjs. Changing anything here locks
// everyone out of trips that already exist.
const te = new TextEncoder();
const td = new TextDecoder();
const SALT = 'two-day-trip/v1';
const ITERATIONS = 600000;

// One password gives two independent values: the room id, which the server sees,
// and the encryption key, which never leaves the device.
export async function deriveTrip(password) {
  const base = await crypto.subtle.importKey(
    'raw', te.encode(password.normalize('NFKC').trim()), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: te.encode(SALT), iterations: ITERATIONS, hash: 'SHA-256' }, base, 512));
  const room = [...bits.slice(0, 32)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const key = await crypto.subtle.importKey(
    'raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { room, key };
}

// The item id is authenticated too, so stored rows can't be swapped around.
export async function seal(key, id, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: te.encode(id) }, key, te.encode(JSON.stringify(value))));
  let s = '';
  for (const b of [...iv, ...data]) s += String.fromCharCode(b);
  return btoa(s);
}

export async function open(key, id, sealed) {
  const raw = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: te.encode(id) }, key, raw.slice(12));
  return JSON.parse(td.decode(plain));
}
