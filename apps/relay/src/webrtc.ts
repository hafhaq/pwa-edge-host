export interface RtcSignalPayload {
  kind: 'offer' | 'answer' | 'ice';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export interface IncomingFileTransfer {
  id: string;
  fromId: string;
  fromName: string;
  name: string;
  size: number;
  mime: string;
  blob?: Blob;
  url: string;
  receivedAt: string;
}

export interface FileProgressEvent {
  id: string;
  name: string;
  direction: 'send' | 'receive';
  percent: number;
}

export interface WebRtcCallbacks {
  sendSignal: (toClientId: string, signal: RtcSignalPayload) => void;
  onStatusChange: (connectedCount: number, totalPeers: number, stateLabel: string) => void;
  onRemoteVideo: (peerId: string, peerName: string, stream: MediaStream | null) => void;
  onFileProgress: (progress: FileProgressEvent | null) => void;
  onFileReceived: (file: IncomingFileTransfer) => void;
  onError: (message: string) => void;
}

export interface PeerDiagnostics {
  peerId: string;
  peerName: string;
  connectionState: string;
  iceConnectionState: string;
  signalingState: string;
  dataChannelState: string;
  localCandidates: { host: number; srflx: number; relay: number };
  remoteCandidates: { host: number; srflx: number; relay: number };
  hasRemoteAudio: boolean;
  hasRemoteVideo: boolean;
}

interface PeerConnectionEntry {
  peerId: string;
  peerName: string;
  pc: RTCPeerConnection;
  dataChannel: RTCDataChannel | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingIce: RTCIceCandidateInit[];
  localCandidates: { host: number; srflx: number; relay: number };
  remoteCandidates: { host: number; srflx: number; relay: number };
  hasRemoteAudio: boolean;
  hasRemoteVideo: boolean;
  audioEl: HTMLAudioElement;
  videoStream: MediaStream | null;
}

interface FileMetaMessage {
  kind: 'file-start' | 'file-end';
  id: string;
  name?: string;
  size?: number;
  mime?: string;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const FILE_CHUNK_SIZE = 16 * 1024;
const MAX_BUFFERED_AMOUNT = 512 * 1024;

export class WebRtcMesh {
  private readonly selfId: string;
  private readonly callbacks: WebRtcCallbacks;
  private readonly peers = new Map<string, PeerConnectionEntry>();
  private readonly incomingBuffers = new Map<
    string,
    {
      fromId: string;
      fromName: string;
      name: string;
      size: number;
      mime: string;
      receivedBytes: number;
      chunks: ArrayBuffer[];
    }
  >();

  private iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
  private iceTransportPolicy: RTCIceTransportPolicy = 'all';
  private turnEnabled = false;
  private voiceStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private micTransmitting = false;

  constructor(selfId: string, callbacks: WebRtcCallbacks) {
    this.selfId = selfId;
    this.callbacks = callbacks;
  }

  setIceServers(servers: RTCIceServer[], turnEnabled = false): void {
    if (Array.isArray(servers) && servers.length > 0) {
      this.iceServers = servers;
      this.turnEnabled = turnEnabled;
    }
  }

  setForceRelay(force: boolean): void {
    this.iceTransportPolicy = force ? 'relay' : 'all';
  }

  isTurnEnabled(): boolean {
    return this.turnEnabled;
  }

  getDiagnostics(): PeerDiagnostics[] {
    return Array.from(this.peers.values()).map((entry) => ({
      peerId: entry.peerId,
      peerName: entry.peerName,
      connectionState: entry.pc.connectionState,
      iceConnectionState: entry.pc.iceConnectionState,
      signalingState: entry.pc.signalingState,
      dataChannelState: entry.dataChannel?.readyState ?? 'none',
      localCandidates: { ...entry.localCandidates },
      remoteCandidates: { ...entry.remoteCandidates },
      hasRemoteAudio: entry.hasRemoteAudio,
      hasRemoteVideo: entry.hasRemoteVideo,
    }));
  }

  reconnectAll(roomPeers: Array<{ clientId: string; name: string }>): void {
    for (const [peerId] of this.peers) {
      this.removePeer(peerId);
    }
    this.syncPeers(roomPeers);
  }

  isVoiceEnabled(): boolean {
    return this.voiceStream !== null;
  }

  isScreenSharing(): boolean {
    return this.screenStream !== null;
  }

  hasOpenDataChannel(): boolean {
    for (const entry of this.peers.values()) {
      if (entry.dataChannel && entry.dataChannel.readyState === 'open') {
        return true;
      }
    }
    return false;
  }

  unlockAudioPlayback(): void {
    for (const entry of this.peers.values()) {
      if (entry.audioEl.srcObject) {
        void entry.audioEl.play().catch(() => {});
      }
    }
  }

  getConnectedPeerCount(): number {
    let count = 0;
    for (const entry of this.peers.values()) {
      if (
        entry.pc.connectionState === 'connected' ||
        entry.pc.iceConnectionState === 'connected' ||
        entry.pc.iceConnectionState === 'completed' ||
        entry.dataChannel?.readyState === 'open'
      ) {
        count += 1;
      }
    }
    return count;
  }

  syncPeers(roomPeers: Array<{ clientId: string; name: string }>): void {
    const activeIds = new Set(
      roomPeers.filter((p) => p.clientId !== this.selfId).map((p) => p.clientId),
    );

    for (const [peerId] of this.peers) {
      if (!activeIds.has(peerId)) {
        this.removePeer(peerId);
      }
    }

    for (const peer of roomPeers) {
      if (peer.clientId === this.selfId) {
        continue;
      }
      if (!this.peers.has(peer.clientId)) {
        const entry = this.createPeer(peer.clientId, peer.name);
        // Deterministic initiator: higher clientId kicks off the initial offer explicitly.
        if (this.selfId > peer.clientId) {
          void this.negotiate(entry);
        }
      } else {
        const existing = this.peers.get(peer.clientId);
        if (existing) {
          existing.peerName = peer.name;
        }
      }
    }

    this.notifyStatus();
  }

  async enableVoice(openMic = false): Promise<boolean> {
    if (this.voiceStream) {
      this.setMicTransmitting(openMic);
      return true;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError('Live microphone is not supported in this browser.');
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      this.voiceStream = stream;
      this.setMicTransmitting(openMic);

      for (const entry of this.peers.values()) {
        for (const track of stream.getAudioTracks()) {
          entry.pc.addTrack(track, stream);
        }
        void this.negotiate(entry);
      }
      return true;
    } catch {
      this.callbacks.onError('Microphone permission denied for live voice.');
      return false;
    }
  }

  setMicTransmitting(active: boolean): void {
    this.micTransmitting = active;
    if (this.voiceStream) {
      for (const track of this.voiceStream.getAudioTracks()) {
        track.enabled = active;
      }
    }
  }

  disableVoice(): void {
    if (!this.voiceStream) {
      return;
    }
    const tracks = this.voiceStream.getTracks();
    for (const entry of this.peers.values()) {
      let removed = false;
      for (const sender of entry.pc.getSenders()) {
        if (sender.track && tracks.includes(sender.track)) {
          entry.pc.removeTrack(sender);
          removed = true;
        }
      }
      if (removed) {
        void this.negotiate(entry);
      }
    }
    tracks.forEach((t) => t.stop());
    this.voiceStream = null;
    this.micTransmitting = false;
  }

  async startScreenShare(): Promise<MediaStream | null> {
    if (this.screenStream) {
      return this.screenStream;
    }

    let stream: MediaStream | null = null;
    if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 24, max: 30 } },
          audio: false,
        });
      } catch {
        this.callbacks.onError('Screen share cancelled or blocked.');
        return null;
      }
    } else if (navigator.mediaDevices?.getUserMedia) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
          audio: false,
        });
      } catch {
        this.callbacks.onError(
          'Phones cannot broadcast their screen in a browser (camera fallback was denied). Phones can still watch desktop screens.',
        );
        return null;
      }
    } else {
      this.callbacks.onError('Video/screen sharing is not supported in this browser.');
      return null;
    }

    this.screenStream = stream;
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        this.stopScreenShare();
      };
      for (const entry of this.peers.values()) {
        entry.pc.addTrack(videoTrack, stream);
        void this.negotiate(entry);
      }
    }
    return stream;
  }

  stopScreenShare(): void {
    if (!this.screenStream) {
      return;
    }
    const tracks = this.screenStream.getTracks();
    for (const entry of this.peers.values()) {
      let removed = false;
      for (const sender of entry.pc.getSenders()) {
        if (sender.track && tracks.includes(sender.track)) {
          entry.pc.removeTrack(sender);
          removed = true;
        }
      }
      if (removed) {
        void this.negotiate(entry);
      }
    }
    tracks.forEach((t) => t.stop());
    this.screenStream = null;
    this.callbacks.onRemoteVideo(this.selfId, 'You', null);
  }

  async sendFileP2P(file: File): Promise<boolean> {
    const openChannels = Array.from(this.peers.values())
      .map((p) => p.dataChannel)
      .filter((dc): dc is RTCDataChannel => dc !== null && dc.readyState === 'open');

    if (openChannels.length === 0) {
      return false;
    }

    const fileId = crypto.randomUUID();
    const startMsg: FileMetaMessage = {
      kind: 'file-start',
      id: fileId,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
    };

    for (const dc of openChannels) {
      dc.send(JSON.stringify(startMsg));
    }

    const buffer = await file.arrayBuffer();
    let offset = 0;

    while (offset < buffer.byteLength) {
      const slice = buffer.slice(offset, offset + FILE_CHUNK_SIZE);
      for (const dc of openChannels) {
        if (dc.readyState !== 'open') {
          continue;
        }
        while (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
          await new Promise((r) => window.setTimeout(r, 15));
        }
        dc.send(slice);
      }
      offset += slice.byteLength;
      const percent = Math.min(100, Math.round((offset / Math.max(1, buffer.byteLength)) * 100));
      this.callbacks.onFileProgress({
        id: fileId,
        name: file.name,
        direction: 'send',
        percent,
      });
    }

    const endMsg: FileMetaMessage = { kind: 'file-end', id: fileId };
    for (const dc of openChannels) {
      if (dc.readyState === 'open') {
        dc.send(JSON.stringify(endMsg));
      }
    }

    this.callbacks.onFileProgress(null);
    return true;
  }

  async handleSignal(fromId: string, fromName: string, signal: RtcSignalPayload): Promise<void> {
    if (fromId === this.selfId) {
      return;
    }
    const entry = this.peers.get(fromId) ?? this.createPeer(fromId, fromName);
    const polite = this.selfId < fromId;

    try {
      if (signal.kind === 'offer' && signal.sdp) {
        const offerCollision = entry.makingOffer || entry.pc.signalingState !== 'stable';
        entry.ignoreOffer = !polite && offerCollision;
        if (entry.ignoreOffer) {
          return;
        }

        if (offerCollision && entry.pc.signalingState === 'have-local-offer') {
          await entry.pc.setLocalDescription({ type: 'rollback' });
        }

        await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        await this.flushPendingIce(entry);

        const answer = await entry.pc.createAnswer();
        await entry.pc.setLocalDescription(answer);
        if (entry.pc.localDescription) {
          this.callbacks.sendSignal(fromId, {
            kind: 'answer',
            sdp: entry.pc.localDescription.toJSON(),
          });
        }
      } else if (signal.kind === 'answer' && signal.sdp) {
        if (entry.pc.signalingState === 'have-local-offer') {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          await this.flushPendingIce(entry);
        }
      } else if (signal.kind === 'ice' && signal.candidate) {
        const candStr = signal.candidate.candidate ?? '';
        if (candStr.includes('typ relay')) entry.remoteCandidates.relay += 1;
        else if (candStr.includes('typ srflx')) entry.remoteCandidates.srflx += 1;
        else if (candStr.includes('typ host')) entry.remoteCandidates.host += 1;

        if (!entry.pc.remoteDescription) {
          entry.pendingIce.push(signal.candidate);
        } else {
          try {
            await entry.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
          } catch {
            // Ignore late ICE candidates from superseded offers.
          }
        }
      }
    } catch {
      // Next negotiation or ICE restart recovers cleanly.
    }
  }

  destroy(): void {
    this.disableVoice();
    this.stopScreenShare();
    for (const [peerId] of this.peers) {
      this.removePeer(peerId);
    }
  }

  private async negotiate(entry: PeerConnectionEntry, iceRestart = false): Promise<void> {
    if (entry.makingOffer) {
      return;
    }
    try {
      entry.makingOffer = true;
      const offer = await entry.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (entry.pc.signalingState !== 'stable' && !iceRestart) {
        return;
      }
      await entry.pc.setLocalDescription(offer);
      if (entry.pc.localDescription) {
        this.callbacks.sendSignal(entry.peerId, {
          kind: 'offer',
          sdp: entry.pc.localDescription.toJSON(),
        });
      }
    } catch {
      // Ignore negotiation race.
    } finally {
      entry.makingOffer = false;
    }
  }

  private async flushPendingIce(entry: PeerConnectionEntry): Promise<void> {
    if (entry.pendingIce.length === 0) {
      return;
    }
    const queued = entry.pendingIce.splice(0, entry.pendingIce.length);
    for (const candidate of queued) {
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale candidate.
      }
    }
  }

  private createPeer(peerId: string, peerName: string): PeerConnectionEntry {
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceTransportPolicy: this.iceTransportPolicy,
    });
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.setAttribute('playsinline', 'true');
    // Keep audio element rendered (not display:none) so iOS/Android don't block playback.
    audioEl.style.position = 'fixed';
    audioEl.style.width = '1px';
    audioEl.style.height = '1px';
    audioEl.style.opacity = '0';
    audioEl.style.pointerEvents = 'none';
    document.body.appendChild(audioEl);

    const entry: PeerConnectionEntry = {
      peerId,
      peerName,
      pc,
      dataChannel: null,
      makingOffer: false,
      ignoreOffer: false,
      pendingIce: [],
      localCandidates: { host: 0, srflx: 0, relay: 0 },
      remoteCandidates: { host: 0, srflx: 0, relay: 0 },
      hasRemoteAudio: false,
      hasRemoteVideo: false,
      audioEl,
      videoStream: null,
    };

    this.peers.set(peerId, entry);

    if (this.selfId > peerId) {
      const dc = pc.createDataChannel('files', { ordered: true });
      this.attachDataChannel(entry, dc);
    }

    pc.ondatachannel = (ev) => {
      this.attachDataChannel(entry, ev.channel);
    };

    if (this.voiceStream) {
      for (const track of this.voiceStream.getAudioTracks()) {
        track.enabled = this.micTransmitting;
        pc.addTrack(track, this.voiceStream);
      }
    }
    if (this.screenStream) {
      for (const track of this.screenStream.getVideoTracks()) {
        pc.addTrack(track, this.screenStream);
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        const candStr = ev.candidate.candidate ?? '';
        if (candStr.includes('typ relay')) entry.localCandidates.relay += 1;
        else if (candStr.includes('typ srflx')) entry.localCandidates.srflx += 1;
        else if (candStr.includes('typ host')) entry.localCandidates.host += 1;
        this.callbacks.sendSignal(peerId, {
          kind: 'ice',
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      this.notifyStatus();
      if (pc.connectionState === 'failed' && this.selfId > peerId) {
        void this.negotiate(entry, true);
      }
    };

    pc.oniceconnectionstatechange = () => {
      this.notifyStatus();
      if (pc.iceConnectionState === 'failed' && this.selfId > peerId) {
        void this.negotiate(entry, true);
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      if (ev.track.kind === 'audio') {
        entry.hasRemoteAudio = true;
        entry.audioEl.srcObject = stream;
        void entry.audioEl.play().catch(() => {
          // Will unlock on next tap via unlockAudioPlayback().
        });
      } else if (ev.track.kind === 'video') {
        entry.hasRemoteVideo = true;
        entry.videoStream = stream;
        this.callbacks.onRemoteVideo(peerId, entry.peerName, stream);
        ev.track.onended = () => {
          entry.hasRemoteVideo = false;
          entry.videoStream = null;
          this.callbacks.onRemoteVideo(peerId, entry.peerName, null);
        };
      }
      this.notifyStatus();
    };

    return entry;
  }

  private attachDataChannel(entry: PeerConnectionEntry, dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    entry.dataChannel = dc;
    let activeFileId = '';

    dc.onopen = () => {
      this.notifyStatus();
    };
    dc.onclose = () => {
      this.notifyStatus();
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as FileMetaMessage;
          if (msg.kind === 'file-start' && msg.id) {
            activeFileId = msg.id;
            this.incomingBuffers.set(msg.id, {
              fromId: entry.peerId,
              fromName: entry.peerName,
              name: msg.name || 'shared-file',
              size: Number(msg.size) || 0,
              mime: msg.mime || 'application/octet-stream',
              receivedBytes: 0,
              chunks: [],
            });
            this.callbacks.onFileProgress({
              id: msg.id,
              name: msg.name || 'shared-file',
              direction: 'receive',
              percent: 0,
            });
          } else if (msg.kind === 'file-end' && msg.id) {
            const state = this.incomingBuffers.get(msg.id);
            if (state) {
              const blob = new Blob(state.chunks, { type: state.mime });
              const url = URL.createObjectURL(blob);
              this.incomingBuffers.delete(msg.id);
              this.callbacks.onFileProgress(null);
              this.callbacks.onFileReceived({
                id: msg.id,
                fromId: state.fromId,
                fromName: state.fromName,
                name: state.name,
                size: blob.size,
                mime: state.mime,
                blob,
                url,
                receivedAt: new Date().toISOString(),
              });
            }
            activeFileId = '';
          }
        } catch {
          // Ignore malformed control messages.
        }
        return;
      }

      if (ev.data instanceof ArrayBuffer && activeFileId) {
        const state = this.incomingBuffers.get(activeFileId);
        if (state) {
          state.chunks.push(ev.data);
          state.receivedBytes += ev.data.byteLength;
          const percent = Math.min(
            100,
            Math.round((state.receivedBytes / Math.max(1, state.size)) * 100),
          );
          this.callbacks.onFileProgress({
            id: activeFileId,
            name: state.name,
            direction: 'receive',
            percent,
          });
        }
      }
    };
  }

  private removePeer(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) {
      return;
    }
    if (entry.videoStream) {
      this.callbacks.onRemoteVideo(peerId, entry.peerName, null);
    }
    try {
      entry.dataChannel?.close();
      entry.pc.close();
    } catch {
      // Ignore close errors.
    }
    entry.audioEl.remove();
    this.peers.delete(peerId);
    this.notifyStatus();
  }

  private notifyStatus(): void {
    const connected = this.getConnectedPeerCount();
    const total = this.peers.size;
    let stateLabel = `P2P ${connected}/${total}`;
    if (total > 0 && connected === 0) {
      const states = Array.from(this.peers.values()).map((p) => p.pc.iceConnectionState);
      if (states.includes('failed')) {
        stateLabel = 'NAT Blocked';
      } else if (states.includes('checking') || states.includes('new')) {
        stateLabel = 'P2P…';
      }
    }
    this.callbacks.onStatusChange(connected, total, stateLabel);
  }
}
