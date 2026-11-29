// Voice chat, phone to phone (ADR-005). Up to 4 people = up to 3 links per
// phone (a "mesh"). The server only relays the setup messages; audio never
// passes through it. A TURN relay can be added later through /api/ice.
//
// Who calls whom: for each pair, the player with the smaller id makes the
// offer. That rule means two phones never both start the same call.

const SERVER = import.meta.env.VITE_SERVER_URL || '';

/** Opus tuned for speech on mobile data: mono, ~24 kbps, no packets in silence (DTX). */
function tuneOpus(sdp) {
  const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
  if (!m) return sdp;
  const pt = m[1];
  const extra = 'usedtx=1;stereo=0;sprop-stereo=0;maxaveragebitrate=24000';
  const fmtp = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  if (fmtp.test(sdp)) return sdp.replace(fmtp, (_l, params) => `a=fmtp:${pt} ${params};${extra}`);
  return sdp.replace(m[0], `${m[0]}\r\na=fmtp:${pt} ${extra}`);
}

export class VoiceClient {
  /**
   * @param {{socket: any, me: string, onChange: () => void}} opts
   */
  constructor({ socket, me, onChange }) {
    this.socket = socket;
    this.me = me;
    this.onChange = onChange;
    this.inCall = false;
    this.muted = false;
    this.stream = null;
    this.iceServers = [];
    /** @type {Map<string, {pc: RTCPeerConnection, audio: HTMLAudioElement, pending: any[], initiator: boolean}>} */
    this.links = new Map();
    this.peers = []; // [{id, muted}] from the server

    socket.on('voice:peers', (list) => this.onPeers(list));
    socket.on('voice:signal', (msg) => this.onSignal(msg).catch((e) => console.warn('voice signal', e)));
    // The server drops us from the call when the connection breaks; rejoin.
    socket.on('connect', () => {
      if (!this.inCall) return;
      this.closeAll();
      socket.emit('voice:join');
      if (this.muted) socket.emit('voice:mute', { muted: true });
    });
  }

  get supported() {
    return !!(navigator.mediaDevices?.getUserMedia && window.RTCPeerConnection);
  }

  async join() {
    if (this.inCall) return;
    if (!this.supported) throw new Error(window.isSecureContext ? 'This browser cannot do voice.' : 'Voice needs https (open the tunnel link, not the http address).');
    const ice = await fetch(`${SERVER}/api/ice`).then((r) => r.json()).catch(() => ({ iceServers: [] }));
    this.iceServers = ice.iceServers || [];
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false,
    });
    // Phones can kill the mic when the app goes to the background.
    for (const t of this.stream.getAudioTracks()) t.onended = () => this.leave('Microphone stopped. Tap Join voice again.');
    this.inCall = true;
    this.muted = false;
    this.socket.emit('voice:join');
    this.onChange();
  }

  leave(reason) {
    if (!this.inCall) return;
    this.inCall = false;
    this.closeAll();
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.stream = null;
    this.socket.emit('voice:leave');
    this.lastError = reason || null;
    this.onChange();
  }

  setMuted(muted) {
    this.muted = muted;
    for (const t of this.stream?.getAudioTracks() || []) t.enabled = !muted;
    this.socket.emit('voice:mute', { muted });
    this.onChange();
  }

  onPeers(list) {
    this.peers = list;
    if (this.inCall) {
      const ids = new Set(list.map((p) => p.id));
      for (const id of [...this.links.keys()]) if (!ids.has(id)) this.close(id);
      // Only the smaller id calls; the other side answers when the offer comes.
      for (const { id } of list) if (this.me < id && !this.links.has(id)) this.call(id);
    }
    this.onChange();
  }

  link(id, initiator) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    audio.hidden = true;
    document.body.append(audio);
    const l = { pc, audio, pending: [], initiator };
    this.links.set(id, l);
    for (const t of this.stream.getTracks()) pc.addTrack(t, this.stream);
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0] || new MediaStream([e.track]);
      audio.play().catch(() => {});
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) this.socket.emit('voice:signal', { to: id, candidate: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      // If the network changed (e.g. Wi-Fi to mobile data), the caller retries.
      if (pc.connectionState === 'failed' && l.initiator) this.offer(id, true).catch(() => {});
      this.onChange();
    };
    return l;
  }

  async call(id) {
    this.link(id, true);
    await this.offer(id, false);
  }

  async offer(id, iceRestart) {
    const l = this.links.get(id);
    if (!l) return;
    const offer = await l.pc.createOffer({ iceRestart });
    await l.pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(offer.sdp) });
    this.socket.emit('voice:signal', { to: id, description: l.pc.localDescription.toJSON() });
  }

  async onSignal({ from, description, candidate }) {
    if (!this.inCall) return;
    let l = this.links.get(from);
    if (description?.type === 'offer') {
      if (!l) l = this.link(from, false);
      await l.pc.setRemoteDescription(description);
      const answer = await l.pc.createAnswer();
      await l.pc.setLocalDescription({ type: 'answer', sdp: tuneOpus(answer.sdp) });
      this.socket.emit('voice:signal', { to: from, description: l.pc.localDescription.toJSON() });
      for (const c of l.pending.splice(0)) await l.pc.addIceCandidate(c).catch(() => {});
    } else if (description?.type === 'answer' && l) {
      await l.pc.setRemoteDescription(description);
      for (const c of l.pending.splice(0)) await l.pc.addIceCandidate(c).catch(() => {});
    } else if (candidate && l) {
      if (l.pc.remoteDescription) await l.pc.addIceCandidate(candidate).catch(() => {});
      else l.pending.push(candidate);
    }
  }

  close(id) {
    const l = this.links.get(id);
    if (!l) return;
    l.pc.close();
    l.audio.srcObject = null;
    l.audio.remove();
    this.links.delete(id);
  }

  closeAll() {
    for (const id of [...this.links.keys()]) this.close(id);
  }

  /** 'connecting' | 'connected' | 'failed' | null for a peer, from this phone's view. */
  linkState(id) {
    return this.links.get(id)?.pc.connectionState ?? null;
  }
}
