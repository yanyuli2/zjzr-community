'use strict';
const { db_get, db_update, db_upsert } = require('./db');
const { applyTeamExp, taskDefs, isTutorialGuideStep, POSGROUP_LINE, allEquipDefs, equipPieceById, addEquipPieceToBag } = require('./game-data');
const { leagueMatchExp, expNeedForLevel, QUALITY_EQUIP_SLOTS } = require('./progression-config');
const { integer, inventoryCopy, fitsEquipSlot, addStudyItem } = require('./equipment-inventory');
const { STUDY_ITEM_ID } = require('./skill-config');

// 只关联本地已有的单次目标。任务类别 3、奖励类型 3 和球队经验是不同字段。
// 91f10019:13,80 只给出了每日经验、快攻和刷新时间，未见具体每日表。
const stages = new Map([[2,1001], [4,1002], [17,1003], [18,1005], [19,1009], [21,2001]]);
const equipment = new Map(allEquipDefs.map(d => [d.id,d]));
const signed = m => [true, 1, '1'].includes(m.isSigned) && integer(m.memberId) > 0;
const paid = r => integer(r?.status) === 2 || [true,1,'1'].includes(r?.paid);
const invalid = r => r && (!([undefined,null,0,1,2,'0','1','2'].includes(r.status)) ||
  ![undefined,null,true,false,0,1,'0','1'].includes(r.paid) ||
  (r.curr != null && integer(r.curr) < 0) || (r.need != null && integer(r.need) < 1));

// 两包 91f10019:13,80 仅证每日任务给经验、凌晨五点刷新。
// fix100 本地运营设定。每天独立任务号，客户端只提交 taskId，避免昨天的领取重试跨日生效。
const businessDay = () => Math.floor((Date.now() + 3 * 3600000) / 86400000); // 北京时间 05:00
const dailyId = day => 3000000 + day;

function readDaily(rows, day) {
  const taskId = dailyId(day);
  const hit = rows.filter(r => integer(r.taskId) === taskId);
  if (!hit.length) return { taskId, businessDay: day, stages: 0, leagueTier: 0, rewardXp: 0, paid: false, paidXp: 0 };
  const r = hit[0];
  if (hit.length !== 1 || r.taskId !== taskId || r.businessDay !== day ||
      !Number.isSafeInteger(r.stages) || r.stages < 0 || r.stages > 3 ||
      !Number.isSafeInteger(r.leagueTier) || (r.leagueTier !== 0 && !leagueMatchExp(r.leagueTier)) ||
      r.rewardXp !== leagueMatchExp(r.leagueTier) / 2 ||
      typeof r.paid !== 'boolean' || r.paidXp !== (r.paid ? r.rewardXp : 0) ||
      r.status !== dailyStatus(r)) return null;
  return r;
}

function dailyStatus(r) {
  return r.paid ? 2 : r.stages === 3 && r.leagueTier > 0 ? 1 : 0;
}

async function recordDaily(userId, stages, tier = 0) {
  const r = readDaily(await db_get('task_progress', { userId }), businessDay());
  if (!r || r.paid) return;
  const count = Math.min(3, r.stages + stages);
  const leagueTier = r.leagueTier || tier;
  if (count === r.stages && leagueTier === r.leagueTier) return;
  if (!Number.isSafeInteger(count) || count < 0 || (leagueTier !== 0 && !leagueMatchExp(leagueTier))) return;
  const progress = { stages: count, leagueTier, businessDay: r.businessDay,
    rewardXp: leagueMatchExp(leagueTier) / 2, paidXp: 0, paid: false };
  const ok = await db_upsert('task_progress', { userId, taskId: r.taskId },
    { ...progress, status: dailyStatus(progress) });
  if (!ok) throw new Error('每日任务进度写入失败');
}

function dailyTask(r, previewTier) {
  // 参赛前按本赛季预览。当天首次完赛后只用结算时保存的档位和奖励。
  const amount = r.rewardXp || leagueMatchExp(previewTier) / 2;
  if (!amount) return null;
  return { taskId: r.taskId, type: 3, name: '每日比赛', status: dailyStatus(r),
    intro: '完成3场个人副本和1场大师联赛，经验按当天首场联赛档位计算',
    requests: [{ curr: r.stages, need: 3 }, { curr: Number(r.leagueTier > 0), need: 1 }],
    rewards: [{ name: '球队经验', type: 3, num: amount, pic: 'icon_exp.png', quality: 1, funcId: 0 }],
    gotoType: 0, goto: r.stages < 3 ? 'InstanceChapter' : 'LeagueMatch' };
}

function stageWin(rows, armyId) {
  // 老档的 attacked 也可能是 0 星尝试。兼容继续游戏不等于补发一次性奖励。
  const matching = rows.filter(r => integer(r.armyId) === armyId);
  if (matching.length !== 1) return false;
  const r = matching[0];
  return integer(r.powerId) === Math.floor(armyId / 1000) && [1,'1',true].includes(r.attacked) &&
    [1,2,3].includes(integer(r.star));
}

function outfitted(m) {
  if (!signed(m)) return false;
  const line = integer(m.line ?? m.type);
  const group = Object.keys(POSGROUP_LINE).find(k => POSGROUP_LINE[k].includes(line));
  const slots = QUALITY_EQUIP_SLOTS[integer(m.quality)];
  if (!slots || !group) return false;
  const known = id => {
    const d = equipment.get(integer(id));
    return d && d.posGroup === group && d.pos <= slots;
  };
  const items = inventoryCopy(m.equip);
  if (items && Object.entries(items).some(([k,v]) => known(v?.id) &&
      (v.equipped === true || integer(v.state) === 1) && fitsEquipSlot(v,integer(k),group))) return true;
  return integer(m.star) > 0 && integer(m._enhanceAt) > 0 && Array.isArray(m._enhanceConsumed) &&
    m._enhanceConsumed.length > 0 && m._enhanceConsumed.every(known);
}

function expanded(s) {
  // 与 field 的旧档整数串兼容。只读原始记录，不把默认看台或重复楼层当作完工凭据。
  if (!Array.isArray(s?.directions) || s.directions.length !== 4) return false;
  const directions = new Set();
  const now = Date.now();
  let completed = false;
  for (const d of s.directions) {
    const id = integer(d?.direction), grade = integer(d?.grade);
    const seats = integer(d?.normalSeatNum), boxes = integer(d?.boxSeatNum);
    if (id < 1 || id > 4 || directions.has(id) || grade < 1 || grade > 7 ||
        seats < 0 || boxes < 0 || !Array.isArray(d.floors) || !d.floors.length) return false;
    directions.add(id);
    const floors = new Set();
    for (const f of d.floors) {
      const floor = integer(f?.floor), state = integer(f?.state);
      if (floor < 1 || floor > 3 || floors.has(floor) || state < 0 || state > 4) return false;
      floors.add(floor);
      const end = integer(f.buildEndTime);
      if (state === 2 && end <= 0) return false;
      if (seats >= 700 && boxes >= 15 && (state === 3 || state === 4 ||
          (state === 2 && end <= now) || (state === 1 && grade > 1))) completed = true;
    }
  }
  return completed;
}

function signedIn(s) {
  const days = integer(s?.signDays);
  return days >= 1 && days <= 7 && Array.isArray(s.signClaimed) && s.signClaimed.includes(days) &&
    /^\d{4}-\d{2}-\d{2}$/.test(s.lastSignDate) && Date.parse(s.lastSignDate) <= Date.now();
}

// 只能在具体业务已写入的原事务内记录。只记达成，领奖仍由 taskState / claimGoal 独立核验。
// 任务 3 需要二星，不能把两次调用相加。14 只认实际消耗目标 +2 整件，24 未证分享成功。
const eventIds = new Set([3,5,6,7,8,9,10,11,12,13,14,15,16,22,25,26,27,28,29]);
// fix127 本地实物奖励。技能在首次学会时定下材料，切换分支不改奖。
const studyNames = new Map([['jinxiu_liliang','力量进修'],['jinxiu_jiqiao','技巧进修'],['jinxiu_yishi','意识进修']]);
// fix128 本地替代奖励。核销前同时核对原目标、类型和份数，不信任客户端传入的奖励。
const goodsTypes = new Map([[3,[28,5]], [8,[22,10]], [11,[18,1]], [15,[5,5]],
  [25,[15,1]], [26,[24,1]], [28,[18,1]]]);
async function recordGoal(userId, taskId, curr = 1, detail) {
  const def = taskDefs.find(d => d.taskId === taskId);
  if (!userId || !eventIds.has(taskId) || !def || curr !== def.need) return;
  const rows = (await db_get('task_progress', { userId })).filter(r => integer(r.taskId) === taskId);
  const r = rows[0];
  // 旧档已经合成且未领奖，但未记碎片号。只允许下次真实合成补记一次。
  const missingPiece = taskId === 15 && r?.pieceId === undefined && integer(r?.curr) === def.need &&
    integer(r?.need) === def.need;
  if (rows.length > 1 || paid(r) || invalid(r) || (integer(r?.status) === 1 && !missingPiece) ||
      (r?.need != null && integer(r.need) !== def.need) || integer(r?.curr) > def.need) return;
  const progress = { status: 1, curr, need: def.need };
  if (taskId === 26) {
    if (!studyNames.has(detail)) throw new Error('进修材料记录异常');
    progress.itemPic = detail;
  } else if (taskId === 15) {
    if (r?.pieceId !== undefined) return;
    const pieceId = integer(detail);
    if (!equipPieceById[pieceId]) throw new Error('合成材料记录异常');
    progress.pieceId = pieceId;
  }
  if (!await db_upsert('task_progress', { userId, taskId: r?.taskId ?? taskId },
      progress)) throw new Error('一次任务进度写入失败');
}

// 以本场实际首发的 11 个不同签约球员为据。后腰和前腰合计中场。
// 不读玩家后续修改的常用阵型，不把缺员补位模板或赛后上传阵型当凭据。
async function openingFormationTask(userId, members) {
  if (!Array.isArray(members) || members.length !== 11) return 0;
  const ids = members.map(m => integer(m?.memberId));
  if (ids.some(id => id <= 0) || new Set(ids).size !== 11) return 0;
  const lines = members.map(m => integer(m.line));
  const at = line => lines.filter(x => x === line).length;
  if (at(0) !== 1 || at(2) + at(3) !== 4) return 0;
  const taskId = at(1) === 4 && at(4) === 2 ? 9 : at(1) === 3 && at(4) === 3 ? 10 : 0;
  if (!taskId) return 0;
  const roster = await db_get('members', { userId });
  for (const id of ids) {
    const matches = roster.filter(m => integer(m.memberId) === id);
    if (matches.length !== 1 || !signed(matches[0])) return 0;
  }
  return taskId;
}

const titleByTier = new Map([[3,5],[4,6],[5,7],[6,8],[7,29]]);
async function recordLeagueGoals(userId, session, data, score) {
  const ctx = session?.context;
  const season = ctx?.leagueSeason;
  if (session?.mode !== 'league' || ctx?.kind !== 'league' || !season || !session.matchId ||
      session.legacy !== false || session.result || data?.state !== 1 ||
      data.recordId !== session.matchId || integer(data.season) !== season.number ||
      integer(data.leagueLv) !== season.tier || !(season.number > 0) || !leagueMatchExp(season.tier)) return;
  const rows = await db_get('league_progress', { userId });
  const lp = rows[0];
  if (rows.length !== 1 || integer(lp.seasonLv) !== season.tier || integer(lp.seasonNum) !== season.number) return;
  const counts = [lp.wins, lp.draws, lp.losses].map(integer);
  if (counts.some(n => n < 0 || n > 13) || counts[0] + counts[1] + counts[2] !== ctx.leagueRound) return;
  // 最后一轮可以输球。核冠军看整季，不看本场胜负、单场榜首或换季后的新档。
  const taskId = titleByTier.get(season.tier);
  if (taskId && ctx.leagueRound === 13 && data.seasonOver === true && data.rank === 1 &&
      integer(lp.seasonRank) === 1) await recordGoal(userId, taskId);
  const last = Array.isArray(lp.matchHistory) && lp.matchHistory.at(-1);
  if (data.isWin === 1 && last?.result === 1) {
    await recordWinningFormation(userId, session, score, last);
  }
}

// 只用原始、明确的两队比分。旧单值结果的推算比分、过程标记都不作阵型胜利证明。
async function recordWinningFormation(userId, session, score, history) {
  if (!session?.matchId || session.legacy !== false || session.result ||
      ![9,10].includes(session.formationTask) || typeof score !== 'string') return;
  const pair = /^(\d+)\s*[:：]\s*(\d+)$/.exec(score);
  if (!pair) return;
  const a = integer(pair[1]), b = integer(pair[2]);
  if (b < 0 || a <= b || (history && (history.hostScore !== a || history.guestScore !== b))) return;
  if (session.mode === 'arena' || session.mode === 'kfArena') {
    const p = session.context?.arenaPending;
    if (p?.bindMatchId !== 1 || p.matchId !== session.matchId) return;
  } else if (session.mode !== 'league' || history?.result !== 1) return;
  await recordGoal(userId, session.formationTask);
}

async function taskState(userId, player, members) {
  const rows = table => db_get(table, { userId });
  player ??= (await rows('players'))[0];
  members ??= await rows('members');
  const progress = await rows('task_progress');
  const wins = await rows('instance_progress');
  const [arena] = await db_get('match_sessions', { userId, slot: 'power' });
  const proof = new Map([
    [13, members.some(outfitted)],
    [20, expanded((await rows('stadiums'))[0])],
    [23, signedIn((await rows('activity_state'))[0])],
    [27, arena?.mode === 'arena' && !arena.legacy && arena.result?.state === 1 &&
      integer(arena.result.data?.beforeRank) > 0 && integer(arena.result.data?.afterRank) > 0],
  ]);
  const count = new Set(members.filter(signed).map(m=>Number(m.memberId))).size;
  const tasks = taskDefs.map(def => {
    const { taskId, name, type, need } = def;
    let intro = def.intro;
    const found = progress.filter(r => integer(r.taskId) === taskId);
    const prior = found[0];
    const blocked = !player || found.length > 1 || invalid(prior) ||
      (prior?.need != null && integer(prior.need) !== need);
    const done = found.some(paid);
    const rewards = def.rewards.map(r=>({ ...r, funcId: 0 }));
    let eligible = taskId !== 24 && rewards.length > 0 &&
      rewards.every(r=>[1,2].includes(r.type) && integer(r.num) > 0);
    if (goodsTypes.has(taskId)) {
      // 仅认真实事件留下的完整达成行。旧版 26 未保存分支材料，按约定补技巧。
      const reward = rewards[0];
      const [kind, amount] = goodsTypes.get(taskId);
      eligible = rewards.length === 1 && reward.type === kind && reward.num === amount &&
        integer(prior?.status) === 1 && integer(prior.need) === need && integer(prior.curr) === need;
      if (eligible && taskId === 15) {
        const piece = equipPieceById[integer(prior.pieceId)];
        eligible = !!piece;
        if (piece) Object.assign(reward, { pic: piece.pic, id: piece.id, name: piece.name,
          targetId: piece.targetId, quality: piece.quality, isPiece: true });
      }
      if (eligible && taskId === 26) {
        const { itemPic: pic = 'jinxiu_jiqiao' } = prior;
        eligible = studyNames.has(pic);
        if (eligible) Object.assign(reward, { pic, id: STUDY_ITEM_ID[pic], name: studyNames.get(pic) });
      }
    }
    let curr = Math.max(0,integer(prior?.curr));
    let met = integer(prior?.status) === 1 && curr >= need;
    if (stages.has(taskId)) {
      met = stageWin(wins,stages.get(taskId));
      curr = met ? need : 0;
    } else if (taskId === 40001) {
      curr = Math.min(need,count);
      met = count >= need;
    } else if (proof.get(taskId)) {
      met = true;
      curr = need;
    }
    const status = done ? 2 : !blocked && eligible && met ? 1 : 0;
    if (taskId === 15 && !eligible && !done) {
      curr = 0;
      if (met && prior?.pieceId === undefined) intro = '原记录未保存装备编号，再合成一次可领取同号碎片';
    }
    return { taskId, name, intro, type, status, requests: [{ curr, need }],
      rewards,
      ...(taskId === 12 ? {goto:'TeamTrain',gotoType:0} : {}),
      ...(taskId === 40001 ? {goto:'Market',gotoType:0} : {}) };
  });
  const daily = player && readDaily(progress, businessDay());
  if (daily && !daily.paid) {
    const tier = daily.leagueTier || (await rows('league_progress'))[0]?.seasonLv || 1;
    const item = dailyTask(daily, tier);
    if (item) tasks.push(item);
  }
  // cc3dc1b7:737 目标页将非零状态都画成领取。相框与旧教程另需状态 2 盖章。
  const shown = tasks.filter(t => t.status !== 2 || (t.taskId === 40001 && isTutorialGuideStep(player?.guideStep)));
  // 任务 14 的旧凭据以目标档位 2 记账，前台按实际穿戴件数显示。
  const gear = shown.findIndex(t=>t.taskId===14);
  if (gear>=0) shown[gear] = {...shown[gear],requests:[{curr:shown[gear].status===1?1:0,need:1}]};
  return { tasks, shown, player, progress, daily, hasFinishTask: tasks.some(t => t.status === 1) };
}

// 只改目标库存的副本。任务核销和入账由 task@doneTask 的原事务一起提交。
async function goodsPatch(userId, taskId, reward, player) {
  if (taskId === 8) {
    const current = integer(player.championPoint === undefined ? 0 : player.championPoint);
    const total = current + reward.num;
    return current >= 0 && Number.isSafeInteger(total) ? { championPoint: total } : null;
  }
  if (taskId === 15) {
    const bag = inventoryCopy(player.equipBag);
    if (!bag || !equipPieceById[reward.id] || !addEquipPieceToBag(bag, reward.id, reward.num)) return null;
    return { equipBag: JSON.stringify(bag) };
  }
  if (taskId === 3 || taskId === 25) {
    const field = taskId === 3 ? 'freeNormalTrain' : 'freeSpecialTrain';
    let count = player[field];
    if (count === undefined) {
      // 同 trainingQuote，账号未记录时兼容旧球员行。不同卡若互相冲突，不合并或覆盖。
      const values = new Set((await db_get('members',{userId}))
        .filter(m => signed(m) || (m.isSigned === undefined && integer(m.memberId) > 0))
        .map(m=>taskId === 3 && m[field] === undefined ? m.freeTrain : m[field])
        .filter(v=>v !== undefined).map(integer));
      if (values.size > 1) return null;
      count = values.size ? values.values().next().value : 0;
    }
    count = integer(count);
    const total = count + reward.num;
    return count >= 0 && Number.isSafeInteger(total) ? { [field]: total } : null;
  }
  if (taskId === 26) {
    const bag = inventoryCopy(player.equipBag);
    if (!bag || !addStudyItem(bag, reward.id, reward.pic, 1)) return null;
    return { equipBag: JSON.stringify(bag) };
  }
  if (taskId === 11 || taskId === 28) {
    // 不在任务页提前日切。保留免费池、冷却、其它航线与旧候选。
    const es = inventoryCopy(player.exploreState);
    const asia = es && require('./handlers/explore').asiaBalance(es);
    if (!asia || !Number.isSafeInteger(asia.total+1) || !Number.isSafeInteger(asia.tickets+1+3)) return null;
    es.asiaTicket = asia.tickets+1;
    return { exploreState: es };
  }
  return null;
}

async function claimGoal(userId, taskId) {
  const fail = msg => ({ state: 0, data: { msg } });
  const isDaily = taskId === dailyId(businessDay());
  if (!userId || (!isDaily && !taskDefs.some(d=>d.taskId===taskId))) return fail('任务不存在或已过期');
  const { tasks, player, progress, daily } = await taskState(userId);
  if (!player) return fail('球队不存在');
  if (isDaily) {
    if (!daily || taskId !== daily.taskId || dailyStatus(daily) !== 1) return fail('每日比赛未完成、已领取或已过期');
    const lv = integer(player.level), current = integer(player.exp ?? 0);
    if (lv < 1 || lv > 150 || current < 0 || current >= expNeedForLevel(lv)) return fail('球队经验异常，未领取');
    const { level, exp } = applyTeamExp(lv, current, daily.rewardXp);
    let paidXp = exp - current;
    for (let k = lv; k < level; k++) paidXp += expNeedForLevel(k);
    if (paidXp < daily.rewardXp) return fail('球队经验将超过当前上限，已保留任务');
    if (!await db_update('players', { userId }, { level, exp }) ||
        !await db_update('task_progress', { userId, taskId }, { paid: true, status: 2, paidXp })) {
      throw new Error('每日任务结算失败');
    }
    return goalReceipt(userId);
  }
  const task = tasks.find(t=>t.taskId===taskId);
  const { curr, need } = task.requests[0];
  if (task.status === 2) {
    // 旧相框引导 t7_2 会重试领取，重回盖章状态但不再次入账。
    if (taskId !== 40001) return fail('任务奖励已领取');
  } else {
    if (taskId === 24) return fail('合影分享奖励尚未开放');
    const goods = goodsTypes.has(taskId);
    if (!goods && task.rewards.some(r=>![1,2].includes(r.type))) return fail('此任务奖励尚未开放，已保留进度');
    if (task.status !== 1) return fail(taskId === 40001 ? '还没有收集满 11 名球员（' + curr + '/11）' : '任务尚未完成或记录异常');
    const patch = goods ? await goodsPatch(userId, taskId, task.rewards[0], player) : {};
    if (!patch) return fail('奖励库存异常，已保留领取资格');
    if (!goods) for (const r of task.rewards) {
      const key = r.type === 1 ? 'gold' : 'diam';
      const old = integer(patch[key] ?? player[key] ?? 0);
      if (old < 0 || !Number.isSafeInteger(old + r.num)) return fail('账户余额异常，未领取');
      patch[key] = old + r.num;
    }
    if (!await db_update('players', { userId }, patch)) throw new Error('任务奖励入账失败');
    const prior = progress.find(r=>integer(r.taskId)===taskId);
    if (!await db_upsert('task_progress', { userId, taskId: prior?.taskId ?? taskId },
        { status: 2, curr, need, paid: true })) throw new Error('一次任务领奖凭据写入失败');
  }
  return goalReceipt(userId);
}

async function goalReceipt(userId) {
  const next = await taskState(userId);
  const { gold = 0, diam = 0, level = 1 } = next.player;
  return { state: 1, data: { state: 1, tasks: next.shown, preRewards: [{ memberNum: 0 }], gold, diam,
    update: { gold, diam, playerLv: level, hasFinishTask: next.hasFinishTask } } };
}

module.exports = { taskState, recordGoal, recordDaily, claimGoal, openingFormationTask, recordLeagueGoals, recordWinningFormation };
