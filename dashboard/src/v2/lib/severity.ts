// Shared severity styling tokens for the v2 security UI.

// Tailwind text-color classes per severity, used by the on-screen panels.
export const SEV_COLOR: Record<string, string> = { CRITICAL: 'text-[#ff6369]', WARNING: 'text-[#f0b150]', INFO: 'text-slate-400' };

// Triage-class ordering weight for sorting alert/event lists.
export const CLASS_RANK: Record<string, number> = { escalate: 2, notable: 1 };

// Hex severity palette for the printable PDF reports (a lighter print variant).
export const SEV_PRINT_HEX: Record<string, string> = { CRITICAL: '#DC2626', WARNING: '#D97706', INFO: '#6B7280' };
