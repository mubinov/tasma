import { useEffect, useState } from "react";

/** The current time, a new value each `intervalMs`. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [intervalMs]);

  return now;
}

/** The current time, a new value each minute. */
export function useMinute(): number {
  return useNow(60_000);
}
