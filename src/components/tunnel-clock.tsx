import * as React from 'react';
import { createRoot } from 'react-dom/client';
import LensClock from './lens-clock';

export function mountClock(element: HTMLElement) {
  const root = createRoot(element);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  root.render(<LensClock size={260} timeZone={timeZone} interactive={false} sweep showDate={false}
    label={`Live clock showing local time in ${timeZone || 'your time zone'}`} />);
  return () => root.unmount();
}
