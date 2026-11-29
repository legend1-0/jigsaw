// No accounts (PD-5): this phone keeps a random id, a name and a character.

const KEY = { id: 'jigsaw.player', name: 'jigsaw.name', avatar: 'jigsaw.avatar' };

// crypto.randomUUID needs https; getRandomValues works on plain http too.
function randomId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function read(k) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function write(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}

let memoryId = null;
export function playerId() {
  let id = read(KEY.id);
  if (!id) {
    id = memoryId || randomId();
    memoryId = id;
    write(KEY.id, id);
  }
  return id;
}

export const getName = () => read(KEY.name) || '';
export const setName = (n) => write(KEY.name, n.trim().slice(0, 24));

export function getAvatar() {
  try {
    return JSON.parse(read(KEY.avatar)) || null;
  } catch {
    return null;
  }
}
export const setAvatar = (a) => write(KEY.avatar, JSON.stringify(a));
