'use strict';
// ============================================================
// Legend / FamousHall handlers — member@legend*, newLegend@*, push@newlegend*
// ============================================================
const { createHmac, randomBytes } = require('node:crypto');
const { NUM_SKILLS, ADVANCE_SKILL_MAP, ACTIVE_SKILLS, ACTIVE_EVOLVE_MAP, evolutionBranch } = require('../skill-config');
const { db_get, db_upsert, db_update } = require('../db');
const { signTemplate, QUALITY_MAX_STAR, buildFullMemberInfo, getPriCoachTemplate, starProgress, trainingRelation } = require('./squad');
const { getMemberDB, ensureMemberDB, validCount, realStar, getPlayerPic, assignedJersey, jerseyStatus, formationSkills } = require('../game-data');

// ---- 加载教练模板 ----
const COACH_DB = {};
try {
  const fs = require('fs');
  const path = require('path');
  const coachPath = path.join(__dirname, '..', 'data', 'coaches.data.json');
  const text = fs.readFileSync(coachPath, 'utf8');
  text.trim().split('\n').filter(Boolean).forEach(line => {
    const c = JSON.parse(line);
    COACH_DB[c.coachId] = c;
  });
  console.log('[LEGEND] Loaded ' + Object.keys(COACH_DB).length + ' coach templates');
} catch (e) {
  console.log('[LEGEND] Could not load coaches.data.json: ' + e.message);
}

// ---- 加载啦啦队模板 ----
const CHEER_DB = {};
try {
  const fs = require('fs');
  const path = require('path');
  const cheerPath = path.join(__dirname, '..', 'data', 'cheers.data.json');
  const text = fs.readFileSync(cheerPath, 'utf8');
  text.trim().split('\n').filter(Boolean).forEach(line => {
    const c = JSON.parse(line);
    CHEER_DB[c.cheerId] = c;
  });
  console.log('[LEGEND] Loaded ' + Object.keys(CHEER_DB).length + ' cheer templates');
} catch (e) {
  console.log('[LEGEND] Could not load cheers.data.json: ' + e.message);
}

// ---- 传奇模板库 ----
const LEGEND_DB = {};
try {
  const fs = require('fs');
  const path = require('path');
  const legendPath = path.join(__dirname, '..', 'data', 'legends.data.json');
  const text = fs.readFileSync(legendPath, 'utf8');
  text.trim().split('\n').filter(Boolean).forEach(line => {
    const c = JSON.parse(line);
    LEGEND_DB[c.legendId] = c;
  });
  console.log('[LEGEND] Loaded ' + Object.keys(LEGEND_DB).length + ' legend templates');
} catch (e) {
  console.log('[LEGEND] Could not load legends.data.json: ' + e.message);
}
// 内联备用数据（如果文件加载失败）
const LEGEND_RAW = [
  {"legendId":"1460013","BaseMessage":{"number":1460013,"legendName":"坎通纳","sijiaoId":2001,"sijiaoName":"体能教练","sijiaoPic1":"precoach_2001","coachId":10603,"coachName":"齐达内","coachPic":"CoachZidane","lalaNameId":4001,"lalaName":"传奇啦啦队","lalaPic1":"cheer_4001_1","lalaPic2":"cheer_4001_2","taskName":"传奇之路","taskPic":"cantona"},"member":{"hasAdd":true,"hasAddMember":{"id":1460013,"name":"坎通纳","pic":"1460013","quality":6}},"coach":{"hasAdd":true,"addState":2,"inFormation":true},"sijiao":{"hasAdd":true,"addState":2},"lala":{"hasAdd":true,"addState":2},"taskState":1,"tasks":[{"taskPic":"goal","taskName":"打进10球","taskIntro":"使用传奇球员打进10粒进球","taskNeedNum":10,"taskdoneNum":10},{"taskPic":"assist","taskName":"助攻5次","taskIntro":"使用传奇球员完成5次助攻","taskNeedNum":5,"taskdoneNum":5}],"addSkillCost":1000,"v1":{"memberId":1460013,"name":"坎通纳","pic":1460013,"quality":6,"title":"国王","legendState":2,"specialMember":0,"foot":"R","type":3,"openStr":"","intro":"法国传奇球星，曼联国王","members":[{"memberId":1360005,"memberState":4,"pic":1360005,"quality":6,"name":"贝克汉姆","isLegend":true,"teamBadge":""},{"memberId":1360001,"memberState":4,"pic":1360001,"quality":6,"name":"齐达内","isLegend":false,"teamBadge":""},{"memberId":1360003,"memberState":4,"pic":1360003,"quality":6,"name":"伊涅斯塔","isLegend":false,"teamBadge":""},{"memberId":1360004,"memberState":4,"pic":1360004,"quality":6,"name":"大卫席尔瓦","isLegend":false,"teamBadge":""}],"skills":[{"name":"国王之路","lv":5,"type":1,"pic":"skill_legend_1","teamBadge":"","skillQualityLv":1},{"name":"临门一脚","lv":3,"type":2,"pic":"skill_legend_2","teamBadge":"","skillQualityLv":1}],"ability":99,"hp":950,"att":98,"def":65,"keep":30,"kick":99,"intercept":55,"endure":80,"pass":92,"resist":75,"source":[{"type":3}]}},
  {"legendId":"6460006","BaseMessage":{"number":6460006,"legendName":"博比查尔顿","sijiaoId":2002,"sijiaoName":"技术教练","sijiaoPic1":"precoach_2002","coachId":10601,"coachName":"恩里克","coachPic":"luis-enrique","lalaNameId":4002,"lalaName":"英格兰啦啦队","lalaPic1":"cheer_4002_1","lalaPic2":"cheer_4002_2","taskName":"圆月弯刀","taskPic":"charlton"},"member":{"hasAdd":true,"hasAddMember":{"id":6460006,"name":"博比查尔顿","pic":"6460006","quality":6}},"coach":{"hasAdd":false,"addState":1,"inFormation":false},"sijiao":{"hasAdd":false,"addState":0},"lala":{"hasAdd":false,"addState":0},"taskState":0,"tasks":[{"taskPic":"goal","taskName":"任意球破门3次","taskIntro":"使用博比查尔顿任意球破门3次","taskNeedNum":3,"taskdoneNum":1},{"taskPic":"assist","taskName":"助攻8次","taskIntro":"使用博比查尔顿完成8次助攻","taskNeedNum":8,"taskdoneNum":5}],"addSkillCost":800,"v1":{"memberId":6460006,"name":"博比查尔顿","pic":6460006,"quality":6,"title":"爵士","legendState":1,"specialMember":0,"foot":"R","type":3,"openStr":"","intro":"英格兰传奇球星，曼联三圣之一","members":[{"memberId":6460006,"memberState":4,"pic":6460006,"quality":6,"name":"博比查尔顿","isLegend":true,"teamBadge":""},{"memberId":1260004,"memberState":4,"pic":1260004,"quality":6,"name":"斯科尔斯","isLegend":false,"teamBadge":""},{"memberId":6460003,"memberState":3,"pic":"","quality":0,"name":"","isLegend":false,"teamBadge":""},{"memberId":6460018,"memberState":1,"pic":"","quality":0,"name":"","isLegend":false,"teamBadge":""}],"skills":[{"name":"远射大师","lv":4,"type":1,"pic":"skill_legend_3","teamBadge":"","skillQualityLv":1}],"ability":95,"hp":880,"att":85,"def":70,"keep":30,"kick":99,"intercept":60,"endure":75,"pass":98,"resist":70,"source":[{"type":3}]}},
  {"legendId":"1360008","BaseMessage":{"number":1360008,"legendName":"菲戈","sijiaoId":2003,"sijiaoName":"战术教练","sijiaoPic1":"precoach_2003","coachId":10604,"coachName":"西蒙尼","coachPic":"simeone","lalaNameId":4003,"lalaName":"葡萄牙啦啦队","lalaPic1":"cheer_4003_1","lalaPic2":"cheer_4003_2","taskName":"边路之王","taskPic":"figo"},"member":{"hasAdd":false,"hasAddMember":null},"coach":{"hasAdd":false,"addState":0,"inFormation":false},"sijiao":{"hasAdd":false,"addState":0},"lala":{"hasAdd":false,"addState":0},"taskState":0,"tasks":[{"taskPic":"goal","taskName":"打进5球","taskIntro":"使用菲戈打进5粒进球","taskNeedNum":5,"taskdoneNum":0},{"taskPic":"assist","taskName":"助攻3次","taskIntro":"使用菲戈完成3次助攻","taskNeedNum":3,"taskdoneNum":0}],"addSkillCost":1200,"v1":{"memberId":1360008,"name":"菲戈","pic":1360008,"quality":6,"title":"边路之王","legendState":0,"specialMember":0,"foot":"R","type":3,"openStr":"等级达到30级解锁","intro":"葡萄牙传奇球星，巴萨皇马双料传奇","members":[{"memberId":1360008,"memberState":1,"pic":"","quality":0,"name":"","isLegend":true,"teamBadge":""},{"memberId":1360002,"memberState":1,"pic":"","quality":0,"name":"","isLegend":false,"teamBadge":""},{"memberId":1360005,"memberState":1,"pic":"","quality":0,"name":"","isLegend":false,"teamBadge":""},{"memberId":1360004,"memberState":1,"pic":"","quality":0,"name":"","isLegend":false,"teamBadge":""}],"skills":[{"name":"边路突破","lv":5,"type":1,"pic":"skill_legend_4","teamBadge":"","skillQualityLv":1},{"name":"精准传中","lv":4,"type":2,"pic":"skill_legend_5","teamBadge":"","skillQualityLv":1}],"ability":97,"hp":920,"att":90,"def":72,"keep":30,"kick":95,"intercept":65,"endure":78,"pass":96,"resist":72,"source":[{"type":3}]}}
];
// 内联数据作为备用：只有在 legends.data.json 完全没加载成功时才使用。
// 原来写成「缺哪个 id 就补哪个」，导致换了传奇之后旧的三条永远会跟新的一起返回（payload 里出现 6 条）
if (Object.keys(LEGEND_DB).length === 0) {
  LEGEND_RAW.forEach(c => { LEGEND_DB[c.legendId] = c; });
}

const LEGEND_LIST = Object.values(LEGEND_DB).sort((a, b) => {
  return (a.BaseMessage.number || 0) - (b.BaseMessage.number || 0);
});

// ============================================================
// 数据访问辅助函数
// ============================================================

// 兼容旧档按号码保存的 2.0 记录。数字和字符串重复时不能任选一条写回。
const idOf = value => validCount(value) ? Number(value) : 0;
const signed = m => (m.isSigned === undefined || enabled(m.isSigned)) &&
  [m.rented,m.isRent].every(flag=>flag==null || [false,0,'0'].includes(flag));
const originalFields = ['v1Registered','v1MemberStates','v1LegendState'];
const newFields = ['memberHasAdd','addedMember','coachHasAdd','addedCoach','sijiaoHasAdd','addedSijiao',
  'lalaHasAdd','addedLala','hallBinding','hallTasks','taskProgress','taskState','hasDone','hasAddCount','canOpenNewLegend'];
function findProgress(rows,id,original=false) {
  const number = LEGEND_DB[id]?.BaseMessage.number;
  const matches = rows.filter(r=>idOf(r.legendId)===Number(id) || idOf(r.legendId)===number);
  if (matches.length<=1) return matches[0] || {};
  // 卡号和背号可能各存一版。只排除有明确另一版字段的独立行，歧义时不写。
  const own = original ? originalFields : newFields;
  const other = original ? newFields : originalFields;
  const records = matches.filter(r=>own.some(k=>Object.hasOwn(r,k)) || !other.some(k=>Object.hasOwn(r,k)));
  return records.length===1 && own.some(k=>Object.hasOwn(records[0],k)) ? records[0] : null;
}
async function saveProgress(userId,id,record,patch) {
  if (record._id != null) {
    // 同一用户可能有两版共用相同 legendId 的独立行，只改实际选中的记录。
    if (!await db_update('user_legends',{userId,legendId:record.legendId,_id:record._id},patch)) {
      throw new Error('名人堂记录已变化');
    }
  } else {
    await db_upsert('user_legends',{userId,legendId:String(id)},patch);
  }
}

// ---- 获取教练信息 ----
function getCoachInfo(coachId) {
  const template = COACH_DB[coachId];
  if (!template) return null;
  return {
    id: template.coachId,
    name: template.name || '',
    quality: template.quality || 1,
    pic: template.pic || ('coach_' + template.coachId),
    pic1: template.pic1 || template.pic || ('coach_' + template.coachId),
    teamBadge: require('./coach').coachBadge(template),
    type: template.type || 1,
    star: template.star || 0,
    maxStar: template.maxStar || 3,
    formationId: template.formationId || 442,
    skills: template.skills || [],
  };
}

// ---- 获取啦啦队信息 ----
function getCheerInfo(cheerId) {
  const template = CHEER_DB[cheerId];
  if (!template) return null;
  return {
    id: template.cheerId,
    cheerid: template.cheerId,
    name: template.name || '',
    pic1: template.pic1 || '',
    pic2: template.pic2 || '',
    quality: template.quality || 1,
    skills: template.skills || [],
  };
}

// ---- 获取球员信息（用于 canAddMembers）----
function getMemberInfo(memberId) {
  const MEMBER_DB = getMemberDB();
  let dbData = null;
  if (MEMBER_DB && MEMBER_DB.memberById) {
    dbData = MEMBER_DB.memberById[memberId];
  }
  if (!dbData) return null;
  return {
    id: memberId,
    memberId: memberId,
    name: dbData.name || '',
    pic: getPlayerPic(memberId),
    quality: dbData.quality || 1,
    type:dbData.type,foot:dbData.foot || 'R',specialMember:dbData.specialMember || 0,
    teamBadge: dbData.teamBadge || '',
  };
}

// 044、e6bcf368。球员是前置，四格对应教练、私教、啦啦队和任务。
const enabled = x => [true,1,'1'].includes(x);
const reject = msg => ({state:0,data:{msg}});
// 044 只给出角色类别。按三份旧模板的顺序对应可获取的私教；本作橙色啦啦队仅两名。
// 对应关系、两场首发和免费进化均为本地设定，不改模板或已登记的旧编号。
const localTargets = { 8:[20603,1011], 10:[20601,1011], 11:[20602,1012] };
const previewKey = randomBytes(32);
function findOwner(rows,field,id) {
  if (!Array.isArray(rows)) return null;
  const found=rows.filter(r=>idOf(r?.[field] ?? r?.id)===id);
  if (found.length!==1) return null;
  const row=found[0];
  if (row.id!=null && idOf(row.id)!==id || row.quality!=null && idOf(row.quality)!==6) return null;
  return row;
}
function heldTarget(has,bound,owned,target,done) {
  // 老档只存标记，保留显示，但不作为继承凭据。
  return enabled(has) && (bound==null || !!(target && (owned || done) && idOf(bound.pId)===target &&
    [bound.id,bound.cheerid,bound.coachId,bound.cheerId].every(v=>v==null || idOf(v)===target)));
}
function hallTargets(template,up,player,member,done) {
  const bm=template.BaseMessage;
  const [tid,cid]=localTargets[bm.number] || [];
  const tutor=getPriCoachTemplate(tid), cheer=getCheerInfo(cid);
  const localInheritance=tutor?.quality===6 && cheer?.quality===6;
  const hasTutor=localInheritance && findOwner(player.priCoaches,'coachId',tid);
  const hasCheer=localInheritance && findOwner(player.cheers,'cheerId',cid);
  const t=heldTarget(up.sijiaoHasAdd,up.addedSijiao,hasTutor,tid,done);
  const c=heldTarget(up.lalaHasAdd,up.addedLala,hasCheer,cid,done);
  const offerT=!!(hasTutor && member && !done && !t && !up.addedSijiao);
  const offerC=!!(hasCheer && member && !done && !c && !up.addedLala);
  return {
    BaseMessage:{...bm,pendingTargets:true,localInheritance,...(localInheritance ? {
      sijiaoId:tid,sijiaoName:tutor.name,sijiaoPic1:tutor.pic,
      lalaNameId:cid,lalaName:cheer.name,lalaPic1:cheer.pic1,lalaPic2:cheer.pic2
    } : {})},
    sijiao:{hasAdd:t,addState:t || offerT ? 2 : 0,canAdd:offerT,
      canAddSiJiaos:offerT ? [{id:tid,pId:tid,cheerid:tid,pic1:tutor.pic,name:tutor.name,quality:6}] : [],
      hasAddSiJiao:t ? up.addedSijiao : undefined},
    lala:{hasAdd:c,addState:c || offerC ? 2 : 0,canAdd:offerC,
      canAddLaLas:offerC ? [{...cheer,pId:cid}] : [],hasAddLaLa:c ? up.addedLala : undefined},
  };
}
function calcHasAddCount(up) {
  if (!enabled(up.memberHasAdd)) return 0;
  return [up.coachHasAdd,up.sijiaoHasAdd,up.lalaHasAdd,up.taskState].filter(enabled).length;
}
function savedMember(up) {
  const m = up.addedMember;
  const id = idOf(m?.id ?? m?.memberId);
  const card = id && getMemberInfo(id);
  if (!card || [m.memberId,m.pId].some(key=>key!=null && idOf(key)!==id)) return null;
  return {...m,...card,id,memberId:id,pId:id};
}
function eligibleMember(m,number) {
  const {star,maxStar,wake}=starProgress(m);
  const a=wake?.awake;
  const card=getMemberDB()?.memberById?.[m.memberId];
  if (!card || !signed(m) || m.marketListing!=null || enabled(m.saleState) || idOf(m.quality)!==6 || !a || trainingRelation(m)?.zsFlag!==4 ||
      star!==30 || maxStar!==22 || realStar(star,wake)!==22 ||
      idOf(a.nowAddEndure ?? wake.nowAddEndure)!==5 || !enabled(a.skillEvolved) ||
      !idOf(a.extraActiveSkillTimes)) return false;
  const jersey=jerseyStatus(m,formationSkills(m,card),star,m.quality);
  return jersey.numSkillOpen && jersey.assignedNum === Number(number);
}

// 044:33、57 只确认另两支。按本卡进修树和私教对应分支展示，不把旧任务计数当成已进化。
function skillTargets(m) {
  if (!m) return [];
  const {wake}=starProgress(m);
  const branch=evolutionBranch(wake);
  const active=formationSkills(m,getMemberDB().memberById[m.memberId]).active;
  const tree=ADVANCE_SKILL_MAP[active?.action];
  if (!branch || !Array.isArray(tree) || tree.length!==3 || !Array.isArray(active.upgradeSkill)) return [];
  const learned=new Set(tree.filter(pos=>{
    const variants=active.upgradeSkill.filter(v=>v?.pos===pos);
    return variants.length===1 && enabled(variants[0].learn);
  }));
  if (!learned.has(tree[branch-1]) || !tree.every(pos=>ACTIVE_SKILLS[ACTIVE_EVOLVE_MAP[pos]])) return [];
  return tree.filter((_,i)=>i+1!==branch).map(pos=>{
    const action=ACTIVE_EVOLVE_MAP[pos];
    const {name,pic}=ACTIVE_SKILLS[action];
    return {pos,action,name,pic,learned:learned.has(pos)};
  });
}

// 有旧任务或材料时不能换人继承进度，无法解析的旧档也不覆盖。
function hasDependencies(up) {
  return [up.taskState,up.coachHasAdd,up.sijiaoHasAdd,up.lalaHasAdd].some(enabled) ||
    up.addedCoach || up.addedSijiao || up.addedLala ||
    (up.hallTasks!=null && (!Array.isArray(up.hallTasks) || up.hallTasks.some(v=>v!=null))) ||
    (up.taskProgress!=null && (!Array.isArray(up.taskProgress) ||
      up.taskProgress.some(t=>!t || !validCount(t.doneNum) || Number(t.doneNum)!==0)));
}

// 新凭据绑定到登记中的原卡及具体进化动作。旧版 taskProgress 只展示，不能兑换。
function hallTasks(up,targets) {
  const receipts=up.hallTasks;
  const legacy=!receipts && !up.hallBinding;
  const state=(index,earned)=>legacy ? idOf(up.taskProgress?.[index]?.doneNum) : Number(earned);
  const tasks=[0,1].map(i=>{
    const target=targets[i];
    return {taskName:target?.name || '分支进化'+(i+1),taskIntro:'学会该主动分支后免费进化',
      taskNeedNum:1,learned:!!target?.learned,taskPic:target?.pic,
      taskdoneNum:state(i,!!target?.learned && receipts?.[i]===target.action)};
  });
  for (const [i,mode,title] of [[2,'league','大师联赛'],[3,'arena','本服排位']]) {
    tasks.push({taskName:title,taskIntro:'登记球员在'+title+'首发并完赛一次',taskNeedNum:1,
      taskdoneNum:state(i,receipts?.[i]===mode)});
  }
  return tasks;
}
function currentMember(up,roster,bm) {
  const saved=savedMember(up);
  if (!saved || !enabled(up.memberHasAdd)) return null;
  const rows=roster.filter(m=>idOf(m.memberId)===saved.id);
  const live=rows[0];
  if (rows.length!==1 || !eligibleMember(live,bm.number) || (up.hallMemberKey && live._id!==up.hallMemberKey)) return null;
  return live;
}
function initBinding(live) {
  return {hallBinding:randomBytes(12).toString('hex'),hallMemberKey:live._id,hallTasks:[null,null,null,null]};
}
function taskBinding(up,live) {
  if (up.hallBinding) {
    if (up.hallMemberKey!==live._id || !Array.isArray(up.hallTasks) || up.hallTasks.length!==4) return null;
    return {hallBinding:up.hallBinding,hallMemberKey:live._id,hallTasks:[...up.hallTasks]};
  }
  if (up.hallTasks!=null || enabled(up.taskState) || up.taskProgress!=null && (!Array.isArray(up.taskProgress) ||
      up.taskProgress.some(t=>!validCount(t?.doneNum) || idOf(t.doneNum)))) return null;
  return initBinding(live);
}
function taskPatch(binding,targets) {
  return {...binding,taskState:Number(hallTasks(binding,targets).every(t=>t.taskdoneNum===1))};
}

// settlement 仅在非旧档首结事务内调用，换人或移除后再登记不会套用旧场。
async function openingHall(userId,lineup) {
  if (!Array.isArray(lineup)) return [];
  const progress=await db_get('user_legends',{userId});
  const registrations=LEGEND_LIST.map(t=>[t.BaseMessage,findProgress(progress,t.legendId)])
    .filter(([,up])=>up && enabled(up.memberHasAdd) && !enabled(up.hasDone));
  if (!registrations.length) return [];
  const roster=await db_get('members',{userId});
  const result=[];
  for (const [bm,up] of registrations) {
    const live=currentMember(up,roster,bm);
    if (!live || lineup.filter(m=>idOf(m?.memberId ?? m?.id)===idOf(live.memberId)).length!==1) continue;
    result.push({number:bm.number,memberId:idOf(live.memberId),key:live._id,binding:up.hallBinding || ''});
  }
  return result;
}
async function hallAppearance(userId,session) {
  const index=session?.mode==='league' ? 2 : session?.mode==='arena' ? 3 : 0;
  if (!index || !session.matchId || session.legacy || session.result || !Array.isArray(session.hallLineup) ||
      !session.hallLineup.length) return;
  const progress=await db_get('user_legends',{userId});
  const roster=await db_get('members',{userId});
  for (const t of LEGEND_LIST) {
    const bm=t.BaseMessage, up=findProgress(progress,t.legendId);
    if (!up || enabled(up.hasDone)) continue;
    const live=currentMember(up,roster,bm);
    if (!live || !session.hallLineup.some(m=>m?.number===bm.number && m.key===live._id &&
        m.memberId===idOf(live.memberId) && m.binding===(up.hallBinding || ''))) continue;
    const binding=taskBinding(up,live);
    if (!binding || binding.hallTasks[index]!=null) continue;
    binding.hallTasks[index]=session.mode;
    await saveProgress(userId,t.legendId,up,taskPatch(binding,skillTargets(live)));
  }
}

function inheritancePlan(userId,up,info,live) {
  if (!live || !up.hallBinding || !taskBinding(up,live) || up.hallMemberKey!==live._id ||
      !info.BaseMessage.localInheritance || info.hasAddCount!==4 || info.taskState!==1 ||
      !up.addedCoach || !up.addedSijiao || !up.addedLala || info.skillTargets.length!==2 ||
      !info.tasks.every(t=>t.taskdoneNum===1) || enabled(up.hasDone)) return null;
  const {number}=info.BaseMessage;
  const action=number===10 ? '10_1' : number+'_mix';
  const numSkill={...NUM_SKILLS[action],action};
  if (!numSkill.name) return null;
  // 预览不落档。重登重取可用，角色与登记变化或服务重启后需要重新确认。
  const confirmToken=createHmac('sha256',previewKey).update(JSON.stringify([userId,number,up,live])).digest('hex');
  return {state:1,hasAddMember:info.member.hasAddMember,legendNum:number,legendName:info.legendName,
    oldLv:30,newLv:40,oldLegendEquipNum:idOf(live.legendEquipNum)===2 ? 2 : 1,newLegendEquipNum:2,
    evoSkill1:info.skillTargets[0],evoSkill2:info.skillTargets[1],numSkill,confirmToken};
}

// 列表和详情使用同一份真实进度。模板中的 v1、示例任务数量和“已收集”不是玩家存档。
function buildV2Item(template,record,player,roster,original) {
  const up = record || {};
  const bm = template.BaseMessage;
  const hasDone = enabled(up.hasDone) ? 1 : 0;
  const memberAdded = enabled(up.memberHasAdd);
  const saved = memberAdded || hasDone ? savedMember(up) : null;
  const matches = saved ? roster.filter(m=>idOf(m.memberId)===saved.id) : [];
  const live=currentMember(up,roster,bm);
  // 早期档只存人物快照。新版登记含 pId，重新检查球员仍在队且佩戴对应号码。
  const member = (hasDone || live || (!matches.length && up.addedMember?.pId==null)) ? saved : null;
  const owner=findOwner(player.coaches,'coachId',bm.coachId);
  const coach = getCoachInfo(bm.coachId);
  const level=idOf(owner?.level ?? owner?.lv);
  const qualified = coach && level>=40 && level<=COACH_DB[bm.coachId].maxLv &&
    (owner.level==null || owner.lv==null || idOf(owner.level)===idOf(owner.lv));
  const bound = up.addedCoach;
  const coachAdded = enabled(up.coachHasAdd) && (bound==null || ((qualified || hasDone) &&
    idOf(bound.id ?? bound.pId ?? bound.coachId)===bm.coachId &&
    [bound.coachId,bound.pId].every(k=>k==null || idOf(k)===bm.coachId)));
  const candidates = !record || hasDone || memberAdded || up.addedMember || hasDependencies(up) ? [] :
    roster.filter(m=>eligibleMember(m,bm.number) && roster.filter(r=>idOf(r.memberId)===idOf(m.memberId)).length===1)
      .map(m=>({...getMemberInfo(idOf(m.memberId)),pId:idOf(m.memberId),zsFlag:4}));
  const targetInfo=hallTargets(template,up,player,live,hasDone);
  const targets=skillTargets(live);
  // 继承后的面板为 +40，不能再按 +30 的候选资格回算成未进化。
  if (hasDone && Array.isArray(up.hallTasks)) {
    for (const action of up.hallTasks.slice(0,2)) {
      if (typeof action!=='string' || !Object.hasOwn(ACTIVE_SKILLS,action)) break;
      const {name,pic}=ACTIVE_SKILLS[action];
      targets.push({name,pic,action,learned:true});
    }
  }
  const tasks=hallTasks(up,targets);
  const taskState=Number(up.hallBinding && !hasDone ? tasks.every(t=>t.taskdoneNum===1) : enabled(up.taskState));
  const hasAddCount=member ? calcHasAddCount({...up,coachHasAdd:coachAdded,
    sijiaoHasAdd:targetInfo.sijiao.hasAdd,lalaHasAdd:targetInfo.lala.hasAdd,taskState}) : 0;
  return {
    ...original,legendName:bm.legendName,legendNum:bm.number,id:bm.memberId,pic:bm.memberPic,
    ...targetInfo,skillTargets:targets,
    incompleteRecord:!!hasDone && !member,
    hasDone,hasAddCount,hasTip:!!hasDone || hasAddCount===4,
    member:{hasAdd:memberAdded && !!member,hasAddMember:member,canAddMembers:candidates},
    coach:{
      ...(owner || coachAdded ? {id:bm.coachId,pId:bm.coachId,name:bm.coachName,
        pic:bm.coachPic,quality:coach?.quality} : {}),
      hasAdd:coachAdded,addState:coachAdded || qualified ? 2 : owner ? 1 : 0,
      inFormation:idOf(owner?.appointType)>0,
    },
    taskState,tasks,
    hasLegendMerge:enabled(up.hasLegendMerge),canOpenNewLegend:enabled(up.canOpenNewLegend),
    showNewLegend:true,legend:true,relation:'',
  };
}

// 原包 f5c01c92、a1a602dd 与 083 的旧版十幅人物画。
// 仅接受按原材料编号保存的登记凭据，旧模板中的槽位状态不能单独证明登记。
const { originalHall } = require('../hall-roster');
// 功能52控制版本，红点不作资格。旧档中有实际进度或手动开启凭据时始终保留入口。
async function hallAccess(userId,player,progress) {
  const rows=progress ?? await db_get('user_legends',{userId});
  const opened=enabled(player?.legend2Opened) || rows.some(r=>enabled(r.canOpenNewLegend) ||
    enabled(r.hasDone) || enabled(r.memberHasAdd) || enabled(r.coachHasAdd) ||
    enabled(r.sijiaoHasAdd) || enabled(r.lalaHasAdd) || enabled(r.taskState) ||
    savedMember(r) || (Array.isArray(r.taskProgress) && r.taskProgress.some(t=>idOf(t?.doneNum)>0)));
  const complete=originalHall.every(([id])=>idOf(findProgress(rows,id,true)?.v1LegendState)===2);
  return {opened, ready:!opened && Number(player?.level)>=150 && complete};
}

function atCap(m,card) {
  // 同一材料卡升品后仍是原编号。按当前品质和突破阶段核满强，赠送等级不抵强化。
  const quality = idOf(m?.quality);
  if (!card || quality < card.quality || quality > 6 || !signed(m)) return false;
  const {star,maxStar,wake} = starProgress(m);
  if (!wake || star > 40) return false;
  const cap = quality === 6 ? [16,19,22][wake.breakStar] : QUALITY_MAX_STAR[quality];
  const savedCap = idOf(m.maxStar);
  const oldStage = quality === 6 && [16,19].includes(savedCap) && savedCap < cap;
  if (savedCap && savedCap !== cap && !oldStage && !(cap === 22 && [30,40].includes(savedCap))) return false;
  return maxStar === cap && realStar(star,wake) === cap;
}

function validRegistrations(record,materials) {
  const ids=record?.v1Registered ?? [];
  return !!record && (record.v1LegendState==null || (validCount(record.v1LegendState) && record.v1LegendState<=2)) &&
    Array.isArray(ids) && new Set(ids.map(idOf)).size===ids.length &&
    ids.every(id=>materials.includes(idOf(id)));
}
function originalList(player,progress,roster) {
  return originalHall.map(([id,...materials],index)=>{
    const record = findProgress(progress,id,true);
    const done = idOf(record?.v1LegendState)===2;
    const valid = validRegistrations(record,materials);
    const registered = valid ? (record.v1Registered || []).map(idOf) : [];
    const members = materials.map(mid=>{
      const card = getMemberInfo(mid);
      const matches = roster.filter(m=>idOf(m.memberId)===mid);
      const ready = valid && matches.length===1 && atCap(matches[0],card);
      const held = matches.some(signed);
      if (ready) card.quality = Number(matches[0].quality);
      return {...card,title:'',isLegend:false,memberState:registered.includes(mid) ? 4 : ready ? 3 : held ? 2 : 1};
    });
    const need = index*10;
    const card = getMemberInfo(id);
    return {...card, pic:index+1, title:'', members, showNewLegend:false,
      legendState:done ? 2 : Number(player.level)>=need ? 1 : 0,
      openStr:'球队达到'+need+'级开启',canOpenNewLegend:false};
  });
}

// ============================================================
// Handler
// ============================================================
async function handle(action, params, userId, q) {
  if (!/^(?:newLegend@|member@(?:getLegendsInfo|getLegendInfo|openNewLegend|activeLegend|addMemberToLegend|isLegendOpen)$|push@newlegend)/.test(action)) return null;
  await ensureMemberDB();
  q = {...q};
  for (let i=0;i<params.length;i++) q['param'+(i+1)] ??= params[i];
  const [player] = await db_get('players',{userId});
  if (!player) return reject('请先创建球队');
  const progress = await db_get('user_legends',{userId});
  const access = await hallAccess(userId,player,progress);
  if (action.startsWith('newLegend@') && !access.opened) return reject('请先在名人堂开启新版');
  // 老档可能只靠实际收藏保有入口。在成功变更的同一事务内固化资格，避免移除末项后锁回旧版。
  async function keepAccess() {
    if (!enabled(player.legend2Opened) && !await db_update('players',{userId},{legend2Opened:true})) {
      throw new Error('保存名人堂版本失败');
    }
  }
  const roster = await db_get('members',{userId});
  const list = originalList(player,progress,roster);
  const arg = (n,key)=>{
    const values=[q[key],q['param'+n],params[n-1]].filter(x=>x!==undefined);
    const id=idOf(values[0]);
    return values.every(x=>idOf(x)===id) ? id : 0;
  };

  if (action.startsWith('newLegend@')) {
    const describe = t=>buildV2Item(t,findProgress(progress,t.legendId),player,roster,
      list.find(item=>item.id===Number(t.legendId)));
    if (action==='newLegend@getInfo') return {state:1,data:{legends:LEGEND_LIST.map(describe)}};
    const add=action==='newLegend@addItem';
    const remove=action==='newLegend@delItem';
    const id=arg(add || remove ? 2 : 1,'legendId');
    const template=LEGEND_LIST.find(t=>Number(t.legendId)===id || t.BaseMessage.number===id);
    if (!template) return reject('未找到传奇球员');
    if (action==='newLegend@getDetail') return {state:1,data:describe(template)};
    const up=findProgress(progress,template.legendId);
    const info=describe(template);
    if (!up || info.hasDone || (enabled(up.memberHasAdd) && !info.member.hasAddMember)) return reject('请核对已有收藏记录');
    const live=currentMember(up,roster,template.BaseMessage);
    if (action==='newLegend@awakeScore') {
      const index=arg(2,'index');
      if (!live || ![1,2].includes(index)) return reject('请先登记符合条件的球员');
      const target=info.skillTargets[index-1];
      const binding=taskBinding(up,live);
      if (!target?.learned) return reject('先学会对应主动分支再进化');
      if (!binding || binding.hallTasks[index-1]!=null) return reject('请检查分支进度，已进化的分支不能重复操作');
      binding.hallTasks[index-1]=target.action;
      await saveProgress(userId,template.legendId,up,taskPatch(binding,info.skillTargets));
      await keepAccess();
      return {state:1,data:{state:1,addScore:1,isFull:true}};
    }
    if (action==='newLegend@preInherit' || action==='newLegend@inherit') {
      const plan=inheritancePlan(userId,up,info,live);
      if (!plan) return reject('请核对登记球员、三位助手和四项任务');
      if (roster.some(m=>m!==live && assignedJersey(m)===plan.legendNum &&
          (m.marketListing!=null || ![false,0,'0'].includes(m.isSigned)))) {
        return reject('该号码被其他球员占用，请先核对号码');
      }
      if (action==='newLegend@preInherit') return {state:1,data:plan};
      const tokens=[q.confirmToken,q.param2,params[1]].filter(t=>t!==undefined);
      if (!tokens.length || !tokens.every(t=>t===plan.confirmToken)) return reject('请重新预览并确认继承');
      // 044 的 +40 含 8 级精修和 10 级继承，真实上限仍为 22。保留首发、技能树及原穿戴。
      const {wake}=starProgress(live);
      const patch={star:40,maxStar:22,skillPoint:live.skillPoint ?? Number(live.star),wake:{...wake,inheritFlag:true},legendEquipNum:2,legendNum:plan.legendNum,
        legendName:plan.legendName,skills:{...live.skills,
          active:{...live.skills.active,legendEvolved:true},num:{...live.skills.num,legendNumber:plan.legendNum}}};
      if (!await db_update('members',{userId,_id:live._id,memberId:live.memberId},patch)) throw new Error('传奇球员登记已变更');
      await saveProgress(userId,template.legendId,up,{hasDone:1,hasAddCount:4,hasLegendMerge:true,taskState:1});
      await keepAccess();
      return {state:1,data:{...plan,hasDone:1}};
    }
    if (!add && !remove) return reject('未开放该名人堂操作');
    const type=arg(1,'type');
    if (![1,2,3,4].includes(type)) return reject('无效的传奇材料类型');
    const kind=['','member','coach','sijiao','lala'][type];
    const slot=['','addedMember','addedCoach','addedSijiao','addedLala'][type];
    if (type===1 && hasDependencies(up)) return reject('已有材料或任务进度，暂不支持更换球员');
    if (type!==1 && !info.member.hasAddMember) return reject('请先添加球员');
    let chosen=null;
    if (add) {
      if (info[kind].hasAdd || up[slot]) return reject('该位置已有记录');
      const key=arg(3,'itemId');
      const candidates=[[],info.member.canAddMembers,info.coach.addState===2 ? [info.coach] : [],
        info.sijiao.canAddSiJiaos,info.lala.canAddLaLas][type];
      chosen=candidates.find(c=>c.pId===key);
      if (!chosen) return reject('未找到符合条件的收藏对象');
    } else if (!info[kind].hasAdd || !up[slot]) return reject('该项无法移除');
    const patch={[kind+'HasAdd']:add,[slot]:chosen,hallRevision:randomBytes(12).toString('hex')};
    if (type===1) Object.assign(patch,add ? initBinding(roster.find(m=>idOf(m.memberId)===chosen.pId)) :
      {hallBinding:null,hallMemberKey:null,hallTasks:null});
    patch.hasAddCount=calcHasAddCount({...up,...patch});
    await saveProgress(userId,template.legendId,up,patch);
    await keepAccess();
    return {state:1,data:{state:1}};
  }

  // ---- v2: member@openNewLegend — 开启新传奇 2.0 ----
  if (action === 'member@openNewLegend') {
    if (!access.opened && !access.ready) return reject('球队达到150级并集齐旧版名人堂球员后开启');
    await keepAccess();
    return {state:1,data:{state:1}};
  }

  // ---- v2 push: push@newlegend ----
  if (action === 'push@newlegend') {
    const hasTip=LEGEND_LIST.some(t=>enabled(findProgress(progress,t.legendId)?.hasDone));
    return { state: 1, data: { newlegend: { hasTip: hasTip } } };
  }

  // ---- v2 push: push@newlegendcanopen ----
  if (action === 'push@newlegendcanopen') {
    return {state:1,data:{newlegend:{hasTip:access.ready}}};
  }

  if (action === 'member@getLegendsInfo') {
    const legends=list;
    if (access.ready) legends.push({memberId:0,quality:6,title:'名人堂2.0',members:[],legendState:1,
      showNewLegend:true,canOpenNewLegend:true});
    return {state:1,data:{legends}};
  }

  if (action === 'member@getLegendInfo' || action === 'member@isLegendOpen') {
    const memberId = arg(1,'memberId');
    const item = list.find(t=>t.memberId===memberId || t.members.some(m=>m.memberId===memberId));
    if (action==='member@isLegendOpen') return {state:1,data:{isOpen:!!item?.legendState}};
    const card = getMemberDB()?.memberById?.[memberId];
    if (!item || !card) return reject('未找到名人堂球员');
    const row = item.members.find(m=>m.memberId===memberId);
    // 登记详情与列表都显示实际达到上限的同号卡。收集后若已转出仍可看图鉴。
    const owned = row && roster.filter(m => idOf(m.memberId) === memberId);
    const current = owned?.length === 1 && atCap(owned[0],card) ? owned[0] : null;
    const info = buildFullMemberInfo(card,current ? {...current, quality:Number(current.quality)} : {});
    // e3456459 使用头像 token、字符串关系；空来源不能读 source[1].type。
    if (!info.source?.length) delete info.source;
    return {state:1,data:{...info,memberId,legendState:item.legendState,memberState:row?.memberState || 1,
      pic:getPlayerPic(memberId),title:'',intro:info.intro || '',members:item.members,legend:'',relation:''}};
  }

  if (action==='member@activeLegend' || action==='member@addMemberToLegend') {
    const target = arg(1,'memberId');
    if (!target) return reject('球员编号无效');
    const add = action==='member@addMemberToLegend';
    const matches=list.filter(x=>add ? x.members.some(m=>m.memberId===target && m.memberState===3) : x.memberId===target);
    if (matches.length!==1 || matches[0].legendState!==1) return reject('请核对收藏进度和球员强化等级');
    const {memberId:id,members}=matches[0];
    const record=findProgress(progress,id,true);
    if (!validRegistrations(record,members.map(m=>m.id))) return reject('请核对名人堂登记凭据');
    if (add) {
      const index=members.findIndex(m=>m.memberId===target && m.memberState===3);
      const states=members.map(m=>m.memberState);
      states[index]=4;
      await saveProgress(userId,id,record,{v1MemberStates:states,
        v1Registered:[...(record.v1Registered || []),target]});
      return {state:1,data:{state:1,hasLegendMerge:states.every(n=>n===4)}};
    }
    if (!members.every(m=>m.memberState===4)) return reject('请先集齐四名球员');
    const card=getMemberDB().memberById[id];
    const owned=roster.filter(m=>idOf(m.memberId)===id);
    if (!card || owned.length>1 || (owned.length && !signed(owned[0]))) return reject('该球员已有异常记录，未重复签入');
    const alreadyOwned=owned.length===1;
    if (!alreadyOwned) {
      const capacity=player.capacity==null ? 30 : idOf(player.capacity);
      const used=roster.filter(m=>m.marketListing!=null || ![false,0,'0'].includes(m.isSigned)).length;
      if (!capacity || used>=capacity) return reject('球员仓位已满或容量异常，已保留登记');
    }
    const drop=alreadyOwned ? [] : [await signTemplate(userId,card,roster,player,card.price)];
    await saveProgress(userId,id,record,{v1LegendState:2});
    return {state:1,data:{state:1,hasLegendMerge:false,alreadyOwned,drop}};
  }

  return null; // 不处理，交给下一个 handler
}

// 早期只写教练登记标记，按与名人堂列表相同的球王号或球衣号码核对。
function registeredCoach(record, id) {
  return enabled(record.coachHasAdd) && LEGEND_LIST.some(t =>
    Number(t.BaseMessage.coachId) === id &&
    [Number(t.legendId), Number(t.BaseMessage.number)].includes(idOf(record.legendId)));
}
module.exports = { handle, hallAccess, registeredCoach, openingHall, hallAppearance };
