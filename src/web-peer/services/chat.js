import { signalingSocket, registerPeer, request } from './signaling.js';
import { createGroupNetworkTransport } from './groupNetworkTransport.js';
import { createConnectionManager } from './connection-manager.js';
import { createReliableService } from './reliable.js';
import { createHistory, browserStorage } from './history.js';
import { createChatMessage, createAckMessage } from '../../shared/messages.js';
import { validatePacket, messageKey, orderMessages } from '../../shared/protocol.js';

export function createChatClient({ socket = signalingSocket, manager = createConnectionManager(), reliable = createReliableService(), storage = browserStorage('localStorage'), sessionStorage = browserStorage('sessionStorage') } = {}) {
  let state = { connectionStatus: 'Đang kết nối signaling...', registrationStatus: '', currentPeer: null, onlinePeers: [], messages: [], routes: {}, relayReady: false, error: '' };
  const listeners = new Set();
  let seen = new Set();
  let owner = null;
  let desired = null;
  let logicalClock = 0;
  let messageSession = crypto.randomUUID();
  let epoch = 0;
  let stops = [];
  let ticketTimer;
  const sequences = new Map();
  try { desired = JSON.parse(sessionStorage?.getItem('ds01:identity') || 'null'); } catch { /* Private browsing may disable storage. */ }
  const publish = changes => { state = { ...state, ...changes }; for (const fn of listeners) fn(); };
  const history = createHistory({ storage, onError: message => publish({ error: message }) });
  const persist = () => { if (owner) history.save(owner, state.messages, seen); };
  // Local display positions do not trust the sender's wall clock. Delivery ACKs
  // retain the position; only a newly appended message receives a new one.
  const setMessages = messages => {
    let position = Math.max(0, ...messages.map(m => Number.isSafeInteger(m.localOrder) ? m.localOrder : 0));
    const positioned = messages.map(m => Number.isSafeInteger(m.localOrder) && m.localOrder > 0
      ? m : { ...m, localOrder: ++position });
    publish({ messages: orderMessages(positioned).slice(-2000) });
    persist();
  };
  const updateDelivery = (packet, status, error = null, deliveryMode = null) => {
    setMessages(state.messages.map(row => {
      if (row.senderId !== packet.senderId || row.messageId !== packet.messageId || row.sessionId !== packet.sessionId || !row.deliveries?.[packet.receiverId]) return row;
      const old = row.deliveries[packet.receiverId];
      if (old.status === 'RECEIVED' || (['SENT', 'FORWARDED'].includes(status) && old.status === 'FAILED')) return row;
      return { ...row, deliveries: { ...row.deliveries, [packet.receiverId]: { status, error, deliveryMode: deliveryMode || old.deliveryMode } } };
    }));
  };
  const nextSequence = conversation => { const next = (sequences.get(conversation) || 0) + 1; sequences.set(conversation, next); return next; };
  const invalidateSession = () => {
    epoch++;
    if (owner) reliable.cancelPendingMessages(owner);
    setMessages(state.messages.map(row => ({ ...row, deliveries: row.deliveries ? Object.fromEntries(Object.entries(row.deliveries).map(([id, item]) => [id, ['SENDING', 'SENT', 'FORWARDED'].includes(item.status) ? { ...item, status: 'FAILED', error: 'Phiên peer đã kết thúc.' } : item])) : undefined })));
    manager.stop();
  };
  const receive = async ({ peerId, message, deliveryMode }) => {
    if (!state.currentPeer || !validatePacket(message) || message.senderId !== peerId || message.receiverId !== owner || message.deliveryMode !== deliveryMode) return;
    if (['GROUP_RPC', 'GROUP_RPC_ACK'].includes(message.type)) return; // Group adapter handles these; never enter private history.
    if (message.type === 'ACK') {
      const row = state.messages.find(row => row.messageId === message.ackFor && row.senderId === owner && row.sessionId === message.sessionId && row.deliveries?.[peerId]);
      if (!row) return;
      reliable.acknowledgeMessage(message);
      updateDelivery({ ...row, receiverId: peerId }, 'RECEIVED', null, deliveryMode);
      return;
    }
    logicalClock = Math.max(logicalClock, message.logicalTime || 0) + 1;
    const key = messageKey(message);
    if (!seen.has(key)) {
      seen.add(key);
      if (seen.size > 10000) seen.delete(seen.values().next().value);
      setMessages([...state.messages, { ...message, logicalTime: message.logicalTime || logicalClock, localOrder: undefined }]);
    }
    // ACK again for duplicates, after the message has entered local history.
    const ack = createAckMessage({ senderId: owner, receiverId: peerId, sessionId: message.sessionId, ackFor: message.messageId });
    try { await manager.sendToPeer(ack, { preferRelay: deliveryMode === 'RELAY' }); }
    catch (error) { publish({ error: `Không thể gửi ACK: ${error.message}` }); }
  };
  const dispatch = (packet, version) => reliable.sendReliable(packet, async (copy, { attempt }) => {
    if (version !== epoch || copy.senderId !== owner || !state.currentPeer) throw new Error('Phiên đã kết thúc.');
    if (!state.onlinePeers.some(peer => peer.peerId === copy.receiverId)) throw new Error('Peer đích đang offline.');
    const result = await manager.sendToPeer(copy, { preferRelay: attempt > 0 });
    if (version === epoch) updateDelivery(copy, result.deliveryMode === 'RELAY' ? 'FORWARDED' : 'SENT', null, result.deliveryMode);
    return result;
  }, (failed, reason) => { if (version === epoch) updateDelivery(failed, 'FAILED', reason); }).catch(error => { if (version === epoch) updateDelivery(packet, 'FAILED', error.message); });
  const onConnect = () => {
    publish({ connectionStatus: 'Đã kết nối signaling' });
    if (desired) registerPeer(desired.peerId, desired.displayName);
  };
  const onDisconnect = () => {
    invalidateSession(); manager.start();
    publish({ connectionStatus: 'Mất kết nối signaling; đang kết nối lại...', currentPeer: null, onlinePeers: [], routes: {}, relayReady: false });
  };
  const onRegistered = result => {
    publish({ registrationStatus: result.message });
    if (!result.ok) return;
    epoch++; messageSession = crypto.randomUUID(); sequences.clear();
    owner = result.peer.peerId;
    const loaded = history.load(owner);
    logicalClock = Math.max(0, ...loaded.messages.map((m,i) => m.logicalTime || i + 1));
    loaded.messages = loaded.messages.map((m,i) => ({ ...m, logicalTime: m.logicalTime || i + 1 }));
    seen = new Set([...loaded.seen, ...loaded.messages.filter(m => m.senderId !== owner).map(messageKey)]);
    publish({ currentPeer: result.peer, messages: loaded.messages, error: '', routes: {} });
    desired = { peerId: result.peer.peerId, displayName: result.peer.displayName };
    try { sessionStorage?.setItem('ds01:identity', JSON.stringify(desired)); } catch { /* Identity remains in memory. */ }
    manager.setIdentity(owner, result.relayToken).catch(error => publish({ error: error.message }));
  };
  const onPeers = peers => {
    for (const old of state.onlinePeers) if (!peers.some(peer => peer.peerId === old.peerId)) manager.peerOffline(old.peerId);
    publish({ onlinePeers: peers, routes: Object.fromEntries(Object.entries(state.routes).filter(([id]) => peers.some(peer => peer.peerId === id))) });
  };
  return {
    getState: () => state,
    getIdentity: () => desired,
    createGroupTransport(onReceive) {
      if (!state.currentPeer) throw new Error('ChÆ°a tham gia máº¡ng.');
      const capturedOwner = owner, capturedEpoch = epoch;
      return createGroupNetworkTransport({ peerId: capturedOwner, manager, onReceive,
        isCurrent: () => owner === capturedOwner && epoch === capturedEpoch && !!state.currentPeer,
        isOnline: id => state.onlinePeers.some(p => p.peerId === id) });
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    start() {
      if (stops.length) return;
      manager.start();
      const bindings = [['connect', onConnect], ['disconnect', onDisconnect], ['connect_error', error => publish({ connectionStatus: `Lỗi kết nối: ${error.message}` })], ['peer:register:result', onRegistered], ['peers:list', onPeers]];
      bindings.forEach(([event, fn]) => socket.on(event, fn));
      stops = [() => bindings.forEach(([event, fn]) => socket.off(event, fn)), manager.onMessage(event => { receive(event).catch(error => publish({ error: error.message })); }), manager.onStateChange(event => publish({ routes: { ...state.routes, [event.peerId]: event } })), manager.relay.onStateChange(({ ready }) => publish({ relayReady: ready }))];
      ticketTimer = setInterval(async () => {
        if (!state.currentPeer || !socket.connected) return;
        try { const result = await request('peer:ticket', {}); await manager.setIdentity(owner, result.token); } catch (error) { publish({ error: error.message }); }
      }, 20 * 60 * 1000);
      if (socket.connected) onConnect(); else socket.connect();
    },
    stop() {
      clearInterval(ticketTimer); stops.forEach(stop => stop()); stops = []; invalidateSession(); socket.disconnect();
      publish({ currentPeer: null, onlinePeers: [], routes: {}, relayReady: false, connectionStatus: 'Đang kết nối signaling...' });
    },
    register(peerId, displayName) {
      if (state.currentPeer) throw new Error('Bạn đã tham gia mạng.');
      if (!socket.connected) throw new Error('Signaling đang offline.');
      desired = { peerId: peerId.trim(), displayName: displayName.trim() };
      registerPeer(desired.peerId, desired.displayName);
    },
    async connect(peerId) { if (!state.currentPeer) throw new Error('Chưa tham gia mạng.'); return manager.connect(peerId, { force: true }); },
    sendPrivate(receiverId, content) {
      if (!state.currentPeer || receiverId === owner) throw new Error('Người nhận không hợp lệ.');
      const packet = createChatMessage({ senderId: owner, receiverId, sessionId: messageSession, sequence: nextSequence(`peer:${receiverId}`), content });
      packet.logicalTime = ++logicalClock;
      setMessages([...state.messages, { ...packet, deliveries: { [receiverId]: { status: 'SENDING', deliveryMode: 'DIRECT', error: null } } }]);
      dispatch(packet, epoch);
      return packet.messageId;
    },
    clearError: () => publish({ error: '' }),
  };
}

export const chatClient = createChatClient();
