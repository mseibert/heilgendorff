import { Resend } from 'resend';
import { verifyTurnstile } from '../../lib/verify-turnstile.js';

export const prerender = false;

const resend = new Resend(import.meta.env.RESEND_API_KEY);
const FROM_EMAIL = import.meta.env.RESEND_FROM_EMAIL || 'Kontaktformular <kontakt@heilgendorff.de>';
const TO_EMAIL = 'kontakt@heilgendorff.de';

// Mindestzeit zwischen Laden und Absenden des Formulars — Bots senden meist sofort
const MIN_FILL_TIME_MS = 3000;

const SUCCESS_MESSAGE = 'Ihre Nachricht wurde erfolgreich übermittelt. Sie erhalten in Kürze eine Bestätigungs-E-Mail.';

const json = (body, status) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Rate limiting: max 5 requests per IP per 10 minutes
const rateLimitMap = new Map();
const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 10 * 60 * 1000;

function isRateLimited(ip) {
  const now = Date.now();
  const entry = rateLimitMap.get(ip) || { count: 0, resetAt: now + RATE_WINDOW_MS };
  if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + RATE_WINDOW_MS; }
  entry.count++;
  rateLimitMap.set(ip, entry);
  return entry.count > RATE_LIMIT;
}

const escapeHtml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

export async function POST({ request, clientAddress }) {
  try {
    // Rate limiting
    const ip = clientAddress || 'unknown';
    if (isRateLimited(ip)) {
      return new Response(JSON.stringify({
        success: false,
        message: 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.'
      }), { status: 429, headers: { 'Content-Type': 'application/json' } });
    }

    const formData = await request.formData();

    // Honeypot — Bots füllen versteckte Felder aus. Stiller Reject, damit sie keine Rückmeldung bekommen.
    if (String(formData.get('website') || '').trim()) {
      return json({ success: true, message: SUCCESS_MESSAGE }, 200);
    }

    // Zeitcheck — der Browser schickt die verstrichene Zeit, nicht die Uhrzeit:
    // Eine falsch gehende Uhr beim Besucher würde sonst echte Anfragen verschlucken.
    const fillTimeMs = Number(formData.get('fillTimeMs'));
    if (!(fillTimeMs >= MIN_FILL_TIME_MS)) {
      return json({ success: false, message: 'Das ging sehr schnell. Bitte warten Sie einen Moment und senden Sie das Formular erneut ab.' }, 400);
    }

    const name = String(formData.get('name') || '').replace(/\s+/g, ' ').trim();
    const email = String(formData.get('email') || '').trim();
    const phone = String(formData.get('phone') || '').trim();
    const message = String(formData.get('message') || '').trim();
    const referrerURL = String(formData.get('referrerURL') || 'Direkt').slice(0, 500);

    if (!name || !email || !phone || !message) {
      return json({ success: false, message: 'Bitte füllen Sie alle Pflichtfelder aus.' }, 400);
    }
    if (email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
      return json({ success: false, message: 'Bitte geben Sie eine gültige E-Mail-Adresse ein.' }, 400);
    }
    if (name.length > 200 || phone.length > 50 || message.length > 10000) {
      return json({ success: false, message: 'Ihre Eingabe ist zu lang. Bitte kürzen Sie den Text.' }, 400);
    }

    // Turnstile zuletzt: Ein Token gilt nur einmal und soll nicht an einem Tippfehler verbraucht werden.
    const turnstileToken = String(formData.get('cf-turnstile-response') || '');
    if (!(await verifyTurnstile(turnstileToken, clientAddress))) {
      return json({ success: false, message: 'Sicherheitsüberprüfung fehlgeschlagen. Bitte laden Sie die Seite neu und versuchen Sie es erneut.' }, 400);
    }

    // E-Mail an Kanzlei senden
    const contactEmail = await resend.emails.send({
      from: FROM_EMAIL,
      to: [TO_EMAIL],
      replyTo: email,
      subject: `Kontaktanfrage von ${name}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #032f9a; border-bottom: 2px solid #032f9a; padding-bottom: 10px;">
            Neue Kontaktanfrage
          </h2>

          <h3 style="color: #333;">Kontaktdaten</h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px; border-bottom: 1px solid #ddd; font-weight: bold; width: 150px;">Name:</td>
              <td style="padding: 8px; border-bottom: 1px solid #ddd;">${escapeHtml(name)}</td>
            </tr>
            <tr>
              <td style="padding: 8px; border-bottom: 1px solid #ddd; font-weight: bold;">E-Mail:</td>
              <td style="padding: 8px; border-bottom: 1px solid #ddd;"><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></td>
            </tr>
            <tr>
              <td style="padding: 8px; border-bottom: 1px solid #ddd; font-weight: bold;">Telefon:</td>
              <td style="padding: 8px; border-bottom: 1px solid #ddd;"><a href="tel:${escapeHtml(phone)}">${escapeHtml(phone)}</a></td>
            </tr>
          </table>

          <h3 style="color: #333; margin-top: 20px;">Nachricht</h3>
          <div style="background: #f5f5f5; padding: 15px; border-radius: 5px; white-space: pre-wrap;">${escapeHtml(message)}</div>

          <hr style="margin-top: 30px; border: none; border-top: 1px solid #ddd;">
          <p style="color: #666; font-size: 12px;">
            Eingegangen am: ${new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}<br>
            Referrer: ${escapeHtml(referrerURL)}<br>
            <em>Diese E-Mail wurde automatisch über das Kontaktformular auf heilgendorff.de generiert.</em>
          </p>
        </div>
      `,
    });

    if (contactEmail.error) {
      console.error('Fehler beim Senden der Kontaktanfrage:', contactEmail.error);
      throw new Error(contactEmail.error.message);
    }

    // Bestätigungs-E-Mail an Absender senden — bewusst ohne Name und Nachricht:
    // Sonst ließen sich über das Formular fremde Inhalte an beliebige Adressen verschicken.
    const confirmationEmail = await resend.emails.send({
      from: FROM_EMAIL,
      to: [email],
      subject: 'Ihre Anfrage wurde übermittelt - Heilgendorff Steuerberatung',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #032f9a;">Vielen Dank für Ihre Nachricht!</h2>

          <p>Guten Tag,</p>

          <p>wir haben Ihre Anfrage erhalten und werden uns zeitnah bei Ihnen melden.</p>

          <p>Mit freundlichen Grüßen<br>
          Ihr Team der Heilgendorff Steuerberatung</p>

          <hr style="margin-top: 30px; border: none; border-top: 1px solid #ddd;">
          <p style="color: #666; font-size: 12px;">
            <strong>Heilgendorff Steuerberatung</strong><br>
            Unter den Eichen 7 (Gebäude F)<br>
            65195 Wiesbaden<br>
            Tel.: +49 (0) 611 39 132 00<br>
            E-Mail: kontakt@heilgendorff.de<br>
            Web: www.heilgendorff.de
          </p>
        </div>
      `,
    });

    if (confirmationEmail.error) {
      console.error('Fehler beim Senden der Bestätigung:', confirmationEmail.error);
    }

    return new Response(JSON.stringify({
      success: true,
      message: SUCCESS_MESSAGE
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json'
      }
    });

  } catch (error) {
    console.error('Fehler beim Verarbeiten der Kontaktanfrage:', error);

    return new Response(JSON.stringify({
      success: false,
      message: 'Es gab einen Fehler beim Senden Ihrer Nachricht. Bitte versuchen Sie es später erneut oder kontaktieren Sie uns direkt unter kontakt@heilgendorff.de'
    }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json'
      }
    });
  }
}
