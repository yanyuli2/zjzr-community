'use strict';
// ============================================================
// mail@ — 邮件系统
// 客户端消费逻辑见 decompiled_2/a4e7f855*.lua, 647694a8*.lua
// ============================================================
const { db_get, db_update, db_upsert, getPlayerResources } = require('../db');
const { applyTeamExp } = require('../game-data');

// 布尔旧档只在回包转 0/1。a4e7f855:294–320 用 (isLock + 1) % 2 切换锁定。
const flag = value => Number(value) === 1;
const pending = m => (m.rewardState === 0 || m.rewardState === '0') && Array.isArray(m.items) && m.items.length > 0;
const mailIdOf = (q, params) => String(q.mailId ?? params[0] ?? '');

// ---- 默认欢迎邮件 ----
// expireTime 必须是**毫秒时间戳数字**：客户端 updateShowEmailsList 里做
// `email.expireTime - os.time() * 1000 < 86400000` 的算术比较，给字符串（"2030-12-31"）
// 会直接抛 attempt to perform arithmetic on a string value，整个邮件列表渲染中断 → 邮件页永远空白。
function welcomeMail() {
  return {
    id: 'mail_welcome',
    sender: '系统',
    title: '欢迎来到最佳阵容',
    content: '亲爱的经理，欢迎加入最佳阵容！祝你游戏愉快！',
    isRead: false,
    isLock: false,
    rewardState: 0, // 0=未领取, 1=已领取
    items: [{ type: 1, num: 1000 }, { type: 2, num: 50 }],
    expireTime: Date.now() + 30 * 86400000,
    sendTime: Date.now(),
    additionInfo: { type: 0 },
    source: [{ type: 1 }],
  };
}

// ---- 获取或创建邮件列表 ----
// 注意：`mails` 文档可能是空的（历史上 deleteRead/recieveAll 等写过一个空数组），
// 之前只要文档存在就直接返回空列表，欢迎邮件永远发不出去、邮件页永远空白。
// 这里用 welcomeSeeded 标记：没发过就补发一次，之后的空列表（玩家自己删光）保持空。
async function getMails(userId) {
  const rows = await db_get('mails', { userId });
  const doc = rows[0];
  if (doc && doc.welcomeSeeded) {
    return Array.isArray(doc.mails) ? doc.mails : [];
  }
  const mails = (doc && Array.isArray(doc.mails)) ? doc.mails.slice() : [];
  if (!mails.some(m => m.id === 'mail_welcome')) mails.unshift(welcomeMail());
  await db_upsert('mails', { userId }, { userId, mails, welcomeSeeded: true });
  return mails;
}

async function saveMails(userId, mails) {
  await db_upsert('mails', { userId }, { userId, mails });
}

// 外部模块投递邮件（联赛赞助金/门票收入等）。同一 id 只投一次，避免重复领取。
async function addMail(userId, mail) {
  const mails = await getMails(userId);
  if (mail.id && mails.some(m => m.id === mail.id)) return false;
  mails.unshift(mail);
  await saveMails(userId, mails);
  return true;
}

// ---- 主处理 ----
async function handle(action, params, userId, q) {
  q = q || {};
  // === 获取邮件列表 ===
  if (action === 'mail@get' || action === 'email@getEmailList') {
    const mails = await getMails(userId);
    return {
      state: 1,
      data: {
        capacity: 50,
        mails: mails.map(m => ({
          ...m, isRead: Number(flag(m.isRead)), isLock: Number(flag(m.isLock)),
          // a4e7f855:180–224 只要有附件就重显领取按钮。已领明细仅在库里保留。
          rewardState: pending(m) ? 0 : 1, items: pending(m) ? m.items : [],
        })),
      },
    };
  }

  // === 阅读邮件 ===
  if (action === 'mail@read') {
    const mailId = mailIdOf(q, params);
    const mails = await getMails(userId);
    const mail = mails.find(m => String(m.id) === mailId);
    if (!mail) return { state: 0, data: { msg: '邮件不存在' } };
    mail.isRead = true;
    await saveMails(userId, mails);
    return { state: 1, data: { state: 1 } };
  }

  // 单领和全领共用一笔事务。f274e231 的 1、2、3 分别是金币、钻石、经验。
  if (action === 'mail@recieveItem' || action === 'mail@recieveAll') {
    const all = action === 'mail@recieveAll';
    const reject = msg => ({ state: 0, data: { msg, reward: [] } });
    const [player] = await db_get('players', { userId });
    if (!player) return reject('球队不存在');
    const mails = await getMails(userId);
    const id = mailIdOf(q, params);
    const candidates = all ? mails : mails.filter(m => String(m.id) === id);
    if (!all && candidates.length !== 1) return reject('邮件不存在或编号异常');
    const now = Date.now();
    // 选择礼包等暂不支持的附件整信保留，不能只给其中的货币就核销整封邮件。
    const eligible = candidates.filter(m => pending(m) && (m.expireTime == null || m.expireTime > now)
      && m.items.every(r => [1, 2, 3].includes(r?.type) && Number.isSafeInteger(r.num) && r.num > 0));
    if (!eligible.length) return reject('没有可直接领取的附件');
    const reward = eligible.flatMap(m => m.items);
    const totals = [0, 0, 0, 0];
    for (const r of reward) totals[r.type] += r.num;
    const patch = {};
    if (totals[1]) patch.gold = Number(player.gold ?? 0) + totals[1];
    if (totals[2]) patch.diam = Number(player.diam ?? 0) + totals[2];
    if (![...totals, ...Object.values(patch)].every(Number.isSafeInteger)) return reject('附件或账户数值异常');
    if (totals[3]) {
      const { level, exp } = applyTeamExp(player.level, player.exp, totals[3]);
      Object.assign(patch, { level, exp });
    }
    await db_update('players', { userId }, patch);
    const claimed = new Set(eligible);
    const saved = mails.map(m => claimed.has(m) ? { ...m, rewardState: 1, isRead: true } : m);
    await saveMails(userId, saved);
    const res = await getPlayerResources(userId);
    return { state: 1, data: all ? { ...res, hasLeftItem: saved.some(pending) } : { ...res, reward } };
  }

  // === 删除已读邮件 ===
  if (action === 'mail@deleteRead') {
    const mails = await getMails(userId);
    const remaining = mails.filter(m => !flag(m.isRead) || flag(m.isLock) || pending(m));
    await saveMails(userId, remaining);
    return { state: 1, data: { state: 1 } };
  }

  // === 感谢 ===
  if (action === 'mail@thank') {
    return { state: 1, data: { state: 1 } };
  }

  // === 锁定/解锁 ===
  if (action === 'mail@lock') {
    const mailId = mailIdOf(q, params);
    const type = String(q.type ?? params[1] ?? '');
    const mails = await getMails(userId);
    const mail = mails.find(m => String(m.id) === mailId);
    if (!mail || !['0', '1'].includes(type)) return { state: 0, data: { msg: '邮件或锁定状态无效' } };
    mail.isLock = type === '1';
    await saveMails(userId, mails);
    return { state: 1, data: { state: 1 } };
  }

  return null;
}

module.exports = { handle, addMail };
