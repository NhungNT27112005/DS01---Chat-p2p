import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMessageTime } from '../src/web-peer/services/messageTime.js';

test('message age boundaries use minutes, days, weeks, months and years', () => {
  const now = new Date(2026, 10, 29, 12, 58, 13).getTime();
  const day = 86400000;
  assert.equal(formatMessageTime(now, now), '12:58');
  assert.equal(formatMessageTime(now + day, now), '12:58');
  assert.match(formatMessageTime(now - day + 1, now), /^\d{2}:\d{2}$/);
  for (const [days, expected] of [[1,'1 ngày trước'],[6,'6 ngày trước'],[7,'1 tuần trước'],
    [14,'2 tuần trước'],[29,'4 tuần trước'],[30,'1 tháng trước'],[60,'2 tháng trước'],
    [364,'12 tháng trước'],[365,'1 năm trước'],[730,'2 năm trước']]) {
    assert.equal(formatMessageTime(now - days * day, now), expected);
  }
  assert.equal(formatMessageTime('invalid', now), '');
});
