// The three seeded IR runbook templates, transcribed from the website's
// 5-phase incident-response timeline (Detection T+0 → Containment T+15m →
// Triage & scope T+1h → Recovery T+4h → Post-incident review T+1w).
// Shapes only — ids/timestamps are stamped by db.js at seed time.
const P = (title, targetOffsetMinutes, steps) => ({ title, targetOffsetMinutes, steps: steps.map(([t, d]) => ({ title: t, description: d })) });

const DEFAULT_IR_TEMPLATES = [
  {
    name: 'Generic incident', incidentKindHint: 'generic',
    phases: [
      P('Detection', 0, [
        ['Confirm the alert is genuine', 'Rule out a false positive before mobilising.'],
        ['Notify the client contact', 'Immediate plain-English heads-up, not after assessment.'],
      ]),
      P('Containment', 15, [
        ['Isolate affected device(s)', 'Network isolation via the agent (isolate_host) or at the firewall.'],
        ['Suspend affected credentials', 'Any account plausibly involved is suspended pending triage.'],
      ]),
      P('Triage & scope', 60, [
        ['Establish what happened and when', 'Full read of the correlated signals and device telemetry.'],
        ['Identify data and users involved', 'What data could have been touched; who needs to know.'],
        ['Brief the client in plain English', 'A briefing, not a vendor report.'],
      ]),
      P('Recovery', 240, [
        ['Restore or clean affected systems', 'Clean restore from verified backups where needed.'],
        ['Rotate credentials', 'All credentials plausibly exposed are rotated.'],
        ['Confirm normal operations', 'Client confirms business functions restored.'],
      ]),
      P('Post-incident review', 10080, [
        ['Write the root-cause review', 'What happened, what worked, what did not.'],
        ['Update the stack', 'New detections/controls so this class of incident is caught earlier.'],
        ['POPIA notification assessment', 'Determine whether personal information was involved; record the decision.'],
      ]),
    ],
  },
  {
    name: 'Ransomware', incidentKindHint: 'ransomware',
    phases: [
      P('Detection', 0, [
        ['Verify the ransomware/canary alert', 'Confirm canary trip or encryption behavior is genuine.'],
        ['Notify the client contact immediately', 'Ransomware is a business-stops event: call, do not email.'],
      ]),
      P('Containment', 15, [
        ['Kill the encryptor process', 'Agent kill_encryptor on the affected host.'],
        ['Isolate the host from the network', 'Agent isolate_host: spread risk neutralised before triage.'],
        ['Check other devices for spread', 'Sweep the fleet for the same indicators.'],
      ]),
      P('Triage & scope', 60, [
        ['Identify patient zero and the entry vector', 'How it got in: phish, exposed service, credential.'],
        ['Determine the encrypted scope', 'Exactly which shares/paths were touched, from telemetry.'],
        ['Verify canaries fleet-wide', 'Confirm no other client device is affected.'],
        ['Brief the client in plain English', 'What is known, what is contained, what happens next.'],
      ]),
      P('Recovery', 240, [
        ['Clean restore from verified backup', 'Restore from the tested, immutable backup line.'],
        ['Rotate all credentials', 'Assume credential theft until proven otherwise.'],
        ['Re-image the affected device', 'No cleaned-in-place machines back on the network.'],
        ['Re-scan canaries to verify clean', 'Agent ransomware_rescan before declaring recovery.'],
      ]),
      P('Post-incident review', 10080, [
        ['Write the root-cause review', 'Entry vector, dwell time, what worked, what did not.'],
        ['Write new detections into the stack', 'The entry vector becomes a monitored signal.'],
        ['POPIA notification assessment', 'Encrypted or exfiltrated personal information triggers the assessment.'],
      ]),
    ],
  },
  {
    name: 'Phishing / account compromise', incidentKindHint: 'phishing',
    phases: [
      P('Detection', 0, [
        ['Confirm the phish and its delivery scope', 'Was it delivered, to whom, was it reported or caught.'],
        ['Notify the client contact', 'Especially if credentials may have been entered.'],
      ]),
      P('Containment', 15, [
        ["Suspend the recipient's credentials", 'Sessions revoked, password reset forced.'],
        ['Purge or quarantine the message', 'Remove it from every mailbox it reached.'],
        ['Block the sender and domain', 'Tenant-level block so the campaign cannot repeat.'],
      ]),
      P('Triage & scope', 60, [
        ['Check whether the link or attachment was opened', 'Click/telemetry evidence, not user memory alone.'],
        ["Check the recipient's device", 'EDR and endpoint feeds for follow-on activity on that machine.'],
        ['Identify other recipients', 'Same campaign, other mailboxes.'],
        ['Brief the client in plain English', 'Who was targeted and what the exposure is.'],
      ]),
      P('Recovery', 240, [
        ['Reset credentials and revoke sessions', 'For every plausibly exposed account.'],
        ['Verify the device is clean', 'No persistence left behind if anything was opened.'],
        ['Confirm mailbox rules are untouched', 'Attackers add forwarding/delete rules: check and remove.'],
      ]),
      P('Post-incident review', 10080, [
        ['Write the root-cause review', 'How it got past filtering; what the user saw.'],
        ['Client awareness note', 'A teachable, blame-free summary for the affected team.'],
        ['POPIA notification assessment', 'Mailbox access can equal personal-information access.'],
      ]),
    ],
  },
];

module.exports = { DEFAULT_IR_TEMPLATES };
