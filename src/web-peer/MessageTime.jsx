import { useEffect, useState } from 'react';
import { formatMessageTime } from './services/messageTime.js';

export function useMessageTimeClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export default function MessageTime({ timestamp, now }) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  return <time dateTime={date.toISOString()}
    title={`${date.toLocaleString('vi-VN')} · Giờ máy người gửi`}>
    {formatMessageTime(timestamp, now)}
  </time>;
}
