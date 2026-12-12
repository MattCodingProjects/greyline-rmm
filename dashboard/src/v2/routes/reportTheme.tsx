// Shared chrome for the printable PDF report routes (POPIA, post-incident,
// scan, email digest, training pack). Greyline document palette — navy + accent
// blue, matching the proposal/quote design.
export const NAVY = '#0D1B2A';
export const ACCENT = '#4A90D9';
export const TEXT = '#1A1A2E';
export const MUTED = '#6B7280';
export const BORDER = '#E2E8F0';
export const OFFWHITE = '#F4F6F9';

// The @media print rules shared by every report's inline <style> block. This is
// the fuller variant (it also pins .gl-page margin); the per-report table rules
// (.gl-ctable / .gl-etable / .gl-ftable) stay local since their class differs.
export const PRINT_CSS = `
        @media print {
          .gl-no-print { display: none !important; }
          body { background: #fff !important; }
          .gl-desk { background: #fff !important; padding: 0 !important; }
          .gl-page { box-shadow: none !important; margin: 0 auto !important; }
        }`;

// The "Print / Save PDF" control every report renders inside its .gl-no-print bar.
export function PrintButton() {
  return (
    <button onClick={() => window.print()} style={{ fontSize: 12, padding: '8px 16px', border: `1px solid ${ACCENT}`, color: ACCENT, background: '#fff', borderRadius: 6, cursor: 'pointer' }}>Print / Save PDF</button>
  );
}

// en-ZA long date (e.g. "3 July 2026") used for report dates.
export function formatReportDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' });
}
