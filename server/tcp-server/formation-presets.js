'use strict';

// 两包 fe026783、7de8d683 的预设界面只有三个候选位。技能与教练详情共用门槛和说明。
const { db_get, db_update } = require('./db');
const { COACH_DB, buildCoachInfo, displayCoach } = require('./handlers/coach');
const { FORMATION_INFOS, getFormationById, formationXToCol, countMemberClubs, formationUnlockState } = require('./game-data');
const { changeMatchFormation, changePowerMembers } = require('./match-builder');
const { getMS } = require('./match-engine');
const { pickOne } = require('./params');

const presets = p => Array.isArray(p.preFormations) ? p.preFormations.filter(x => x && [1,2,3].includes(Number(x.order))) : [];
const find = (p, order) => presets(p).find(x => Number(x.order) === order);
const refused = () => ({ state: 0, data: { msg: '请重新核对预设位置、在任教练和阵型' } });
const success = data => ({ state: 1, data: { state: 1, ...data } });
const signed = rows => rows.filter(m => [true,1,'1'].includes(m.isSigned));

const directStrategy = skill => ['point_reduce', 'defence'].includes(skill.action);
function options(player, rows) {
  const group = Array.isArray(player.coaches) ? player.coaches : [];
  const result = [[], [], []];
  const counts = countMemberClubs(signed(rows));
  let formationOccupied = false;
  for (const seat of [1,2,3]) {
    const uc = group.find(c => Number(c?.appointType) === seat);
    if (!uc || !COACH_DB[uc.coachId]) continue;
    const info = displayCoach(buildCoachInfo(COACH_DB[uc.coachId], uc, player));
    if (seat === 1) formationOccupied = info.skills.some(s => s.learn && s.type === 4 && !s.attribute);
    for (const [idx,type] of [2,6,4].entries()) {
      const skill = info.skills.find(s => Number(s.type) === type);
      if (!skill) continue;
      const item = { coachId:info.id, name:skill.name, pic:skill.pic, quality:info.quality,
        intro:skill.intro || skill.name, learn:!!skill.learn };
      if (type === 6 && formationOccupied && directStrategy(skill)) {
        item.learn = false;
        item.intro += ' 主教练当前阵型技能与本策略不能同时使用。';
      }
      if (type === 4) {
        const fid = Number(info.formationId);
        if (!FORMATION_INFOS[fid]) continue;
        item.formationId = fid;
        item.pic = item.structure = FORMATION_INFOS[fid].structure;
        item.learn = item.learn && formationUnlockState(fid,player.level,counts).isOpen;
      }
      result[idx].push(item);
    }
  }
  return result;
}

// 下阵后仍展示该教练实际交流所得的打法。只有在任候选可以激活预设。
function inactiveAI(player, id) {
  const tpl = COACH_DB[id];
  if (!tpl?.skills) return;
  const rows = Array.isArray(player.coaches) ? player.coaches.filter(c => Number(c?.coachId) === Number(id)) : [];
  const info = rows.length === 1 ? buildCoachInfo(tpl, rows[0], player) : tpl;
  return displayCoach(info).skills.find(s => s.type === 2);
}

function card(x, [ai, plan, forms], player) {
  const coach = ai.find(c => c.coachId === Number(x.skillCoachId));
  const savedAI = coach || inactiveAI(player, x.skillCoachId);
  const strategyId = Number(x.skill4CoachId ?? x.strategyId) || 0;
  const strategy = plan.find(c => c.coachId === strategyId);
  const savedPlan = strategy || COACH_DB[strategyId]?.breakSkill?.[0] || COACH_DB[strategyId]?.skills?.find(s => s.type === 6);
  const fid = Number(x.formationId);
  const form = forms.find(c => c.formationId === fid && c.learn);
  const formationPic = FORMATION_INFOS[fid]?.structure || '';
  // 26d5af43 与 17576308。撤任后保留原预设，失效的项不再冒充已激活。
  const active = !!(coach?.learn && form && (!strategyId || strategy?.learn));
  return { ...x, order:Number(x.order), strategyId, formationName:formationPic, formationPic,
    formationSkillActive:!!form, formationSkillQuality:form?.quality || 0,
    coachSkillName:savedAI?.name || '', coachSkillPic:savedAI?.pic || '',
    coachSkillQuality:coach?.quality || 0, coachSkillActive:!!coach?.learn,
    coachSkill4Name:savedPlan?.name || '', coachSkill4Pic:savedPlan?.pic || '',
    coachSkill4Quality:strategy?.quality || 0, coachSkill4Active:!!strategy?.learn, active };
}

function scope(args) {
  const match = /^([1-9]\d*);([123])$/.exec(String(args));
  return match && FORMATION_INFOS[match[1]] ? { formationId:Number(match[1]), order:Number(match[2]) } : null;
}
// 441ec2bc:356–368、515 先发换人，最后才点完成。草稿不参与比赛，换编辑页或开赛后丢弃。
function slots(p, ref, userId) {
  const draft = getMS(userId).presetDraft;
  if (draft?.order === ref.order && draft.formationId === ref.formationId) return draft.members;
  const old = find(p,ref.order);
  return Number(old?.formationId) === ref.formationId && Array.isArray(old.members) ? old.members : undefined;
}
async function saveRoster(p, userId, ref, members, rows) {
  const ids = members.map(m=>String(m.memberId));
  const valid = new Set(signed(rows).map(m=>String(m.memberId)));
  if (ids.length !== 11 ||
      new Set(ids).size !== 11 || !ids.every(id=>valid.has(id))) return refused();
  getMS(userId).presetDraft = { ...ref, members };
  return success({affectTactics:false});
}
function saveByPosition(p,userId,ref,wire,rows) {
  if (!ref || typeof wire !== 'string') return refused();
  const ids = new Map(), fields = wire.split(',');
  if (fields.length !== 11) return refused();
  for (const field of fields) {
    const match = /^([1-9]\d*)\|(\d+)\|(\d+)\|\d+\|\d+$/.exec(field);
    if (!match) return refused();
    ids.set(match[2]+'|'+match[3],match[1]);
  }
  const members = getFormationById(ref.formationId).map(s=>({memberId:ids.get(formationXToCol(s.x)+'|'+s.line)}));
  return saveRoster(p,userId,ref,members,rows);
}

function compatible(x, rows, base, fallback) {
  if (!x.active) return false;
  if (!x.members) return true;
  if (!Array.isArray(x.members) || x.members.length !== 11) return false;
  const ids = new Set(x.members.map(m=>String(m?.memberId)));
  const eligible = new Set(signed(rows).map(m=>String(m.memberId)));
  if (ids.size !== 11 || [...ids].some(id=>!eligible.has(id))) return false;
  const opening = base?.opening || fallback;
  return !opening || opening.filter(m=>!ids.has(String(m?.memberId ?? m))).length <= (base?.limit ?? 3);
}

// a1a602dd 的 selectTip1/2 和 e8f7dc2d 的半场重建。只取开场在任教练实际带入的
// 风格和策略。主帅身份、阵型技能、属性、精修追加项与永久任命均不替换。
function selectedCoaches(item, original) {
  const coaches = structuredClone(original || []);
  const main = coaches.find(c => c.type === 1);
  const style = coaches.find(c => c.id === Number(item.skillCoachId))?.skills?.find(s => s.type === 2);
  if (!main || !style || !coaches.some(c => c.formationId === Number(item.formationId) && c.lv >= 10)) return null;
  main.skills = [...main.skills.filter(s => s.type !== 2), style];
  if (item.strategyId) {
    // 第四格与精修共用 breakSkill。无先天策略的主帅首项就是已选觉醒。
    const source = coaches.find(c => c.id === item.strategyId);
    const innate = id => COACH_DB[id]?.breakSkill?.[0]?.action;
    // 10614 和 10615 的第四格使用主帅的普通引擎槽。不可覆盖另一项普通阵型技。
    const plan = source?.skills?.find(directStrategy) || source?.breakSkill?.find(s => s.action === innate(source.id));
    if (!plan || (directStrategy(plan) && main.skills.some(s => s.type === 4 && !directStrategy(s)))) return null;
    main.skills = main.skills.filter(s => !directStrategy(s));
    main.breakSkill = main.breakSkill.filter(s => s.action !== innate(main.id) && s.action !== plan.action);
    if (directStrategy(plan)) main.skills.push(plan);
    else main.breakSkill.unshift(plan);
  }
  return coaches;
}

// 304099ba 中场会重复通知。只在本场副本上尝试一次，失败不留下半套阵型或改写常驻阵容。
async function applyAtHalf(userId, scene, args, st, base) {
  if (base.checkedPreset) return success({applied:false});
  const [p] = await db_get('players',{userId});
  const x = p && find(p, Number(p.presetChoices?.[scene]));
  if (!x) return success({applied:false});
  const rows = await db_get('members',{userId});
  const item = card(x,options(p,rows),p);
  if (!compatible(item,rows,base)) return success({applied:false});
  const fid = Number(x.formationId);
  if (getMS(userId)!==st || st._roster?.formationBase!==base || base.checkedPreset) return success({applied:false});
  const coaches = selectedCoaches(item,st._coaches);
  if (!coaches) return success({applied:false});
  const draft = { ...st, _coaches:coaches, _roster:structuredClone(st._roster), _matchTeams:structuredClone(st._matchTeams) };
  if (!changeMatchFormation(draft,{formationType:4,args,formationId:fid},
    formationUnlockState(fid,p.level,countMemberClubs(signed(rows))))) return success({applied:false});
  if (x.members) {
    const wire = getFormationById(fid).map((s,i)=>[x.members[i].memberId,formationXToCol(s.x),s.line,0,0].join('|')).join(',');
    if (!changePowerMembers(draft,args,wire,signed(rows),p.legendEquips)) return success({applied:false});
  }
  draft._roster.formationBase.checkedPreset = true;
  st._coaches = coaches;
  st._roster = draft._roster;
  st._matchTeams = draft._matchTeams;
  st.controlRate = draft.controlRate;
  return success({applied:true});
}

async function handle(action,params,userId,q) {
  const get = (name,index) => pickOne(q,params,name,index);
  const [p = {}] = await db_get('players',{userId});
  const rows = await db_get('members',{userId});
  const sets = options(p,rows);
  const cards = list => list.map(x=>card(x,sets,p));
  const list = presets(p);
  if (action === 'formation@getPreFormationList') return success({preFormationList:cards(list)});
  if (action === 'formation@getPreformationInfo') {
    const step=Number(get('step',0)), current=find(p,Number(get('order',1))) || {};
    if (![1,2,3].includes(step)) return refused();
    if (step===1) delete getMS(userId).presetDraft;
    const key=step===3?'formationId':'coachId';
    const selected=Number(step===1?current.skillCoachId:step===2?current.skill4CoachId ?? current.strategyId:current.formationId);
    const items=sets[step-1];
    // 未任命的老档保留原阵型供查看，不产生新学习资格。
    if (step===3 && !items.length && FORMATION_INFOS[selected]) {
      const pic=FORMATION_INFOS[selected].structure;
      items.push({formationId:selected,name:pic,pic,structure:pic,learn:false,quality:1,intro:'请先任命对应阵型的教练。'});
    }
    const chosen=items.find(v=>v[key]===selected && v.learn) || items.find(v=>v[key]===selected);
    return success({[step===3?'formations':'skills']:items.map(v=>({...v,choose:v===chosen?1:false}))});
  }
  const choices = {...p.presetChoices};
  if (action==='formation@updatePreformation' || action==='formation@deletPreformation') {
    const save=action==='formation@updatePreformation';
    const order=Number(get('order',save?1:0));
    if (![1,2,3].includes(order)) return refused();
    const next=list.filter(t=>Number(t.order)!==order);
    if (save) {
      const formationId=Number(get('formationId',0));
      if (!FORMATION_INFOS[formationId]) return refused();
      const skillCoachId=Number(get('skillCoachId',2))||0, skill4CoachId=Number(get('skill4CoachId',3))||0;
      const members=slots(p,{order,formationId},userId);
      if (members) {
        const valid = new Set(signed(rows).map(m => String(m.memberId)));
        const ids = new Set(members.map(m => String(m?.memberId)));
        if (members.length !== 11 || ids.size !== 11 || [...ids].some(id => !valid.has(id))) return refused();
      }
      next.push({order,formationId,skillCoachId,skill4CoachId,strategyId:skill4CoachId,updateTime:Date.now(),...(members?{members}:{})});
      next.sort((a,b)=>a.order-b.order);
    }
    for (const s of Object.keys(choices)) if (choices[s]===order) delete choices[s];
    await db_update('players',{userId},{preFormations:next,presetChoices:choices});
    delete getMS(userId).presetDraft;
    return success({preFormationList:cards(next)});
  }
  const scene=Number(get('scene',action==='formation@getTactics'?0:1));
  const tactics=cards(list).map(x=>({...x,choose:choices[scene]===x.order,
    canChangeHalfTurn:[1,2,3,30].includes(scene) && compatible(x,rows,null,Array.isArray(p.formationMembers)?p.formationMembers:null)}));
  if (action==='formation@getTactics') return success({tactics,tacticList:tactics.map(x=>x.order)});
  const order=Number(get('order',0) ?? q.tacticsId);
  const item=tactics.find(x=>x.order===order);
  if (!item) return refused();
  if (action==='formation@chooseTactics') {
    if (!item.canChangeHalfTurn) return refused();
    choices[scene]=order;
  } else if (action==='formation@deleteTactics' && choices[scene]===order) {
    delete choices[scene];
  } else return refused();
  await db_update('players',{userId},{presetChoices:choices});
  return success({});
}
module.exports={handle,scope,slots,saveByPosition,saveRoster,applyAtHalf};
