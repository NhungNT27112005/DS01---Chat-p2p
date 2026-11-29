import MessageTime, { useMessageTimeClock } from './MessageTime.jsx';
import { useEffect, useRef, useState } from 'react';
import { createGroupChat } from './services/groupChat.js';
import { createGroupStorage } from './services/groupStorage.js';
import { chatClient } from './services/chat.js';

const deliveryText = (deliveries, peerName = id => id) => deliveries.map(d =>
  `${peerName(d.receiverId)}: ${d.status === 'received' ? 'đã nhận' : d.status === 'waiting' ? 'chờ đồng bộ khi online' : d.status === 'pending' ? 'đang gửi' : `lỗi (${d.error})`}`
).join(' · ');

export default function GroupChatPanel({ currentPeer, onlinePeers, peerName = id => id }) {
  const now = useMessageTimeClock();
  const service = useRef(null);
  const [revision, refresh] = useState(0);
  const [groupId, setGroupId] = useState('');
  const [name, setName] = useState('');
  const [members, setMembers] = useState([]);
  const [content, setContent] = useState('');
  const [memberId, setMemberId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const peerId = currentPeer.peerId;
  const knownGroupsKey = (service.current?.listGroups() ?? []).map(g => g.groupId + ':' + g.version).join(',');
  const relayReady = chatClient.getState().relayReady;
  const onlineKey = onlinePeers.map(p => p.peerId).sort().join(',');

  useEffect(() => {
    let active = true;
    const changed = () => { if (active) refresh(n => n + 1); };
    let transport;
    try {
      let chat;
      transport = chatClient.createGroupTransport(async (envelope, sender) => {
        const ack = await chat.receive(envelope, sender);
        changed();
        return ack;
      });
      chat = createGroupChat({ peerId, sendToPeer: transport.sendToPeer, timeoutMs: 20000, onChange: changed, isOnline: id => chatClient.getState().onlinePeers.some(p => p.peerId === id),
        storage: createGroupStorage(localStorage, peerId) });
      service.current = chat;
      changed();
    } catch (e) { setError(`Không mở được chat nhóm: ${e.message}`); }
    return () => { active = false; service.current = null; transport?.close(); };
  }, [peerId]);

  // A creator re-announces snapshots when a peer registers/reconnects.
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const results = await service.current?.reconnect();
        if (active) {
          refresh(n => n + 1);
          const failures = results?.filter(r => r.error || r.deliveries?.some(d => d.status === 'failed'));
          if (failures?.length) setNotice('Một số nhóm chưa đồng bộ được. Mở tab của người tạo rồi bấm Đồng bộ nhóm.');
        }
      } catch (e) { if (active) setError(e.message); }
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [peerId, onlineKey, relayReady, knownGroupsKey]);

  const groups = service.current?.listGroups() ?? [];
  const selected = groups.find(g => g.groupId === groupId) ?? groups[0];
  const history = selected ? service.current?.getHistory(selected.groupId) ?? [] : [];
  const messagesRef = useRef(null);
  useEffect(() => {
    const box = messagesRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [selected?.groupId, history.length]);
  const candidates = onlinePeers.filter(p => p.peerId !== peerId);
  void revision;

  async function run(action) {
    setError(''); setNotice(''); setBusy(true);
    try { await action(service.current); }
    catch (e) { setError(e.message); }
    finally { refresh(n => n + 1); setBusy(false); }
  }
  function summarize(result) {
    const failed = result.deliveries.filter(d => d.status === 'failed');
    const waiting = result.deliveries.some(d => d.status === 'waiting');
    setNotice(failed.length ? `Đã lưu; ${deliveryText(result.deliveries, peerName)}` : waiting ? 'Đã gửi cho các thành viên online. Thành viên offline sẽ tự đồng bộ khi quay lại.' : 'Đã hoàn tất và nhận ACK từ các thành viên.');
  }

  return <section className="group-demo">
    <h2>Chat nhóm thử nghiệm</h2>
    <p className="demo-note">Chat nhóm qua DIRECT/RELAY. Mỗi người mở cùng URL ứng dụng và đăng ký một Peer ID khác nhau; có thể dùng các máy khác nhau.</p>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <div className="group-layout">
      <aside>
        <h3>Tạo nhóm</h3>
        <form onSubmit={e => { e.preventDefault(); run(async chat => {
          const result = await chat.createGroup(name, members);
          setGroupId(result.group.groupId); setName(''); setMembers([]); summarize(result);
        }); }}>
          <label>Tên nhóm<input value={name} maxLength={200} onChange={e => setName(e.target.value)} placeholder="Nhóm học tập" required /></label>
          <fieldset disabled={busy}><legend>Chọn thành viên đang online</legend>
            {!candidates.length && <p>Mở tab khác và đăng ký peer để chọn.</p>}
            {candidates.map(p => <label className="member-choice" key={p.peerId}>
              <input type="checkbox" checked={members.includes(p.peerId)} onChange={e => setMembers(old => e.target.checked ? [...old, p.peerId] : old.filter(id => id !== p.peerId))} />
              {p.displayName} ({p.peerId})
            </label>)}
          </fieldset>
          <button disabled={busy || !service.current || !name.trim() || !members.length}>Tạo nhóm</button>
        </form>
        <h3>Nhóm của bạn ({groups.length})</h3>
        {!groups.length && <p>Chưa có nhóm. Tạo nhóm hoặc đợi lời mời từ tab khác.</p>}
        <nav className="group-list" aria-label="Danh sách nhóm">{groups.map(g =>
          <button key={g.groupId} className={selected?.groupId === g.groupId ? 'selected' : ''} onClick={() => setGroupId(g.groupId)}>{g.name} ({g.members.length})</button>
        )}</nav>
        <button disabled={busy || !service.current} onClick={() => run(async chat => {
          const results = await chat.reconnect();
          const failed = results.filter(r => r.error || r.deliveries?.some(d => d.status === 'failed'));
          setNotice(failed.length ? 'Có peer chưa phản hồi. Kiểm tra các tab và thử đồng bộ lại.' : 'Đã đồng bộ nhóm.');
        })}>Đồng bộ nhóm</button>
      </aside>
      <div className="conversation">
        {!selected ? <p>Chọn hoặc tạo một nhóm để bắt đầu.</p> : <>
          <h3>{selected.name}</h3>
          <p className="muted">Phiên bản {selected.version} · Người tạo: {peerName(selected.createdBy)}</p>
          <div className="member-list">{selected.members.map(id => <span key={id} title={id}>{peerName(id)}
            {selected.createdBy === peerId && id !== peerId && <button disabled={busy} aria-label={`Xóa ${id}`} onClick={() => run(async chat => summarize(await chat.updateMembers(selected.groupId, { remove: [id] })))}>×</button>}
          </span>)}</div>
          {selected.createdBy === peerId && <form className="inline-form" onSubmit={e => { e.preventDefault(); run(async chat => {
            summarize(await chat.updateMembers(selected.groupId, { add: [memberId.trim()] })); setMemberId('');
          }); }}><input aria-label="Peer ID cần thêm" placeholder="Peer ID cần thêm" value={memberId} onChange={e => setMemberId(e.target.value)} /><button disabled={busy || !memberId.trim()}>Thêm thành viên</button></form>}
          <div className="messages" ref={messagesRef} aria-label="Lịch sử tin nhắn" aria-live="polite">
            {!history.length && <p className="muted">Chưa có tin nhắn.</p>}
            {history.map(m => <article key={m.messageId} className={m.senderId === peerId ? 'message mine' : 'message'}>
              <small><strong>{m.senderId === peerId ? 'Bạn' : peerName(m.senderId)}</strong> · <MessageTime timestamp={m.timestamp} now={now} /></small>
              <p>{m.content}</p>
              {m.direction === 'out' && <><small>{deliveryText(m.deliveries, peerName) || 'Nhóm chưa có người nhận khác'}</small>
                {m.deliveries.some(d => d.status === 'failed') && <button disabled={busy} onClick={() => run(async chat => summarize(await chat.retryMessage(m.messageId)))}>Thử gửi lại</button>}
              </>}
            </article>)}
          </div>
          <form className="inline-form" onSubmit={e => { e.preventDefault(); const text = content; run(async chat => {
            const result = await chat.sendGroupMessage(selected.groupId, text); setContent(''); summarize(result);
          }); }}><input aria-label="Nội dung tin nhắn" placeholder="Nhập tin nhắn…" value={content} onChange={e => setContent(e.target.value)} maxLength={4000} /><button disabled={busy || !content.trim()}>Gửi</button></form>
        </>}
      </div>
    </div>
  </section>;
}
