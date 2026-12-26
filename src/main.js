import { GAME_PARAMS } from './config/params.js';
import { CAMERA_MODE, EVENT_TYPE, MATCH_PHASE } from './game/constants.js';
import { KimariteProfileStore } from './game/kimarite.js';
import { LocalCpuSession } from './game/session.js';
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
    resultOverlay: document.getElementById('result-overlay'),
    helpModal: document.getElementById('help-modal'),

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

    titlePlayerTitle: document.getElementById('title-player-title'),
    titleKimariteSummary: document.getElementById('title-kimarite-summary'),
    startBtn: document.getElementById('start-btn'),
    titleShareBtn: document.getElementById('title-share-btn'),

    resultVerdict: document.getElementById('result-verdict'),
    resultScore: document.getElementById('result-score'),
    resultKimarite: document.getElementById('result-kimarite'),
    resultPlayerTitle: document.getElementById('result-player-title'),
    resultTitleNew: document.getElementById('result-title-new'),
    resultKimariteCounts: document.getElementById('result-kimarite-counts'),
    statCoreHits: document.getElementById('stat-core-hits'),
    statCounters: document.getElementById('stat-counters'),
    statChargeHits: document.getElementById('stat-charge-hits'),
    statBreaks: document.getElementById('stat-breaks'),
    rematchBtn: document.getElementById('rematch-btn'),
    resultShareBtn: document.getElementById('result-share-btn'),
    backTitleBtn: document.getElementById('back-title-btn'),
  };

  // セッション・プロフィール・描画・音声・HUDの初期化（対戦ロジックはセッション内部で完全分離）
  const session = new LocalCpuSession(GAME_PARAMS);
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
  hud.renderProfile(profileStore.getProfile(), []);

  const startNewMatch = () => {
    sfx.unlock();
    pausedForHelp = false;
    els.helpModal.classList.add('is-hidden');
    inputController.resetState();
    inputController.setEnabled(true);
    lastMatchSummary = null;
    matchNewlyUnlockedTitles = [];

    const events = session.startMatch();
    hud.handleEvents(events);
    sfx.handleEvents(events);
    trackEvent('match_start', { mode: 'cpu', camera: renderer.getCameraMode() });
  };

  // --- UIイベント配線 ---
  els.startBtn.addEventListener('click', startNewMatch);
  els.rematchBtn.addEventListener('click', startNewMatch);

  els.backTitleBtn.addEventListener('click', () => {
    pausedForHelp = false;
    inputController.resetState();
    hud.renderProfile(profileStore.getProfile(), []);
    session.resetToTitle();
  });

  els.cameraToggleBtn.addEventListener('click', toggleCamera);

  els.muteBtn.addEventListener('click', () => {
    const muted = sfx.toggleMute();
    if (!muted) sfx.unlock();
    hud.updateMuteButton(muted);
  });

  const setHelpOpen = (open) => {
    pausedForHelp = open;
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
            lastMatchSummary = {
              won: matchEndEv.winner === 0,
              scores: matchEndEv.scores,
              kimarite: matchEndEv.kimarite,
              titleName: latestProfile.currentTitle?.name,
              stats: matchEndEv.stats[0],
            };
            trackEvent('match_end', {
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
