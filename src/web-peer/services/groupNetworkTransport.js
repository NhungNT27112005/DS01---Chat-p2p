import { validatePacket } from '../../shared/protocol.js';
// Reuses the private connection manager; groupChat owns bounded retries.
export function createGroupNetworkTransport({ peerId, manager, onReceive, isOnline,
  isCurrent = () => true, timeoutMs = 18000 }) {
  const pending = new Map();
  let closed = false;
  const packet = (type, to, sessionId, content) => ({ version: 1, type,
    messageId: crypto.randomUUID(), sessionId, senderId: peerId, receiverId: to,
    sequence: 1, timestamp: Date.now(), deliveryMode: 'DIRECT', content: JSON.stringify(content) });
  const stop = manager.onMessage(async ({ peerId: sender, message: m, deliveryMode }) => {
    if (closed || !isCurrent() || !validatePacket(m) || !['GROUP_RPC', 'GROUP_RPC_ACK'].includes(m?.type) ||
        m.senderId !== sender || m.receiverId !== peerId || m.deliveryMode !== deliveryMode) return;
    let body;
    try { body = JSON.parse(m.content); } catch { return; }
    if (m.type === 'GROUP_RPC_ACK') {
      const request = pending.get(body.requestId);
      if (!request || request.receiverId !== sender || request.sessionId !== m.sessionId ||
          body.ack?.messageId !== request.messageId) return;
      clearTimeout(request.timer); pending.delete(body.requestId);
      request.resolve({ ...body.ack, deliveryMode });
      return;
    }
    let ack;
    try {
      if (!body || body.senderId !== sender || body.receiverId !== peerId || body.sessionId !== m.sessionId) throw new Error('INVALID_GROUP_ENVELOPE');
      ack = await onReceive(body, sender);
    } catch (error) { ack = { ok: false, messageId: body?.messageId, error: error.message }; }
    if (closed || !isCurrent()) return;
    try {
      await manager.sendToPeer(packet('GROUP_RPC_ACK', sender, m.sessionId, { requestId: m.messageId, ack }),
        { preferRelay: deliveryMode === 'RELAY' });
    } catch { /* Missing application ACK is handled by the sender's bounded retry. */ }
  });
  return {
    sendToPeer(receiverId, envelope) {
      if (closed || !isCurrent()) return Promise.reject(new Error('SESSION_ENDED'));
      if (!isOnline(receiverId)) return Promise.reject(new Error('PEER_OFFLINE'));
      const m = packet('GROUP_RPC', receiverId, envelope.sessionId, envelope);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(m.messageId); reject(new Error('GROUP_ACK_TIMEOUT')); }, timeoutMs);
        pending.set(m.messageId, { receiverId, sessionId: m.sessionId, messageId: envelope.messageId, resolve, reject, timer });
        manager.sendToPeer(m).catch(error => {
          if (!pending.has(m.messageId)) return;
          clearTimeout(timer); pending.delete(m.messageId); reject(error);
        });
      });
    },
    close() {
      closed = true; stop();
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('SESSION_ENDED')); }
      pending.clear();
    }
  };
}
