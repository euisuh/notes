import { useEffect, useState } from 'react';

const { brand: configuredBrand, tz } = document.getElementById('root').dataset;
export const brand = configuredBrand || 'notes';

export function useClock() {
  const [time, setTime] = useState('');
  useEffect(() => {
    const options = { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' };
    let formatter;
    try {
      formatter = new Intl.DateTimeFormat(undefined, { ...options, timeZone: tz || undefined });
    } catch {
      formatter = new Intl.DateTimeFormat(undefined, options);
    }
    const update = () => setTime(formatter.format(new Date()));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, []);
  return time;
}
