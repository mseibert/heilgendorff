// Serverseitige Prüfung eines Cloudflare-Turnstile-Tokens.
const SECRET_KEY = import.meta.env.TURNSTILE_SECRET_KEY;

export async function verifyTurnstile(token, ip) {
  if (!SECRET_KEY) {
    if (import.meta.env.PROD) {
      // Sichtbar ablehnen statt ungeprüft durchlassen — ein fehlendes Secret fiele sonst niemandem auf.
      console.error('TURNSTILE_SECRET_KEY nicht gesetzt — Einsendung wird abgelehnt.');
      return false;
    }
    console.warn('TURNSTILE_SECRET_KEY nicht gesetzt — Turnstile-Verifizierung wird übersprungen.');
    return true;
  }
  if (!token) return false;
  try {
    const params = new URLSearchParams({ secret: SECRET_KEY, response: token });
    if (ip) params.set('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: params,
    });
    const data = await res.json();
    if (!data.success) console.warn('Turnstile abgelehnt:', data['error-codes']);
    return data.success === true;
  } catch (err) {
    console.error('Turnstile-Verifizierung fehlgeschlagen:', err);
    return false;
  }
}
