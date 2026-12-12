import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { getEmailDigest, type EmailDigest } from '../lib/emailSecurity';
import { SEV_PRINT_HEX as SEV } from '../lib/severity';
import { NAVY, ACCENT, TEXT, MUTED, BORDER, OFFWHITE, PRINT_CSS, PrintButton } from './reportTheme';

const eyebrow: CSSProperties = { fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.09em', color: MUTED };

function Stat({ label, value, color }: { label: string; value: string | number; color: string }) {
  return (
    <div style={{ flex: 1, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '12px 14px' }}>
      <div style={{ fontSize: 19, fontWeight: 700, color }}>{value}</div>
      <div style={{ fontSize: 9, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: MUTED, marginTop: 2 }}>{label}</div>
    </div>
  );
}

export function EmailSecurityDigest() {
  const { companyId = '' } = useParams<{ companyId: string }>();
  const [digest, setDigest] = useState<EmailDigest | null>(null);
  const [error, setError] = useState('');

  // `live` per effect run discards a superseded response (M10 stale-fetch race).
  useEffect(() => {
    let live = true;
    getEmailDigest(companyId, 30)
      .then((d) => { if (live) setDigest(d); })
      .catch(() => { if (live) setError('Could not load digest'); });
    return () => { live = false; };
  }, [companyId]);

  if (error) return <p role="alert" style={{ padding: 24, color: '#b91c1c' }}>{error}</p>;
  if (!digest) return <p style={{ padding: 24 }}>Loading…</p>;

  return (
    <div style={{ background: '#DDE3EA', minHeight: '100vh', padding: '24px 0', fontFamily: "'Inter', sans-serif" }}>
      <style>{`
        ${PRINT_CSS}
        .gl-etable { border-collapse: collapse; width: 100%; }
        .gl-etable thead tr { background: ${NAVY}; color: #fff; }
        .gl-etable thead th { padding: 10px 14px; font-size: 10px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; text-align: left; }
        .gl-etable tbody td { padding: 12px 14px; border-bottom: 1px solid ${BORDER}; vertical-align: top; }
        .gl-etable tbody tr:nth-child(even) { background: #FAFBFC; }
      `}</style>

      <div className="gl-desk" style={{ background: '#DDE3EA' }}>
        <div className="gl-no-print" style={{ maxWidth: 800, margin: '0 auto 12px', display: 'flex', justifyContent: 'flex-end' }}>
          <PrintButton />
        </div>

        <div
          className="gl-page"
          style={{ background: '#fff', color: TEXT, maxWidth: 800, margin: '0 auto', padding: '56px 60px 52px', borderRadius: 4, boxShadow: '0 4px 24px rgba(0,0,0,0.15)' }}
        >
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 26, borderBottom: `2px solid ${NAVY}`, marginBottom: 30 }}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
              <img src="/greyline-logo.png" alt="Greyline Group" style={{ height: 52, width: 'auto', borderRadius: 8 }} />
              <div>
                <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', color: NAVY }}>Greyline Group</div>
                <div style={{ fontSize: 13, fontStyle: 'italic', color: MUTED, marginTop: 2 }}>Your IT team, handled.</div>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: ACCENT }}>Email Security</div>
              <div style={{ fontSize: 21, fontWeight: 700, color: NAVY, marginTop: 3 }}>Email Security Digest</div>
            </div>
          </div>

          {/* Meta */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 26 }}>
            <div>
              <div style={eyebrow}>Prepared For</div>
              <div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{digest.company}</div>
            </div>
            <div>
              <div style={eyebrow}>Reporting Period</div>
              <div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>Last {digest.periodDays} days</div>
            </div>
          </div>

          {/* Intro callout */}
          <div style={{ background: OFFWHITE, borderLeft: `3px solid ${ACCENT}`, borderRadius: '0 6px 6px 0', padding: '16px 20px', fontSize: 13.5, lineHeight: 1.7, color: '#374151', marginBottom: 26 }}>
            Over the last {digest.periodDays} days, Greyline&rsquo;s email security blocked {digest.stats.blocked} and quarantined {digest.stats.quarantined} malicious messages
            targeting {digest.company}. {digest.stats.delivered > 0 ? `${digest.stats.delivered} reached an inbox and were flagged for review.` : 'None reached an inbox.'}
            {' '}The notable threats are listed below.
          </div>

          {/* Stats */}
          <div style={{ display: 'flex', gap: 10, marginBottom: 30 }}>
            <Stat label="Total Threats" value={digest.stats.total} color={NAVY} />
            <Stat label="Blocked" value={digest.stats.blocked} color="#10B981" />
            <Stat label="Quarantined" value={digest.stats.quarantined} color={SEV.WARNING} />
            <Stat label="Reached Inbox" value={digest.stats.delivered} color={SEV.CRITICAL} />
            <Stat label="Escalated" value={digest.stats.escalated} color={SEV.CRITICAL} />
          </div>

          {/* Notable threats */}
          <div style={{ ...eyebrow, marginBottom: 10 }}>Notable Threats</div>
          {digest.notable.length === 0 ? (
            <p style={{ fontSize: 12, color: MUTED }}>No notable threats this period, routine spam only.</p>
          ) : (
            <table className="gl-etable">
              <thead>
                <tr>
                  <th style={{ width: 96 }}>Type</th>
                  <th>Subject &amp; Sender</th>
                  <th style={{ width: 96 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {digest.notable.map((e, i) => (
                  <tr key={i}>
                    <td>
                      <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: SEV[e.severity] || MUTED }}>{e.type}</span>
                    </td>
                    <td>
                      <div style={{ fontSize: 13, fontWeight: 600, color: NAVY }}>{e.subject}</div>
                      <div style={{ fontSize: 11.5, color: MUTED, marginTop: 3 }}>From {e.sender}{e.triageReason ? `: ${e.triageReason}` : ''}</div>
                    </td>
                    <td style={{ fontSize: 11, color: TEXT, textTransform: 'capitalize' }}>{e.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {/* Footer */}
          <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 18, marginTop: 34, display: 'flex', justifyContent: 'space-between', fontSize: 11, color: MUTED }}>
            <div>
              <span style={{ fontWeight: 600, color: NAVY }}>Greyline Group</span>
              &nbsp;&nbsp;&middot;&nbsp;&nbsp;www.example.com&nbsp;&nbsp;&middot;&nbsp;&nbsp;admin@example.com
            </div>
            <div>Confidential to {digest.company}</div>
          </div>
          <div style={{ fontSize: 9, color: '#9aa3af', marginTop: 8 }}>
            Supports POPIA operator security obligations. This document is confidential and intended solely for the named client.
          </div>
        </div>
      </div>
    </div>
  );
}
