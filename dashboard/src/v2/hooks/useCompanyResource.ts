import { useCallback, useEffect, useRef, useState } from 'react';

// Shared load-state scaffold for company-scoped panels: a mounted-guarded
// fetch with loading/error state and a stable refresh(). Each effect pass gets
// its own `run` flag; changing a dep (e.g. companyId) flips the previous run
// inactive so a slow in-flight fetch can't overwrite the new selection.
export function useCompanyResource<T>(
  loader: () => Promise<T>,
  deps: unknown[],
  initial: T,
  errorMessage = 'Could not load data',
) {
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Track the latest loader closure so refresh() always fetches with current deps.
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const runRef = useRef<{ active: boolean }>({ active: false });

  const refresh = useCallback(() => {
    const run = runRef.current;
    loaderRef.current()
      // Clear on success: panels render `error ? <error> : <data>`, so a stale
      // error from an earlier failure would hide the rows that just loaded.
      .then((d) => { if (run.active) { setData(d); setError(''); setLoading(false); } })
      .catch(() => { if (run.active) { setError(errorMessage); setLoading(false); } });
  }, [errorMessage]);

  useEffect(() => {
    const run = { active: true };
    runRef.current = run;
    // A failure against the previous company must not render as an error over
    // the newly selected one while its fetch is in flight.
    setError('');
    refresh();
    return () => { run.active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, setData, loading, error, refresh };
}
