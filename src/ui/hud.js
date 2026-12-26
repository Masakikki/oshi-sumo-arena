import { GAME_PARAMS } from '../config/params.js';
import { CAMERA_MODE, EVENT_TYPE, FIGHTER_STATE, MATCH_PHASE } from '../game/constants.js';

const ROUND_LABELS = ['一番目', '二番目', '千秋楽'];

const WIN_REASON_LABELS = {
  core: '芯を捉えて押し崩し！',
  counter: '見事な引きカウンター！',
  charge: '渾身の溜め押し！',
  charge_break: '溜めの隙を突いて崩し！',
  push: '力強い押し倒し！',
};

/**
 * HUD・画面オーバーレイ・演出テロップ管理
 */
export class GameHud {
  constructor(els) {
    this.els = els;
    this.calloutTimer = 0;
    this.lastPhase = null;
    this.onlineOverlayVisible = false;
  }

  setMatchMode(mode, { role = 'host' } = {}) {
    const isOnline = mode === 'online';
    if (this.els.p1Name) {
      this.els.p1Name.textContent = isOnline && role === 'guest' ? '西：あなた' : '東：あなた';
    }
    if (this.els.p2Name) {
      if (!isOnline) {
        this.els.p2Name.textContent = '西：CPU';
      } else {
        this.els.p2Name.textContent = role === 'guest' ? '東：対戦相手' : '西：対戦相手';
      }
    }
    if (this.els.onlineLeaveBtn) {
      this.els.onlineLeaveBtn.classList.toggle('is-hidden', !isOnline);
    }
    if (!isOnline) {
      this.updateRematchUi({ isOnline: false });
    }
  }

  setOnlineOverlayVisible(visible) {
    this.onlineOverlayVisible = Boolean(visible);
    if (this.els.onlineOverlay) {
      this.els.onlineOverlay.classList.toggle('is-hidden', !this.onlineOverlayVisible);
    }
    if (this.lastPhase === MATCH_PHASE.TITLE && this.els.titleOverlay) {
      this.els.titleOverlay.classList.toggle('is-hidden', this.onlineOverlayVisible);
    }
  }

  resetPhaseSync() {
    this.lastPhase = null;
  }

  updateRematchUi({ isOnline = false, localReady = false, remoteReady = false, disconnected = false } = {}) {
    const statusEl = this.els.resultRematchStatus;
    const btn = this.els.rematchBtn;

    if (!isOnline) {
      if (statusEl) {
        statusEl.textContent = '';
        statusEl.dataset.state = 'idle';
        statusEl.classList.add('is-hidden');
      }
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'もう一度対戦';
      }
      return;
    }

    if (statusEl) {
      statusEl.classList.remove('is-hidden');
      if (disconnected) {
        statusEl.textContent = '対戦相手が退室しました';
        statusEl.dataset.state = 'disconnected';
      } else if (localReady && !remoteReady) {
        statusEl.textContent = '相手の再戦承諾を待っています…';
        statusEl.dataset.state = 'waiting';
      } else if (!localReady && remoteReady) {
        statusEl.textContent = '相手が再戦を希望しています！';
        statusEl.dataset.state = 'requested';
      } else {
        statusEl.textContent = 'もう一度同じ相手と対戦できます';
        statusEl.dataset.state = 'idle';
      }
    }

    if (btn) {
      if (disconnected) {
        btn.disabled = true;
        btn.textContent = '再戦できません';
      } else if (localReady && !remoteReady) {
        btn.disabled = true;
        btn.textContent = '相手の再戦待ち…';
      } else if (!localReady && remoteReady) {
        btn.disabled = false;
        btn.textContent = '再戦を承諾する';
      } else {
        btn.disabled = false;
        btn.textContent = '再戦を申し込む';
      }
    }
  }

  update(state, dt) {
    if (!state) return;

    const p1 = state.fighters[0];
    const p2 = state.fighters[1];
    const maxBal = GAME_PARAMS.balance.max;
    const maxStam = GAME_PARAMS.stamina.max;

    // バランスゲージ更新
    this._setBar(this.els.p1BalanceFill, p1.balance / maxBal);
    this._setBar(this.els.p2BalanceFill, p2.balance / maxBal);
    this.els.p1BalanceFill.classList.toggle('is-danger', p1.balance < 32);
    this.els.p2BalanceFill.classList.toggle('is-danger', p2.balance < 32);

    // スタミナゲージ更新
    this._setBar(this.els.p1StaminaFill, p1.stamina / maxStam);
    this._setBar(this.els.p2StaminaFill, p2.stamina / maxStam);
    const p1Low = p1.stamina < GAME_PARAMS.stamina.lowStaminaThreshold;
    this.els.p1StaminaFill.classList.toggle('is-low', p1Low);

    // 星取り（2本先取）
    this._updateStars(this.els.p1Stars, state.scores[0]);
    this._updateStars(this.els.p2Stars, state.scores[1]);

    // ラウンド表示
    const label = ROUND_LABELS[state.roundNumber - 1] || `${state.roundNumber}番目`;
    this.els.roundBadge.textContent = label;

    // 溜め押しリングゲージ（押すボタン外周）
    const charging = p1.state === FIGHTER_STATE.CHARGING;
    this.els.pushBtn.classList.toggle('is-charging', charging);
    this.els.pushBtn.classList.toggle('is-exhausted', p1.stamina < GAME_PARAMS.stamina.pushMinToExecute);
    this.els.pullBtn.classList.toggle('is-exhausted', p1.stamina < GAME_PARAMS.stamina.pullMinToExecute);

    if (this.els.chargeRingProgress) {
      const circumference = 2 * Math.PI * 46;
      const ratio = charging ? p1.chargeRatio : 0;
      this.els.chargeRingProgress.style.strokeDasharray = `${circumference}`;
      this.els.chargeRingProgress.style.strokeDashoffset = `${circumference * (1 - ratio)}`;
    }

    // 重心インジケータ（自分の前傾／後傾のみさりげなく表示。相手の芯は一切表示しない）
    if (this.els.leanIndicator) {
      if (p1.leanForward > 0.35) {
        this.els.leanIndicator.textContent = '前傾（押し強・引きに弱）';
        this.els.leanIndicator.dataset.stance = 'forward';
      } else if (p1.leanForward < -0.35) {
        this.els.leanIndicator.textContent = '後傾（守り・引き耐性）';
        this.els.leanIndicator.dataset.stance = 'back';
      } else {
        this.els.leanIndicator.textContent = '自然体';
        this.els.leanIndicator.dataset.stance = 'neutral';
      }
    }

    // 画面レイヤー表示切替
    if (this.lastPhase !== state.phase) {
      this.lastPhase = state.phase;
      const isTitle = state.phase === MATCH_PHASE.TITLE;
      const isMatchEnd = state.phase === MATCH_PHASE.MATCH_END;
      const showCombatUi = !isTitle && !isMatchEnd;

      this.els.titleOverlay.classList.toggle('is-hidden', !isTitle || this.onlineOverlayVisible);
      this.els.resultOverlay.classList.toggle('is-hidden', !isMatchEnd);
      this.els.hudTop.classList.toggle('is-hidden', isTitle);
      this.els.controlsLayer.classList.toggle('is-hidden', !showCombatUi);

      if (isMatchEnd) {
        this._renderResult(state);
      }
    }

    // 演出テロップ減衰
    if (this.calloutTimer > 0) {
      this.calloutTimer = Math.max(0, this.calloutTimer - dt);
      if (this.calloutTimer === 0) {
        this.els.callout.classList.remove('is-visible');
      }
    }
  }

  handleEvents(events) {
    for (const ev of events) {
      switch (ev.type) {
        case EVENT_TYPE.ROUND_START:
          this.showCallout(ROUND_LABELS[ev.round - 1] || `${ev.round}番目`, 'はっけよい…', 'neutral', 1.0);
          break;
        case EVENT_TYPE.FIGHT_START:
          this.showCallout('のこった！', '', 'gold', 0.65);
          break;
        case EVENT_TYPE.HIT_CORE:
          // ヒット後のみフィードバック表示（事前マーカーは一切なし）
          if (ev.attacker === 0) {
            this.showCallout('芯！', ev.isCharge ? '会心の溜め押し' : '体勢を大きく崩した！', 'core', 0.72);
          } else {
            this.showCallout('芯を突かれた！', '', 'danger', 0.65);
          }
          break;
        case EVENT_TYPE.HIT_CHARGE_BREAK:
          this.showCallout(
            ev.attacker === 0 ? '溜め崩し！' : '溜めを潰された！',
            '',
            ev.attacker === 0 ? 'core' : 'danger',
            0.75
          );
          break;
        case EVENT_TYPE.COUNTER_PULL:
          this.showCallout(
            ev.puller === 0 ? '引き一閃！' : '引きに嵌った！',
            ev.wasChargeAttack ? '大技をいなした！' : 'カウンター成立',
            ev.puller === 0 ? 'counter' : 'danger',
            0.85
          );
          break;
        case EVENT_TYPE.PULL_WHIFF:
          if (ev.fighter === 0) {
            this.showCallout('空振り！', '隙ができた', 'danger', 0.55);
          }
          break;
        case EVENT_TYPE.STAMINA_EMPTY:
          if (ev.fighter === 0) {
            this.showCallout('スタミナ不足', '', 'neutral', 0.45);
          }
          break;
        case EVENT_TYPE.ROUND_END: {
          const title = ev.winner === 0 ? '一本！' : '一本取られた…';
          const kimariteName = ev.kimarite?.name;
          const sub = kimariteName
            ? `決まり手：${kimariteName}`
            : WIN_REASON_LABELS[ev.reason] || '勝負あり！';
          this.showCallout(title, sub, ev.winner === 0 ? 'gold' : 'danger', 1.65);
          break;
        }
      }
    }
  }

  renderProfile(profile, newlyUnlocked = []) {
    if (!profile) return;
    const titleName = profile.currentTitle?.name || '見習い押し手';

    if (this.els.titlePlayerTitle) {
      this.els.titlePlayerTitle.textContent = titleName;
    }
    if (this.els.resultPlayerTitle) {
      this.els.resultPlayerTitle.textContent = titleName;
    }
    if (this.els.resultTitleNew) {
      const hasNew = Array.isArray(newlyUnlocked) && newlyUnlocked.length > 0;
      this.els.resultTitleNew.classList.toggle('is-hidden', !hasNew);
      if (hasNew) {
        const latest = newlyUnlocked[newlyUnlocked.length - 1];
        this.els.resultTitleNew.textContent = `新称号「${latest.name}」`;
      }
    }

    const chipEntries = [
      ['押し倒し', profile.counts.oshitaoshi || 0],
      ['突き倒し', profile.counts.tsukitaoshi || 0],
      ['引き落とし', profile.counts.hikiotoshi || 0],
      ['寄り倒し', profile.counts.yoritaoshi || 0],
    ];
    const renderChips = (container, hideIfAllZero = false) => {
      if (!container) return;
      const total = chipEntries.reduce((s, [, c]) => s + c, 0);
      if (hideIfAllZero && total === 0) {
        container.innerHTML = '';
        return;
      }
      container.innerHTML = chipEntries
        .map(([label, count]) => `<span class="kimarite-chip">${label}<strong>${count}</strong></span>`)
        .join('');
    };

    renderChips(this.els.titleKimariteSummary, true);
    renderChips(this.els.resultKimariteCounts, false);
  }

  showCallout(mainText, subText = '', tone = 'neutral', duration = 0.8) {
    this.els.calloutMain.textContent = mainText;
    this.els.calloutSub.textContent = subText;
    this.els.callout.dataset.tone = tone;
    this.els.callout.classList.remove('is-visible');
    // リフローでアニメーションを再トリガー
    void this.els.callout.offsetWidth;
    this.els.callout.classList.add('is-visible');
    this.calloutTimer = duration;
  }

  updateCameraButton(mode) {
    const isFp = mode === CAMERA_MODE.FIRST_PERSON;
    const label = isFp ? '視点：一人称' : '視点：斜め上';
    if (this.els.cameraToggleBtn) {
      this.els.cameraToggleBtn.textContent = label;
    }
  }

  updateMuteButton(muted) {
    if (this.els.muteBtn) {
      this.els.muteBtn.textContent = muted ? '音：OFF' : '音：ON';
      this.els.muteBtn.setAttribute('aria-pressed', String(muted));
    }
  }

  _setBar(el, ratio) {
    if (!el) return;
    const pct = Math.max(0, Math.min(100, ratio * 100));
    el.style.width = `${pct.toFixed(1)}%`;
  }

  _updateStars(container, count) {
    if (!container) return;
    const dots = container.querySelectorAll('.star-dot');
    dots.forEach((dot, i) => {
      dot.classList.toggle('is-won', i < count);
    });
  }

  _renderResult(state) {
    const won = state.matchWinner === 0;
    this.els.resultVerdict.textContent = won ? '勝ち名乗り！' : '惜敗…';
    this.els.resultVerdict.dataset.outcome = won ? 'win' : 'lose';
    this.els.resultScore.textContent = `${state.scores[0]} − ${state.scores[1]}`;

    if (this.els.resultKimarite) {
      const kimariteName = state.lastKimarite?.name || '押し倒し';
      this.els.resultKimarite.textContent = `決まり手：${kimariteName}`;
    }

    const st = state.stats[0];
    this.els.statCoreHits.textContent = `${st.coreHits} 回`;
    this.els.statCounters.textContent = `${st.counters} 回`;
    this.els.statChargeHits.textContent = `${st.chargeHits} 回`;
    this.els.statBreaks.textContent = `${st.chargeBreaks} 回`;
  }
}
