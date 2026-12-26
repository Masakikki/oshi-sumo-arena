import { GAME_PARAMS } from './config/params.js';
import { ONLINE_CONFIG, isValidRoomCode, normalizeRoomCode } from './config/online.js';
import { CAMERA_MODE, EVENT_TYPE, MATCH_PHASE } from './game/constants.js';
import { KimariteProfileStore } from './game/kimarite.js';
import { LocalCpuSession } from './game/session.js';
import { OnlineGuestSession, OnlineHostSession } from './game/onlineSession.js';
import { P2PTransport, TRANSPORT_STATE } from './net/p2pTransport.js';
import { PlayerInputController } from './input/controller.js';
import { ArenaRenderer } from './render/scene.js';
import { SoundEngine } from './audio/sfx.js';
import { GameHud } from './ui/hud.js';
import { shareMatchResult, trackEvent } from './ui/share.js';

function bootstrap() {
  const els = {
    canvas: document.getElementById('arena-canvas'),
    hudTop: document.getElementById('hud-top'),
    controlsLayer: document.getElementById('controls-layer'),
    titleOverlay: document.getElementById('title-overlay'),
    onlineOverlay: document.getElementById('online-overlay'),
    resultOverlay: document.getElementById('result-overlay'),
    helpModal: document.getElementById('help-modal'),

    p1Name: document.getElementById('p1-name'),
    p2Name: document.getElementById('p2-name'),
    p1BalanceFill: document.getElementById('p1-balance-fill'),
    p2BalanceFill: document.getElementById('p2-balance-fill'),
    p1StaminaFill: document.getElementById('p1-stamina-fill'),
    p2StaminaFill: document.getElementById('p2-stamina-fill'),
    p1Stars: document.getElementById('p1-stars'),
    p2Stars: document.getElementById('p2-stars'),
    roundBadge: document.getElementById('round-badge'),
    leanIndicator: document.getElementById('lean-indicator'),

    callout: document.getElementById('callout'),
    calloutMain: document.getElementById('callout-main'),
    calloutSub: document.getElementById('callout-sub'),

    pad: document.getElementById('virtual-pad'),
    knob: document.getElementById('virtual-knob'),
    pushBtn: document.getElementById('push-btn'),
    pullBtn: document.getElementById('pull-btn'),
    chargeRingProgress: document.getElementById('charge-ring-progress'),

    cameraToggleBtn: document.getElementById('camera-toggle-btn'),
    muteBtn: document.getElementById('mute-btn'),
    helpBtn: document.getElementById('help-btn'),
    helpCloseBtn: document.getElementById('help-close-btn'),
    onlineLeaveBtn: document.getElementById('online-leave-btn'),

    titlePlayerTitle: document.getElementById('title-player-title'),
    titleKimariteSummary: document.getElementById('title-kimarite-summary'),
    startBtn: document.getElementById('start-btn'),
    onlineOpenBtn: document.getElementById('online-open-btn'),
    titleShareBtn: document.getElementById('title-share-btn'),

    // オンライン対戦オーバーレイ要素
    onlineViewMenu: document.getElementById('online-view-menu'),
    onlineViewJoin: document.getElementById('online-view-join'),
    onlineViewWaiting: document.getElementById('online-view-waiting'),
    onlineViewDisconnected: document.getElementById('online-view-disconnected'),
    onlineCreateBtn: document.getElementById('online-create-btn'),
    onlineJoinModeBtn: document.getElementById('online-join-mode-btn'),
    onlineMenuBackBtn: document.getElementById('online-menu-back-btn'),
    onlineJoinForm: document.getElementById('online-join-form'),
    onlineRoomInput: document.getElementById('online-room-input'),
    onlineJoinError: document.getElementById('online-join-error'),
    onlineJoinBtn: document.getElementById('online-join-btn'),
    onlineJoinBackBtn: document.getElementById('online-join-back-btn'),
    onlineWaitingTitle: document.getElementById('online-waiting-title'),
    onlineWaitingSub: document.getElementById('online-waiting-sub'),
    onlineRoomCodeBox: document.getElementById('online-room-code-box'),
    onlineRoomCodeDisplay: document.getElementById('online-room-code-display'),
    onlineCopyCodeBtn: document.getElementById('online-copy-code-btn'),
    onlineCancelBtn: document.getElementById('online-cancel-btn'),
    onlineDisconnectTitle: document.getElementById('online-disconnect-title'),
    onlineDisconnectReason: document.getElementById('online-disconnect-reason'),
    onlineRetryBtn: document.getElementById('online-retry-btn'),
    onlineDisconnectHomeBtn: document.getElementById('online-disconnect-home-btn'),

    resultVerdict: document.getElementById('result-verdict'),
    resultScore: document.getElementById('result-score'),
    resultKimarite: document.getElementById('result-kimarite'),
    resultPlayerTitle: document.getElementById('result-player-title'),
    resultTitleNew: document.getElementById('result-title-new'),
    resultKimariteCounts: document.getElementById('result-kimarite-counts'),
    resultRematchStatus: document.getElementById('result-rematch-status'),
    statCoreHits: document.getElementById('stat-core-hits'),
    statCounters: document.getElementById('stat-counters'),
    statChargeHits: document.getElementById('stat-charge-hits'),
    statBreaks: document.getElementById('stat-breaks'),
    rematchBtn: document.getElementById('rematch-btn'),
    resultShareBtn: document.getElementById('result-share-btn'),
    backTitleBtn: document.getElementById('back-title-btn'),
  };

  // セッション・プロフィール・描画・音声・HUDの初期化（対戦ロジックはセッション内部で完全分離）
  const cpuSession = new LocalCpuSession(GAME_PARAMS);
  let session = cpuSession;
  let currentMode = 'cpu'; // 'cpu' | 'online'
  let activeTransport = null;
  let activeOnlineSession = null;
  let onlineFlowContext = 'menu'; // 'menu' | 'host' | 'join'
  let copyResetTimer = null;

  const profileStore = new KimariteProfileStore(null, GAME_PARAMS);
  const renderer = new ArenaRenderer(els.canvas, GAME_PARAMS);
  const sfx = new SoundEngine();
  const hud = new GameHud(els);

  let pausedForHelp = false;
  let lastMatchSummary = null;
  let matchNewlyUnlockedTitles = [];

  const syncCameraUi = (mode) => {
    renderer.setCameraMode(mode);
    hud.updateCameraButton(mode);
  };

  const toggleCamera = () => {
    const next = renderer.toggleCameraMode();
    hud.updateCameraButton(next);
    trackEvent('camera_toggle', { mode: next });
  };

  const inputController = new PlayerInputController(
    {
      canvasEl: els.canvas,
      padEl: els.pad,
      knobEl: els.knob,
      pushBtnEl: els.pushBtn,
      pullBtnEl: els.pullBtn,
      onToggleCamera: toggleCamera,
      onUnlockAudio: () => sfx.unlock(),
    },
    GAME_PARAMS
  );

  // 初期UI同期（デフォルトは一人称視点・保存済み称号を反映）
  syncCameraUi(CAMERA_MODE.FIRST_PERSON);
  hud.updateMuteButton(false);
  hud.setMatchMode('cpu');
  hud.renderProfile(profileStore.getProfile(), []);

  const showOnlineView = (viewName) => {
    const views = {
      menu: els.onlineViewMenu,
      join: els.onlineViewJoin,
      waiting: els.onlineViewWaiting,
      disconnected: els.onlineViewDisconnected,
    };
    for (const [key, el] of Object.entries(views)) {
      if (el) el.classList.toggle('is-hidden', key !== viewName);
    }
    hud.setOnlineOverlayVisible(true);
    inputController.setEnabled(false);
  };

  const hideOnlineOverlay = () => {
    hud.setOnlineOverlayVisible(false);
  };

  const setJoinError = (message = '') => {
    if (!els.onlineJoinError) return;
    els.onlineJoinError.textContent = message;
    els.onlineJoinError.classList.toggle('is-hidden', !message);
  };

  const prepareForMatchStart = () => {
    sfx.unlock();
    pausedForHelp = false;
    els.helpModal.classList.add('is-hidden');
    inputController.resetState();
    inputController.setEnabled(true);
    lastMatchSummary = null;
    matchNewlyUnlockedTitles = [];
  };

  const teardownOnline = (notifyPeer = true) => {
    if (activeOnlineSession) {
      activeOnlineSession.dispose();
      activeOnlineSession = null;
    }
    if (activeTransport) {
      activeTransport.close(notifyPeer);
      activeTransport = null;
    }
    session = cpuSession;
    currentMode = 'cpu';
  };

  const returnToTitle = (notifyPeer = true) => {
    teardownOnline(notifyPeer);
    pausedForHelp = false;
    els.helpModal.classList.add('is-hidden');
    inputController.resetState();
    inputController.setEnabled(false);
    hideOnlineOverlay();
    hud.setMatchMode('cpu');
    hud.renderProfile(profileStore.getProfile(), []);
    cpuSession.resetToTitle();
    hud.resetPhaseSync();
  };

  const startCpuMatch = () => {
    teardownOnline(true);
    hideOnlineOverlay();
    hud.setMatchMode('cpu');
    hud.resetPhaseSync();
    prepareForMatchStart();

    const events = cpuSession.startMatch();
    hud.handleEvents(events);
    sfx.handleEvents(events);
    trackEvent('match_start', { mode: 'cpu', camera: renderer.getCameraMode() });
  };

  const createOnlineTransport = () => {
    teardownOnline(true);
    const transport = new P2PTransport({ config: ONLINE_CONFIG });
    activeTransport = transport;

    transport.onStateChange((state, detail) => {
      if (activeTransport !== transport) return;

      switch (state) {
        case TRANSPORT_STATE.CREATING_ROOM:
          showOnlineView('waiting');
          els.onlineWaitingTitle.textContent = '部屋を作成しています…';
          els.onlineWaitingSub.textContent = 'シグナリングサーバーへ接続しています。';
          els.onlineRoomCodeBox.classList.add('is-hidden');
          els.onlineCancelBtn.textContent = 'キャンセル';
          break;

        case TRANSPORT_STATE.WAITING_PEER:
          showOnlineView('waiting');
          els.onlineWaitingTitle.textContent = '対戦相手を待っています…';
          els.onlineWaitingSub.textContent = 'このルームコードを対戦相手に伝えてください。';
          els.onlineRoomCodeDisplay.textContent = detail.roomCode || '------';
          els.onlineCopyCodeBtn.textContent = 'コードをコピー';
          els.onlineRoomCodeBox.classList.remove('is-hidden');
          els.onlineCancelBtn.textContent = '部屋を閉じる';
          break;

        case TRANSPORT_STATE.JOINING_ROOM:
          showOnlineView('waiting');
          els.onlineWaitingTitle.textContent = 'ルームへ入室中…';
          els.onlineWaitingSub.textContent = `ルーム ${detail.roomCode} を確認しています。`;
          els.onlineRoomCodeBox.classList.add('is-hidden');
          els.onlineCancelBtn.textContent = 'キャンセル';
          break;

        case TRANSPORT_STATE.CONNECTING_P2P:
          showOnlineView('waiting');
          els.onlineWaitingTitle.textContent = '相手と接続中…';
          els.onlineWaitingSub.textContent = 'P2P 通信を確立しています。まもなく取組開始です。';
          els.onlineRoomCodeBox.classList.add('is-hidden');
          els.onlineCancelBtn.textContent = 'キャンセル';
          break;

        case TRANSPORT_STATE.CONNECTED:
          startOnlineMatchSession(transport, detail.role, detail.roomCode);
          break;
      }
    });

    transport.onError(({ code, message }) => {
      if (activeTransport !== transport) return;
      activeTransport = null;

      const returnToJoinForm =
        onlineFlowContext === 'join' ||
        code === 'INVALID_ROOM_CODE' ||
        code === 'ROOM_NOT_FOUND' ||
        code === 'ROOM_FULL';

      if (returnToJoinForm) {
        showOnlineView('join');
        setJoinError(message || '入室できませんでした。');
        els.onlineRoomInput?.focus();
      } else {
        els.onlineDisconnectTitle.textContent = '接続できませんでした';
        els.onlineDisconnectReason.textContent =
          message || '通信エラーが発生しました。時間をおいて再度お試しください。';
        showOnlineView('disconnected');
      }
    });

    transport.onDisconnect(({ code, message }) => {
      if (activeTransport !== transport) return;
      const currentState = session.getState();
      const wasOnResult = currentState?.phase === MATCH_PHASE.MATCH_END;

      if (activeOnlineSession) {
        activeOnlineSession.dispose();
        activeOnlineSession = null;
      }
      activeTransport = null;

      if (wasOnResult) {
        // リザルト画面表示中なら結果・共有を維持しつつ再戦ボタンのみ無効化
        hud.updateRematchUi({ isOnline: true, disconnected: true });
        return;
      }

      // 試合中の切断はタイトルへ戻しつつ切断画面を表示
      session = cpuSession;
      currentMode = 'cpu';
      cpuSession.resetToTitle();
      pausedForHelp = false;
      els.helpModal.classList.add('is-hidden');
      inputController.resetState();
      inputController.setEnabled(false);
      hud.setMatchMode('cpu');
      hud.resetPhaseSync();

      els.onlineDisconnectTitle.textContent =
        code === 'peer_left' ? '相手が退室しました' : '接続が切れました';
      els.onlineDisconnectReason.textContent =
        message || '対戦相手との接続が切断されました。';
      showOnlineView('disconnected');
    });

    return transport;
  };

  const startOnlineMatchSession = (transport, role, roomCode) => {
    if (activeOnlineSession) {
      activeOnlineSession.dispose();
      activeOnlineSession = null;
    }

    currentMode = 'online';
    hud.setMatchMode('online', { role, roomCode });
    hud.updateRematchUi({ isOnline: true, localReady: false, remoteReady: false });

    const onRematchStateChange = (rematchState) => {
      if (currentMode !== 'online') return;
      hud.updateRematchUi({
        isOnline: true,
        localReady: rematchState.localReady,
        remoteReady: rematchState.remoteReady,
      });
    };

    if (role === 'host') {
      hideOnlineOverlay();
      hud.resetPhaseSync();
      prepareForMatchStart();

      activeOnlineSession = new OnlineHostSession(transport, {
        roomCode,
        params: GAME_PARAMS,
        onlineConfig: ONLINE_CONFIG,
        onRematchStateChange,
        onMatchRestart: () => {
          prepareForMatchStart();
          hud.updateRematchUi({ isOnline: true, localReady: false, remoteReady: false });
        },
      });
      session = activeOnlineSession;
      const events = activeOnlineSession.startMatch();
      hud.handleEvents(events);
      sfx.handleEvents(events);
    } else {
      // ホストから match_start が届くまでの数ミリ秒は待機表示を維持し、タイトルのチラつきを防ぐ
      showOnlineView('waiting');
      els.onlineWaitingTitle.textContent = '接続完了！';
      els.onlineWaitingSub.textContent = '取組開始を待っています…';
      els.onlineRoomCodeBox.classList.add('is-hidden');

      activeOnlineSession = new OnlineGuestSession(transport, {
        roomCode,
        params: GAME_PARAMS,
        onlineConfig: ONLINE_CONFIG,
        onRematchStateChange,
        onMatchStart: () => {
          hideOnlineOverlay();
          hud.resetPhaseSync();
          prepareForMatchStart();
          hud.updateRematchUi({ isOnline: true, localReady: false, remoteReady: false });
        },
      });
      session = activeOnlineSession;
    }

    trackEvent('match_start', {
      mode: 'online',
      role,
      camera: renderer.getCameraMode(),
    });
  };

  // --- タイトル＆試合UIイベント配線 ---
  els.startBtn.addEventListener('click', startCpuMatch);

  els.onlineOpenBtn?.addEventListener('click', () => {
    sfx.unlock();
    onlineFlowContext = 'menu';
    setJoinError('');
    showOnlineView('menu');
  });

  els.onlineCreateBtn?.addEventListener('click', () => {
    sfx.unlock();
    onlineFlowContext = 'host';
    const transport = createOnlineTransport();
    transport.createRoom();
  });

  els.onlineJoinModeBtn?.addEventListener('click', () => {
    onlineFlowContext = 'join';
    setJoinError('');
    showOnlineView('join');
    els.onlineRoomInput?.focus();
  });

  els.onlineRoomInput?.addEventListener('input', () => {
    const cleaned = normalizeRoomCode(els.onlineRoomInput.value);
    if (els.onlineRoomInput.value !== cleaned) {
      els.onlineRoomInput.value = cleaned;
    }
    setJoinError('');
  });

  els.onlineJoinForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    sfx.unlock();
    const code = normalizeRoomCode(els.onlineRoomInput.value);
    if (!isValidRoomCode(code)) {
      setJoinError('ルームコードは4〜12文字の英数字で入力してください。');
      els.onlineRoomInput?.focus();
      return;
    }
    onlineFlowContext = 'join';
    setJoinError('');
    const transport = createOnlineTransport();
    transport.joinRoom(code);
  });

  els.onlineCopyCodeBtn?.addEventListener('click', async () => {
    const code = els.onlineRoomCodeDisplay?.textContent?.trim();
    if (!code || code === '------') return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const tmp = document.createElement('textarea');
        tmp.value = code;
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand('copy');
        document.body.removeChild(tmp);
      }
      els.onlineCopyCodeBtn.textContent = 'コピーしました！';
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        if (els.onlineCopyCodeBtn) els.onlineCopyCodeBtn.textContent = 'コードをコピー';
      }, 1800);
    } catch {
      els.onlineCopyCodeBtn.textContent = 'コードを選択してコピー';
    }
  });

  els.onlineCancelBtn?.addEventListener('click', () => {
    teardownOnline(true);
    onlineFlowContext = 'menu';
    setJoinError('');
    showOnlineView('menu');
  });

  els.onlineJoinBackBtn?.addEventListener('click', () => {
    onlineFlowContext = 'menu';
    setJoinError('');
    showOnlineView('menu');
  });

  els.onlineMenuBackBtn?.addEventListener('click', () => {
    returnToTitle(true);
  });

  els.onlineRetryBtn?.addEventListener('click', () => {
    teardownOnline(false);
    onlineFlowContext = 'menu';
    setJoinError('');
    showOnlineView('menu');
  });

  els.onlineDisconnectHomeBtn?.addEventListener('click', () => {
    returnToTitle(false);
  });

  els.onlineLeaveBtn?.addEventListener('click', () => {
    returnToTitle(true);
  });

  els.rematchBtn.addEventListener('click', () => {
    if (currentMode === 'online' && activeOnlineSession) {
      const res = activeOnlineSession.requestRematch();
      if (res.started) {
        prepareForMatchStart();
        hud.handleEvents(res.events);
        sfx.handleEvents(res.events);
      }
      return;
    }
    startCpuMatch();
  });

  els.backTitleBtn.addEventListener('click', () => {
    returnToTitle(true);
  });

  els.cameraToggleBtn.addEventListener('click', toggleCamera);

  els.muteBtn.addEventListener('click', () => {
    const muted = sfx.toggleMute();
    if (!muted) sfx.unlock();
    hud.updateMuteButton(muted);
  });

  const setHelpOpen = (open) => {
    // オンライン対戦中は通信を止めず、ローカル入力のみ一時停止する
    pausedForHelp = open && currentMode === 'cpu';
    els.helpModal.classList.toggle('is-hidden', !open);
    inputController.setEnabled(!open);
  };
  els.helpBtn.addEventListener('click', () => setHelpOpen(true));
  els.helpCloseBtn.addEventListener('click', () => setHelpOpen(false));
  els.helpModal.addEventListener('click', (e) => {
    if (e.target === els.helpModal) setHelpOpen(false);
  });

  els.titleShareBtn.addEventListener('click', () =>
    shareMatchResult(null, profileStore.getProfile())
  );
  els.resultShareBtn.addEventListener('click', () =>
    shareMatchResult(lastMatchSummary, profileStore.getProfile())
  );

  window.addEventListener('resize', () => renderer.resize());
  const closeTransportOnUnload = () => {
    if (activeTransport) {
      activeTransport.close(true);
      activeTransport = null;
    }
  };
  window.addEventListener('beforeunload', closeTransportOnUnload);
  window.addEventListener('pagehide', closeTransportOnUnload);

  // --- 固定時間ステップ＋滑らか描画のメインループ ---
  const fixedDt = GAME_PARAMS.match.fixedTimeStep;
  const maxFrameDt = GAME_PARAMS.match.maxFrameDelta;
  let accumulator = 0;
  let lastTime = performance.now();

  function tick(now) {
    requestAnimationFrame(tick);

    const frameDt = Math.min(maxFrameDt, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;

    if (!pausedForHelp) {
      accumulator += frameDt;
      while (accumulator >= fixedDt) {
        const currentState = session.getState();
        const isPlayable =
          currentState.phase === MATCH_PHASE.FIGHTING ||
          currentState.phase === MATCH_PHASE.ROUND_INTRO;
        const localInput = isPlayable ? inputController.sample(fixedDt) : undefined;

        const events = session.step(fixedDt, localInput);
        if (events.length > 0) {
          renderer.handleEvents(events);
          hud.handleEvents(events);
          sfx.handleEvents(events);

          // プレイヤーが一本を取った時の決まり手を累計・称号へ記録
          const roundEndEv = events.find((e) => e.type === EVENT_TYPE.ROUND_END);
          if (roundEndEv && roundEndEv.winner === 0 && roundEndEv.kimarite?.id) {
            const res = profileStore.recordKimarite(roundEndEv.kimarite.id);
            if (res.newlyUnlocked.length > 0) {
              matchNewlyUnlockedTitles.push(...res.newlyUnlocked);
            }
            hud.renderProfile(res.profile, matchNewlyUnlockedTitles);
          }

          const matchEndEv = events.find((e) => e.type === EVENT_TYPE.MATCH_END);
          if (matchEndEv) {
            const latestProfile = profileStore.getProfile();
            hud.renderProfile(latestProfile, matchNewlyUnlockedTitles);
            if (currentMode === 'online' && activeOnlineSession) {
              hud.updateRematchUi({
                isOnline: true,
                ...activeOnlineSession.getRematchState(),
              });
            }
            lastMatchSummary = {
              mode: currentMode,
              won: matchEndEv.winner === 0,
              scores: matchEndEv.scores,
              kimarite: matchEndEv.kimarite,
              titleName: latestProfile.currentTitle?.name,
              stats: matchEndEv.stats[0],
            };
            trackEvent('match_end', {
              mode: currentMode,
              won: lastMatchSummary.won,
              score_p1: matchEndEv.scores[0],
              score_p2: matchEndEv.scores[1],
              kimarite: matchEndEv.kimarite?.id,
              title: latestProfile.currentTitle?.id,
              core_hits: matchEndEv.stats[0].coreHits,
              counters: matchEndEv.stats[0].counters,
            });
          }
        }
        accumulator -= fixedDt;
      }
    }

    const latestState = session.getState();
    hud.update(latestState, frameDt);
    renderer.render(latestState, frameDt);
  }

  requestAnimationFrame(tick);
}

bootstrap();
