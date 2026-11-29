export const MAX_PACKET_BYTES = 32 * 1024;
export const MAX_CONTENT_LENGTH = 8000;
export const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 128 && value === value.trim();
export const packetKey = (m) => JSON.stringify([m.senderId, m.receiverId, m.sessionId, m.messageId]);
export const messageKey = (m) => JSON.stringify([m.senderId, m.messageId]);

export function validatePacket(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  if (m.version !== 1 || !['CHAT_MESSAGE', 'ACK', 'GROUP_RPC', 'GROUP_RPC_ACK'].includes(m.type)) return false;
  if (![m.messageId, m.sessionId, m.senderId, m.receiverId].every(isId)) return false;
  if (!['DIRECT', 'RELAY'].includes(m.deliveryMode) || !Number.isSafeInteger(m.timestamp) || m.timestamp < 0) return false;
  if (m.logicalTime !== undefined && (!Number.isSafeInteger(m.logicalTime) || m.logicalTime < 1)) return false;
  if (['GROUP_RPC', 'GROUP_RPC_ACK'].includes(m.type)) {
    if (m.groupId != null || m.sequence !== 1 || typeof m.content !== 'string' || new TextEncoder().encode(m.content).length > 24 * 1024) return false;
    try {
      const body = JSON.parse(m.content);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
      return m.type === 'GROUP_RPC'
        ? ['GROUP_MESSAGE', 'GROUP_STATE', 'GROUP_SYNC_REQUEST', 'GROUP_CATCHUP_REQUEST'].includes(body.type) && isId(body.messageId) && body.senderId === m.senderId && body.receiverId === m.receiverId && body.sessionId === m.sessionId
        : isId(body.requestId) && typeof body.ack?.ok === 'boolean' && isId(body.ack.messageId);
    } catch { return false; }
  }
  // Older private history contains groupId: null; private envelopes stay unchanged.
  if (m.groupId != null) return false;
  if (m.type === 'ACK') return isId(m.ackFor) && m.sequence === null && m.content === null;
  return Number.isSafeInteger(m.sequence) && m.sequence > 0 && typeof m.content === 'string' &&
    m.content.trim().length > 0 && m.content.length <= MAX_CONTENT_LENGTH;
}

// Sequence is authoritative within one sender/session/conversation. A missing
// message never blocks the UI; a delayed retry is inserted at its logical place.
export function compareMessages(a, b) {
  if (a.senderId === b.senderId && a.sessionId === b.sessionId && a.receiverId === b.receiverId) {
    return a.sequence - b.sequence || a.messageId.localeCompare(b.messageId);
  }
  return a.timestamp - b.timestamp || a.senderId.localeCompare(b.senderId) || a.messageId.localeCompare(b.messageId);
}

export function orderMessages(messages) {
  // A comparator mixing wall clocks and sequence is not transitive. Sort globally
  // first, then replace each sender/session's occupied slots with sequence order.
  if (messages.every(m => Number.isSafeInteger(m.logicalTime) && m.logicalTime > 0)) {
    return [...messages].sort((a,b) => a.logicalTime - b.logicalTime || a.senderId.localeCompare(b.senderId) || a.messageId.localeCompare(b.messageId));
  }
  const positioned = messages.every(m => Number.isSafeInteger(m.localOrder) && m.localOrder > 0);
  const ordered = [...messages].sort((a, b) =>
    (positioned ? a.localOrder - b.localOrder : a.timestamp - b.timestamp) || a.messageId.localeCompare(b.messageId));
  const streams = new Map();
  ordered.forEach((m, index) => {
    const key = JSON.stringify([m.senderId, m.sessionId, m.receiverId]);
    if (!streams.has(key)) streams.set(key, { indices: [], messages: [] });
    streams.get(key).indices.push(index);
    streams.get(key).messages.push(m);
  });
  for (const stream of streams.values()) {
    stream.messages.sort((a, b) => a.sequence - b.sequence || a.messageId.localeCompare(b.messageId));
    stream.indices.forEach((index, i) => { ordered[index] = stream.messages[i]; });
  }
  return ordered;
}
