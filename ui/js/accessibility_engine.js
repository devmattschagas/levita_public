(() => {
  // Unified 100% offline Hybrid Sign-Language Engine:
  // 1) Pre-recorded tracks: MP4/WebM (<video> with real playbackRate/pause/restart) + GIF (<img> + safe <canvas> freeze)
  // 2) Live Interpreter Camera: single-owner getUserMedia producer fanned out via same-origin
  //    loopback RTCPeerConnection over BroadcastChannel("levita-camera-rtc") to eliminate Windows UVC
  //    hardware lock conflicts (NotReadableError) across Settings Preview, Projection PiP, and Dedicated Sign Monitor.

  const ACCESSIBILITY_BEATS_PER_SLIDE = 4;
  const ACCESSIBILITY_MIN_INTERVAL_MS = 650;
  const RTC_CHANNEL_NAME = "levita-camera-rtc";
  const VIDEO_URL_RE = /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i;
  const ABSOLUTE_URL_RE = /^(?:levita:|https?:|file:|data:|blob:|\/)/i;

  const activeOverlays = new Set();
  let visibilityListenerBound = false;

  const handleGlobalVisibility = () => {
    const hidden = document.hidden;
    activeOverlays.forEach((entry) => {
      if (!entry.container.isConnected) {
        removeOverlay(entry.container);
        return;
      }
      const state = entry.state;
      if (hidden) {
        clearAccessibilityTimer(state);
        if (state.activeSourceKind === "video" && state.video && !state.paused) {
          try { state.video.pause(); } catch { /* ignore */ }
        }
        if (state.packPlayer && typeof state.packPlayer.setPaused === "function" && !state.paused) {
          state.packPlayer.setPaused(true);
        }
      } else if (!state.paused) {
        if (state.activeSourceKind === "video" && state.video) {
          const p = state.video.play?.();
          if (p && typeof p.catch === "function") p.catch(() => {});
        }
        if (state.packPlayer && typeof state.packPlayer.setPaused === "function") {
          state.packPlayer.setPaused(false);
        }
        if (entry.lastPayload && entry.lastMediaList?.length) {
          scheduleAutoAdvance(entry.container, state, entry.lastPayload, entry.lastMediaList);
        }
      }
    });
  };

  const trackActiveOverlay = (container, state, payload = null, mediaList = null) => {
    if (!state._trackingEntry) {
      state._trackingEntry = { container, state, lastPayload: payload, lastMediaList: mediaList };
    } else {
      state._trackingEntry.lastPayload = payload;
      state._trackingEntry.lastMediaList = mediaList;
    }
    activeOverlays.add(state._trackingEntry);
    if (!visibilityListenerBound && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleGlobalVisibility);
      visibilityListenerBound = true;
    }
  };

  const untrackActiveOverlay = (state) => {
    if (state?._trackingEntry) {
      activeOverlays.delete(state._trackingEntry);
      state._trackingEntry.lastPayload = null;
      state._trackingEntry.lastMediaList = null;
      state._trackingEntry = null;
    }
    if (visibilityListenerBound && activeOverlays.size === 0 && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleGlobalVisibility);
      visibilityListenerBound = false;
    }
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const toNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const resolveAssetUrl = (assetBase, source) => {
    const raw = String(source || "").trim();
    if (!raw) return "";
    if (ABSOLUTE_URL_RE.test(raw)) return raw;
    try {
      return new URL(raw, String(assetBase || window.location.href || "")).href;
    } catch (err) {
      return raw;
    }
  };

  const isVideoUrl = (url, explicitType = "") => {
    if (String(explicitType || "").toLowerCase() === "video") return true;
    return VIDEO_URL_RE.test(String(url || ""));
  };

  const normalizeMediaList = (track) => {
    if (window.LevitaShared && typeof window.LevitaShared.getTrackMediaItems === "function") {
      return window.LevitaShared.getTrackMediaItems(track);
    }
    const gifs = Array.isArray(track?.gifs) ? track.gifs : [];
    return gifs.filter(Boolean).map((url) => ({
      url: String(url),
      type: isVideoUrl(url) ? "video" : "gif",
      name: ""
    }));
  };

  // ---------------------------------------------------------------------------
  // Live Interpreter Camera Hub (Single Producer + Loopback WebRTC Fanout)
  // ---------------------------------------------------------------------------
  class InterpreterCameraHub {
    constructor() {
      this.peerId = `win-${Math.random().toString(36).slice(2, 10)}`;
      this.channel = null;
      this.localStream = null;
      this.localDeviceId = "";
      this.remoteStream = null;
      this.producerPeers = new Map(); // consumerId -> RTCPeerConnection
      this.consumerPc = null;
      this.remoteSubscribers = new Set();
      this.lastError = "";
      this._lifecycleBound = false;
      this._onSignalBound = (event) => this._onSignal(event.data);
      this._onBeforeUnload = () => this.dispose();
    }

    // Open BroadcastChannel and unload hooks lazily so disabled sign language costs zero idle resources.
    _ensureChannel() {
      if (this.channel) return this.channel;
      try {
        if (typeof BroadcastChannel === "function") {
          this.channel = new BroadcastChannel(RTC_CHANNEL_NAME);
          this.channel.addEventListener("message", this._onSignalBound);
        }
      } catch (err) {
        this.channel = null;
      }
      if (!this._lifecycleBound && typeof window !== "undefined") {
        window.addEventListener("beforeunload", this._onBeforeUnload);
        window.addEventListener("pagehide", this._onBeforeUnload);
        this._lifecycleBound = true;
      }
      return this.channel;
    }

    dispose() {
      this.stopProducer();
      if (this.consumerPc) {
        try { this.consumerPc.close(); } catch { /* ignore */ }
        this.consumerPc = null;
      }
      this.remoteStream = null;
      if (this.channel) {
        this.channel.removeEventListener("message", this._onSignalBound);
        try { this.channel.close(); } catch { /* ignore */ }
        this.channel = null;
      }
      if (this._lifecycleBound && typeof window !== "undefined") {
        window.removeEventListener("beforeunload", this._onBeforeUnload);
        window.removeEventListener("pagehide", this._onBeforeUnload);
        this._lifecycleBound = false;
      }
    }

    isSupported() {
      return Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function");
    }

    async listCameras() {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
        return [];
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices
          .filter((d) => d.kind === "videoinput")
          .map((d, idx) => ({
            deviceId: d.deviceId || "",
            label: d.label || `Camera ${idx + 1}`
          }));
      } catch (err) {
        return [];
      }
    }

    getActiveStream() {
      return this.localStream || this.remoteStream || null;
    }

    onStreamChange(callback) {
      if (typeof callback === "function") {
        this._ensureChannel();
        this.remoteSubscribers.add(callback);
      }
      return () => this.remoteSubscribers.delete(callback);
    }

    _notifyStream(stream) {
      this.remoteSubscribers.forEach((cb) => {
        try {
          cb(stream);
        } catch (err) {
          console.warn("[LevitaSignCam] subscriber error", err);
        }
      });
    }

    async startProducer(deviceId = "") {
      if (!this.isSupported()) {
        this.lastError = "Camera API unavailable (secure context required).";
        return { ok: false, error: this.lastError };
      }

      const targetId = String(deviceId || "").trim();
      if (this.localStream && this.localDeviceId === targetId) {
        const activeTracks = this.localStream.getVideoTracks().filter((t) => t.readyState === "live");
        if (activeTracks.length) {
          this._announceProducerReady();
          return { ok: true, stream: this.localStream };
        }
      }

      this.stopProducer();
      this._ensureChannel();
      const videoConstraints = targetId
        ? { deviceId: { exact: targetId }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }
        : { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } };

      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false
        });
        this.localDeviceId = targetId;
        this.lastError = "";
        this._notifyStream(this.localStream);
        this._announceProducerReady();
        return { ok: true, stream: this.localStream };
      } catch (err) {
        this.lastError = err?.message || String(err || "Camera error");
        this.localStream = null;
        return { ok: false, error: this.lastError };
      }
    }

    stopProducer() {
      if (this.localStream) {
        this.localStream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (err) {
            // ignore
          }
        });
        this.localStream = null;
      }
      this.producerPeers.forEach((pc) => {
        try {
          pc.close();
        } catch (err) {
          // ignore
        }
      });
      this.producerPeers.clear();
      this._post({ type: "producer-stopped", from: this.peerId });
      this._notifyStream(null);
    }

    requestRemoteStream() {
      if (this.localStream) {
        this._notifyStream(this.localStream);
        return;
      }
      if (this.remoteStream) {
        const live = this.remoteStream.getVideoTracks().some((t) => t.readyState === "live");
        if (live) {
          this._notifyStream(this.remoteStream);
          return;
        }
      }
      this._ensureChannel();
      this._post({ type: "subscribe", from: this.peerId });
    }

    _announceProducerReady() {
      this._post({ type: "producer-ready", from: this.peerId });
    }

    _post(msg) {
      if (!this.channel) return;
      try {
        this.channel.postMessage(msg);
      } catch (err) {
        // ignore channel closed
      }
    }

    async _onSignal(msg) {
      if (!msg || typeof msg !== "object" || msg.from === this.peerId) return;
      if (msg.to && msg.to !== this.peerId) return;
      if (typeof RTCPeerConnection !== "function") return;

      if (msg.type === "subscribe" && this.localStream) {
        await this._createOfferForConsumer(msg.from);
        return;
      }

      if (msg.type === "producer-ready" && !this.localStream && this.remoteSubscribers.size > 0) {
        this._post({ type: "subscribe", from: this.peerId, to: msg.from });
        return;
      }

      if (msg.type === "producer-stopped") {
        if (this.consumerPc) {
          try {
            this.consumerPc.close();
          } catch (err) {
            // ignore
          }
          this.consumerPc = null;
        }
        this.remoteStream = null;
        this._notifyStream(null);
        return;
      }

      if (msg.type === "offer") {
        await this._handleOffer(msg.from, msg.sdp);
        return;
      }

      if (msg.type === "answer") {
        const pc = this.producerPeers.get(msg.from);
        if (pc && msg.sdp) {
          try {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          } catch (err) {
            console.warn("[LevitaSignCam] setRemoteDescription(answer) failed", err);
          }
        }
        return;
      }

      if (msg.type === "ice" && msg.candidate) {
        const pc = msg.role === "producer" ? this.consumerPc : this.producerPeers.get(msg.from);
        if (pc) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          } catch (err) {
            // ignore stale ICE
          }
        }
      }
    }

    async _createOfferForConsumer(consumerId) {
      if (!this.localStream) return;
      const existing = this.producerPeers.get(consumerId);
      if (existing) {
        try {
          existing.close();
        } catch (err) {
          // ignore
        }
      }
      if (this.producerPeers.size >= 8 && !this.producerPeers.has(consumerId)) {
        const oldestKey = this.producerPeers.keys().next().value;
        const oldestPc = this.producerPeers.get(oldestKey);
        if (oldestPc) {
          try { oldestPc.close(); } catch { /* ignore */ }
        }
        this.producerPeers.delete(oldestKey);
      }
      const pc = new RTCPeerConnection({ iceServers: [] });
      this.producerPeers.set(consumerId, pc);
      pc.onconnectionstatechange = () => {
        // "disconnected" costuma ser passageiro; fechar ali derrubaria a câmera de Libras no projetor.
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          if (this.producerPeers.get(consumerId) === pc) {
            this.producerPeers.delete(consumerId);
          }
          try { pc.close(); } catch { /* ignore */ }
        }
      };
      this.localStream.getTracks().forEach((track) => pc.addTrack(track, this.localStream));

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          this._post({
            type: "ice",
            role: "producer",
            from: this.peerId,
            to: consumerId,
            candidate: e.candidate.toJSON()
          });
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this._post({
          type: "offer",
          from: this.peerId,
          to: consumerId,
          sdp: pc.localDescription.toJSON()
        });
      } catch (err) {
        console.warn("[LevitaSignCam] createOffer failed", err);
      }
    }

    async _handleOffer(producerId, sdp) {
      if (this.consumerPc) {
        try {
          this.consumerPc.close();
        } catch (err) {
          // ignore
        }
      }
      const pc = new RTCPeerConnection({ iceServers: [] });
      this.consumerPc = pc;

      pc.ontrack = (event) => {
        const stream = (event.streams && event.streams[0]) || new MediaStream([event.track]);
        this.remoteStream = stream;
        this._notifyStream(stream);
      };

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          this._post({
            type: "ice",
            role: "consumer",
            from: this.peerId,
            to: producerId,
            candidate: e.candidate.toJSON()
          });
        }
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this._post({
          type: "answer",
          from: this.peerId,
          to: producerId,
          sdp: pc.localDescription.toJSON()
        });
      } catch (err) {
        console.warn("[LevitaSignCam] handleOffer failed", err);
      }
    }
  }

  const cameraHub = new InterpreterCameraHub();

  // ---------------------------------------------------------------------------
  // Overlay Renderer (MP4/WebM + GIF + Live Camera PiP + Dedicated Monitor Mode)
  // ---------------------------------------------------------------------------
  const clearAccessibilityTimer = (state) => {
    if (state && state.advanceTimer) {
      clearTimeout(state.advanceTimer);
      state.advanceTimer = null;
    }
  };

  const stopPackPlayer = (state) => {
    if (!state) return;
    if (state.packPlayer && typeof state.packPlayer.stop === "function") {
      state.packPlayer.stop();
    }
    state.root?.classList.remove("accessibility-overlay--pack");
    if (state.poseCanvas) state.poseCanvas.classList.add("hidden");
    if (state.glossEl) {
      state.glossEl.classList.add("hidden");
      state.glossEl.textContent = "";
    }
  };

  const extractSlideText = (slide) => {
    if (!slide || typeof slide !== "object") return "";
    if (slide.plainText) return String(slide.plainText).trim();
    const objs = Array.isArray(slide.objects) ? slide.objects : [];
    return objs
      .map((obj) => (obj?.text?.text ? String(obj.text.text).trim() : ""))
      .filter(Boolean)
      .join(" ");
  };

  const extractPackSourceText = (track, payload) => {
    if (typeof track?.sourceText === "string") return track.sourceText.trim();
    if (typeof payload?.levitaPlusSync?.phrase === "string") {
      return payload.levitaPlusSync.phrase.trim();
    }
    const candidates = [
      payload?.text,
      extractSlideText(payload?.slide)
    ];
    for (const candidate of candidates) {
      const text = String(candidate || "").trim();
      if (text) return text;
    }
    return "";
  };

  const resolveSlideGloss = (track, payload, signPackId) => {
    const raw = track?.slideGloss ?? payload?.slide?.signGloss;
    if (!raw) return "";
    if (typeof raw === "object" && !Array.isArray(raw)) {
      return String(raw[signPackId] || raw.default || "").trim();
    }
    return String(raw).trim();
  };

  const getMediaErrorLabel = () =>
    window.LevitaI18n?.t("accessibility.mediaUnavailable", "Mídia indisponível") ||
    "Mídia indisponível";

  const removeOverlay = (container) => {
    if (!container) return;
    const state = container._levitaAccessibilityState;
    if (!state) return;
    untrackActiveOverlay(state);
    clearAccessibilityTimer(state);
    stopPackPlayer(state);
    state.packPlayer = null;
    if (typeof state.unsubscribeCamera === "function") {
      state.unsubscribeCamera();
      state.unsubscribeCamera = null;
    }
    if (state.video) {
      try {
        state.video.pause();
        state.video.srcObject = null;
        state.video.removeAttribute("src");
        state.video.load();
      } catch (err) {
        // ignore cleanup race
      }
    }
    if (state.camVideo) {
      try {
        state.camVideo.pause();
        state.camVideo.srcObject = null;
      } catch (err) {
        // ignore cleanup race
      }
    }
    if (state.image) {
      state.image.removeAttribute("src");
    }
    if (state.preloader) {
      state.preloader.src = "";
      state.preloader = null;
    }
    if (state.root && state.root.parentElement) {
      state.root.remove();
    }
    delete container.dataset.levitaAccPos;
    delete container._levitaPackInset;
    delete container._levitaPackShift;
    container.style.removeProperty("--levita-pack-shift");
    container._levitaAccessibilityState = null;
  };

  const ensureOverlayState = (container) => {
    if (!container) return null;
    let state = container._levitaAccessibilityState;
    if (!state) {
      state = {
        root: null,
        frame: null,
        image: null,
        video: null,
        camVideo: null,
        snapshot: null,
        poseCanvas: null,
        glossEl: null,
        packPlayer: null,
        badge: null,
        label: null,
        preloader: null,
        advanceTimer: null,
        unsubscribeCamera: null,
        lastTrackId: "",
        lastMediaIndex: -1,
        lastSlideSyncKey: "",
        lastSlideIndex: -1,
        lastPauseToken: 0,
        lastRestartToken: 0,
        lastLayoutKey: "",
        paused: false,
        activeSourceKind: "", // "camera" | "video" | "gif" | "pack"
        _trackingEntry: null
      };
      container._levitaAccessibilityState = state;
    }
    if (state.root && state.root.isConnected) return state;
    if (state.root) {
      stopPackPlayer(state);
      state.packPlayer = null;
    }

    const root = document.createElement("div");
    root.className = "accessibility-overlay";
    root.setAttribute("aria-hidden", "true");

    const frame = document.createElement("div");
    frame.className = "accessibility-overlay__frame";
    frame.dataset.errorLabel = getMediaErrorLabel();

    const image = document.createElement("img");
    image.className = "accessibility-overlay__gif hidden";
    image.alt = "";
    image.draggable = false;
    image.setAttribute("loading", "eager");
    image.setAttribute("decoding", "sync");
    image.addEventListener("error", () => {
      frame.dataset.errorLabel = getMediaErrorLabel();
      image.classList.add("accessibility-overlay__gif--error");
      frame.classList.add("accessibility-overlay__frame--error");
    });
    image.addEventListener("load", () => {
      image.classList.remove("accessibility-overlay__gif--error");
      frame.classList.remove("accessibility-overlay__frame--error");
    });

    const video = document.createElement("video");
    video.className = "accessibility-overlay__video hidden";
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = true;
    video.preload = "auto";
    video.addEventListener("error", () => {
      frame.dataset.errorLabel = getMediaErrorLabel();
      frame.classList.add("accessibility-overlay__frame--error");
    });
    video.addEventListener("loadeddata", () => {
      frame.classList.remove("accessibility-overlay__frame--error");
    });

    const camVideo = document.createElement("video");
    camVideo.className = "accessibility-overlay__camera hidden";
    camVideo.muted = true;
    camVideo.playsInline = true;
    camVideo.autoplay = true;

    const snapshot = document.createElement("canvas");
    snapshot.className = "accessibility-overlay__freeze hidden";

    const poseCanvas = document.createElement("canvas");
    poseCanvas.className = "accessibility-overlay__pose hidden";

    const glossEl = document.createElement("div");
    glossEl.className = "accessibility-overlay__gloss hidden";

    const notice = document.createElement("div");
    notice.className = "accessibility-overlay__notice";
    notice.dataset.i18n = "signEditor.projectionNotice";
    notice.textContent = window.LevitaI18n?.t(
      "signEditor.projectionNotice", "Língua de sinais em desenvolvimento · Repertório incompleto"
    ) || "Língua de sinais em desenvolvimento · Repertório incompleto";

    const badge = document.createElement("div");
    badge.className = "accessibility-overlay__live-pill hidden";

    const label = document.createElement("div");
    label.className = "accessibility-overlay__label hidden";

    frame.appendChild(image);
    frame.appendChild(video);
    frame.appendChild(camVideo);
    frame.appendChild(snapshot);
    frame.appendChild(poseCanvas);
    frame.appendChild(glossEl);
    frame.appendChild(notice);
    frame.appendChild(badge);
    frame.appendChild(label);
    root.appendChild(frame);
    container.appendChild(root);

    state.root = root;
    state.frame = frame;
    state.image = image;
    state.video = video;
    state.camVideo = camVideo;
    state.snapshot = snapshot;
    state.poseCanvas = poseCanvas;
    state.glossEl = glossEl;
    state.badge = badge;
    state.label = label;
    return state;
  };

  const applyLayoutClasses = (state, track, dedicated = false) => {
    const pos = track?.position || "bottom-right";
    const size = track?.size || "medium";
    const shape = track?.shape || "rounded";
    const layoutKey = `${pos}|${size}|${shape}|${dedicated ? 1 : 0}`;
    if (state.lastLayoutKey === layoutKey) return;
    state.lastLayoutKey = layoutKey;

    const { root, frame } = state;
    root.className = "accessibility-overlay";
    root.classList.add(`accessibility-overlay--pos-${pos}`);
    root.classList.add(`accessibility-overlay--size-${size}`);
    if (dedicated) {
      root.classList.add("accessibility-overlay--dedicated");
    }

    frame.classList.remove("accessibility-overlay__frame--circle", "accessibility-overlay__frame--rounded");
    frame.classList.add(
      shape === "circle" && !dedicated
        ? "accessibility-overlay__frame--circle"
        : "accessibility-overlay__frame--rounded"
    );
  };

  const freezeGifFrame = (state) => {
    if (!state?.image || !state?.snapshot || !state?.frame) return;
    const img = state.image;
    // Guard against capturing a blank canvas before the GIF finishes loading
    if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) return;
    const canvas = state.snapshot;
    const width = Math.max(1, state.frame.clientWidth || img.naturalWidth || 1);
    const height = Math.max(1, state.frame.clientHeight || img.naturalHeight || 1);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    try {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.classList.remove("hidden");
      img.classList.add("accessibility-overlay__gif--hidden");
    } catch (err) {
      // Keep GIF visible if drawImage fails
    }
  };

  const unfreezeGifFrame = (state, restart = false) => {
    if (!state?.image || !state?.snapshot) return;
    state.snapshot.classList.add("hidden");
    state.image.classList.remove("accessibility-overlay__gif--hidden");
    if (restart && state.image.dataset.srcBase) {
      const resolved = resolveAssetUrl(state.image.dataset.assetBase || "", state.image.dataset.srcBase);
      if (resolved && !/^data:/i.test(resolved)) {
        const sep = resolved.includes("?") ? "&" : "?";
        state.image.src = `${resolved}${sep}levitaAcc=${Date.now()}`;
      }
    }
  };

  const applyTrackMediaItem = (state, payload, mediaList, index, forceRestart = false) => {
    if (!state || !mediaList.length) return;
    const safeIndex = ((index % mediaList.length) + mediaList.length) % mediaList.length;
    const item = mediaList[safeIndex];
    const resolved = resolveAssetUrl(payload?.assetBase, item.url);
    if (!resolved) return;

    stopPackPlayer(state);
    state.lastMediaIndex = safeIndex;
    state.frame.dataset.errorLabel = getMediaErrorLabel();
    state.frame.classList.remove("accessibility-overlay__frame--error");
    state.image.classList.remove("accessibility-overlay__gif--error");
    state.camVideo.classList.add("hidden");
    state.badge.classList.add("hidden");

    if (item.type === "video") {
      state.activeSourceKind = "video";
      state.image.classList.add("hidden");
      state.snapshot.classList.add("hidden");
      state.video.classList.remove("hidden");
      const track = payload?.accessibility || {};
      const baseBpm = Math.max(30, toNumber(track.bpm, 60));
      const songBpm = Math.max(30, toNumber(track.songBpm, baseBpm));
      const maxRate = clamp(toNumber(track.maxRate, 1.8), 1, 4);
      const playbackRate = clamp(songBpm / baseBpm, 0.6, maxRate);

      if (state.video.dataset.srcBase !== resolved) {
        state.video.dataset.srcBase = resolved;
        state.video.src = resolved;
        state.video.load();
      } else if (forceRestart) {
        try {
          state.video.currentTime = 0;
        } catch (err) {
          // ignore seek race
        }
      }
      state.video.muted = true;
      state.video.playsInline = true;
      try {
        state.video.playbackRate = playbackRate;
      } catch (err) {
        // ignore unsupported playbackRate
      }
      if (state.paused) {
        state.video.pause();
      } else {
        const playPromise = state.video.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {});
        }
      }
      return;
    }

    // GIF media
    state.activeSourceKind = "gif";
    try {
      state.video.pause();
    } catch (err) {
      // ignore
    }
    state.video.classList.add("hidden");
    state.image.classList.remove("hidden");
    state.snapshot.classList.add("hidden");

    const sep = resolved.includes("?") ? "&" : "?";
    const cacheBusted = /^data:/i.test(resolved)
      ? resolved
      : `${resolved}${sep}levitaAcc=${Date.now()}_${forceRestart ? "r" : safeIndex}`;
    state.image.dataset.srcBase = item.url;
    state.image.dataset.assetBase = String(payload?.assetBase || "");
    state.image.src = cacheBusted;

    const nextItem = mediaList[(safeIndex + 1) % mediaList.length];
    if (nextItem && nextItem.type === "gif") {
      const nextUrl = resolveAssetUrl(payload?.assetBase, nextItem.url);
      if (nextUrl) {
        if (!state.preloader) state.preloader = new Image();
        state.preloader.src = nextUrl;
      }
    }
  };

  const calculateIntervalMs = (payload) => {
    const track = payload?.accessibility || {};
    const baseBpm = Math.max(30, toNumber(track.bpm, 60));
    const songBpm = Math.max(30, toNumber(track.songBpm, baseBpm));
    const maxRate = clamp(toNumber(track.maxRate, 1.8), 1, 4);
    const expectedSlideMs = Math.max(
      ACCESSIBILITY_MIN_INTERVAL_MS,
      Math.round((60 / baseBpm) * 1000 * ACCESSIBILITY_BEATS_PER_SLIDE)
    );
    const now = Date.now();
    const startedAt = toNumber(track.slideStartedAtMs, now);
    const elapsed = Math.max(1, now - startedAt);
    let rate = (songBpm / baseBpm) * clamp(expectedSlideMs / elapsed, 0.65, maxRate);
    rate = clamp(rate, 0.65, maxRate);
    return Math.max(ACCESSIBILITY_MIN_INTERVAL_MS, Math.round(expectedSlideMs / rate));
  };

  const scheduleAutoAdvance = (container, state, payload, mediaList) => {
    clearAccessibilityTimer(state);
    if (!payload?.accessibility?.enabled || state.paused || state.activeSourceKind === "camera") return;
    if (payload.accessibility.autoAdvance !== true || mediaList.length <= 1) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const delay = calculateIntervalMs(payload);
    state.advanceTimer = setTimeout(() => {
      if (!container.isConnected || state.paused || (typeof document !== "undefined" && document.hidden)) return;
      applyTrackMediaItem(state, payload, mediaList, state.lastMediaIndex + 1, false);
      scheduleAutoAdvance(container, state, payload, mediaList);
    }, delay);
  };

  const attachCameraToOverlay = (state, track) => {
    const mirror = track?.cameraMirror !== false;
    state.camVideo.classList.toggle("accessibility-overlay__camera--mirrored", mirror);
    state.badge.textContent =
      (window.LevitaI18n && window.LevitaI18n.t("louvores.cameraLive", "Intérprete ao vivo")) ||
      "Intérprete ao vivo";

    const bindStream = (stream) => {
      if (!state.camVideo || !state.root?.isConnected) return;
      if (stream) {
        stopPackPlayer(state);
        state.activeSourceKind = "camera";
        state.image.classList.add("hidden");
        state.video.classList.add("hidden");
        state.snapshot.classList.add("hidden");
        state.camVideo.classList.remove("hidden");
        state.badge.classList.remove("hidden");
        state.frame.classList.remove("accessibility-overlay__frame--error");
        if (state.camVideo.srcObject !== stream) {
          state.camVideo.srcObject = stream;
        }
        state.camVideo.muted = true;
        state.camVideo.playsInline = true;
        const p = state.camVideo.play();
        if (p && typeof p.catch === "function") p.catch(() => {});
        return true;
      }
      state.camVideo.srcObject = null;
      state.camVideo.classList.add("hidden");
      state.badge.classList.add("hidden");
      return false;
    };

    if (!state.unsubscribeCamera) {
      state.unsubscribeCamera = cameraHub.onStreamChange((stream) => {
        bindStream(stream);
      });
    }

    const existing = cameraHub.getActiveStream();
    if (existing) {
      return bindStream(existing);
    }
    cameraHub.requestRemoteStream();
    return false;
  };

  const syncOverlay = (container, payload, options = {}) => {
    if (!container) return;
    if (options.disableAccessibilityOverlay) {
      removeOverlay(container);
      return;
    }

    const track = payload?.accessibility;
    const dedicated = Boolean(options.dedicatedSignMonitor);
    if (!track || !track.enabled) {
      removeOverlay(container);
      return;
    }

    const mode = String(track.mode || "hybrid").toLowerCase();
    const mediaList = normalizeMediaList(track);
    const wantsCamera = mode === "camera" || mode === "hybrid";
    const wantsTrack = mode === "track" || mode === "hybrid";
    const hasTrackMedia = mediaList.length > 0;
    const signPackId = String(track.signPackId || "").trim();
    const sourceText = extractPackSourceText(track, payload);
    const slideGloss = resolveSlideGloss(track, payload, signPackId);
    const context = track.context || (["levita", "levita+"].includes(payload?.mode) ? "louvor" : "");
    const hasPhrase = context === "louvor"
      ? window.LevitaSignPackEngine?.stripWorshipCues(sourceText) || slideGloss
      : sourceText || slideGloss;
    const wantsPack =
      (mode === "pack" || mode === "hybrid") &&
      Boolean(signPackId) &&
      Boolean(hasPhrase);

    if (!wantsCamera && !(wantsTrack && hasTrackMedia) && !wantsPack) {
      removeOverlay(container);
      return;
    }

    const state = ensureOverlayState(container);
    if (!state) return;
    if (state.frame) {
      const errLabel = getMediaErrorLabel();
      if (state.frame.dataset.errorLabel !== errLabel) {
        state.frame.dataset.errorLabel = errLabel;
      }
    }
    applyLayoutClasses(state, track, dedicated);
    if (!dedicated) {
      container.dataset.levitaAccPos = String(track.position || "bottom-right");
    } else {
      delete container.dataset.levitaAccPos;
    }
    trackActiveOverlay(container, state, payload, mediaList);

    // 1) Try live interpreter camera first in `camera` or `hybrid` mode
    if (wantsCamera) {
      const bound = attachCameraToOverlay(state, track);
      if (bound || mode === "camera") {
        stopPackPlayer(state);
        clearAccessibilityTimer(state);
        if (!bound && dedicated) {
          state.label.textContent =
            (window.LevitaI18n && window.LevitaI18n.t("config.cameraNoDevice", "Aguardando câmera do intérprete...")) ||
            "Aguardando câmera do intérprete...";
          state.label.classList.remove("hidden");
        } else {
          state.label.classList.add("hidden");
        }
        return;
      }
    }

    // 2) Pre-recorded MP4/WebM/GIF track mode (or hybrid fallback when no live camera)
    if (wantsTrack && hasTrackMedia) {
      stopPackPlayer(state);
      state.label.classList.add("hidden");
      const trackId = String(track.trackId || track.title || "track");
      const slideIndex = Math.max(0, Math.round(toNumber(payload?.slideIndex, 0)));
      const slideSyncKey = String(track.slideSyncKey || `${trackId}:${slideIndex}`);
      const pauseToken = toNumber(track.pauseToken, 0);
      const restartToken = toNumber(track.restartToken, 0);
      const paused = Boolean(track.paused);

      const trackChanged = state.lastTrackId !== trackId;
      const slideChanged = state.lastSlideSyncKey !== slideSyncKey || state.lastSlideIndex !== slideIndex;
      const restartRequested = restartToken > 0 && restartToken !== state.lastRestartToken;
      const pauseChanged = pauseToken !== state.lastPauseToken || paused !== state.paused;

      state.lastTrackId = trackId;
      state.lastSlideSyncKey = slideSyncKey;
      state.lastSlideIndex = slideIndex;
      state.lastPauseToken = pauseToken;
      state.lastRestartToken = restartToken;
      state.paused = paused;

      if (trackChanged || slideChanged || restartRequested || state.lastMediaIndex < 0) {
        const targetIndex =
          track.syncWithSlide === false
            ? (trackChanged ? 0 : state.lastMediaIndex)
            : slideIndex;
        applyTrackMediaItem(state, payload, mediaList, targetIndex, restartRequested);
      } else if (pauseChanged) {
        if (state.activeSourceKind === "video") {
          if (paused) {
            state.video.pause();
          } else {
            const p = state.video.play();
            if (p && typeof p.catch === "function") p.catch(() => {});
          }
        } else if (state.activeSourceKind === "gif") {
          if (paused) {
            freezeGifFrame(state);
          } else {
            unfreezeGifFrame(state, false);
          }
        }
      }

      scheduleAutoAdvance(container, state, payload, mediaList);
      return;
    }

    // 3) Offline Sign Pack (`mode === "pack"` or `hybrid` fallback when signPackId + text/gloss exist)
    if (wantsPack && window.LevitaSignPackEngine && typeof window.LevitaSignPackEngine.createSignPackPlayer === "function") {
      clearAccessibilityTimer(state);
      state.activeSourceKind = "pack";
      state.root.classList.add("accessibility-overlay--pack");
      state.camVideo.classList.add("hidden");
      state.badge.classList.add("hidden");
      state.snapshot.classList.add("hidden");
      state.label.classList.add("hidden");

      if (!state.packPlayer) {
        state.packPlayer = window.LevitaSignPackEngine.createSignPackPlayer({
          frame: state.frame,
          video: state.video,
          image: state.image,
          poseCanvas: state.poseCanvas,
          glossEl: state.glossEl
        });
      }

      const syncKey = String(
        track.stepSyncKey ||
          payload?.levitaPlusSync?.stepKey ||
          track.slideSyncKey ||
          payload?.levitaPlusSync?.slideKey ||
          ""
      );
      const paused = Boolean(track.paused || track.controls?.paused);
      const restartToken = toNumber(track.restartToken || track.controls?.restartToken, 0);
      state.paused = paused;
      state.lastRestartToken = restartToken;

      state.packPlayer.update({
        packId: signPackId,
        sourceText,
        slideGloss,
        context,
        syncKey,
        bpm: toNumber(track.bpm, 60),
        songBpm: toNumber(track.songBpm, toNumber(track.bpm, 60)),
        maxRate: toNumber(track.maxRate, 1.8),
        paused,
        restartToken,
        showGlossCaption: track.showGlossCaption !== false
      });
      return;
    }

    removeOverlay(container);
  };

  window.LevitaAccessibilityEngine = {
    syncOverlay,
    removeOverlay,
    cameraHub,
    listCameras: () => cameraHub.listCameras(),
    startCamera: (deviceId) => cameraHub.startProducer(deviceId),
    stopCamera: () => cameraHub.stopProducer(),
    isCameraSupported: () => cameraHub.isSupported()
  };
})();
