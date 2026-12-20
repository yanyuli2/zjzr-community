'use strict';

// 10cec43f:1574–1580、2214–2220。普通场上报星级，团体场上报主客比分。
// 命名字段、HTTP 的 paramN 及位置参数同时存在时不能相互覆盖。
function clubRound(group, finish, params, q = {}) {
  q = q || {};
  params = params || [];
  let valid = true;
  function field(index, ...names) {
    const all = [params[index], q['param' + (index + 1)], ...names.map(k => q[k])].filter(v => v !== undefined);
    if (all.some(v => !(typeof v === 'string' || Number.isSafeInteger(v)) || String(v) !== String(all[0]))) valid = false;
    return all.length ? String(all[0]) : undefined;
  }
  const natural = value => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : -1;
  const arg = group ? 1 : 2;
  let armyId = natural(field(arg - 1, 'armyId'));
  const powerId = group ? Math.floor(armyId / 1000) : natural(field(0, 'powerId'));
  if (powerId < 1 || armyId < 1) return null;
  if (!group && armyId < 100) armyId += powerId * 1000;
  if (!valid || !Number.isSafeInteger(armyId) || Math.floor(armyId / 1000) !== powerId) return null;
  if (finish === 'batch') {
    // 原包只传前两项，旧本地客户端可另外传次数。
    const num = natural(field(2, 'num') ?? '1');
    return valid && num >= 1 && num <= 10 ? { powerId, armyId, num } : null;
  }
  if (finish === 'manage') {
    const confirm = field(1, 'confirm');
    return valid ? { powerId, armyId, confirm } : null;
  }
  if (!finish) {
    // 旧路由有多余位置参数。只有 1 声明客户端会把本场编号带回。
    const flag = field(arg, 'bindMatchId');
    if (!valid || (q.bindMatchId !== undefined && flag !== '1')) return null;
    return { powerId, armyId, bound: flag === '1' };
  }
  const value = group ? field(arg, 'score') : field(arg, 'result', 'goal');
  const matchId = field(arg + 1, 'matchId');
  if (!valid) return null;
  if (!group) {
    const stars = natural(value);
    return stars >= 0 && stars <= 3 ? { powerId, armyId, matchId, stars, value } : null;
  }
  // gg_527:61 只有获胜的净胜球增加进度。旧版单数字仅作净胜球，不据此编造比分。
  const pair = /^(\d+):(\d+)$/.exec(value);
  const goals = natural(pair ? pair[1] : value);
  const conceded = pair ? natural(pair[2]) : 0;
  if (goals < 0 || conceded < 0) return null;
  return { powerId, armyId, matchId, value, goals, net: Math.max(0, goals - conceded), hasScore: !!pair };
}

function matchesClubRound(session, round, userId) {
  if (!session || session.legacy || !round || typeof session.matchId !== 'string') return false;
  const prefix = 'club_' + userId + '_' + round.powerId + '_' + round.armyId + '_';
  if (!session.matchId.startsWith(prefix) || !/^[1-9]\d*$/.test(session.matchId.slice(prefix.length))) return false;
  if (session.result && session.signature && session.signature !== round.value) return false;
  if (session.bindMatchId != null && ![0, 1].includes(session.bindMatchId)) return false;
  return round.matchId === undefined ? !session.bindMatchId : round.matchId === session.matchId;
}

// c5fb3594:186–210、13b41ad1。普通章节、派遣页与快攻都要求已打过且至少一星。
// 旧档的 star 和 attacked 无法区分来源，保留原值。新团体成绩只记 groupStar。
function ordinaryStars(row) {
  if (!row || ![1, '1', true].includes(row.attacked)) return 0;
  const value = typeof row.star === 'string' && /^\d+$/.test(row.star) ? Number(row.star) : row.star;
  return [1, 2, 3].includes(value) ? value : 0;
}

module.exports = { clubRound, matchesClubRound, ordinaryStars };
