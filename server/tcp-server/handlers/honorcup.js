'use strict';
// ============================================================
// 荣誉奖杯 (honorcup@) handler
// 世界杯和洲际杯
// ============================================================

const { randomUUID } = require('node:crypto');
const { db_get, db_update, db_upsert } = require('../db');
const { getPlayerName, getPlayerPic } = require('../game-data');
const { buildFullMemberInfo } = require('./squad');
const practice = require('../honorcup-practice');

// 原包 a1a602dd、edcea00e 和 ima-sync 047、042。杯级进度按已核实的挑战数，
// 101 的十轮双循环不是杯级 8 次胜利。图标能证实券种，不能推出发放张数。
const CUP_DEFS = {
  1: { type: 1, target: '101', name: '世界杯' },
  2: { type: 2, target: '201', name: '洲际杯' },
};
const TARGET_DEFS = {
  101: { name: '国足12强', reward: [{ type: 36, breakStar: 1 }] },
  201: { name: '04国足亚洲杯', reward: [] },
};

function reject(msg) {
  return { state: 0, data: { state: 0, msg } };
}

// 原包命名字段与 Application 的位置参数需指向同一项。缺失和冲突均不猜目标。
function argument(q, params, name, at) {
  const values = [q?.[name], params?.[at], q?.['param' + (at + 1)]].filter(v => v !== undefined);
  if (!values.length) return undefined;
  if (values.some(v => typeof v !== 'string' && !Number.isSafeInteger(v))) return null;
  return values.every(v => String(v) === String(values[0])) ? String(values[0]) : null;
}

function validScore(value) {
  return typeof value === 'string' && /^\d+:\d+$/.test(value) &&
    value.split(':').every(n => Number.isSafeInteger(Number(n)));
}

function claimed(prog) {
  return [true, 1, '1'].includes(prog?.rewardGot) || [true, 1, '1'].includes(prog?.rewardFlag);
}

// 047:35–37、042:19–27、edcea00e:121–162。只读正式赛果，旧领奖标记及练习胜场均不作资格。
function passedQualifier(progress) {
  const p = progress?.[101];
  return !!p && !Array.isArray(p) && (p.target == null || [101,'101'].includes(p.target)) &&
    [false,0,'0'].includes(p.practice ?? false) && [4,'4'].includes(p.flag) &&
    [10,'10'].includes(p.currRound) && [1,2,'1','2'].includes(p.rank);
}

// 58f58337:608、680–684。按原名单的「位置:卡号」回查，不接受同名替代卡和自有卡。
function asianSelection(index, memberStrs) {
  if (![1,2,'1','2'].includes(index) || typeof memberStrs !== 'string' || memberStrs.length > 180) return null;
  const keys = memberStrs.split(';');
  if (keys.length !== 18 || new Set(keys).size !== 18) return null;
  const {lines} = practice.choices('201')[Number(index)-1];
  const pool = new Map(lines.flatMap(l=>l.members.map(m=>[l.line+':'+m.id,m])));
  const selected = keys.map(k=>pool.get(k));
  if (selected.some(m=>!m) || new Set(selected.map(m=>m.line)).size !== lines.length) return null;
  return { roster:{index:Number(index),memberStrs}, members:selected.map(m=>({memberId:m.id})) };
}

function asianStatus(data) {
  const saved = data?.savedMembers;
  const old = saved?.[201];
  const selection = old != null && asianSelection(old.index,old.memberStrs);
  const target = data?.progress?.[201];
  const untouched = target == null || (typeof target === 'object' && !Array.isArray(target) &&
    [201,'201'].includes(target.target ?? 201) && [0,'0'].includes(target.flag ?? 0) &&
    [0,'0'].includes(target.doneTimes ?? 0) && [target.rewardFlag,target.rewardGot].every(v=>[false,0,'0'].includes(v ?? false)));
  const canSave = passedQualifier(data?.progress) && untouched &&
    (saved == null || (typeof saved === 'object' && !Array.isArray(saved))) &&
    (old == null || !!selection);
  return {canSave,selection};
}

function cupsForClient(data) {
  // 旧存档把第二座奖杯的 type 写成了 8。只变换响应，保留已保存的赛季及其他字段。
  const saved = Array.isArray(data.cups) ? data.cups : [];
  return Object.values(CUP_DEFS).map(({ type, name }) => {
    const old = saved.find(c => Number(c?.type) === type) ||
      (type === 2 && saved.find(c => Number(c?.type) === 8 && Number(c?.cupId ?? 2) === 2));
    return { cupId: type, state: 1, seasons: [{ season: 1 }], ...old, type, name, hasTip: false };
  });
}

async function getHonorcupData(userId) {
  const [data] = await db_get('honorcups', { userId });
  if (data) return data;
  const initial = {
    userId, cups: cupsForClient({}), dailyTip: false, dailyLastGet: 0, history: [],
    progress: { 101: { doneTimes: 0, rewardGot: false }, 201: { doneTimes: 0, rewardGot: false } },
    savedMembers: {},
  };
  await db_upsert('honorcups', { userId }, initial);
  return initial;
}

function availableTimes(player, now) {
  // ima-sync 047:25。满额时不能预存额外次数，未满额保留半周期。
  const interval = 12 * 60 * 60 * 1000;
  const raw = player.honorcupTimes ?? 2;
  if (!['0', '1', '2', 0, 1, 2].includes(raw)) return null;
  const value = Number(raw);
  const at = Number(player.honorcupRegenAt);
  const from = Number.isSafeInteger(at) && at > 0 && at <= now ? at : now;
  const gained = Math.floor((now - from) / interval);
  const count = Math.min(2, value + gained);
  const anchor = count === 2 ? now : from + gained * interval;
  return { count, anchor, left: interval - (now - anchor) };
}

async function buildEditorNpcInfo(userId, memberId) {
  const mid = parseInt(memberId) || 0;
  const dbRows = await db_get('members_db', { memberId: mid });
  const dbData = dbRows[0] || null;
  const userRows = await db_get('members', { userId, memberId: mid });
  const userData = /^80[12]01\d{2}$/.test(String(mid)) ? null : userRows[0] || null;

  if (!dbData && !userData) {
    // 回退：生成一个基本对象
    return {
      id: mid, name: getPlayerName(mid) || '球员', pic: getPlayerPic(mid) || String(mid),
      quality: 1, teamBadge: '', type: 0, specialMember: 0, foot: 'R',
      hp: 250, additionalHp: 0, resist: 170, additionalResist: 0, ability: 1500, endure: 1,
      def: 170, additionalDef: 0, intercept: 160, additionalIntercept: 0, keep: 120, additionalKeep: 0,
      att: 170, additionalAtt: 0, pass: 160, additionalPass: 0, kick: 140, additionalKick: 0,
      skills: [],
    };
  }

  return buildFullMemberInfo(dbData || {}, userData || {});
}

// 9ed7ffaf、441ec2bc。首次查询用 16 + info，随后会发 10116、1014 或 10104。
// 在通用换人逻辑之前分流，不能用系统卡号覆盖玩家的联赛阵容。
async function formation(action, params, userId, q, sceneAt = 0) {
  const tactics = action === 'formation@getTactics' || sceneAt !== 0;
  const type = argument(q, params, tactics ? 'scene' : 'formationType', sceneAt);
  if (tactics && type !== '16') return reject('杯赛战术参数不符');
  if (action === 'formation@chooseTactics' || action === 'formation@deleteTactics') {
    return reject('国足练习不使用俱乐部战术');
  }

  // 304099ba:41、928、1767。中场用比赛编号，备战用轮次编号。原包动作名保留了尾空格。
  const prepare = action === 'formation@getPrepareFormation ' || action === 'formation@getPrepareFormation';
  if (prepare || action === 'formation@reEnterGame' || action === 'formation@useTactics') {
    const id = argument(q, params, 'args', tactics ? 3 : 1);
    const [session] = await db_get('match_sessions', { userId, slot: 'honorcup' });
    if (type !== '16' || !id || session?.mode !== 'practice' || session.result || session.matchId !== id) {
      return reject('练习比赛编号不符');
    }
    const half = practice.reenter(userId, session, prepare);
    if (!half) return reject('请重进当前练习');
    if (tactics) {
      if (argument(q, params, 'times', 0) !== '1' || argument(q, params, 'gameState', 1) !== '2') {
        return reject('杯赛中场参数不符');
      }
      // 45 分钟定时通知，客户端忽略回包。没有核实的战术效果，不能改俱乐部阵型和教练。
      return { state: 1, data: { state: 1, practice: true, applied: false } };
    }
    return half;
  }
  if (action === 'formation@getTactics') {
    const [cup] = await db_get('honorcups', { userId });
    if (!practice.valid(cup?.practice) || argument(q, params, 'args', 2) !== cup.practice.matchId) {
      return reject('请重新进入国足练习');
    }
    return { state: 1, data: { tactics: [], practice: true } };
  }
  // 43727e35:362–430。赛前只传 16、本轮编号、0。没有第 4 个目标参数。
  // 仅 101 支持本地练习，须再用本队当前轮号校验。半场直接走 reEnterGame。
  const precheck = action === 'formation@getPreFormationState';
  const info = argument(q, params, 'info', 3);
  if (precheck && (type !== '16' || info !== undefined || argument(q, params, 'gameState', 2) !== '0')) {
    return reject('杯赛赛前参数不符');
  }
  const target = precheck ? '101' : type === '16' ? info : type?.slice(0, 3);
  if (target !== '101' || (type !== '16' && !/^101(?:16|04|4)$/.test(type)) ||
      (info && info !== target && action === 'formation@getFormation')) return reject('杯赛布阵参数不符');
  const [data] = await db_get('honorcups', { userId });
  const p = data?.practice;
  const args = argument(q, params, 'args', action === 'formation@getFormation' ? 2 : 1);
  if (!practice.valid(p) || p.scores.length === practice.ROUNDS || claimed(data.progress?.[target]) ||
      args !== p.matchId) return reject('请重新进入国足练习');
  if (precheck) {
    // 国足阵容独立保存，原包按 Lua 真值判断是否将变更写入俱乐部预设。
    return { state: 1, data: { state: 1, change: false } };
  }
  if (action === 'formation@getFormation') {
    const pair = practice.teams(target, p);
    return pair ? { state: 1, data: practice.prepare(pair) } : reject('系统阵容异常');
  }
  const [session] = await db_get('match_sessions', { userId, slot: 'honorcup' });
  if (type !== '10116' || (session?.roundKey === p.matchId && !session.result)) {
    return reject('请在本轮练习开场前调整阵容');
  }
  const value = argument(q, params, action === 'formation@changeMember' ? 'formationStr' : 'formationId', 2);
  const next = practice.change(p, action, value);
  if (!next) return reject('仅可调整本次入选的系统球员和阵型');
  await db_update('honorcups', { userId }, { practice: next });
  return { state: 1, data: { state: 1 } };
}

async function handle(action, params, userId, q) {
  const arg = (name, at = 0) => argument(q, params, name, at);

  if (action === 'honorcup@getinfo') {
    const data = await getHonorcupData(userId);
    return { state: 1, data: { cups: cupsForClient(data), daliyTip: false } };
  }

  if (action === 'honorcup@getDetail' || action === 'honorcup@getAllReward') {
    const type = arg('type');
    if (!Object.hasOwn(CUP_DEFS, type)) return reject('请选择有效的奖杯');
    if (action === 'honorcup@getAllReward') return reject('尚无可核实的整杯通关奖励');
    const { target } = CUP_DEFS[type];
    const data = await getHonorcupData(userId);
    const item = { target: Number(target), name: TARGET_DEFS[target].name, flag: 0, hasTip: false,
      rewardFlag: Number(claimed(data.progress?.[target])) };
    if (target === '101' && !item.rewardFlag && practice.valid(data.practice)) {
      item.flag = data.practice.scores.length === practice.ROUNDS ? 3 : 2;
      item.currRound = Math.min(practice.ROUNDS, data.practice.scores.length + 1);
      item.name += '（练习）';
    }
    return { state: 1, data: { doneTimes: 0, needTimes: 1, reward: [], targets: [item] } };
  }

  if (action === 'honorcup@getHistory') {
    const data = await getHonorcupData(userId);
    // 042:27 为通关后每日体力。缺少核定数量时不能按旧记录发钻或显示可领红点。
    return { state: 1, data: { canGetDaliy: false, targetCount: 0, nextTime: 0,
      history: Array.isArray(data.history) ? data.history : [] } };
  }
  if (action === 'honorcup@getDailyReward') return reject('尚无可核实的每日体力奖励');

  if (action === 'honorcup@getTargetDetail' || action === 'honorcup@getTargetReward' ||
      action === 'groupmatch@reSet' || action === 'groupmatch@getRank' || action === 'groupmatch@getSchedule') {
    const target = arg('target');
    if (!Object.hasOwn(TARGET_DEFS, target)) return reject('请选择有效的挑战');
    if (action === 'honorcup@getTargetReward') return reject('尚无可核实的通关奖励');
    if (action === 'groupmatch@getRank') return { state: 1, data: { teams: [] } };
    const [stored] = await db_get('honorcups', { userId });
    const p = target === '101' ? stored?.practice : null;
    const paid = claimed(stored?.progress?.[target]);
    if (p != null && !practice.valid(p)) return reject('练习记录异常，已保留原档');
    if (action === 'groupmatch@reSet') {
      if (paid || !p || p.scores.length !== practice.ROUNDS) return reject('没有可重开的练习赛程');
      await db_update('honorcups', { userId }, { practice: null });
      return { state: 1, data: { state: 1 } };
    }
    if (action === 'groupmatch@getSchedule') {
      return { state: 1, data: p ? practice.schedule(p) : { matchs: [], currRound: 1 } };
    }
    const detail = { target: Number(target), flag: 0, cd: 0, leftMilSec: 0, rank: '-',
      reward: TARGET_DEFS[target].reward, rewardFlag: Number(paid) };
    if (p && !paid) {
      const [player] = await db_get('players', { userId });
      const times = player && availableTimes(player, Date.now());
      if (!times) return reject('挑战次数异常');
      Object.assign(detail, practice.detail(p, times));
    } else {
      detail.teams = practice.choices(target);
    }
    if (target === '201') {
      const {canSave,selection} = asianStatus(stored);
      detail.canSave = canSave;
      if (selection) detail.savedMembers = selection.roster;
    }
    return { state: 1, data: detail };
  }

  if (action === 'honorcup@saveMember') {
    const target = arg('target');
    if (!Object.hasOwn(TARGET_DEFS, target)) return reject('请选择有效的挑战');
    if (target === '201') {
      const [stored] = await db_get('honorcups',{userId});
      const {canSave,selection} = asianStatus(stored);
      if (!canSave) return reject('需正式通过国足12强赛且亚洲杯记录有效，练习赛不解锁');
      const next = asianSelection(arg('index',1),arg('memberStrs',2));
      if (!next) return reject('请按位置选择18名不同的亚洲杯系统球员');
      const {index,memberStrs} = next.roster;
      if (selection) {
        if (selection.roster.index !== index || selection.roster.memberStrs !== memberStrs)
          return reject('已有亚洲杯名单，已保留原记录');
      } else {
        const savedMembers = {...stored.savedMembers,201:next.roster};
        if (!await db_update('honorcups',{userId},{savedMembers})) throw new Error('亚洲杯名单保存失败');
      }
      // GroupMatch 必须读取 reward[1]。未确认正式赛程和奖励前，客户端仅提示已保存。
      return {state:1,data:{state:1,target:201,rosterOnly:true}};
    }
    const [player] = await db_get('players', { userId });
    if (![true, 1, '1'].includes(player?.leagueChampion1)) return reject('一星冠军联赛夺冠后开启');
    const selection = practice.initial(arg('index', 1), arg('memberStrs', 2));
    if (!selection) return reject('请按位置选择18名不同的系统球员，每个位置至少1人');
    const data = await getHonorcupData(userId);
    if (claimed(data.progress?.[target])) return reject('该挑战已领取奖励');
    if (data.practice != null) {
      if (!practice.valid(data.practice) || data.practice.index !== selection.index ||
          data.practice.memberStrs !== selection.memberStrs) return reject('已有练习名单，请先完成当前练习');
    } else {
      await db_update('honorcups', { userId }, { practice: selection });
    }
    return { state: 1, data: { state: 1, practice: true } };
  }

  if (action === 'honorcup@playGame') {
    const target = arg('target');
    if (!Object.hasOwn(TARGET_DEFS, target)) return reject('请选择有效的挑战');
    const [old] = await db_get('honorcups', { userId });
    if (claimed(old?.progress?.[target])) return reject('该挑战已领取奖励');
    if (old && !Array.isArray(old.history ?? [])) return reject('历程记录异常');
    const [player] = await db_get('players', { userId });
    if (!player) return reject('未找到球队');
    const p = target === '101' ? old?.practice : null;
    if (p != null && (!practice.valid(p) || p.scores.length === practice.ROUNDS)) return reject('请核对国足练习进度');
    const key = { userId, slot: 'honorcup' };
    const [last] = await db_get('match_sessions', key);
    if (last?.roundKey && !last.result && last.roundKey !== p?.matchId) return reject('请先完成当前练习');
    const pair = practice.teams(target, p);
    if (!pair) return reject('系统阵容异常');
    if (p && last?.roundKey === p.matchId && last.target === target && !last.result) {
      return { state: 1, data: practice.match(pair, target, last.matchId, last.turns) };
    }
    const times = availableTimes(player, Date.now());
    if (!times) return reject('挑战次数异常');
    if (!times.count) {
      const hours = Math.floor(times.left / 3600000);
      const minutes = Math.floor(times.left % 3600000 / 60000);
      return reject('荣誉奖杯挑战次数已用完，' + hours + '小时' + minutes + '分后 +1（上限 2 次）');
    }

    // 保留旧版直接开场的单场练习和次数限制，未选人时不计入十轮练习。
    const matchId = 'hc_' + randomUUID();
    const game = practice.match(pair, target, matchId);
    await db_update('players', { userId }, { honorcupTimes: times.count - 1, honorcupRegenAt: times.anchor });
    await db_upsert('match_sessions', key, {
      mode: 'practice', target, matchId, mark: null, result: null, signature: null,
      selfHome: pair.selfHome, roundKey: p?.matchId ?? null, turns: p ? game.turns : null,
    });
    return { state: 1, data: game };
  }

  if (action === 'honorcup@updateFightResult' || action === 'honorcup@markGame') {
    // 10cec43f 和 915a64b9。markGame 没有比赛编号，只能保存练习中途的比分，绝不能用来结算。
    const mark = action === 'honorcup@markGame';
    const target = arg('target', mark ? 1 : 0);
    const score = arg('result', mark ? 0 : 2);
    if (!Object.hasOwn(TARGET_DEFS, target) || !validScore(score)) return reject('挑战或比分无效');
    const key = { userId, slot: 'honorcup' };
    const [session] = await db_get('match_sessions', key);
    if (session?.mode !== 'practice' || session.target !== target || !session.matchId) {
      return reject('未找到本队的荣誉奖杯比赛');
    }
    if (mark) {
      if (session.result) return reject('比赛已结束');
      await db_update('match_sessions', key, { mark: score });
      return { state: 1, data: { state: 1 } };
    }
    if (arg('matchId', 1) !== session.matchId) return reject('比赛编号不匹配');
    const spot = arg('spotResult', 5);
    if (spot !== undefined && spot !== '' && !validScore(spot)) return reject('点球比分无效');
    const signature = [score, spot || ''].join('|');
    if (session.result) {
      if (session.signature !== signature) return reject('本场已按其他比分结算');
      return structuredClone(session.result);
    }
    const data = await getHonorcupData(userId);
    if (!Array.isArray(data.history ?? [])) return reject('历程记录异常');
    const [hostScore, guestScore] = score.split(':').map(Number);
    const won = (hostScore > guestScore) === session.selfHome;
    const row = { createTime: Math.floor(Date.now() / 1000), param: TARGET_DEFS[target].name + '（练习）',
      msg: hostScore === guestScore ? '平局' : won ? '挑战胜利' : '挑战失败',
      target: Number(target), matchId: session.matchId, hostScore, guestScore, spotResult: spot || undefined };
    const history = [row, ...(data.history || [])].slice(0, 20);
    // 两包 9199d239:738,800 省略这三项就显示 0（0）和上升箭头。练习无正式积分、名次或升降。
    const result = { state: 1, data: { state: 1, practice: true, points: '-', rank: '-', lvChange: 0 } };
    const patch = { history };
    if (session.roundKey) {
      const p = data.practice;
      if (!practice.valid(p) || p.matchId !== session.roundKey || p.scores.length >= practice.ROUNDS) {
        return reject('本轮练习已过期');
      }
      patch.practice = { ...p, scores: [...p.scores, score], matchId: randomUUID() };
    }
    await db_update('honorcups', { userId }, patch);
    await db_update('match_sessions', key, { signature, result });
    return result;
  }

  if (action === 'team@getHonorTuJianInfo') {
    const type = arg('type');
    const cup = Object.hasOwn(CUP_DEFS,type) && CUP_DEFS[type];
    const [stored] = await db_get('honorcups',{userId});
    const targets = Object.entries(TARGET_DEFS).filter(([id])=>type===undefined || id===cup?.target).map(([target, def]) => ({
      target, name: def.name, doneTimes: 0, needTimes: 1, teamInfo: [],
    }));
    // a0ceb4bd:242 检查当前杯第一项。图鉴只展示已选队员，不宣称已有正式成绩。
    const asian = targets.find(t=>t.target==='201');
    const selected = asian && asianStatus(stored).selection;
    if (selected) asian.teamInfo.push({teamId:80201,teamName:'04国足',badge:'china',members:selected.members});
    return { state: 1, data: { targets } };
  }

  // ---- editorNpcInfo ----
  if (action === 'editorNpcInfo') {
    const memberId = (q && q.npcId) || params[0] || (q && q.param1) || '0';
    const info = await buildEditorNpcInfo(userId, memberId);
    return { state: 1, data: info };
  }

  return null; // not handled
}


module.exports = { handle, formation };
