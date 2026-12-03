import * as React from 'react';
import { createRoot } from 'react-dom/client';
import LensClock from './lens-clock';

export function mountClock(element: HTMLElement) {
  const root = createRoot(element);
  root.render(<LensClock size={260} interactive={false} sweep showDate={false} />);
  return () => root.unmount();
}
