const DAY = 24 * 60 * 60 * 1000;

// Elapsed durations: a week is 7 days, a month 30 days, a year 365 days.
export function formatMessageTime(timestamp, now = Date.now()) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  const days = Math.max(0, now - date.getTime()) / DAY;
  if (days >= 365) return `${Math.floor(days / 365)} năm trước`;
  if (days >= 30) return `${Math.floor(days / 30)} tháng trước`;
  if (days >= 7) return `${Math.floor(days / 7)} tuần trước`;
  if (days >= 1) return `${Math.floor(days)} ngày trước`;
  return date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
}
