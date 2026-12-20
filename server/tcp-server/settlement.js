'use strict';
const { db_get, db_upsert, matchTransaction } = require('./db');
const { getMatchContext, setMatchContext } = require('./match-engine');
const { clubRound, matchesClubRound } = require('./club-round');

// 联赛、排位和主线共用 power 回调。保存最近一次开赛的分流信息，
// 让重启后的回调和两种入口的重试都能找到同一张结算单。
const starts = {
  'pve@playGame': 'league', 'power@enterArmy': 'pve',
  'arena@fight': 'arena', 'kfArena@fight': 'kfArena',
  'club@chellenge': 'challenge', 'club@enterArmy': 'club', 'club@enterGroupArmy': 'group',
};
const finishes = {
  'pve@updateFightResult': 'league', 'power@updateFightResult': 'power',
  'arena@updateFightResult': 'arena', 'kfArena@updateFightResult': 'kfArena',
  'club@updateChellengeResult': 'challenge', 'club@updateFightResult': 'club',
  'club@updateGroupFightResult': 'group',
};

// 即使是同一关，退会或放弃后重开也不属于上次挑战。老档沿用保存的开启时间。
async function groupScope(userId) {
  const [p] = await db_get('players', { userId });
  if (!p?.clubId) return '';
  const club = await require('./handlers/club').getMyClub(p);
  return JSON.stringify([p.clubId, club?.extreme?.roundId ?? club?.extreme?.at ?? null]);
}

async function challengeScope(userId, targetId) {
  const [p] = await db_get('players', { userId });
  return { clubId: String(p?.clubId || ''), joined: String(p?.clubJoinTime || ''), targetId };
}

// HTTP 同时传命名表和位置数组，TCP 仅给 paramN。校验必须先于回执和恢复内存状态。
function sameField(values, expected, required = false) {
  const supplied = values.filter(v => v !== undefined);
  return (!required || supplied.length > 0) && supplied.every(v =>
    (typeof v === 'string' || Number.isSafeInteger(v)) && String(v) === String(expected));
}

async function settle(action, params, userId, q, dispatch) {
  const start = action.startsWith('match@createPowerMatch') ? 'pve' : starts[action];
  const finish = finishes[action];
  const settleLoans = ['player@getPlayerInfo','player@getMainPageInfo','member@getMemberInfo','member@upgradeSkill'].includes(action);
  const reward = settleLoans || action.startsWith('friends@') || [
    'activity@getReward','worldCup@chooseTeam',
    'quiz@getReward','quiz@exchange','quiz@play','quiz@share','quiz@getTaskReward',
    'member@buyMember','piece@negotiateMember','train@unlock','train@upgrade','club@increaseTechLv','arena@getInfo','arena@refreshOpponent',
    'member@increaseStar', 'member@increaseQuality', 'member@upgradeSkill', 'member@communicate',
    'bag@compoundGoods', 'member@learnAdvanceSkill',
    'player@buyEnergy', 'player@drinkCoffee',
    'field@enlargeSize', 'field@upgradeSeat', 'field@upgradeField',
    'member@teachMember', 'kfshop@upgradeEquipEpic', 'kfshop@buyEquipEpic', 'bag@equipMemberLegend', 'bag@unEquipMemberLegend',
    'player@addGuide', 'member@signMember', 'member@refreshMemberMarket',
    'member@train', 'member@saveTrain', 'member@trainOneKey', 'member@increaseWorthLv',
    'coach@teach', 'coach@communicate', 'coach@train', 'coach@saveTrain', 'coach@trainOneKey', 'coach@addBreakExp', 'coach@chooseBreakSkill',
    'member@openNewLegend', 'member@addMemberToLegend', 'member@activeLegend',
    'newLegend@addItem', 'newLegend@delItem', 'newLegend@inherit', 'newLegend@awakeScore',
    'member@trainAdvanceSkill', 'cheer@chasingGirl', 'cheer@breakUp', 'cheer@fireCheerDating',
    'cheer@useGift', 'cheer@chooseScene', 'cheer@reincarnation', 'cheer@awakeScore', 'cheer@awake',
    'pvp@cancelSign', 'pvp@getResultInfo', 'pvp@unlockChest', 'pvp@clearChestCd', 'pvp@getReward',
    'champion@unlockCoachItem', 'champion@unlockMemberItem', 'champion@buyExchangeItem',
    'pve@startNewLeague', 'pve@chooseSponsor', 'pve@beginNewSeason', 'pve@buyPveTimes', 'task@doneTask', 'mail@recieveItem', 'mail@recieveAll',
    'power@batchFight', 'power@stormFight', 'power@getFullReward', 'club@batchFight', 'club@openGroupArmy', 'club@giveUpGroupArmy',
    'groupmatch@reSet', 'honorcup@markGame', 'honorcup@saveMember'].includes(action)
    || /^(?:kfArena|arena)@(getRankReward|buyFightTimes|buy|refreshShop)$/.test(action);
  if (action === 'honorcup@updateFightResult') {
    const result = await matchTransaction(dispatch);
    const { getMS, resetMS } = require('./match-engine');
    const st = getMS(userId);
    if (result.state === 1 && st.matchKind === 'honorcup' &&
        st.matchId === (q?.matchId ?? params[1] ?? q?.param2)) resetMS(userId);
    return result;
  }
  if (action === 'honorcup@playGame') {
    const result = await matchTransaction(dispatch);
    if (result.state === 1) require('./honorcup-practice').activate(userId, result.data);
    return result;
  }
  if (!start && !finish && !reward) return dispatch();
  return matchTransaction(async () => {
    if (!start && !finish) {
      if (settleLoans) await require('./handlers/friends').settleRent(userId);
      const res = await dispatch();
      if (['power@batchFight', 'power@stormFight'].includes(action) &&
          res.state === 1 && res.data.state === 1 && res.data.tipType === 0 &&
          Array.isArray(res.data.drop) && res.data.drop.length) {
        await require('./task-status').recordDaily(userId, res.data.drop.length);
      }
      return res;
    }
    const mode = start || finish;
    const slot = ['challenge', 'club', 'group'].includes(mode) ? mode : 'power';
    const key = { userId, slot };
    const isClub = slot === 'club' || slot === 'group';
    const round = isClub ? clubRound(slot === 'group', !!finish, params, q) : null;
    if (isClub && !round) return { state: 0, data: { msg: '公会比赛参数不符' } };
    if (start) {
      const res = await dispatch();
      if (res.state === 1 && res.data.state !== 0) {
        await db_upsert('match_sessions', key, {
          mode, legacy: false, context: getMatchContext(userId), matchId: res.data.matchId || '', result: null,
          hallLineup: res.data.matchId && ['league','arena'].includes(mode)
            ? await require('./handlers/legend').openingHall(userId, res.data.attTeam?.members ?? res.data.teamData?.attTeam?.members) : [],
          formationTask: res.data.matchId && ['league','arena','kfArena'].includes(mode)
            ? await require('./task-status').openingFormationTask(userId, res.data.attTeam?.members) : 0,
          ...(isClub ? { bindMatchId: round.bound ? 1 : 0, signature: '' } : {}),
          ...(slot === 'challenge' ? {
            challenge: await challengeScope(userId, res.data.formationInfo.targetId),
            bindMatchId: res.data.bindMatchId === 1 ? 1 : 0, signature: '',
          } : {}),
          ...(slot === 'group' ? { groupScope: await groupScope(userId) } : {}),
        });
      }
      return res;
    }

    const session = (await db_get('match_sessions', key))[0];
    if (isClub && !matchesClubRound(session, round, userId)) {
      return { state: 0, data: { msg: '请核对公会关卡、比赛编号和原场成绩' } };
    }
    if (slot === 'group' && !session.result && session.groupScope !== undefined &&
        session.groupScope !== await groupScope(userId)) {
      return { state: 0, data: { msg: '团体挑战已变更，请重新进入' } };
    }
    const ctx = getMatchContext(userId);
    if (slot === 'power' && ctx.kind === 'honorcup') {
      return { state: 0, data: { msg: '请使用荣誉奖杯结算' } };
    }
    const kind = mode === 'power' ? (ctx.kind || session?.mode || 'pve') : mode;
    const expired = () => ({ state: 0, data: { msg: '比赛已过期，请核对本场赛果' } });
    if (session && session.mode !== kind) return expired();
    let id = '', arenaSignature = '';
    let leagueScore;
    // 旧端只报比分、对手和统计。新版在开场声明绑定，第五项随原包重试。
    if (slot === 'challenge') {
      const ids = [q?.matchId, q?.param5, params[4]];
      if ((session?.bindMatchId === 1 || ids.some(v => v !== undefined)) &&
          (!session?.challenge || !session.matchId || !sameField(ids, session.matchId, true))) return expired();
    }
    let challengeSignature = '';
    if (slot === 'challenge' && session?.challenge) {
      const { targetId, clubId, joined } = session.challenge;
      const current = await challengeScope(userId, targetId);
      const raw = q?.result ?? q?.param1 ?? params[0];
      const score = typeof raw === 'string' && /^(\d+)\s*[:：]\s*(\d+)$/.exec(raw);
      if (!clubId || clubId !== current.clubId || joined !== current.joined ||
          !sameField([q?.targetId,q?.param2,params[1]],targetId,true) ||
          !sameField([q?.result,q?.param1,params[0]],raw,true) ||
          !score || !score.slice(1).every(v => Number.isSafeInteger(Number(v)))) return expired();
      challengeSignature = JSON.stringify([targetId,Number(score[1]),Number(score[2])]);
      if (session.result && session.signature !== challengeSignature) return expired();
    }
    if (mode === 'league') {
      const result = require('./handlers/pve').readLeagueFightResult(userId, q, params);
      if (!result) return expired();
      id = result.matchId;
      leagueScore = result.result;
      if (session?.matchId && (!session.legacy || id) && session.matchId !== id) return expired();
    }
    const pending = session?.context?.arenaPending || ctx.arenaPending;
    const bound = pending?.bindMatchId === 1;
    // 原包个人副本只有三项参数。备用结算重发到新副本时，第四位旧场号不能当作星级提交。
    if (mode === 'power' && kind === 'pve' &&
        [q?.matchId,q?.param4,params[3]].some(v => v !== undefined && v !== '')) return expired();
    if (mode === 'power' && ['league','arena','kfArena'].includes(kind)) {
      // 旧备用入口如要首次结算，须显式携带本场编号。普通副本的三项参数无法证明比赛归属。
      // 已完成的旧场仅允许读取回执，新客户端排位只能使用对应玩法的结果入口。
      if (bound || (!session?.result && !session?.matchId) ||
          !sameField([q?.matchId,q?.param4,params[3]],session?.matchId,!session?.result)) return expired();
    }
    if (mode === 'arena' || mode === 'kfArena') {
      // 没有开场资料时由排位入口依次检查等级和在途对手，不建结算回执。
      if (!pending && !session?.result) return dispatch();
      if (!sameField([q?.matchId,q?.param5,params[4]],session?.matchId,bound)) return expired();
      const opponent = [q?.kfPlayerId,q?.arenaId,q?.param1,params[0]];
      if (pending && !sameField(bound ? opponent : opponent.filter(v => v !== ''),pending.arenaId,bound)) return expired();
      if (bound) {
        const score = q?.result ?? params[1] ?? q?.param2;
        if (!session?.matchId || pending.matchId !== session.matchId ||
            !sameField([q?.result,q?.param2,params[1]],score,true)) return expired();
        arenaSignature = JSON.stringify([mode,pending.arenaId,String(score)]);
        if (session.result && session.signature !== arenaSignature) return expired();
      }
    }
    // 老存档可能没有开赛记录，主线兼容旧版直接提交不同关卡或星级。
    const signature = isClub ? round.value : kind === 'pve' ? [q?.armyId ?? params?.[0], q?.goal ?? params?.[1], q?.powerId ?? params?.[2]].join(':') : challengeSignature || arenaSignature;
    if (session?.result && (!session.legacy || session.signature === signature) && (!ctx.kind || slot !== 'power')) {
      if (slot === 'group') {
        const data = session.result.data;
        if (!Number.isSafeInteger(data?.process) || data.process < 0 ||
            !Number.isSafeInteger(data.maxProcess) || data.maxProcess <= 0) {
          return { state: 0, data: { msg: '本场已结算，旧回执缺少有效进度，请返回公会查看' } };
        }
      }
      return structuredClone(session.result);
    }
    if (session?.context?.kind && !ctx.kind && slot === 'power') {
      setMatchContext(userId, kind, session.context);
    }
    if (kind === 'pve' && session?.context?.pveArmy) {
      const army = session.context.pveArmy;
      const powerId = Number(q?.powerId || params[2] || 1);
      const armyId = Number(q?.armyId || params[0] || 1);
      if (army.powerId !== powerId || army.armyId !== (armyId < 100 ? powerId * 1000 + armyId : armyId)) {
        return { state: 0, data: { msg: '关卡与当前比赛不一致' } };
      }
    }
    const res = await dispatch();
    if (res.state === 1 && res.data.state !== 0) {
      // 仅本队已开场且首次成功结算的比赛计入日常。旧回执及跨协议的重复请求在上方返回。
      if (session?.context && !session.legacy && !session.result) {
        if (kind === 'pve' && session.context.pveArmy) {
          await require('./task-status').recordDaily(userId, 1);
        } else if (kind === 'league' && session.context.leagueSeason?.tier) {
          await require('./task-status').recordDaily(userId, 0, session.context.leagueSeason.tier);
          if (session.hallLineup?.length) await require('./handlers/legend').hallAppearance(userId, session);
          await require('./task-status').recordLeagueGoals(userId, session, res.data, leagueScore);
        } else if ((mode === 'arena' || mode === 'kfArena') && bound &&
                   res.data.state === 1 && res.data.beforeRank > 0 && res.data.afterRank > 0) {
          if (mode === 'arena' && session.hallLineup?.length) await require('./handlers/legend').hallAppearance(userId, session);
          await require('./task-status').recordWinningFormation(userId, session, q?.result ?? params[1] ?? q?.param2);
        }
      }
      await db_upsert('match_sessions', key, {
        mode: kind, matchId: session?.matchId || id, legacy: !session || !!session.legacy,
        signature, result: structuredClone(res),
      });
    }
    return res;
  });
}

module.exports = { settle };
