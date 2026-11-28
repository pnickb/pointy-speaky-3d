import React, { memo, useEffect, useState } from 'react';
import { formatTimeInTimeZone, formatUtcOffsetLabel } from '../utils/timezone';

/**
 * Observer-local clock. Owns its own 1 s tick so the rest of the app does not
 * re-render every second.
 */
function HeaderClock({ timeZone }: { timeZone: string }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    // Align ticks to wall-clock second boundaries so the display doesn't lag up to 1 s.
    let interval: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(() => {
      setNow(new Date());
      interval = setInterval(() => setNow(new Date()), 1000);
    }, 1000 - (Date.now() % 1000));
    return () => {
      clearTimeout(timeout);
      if (interval) clearInterval(interval);
    };
  }, []);

  return (
    <div className="flex items-center gap-1.5 ml-2">
      <span className="live-dot" />
      <span className="font-mono text-xs text-slate-300">
        {formatTimeInTimeZone(now, timeZone)} {formatUtcOffsetLabel(now, timeZone)}
      </span>
    </div>
  );
}

export default memo(HeaderClock);
