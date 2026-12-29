import { normalizeRoomCode } from '../config/online.js';

/**
 * ルームコード入力欄のイベントを配線する
 * - IME変換中（compositionstart〜compositionend、または input イベントの isComposing）は
 *   value を書き戻さず、変換確定後（compositionend）に正規化する
 * - 通常入力・貼り付け時は即座に大文字英数字へ正規化し、エラー表示をクリアする
 */
export function bindRoomCodeInput(
  inputEl,
  { onClearError = null, normalize = normalizeRoomCode } = {}
) {
  if (!inputEl) return () => {};

  let isComposing = false;

  const applyNormalizedValue = () => {
    const raw = inputEl.value;
    const cleaned = normalize(raw);
    if (raw === cleaned) return;

    const start = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : null;
    const end = typeof inputEl.selectionEnd === 'number' ? inputEl.selectionEnd : null;
    inputEl.value = cleaned;

    if (
      start !== null &&
      end !== null &&
      (start < raw.length || end < raw.length) &&
      typeof inputEl.setSelectionRange === 'function'
    ) {
      const nextStart = normalize(raw.slice(0, start)).length;
      const nextEnd = normalize(raw.slice(0, end)).length;
      try {
        inputEl.setSelectionRange(nextStart, nextEnd);
      } catch {
        // 一部環境で setSelectionRange が使えない場合は無視
      }
    }
  };

  const handleCompositionStart = () => {
    isComposing = true;
  };

  const handleCompositionEnd = () => {
    isComposing = false;
    applyNormalizedValue();
    onClearError?.();
  };

  const handleInput = (event) => {
    onClearError?.();
    if (isComposing || event?.isComposing || event?.inputType === 'insertCompositionText') {
      return;
    }
    applyNormalizedValue();
  };

  const handleBlur = () => {
    if (isComposing) {
      isComposing = false;
      applyNormalizedValue();
    }
  };

  inputEl.addEventListener('compositionstart', handleCompositionStart);
  inputEl.addEventListener('compositionend', handleCompositionEnd);
  inputEl.addEventListener('input', handleInput);
  inputEl.addEventListener('blur', handleBlur);

  return () => {
    inputEl.removeEventListener('compositionstart', handleCompositionStart);
    inputEl.removeEventListener('compositionend', handleCompositionEnd);
    inputEl.removeEventListener('input', handleInput);
    inputEl.removeEventListener('blur', handleBlur);
  };
}
