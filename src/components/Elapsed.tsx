import { useEffect, useState } from 'react';
import { formatElapsed } from '../format';

/** Time since `since`, ticking every second. Only this component re-renders. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="elapsed">{formatElapsed(now - since)}</span>;
}
