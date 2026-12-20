'use strict';
// F-15 国足练习。系统球员来自两包 f09740a6 的整队数据，练习顺序和首发只用于本地。
// 没有完整六队成绩和发放表，禁止从本模块产出正式名次、领取标记或奖励。
const { matchKits } = require('./match-kits');
const { randomUUID } = require('node:crypto');
const gd = require('./game-data');
const { assignMarking, calcPossession, generateMatchTurns, getMS, resetMS, seedMatchRoster } = require('./match-engine');
const CHINA = { id: 0, name: '中国龙之队（练习）', pic: 'china' };
// 81101–05 每组 11 人。队名据队员与包内队徽交叉识别，轮次按本地队号排列。
const OPPONENTS = [
  ['韩国', 'korea'], ['伊朗', 'iran'], ['叙利亚', 'syria'], ['乌兹别克斯坦', 'uzbek'], ['卡塔尔', 'qatar'],
].map(([name, pic], i) => ({ name, pic, id: 81101 + i }));
const ROUNDS = OPPONENTS.length * 2;
const FORMATIONS = Object.entries(gd.FORMATION_INFOS).filter(([id]) => Number(id) <= 13)
  .map(([k, f]) => ({ ...f, id: Number(k), formationId: Number(k), formationName: f.name,
    formationEffect: f.structure, pic: f.structure, type: 0, isOpen: true }));
const row = id => gd.getMemberDB().getMemberData(id);

function squad(prefix) {
  const players = [];
  for (let i = 1; row(prefix * 100 + i); i++) {
    const card = row(prefix * 100 + i);
    players.push({ ...card, line: card.type, pic: gd.getPlayerPic(card.memberId) });
  }
  return players;
}

function pool(target) {
  // 两个表分别有 32/31 张卡，按同一队内同名同位置合并后为 23/22 人。
  // 未证实高空和地面专属卡映射。练习两种风格共用同一份名单，不按品质分卡。
  const people = new Map();
  for (const card of squad(target === '101' ? 80101 : 80201)) {
    const person = card.name + ':' + card.type;
    if (!people.has(person)) people.set(person, card);
  }
  return [...people.values()];
}

function choices(target) {
  const people = pool(target);
  const lines = [0, 1, 2, 3, 4].map(line => ({
    line, members: people.filter(m => m.line === line).map(m => ({
      id: m.memberId, name: m.name, pic: m.pic, quality: m.quality, type: m.type, line, teamBadge: 'china',
      zsFlag: 0, num: m.jerseyNum || '',
    })),
  }));
  // 58f58337 的 Lua 数字下标为 2、4，图标沿用该面板的风格标识。不伪造技能或倍率。
  return ['地面', '高空'].map((name, i) => {
    const display = n => ({ name: name + '战术 ' + n, pic: i ? 'tantiao' : 'shemen',
      intro: '本地练习。原版战术配置尚未核实，当前不附加教练技能。' });
    return { target: Number(target), index: i + 1, lines, skills: [{}, display(2), {}, display(4)] };
  });
}

function selection(index, raw) {
  if (!['1', '2'].includes(index) || typeof raw !== 'string' || raw.length > 180) return null;
  const pairs = raw.split(';');
  if (pairs.length !== 18 || new Set(pairs).size !== 18) return null;
  const byKey = new Map(pool('101').map(card => [card.line + ':' + card.memberId, card]));
  const selected = pairs.map(key => byKey.get(key));
  if (selected.some(card => !card) || new Set(selected.map(card => card.line)).size !== 5) return null;
  return selected;
}

function initial(index, memberStrs) {
  const selected = selection(index, memberStrs);
  if (!selected) return null;
  return { index: Number(index), memberStrs, formationId: fitFormation(selected), matchId: randomUUID(), scores: [] };
}
function valid(p) {
  return !!p && [1, 2].includes(p.index) && !!selection(String(p.index), p.memberStrs) &&
    typeof p.matchId === 'string' && !!p.matchId && FORMATIONS.some(f => f.id === p.formationId) &&
    Array.isArray(p.scores) && p.scores.length <= ROUNDS && p.scores.every(v => typeof v === 'string' && /^\d+:\d+$/.test(v));
}
function pairing(n) {
  const selfHome = n < OPPONENTS.length;
  const opponent = OPPONENTS[n % OPPONENTS.length];
  return { selfHome, host: selfHome ? CHINA : opponent, guest: selfHome ? opponent : CHINA, opponent };
}

function summary(team, scores) {
  const stats = { ...team, points: '-', rank: '-', wins: 0, fails: 0, evens: 0 };
  scores.forEach((result, i) => {
    const { host, guest } = pairing(i);
    if (team.id !== host.id && team.id !== guest.id) return;
    const [a, b] = result.split(':').map(Number);
    if (a === b) stats.evens++;
    else if ((a > b) === (team.id === host.id)) stats.wins++;
    else stats.fails++;
  });
  return stats;
}

function detail(p, times) {
  const n = p.scores.length;
  const { host, guest } = pairing(Math.min(n, ROUNDS - 1));
  return { practice: true, flag: n === ROUNDS ? 3 : 2, rank: '练习未排名', matchId: p.matchId,
    currRound: Math.min(n + 1, ROUNDS), pveTimes: times.count, pveMaxTimes: 2, leftMilSec: times.count < 2 ? times.left : 0,
    attTeam: summary(host, p.scores), defTeam: summary(guest, p.scores) };
}

function schedule(p) {
  const matchs = Array.from({ length: ROUNDS }, (_, i) => {
    const { host, guest } = pairing(i);
    // 9af08782 仅在 result && hasSelf 时开放录像。练习没有原服录像编号。
    return { round: i + 1, hostName: host.name, guestName: guest.name, hostPic: host.pic, guestPic: guest.pic,
      result: p.scores[i], hasSelf: false };
  });
  return { matchs, currRound: Math.min(ROUNDS, p.scores.length + 1), practice: true };
}

// 练习首发只用已选系统球员，按现有阵型模板优先安排本职位置。
function fitFormation(cards) {
  const count = (players, line) => players.filter(c => c.line === line).length;
  const cost = id => [1,2,3,4].reduce((n, line) =>
    n + Math.max(0, count(gd.getFormationById(id), line) - count(cards, line)), 0);
  return FORMATIONS.reduce((best, f) => cost(f.id) < cost(best) ? f.id : best, FORMATIONS[0].id);
}

function starters(cards, formationId, ids) {
  const slots = gd.getFormationById(formationId);
  if (ids) {
    if (!Array.isArray(ids) || ids.length !== 11 || new Set(ids).size !== 11) return null;
    const result = ids.map(id => cards.find(c => c.memberId === id));
    return result.every((m, i) => m && (m.type === 0) === (slots[i].line === 0)) ? result : null;
  }
  const free = cards.slice();
  const chosen = slots.map(s => {
    const at = free.findIndex(m => m.type === s.line);
    if (at >= 0) return free.splice(at, 1)[0];
  });
  const field = free.filter(m => m.type !== 0);
  return chosen.map(m => m || field.shift());
}

function lineup(p) {
  return starters(selection(String(p.index), p.memberStrs), p.formationId, p.starters);
}

function change(p, action, value) {
  if (action === 'formation@autoChange') return { ...p, starters: null };
  if (action === 'formation@changeFormation') {
    const f = FORMATIONS.find(entry => String(entry.id) === value);
    return f ? { ...p, formationId: f.id, starters: null } : null;
  }
  if (action !== 'formation@changeMember' || !value) return null;
  const ids = lineup(p)?.map(m => m.memberId);
  if (!ids) return null;
  const slots = gd.getFormationById(p.formationId);
  const seen = new Set();
  for (const segment of value.split(',')) {
    if (!/^\d+(?:\|\d+){4}$/.test(segment)) return null;
    const [id, x, line] = segment.split('|').map(Number);
    const at = slots.findIndex(slot => slot.x === x && slot.line === line);
    if (at < 0 || seen.has(at)) return null;
    seen.add(at);
    ids[at] = id;
  }
  const next = { ...p, starters: ids };
  return lineup(next) ? next : null;
}

function buildTeam(team, cards, formationId, self) {
  const ids = cards.map(m => m.memberId);
  const slots = gd.getFormationById(formationId);
  const members = cards.map((card, i) => {
    const m = gd.buildEngineMember({ ...card, ...slots[i], jerseyNum: i + 1 }, ids, formationId);
    return { ...m, memberId: card.memberId, isSelf: self, clothes: String(i % 6 + 1),
      y: gd.formationLineToRow(m.line), celebrate: '' };
  });
  const f = gd.getFormationInfo(formationId);
  const kits = matchKits();
  return { ...team, score: 0, teamName: team.name, badge: team.pic, playerId: String(team.id), isSelf: self,
    formationId, formationName: f.name, formationEffect: f.structure, member: members, members, canChangeNum: self ? 3 : 0,
    coach: [], coachs: [], cheers: [], cheerLeading: {}, cheerEffect: {}, buff: {}, clothes: self ? kits.home : kits.rival };
}

function teams(target, p) {
  const { selfHome, opponent } = pairing(p ? p.scores.length : 0);
  const own = p ? selection(String(p.index), p.memberStrs) : pool(target);
  const fid = p?.formationId || fitFormation(own);
  const eleven = p ? lineup(p) : starters(own, fid);
  if (!eleven || eleven.some(m => !m)) return null;
  const other = target === '101' ? opponent : { id: 82101, name: '亚洲杯练习队', pic: 'default' };
  const opposing = squad(other.id);
  if (opposing.length !== 11) return null;
  const awayId = fitFormation(opposing);
  const mine = buildTeam(CHINA, eleven, fid, true);
  const rival = buildTeam(other, starters(opposing, awayId), awayId, false);
  assignMarking(mine.members, rival.members);
  assignMarking(rival.members, mine.members);
  const cr = calcPossession(mine.members, rival.members).controlRate;
  mine.controlRate = cr;
  rival.controlRate = 1 - cr;
  return { mine, rival, selfHome };
}

function prepare(pair) {
  const { mine, rival } = pair;
  return { practice: true, state: 1, attType: 16, isAttack: true, gameState: 0,
    formationId: mine.formationId, myCoachs: [], myFormationList: FORMATIONS, attTeam: mine, defTeam: rival,
    formation: { formationId: mine.formationId, member: mine.members, name: mine.formationName, structure: mine.formationName },
    teamData: { attTeam: mine, defTeam: rival }, hostTeam: { attTeam: mine, defTeam: rival }, guestTeam: rival,
    formationOpen: { canAuto: 1, canChange: 1, canCoach: 0 }, controlRate: mine.controlRate };
}

function match(pair, target, matchId, previousTurns) {
  const { mine, rival, selfHome } = pair;
  const [attTeam, defTeam] = selfHome ? [mine, rival] : [rival, mine];
  const turns = previousTurns || generateMatchTurns(attTeam.controlRate, 3);
  const attTurn = turns.filter(turn => turn.attSide === 1).length;
  const defTurn = turns.length - attTurn;
  const teamData = { attTeam, defTeam, turns, attTurn, defTurn, totalTime: 180, canChangeNum: 3 };
  const records = team => Object.fromEntries(team.members.map(m => [m.id, {
    hp: m.hp, maxhp: m.maxhp, canUseSkill: true, yellowCardNum: m.yellowCard || 0, tufuState: 0,
  }]));
  return { ...prepare(pair), ...teamData, matchId, teamData, isAttack: selfHome, hostTeam: teamData, guestTeam: defTeam,
    controlRate: attTeam.controlRate, hostRate: attTeam.controlRate, guestRate: defTeam.controlRate,
    attCheerSkills: [], defCheerSkills: [], recordInfos: { att: records(attTeam), def: records(defTeam) },
    formationInfo: { targetId: Number(target), formationType: 16 } };
}

// 事务成功后才把实际首发送进半场名单，数据库回滚不能污染上一场。
function activate(userId, data) {
  const { attTeam: a, defTeam: b, turns } = data.teamData;
  if (getMS(userId).matchId === data.matchId) return;
  const st = resetMS(userId);
  st.matchKind = 'honorcup';
  st.matchId = data.matchId;
  st.practiceGame = structuredClone(data);
  seedMatchRoster(st, { att: a.members, def: b.members, attName: a.name, defName: b.name,
    attBadge: a.pic, defBadge: b.pic, formationId: a.formationId, defFormationId: b.formationId,
    attFormationEffect: a.formationEffect, defFormationEffect: b.formationEffect,
    controlRate: a.controlRate, mode: 3, turns, coaches: [] });
}

function reenter(userId, session, prepare = false) {
  const st = getMS(userId);
  if (st.matchKind !== 'honorcup' || !st.practiceGame || (session && session.matchId !== st.matchId)) return null;
  const data = structuredClone(st.practiceGame);
  const mark = session?.mark;
  const score = typeof mark === 'string' && /^\d+:\d+$/.test(mark) ? mark.split(':').map(Number) : [st.attScore, st.defScore];
  [data.attTeam.score, data.defTeam.score] = score;
  data.gameState = 1;
  data.continueTime = 45;
  // e8f7dc2d:334–408、915a64b9:1201–1264。开场用主客顺序，半场回传球员方在前。
  // 保留 teamData 的原始顺序。加回合由原包教练和装备计算，不能把总攻次数当作加成。
  if (prepare && !data.attTeam.isSelf) {
    [data.attTeam, data.defTeam] = [data.defTeam, data.attTeam];
    [data.attTurn, data.defTurn] = [data.defTurn, data.attTurn];
    [data.recordInfos.att, data.recordInfos.def] = [data.recordInfos.def, data.recordInfos.att];
    data.controlRate = data.attTeam.controlRate;
    data.isAttack = true;
  }
  return { state: 1, data };
}

module.exports = { reenter, ROUNDS, choices, initial, valid, detail, schedule, change, teams, prepare, match, activate };
