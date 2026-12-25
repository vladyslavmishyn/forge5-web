const rules = [
  ['Credit your AI tools', 'Any AI tool is welcome. Name each tool and explain where you used it in your submission. Uncredited AI use is the only disqualifier.'],
  ['Build a team of 2–5', 'Bring a team or join one in the portal. We encourage teams across colleges. Every project must combine at least two fields.'],
  ['Return your equipment', 'Check out equipment as a team at the desk during the first networking session. Return it before the closing session.'],
  ['Vote from 4 to 5 p.m.', 'During the second networking session, vote for up to three projects in the portal. You can’t vote for your own team.'],
  ['Waiver and photos', 'When you registered, you accepted the event waiver and agreed to photographs during the closing session.'],
];

const date = 'Saturday, February 20, 2027';
const hours = '9 a.m. – 6 p.m. Eastern';
const intro = 'Confirm your email to join a team, request equipment and vote.';
const expiry = 'This one-time link signs you in and expires in 48 hours.';
const footer = 'Didn’t register for Forge5? You can ignore this email.';

export function confirmationContent(url: string) {
  // The only dynamic HTML value is the server-generated sign-in URL.
  const href = url.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const text = [
    'Forge5', date + ' · ' + hours, intro, 'Confirm your email and sign in:\n' + url, expiry,
    'Event rules', ...rules.map(([title, body], i) => (i + 1) + '. ' + title + '\n' + body), footer,
  ].join('\n\n');

  const html = `<!doctype html>
<html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f1edff">
<div style="display:none;max-height:0;overflow:hidden">${intro}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1edff">
<tr><td align="center" style="padding:22px 10px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;border:3px solid #231f20;background:white;color:#231f20;font:16px/1.5 Arial,sans-serif;text-align:left">
<tr><td bgcolor="#4b2e84" style="padding:16px 22px;border-bottom:3px solid #231f20;color:white;font:bold 30px Arial,sans-serif;letter-spacing:-1px">FORGE<span style="color:#cbdd52">5</span></td></tr>
<tr><td style="padding:26px 22px">
<h1 style="font:bold 26px/1.15 Arial,sans-serif;margin:0 0 10px">Confirm your registration</h1>
<p style="margin:0 0 18px">${intro}</p>
<a href="${href}" style="display:inline-block;background:#cbdd52;color:#231f20;border:3px solid #231f20;box-shadow:3px 3px 0 #231f20;padding:12px 16px;font:bold 16px Arial,sans-serif;text-decoration:none">Confirm email &amp; sign in →</a>
<p style="margin:16px 0 0;color:#554d63;font-size:14px">${expiry}</p>
</td></tr>
<tr><td bgcolor="#f1edff" style="padding:14px 22px;border-top:2px solid #231f20;border-bottom:2px solid #231f20"><strong>${date}</strong><br>${hours}</td></tr>
<tr><td style="padding:22px 22px 6px">
<h2 style="margin:0 0 16px;font:bold 20px Arial,sans-serif">Event rules</h2>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0">
${rules.map(([title, body], i) => `<tr>
<td valign="top" width="36" style="font:bold 16px/24px monospace;color:#4b2e84">0${i + 1}</td>
<td valign="top" style="font:15px/1.5 Arial,sans-serif;padding-bottom:16px;color:#231f20"><strong>${title}</strong><br>${body}</td>
</tr>`).join('')}
</table></td></tr>
<tr><td bgcolor="#231f20" style="padding:14px 22px;color:#f1edff;font-size:13px">${footer}</td></tr>
</table></td></tr></table></body></html>`;
  return { text, html };
}
