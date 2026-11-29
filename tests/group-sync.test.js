import test from 'node:test';
import assert from 'node:assert/strict';
import { createGroupChat } from '../src/web-peer/services/groupChat.js';
import { orderMessages } from '../src/shared/protocol.js';

function network() {
  const peers = {}, stores = {}, offline = new Set(), received = {}, calls = [];
  function boot(id) {
    received[id] = [];
    peers[id] = createGroupChat({ peerId: id, retries: 0, timeoutMs: 100,
      isOnline: to => !!peers[to] && !offline.has(to),
      storage: { load: () => structuredClone(stores[id] ?? null), save: s => { stores[id] = structuredClone(s); } },
      onMessage: m => received[id].push(m),
      sendToPeer: async (to,m) => {
        calls.push({ from: id, to, type: m.type });
        if (offline.has(to)) throw new Error('PEER_OFFLINE');
        return { ...await peers[to].receive(m,id), deliveryMode: 'RELAY' };
      }
    });
    return peers[id];
  }
  ['a','b','c','d'].forEach(boot);
  return { peers, stores, offline, received, calls, boot };
}

test('group causal order ignores skewed wall clocks, including reply and reload', async () => {
  const n=network(), { group:g }=await n.peers.a.createGroup('ABC',['b','c']);
  const now=Date.now;
  try {
    Date.now=()=>99999999;
    await n.peers.a.sendGroupMessage(g.groupId,'hi');
    Date.now=()=>100;
    await n.peers.b.sendGroupMessage(g.groupId,'Ok');
    await n.peers.b.sendGroupMessage(g.groupId,'=)))');
  } finally { Date.now=now; }
  for(const p of Object.values(n.peers).slice(0,3)) assert.deepEqual(p.getHistory(g.groupId).map(m=>m.content),['hi','Ok','=)))']);
  assert.deepEqual(n.boot('c').getHistory(g.groupId).map(m=>m.content),['hi','Ok','=)))']);
});

test('offline does not fail online deliveries; restarted recipient pulls missing originals and confirms durable receipt', async () => {
  const n=network(), { group:g }=await n.peers.a.createGroup('ABC',['b','c']);
  n.offline.add('c');
  const first=await n.peers.a.sendGroupMessage(g.groupId,'one');
  assert.deepEqual(first.deliveries.map(d=>d.status),['received','waiting']);
  await n.peers.a.sendGroupMessage(g.groupId,'two');
  await n.peers.b.sendGroupMessage(g.groupId,'reply');
  assert.deepEqual(n.peers.b.getHistory(g.groupId).map(m=>m.content),['one','two','reply']);
  assert.equal(n.peers.c.getHistory(g.groupId).length,0);
  n.boot('a'); n.boot('c'); n.offline.delete('c');
  await n.peers.c.reconnect();
  assert.deepEqual(n.peers.c.getHistory(g.groupId).map(m=>m.content),['one','two','reply']);
  assert.ok(n.peers.a.getHistory(g.groupId).every(m=>m.deliveries.every(d=>d.status==='received')));
  await n.peers.c.reconnect();
  assert.equal(n.received.c.length,3);
  assert.equal(n.peers.c.getHistory(g.groupId).length,3);
});

test('member added later cannot pull past messages; removed member cannot pull anything', async () => {
  const n=network(), { group:g }=await n.peers.a.createGroup('ABC',['b','c']);
  n.offline.add('c');
  await n.peers.a.sendGroupMessage(g.groupId,'old');
  await n.peers.a.updateMembers(g.groupId,{add:['d']});
  await n.peers.d.reconnect();
  assert.equal(n.peers.d.getHistory(g.groupId).length,0);
  n.offline.delete('c');
  await n.peers.c.reconnect();
  assert.equal(n.peers.c.getHistory(g.groupId)[0].content,'old');
  await n.peers.a.updateMembers(g.groupId,{remove:['c']});
  const request={type:'GROUP_CATCHUP_REQUEST',messageId:'req',groupId:g.groupId,sessionId:g.groupId,senderId:'c',receiverId:'a',groupVersion:3,cursor:0};
  await assert.rejects(n.peers.a.receive(request,'c'),/SYNC_FORBIDDEN/);
});

test('Lamport values order private replies independently of sender wall clocks', () => {
  const hi={senderId:'nhung',messageId:'1',logicalTime:1,timestamp:99999};
  const ok={senderId:'thai',messageId:'2',logicalTime:3,timestamp:1};
  const smile={senderId:'thai',messageId:'3',logicalTime:4,timestamp:2};
  assert.deepEqual(orderMessages([smile,ok,hi]),[hi,ok,smile]);
});

test('reconnecting peer sorts Nhung before Thai even when Thai history arrives first and timestamps disagree', async () => {
  const n=network(), { group:g }=await n.peers.a.createGroup('ABC',['b','c']);
  n.offline.add('c');
  const now=Date.now;
  try {
    Date.now=()=>12*3600000+37*60000+36000;
    await n.peers.a.sendGroupMessage(g.groupId,'Nhung first');
    Date.now=()=>12*3600000+35*60000+5000;
    await n.peers.b.sendGroupMessage(g.groupId,'Thai reply');
  } finally { Date.now=now; }
  const nhung=n.peers.a.getHistory(g.groupId).find(m=>m.content==='Nhung first');
  const thai=n.peers.b.getHistory(g.groupId).find(m=>m.content==='Thai reply');
  assert.ok(nhung.logicalTime<thai.logicalTime);
  n.boot('c'); n.offline.delete('c');
  const wire=m=>{const {direction,deliveries,displayOrder,...rest}=m;return {...rest,receiverId:'c'};};
  await n.peers.c.receive(wire(thai),'b');
  await n.peers.c.receive(wire(nhung),'a');
  assert.deepEqual(n.peers.c.getHistory(g.groupId).map(m=>m.content),['Nhung first','Thai reply']);
  assert.deepEqual(n.boot('c').getHistory(g.groupId).map(m=>m.content),['Nhung first','Thai reply']);
});