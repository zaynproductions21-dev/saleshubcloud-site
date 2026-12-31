const PUBLISHOS = 'https://publishos-eosin.vercel.app';
const ORIGIN = 'https://www.saleshubcloud.com';
const BREVO = 'https://api.brevo.com/v3/smtp/email';

async function sendEmail(apiKey, from, fromName, to, subject, html, extra) {
  return fetch(BREVO, {
    method: 'POST',
    headers: { 'accept': 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ sender: { name: fromName, email: from }, to: [{ email: to }], subject, htmlContent: html, ...extra })
  });
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', ORIGIN);
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);

  const { name, email, organisation, company, phone, type, message, requirements } = req.body;
  const turnstileToken = req.body['cf-turnstile-response'];

  // Turnstile verification
  if (!turnstileToken) return res.status(400).json({ error: 'Security check required' });
  try {
    const cfRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: process.env.TURNSTILE_SECRET_KEY, response: turnstileToken })
    });
    const cfData = await cfRes.json();
    if (!cfData.success) return res.status(403).json({ error: 'The security check failed. Please try again or email hello@saleshubcloud.com.' });
  } catch (e) {
    console.log('Turnstile verification failed:', e.message);
    return res.status(503).json({ error: 'The security check is unavailable. Please try again or email hello@saleshubcloud.com.' });
  }

  const cName = name || '';
  const cEmail = email || '';
  if (!cEmail) return res.status(400).json({ error: 'Email required' });

  const ref = 'SHC-' + Date.now().toString(36).toUpperCase().slice(-6);
  const cCompany = company || organisation || '';
  const cMsg = message || requirements || '';
  console.log('New enquiry:', ref, { name: cName, email: cEmail, type });

  // Seamless.ai enrichment
  let enriched = {};
  if (process.env.SEAMLESS_API_KEY) {
    try {
      const r = await fetch('https://api.seamless.ai/v1/contacts/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + process.env.SEAMLESS_API_KEY },
        body: JSON.stringify({ email: cEmail, company_name: cCompany || undefined })
      });
      if (r.ok) {
        const d = await r.json();
        if (d.data?.[0]) {
          const c = d.data[0];
          enriched = { job_title: c.job_title || '', company: c.company_name || '', linkedin: c.linkedin_url || '', company_size: c.company_employee_count || '', industry: c.industry || '' };
        }
      }
    } catch(e) { console.log('Seamless failed:', e.message); }
  }

  // 1. PublishOS pipeline
  let saved = false; // true once the lead is stored or the team has been emailed
  try {
    const r = await fetch(PUBLISHOS + '/api/pipeline/intake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': ORIGIN },
      body: JSON.stringify({ name: cName, email: cEmail, company: enriched.company || cCompany, phone: phone || '', jobTitle: enriched.job_title || '', product: 'saleshubcloud', source: type || 'contact-form', notes: cMsg })
    });
    saved = r.ok || r.status === 409; // 409 = already on file
  } catch(e) { console.log('PublishOS failed:', e.message); }

  const brevoKey = process.env.BREVO_API_KEY;

  if (brevoKey) {
    const firstName = String(cName || '').trim().split(/\s+/)[0].replace(/[^\p{L}'-]/gu, '').slice(0, 40);
    const autoReplyText = `${firstName ? `Hi ${firstName}` : 'Hello'},

Thank you for contacting SalesHub Cloud. We have your message and will reply within 4 business hours.

If you want to add anything, just reply to this email.

The SalesHub Cloud team
hello@saleshubcloud.com
www.saleshubcloud.com

Zayn Productions Ltd, company number 16892199, 1 Alvin Street, Gloucester, GL1 3EJ`;
    const autoReplyHtml = `<p>${autoReplyText.replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>')}</p>`;

    // 2. Branded auto-reply to submitter
    try {
      await sendEmail(brevoKey, 'hello@saleshubcloud.com', 'SalesHub Cloud', cEmail, 'Your message to SalesHub Cloud', autoReplyHtml, { textContent: autoReplyText, replyTo: { email: 'hello@saleshubcloud.com' } });
    } catch(e) { console.log('Auto-reply failed:', e.message); }

    // 3. Team notification
    if (process.env.NOTIFY_EMAIL) {
      try {
        const eRows = Object.keys(enriched).length > 0 ? `<tr><td colspan=2 style="font-weight:700;color:#7C6FF7;padding:8px 0;">Seamless.ai</td></tr><tr><td>Job Title:</td><td>${enriched.job_title||'-'}</td></tr><tr><td>Company Size:</td><td>${enriched.company_size||'-'}</td></tr><tr><td>Industry:</td><td>${enriched.industry||'-'}</td></tr>` : '';
        const notifyHtml = `<div style="font-family:Arial;max-width:600px;"><div style="background:#7C6FF7;padding:1rem 1.5rem;border-radius:8px 8px 0 0;"><h2 style="color:white;margin:0;">New enquiry [${ref}] — saleshubcloud.com</h2></div><div style="background:#F3EFF9;padding:1rem 1.5rem;border-radius:0 0 8px 8px;"><table style="font-size:14px;width:100%;"><tr><td width=140><b>Ref:</b></td><td>${ref}</td></tr><tr><td><b>Name:</b></td><td>${cName}</td></tr><tr><td><b>Email:</b></td><td>${cEmail}</td></tr><tr><td><b>Company:</b></td><td>${cCompany||'-'}</td></tr><tr><td><b>Phone:</b></td><td>${phone||'-'}</td></tr><tr><td><b>Type:</b></td><td>${type||'General'}</td></tr><tr><td><b>Message:</b></td><td>${cMsg||'-'}</td></tr>${eRows}</table></div></div>`;
        const n = await sendEmail(brevoKey, 'hello@saleshubcloud.com', 'SalesHub Cloud', process.env.NOTIFY_EMAIL, `[${ref}] New ${type||'enquiry'} from ${cName} — SalesHub Cloud`, notifyHtml);
        if (n.ok) saved = true;
      } catch(e) { console.log('Notify failed:', e.message); }
    }
  }

  if (!saved) return res.status(502).json({ error: 'Your message did not send. Please try again or email hello@saleshubcloud.com.' });
  return res.status(200).json({ ok: true, ref });
}
