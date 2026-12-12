// Sends email through Brevo's HTTP API, not SMTP (the host blocks SMTP ports).
// Docs: https://developers.brevo.com/reference/sendtransacemail
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';

// The link goes inside an HTML attribute, so escape the characters that could break out of it
function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

// Sends the password reset email. Throws if Brevo doesn't accept it.
// Never log the key, the link, or the token in it.
export async function sendResetEmail(to, link) {
  // Read here, not at the top of the file: .env is loaded after this file is imported
  const apiKey = process.env.BREVO_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    throw new Error('BREVO_API_KEY or EMAIL_FROM is not set');
  }

  const safeLink = escapeHtml(link);
  const response = await fetch(BREVO_URL, {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'NextExit', email: from },
      to: [{ email: to }],
      subject: 'Reset your NextExit password',
      htmlContent:
        '<p>Someone asked to reset the password for your NextExit account.</p>' +
        `<p><a href="${safeLink}">Reset your password</a></p>` +
        "<p>This link works for 1 hour. If you didn't ask for this, you can ignore this email.</p>",
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    // Only the status code: Brevo's error body could echo parts of the request
    throw new Error(`Brevo responded ${response.status}`);
  }
}
