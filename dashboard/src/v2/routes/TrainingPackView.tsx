import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { getTrainingPackDoc, type TrainingPackDoc as Doc } from '../lib/training';
import { NAVY, ACCENT, TEXT, MUTED, BORDER, OFFWHITE, PRINT_CSS, PrintButton, formatReportDate as fmtDate } from './reportTheme';

const eyebrow: CSSProperties = { fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.09em', color: MUTED };

export function TrainingPackView() {
  const { packId = '' } = useParams<{ packId: string }>();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState('');

  // `live` per effect run discards a superseded response (M10 stale-fetch race).
  useEffect(() => {
    let live = true;
    getTrainingPackDoc(packId)
      .then((d) => { if (live) setDoc(d); })
      .catch(() => { if (live) setError('Could not load the training pack (it may not be approved yet)'); });
    return () => { live = false; };
  }, [packId]);

  if (error) return <p role="alert" style={{ padding: 24, color: '#b91c1c' }}>{error}</p>;
  if (!doc) return <p style={{ padding: 24 }}>Loading…</p>;

  const s = doc.snapshot;
  const threatRows: Array<[string, string]> = [
    ['Email threats', s.emailThreats.total === 0 ? 'No recorded events in this period' : `${s.emailThreats.total} detected: ${s.emailThreats.blocked} blocked, ${s.emailThreats.quarantined} quarantined, ${s.emailThreats.delivered} reached an inbox`],
    ['Open vulnerability findings', s.vulnFindings.open === 0 ? (s.vulnFindings.scannedAt ? `None open in the latest assessment (assessed ${fmtDate(s.vulnFindings.scannedAt)})` : 'No recorded events in this period') : `${s.vulnFindings.open} open (${s.vulnFindings.bySeverity.CRITICAL ?? 0} critical)${s.vulnFindings.scannedAt ? `, assessed ${fmtDate(s.vulnFindings.scannedAt)}` : ''}`],
    ['Endpoint detections (EDR)', s.edrAlerts.total === 0 ? 'No recorded events in this period' : `${s.edrAlerts.total} alerts, ${s.edrAlerts.active} still active`],
    ['Security incidents', s.incidents.opened === 0 ? 'No recorded events in this period' : `${s.incidents.opened} opened, ${s.incidents.critical} critical`],
  ];

  return (
    <div style={{ background: '#DDE3EA', minHeight: '100vh', padding: '24px 0', fontFamily: "'Inter', sans-serif" }}>
      <style>{`
        ${PRINT_CSS}
        .gl-ctable { border-collapse: collapse; width: 100%; }
        .gl-ctable thead tr { background: ${NAVY}; color: #fff; }
        .gl-ctable thead th { padding: 10px 14px; font-size: 10px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; text-align: left; }
        .gl-ctable tbody td { padding: 12px 14px; border-bottom: 1px solid ${BORDER}; vertical-align: top; }
        .gl-ctable tbody tr:nth-child(even) { background: #FAFBFC; }
      `}</style>
      <div className="gl-desk" style={{ background: '#DDE3EA' }}>
        <div className="gl-no-print" style={{ maxWidth: 820, margin: '0 auto 12px', display: 'flex', justifyContent: 'flex-end' }}>
          <PrintButton />
        </div>
        <div className="gl-page" style={{ background: '#fff', color: TEXT, maxWidth: 820, margin: '0 auto', padding: '56px 60px 52px', borderRadius: 4, boxShadow: '0 4px 24px rgba(0,0,0,0.15)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 26, borderBottom: `2px solid ${NAVY}`, marginBottom: 30 }}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
              <img src="/greyline-logo.png" alt="Greyline Group" style={{ height: 52, width: 'auto', borderRadius: 8 }} />
              <div>
                <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', color: NAVY }}>Greyline Group</div>
                <div style={{ fontSize: 13, fontStyle: 'italic', color: MUTED, marginTop: 2 }}>Your IT team, handled.</div>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: ACCENT }}>Security Awareness</div>
              <div style={{ fontSize: 21, fontWeight: 700, color: NAVY, marginTop: 3 }}>Training Pack</div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 26 }}>
            <div><div style={eyebrow}>Prepared For</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{doc.company}</div></div>
            <div><div style={eyebrow}>Pack Date</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{fmtDate(doc.createdAt)}</div></div>
          </div>

          {doc.overview && (
            <div style={{ background: OFFWHITE, borderLeft: `3px solid ${ACCENT}`, borderRadius: '0 6px 6px 0', padding: '16px 20px', fontSize: 13.5, lineHeight: 1.7, color: '#374151', marginBottom: 26 }}>
              {doc.overview}
            </div>
          )}

          <div style={{ ...eyebrow, marginBottom: 10 }}>Your Organisation&rsquo;s Recent Threat Picture (last {s.periodDays} days, as at {fmtDate(s.generatedAt)})</div>
          <table className="gl-ctable" style={{ marginBottom: 26 }}>
            <thead><tr><th>Signal</th><th>What we recorded</th></tr></thead>
            <tbody>
              {threatRows.map(([label, value], i) => (
                <tr key={i}>
                  <td style={{ fontSize: 12, fontWeight: 600, color: NAVY, width: 220 }}>{label}</td>
                  <td style={{ fontSize: 12, color: TEXT }}>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {doc.modules.map((m) => (
            <div key={m.slug} style={{ marginBottom: 26 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: NAVY, borderBottom: `1px solid ${BORDER}`, paddingBottom: 6, marginBottom: 10 }}>{m.title}</div>
              {m.intro && (
                <div style={{ background: OFFWHITE, borderLeft: `3px solid ${ACCENT}`, borderRadius: '0 6px 6px 0', padding: '12px 16px', fontSize: 13, lineHeight: 1.7, color: '#374151', marginBottom: 12 }}>
                  {m.intro}
                </div>
              )}
              {m.sections.map((sec, i) => (
                <div key={i} style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: TEXT }}>{sec.heading}</div>
                  <div style={{ fontSize: 12.5, lineHeight: 1.7, color: '#374151', marginTop: 3 }}>{sec.body}</div>
                </div>
              ))}
            </div>
          ))}

          <div style={{ ...eyebrow, marginBottom: 10 }}>Delivery History</div>
          {doc.sessions.length === 0 ? (
            <p style={{ fontSize: 12, color: MUTED, marginBottom: 26 }}>No deliveries recorded yet.</p>
          ) : (
            <table className="gl-ctable" style={{ marginBottom: 26 }}>
              <thead><tr><th>Date</th><th>Topics</th><th style={{ width: 120 }}>Audience</th></tr></thead>
              <tbody>
                {doc.sessions.map((sess, i) => (
                  <tr key={i}>
                    <td style={{ fontSize: 12, color: TEXT }}>{fmtDate(sess.deliveredAt)}</td>
                    <td style={{ fontSize: 12, color: TEXT }}>{sess.topics.join(', ') || '-'}</td>
                    <td style={{ fontSize: 12, color: TEXT }}>{sess.audienceCount} attendees</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 18, marginTop: 34, fontSize: 10, color: MUTED, lineHeight: 1.6 }}>
            Generated {fmtDate(doc.generatedAt)}. This pack is security-awareness guidance prepared by Greyline for the organisation named above,
            personalised from Greyline&rsquo;s monitoring records for that organisation. It is not a certification of staff competence and not legal advice.
            It contains no personal information about individual employees.
          </div>
          <div style={{ marginTop: 12, display: 'flex', justifyContent: 'space-between', fontSize: 11, color: MUTED }}>
            <div><span style={{ fontWeight: 600, color: NAVY }}>Greyline Group</span>&nbsp;&nbsp;&middot;&nbsp;&nbsp;www.example.com&nbsp;&nbsp;&middot;&nbsp;&nbsp;admin@example.com</div>
            <div>Confidential to {doc.company}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
