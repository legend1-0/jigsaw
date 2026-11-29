import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CreateFlow } from './create/CreateFlow.jsx';
import { Paid } from './Paid.jsx';
import { Avatar } from './components/Avatar.jsx';
import { playerId } from './lib/identity.js';

// The room (engine, live connection, voice) loads only when someone enters one,
// so the first screen is light on slow data.
const Room = lazy(() => import('./room/Room.jsx').then((m) => ({ default: m.Room })));

// Three screens, so a tiny router instead of a routing library.
function route(path) {
  const m = path.match(/^\/r\/([\w-]{6,40})\/?$/);
  if (m) return { name: 'room', id: m[1] };
  if (path === '/paid') return { name: 'paid' };
  return { name: 'create' };
}

export function App() {
  const [r, setR] = useState(() => route(location.pathname));
  const [toastState, setToast] = useState(null);
  const timer = useRef(null);

  useEffect(() => {
    playerId(); // this phone's id exists before anything is created
    const onPop = () => setR(route(location.pathname));
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((path, { replace = false } = {}) => {
    history[replace ? 'replaceState' : 'pushState'](null, '', path);
    setR(route(location.pathname));
  }, []);

  /** Small moments ("Chi found a corner"), optionally with that player's face. */
  const toast = useCallback((text, who) => {
    clearTimeout(timer.current);
    setToast({ text, who, key: Date.now() });
    timer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  return (
    <>
      {r.name === 'create' && <CreateFlow navigate={navigate} toast={toast} />}
      {r.name === 'paid' && <Paid navigate={navigate} />}
      {r.name === 'room' && (
        <Suspense fallback={<div className="room" />}>
          <Room key={r.id} roomId={r.id} navigate={navigate} toast={toast} />
        </Suspense>
      )}
      {toastState && (
        <div className={toastState.who ? 'toast' : 'toast plain'} key={toastState.key} role="status">
          {toastState.who && <Avatar avatar={toastState.who.avatar} color={toastState.who.color} size={26} label={toastState.who.name} />}
          {toastState.text}
        </div>
      )}
    </>
  );
}
