/**
 * 共有機能（Web Share API + X共有フォールバック）＆ GA4 イベント送信ヘルパー
 */

export const GAME_SHARE_URL = 'https://x.gd/cHdtR';

export function trackEvent(eventName, params = {}) {
  try {
    if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
      window.gtag('event', eventName, params);
    }
  } catch {
    // オフライン・ブロック時は無視
  }
}

export function buildShareText(matchResult = null, profile = null) {
  if (!matchResult) {
    const titleSuffix =
      profile?.currentTitle && profile.currentTitle.id !== 'rookie'
        ? `（称号：${profile.currentTitle.name}）`
        : '';
    return `3D押し相撲ゲーム「押し相撲アリーナ」で真剣勝負！相手の傾きから芯を読んで押し崩せ！${titleSuffix} #押し相撲アリーナ`;
  }
  const { won, scores, stats, kimarite, titleName, mode } = matchResult;
  const verdict = won ? '勝利！' : '惜敗…';
  const kimaritePart = kimarite?.name ? `決まり手：${kimarite.name}` : '';
  const modeLabel = mode === 'online' ? 'オンライン対戦' : 'CPU戦';

  const details = [];
  if (titleName) details.push(`称号：${titleName}`);
  if (stats?.coreHits > 0) details.push(`芯ヒット${stats.coreHits}回`);
  if (stats?.counters > 0) details.push(`引きカウンター${stats.counters}回`);
  const detailStr = details.length > 0 ? `（${details.join('・')}）` : '';

  return `3D押し相撲「押し相撲アリーナ」${modeLabel}に ${scores[0]}-${scores[1]} で${verdict}${kimaritePart}${detailStr} #押し相撲アリーナ`;
}

export function buildXShareIntentUrl(matchResult = null, profile = null, url = GAME_SHARE_URL) {
  const text = buildShareText(matchResult, profile);
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
}

export async function shareMatchResult(matchResult = null, profile = null) {
  const text = buildShareText(matchResult, profile);
  const url = GAME_SHARE_URL;

  trackEvent('share_click', {
    has_result: Boolean(matchResult),
    won: matchResult ? Boolean(matchResult.won) : undefined,
    kimarite: matchResult?.kimarite?.id,
  });

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: '押し相撲アリーナ | 3D押し相撲',
        text,
        url,
      });
      trackEvent('share', { method: 'web_share_api' });
      return { method: 'web_share_api', shared: true };
    } catch (err) {
      // ユーザーが共有シートをキャンセルした場合はフォールバックしない
      if (err && err.name === 'AbortError') {
        return { method: 'web_share_api', shared: false };
      }
    }
  }

  // フォールバック：X（旧Twitter）共有インテントを開く
  const intentUrl = buildXShareIntentUrl(matchResult, profile, url);
  window.open(intentUrl, '_blank', 'noopener,noreferrer');
  trackEvent('share', { method: 'x_intent' });
  return { method: 'x_intent', shared: true };
}
