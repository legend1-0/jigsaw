export const SERVER = import.meta.env.VITE_SERVER_URL || '';

async function json(res) {
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(j.error?.message || j.error?.code || `Request failed (${res.status})`);
    err.code = j.error?.code;
    throw err;
  }
  return j;
}

export const getConfig = () => fetch(`${SERVER}/api/config`).then(json);

export const uploadPhoto = (blob) =>
  fetch(`${SERVER}/api/uploads`, { method: 'POST', headers: { 'content-type': blob.type }, body: blob }).then(json);

export const createRoom = (body) =>
  fetch(`${SERVER}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(json);

export const createTestRoom = (body) =>
  fetch(`${SERVER}/api/dev/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(json);

export const roomStatus = (id) => fetch(`${SERVER}/api/rooms/${encodeURIComponent(id)}`).then(json);

export const extendRoom = (id) =>
  fetch(`${SERVER}/api/rooms/${encodeURIComponent(id)}/extensions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnOrigin: location.origin }),
  }).then(json);

export const naira = (amount) => `₦${Number(amount).toLocaleString('en-NG', { maximumFractionDigits: 0 })}`;
