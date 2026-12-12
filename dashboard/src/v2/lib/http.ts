// Shared HTTP helpers for the v2 security lib modules.

// Unwrap a fetch Response as JSON, throwing on a non-2xx status.
export async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

// Standard headers for a JSON request body.
export const JSON_HEADERS = { 'Content-Type': 'application/json' };
