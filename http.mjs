// Gemeinsamer HTTP-Client fuer sync.mjs und compare.mjs.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// retry: nur fuer Anfragen, deren Wiederholung keine Daten veraendern kann.
// Der schreibende Upload wird NIE automatisch wiederholt (Ausgang nach Timeout ungewiss).
export async function api(url, { retry = true, timeout = 120_000, ...options } = {}) {
  const attempts = retry ? 3 : 1;
  for (let i = 0; i < attempts; i++) {
    let r;
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(timeout), ...options });
    } catch (e) {
      if (i < attempts - 1) { await sleep(3000 * (i + 1)); continue; }
      throw Error(`${e.name === 'TimeoutError' ? 'Timeout' : 'Network error'} ${url}: ${e.message}`);
    }
    const txt = await r.text();
    if (r.ok) { try { return JSON.parse(txt); } catch { return txt; } }
    if ((r.status === 429 || r.status >= 500) && i < attempts - 1) { await sleep(3000 * (i + 1)); continue; }
    throw Error(`${r.status} ${url}: ${txt.slice(0, 350)}`);
  }
}

export function eegfakturaAuth() {
  for (const key of ['EEGFAKTURA_USER', 'EEGFAKTURA_PASS']) if (!process.env[key]) throw Error(`${key} missing`);
  const basic = 'Basic ' + Buffer.from(`${process.env.EEGFAKTURA_USER}:${process.env.EEGFAKTURA_PASS}`).toString('base64');
  return tenant => ({ Authorization: basic, 'X-Tenant': tenant, Accept: 'application/json', 'Content-Type': 'application/json' });
}
