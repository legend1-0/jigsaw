import { useEffect, useState } from 'react';
import { roomStatus } from './lib/api.js';
import { Logo } from './components/Icon.jsx';

/** After Bachs: wait for OUR server to confirm the payment (never trust the redirect). */
export function Paid({ navigate }) {
  const [msg, setMsg] = useState('Confirming your payment…');

  useEffect(() => {
    let stop = false;
    const id =
      new URLSearchParams(location.search).get('room') ||
      (() => {
        try {
          return localStorage.getItem('jigsaw.pending');
        } catch {
          return null;
        }
      })();
    if (!id) return setMsg('No puzzle to check.');
    const started = Date.now();
    (async () => {
      while (!stop) {
        const j = await roomStatus(id).catch((e) => (e.code === 'NOT_FOUND' ? { notFound: true } : null));
        if (j?.status === 'ready') {
          try {
            localStorage.removeItem('jigsaw.pending');
          } catch {}
          return navigate(`/r/${id}`, { replace: true });
        }
        if (j?.notFound) return setMsg('We could not find that puzzle.');
        const secs = (Date.now() - started) / 1000;
        if (secs > 20 * 60) return setMsg(`The payment has not confirmed. If you were charged, contact support with this code: ${id}`);
        setMsg(secs < 60 ? 'Confirming your payment…' : 'Still confirming. Bank transfers can take a few minutes. Keep this page open.');
        await new Promise((r) => setTimeout(r, secs < 60 ? 2000 : 5000));
      }
    })();
    return () => (stop = true);
  }, []);

  return (
    <div className="screen" style={{ justifyContent: 'center', alignItems: 'center', textAlign: 'center', gap: 18 }}>
      <Logo size={44} />
      <div className="loader" />
      <h1 className="screen-title" style={{ marginTop: 0 }}>Almost there</h1>
      <p className="lede" style={{ marginTop: 0 }}>{msg}</p>
      <p className="muted" style={{ fontSize: 14 }}>Your room opens as soon as the payment is confirmed.</p>
    </div>
  );
}
