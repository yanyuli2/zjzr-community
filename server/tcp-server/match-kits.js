'use strict';
// 1.apk / 4.4.apk 915a64b9 按 | 拆三段，c7cdce1e 依次给球衣、短裤、球袜上色。
// 1759827d 没有 # 会直接返回黑色。缺少球队实色时沿用 c7cdce1e.colorType 的两套 RGB。
const BLUE = '#51B7E9|#F9BA1E|#FFFFFF';
const RED = '#D83104|#0976D5|#B8A79B';

function kit(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const parts = value.split('|');
  if (parts.length !== 3 || !parts.every(v => /^#?[a-f0-9]{6}$/i.test(v))) return fallback;
  return parts.map(v => v.startsWith('#') ? v : '#' + v).join('|');
}

function matchKits(player) {
  const home = kit(player?.clothes1, BLUE);
  const away = kit(player?.clothes2, RED);
  // 两套自选球衣都属于玩家。未指定球衣的对手只用原包配色，避免与主队上衣同色。
  const rival = home.slice(0, 7).toUpperCase() === RED.slice(0, 7) ? BLUE : RED;
  return { home, away, rival };
}

module.exports = { matchKits };
