import { useEffect, useRef, useState } from 'react';
import { Avatar } from '../components/Avatar.jsx';
import { Icon } from '../components/Icon.jsx';

export function ChatSheet({ ctl, chat, players, me, onClose }) {
  const [text, setText] = useState('');
  const listRef = useRef(null);
  const byId = new Map(players.map((p) => [p.id, p]));

  useEffect(() => {
    listRef.current?.scrollTo(0, listRef.current.scrollHeight);
  }, [chat.length]);

  return (
    <section className="chat-sheet" aria-label="Chat">
      <div className="chat-head">
        <h2 style={{ fontSize: 17, fontWeight: 700 }}>Chat</h2>
        <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Close chat" style={{ width: 36, minHeight: 36 }}>
          <Icon name="x" size={18} />
        </button>
      </div>
      <ol className="chat-list" ref={listRef} aria-live="polite">
        {chat.length === 0 && <li className="chat-empty">Say hi. Messages vanish when the room ends.</li>}
        {chat.map((m) => {
          const p = byId.get(m.from);
          const mine = m.from === me;
          return (
            <li key={m.id} className={mine ? 'msg mine' : 'msg'}>
              {!mine && <Avatar avatar={p?.avatar} color={p?.color} size={26} label={p?.name || 'Player'} />}
              <div className="bubble">
                {!mine && (
                  <b style={{ color: p?.color }} className="who">
                    {p?.name || 'Someone'}
                  </b>
                )}
                {m.text}
              </div>
            </li>
          );
        })}
      </ol>
      <form
        className="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          ctl.sendChat(text);
          setText('');
        }}
      >
        <input className="input" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Message" aria-label="Message" enterKeyHint="send" />
        <button type="submit" className="btn btn-primary btn-icon" aria-label="Send" style={{ width: 48, minHeight: 48 }} disabled={!text.trim()}>
          <Icon name="send" size={18} />
        </button>
      </form>
    </section>
  );
}
