const DEFAULT_BASE = 'https://ai-interview.azzurrohotels.com/api/hotel/v1';
import { mkdir, readFile, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const dir = join(process.cwd(), '.runtime');
const lock = join(dir, 'api-rate-lock');
const stamp = join(dir, 'api-last-request');

async function reserveRequestSlot() {
  await mkdir(dir, { recursive: true });
  while (true) {
    try { await mkdir(lock); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try { if (Date.now() - (await stat(lock)).mtimeMs > 5000) await rmdir(lock); }
      catch { /* Another process released the lock. */ }
      await sleep(25);
    }
  }
  try {
    let last = 0;
    try { last = Number(await readFile(stamp, 'utf8')) || 0; } catch { /* First request. */ }
    const delay = Math.max(0, last + 350 - Date.now());
    if (delay) await sleep(delay);
    await writeFile(stamp, String(Date.now()));
  } finally { await rmdir(lock); }
}

export class HotelClient {
  constructor(key = process.env.HOTEL_API_KEY, base = process.env.HOTEL_API_BASE || DEFAULT_BASE) {
    if (!key) throw new Error('HOTEL_API_KEY is missing');
    this.key = key;
    this.base = base.replace(/\/$/, '');
  }

  async request(method, path, body) {
    // One limiter shared by the worker and manual Next.js routes.
    await reserveRequestSlot();
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.key}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    const raw = await response.text();
    let json;
    try { json = raw ? JSON.parse(raw) : {}; }
    catch { throw new Error(`Hotel API returned non-JSON (${response.status})`); }
    if (!response.ok) throw new Error(`Hotel API ${response.status}: ${json.error || json.message || 'request failed'}`);
    return json;
  }

  get(path) { return this.request('GET', path); }
  post(path, body) { return this.request('POST', path, body); }
}
