// The four seeded awareness-training modules — Greyline's curated doctrine,
// admin-editable in the dashboard. Shapes only — ids/timestamps are stamped
// by db.js at seed time. Content is deliberately plain-English for
// non-technical SMB staff (the audience is the client's whole team).
const S = (heading, body) => ({ heading, body });

const DEFAULT_TRAINING_MODULES = [
  {
    slug: 'phishing-recognition',
    title: 'Recognising phishing',
    summary: 'How to spot and report phishing emails, the most common way attackers get into a business.',
    sections: [
      S('Why phishing works', 'Phishing emails succeed by borrowing trust and urgency: a familiar brand, a boss asking for a quick favour, an invoice that is "overdue". The attacker wants you to act before you think. Slowing down for five seconds is the single best defence.'),
      S('The tell-tale signs', 'Check the actual sender address, not just the display name. Be suspicious of unexpected urgency, generic greetings ("Dear Customer"), requests to bypass normal process, and links whose destination does not match the text. Any one of these is reason enough to stop.'),
      S('Links and attachments', 'Hover over a link (or long-press on a phone) to see where it really goes before clicking. Never enable macros or "editing" in an unexpected document. Verify surprise invoices or bank-detail changes by phoning the sender on a number you already have, never one from the email itself.'),
      S('If you clicked', 'It happens. What matters is speed. Tell IT immediately, change the password for any account you typed in, and leave the machine as it is unless instructed otherwise. Fast reporting shrinks the window an attacker has to use what they got.'),
      S('Report, don’t delete', 'Reporting a phish protects every colleague who got the same message. Use the report button or forward the mail to your IT contact, even if you are not sure. A false alarm costs a minute; a missed phish can cost the business.'),
    ],
  },
  {
    slug: 'passwords-mfa',
    title: 'Passwords & multi-factor authentication',
    summary: 'Strong, unique passwords plus MFA stop the most common account takeovers.',
    sections: [
      S('One account, one password', 'Password reuse is how one leaked website becomes a company breach: attackers take leaked passwords and try them everywhere. Every account that matters needs its own password.'),
      S('Longer beats clever', 'A long passphrase of ordinary words beats a short "clever" password with symbol swaps. Length is what makes guessing impractical, so aim for four or more unrelated words.'),
      S('Use the password manager', 'Nobody can remember dozens of unique passwords, which is what a password manager is for. Remember one strong master passphrase; let the manager generate and store the rest.'),
      S('Multi-factor authentication', 'MFA means a stolen password alone is not enough to get in. Approve only sign-ins you started yourself: a surprise MFA prompt means someone has your password, so deny it and report it immediately, and never approve a prompt just to make the notifications stop.'),
      S('If a password leaks', 'Change it everywhere it was used, tell IT so they can watch the account, and be alert for password-reset emails you did not request. That is an attacker testing the door.'),
    ],
  },
  {
    slug: 'ransomware-basics',
    title: 'Ransomware basics',
    summary: 'What ransomware is, how it gets in, and the first moves that limit the damage.',
    sections: [
      S('What ransomware does', 'Ransomware encrypts the files a business runs on and demands payment for the key. It spreads from one infected machine to shared drives and other computers, which is why minutes matter.'),
      S('How it gets in', 'Almost always through one of three doors: a phishing attachment or link, a stolen or weak password, or remote access left exposed to the internet. The habits in the other modules are the prevention.'),
      S('Early warning signs', 'Files suddenly renamed with strange extensions, documents that will not open, a note demanding payment, or a machine grinding for no reason. If you see any of these, treat it as an emergency, not an IT annoyance.'),
      S('What to do (and not do)', 'Disconnect the machine from the network (unplug the cable, turn off Wi-Fi) and call Greyline immediately. Do not pay, do not negotiate, and do not try to clean it yourself. Recovery comes from verified backups and a clean rebuild. That is what your monitoring and backup stack is for.'),
    ],
  },
  {
    slug: 'safe-data-handling-popia',
    title: 'Safe data handling (POPIA)',
    summary: 'Handling personal information responsibly, as required by POPIA and expected by your customers.',
    sections: [
      S('Personal information is regulated', 'Names, contact details, ID numbers, financial and health information are all "personal information" under POPIA, and the business is legally responsible for protecting them. Handling data well is a legal duty, not just good manners.'),
      S('Collect less, keep less', 'Only collect what the job actually needs, and delete it when the purpose is done. Data you do not hold cannot leak, and POPIA expects exactly this minimalism.'),
      S('Sharing and sending', 'Double-check the recipient before sending anything containing personal information. Autocomplete is a notorious leaker. Use the approved company channels, not personal email or private WhatsApp, for client data.'),
      S('Devices and disposal', 'Lock your screen when you step away, keep laptops encrypted, and hand old devices to IT for proper wiping. A discarded drive full of client records is a breach waiting to be found.'),
      S('If data is exposed', 'Report it to your manager and IT immediately, even if it seems small or embarrassing. POPIA has notification duties with deadlines, and the business can only meet them if it hears about the problem fast. Fast internal reporting is itself a compliance control.'),
    ],
  },
];

module.exports = { DEFAULT_TRAINING_MODULES };
