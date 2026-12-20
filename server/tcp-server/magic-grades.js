'use strict';

// 贴吧图 539/540 的同档单步钻价。其它装备沿用该档，红档为本地上限。
// 原包 1.apk 只注册 16 种装备动作。新五件沿用兼容动作和包内已有图，不伪造新动作。
// 940410–414 是本地商品号。940397 等紧邻旧号的自定义普通装备不占用。
const upgradeCost = quality => ({2:3000, 3:6000, 4:12000})[quality] || 0;

// 贴吧图539、540和两包 items/equip_*。表键为本地商品号，不能据图推导技能或价格。
// 只规范显示副本，旧库存中的动作、品质和穿戴归属保持原样。
const productLooks = {
  940379: ['guangsuxie', '光速鞋', '1301'],
  940380: ['jiachengshezheng', '射正加成', '2001'],
  940384: ['nengliangping', '能量瓶', '1601'],
  940385: ['duizhang', '队长袖标（后场组）', '701'],
  940386: ['quxiaohuangpai', '免黄护盾', '301'],
  940389: ['jinquzhihu', '禁区之狐', '1801'],
  940393: ['xiaozhitiao', '小纸条', '1701'],
  940394: ['jiaolianzhitiao', '教练纸条', '1901'],
  940395: ['duizhang', '队长袖标（门将组）', '701'],
  940381: ['varjishu', 'VAR技术', '2101'],
  940382: ['honglangyinji', '红狼印记', '2001'],
  940383: ['zhongchangzhifei', '呼吸机', '2201'],
  940387: ['lansebizhang', '蓝色臂章', '1401'],
  940388: ['dumenhouyao', '清道夫护腿', '1501'],
  940390: ['fanjiangjunhuiji', '范将军徽记', '2301'],
  940391: ['menjianghuixue', '生命之水', '501'],
  940392: ['mojing', '防闪墨镜', '601'],
  940396: ['honglangyinji', '红狼印记', '2001'],
  940410: ['menjianghuixue', '关键门将', '401'],
  940411: ['xiaozhitiao', '门前守卫', '1201'],
  940412: ['duizhang', '背锅侠', '201'],
  940413: ['zhongchangzhifei', '司令塔', '101'],
  940414: ['jinquzhihu', '背身控球', '801'],
};

// 按 fix122 的绿、蓝、紫、红 40/60/80/100% 档距推算。
// 新五件从原包支持的触发方式出发，技能说明和交给引擎的系数来自同一份数值。
function localSkill(id, q) {
  switch (id) {
    case 940410:
      return {effect:'hp_p='+q/20, trigger:'门将失球后本队落后时',
        intro:'额外恢复最大体力的'+q*5+'%，可超过上限。每场一次。与生命之水取前槽。'};
    case 940411:
      return {effect:'effect='+q*3/100, trigger:'门将扑点球时',
        intro:'扑对方向后，扑救成功率提高'+q*3+'个百分点。对点球手也有效。与小纸条取前槽。'};
    case 940412:
      return {effect:'effect='+q/10, trigger:'对方发动卧草战术时',
        intro:'任意位置佩戴，有'+q*10+'%概率阻止对方拖延时间。对进阶版也有效。与队长袖标取前槽。'};
    case 940413:
      return {effect:'effect='+q/25, trigger:'前腰传球给前锋时',
        intro:'控球率加1个百分点，与呼吸机取前槽。按剩余体力的'+q*2/5+'%增加射门威力，满体力封顶。'};
    case 940414:
      return {effect:'effect='+q*8/100+','+q*2/100+',0', trigger:'佩戴者射门时',
        intro:'拦截抵消的射门威力减少'+q*8+'%，每有一人参与拦截，再减'+q*2+'个百分点。与禁区之狐取前槽。'};
  }
}

function skillFor(item, base) {
  const id = Number(item.id);
  const row = productLooks[id];
  const quality = Number(item.quality);
  if (!base || !row || row[0] !== item.action || ![2,3,4,5].includes(quality)) return base;
  const name = row[1];
  const extra = localSkill(id, quality);
  if (extra) return {...base, ...extra, name};

  // 免黄与教练纸条的原动作不读概率，升级只增加体力。
  if (id === 940386 || id === 940394) {
    return {...base, intro:base.intro + (quality > 2 ? '佩戴者体力增加'+(quality-2)*100+'点。' : '')};
  }

  // 仅处理上表已知装备。保留原动作键、数组长度、零占位和控球固定值。
  const scale = n => String(Math.round(Number(n)*quality*2000)/10000);
  const effect = base.effect.replace(/\d+(?:\.\d+)?/g,scale);
  const text = s => s.replace(/\d+(?:\.\d+)?(?=%|个百分点)/g,(n,i) =>
    (id === 940383 || id === 940388) && s.slice(i).startsWith('1个百分点') ? n : scale(n));
  const trigger = text(base.trigger);
  const intro = id === 940390
    ? '有主动技次数时，可消耗一次发动鱼跃冲顶，射门或弹跳提高'+quality*3+'%。体力降至1，进球回满。'
    : text(base.intro);
  return {...base,effect,trigger,intro};
}

module.exports = { productLooks, skillFor, upgradeCost };
