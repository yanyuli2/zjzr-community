-- fix131 本地交流版，配合本机服务使用。
local BASE_URL = "http://127.0.0.1:21080/game-mock"

function destoryGlobal(obj)
    if obj then
        if obj.destory then obj:destory() end
        if obj.onExit then obj:onExit() end
        if obj.close then obj:close() end
        obj = nil
    end
end

function loadGlobal()
    require("Core/Math")
    require("Core/utf8")
    require("Core/Table")
    require("Functions/Types")
    require("Functions/VisibleRect")
    require("Functions/Helper")

    Events = require("Datas/Events")
    actions = require("Datas/Actions")
    Sounds = require("Datas/Sounds")
    Color = require("Datas/Color")
    layers = require("Datas/Layers")
    widget = require("Datas/Widget")
    frames = require("Datas/Frames")
    Scenes = require("Datas/Scenes")
    Interfaces = require("Datas/Interfaces")
    DropItem = require("Datas/DropItems")

    require("Datas/FunctionsOpen")
    require("Datas/Constants")

    tween = require("Functions/Tween").new()
    log = require("Functions/Log")
    device = require("Functions/Device")
    scheduler = require("Functions/Scheduler")
    transition = require("Functions/Transition")
    http = require("Functions/Http")
    channelMgr = require("Channel/ChannelManager").new()
    config = require("Game/Config").new()
    langMgr = require("Manager/LanguageManager").new()

    -- 阵型技能显示补丁：客户端语言表只有 formation.effect.<单项属性>（def/pass/...），
    -- 没有「全属性」。服务端 formationEffect 统一发 "all=5"，这里给语言表补一条
    -- formation.effect.all = "%s:全属性+%s"，备战页就会显示「4-3-2-1:全属性+5」。
    if langMgr and langMgr.get and not langMgr.__formationAllPatched then
        langMgr.__formationAllPatched = true
        local origLangGet = langMgr.get
        langMgr.get = function (self, key, ...)
            -- 无风格的旧教练仍可提高上限，觉醒以实际候选为准。
            if key == "coach.style.0" then return "待核" end
            if key == "coach.advance.maxLvinfo2" then return "有可选打法时可进行觉醒" end
            if key == "coach.advance.maxLvinfo1" then return "有可选阵型效果时可进行觉醒" end
            if key == "formation.effect.all" then
                local args = { ... }
                return string.format("%s:全属性+%s", tostring(args[1] or ""), tostring(args[2] or ""))
            end
            return origLangGet(self, key, ...)
        end
        print("[PATCH] formation.effect.all 已注入")
    end

    require("Datas/Match")

    Nodes = require("Datas/Nodes")
    emgr = require("Manager/EventManager").new()

    destoryGlobal(rmgr)
    rmgr = require("Manager/ResourceManager").new()
    smgr = require("Manager/SceneManager").new("Scenes")

    destoryGlobal(cmgr)
    cmgr = require("Manager/ConnectManager").new("cmgr")

    destoryGlobal(kfcmgr)
    kfcmgr = require("Manager/ConnectManager").new("kfcmgr")
    lmgr = require("Manager/LayoutManager").new()
    gmgr = require("Manager/GameManager").new()

    destoryGlobal(amgr)
    amgr = require("Manager/AudioManager").new()
    statMgr = require("Manager/StatisticsManager").new()

    -- 声音修复：AudioManager.ctor 在登录前创建时 playerId 为空，默认音量是 0；
    -- 如果玩家从没打开过设置滑条，audio_volume_<id> 就没有键，之后会一直静音。
    -- 登录拿到 playerId 后补一次：没有键就写 0.5；旧版本存成 0 的也修一次（audio_fix_v1）。
    pcall(function ()
        local fixed = false
        local function ensureAudioVolume()
            if fixed then return end
            local pid = gmgr and gmgr.user and tonumber(gmgr.user.playerId)
            if not pid or pid == 0 then return end
            local ud = cc.UserDefault:getInstance()
            local mkey = string.format("audio_volume_%s", pid)
            local ekey = string.format("effect_volume_%s", pid)
            local mv = ud:getFloatForKey(mkey, -1)
            local ev = ud:getFloatForKey(ekey, -1)
            if not ud:getBoolForKey("audio_fix_v1", false) then
                if mv <= 0 then mv = 0.5; ud:setFloatForKey(mkey, mv) end
                if ev <= 0 then ev = 0.5; ud:setFloatForKey(ekey, ev) end
                ud:setBoolForKey("audio_fix_v1", true)
            end
            if mv < 0 then mv = 0.5 end
            if ev < 0 then ev = 0.5 end
            AudioEngine.setMusicVolume(mv)
            AudioEngine.setEffectsVolume(ev)
            fixed = true
            log:info("[AudioFix] playerId=" .. tostring(pid) .. " music=" .. tostring(mv) .. " effect=" .. tostring(ev))
        end
        ensureAudioVolume()
        cc.Director:getInstance():getScheduler():scheduleScriptFunc(ensureAudioVolume, 1, false)
    end)

    -- 新手教程 t5 过渡修复（2026-10-30 实测）：
    -- t4_1 的 C罗对话发生在「最佳阵容（Photo）」面板里；对话结束后引导进入 t5，
    -- 把手指指向底部「比赛/副本」。Photo 全屏层盖住底部栏，触摸到不了 btn_match，
    -- 遮罩又只留了 btn_match 的洞，左上角返回键也被吞 → 教程软锁。
    -- 在 UserGuide 加载（下一行）之前覆盖全局 Guide_3：GuideLine 里的 t4_1
    -- 指向的是 `action = Guide_3` 这个全局函数，模块加载时会取到我们这版；
    -- 对话结束 Guide_Over() 后 guidJump 回 MainHome，t5 就能从主界面点「比赛」。
    -- 只影响 t4_1（原 Guide_3 只被这一处使用）；失败时保持原逻辑。
    pcall(function ()
        if _G.__t5PhotoFixInstalled then return end
        _G.__t5PhotoFixInstalled = true
        -- 先把 CustomFunc / CustomFunc_A 加载进来（它们会定义 Guide_3），
        -- 再覆盖全局 Guide_3；随后 UserGuide 加载 GuideLine 时 require 命中缓存，
        -- 不会再定义一遍，GuideLine.t4_1.action 就会取到我们这版。
        pcall(function () require("Game.Guide.CustomFunc_A") end)
        pcall(function () require("Game.Guide.CustomFunc") end)
        _G.Guide_3 = function ()
            Guide_hidePointer()
            Guide_hideMask()
            Guide_ShowMsg(709, 420, 223, 420, "guide.npc.cronaldo", "#000000", "bust_npcCRONALDO", {
                "guide.msg.cronaldo.guideCustomFunc0",
                "guide.msg.cronaldo.guideCustomFunc2"
            }, function ()
                Guide_Over()
                pcall(function ()
                    emgr:dispatchEvent(Events.guidJump, Interfaces.MainHome)
                    print("[PATCH] tutorial t5: back to MainHome after C罗 dialog")
                end)
            end)
        end
        print("[PATCH] Guide_3 overridden before UserGuide load")
    end)

    guide = require("Game/Guide/UserGuide").new()

    -- MatchScene 可能在本 hook 安装前就被场景管理器 require 了；这里主动 require 并打补丁，
    -- 教程 t6 的全场模式跳过战报层（否则 3D/射门 UI 被战术板盖住，btn_opt_left 取不到坐标）。
    pcall(function ()
        -- 场景管理器用的是点号路径：scenesRoot .. "." .. "Match" .. ".MatchScene"
        local MS = require("Scenes.Match.MatchScene")
        if MS then patchMatchScene(MS) end
    end)

    -- t4_1 动作是 GuideLine 加载时捕获的函数值，改全局 Guide_3 已经来不及；
    -- 这里在实例层包一层 doAction：当 t4_1 的 C罗对话开始时，延迟 6 秒
    -- （足够点完两段对话）后 guidJump 回 MainHome，让 t5 从主界面点「比赛」。
    pcall(function ()
        if not guide or not guide.doAction or guide.__t5JumpHooked then return end
        guide.__t5JumpHooked = true
        -- 3e8ba6d3:1179–1208 原提示固定指向 17,2。首发 4222 只有 12,2 和 22,2。
        -- 在原对话回调中同时改遮罩和点击目标，仍由原生替补事件核对 6220001。
        local oldChange23 = Guid_ChangeThePosition23
        local function played23()
            if guide.curGuideId ~= "t19" or not guide.__starting23 then return false end
            if tonumber(gmgr:getInterfaceInfoByKey(Interfaces.Prepare, "powerId")) ~= 2 or
               tonumber(gmgr:getInterfaceInfoByKey(Interfaces.Prepare, "armyId")) ~= 2003 then return false end
            -- 手动阵容已满足目标，t20、t21 无可选的同一人。仅上报一次到达 t22。
            guide:nextGuide(false)
            if guide.curGuideId == "t20" then guide:nextGuide(false) end
            if guide.curGuideId == "t21" then Guide_Over() end
            return true
        end
        if oldChange23 then
            Guid_ChangeThePosition23 = function ()
                if played23() then return end
                local key = guide.curGuideId == "t19" and guide.__position23
                if not key then return oldChange23() end
                local x, y, w, h = Guide_getPositionByName(key)
                Guide_ShowMask(x, y, w, h)
                Guide_showPointer(x, y)
                Guide_bindButtonDown(key, Guide_nextWithcloseMaskAndPointer)
            end
        end
        local origDoAction = guide.doAction
        guide.doAction = function (self, action)
            local id = self.curGuideId
            if id == "t19" and played23() then return end
            -- 前三关由原包出射门对决。t6 推射、t9 抽射、t17 主动技均等 showKeeper。
            -- 合影再次打开时先看真实签约任务。只有已经到账的盖章项才继续，
            -- 否则保留 Guid_getGoal 的原生领取流程。Guide_Over 可能同步进入下一步。
            if id == "t7_2" and self.__photoClaimed then
                self.__photoClaimed = nil
                Guide_hidePointer()
                Guide_hideMask()
                Guide_Over()
                if self.curGuideId == "t7_3" then Guide_Over() end
                return
            end
            -- t7_3 是「点击前往」提示对话框；本机 Photo 任务已盖章/领完，提示关掉后
            -- 引导停在 t7_3 不前进。直接推进 t8（Prepare 1-2）。
            if id == "t7_3" and not self.__t73Skipped then
                self.__t73Skipped = true
                print("[PATCH] t7_3: skip dialog, advance to t8")
                pcall(function ()
                    Guide_hidePointer()
                    Guide_hideMask()
                    Guide_Over()
                end)
                return
            end
            -- t15_1/t15_3 都是回 Photo 领目标奖励。40001 在 t3 或 t7_2 已领。
            if (id == "t15_1" or id == "t15_3") and not self.__t153Skipped then
                self.__t153Skipped = true
                print("[PATCH] " .. id .. ": skip Photo goal, advance to t16")
                pcall(function ()
                    Guide_hidePointer()
                    Guide_hideMask()
                    Guide_Over()
                    if id == "t15_1" then Guide_Over() end
                end)
                return
            end
            -- 仅旧服或射手技能缺失时兜底，正常走 Guide_useSkill3_2。
            if id == "t17" and not self.__skillPanelReady then
                pcall(function ()
                    Guide_hidePointer()
                    Guide_hideMask()
                    Guide_Over()
                end)
                return
            end
            origDoAction(self, action)
            if id == "t4_1" then
                local h
                h = scheduler.scheduleGlobal(function ()
                    scheduler.unscheduleGlobal(h)
                    pcall(function ()
                        emgr:dispatchEvent(Events.guidJump, Interfaces.MainHome)
                        print("[PATCH] tutorial t4_1 -> MainHome (delayed)")
                    end)
                end, 6)
                print("[PATCH] tutorial t4_1 detected, jump home in 6s")
            end
        end
    end)

    -- t23_3 联赛报名。bafd5e00 选完赞助才进入联赛页；旧补丁自动以默认名再报一次会重置合同。
    -- 290483d1、e155c7ed 均用 ApplicationForm，add6c3d6 在报名成功且看完报纸后才发完成事件。
    emgr:addEventListener(Events.changeInterface, function (name)
        if name ~= "LeagueMatch" or not guide or guide.curGuideId ~= "t23_3" then return end
        local scene = smgr:getCurrentScene()
        if guide.__leagueFormScene == scene then return end
        guide.__leagueFormScene = scene
        cmgr:send(function (resp)
            if not guide or guide.curGuideId ~= "t23_3" or scene ~= smgr:getCurrentScene() then return end
            guide.__leagueFormScene = nil
            if not resp or tonumber(resp.state) ~= 1 or not resp.data then return end
            if tonumber(resp.data.applied) == 1 then
                emgr:dispatchEvent(Events.finishLeagueApply)
            else
                require("Scenes/CommonLayers/ApplicationForm").new()
            end
        end, actions.getApplyInfo)
    end)

    destoryGlobal(tmgr)
    tmgr = require("Manager/TimerManager").new()
    chatMgr = require("Manager/ChatManager").new()
    editorMgr = require("Game/Manager/EditorManager").new()

    -- 编辑器存档目录未初始化时，队徽仍可从 APK 内置资源加载。
    local originalGetBadge = editorMgr.getBadge
    function editorMgr:getBadge(token)
        if token and not self:getDataPath() and tostring(token):match("^[%w_-]+$") then
            local path = string.format("%s/icon_julebu_%s.png", self:getBadgeDirName(), token)
            if cc.FileUtils:getInstance():isFileExist(path) then
                return path
            end
        end
        return originalGetBadge(self, token)
    end

    -- 球员图鉴：显示**全部可见模板**（2026-11-01 用户口径）。
    -- 原版 EditorManager.getMembersByQuality（6104ad8e:658-668，字节码已核对）只列
    --   quality==q and hide==false and (memberId 以 "6" 或 "1" 开头)
    -- 6712 条模板里只剩 255 条「基准卡」；2~5/7/8 前缀的同名品质/赛季变体全被滤掉。
    -- 这里保持同一份静态表与 getMember 的覆盖逻辑，只去掉 id 前缀条件 → 4291 条可见模板
    -- （Q1 184 / Q2 244 / Q3 336 / Q4 260 / Q5 536 / Q6 2731，同名变体会各占一张）。
    pcall(function ()
        local EM = require("Game/Manager/EditorManager")
        if type(EM) ~= "table" or EM.__galleryAllPatched then return end
        EM.__galleryAllPatched = true
        EM.getMembersByQuality = function (self, quality)
            local out = {}
            local data
            if self.getBustDirName and self:getBustDirName() == "bust_2" then
                local ok, d = pcall(require, "Datas/Member_2")
                data = ok and d or require("Datas/Member")
            else
                data = require("Datas/Member")
            end
            for id, m in pairs(data) do
                if m.quality == quality and m.hide == false then
                    local ok, mm = pcall(self.getMember, self, id)
                    if ok and mm then table.insert(out, mm) end
                end
            end
            table.sort(out, function (a, b)
                return tonumber(a and a.id or 0) < tonumber(b and b.id or 0)
            end)
            return out
        end
        print("[PATCH] gallery: 图鉴改为全部可见模板（4291）")
    end)

    -- UnionsManager 单例初始化（2026-10-28 补）
    -- 原版在 GameController.enterGame（decompiled_1apk/hash/dbc82684…:54）里调用
    --   require("Game/Manager/UnionsManager").init()
    -- 而 3.apk 换掉了登录入口，这句永远不执行 → 公会「概况」页/成员列表回调里
    --   UnionsManager.setAgentPresident() 索引未初始化的 upvalue，报
    --   attempt to index upvalue (a nil value)（Game/Manager/UnionsManager.lua:14）。
    -- init() 只是 new 一个空 manager，无依赖，放在这里最安全。
    pcall(function ()
        require("Game/Manager/UnionsManager").init()
    end)

    -- 天梯赛 PVP 用本地引擎模拟（见 enablePvpLocalEngine）
    local okPvpPatch, errPvpPatch = pcall(enablePvpLocalEngine)
    print("[PATCH] pvpLocal init ok=" .. tostring(okPvpPatch) .. " err=" .. tostring(errPvpPatch))

    if guide then
        guide.guideData = {}
        guide.finishTaskId = {}
        guide.curGuideId = "No_Guide"
        guide.preGuideId = "No_Guide"
    end

    -- 渠道登录会去连官方中控，统一关掉
    if config and config.data then
        config.data.loginChannel = false
        config.data.serverList = { "cloud:local:8080" }
        config.data.testServerUrl = "cloud:local:8080"
    end

    -- 功能解锁：3apk_LoginTestLayer:312–380 在 updateUser 后预开了数字键。
    -- 按真实 smallFunc 查开放条件。底栏四个模块仍由 openModules 控制。
    local function offlineFunction(self, id)
        local user = self and self.user
        if not user then return end
        for _, group in pairs(user.bigFunc or {}) do
            for _, entry in pairs(group.smallFunc or {}) do
                if tonumber(entry.id) == id then return entry end
            end
        end
        return user.openFunctions and user.openFunctions[id]
    end
    rawset(gmgr, "checkFunctionOpen", function (self, id)
        local u = self and self.user
        id = tonumber(id) or id
        if id == 51 and u and tonumber(u.level) then return tonumber(u.level) >= 141, false end
        local f = offlineFunction(self, id)
        if f and f.isOpen ~= nil then
            local lv = tonumber(f.lv or f.openLv)
            local opened = f.isOpen == true or f.isOpen == 1
            if lv and lv > 1 and tonumber(u.level) then opened = tonumber(u.level) >= lv end
            return opened, f.new or false
        end
        return true, false
    end)

    -- 功能开放查询兜底（2026-10-28 补）
    -- 原版 GameController:getFunctionOpenLimit（decompiled_1apk/hash/dbc82684…:740）在
    -- user.openFunctions[id] 不存在时**只返回 2 个值**（FuncOpenType.Unknow, ""），
    -- 而调用方按 3 个值接：副本关卡面板 InstancePower.lua:154-158
    --   slot14, slot15, slot16 = gmgr:getFunctionOpenLimit(31)
    --   slot17 = string.gsub(string.match(slot16, "%d+"), "开放", "")
    -- → string.match(nil) 抛错，整个面板 setup 中断（队徽/最佳战绩/无效技能全是 "?"、
    --   快攻x10 不可用）。这里恒返回 3 个值：FuncOpenType.LvOpen, lv, conditionIntro
    --   （conditionIntro 必须带数字，客户端会 string.match("%d+") 取出来比 VIP）
    rawset(gmgr, "getFunctionOpenLimit", function (self, id)
        local f = offlineFunction(self, tonumber(id) or id)
        if f and f.conditionIntro and f.conditionIntro ~= "" then
            local lv = tonumber(f.lv or f.openLv)
            if lv then return FuncOpenType.LvOpen, lv, f.conditionIntro end
            if f.condition then return FuncOpenType.ConditionOpen, f.condition, f.conditionIntro end
        end
        return 1, 1, "VIP0开放"
    end)

    -- 同上一类：GameController:getFunctionOpenConditionIntro（dbc82684:752）在 openFunctions 缺项时返回 nil，
    -- 副本关卡面板 d6456738:300 又直接 string.gsub(nil) → 强攻按钮那段也崩
    rawset(gmgr, "getFunctionOpenConditionIntro", function (self, id)
        local f = offlineFunction(self, tonumber(id) or id)
        if f and f.conditionIntro and f.conditionIntro ~= "" then return f.conditionIntro end
        return "VIP0开放"
    end)
    -- 4c7a0b39:31–174 的四组主菜单。dbc82684:712 只标记最近开放的一格。
    -- 按菜单本身的分组筛选，跳过没有等级的条件项，避免拿 nil 与数字排序。
    local mainTiles = { [10001] = {4, 1, 2, 49}, [10002] = {39, 5, 7, 8},
                        [10003] = {11, 6, 42, 12}, [10004] = {15, 14, 43, 16} }
    rawset(gmgr, "getWillOpenFunctionId", function (self, module)
        local best, need = 0, nil
        for _, id in ipairs(mainTiles[tonumber(module)] or {}) do
            local entry = offlineFunction(self, id)
            local lv = entry and tonumber(entry.lv or entry.openLv)
            if lv and (not need or lv < need) and not self:checkFunctionOpen(id) then
                best, need = id, lv
            end
        end
        return best
    end)

    -- 不再预填 openFunctions：预填的 isOpen=true 会盖住服务端的条件解锁
    -- （2026-11-01 问题4）。缺项由上面的 checkFunctionOpen 兜底放行。

    -- 团体挑战关卡面板的「挑战」按钮补绑（2026-10-28 补，3_fix38）
    -- 反编译 InstanceExtremeInfo（decompiled_1apk/hash/e3202e44…:97-198）里，按钮变量 slot6 是
    -- 反编译器丢失的局部变量 → 原版 `slot6:addTouchEventListener(onAttack)`（:172）加到了别的控件上，
    -- 可见的 Button_start 反而没有监听器（同屏「挑战详情」能点、挑战按钮点不动）。
    -- 这里包装 setupArmyInfo，在它跑完后显式给 Button_start 补一次 onAttack 监听（不改游戏模块本身）。
    pcall(function ()
        local cls = require("Scenes/Main/SubPanel/Unions/UnionsExtreme/UnionsExtremeInfo")
        print("[PATCH] extreme cls=", tostring(cls), "setup=", tostring(cls and cls.setupArmyInfo))
        if not cls or cls.__extremeBtnPatched then return end
        local oldSetup = cls.setupArmyInfo
        if type(oldSetup) ~= "function" then return end
        -- e3202e44:200–220、294–301。旧包只传目标关。保留原确认框，打开时记住原场进度，
        -- 避免点确定时误用已刷新的关卡。首次开启及无扩展字段时仍走原包。
        local function wrapConfirm(method, opening)
            local old = cls[method]
            if type(old) ~= "function" then return end
            cls[method] = function(self, button, event)
                local ref, armyId = self.__groupConfirm, self.armyId
                if not ref or event ~= ccui.TouchEventType.ended or
                    (opening and (not self._needRewardTips or self._otherArmyState ~= 1)) then
                    return old(self, button, event)
                end
                local tip = opening and "unions.extreme.reopenTip" or "unions.extreme.giveUp"
                local action = opening and actions.clubOpenGroupArmy or actions.clubGiveUpGroupArmy
                local reply = opening and self.openArmyGroupHandler or self.getGroupArmyInfo
                require("Scenes/CommonLayers/MessageDialog").create(langMgr:get(tip), function()
                    cmgr:send(handler(self, reply), action, armyId, ref)
                end)
            end
        end
        wrapConfirm("onOpenClick", true)
        wrapConfirm("onGiveup", false)
        cls.setupArmyInfo = function (self, data)
            self.__groupConfirm = data and data.challengeArmy and data.challengeArmy.confirm
            print("[PATCH] extreme setupArmy state=", tostring(data and data.state))
            oldSetup(self, data)
            -- e3202e44:132,175–180。实际累计净胜球保留在详情，仅限制进度条百分比。
            if data and data.process and data.maxProcess and data.process > data.maxProcess then
                local panel = lmgr:getChildByName(self._widget, "Panel_progress")
                lmgr:getChildByName(panel, "ProgressBar_extreme"):setPercent(100)
                lmgr:getChildByName(panel, "Label_progress"):setString("100%")
            end
            pcall(function ()
                local btn = lmgr:getChildByName(self._widget, "Button_start")
                print("[PATCH] extreme btn=", tostring(btn))
                if not btn then return end
                local st = data and data.state
                if st == 1 then
                    btn:addTouchEventListener(handler(self, self.onAttack))
                    print("[PATCH] extreme button bound")
                end
            end)
        end
        cls.__extremeBtnPatched = true
    end)

    -- 关掉战斗结算的加密通道：加密模式下客户端把整包塞进 action[2]，
    -- HTTP 桥接拿不到这段 payload，服务端只会收到空的 param1。
    -- 关掉后 submitData 走明文分支，三种模式各自带上自己的参数。
    pcall(function ()
        local ud = cc.UserDefault:getInstance()
        ud:setBoolForKey("useEncodeMode", false)
        ud:flush()
    end)


    setupHttpBridge()
end

-- 方案B（2026-10-31）：服务端事件里的球员 id → 客户端 id 空间换算。
-- 背景（反编译依据）：
--   · NetController.ctor 末尾 MatchEngine:createMath（MatchEngine_decompiled.lua:19-318）
--     把 matchData.data.attTeam/defTeam.member 的 id 就地重编为本场编号，原 id 挪进 memberId
--     （:44-49 攻方、:145-150 守方）；客户端 decodeTeamInfo 用的就是这份 member
--     （decompiled_2/915a64b9…:809-855，id = member.id、uid = member.memberId）。
--   · 事件球员是靠 id 对回场上对象的：createMatchPlayer 按 `eventPlayer.id == formation[side].id`
--     建人（915a64b9…:450-545），createMatchBall(ballOwner) → getPlayerById(ballOwner)
--     （915a64b9…:574-596），拿不到人直接 nil 索引崩（2026-10-29 PVP 就是这么崩的）。
-- 服务端发卡号，前端按本场编号建人。连续三场的编号起点可能不同。
function remapTutEventIds(nc, event)
    if type(event) ~= "table" then return end
    local ctrl = nc and nc.controller
    if not ctrl then return end
    -- 915a64b9:925 按横坐标重排 formation，不能再用它的下标对应服务端出场次序。
    -- 先收集旧入口的视图，再由创建本场时改写的原始名单覆盖。首帧无需等 playerList 建好。
    local byUid, byId = {}, {}
    local function key(value)
        return tonumber(value) or value
    end
    local function feed(p, uid)
        if type(p) ~= "table" or p.id == nil then return end
        byId[key(p.id)] = p.id
        if uid ~= nil then byUid[key(uid)] = p.id end
    end
    for _, p in pairs(ctrl.playerList or {}) do
        if type(p) == "table" then feed(p, p.uid) end
    end
    for _, side in pairs(ctrl.formation or {}) do
        if type(side) == "table" then
            for _, p in pairs(side) do
                if type(p) == "table" then feed(p, p.uid) end
            end
        end
    end
    local data = ctrl.matchData and ctrl.matchData.data or {}
    for _, side in ipairs({"attTeam", "defTeam"}) do
        local team = data[side]
        for _, p in pairs(team and team.member or {}) do
            if type(p) == "table" and p.memberId ~= nil and key(p.memberId) ~= key(p.id) then
                feed(p, p.memberId)
            end
        end
    end
    local mapped = 0
    local function conv(v)
        if v == nil then return nil end
        local k = key(v)
        local r = byUid[k] or byId[k]
        if r ~= nil and key(r) ~= k then mapped = mapped + 1 end
        return r or v
    end
    local function remapSide(arr)
        if type(arr) ~= "table" then return 0 end
        for _, p in ipairs(arr) do
            -- 已换算的回包重试时 id 是场内号，memberId 仍是原卡号。
            if type(p) == "table" then
                local id = byUid[key(p.memberId)] or byUid[key(p.id)] or byId[key(p.id)]
                if id ~= nil then p.id = id end
            end
        end
        return #arr
    end
    local idFields = {
        id = true, ballOwner = true, toPlayer = true, intercept = true,
        triggerPlayerId = true, changeDefId = true, changeResist = true,
        keeper = true, spotKickId = true, recoverPlayerId = true, targetPlayerId = true,
    }
    local function walk(node)
        if type(node) ~= "table" then return end
        for k, v in pairs(node) do
            if idFields[k] and (type(v) == "number" or type(v) == "string") then
                node[k] = conv(v)
            elseif k == "resists" and type(v) == "table" then
                for i = 1, #v do
                    if type(v[i]) == "number" or type(v[i]) == "string" then v[i] = conv(v[i]) end
                end
            elseif type(v) == "table" then
                walk(v)
            end
        end
    end
    local owner = event.ballOwner
    local nAtt = remapSide(event.attPlayers)
    local nDef = remapSide(event.defPlayers)
    walk(event)
    print("[TUTORIAL_IDS] frame " .. tostring(event.frameNum) .. " owner " .. tostring(tonumber(owner)) .. " to " .. tostring(tonumber(event.ballOwner)))
    print("[PATCH] remapTutEventIds num=" .. tostring(nAtt) .. "+" .. tostring(nDef)
        .. " nested=" .. tostring(mapped) .. " ballOwner=" .. tostring(event.ballOwner))
end

-- 把 http.createWithUrl 全部改写到私服：<base>?url=<原始 url>
function setupHttpBridge()
    local json = require("Core/json")
    local httpMod = http
    if not httpMod then return end

    local origCreate = httpMod.createWithUrl
    httpMod.createWithUrl = function (url, method, callback)
        if (url or ""):sub(1, #BASE_URL) == BASE_URL then
            return origCreate(url, method, callback)
        end
        local sep = "?"
        if string.find(url or "", "?", 1, true) then sep = "&" end
        return origCreate(BASE_URL .. sep .. "url=" .. (url or ""), method, callback)
    end

    -- 统一响应处理：decode + 回调 + 失败提示
    -- 对齐原版 ConnectManager.reponseHandler（decompiled_1apk/hash/85b9f674…:283-313）：
    --   state==1 → 调请求回调；state==3 → 比赛事件回调；state==0/2 → 只弹 data.msg，不调回调。
    -- 不这样做的后果（2026-10-28 实测）：失败响应也会进业务回调，handlerUpgrade 之类
    -- 不判 state 的回调会拿 nil data 继续跑、索引 nil 报错，界面上表现为「点了没反应」
    -- 或者动画收不了尾（弹「加载超时」）。原版行为是弹提示并丢弃这次请求的回调。
    local function finish(callback, raw, prepare23, requestName)
        local okDecode, decoded = pcall(json.decode, raw or "")
        local st = okDecode and type(decoded) == "table" and tonumber(decoded.state)
        -- 网络中断时服务器可能已经写入。没有有效回执就不调用成功回调，也不代玩家重发。
        if st ~= 0 and st ~= 1 and st ~= 2 and st ~= 3 then
            st = 0
            decoded = { state = 0, data = { msg = "未收到有效响应，请核对操作结果" } }
        end
        -- 货币/状态实时刷新（2026-10-31 问题4）：HTTP 桥没有下行 push，push@update
        -- 推不下来（相框领钻石后顶栏不刷新的根因）。服务端把刷新数据搭在普通响应的
        -- data.update 里带下来（task@doneTask / member@getShareReward 等），这里等价
        -- 消费原版 PushPlayer.handlerUpdate（0c37e6db:367-385）：
        --   updateUser + Events.updatePlayer + Events.showTip + levelup。
        if st == 1 and gmgr and gmgr.user and type(decoded.data) == "table" then
            local extra = decoded.data.update
            local big = decoded.data.bigFunc or (type(extra) == "table" and extra.bigFunc)
            if type(big) == "table" then gmgr.user.bigFunc = big end
        end
        if (st == 1 or st == 3) and type(decoded.data) == "table" and type(decoded.data.update) == "table" then
            local up = decoded.data.update
            print("[HTTP] DATA.UPDATE gold=" .. tostring(up.gold) .. " diam=" .. tostring(up.diam))
            if gmgr and gmgr.updateUser then
                pcall(function () gmgr:updateUser(up, true) end)
            end
            if emgr then
                pcall(function () emgr:dispatchEvent(Events.updatePlayer, true) end)
                pcall(function () emgr:dispatchEvent(Events.showTip) end)
                if up.playerLv and gmgr and gmgr.user and up.playerLv ~= gmgr.user.level then
                    pcall(function ()
                        emgr:dispatchEvent(Events.levelup, up.playerLv)
                        if channelMgr and channelMgr.levelup then
                            channelMgr:levelup({ level = up.playerLv })
                        end
                    end)
                end
            end
        end
        if st == 3 then
            -- 比赛事件帧：HTTP 桥没有 push，直接把 state=3 的响应喂给 PVP 的
            -- NetController:handlerMatchPush（PVE 仍走原回调，避免重复处理）。
            local nc = rawget(_G, "netCtrl")
            if nc and nc.handlerMatchPush and type(decoded.data) == "table" and decoded.data.event then
                -- 方案B：教程服务端回合的事件里球员 id 是 memberId 口径，先换算成
                -- createMath 重编后的场内号（见 remapTutEventIds 注释）再喂给比赛流程。
                if _G.__serverRounds then
                    local okRemap, errRemap = pcall(remapTutEventIds, nc, decoded.data.event)
                    if not okRemap then print("[PATCH] remapTutEventIds FAILED: " .. tostring(errRemap)) end
                end
                -- 调试：handlerMatchPush 内部（含 startRound 回调）一旦抛错，会被 pcall
                -- 吞掉，表现为整场卡死且日志无异常。这里把错误打出来（正式包可删）。
                print("[PVP_FRAME] before fn=" .. tostring(nc.frameNum) ..
                    " sendStart=" .. tostring(nc.isSendStartRound) ..
                    " ev=" .. tostring(decoded.data.event.frameNum))
                local okPush, errPush = pcall(function () nc:handlerMatchPush(decoded) end)
                if not okPush then
                    print("[PVP_DISPATCH_ERR] " .. tostring(errPush))
                    print("[PVP_DISPATCH_TRACE] " .. tostring(debug and debug.traceback and debug.traceback() or "no debug"))
                end
                print("[PVP_FRAME] after fn=" .. tostring(nc.frameNum) ..
                    " sendStart=" .. tostring(nc.isSendStartRound))
            end
            if _G.__matchPumpNote then _G.__matchPumpNote() end
            if callback then pcall(callback, decoded) end
            return
        end
        if st == 0 or st == 2 then
            -- 领奖失败不进原成功回调，但该请求先前持有的升级提示锁仍需释放。
            if requestName == "task@doneTask" and gmgr and gmgr.userUpgradeLock and gmgr.upgradeUnlock then
                pcall(gmgr.upgradeUnlock, gmgr)
            end
            local msg = nil
            if type(decoded.data) == "table" then msg = decoded.data.msg end
            print("[HTTP] STATE " .. tostring(st) .. " " .. tostring(msg or ""))
            -- 失败响应不跑业务回调，但要替回调把「等待遮罩」收掉，
            -- 否则遮罩没人关，3 秒后照样弹「加载超时」。
            if smgr and smgr.showModal then
                pcall(function () smgr:showModal(false) end)
            end
            if msg and smgr and smgr.showTip then
                pcall(function () smgr:showTip(tostring(msg)) end)
            end
            return
        end
        local data = decoded.data
        if guide and prepare23 ~= nil then
            guide.__position23, guide.__starting23 = nil, nil
            if prepare23 and st == 1 and type(data) == "table" and type(data.attTeam) == "table" then
                local best
                for _, p in ipairs(data.attTeam.members or {}) do
                    if tonumber(p.id) == 6220001 then guide.__starting23 = true end
                    local x = tonumber(p.x)
                    if tonumber(p.line) == 2 and x and x > 0 and tonumber(p.id) and tonumber(p.id) > 0 and
                       (not best or math.abs(x - 17) < math.abs(best - 17) or
                       (math.abs(x - 17) == math.abs(best - 17) and x < best)) then best = x end
                end
                if best then guide.__position23 = "Prepare_player_" .. best .. "_2" end
            end
        end
        if guide and type(data) == "table" and data.photoInfo and type(data.tasks) == "table" then
            guide.__photoClaimed = nil
            if guide.curGuideId == "t7_2" then
                for _, task in ipairs(data.tasks) do
                    if tonumber(task.taskId) == 40001 and tonumber(task.status) == 2 then
                        guide.__photoClaimed = true
                        break
                    end
                end
            end
        end
        if callback then
            local okCall, err = pcall(callback, decoded)
            if not okCall then
                print("[HTTP] CALLBACK ERROR " .. tostring(err))
            end
        end
    end

    -- cmgr.send(cb, actionTable, ...) → GET <base>?action=..&userId=..&paramN=..
    local function makeSender(conn)
        return function (self, callback, action, ...)
            if type(action) ~= "table" then return 0 end
            -- 本地引擎 PVP：结算统计用客户端自己算的 MatchEngine:statistics()。
            -- 服务端没有人机比赛的逐帧数据，回 {stat:{}} 会让 MatchResultLayer
            -- 的 getTeamRecordInfo 拿 nil 做算术（attempt to perform arithmetic on a nil value）。
            if action[1] == "match@getMatchStat" and _G.__pvpLocalEngine then
                local stats = nil
                pcall(function () stats = MatchEngine and MatchEngine:statistics() end)
                if stats then
                    -- MatchStatistics 里面混着 userdata/cdata，直接 json.encode 会失败
                    -- （实测 pcall 失败后 fallback 到 HTTP，结算面板照旧 nil 算术崩）。
                    -- 只挑结果面板真正读的数字字段拼一份纯数据。
                    local function num(v) return tonumber(v) or 0 end
                    -- hostGradeInfo/guestGradeInfo 是 MatchStatistics:getMatchScoreInfo 生成的
                    -- 纯数据（uid/name/quality/area/score/goal），可以安全 JSON 化；
                    -- 结算面板的「技术评分」页就是遍历这个表画球员评分条。
                    local function gradeList(g)
                        local out = {}
                        if type(g) ~= "table" then return out end
                        for _, e in ipairs(g) do
                            if type(e) == "table" then
                                out[#out + 1] = {
                                    uid = e.uid, name = e.name, quality = e.quality,
                                    area = e.area, score = e.score, goal = e.goal,
                                    state = e.state or "normal", time = e.time or "",
                                }
                            end
                        end
                        return out
                    end
                    local statsData = {
                        hostAttTurn = num(stats.hostAttTurn), guestAttTurn = num(stats.guestAttTurn),
                        hostShootNum = num(stats.hostShootNum), guestShootNum = num(stats.guestShootNum),
                        hostShootTargetNum = num(stats.hostShootTargetNum), guestShootTargetNum = num(stats.guestShootTargetNum),
                        hostInterceptNum = num(stats.hostInterceptNum), guestInterceptNum = num(stats.guestInterceptNum),
                        hostScore = num(stats.hostScore), guestScore = num(stats.guestScore),
                        hostSpotScore = num(stats.hostSpotScore), guestSpotScore = num(stats.guestSpotScore),
                        hostGradeInfo = gradeList(stats.hostGradeInfo),
                        guestGradeInfo = gradeList(stats.guestGradeInfo),
                        hostMatchScoreInfo = tostring(stats.hostMatchScoreInfo or ""),
                        guestMatchScoreInfo = tostring(stats.guestMatchScoreInfo or ""),
                        memberScore = {},
                    }
                    local okEnc, enc = pcall(json.encode, { state = 1, data = statsData })
                    if okEnc and enc then
                        print("[PVP] 结算统计用本地 MatchEngine（纯数字版）")
                        finish(callback, enc)
                        return 1
                    end
                end
            end
            local uid = "1"
            if gmgr and gmgr.user and gmgr.user.userId then
                uid = tostring(gmgr.user.userId)
            end
            local url = BASE_URL .. "?action=" .. action[1] .. "&userId=" .. uid
            if action[1] == "member@getPhoto" then url = url .. "&photoStamp=1" end
            -- 本服原包会传两次对手编号，第三位是排名。独立声明，避免把第一名当成绑定标志。
            if action[1] == "arena@fight" or action[1] == "kfArena@fight" or action[1] == "club@chellenge" then
                url = url .. "&bindMatchId=1"
            end
            local args = { ... }
            -- 10cec43f 签到模板无实参，充值领奖只传档号，必须先补模板中的固定活动号。
            if (action[1] == "activity@getInfo" or action[1] == "activity@getReward" or
                action[1] == "activity@buy") and type(action[2]) == "string" then
                local fixed = action[2]:match("^activityId=(%d+)")
                if fixed then table.insert(args, 1, fixed) end
            end
            if action[1] == "match@enterMatch" and _G.__ladderResume119 == args[2] and args[2] then
                url = url .. "&resumeOnly=1"
            end
            -- 441ec2bc:426、526、530。只对原包的三个开场参数形态声明支持场次校验。
            if (action[1] == "activityPower@enterArmy" or action[1] == "club@enterGroupArmy") and #args == 1 then
                args[2] = 1
            elseif action[1] == "club@enterArmy" and #args == 2 then
                args[3] = 1
            end
            for i = 1, #args do
                url = url .. "&param" .. i .. "=" .. tostring(args[i] or "")
            end
            print("[CMGR_SEND] " .. tostring(action[1]))
            conn:__httpGet(url, function (ok, resp)
                if not ok then
                    finish(callback, nil, nil, action[1])
                    return
                end
                local body = nil
                pcall(function () body = resp:getResponseString() end)
                if not body and resp.response then
                    pcall(function () body = resp.response:getResponseString() end)
                end
                local prepare23
                if action[1] == "formation@getFormation" then
                    prepare23 = tonumber(args[1]) == 1 and tostring(args[3]) == "2;2003"
                end
                finish(callback, body, prepare23, action[1])
            end)
            return 1
        end
    end

    local function httpGet(self, url, callback)
        httpMod.createWithUrl(url, "GET", function (resp)
            callback(resp ~= nil, resp)
        end)
    end

    local function bind(conn)
        if not conn then return end
        local sender = makeSender(conn)
        conn.__httpGet = httpGet
        conn.send = sender
        if conn.sendWithoutModal then
            conn.sendWithoutModal = sender
        end
    end

    bind(cmgr)
    bind(kfcmgr)
    startPvpPoll()
    startMatchPump()
end

-- 天梯赛等待面板轮询：HTTP 桥没有下行 push，PVPMatch 只认 gmgr.user.currPvpRival。
-- 每 2 秒问一次服务端 pvp@getRival；拿到对手就写进 currPvpRival，等待面板会自动进场。
function startPvpPoll()
    if _G.__pvpPollStarted then return end
    _G.__pvpPollStarted = true
    local json = require("Core/json")
    local scheduler = cc.Director:getInstance():getScheduler()
    local busy = false

    scheduler:scheduleScriptFunc(function ()
        if busy then return end
        if not (gmgr and gmgr.user and gmgr.user.userId) then return end
        if gmgr.user.pvpState ~= 1 then return end
        if gmgr.user.currPvpRival then return end
        busy = true
        local url = BASE_URL .. "?action=pvp@getRival&userId=" .. tostring(gmgr.user.userId)
        http.createWithUrl(url, "GET", function (resp)
            busy = false
            if not resp then return end
            local body = nil
            pcall(function () body = resp:getResponseString() end)
            if not body and resp.response then
                pcall(function () body = resp.response:getResponseString() end)
            end
            if not body then return end
            local ok, d = pcall(function () return json.decode(body) end)
            if not ok or type(d) ~= "table" then return end
            local info = d.data and d.data.info
            if info then
                gmgr.user.currPvpRival = info
                print("[PVP_POLL] rival=" .. tostring(info.name) .. " matchId=" .. tostring(info.matchId))
            end
        end)
    end, 2.0, false)
end

-- 比赛事件泵（2026-10-29，PVP 打通的关键一步）
-- 原版 PVP 是「服务端 push 驱动」：客户端发 startRound 后不会主动要下一帧，
-- 之后每一帧都由 KFC socket push 过来（PVE 才有本地 MatchEngine 自己算）。
-- 我们的 HTTP 桥没有下行通道 → startRound 之后客户端就一直等，整场卡住。
-- 这里补一个拉取泵：PVP 比赛场景里，每隔约 3 秒用 doUpdate 把下一帧拉下来。
-- 暂停条件：① 操作面板（duelLayer）在等玩家选 ② 回合播报层还开着 ③ 上一帧刚回来。
function startMatchPump()
    if _G.__matchPumpStarted then return end
    _G.__matchPumpStarted = true
    local tick = 0
    local lastSendTick = -99
    local lastEventTick = -99
    local pending = false
    -- 收到 state=3 事件时由 finish() 调用：重置节奏，避免和玩家自己的 doUpdate 撞车
    _G.__matchPumpNote = function ()
        lastEventTick = tick
        pending = false
    end
    local scheduler = cc.Director:getInstance():getScheduler()
    scheduler:scheduleScriptFunc(function ()
        tick = tick + 1
        -- 本地引擎模式：比赛由客户端自己模拟，不需要拉帧
        if _G.__pvpLocalEngine then return end
        local nc = rawget(_G, "netCtrl")
        if not nc or not nc.controller or not nc.controller.scene then return end
        local scene = nc.controller.scene
        if scene.matchType ~= Match_type.pvp then return end
        -- 必须等第一帧 startRound 真正被处理过（handlerStartRound 会把它置 false）。
        -- 否则会在场景还没初始化完时抢先发 doUpdate，服务端 matchTurns 还是 nil，
        -- 客户端 initMatchRound 直接 pairs(nil) 崩（实测 02:47:41 那次）。
        if nc.isSendStartRound ~= false then return end
        -- 上一帧还没回来：等最多 8 秒，避免请求堆积
        if pending and (tick - lastSendTick) < 8 then return end
        -- 操作面板/任意球选择在等玩家：让玩家操作自己发 doUpdate
        if scene.duelLayer then return end
        -- 回合播报/半场面板开着：这一帧还没开始
        local rl = scene.reportLayer
        if rl and rl.isVisible and rl:isVisible() then return end
        if (tick - lastEventTick) < 3 then return end
        if (tick - lastSendTick) < 3 then return end
        pending = true
        lastSendTick = tick
        print("[PVP_PUMP] pull next frame")
        local ok, err = pcall(function () nc:sendDoUpdate(0) end)
        if not ok then print("[PVP_PUMP_ERR] " .. tostring(err)) end
    end, 1.0, false)
end

-- 天梯赛 PVP 改走本地引擎（2026-10-29）
-- 原版 PVP 是「服务端实时对战」：客户端只发 startRound/doUpdate，等 KFC push 回事件。
-- 我们的 HTTP 桥没有下行 push；要复刻服务端 PVP 事件流，必须精确还原客户端
-- MatchEngine 的事件语义（实测：回合边界、kickOffSide 索引、技能触发都对不上，
-- 客户端会在一次传球后就 showNextAttack 提前结束回合）。
-- 人机 PVP 的对手本来就是机器人 → 直接让客户端用 PVE 同款本地引擎模拟整场：
--   1) ctor 里临时把 formationType 伪装成 rank，让原逻辑建 MatchEngine、用 cmgr、注册 push；
--   2) sendData 的 StartRound/DoUpdate 改成调用本地引擎（和 PVE 分支同一套逻辑）。
-- 场景/UI/结算仍是 PVP（matchType=pvp），比赛过程不再依赖服务端事件。
--
-- 注意：这套包的 require 每次都会重新执行模块文件（不缓存），所以不能在启动时
-- 直接把类补丁打在 require 返回的旧表上（实测 3_fix48 完全没生效）。
-- 这里改成 hook 全局 require：NetController 每次被加载时立刻补丁，保证
-- MatchController 里 `require(...).new(controller)` 拿到的就是补丁后的类。
function patchNetController(NC)
    if type(NC) ~= "table" or NC.__pvpLocalPatched then return end
    NC.__pvpLocalPatched = true

    local origCtor = NC.ctor
    NC.ctor = function (self, controller)
        local scene = controller and controller.scene
        if scene and scene.formationType == Formation_type.pvp then
            local realType = scene.formationType
            scene.formationType = Formation_type.rank
            local ok, err = pcall(origCtor, self, controller)
            scene.formationType = realType
            if not ok then print("[PATCH] PVP 本地引擎 ctor 失败: " .. tostring(err)) end
            -- createMath 会把 data.attTeam/defTeam.member 的 id 重新编号成 1..22，
            -- 但客户端 decodeTeamInfo 用的是 JSON 解码出来的另一份 data.teamData.attTeam.member
            -- （JSON 没有共享引用），两份 id 就会对不上 → createMatchPlayer 一个球员都建不出来
            -- → setKickBall 取 ballOwner 得 nil（实测 id=10 找不到）。这里按顺序把新 id 同步过去。
            local data = controller.matchData and controller.matchData.data
            if data and data.teamData then
                for _, side in ipairs({ "attTeam", "defTeam" }) do
                    local src = data[side] and data[side].member
                    local dst = data.teamData[side] and data.teamData[side].member
                    if src and dst then
                        for i = 1, math.min(#src, #dst) do
                            if dst[i] and src[i] then
                                dst[i].id = src[i].id
                                dst[i].memberId = src[i].memberId
                            end
                        end
                    end
                end
                print("[PATCH] PVP teamData id 已同步 att=" ..
                    tostring(data.teamData.attTeam and #(data.teamData.attTeam.member or {})) ..
                    " def=" .. tostring(data.teamData.defTeam and #(data.teamData.defTeam.member or {})))
            end
            self.frameNum = 0
            _G.__pvpLocalEngine = true
            -- 停掉匹配轮询：否则比完一场后 pvpState 仍是 1，轮询会再拉一个对手、
            -- 自动开下一场（实测第二场 93:00 卡住，且 getRival 每 2 秒刷屏）。
            if gmgr and gmgr.user then gmgr.user.pvpState = 0 end
            print("[PATCH] PVP 本地引擎启用")
            return
        end
        return origCtor(self, controller)
    end

    local origSend = NC.sendData
    NC.sendData = function (self, evtType, action, ...)
        local scene = self.controller and self.controller.scene
        -- 正常副本走下方 origSend。仅旧入口缺比赛类型时才需要 HTTP 兼容帧。
        if _G.__serverRounds and scene
            and scene.formationType ~= Formation_type.pvp
            and scene.formationType ~= Formation_type.unionsReport then
            self:addFrameNum()
            local sendArgs = { ... }
            local okSend, errSend = pcall(function ()
                self:safeSendData(action, self.frameNum, unpack(sendArgs))
            end)
            if not okSend then print("[PATCH] serverRounds send failed: " .. tostring(errSend)) end
            return
        end
        if _G.__pvpLocalEngine and scene and scene.formationType == Formation_type.pvp then
            -- 超时提交前原控制器已经计过本帧。再次计数会让引擎回包落后一帧。
            if actions and action and action == actions.doWaitUpdate and not self.controller.isPVPWatcher then
                self.PVPChoiceTimeOut = false
            else
                self:addFrameNum()
            end
            if evtType == 1 then
                MatchEngine:startRound()
            elseif evtType == 2 then
                -- 注意：这里**不能**把 PVP 的 opt=0 改成 autoOptChoose() 直接喂给引擎。
                -- 2026-10-29 实测（3_fix59）：autoOptChoose 返回 1（射门）后，
                -- ShootState:handleShoot 走到的射门对抗在 PVP 本地模式下不会推进回合
                -- （计时器照走、比赛卡在第一回合），整场废掉。
                -- 0:0 的问题要另外解：要么把射门那段在 PVP 本地场景里接起来，
                -- 要么让本地引擎的「我方」在无输入时选一个不依赖动画回调的动作。
                -- 详见 docs/2026-10-29_C类复核.md C6。
                MatchEngine:doUpdate(...)
            end
            return
        end
        return origSend(self, evtType, action, ...)
    end

    -- 本地引擎的 notifyTurnInfo 只给 frameNum/frameType/attSide/ballOwner/attPlayers...
    -- 没有 currFrameNum；handlerMatchPush 在 PVP 下会拿它做 checkPlayBackSpeed 比较，
    -- nil 会抛 "attempt to compare number with nil"，把 startRound/doUpdate 的后半段
    -- （清帧定时器、checkMatchEnd）整段中断，比赛永远到不了结算。
    local origCPS = NC.checkPlayBackSpeed
    if origCPS then
        NC.checkPlayBackSpeed = function (self, n)
            if n == nil then n = self.frameNum or 0 end
            return origCPS(self, n)
        end
    end
    -- 7bb31448 的 t6/t9/t17 以回合、关卡和球员号匹配 showKeeper。
    -- b5d6b8ef 在同优先级的两名前锋间抽选，选到另一人时收不到引导。
    -- 只固定这一场教学的首个接球人。保留原选人调用和随机序列，射门与扑救由原引擎结算。
    local function firstShotLesson(match, stage)
        local step = guide and guide.curGuideId
        if not ((stage == 1 and (step == "t5" or step == "t6"))
            or (stage == 2 and (step == "t8" or step == "t9"))
            or (stage == 3 and (step == "t16" or step == "t17"))) then return end
        local team = match and match.hostTeam
        local choose = team and team.chooseForwardPassPlayer
        if not choose or team.teamFlag ~= 1 or not match.roundList or not match.roundList[1] then return end
        local forwards = team.lineList and team.lineList[require("match/util/MatchConstants").FOWARD]
        for _, p in ipairs(forwards or {}) do
            if tonumber(p.memberId) == 6420003 then
                function team:chooseForwardPassPlayer(...)
                    local target = choose(self, ...)
                    if target and match.currTurn == match.roundList[1] and not p.hasRedCar
                        and not p:isDead() and p:unTakedBall() then return p end
                    return target
                end
                return
            end
        end
    end

    local origCtorTut = NC.ctor
    NC.ctor = function (self, controller)
        local scene = controller and controller.scene
        local tutActive = false
        pcall(function ()
            if guide and guide.getCurrentGuideData and guide:getCurrentGuideData() ~= nil then
                tutActive = true
            end
        end)
        local power = tonumber(scene and scene.powerId)
        local army = tonumber(scene and scene.armyId)
        local inGuide = tutActive and scene and scene.formationType == Formation_type.instance
        local lesson = inGuide and power == 1 and (army == 1 or army == 2 or army == 3)
        -- 只为缺少比赛类型的旧入口保留兼容回合。正常 2-3 也由原版触发任意球。
        _G.__serverRounds = inGuide and scene.matchType == nil
            and (lesson or (power == 2 and army == 2003)) or false
        local ok, err = pcall(origCtorTut, self, controller)
        if not ok then print("[PATCH] NetController ctor failed: " .. tostring(err)) end
        if ok and lesson and tonumber(scene.matchType) == 1 then
            firstShotLesson(MatchEngine and MatchEngine.match, army)
        end
        if _G.__serverRounds then
            self.frameNum = 0
            print("[PATCH] tutorial match: server rounds ON id=" .. tostring(guide and guide.curGuideId)
                .. " ft=" .. tostring(scene and scene.formationType)
                .. " mt=" .. tostring(scene and scene.matchType))
        end
    end

    print("[PATCH] NetController 补丁已应用")
end

-- 结算：把本地引擎算出的比分带给服务端，避免「比赛赢了但积分判负」
function patchMatchScene(MS)
    if type(MS) ~= "table" or MS.__tutScenePatched then return end
    MS.__tutScenePatched = true
    -- 81242e8f:700/738 标题识别 guangsuxie，取图却拼成 guangsuixie。
    -- 只纠正本次窗口创建的占位图，沿用原来选人、动画和结束回调。
    local equipEffect = MS.showLegendEquipEffect
    if type(equipEffect) == "function" then
        function MS:showLegendEquipEffect(owner, skills, done)
            local last
            for _, skill in pairs(skills or {}) do
                if skill.ballOwner == owner then last = skill.action end
            end
            if last ~= "guangsuxie" then return equipEffect(self, owner, skills, done) end
            local window
            local view = {addObject = function(_, node, layer)
                if layer == "window" then window = node end
                return self:addObject(node, layer)
            end}
            local result = equipEffect(view, owner, skills, done)
            if window then
                local ok = pcall(function()
                    for _, icon in pairs(window:getChildren()) do
                        if icon.__pic == "items/equip_621601.png" and icon.setImage then
                            icon:setImage("items/equip_1301.png", false)
                            break
                        end
                    end
                end)
                if not ok then print("[PATCH] cannot refresh speed shoe icon") end
            end
            return result
        end
    end
    local function localLadder(self)
        local mc = self.controller
        return _G.__pvpLocalEngine and self.formationType == Formation_type.pvp and mc and
            not mc.isPVPWatcher and not self.isFriendPVP and not self.isChampionPVP and
            self.formationInfo and self.formationInfo.type == Formation_type.pvp and
            tostring(mc.matchId):match("^pvp_")
    end
    local function localCall(self, callback, target, ...)
        -- 只在原方法读取实时服务器数据的分支借用本地引擎路径，场次及布阵协议仍是天梯。
        local kind = self.formationType
        self.formationType = Formation_type.rank
        local ok, result = pcall(callback, target, ...)
        self.formationType = kind
        if not ok then error(result) end
        return result
    end
    local prepare, resume = MS.changeToPrepare, MS.PVPReconnectHandler
    function MS:changeToPrepare(...)
        if localLadder(self) then
            self.formationInfo.cd = nil
            return localCall(self, prepare, self, ...)
        end
        return prepare(self, ...)
    end
    function MS:PVPReconnectHandler(...)
        if not localLadder(self) then return resume(self, ...) end
        _G.__ladderResume119 = self.controller.matchId
        local ok, result = pcall(resume, self, ...)
        _G.__ladderResume119 = nil
        if not ok then error(result) end
        return result
    end
    local origShow = MS.showReportLayer
    if type(origShow) ~= "function" then return end
    -- 教程 t6 的全场模式：MatchScene 会先 showReportLayer(0) 显示战术板/战报，
    -- 这层会盖住 3D 球场，教程的 btn_opt_left（射门方向）等按钮就不存在（坐标 0,0,0,0）。
    -- 教程期间直接不创建战报层，让 3D 比赛和决斗 UI 正常出现。
    MS.showReportLayer = function (self, t)
        local gid = guide and guide.curGuideId
        if gid == "t6" and self.matchType == 3 then
            print("[PATCH] tutorial: skip ReportLayer")
            return
        end
        local result = origShow(self, t)
        local info = self.formationInfo
        if info and info.__ladderReturn then
            local d = info.__ladderReturn
            info.__ladderReturn = nil
            if localLadder(self) and d.matchId == self.controller.matchId then
                localCall(self, self.controller.handlePrepareFormation, self.controller, {data=d})
            end
        end
        return result
    end
end

function patchMatchController(MC)
    if type(MC) ~= "table" or MC.__pvpSettlePatched then return end
    MC.__pvpSettlePatched = true

    -- 915a64b9:44,2363,2517–2524。把本场编号交给原包的重发闭包，避免迟到回执记入下一场。
    local submit = MC.submitData
    if type(submit) == "function" then
        MC.submitData = function(self, action, ...)
            local data = self.matchData and self.matchData.data
            if action and data and data.bindMatchId == 1 and
                (action[1] == "club@updateFightResult" or action[1] == "club@updateGroupFightResult") then
                local matchId = data.matchId
                if type(matchId) ~= "string" or not matchId:match("^club_[%w_%-]+_%d+_%d+_%d+$") then
                    smgr:showTip("公会场次不符，请重新进入")
                    return
                end
                local a, b, c = ...
                if action[1] == "club@updateGroupFightResult" then return submit(self, action, a, b, matchId) end
                return submit(self, action, a, b, c, matchId)
            end
            if action and data and data.bindMatchId == 1 and
                (action[1] == "arena@updateFightResult" or action[1] == "kfArena@updateFightResult" or
                 action[1] == "club@updateChellengeResult") then
                local prefix = action[1] == "kfArena@updateFightResult" and "kfArena_" or "arena_"
                local matchId = data.matchId
                if type(matchId) ~= "string" or not matchId:match("^" .. prefix .. "[%w_%-]+_%d+$") then
                    smgr:showTip("比赛场次不符，请重新进入")
                    return
                end
                -- 原包 submitData 会保存这一组参数供延迟重试。两个可空统计仍占第三、四位。
                local first, second, stat, scores = ...
                return submit(self, action, first, second, stat or "", scores or "", matchId)
            end
            if action and action[1] == "activityPower@updateFightResult" and data and data.bindMatchId == 1 then
                local id, goal = ...
                local matchId = data.matchId
                if type(matchId) ~= "string" or not matchId:match("^ap_[%w_%-]+_%d+$")
                    or id == nil or tostring(id) ~= tostring(data.activityArmyId) then
                    smgr:showTip("挑战场次不符，请重新进入")
                    return
                end
                return submit(self, action, id, goal, matchId)
            end
            return submit(self, action, ...)
        end
    end

    -- 方案B（2026-10-31）：教程比赛的比分由服务端回合流真实产生（进球事件 → 射门动画
    -- → MatchController.addScore，915a64b9…:1873-1887），不再用「0:0 改 1:0」兜底。
    -- 但 showNextAttack（915a64b9…:2077-2110）在 Train/Match 模式下会先 syncScore()：
    -- 它拿 MatchEngine:statistics()（本地引擎没推进过 → 全 0）覆盖 self.score，
    -- 紧接着 checkMatchEnd 就会判负。服务端回合模式下必须跳过这次覆盖。
    local origSyncScore = MC.syncScore
    if type(origSyncScore) == "function" then
        MC.syncScore = function (self, ...)
            if _G.__serverRounds then
                print("[PATCH] serverRounds: skip syncScore (keep score " ..
                    tostring(self.score and self.score[1]) .. ":" .. tostring(self.score and self.score[2]) .. ")")
                return
            end
            return origSyncScore(self, ...)
        end
        print("[PATCH] MC.syncScore 已按 serverRounds 开关接管")
    end

    -- 方案B（2026-10-31）：t7/t10 的 matchGetReward、t9_1 的 showReward 不再补发。
    -- 这三处兜底的成因是本地引擎 0:0 判负 → 失败面板不派发奖励事件；现在教程比赛
    -- 由服务端回合流真实进球获胜，胜利面板（915a64b9…:2596-2632 handleSendResult →
    -- showVictoryPanel）与奖励层（926e6dd8…:134/148）会自己派发 matchGetReward / showReward。
    print("[PATCH] MC patch entered, onStartGame=" .. tostring(MC.onStartGame))

    -- 方案B（2026-10-31）：showKeeper / attFreeKickStart 不再在这里硬派发。
    --   · showKeeper 由服务端回合流的射门对决事件触发：event.panelInfo.panelType=2
    --     → MatchController.showDuelLayer 建 ShootDuel（MatchController.lua:3412-3441）
    --     → ShootDuel.setBottomInfo 的 enterAnim 回调派发 Events.showKeeper
    --     （decompiled_2/d4fea6df…:171-201，参数 = powerId/armyId/curRoundIdx/ballOwner.uid，
    --      见 getGuideInfo 915a64b9…:2219-2227）。
    --   · attFreeKickStart 由服务端犯规事件触发：event.guideResult={step:2,action:"10",result:2}
    --     → FlowController 实例化 No.10 犯规技能（ed16e347…:6103-6135）
    --     → Number10.showKickBall(result=2) → showNextAttack(TYPE_FREEKICK)
    --     → 任意球层 showDragBall 派发 Events.attFreeKickStart（18527f5c…:999-1022）。
    -- 这里只保留 onStartGame 的日志钩子（实机排查用），不再派发任何教学事件。
    local origOnStartGame = MC.onStartGame
    if type(origOnStartGame) == "function" then
        MC.onStartGame = function (self, ...)
            origOnStartGame(self, ...)
            print("[PATCH] onStartGame hook id=" .. tostring(guide and guide.curGuideId)
                .. " mt=" .. tostring(self.scene and self.scene.matchType)
                .. " turn=" .. tostring(self.curRoundIdx)
                .. " serverRounds=" .. tostring(_G.__serverRounds))
        end
    end

    local origGet = MC.getPVPResult
    if type(origGet) ~= "function" then return end
    MC.getPVPResult = function (self)
        if self.scene and self.scene.formationType == Formation_type.pvp then
            local hs, gs = self:getHostAndGuestScore()
            local n = 0
            local function tick()
                cmgr:send(handler(self, self.handleSendResult), actions.getPVPResultInfo,
                    self.matchId, hs or 0, gs or 0)
                n = n + 1
                if n > 20 then
                    schedule:unschedule(self.sendFightResultHandle)
                    self:handleSendResult({ data = {} })
                end
            end
            self.sendFightResultHandle = schedule:scheduleUpdate(tick, 3 * self.curSpeed, schedule.group.static)
            print("[PATCH] PVP 结算提交比分 " .. tostring(hs) .. ":" .. tostring(gs))
            tick()
            return
        end
        return origGet(self)
    end
    print("[PATCH] MatchController 结算补丁已应用")

    -- 公会挑战专用结算面板（challengeResultUI）：
    -- handleSendResult 的第一个分支是 matchType==att/def/match → victory/defeat 面板，
    -- 而公会挑战的 matchType 由 formation@getFormation 的 attType 决定，formationType=7
    -- 会落到 else→3(match)，所以永远进不了后面 formationType==unionschellenge 的
    -- showMatchResultPanel 分支（实测弹的是副本样式星星面板）。
    -- 这里对 unionschellenge 抢先走 showMatchResultPanel，代码里该分支本身就是
    -- 「showMatchResultPanel + 可选 uploadReport」，没有别的必要逻辑。
    local origHandle = MC.handleSendResult
    if type(origHandle) == "function" then
        MC.handleSendResult = function (self, resp)
            local sc = self.scene
            if sc and sc.formationType == Formation_type.unionschellenge then
                local ok, err = pcall(function ()
                    schedule:setTimeScale(1)
                    if self.fightResultBack then return end
                    self.fightResultBack = true
                    if self.sendFightResultHandle then
                        schedule:unschedule(self.sendFightResultHandle)
                    end
                    print("[PATCH] 公会挑战结算 → challengeResultUI")
                    sc:showMatchResultPanel(resp)
                    if self.result and self.result > 0 then
                        emgr:dispatchEvent(Events.matchOver, self:getGuideInfo())
                    end
                end)
                if not ok then print("[PATCH] 公会挑战结算失败: " .. tostring(err)) end
                return
            end
            return origHandle(self, resp)
        end
        print("[PATCH] MatchController.handleSendResult 已补丁")
    end
end

-- PVP 半场：原版是等服务端下半场 push；本地引擎没有 push，继续按钮后要自己恢复播报
function patchReportLayer(RL)
    if type(RL) ~= "table" or RL.__pvpLocalPatched then return end
    RL.__pvpLocalPatched = true
    -- 首次中场沿用原按钮。布阵返回后的新战报层只注册控件，避免再次请求倒计时并重复开球。
    local init = RL.initContinueBtnEvent
    if type(init) == "function" then
        function RL:initContinueBtnEvent(...)
            local mc = self.controller
            local scene = mc and mc.scene
            local d = scene and scene.formationInfo and scene.formationInfo.__ladderReturn
            if not (_G.__pvpLocalEngine and d and d.matchId == mc.matchId and
                scene.formationType == Formation_type.pvp and self.startTime == 45 and
                not mc.isPVPWatcher and not scene.isFriendPVP and not scene.isChampionPVP) then
                return init(self, ...)
            end
            self.startTime = 0
            local ok, result = pcall(init, self, ...)
            self.startTime = 45
            if not ok then error(result) end
            return result
        end
    end
    local orig = RL.handleReEnterGame
    if type(orig) ~= "function" then return end
    RL.handleReEnterGame = function (self, ...)
        orig(self, ...)
        if _G.__pvpLocalEngine and self.controller and self.controller.scene
            and self.controller.scene.formationType == Formation_type.pvp then
            self.matchStop = false
            if self.startReport then self:startReport() end
            print("[PATCH] PVP 半场继续（本地引擎）")
        end
    end
    print("[PATCH] ReportLayer 补丁已应用")

    -- 304099ba 按 type 找 img_coachN。助教的引擎 type 为 0，头像按任命席位摆放。
    -- 只管理自己加入的头像，半场重绘先撤旧图，保留原占位控件和战斗对象。
    if type(RL.initCoachPanel) == "function" then
        local function seatGraphic(coach, seat, anchor)
            local scale = anchor:getScale()
            -- 主帅、助教和旧档均由原包编辑器解析，保留裁剪、自选与原版未授权头像。
            local pic = Coach_getPic(coach.coachId or coach.id, coach.name, coach.pic, coach.quality, coach.teamBadge)
            if pic then
                pic:setPosition(anchor:getPosition())
                pic:setScale(scale)
            end
            return pic
        end
        local function drawCoaches(self, side, coaches)
            local panel = lmgr:getChildByName(self.panel, "pn_" .. side .. "_coach")
            if not panel then return end
            local old = self._lineupPics[side] or {}
            for _, pic in pairs(old) do
                if not tolua.isnull(pic) then pic:removeFromParent() end
            end
            local pics = {}
            self._lineupPics[side] = pics
            local name = lmgr:getChildByName(panel, "lb_name")
            local level = lmgr:getChildByName(panel, "lb_lv")
            if name then name:setVisible(false) end
            if level then level:setVisible(false) end
            for _, coach in ipairs(coaches or {}) do
                local seat = tonumber(coach.appointType)
                if not seat or seat < 1 or seat > 3 then seat = tonumber(coach.type) end
                if seat and seat >= 1 and seat <= 3 and not pics[seat] then
                    local anchor = lmgr:getChildByName(panel, "img_coach" .. seat)
                    if anchor then
                        local pic = seatGraphic(coach, seat, anchor)
                        if pic then
                            anchor:getParent():addChild(pic, anchor:getZOrder())
                            anchor:setVisible(false)
                            pics[seat] = pic
                        end
                    end
                    if seat == 1 then
                        if name then
                            name:setString(coach.name)
                            name:setColor(Color.getMemberNameColor(coach.quality))
                            name:setVisible(true)
                        end
                        if level and (tonumber(coach.lv) or 0) > 0 then
                            level:setString("LV." .. coach.lv)
                            labelConfig(level, { outlineColor = Color.Black })
                            level:setVisible(true)
                        end
                    end
                end
            end
            panel:setVisible(next(pics) ~= nil)
        end
        RL.initCoachPanel = function(self)
            self._lineupPics = self._lineupPics or {}
            for _, side in ipairs({"host", "guest"}) do
                local ok, err = pcall(drawCoaches, self, side, self.controller[side .. "Coach"])
                if not ok then print("[PATCH] coach panel " .. side .. ": " .. tostring(err)) end
            end
        end
    end
    local origCheer = RL.initCheerPanel
    if type(origCheer) == "function" then
        RL.initCheerPanel = function (self, ...)
            local ok, err = pcall(origCheer, self, ...)
            if not ok then print("[PATCH] ReportLayer.initCheerPanel skipped: " .. tostring(err)) end
        end
    end
end

-- 装备穿戴后即时刷新：
-- 客户端 PlayerDetail.handleEquip（89fe608c:2172）收到 bag@equipMember 响应后只 resetPanel +
-- showEquipList，不把返回的装备写回本地 member，导致「点可装备没反应，退出重进才显示」。
-- 这里包一层：响应 data 是服务端下发的装备对象（含 id/state=1），先 updateEquipById 再走原逻辑。
function patchPlayerDetailEquip(PD)
    if type(PD) ~= "table" or PD.__equipRefreshPatched then return end
    PD.__equipRefreshPatched = true
    -- 先显示试算，确认时重新核对导师、选中学员和本次预览。
    local setup, show = PD.setupTutorPanel, PD.showTutorDetailInfo
    if setup and show and PD.onTechStudent then
        function PD:setupTutorPanel(...)
            setup(self, ...)
            if tolua.isnull(self._tutorWidget) then return end
            local function child(key) return lmgr:getChildByName(self._tutorWidget, key) end
            local a, name, b = child("Panel_mask.Label_msg_1"), child("Panel_mask.Label_name"), child("Panel_mask.Label_msg_2")
            a:setString("确认传承后，")
            b:setString("将永久退役")
            Node_align({child("Panel_mask.Image_icon"),a,name,b},Point.create(360,76),Point.create(0.5,0.5))
            child("Panel_selected.Label_tip"):setString(self.member.hasStudent and "选择同位置的金色 +1 球员" or "暂无同位置的金色 +1 学员")
        end
        function PD:showTutorDetailInfo(row)
            if not row or not row.previewOnly or tolua.isnull(self._tutorWidget) then return end
            lmgr:getChildByName(self._tutorWidget, "Panel_info.Button_member_bust"):removeAllChildren()
            show(self,row)
            lmgr:getChildByName(self._tutorWidget, "Panel_info.Button_train"):setTitleText(row.teachToken and "传承" or "查看条件")
        end
        function PD:onTechStudent(sender,event)
            local row = self._controller and self._controller._techMember
            if event ~= ccui.TouchEventType.ended or not row then return end
            if not row.teachToken then return smgr:showTip(row.teachBlock or "当前仅可预览") end
            local ctrl, id, target = self._controller, self._controller._memberId, row.memberId
            local function current()
                return not tolua.isnull(self) and not tolua.isnull(self._tutorWidget)
                    and self._controller == ctrl and ctrl._techMember == row
                    and tonumber(ctrl._memberId) == tonumber(id) and tonumber(ctrl._selectedStudentId) == tonumber(target)
                    and tonumber(self.member.memberId or self.member.id) == tonumber(id)
            end
            if not current() then return end
            local function text(s) return (tostring(s):gsub("<","＜"):gsub(">","＞")) end
            local msg = string.format('<font color="#ffe393" size="19">导师%s将永久退役</font><br/>' ..
                '<font color="#ffffff" size="18">%s升至+%d，评价%d级</font><br/>' ..
                '<font color="#ffffff" size="18">免消耗也会退役，确认传承？</font>',
                text(self.member.name or id), text(row.name), row.toStar, row.toWorthLv)
            require("Scenes/CommonLayers/MessageDialog").create(msg, function()
                if not current() then return end
                cmgr:send(function(resp)
                    local d = resp and resp.data
                    if not d or d.previewOnly ~= false or tonumber(d.teacherId) ~= tonumber(id)
                        or tonumber(d.studentId) ~= tonumber(target) or not current() then return end
                    -- 成功层只重取学员，退役后同步清除列表及切卡缓存。
                    local members = gmgr.user.members
                    if members then
                        members[tonumber(id)] = nil
                        members[tostring(id)] = nil
                    end
                    local roster = self.mainController.memberController._curMemeberList or {}
                    for i=#roster,1,-1 do
                        if tonumber(roster[i].id) == tonumber(id) then table.remove(roster,i) end
                    end
                    row.teachToken = nil
                    ctrl:handlerTechStudent(resp)
                end, actions.tutorTechStudent, id, target, row.teachToken)
            end)
        end
    end
    local function expired(self, mid, data)
        if not data.choiceExpired then return false end
        local cards = self.mainController.memberController
        cards:updateMemberInfo(data)
        self.member = cards:getMemberById(mid)
        self:showPlayer()
        smgr:showTip(data.msg)
        return true
    end
    -- 无徽章时不能走原来“不用券”的随机分支。有徽章和券时保留两种选择。
    local onBreak = PD.onBreakClick
    if onBreak then
        PD.onBreakClick = function(self, sender, event)
            local m = self.member
            if not (m and m.breakState == 3 and m.realStar == 19) then return onBreak(self, sender, event) end
            if event ~= ccui.TouchEventType.ended then return onBreak(self, sender, event) end
            local slot = m.equipSlots and m.equipSlots[1]
            local badge = slot and (tonumber(slot.id) or 0) > 0
            local ticket = (tonumber(m.breakStarItemNum) or 0) > 0
            local ctrl, mid, used = self._controller, self.memberId, false
            local rate = math.floor((tonumber(m.increaseQualityRate) or 0) * 100 + 0.5)
            local function send(flag)
                if used or tolua.isnull(self) or self.member ~= m or self._controller ~= ctrl or
                    self.memberId ~= mid or ctrl._memberId ~= mid then return end
                used = true
                self.lastSelectedEquipIndex = nil
                cmgr:send(function(resp)
                    if tolua.isnull(self) or self._controller ~= ctrl or self.memberId ~= mid then return end
                    if not expired(self, mid, resp.data) then ctrl:handlerPlayerBreak(resp) end
                end, actions.playerBreak, mid, 0, flag, 19, rate)
            end
            local dialog = require("Scenes/CommonLayers/MessageDialog")
            local pct = rate.."%"
            if badge and ticket then
                return dialog.createWithBtnTip("选择升二星的方式，下一步确认", function()
                    dialog.create("使用1张升星券？必定成功，保留徽章。", function() send(1) end)
                end, function()
                    dialog.create("升二星成功率"..pct.."。成功消耗1枚"..slot.name.."。", function() send(0) end)
                end, "用券", "用徽章", nil, nil, "100%", pct)
            elseif ticket then
                return dialog.create("使用1张升星券直接升二星？无需徽章。", function() send(1) end)
            elseif badge then
                return dialog.create("升二星成功率"..pct.."。成功消耗1枚"..slot.name.."。", function() send(0) end)
            end
            smgr:showTip("需要对应位置的二星徽章或升星券")
        end
    end
    -- 1.apk 89fe608c 在有两件神奇装备时把所有点击都当成神奇装备。
    -- 对齐 4.4 的前缀范围。普通槽查相对位置，wearEquip 仍传列表中的绝对位置。
    local selectEquip = PD.onEquipSelectEvent
    if selectEquip then
        PD.onEquipSelectEvent = function(self, list, event)
            local member = self.member
            local n = member and tonumber(member.legendEquipNum) or 0
            if event == ccui.ListViewEventType.onSelectItemEnd and member and member.equipSlots then
                local slot = member.equipSlots[list:getCurSelectedIndex() + 1 - n]
                if slot and slot.id == 0 and slot.name == "" and slot.pic == "" then return end
                local source = slot and (slot.dropSource or slot.source)
                local choices = source and source[1] and source[1].choices
                if slot and slot.id == 0 and choices and #choices == 2 then
                    local dialog = require("Scenes/CommonLayers/MessageDialog")
                    local mid, controller = self.memberId, self._controller
                    local sent = false
                    local function selectMaterial(choice)
                        local rate = math.floor((tonumber(member.increaseQualityRate) or 0) * 100 + 0.5)
                        local msg = string.format("%s，%d%%成功扣1件。", choice.name, rate)
                        if source[1].loseWorn then msg = msg .. "无论成败清空已穿装备。" end
                        dialog.create(msg, function()
                            if sent then return end
                            if tolua.isnull(self) or self.member ~= member or self.memberId ~= mid or
                               self._controller ~= controller or controller._memberId ~= mid then
                                return smgr:showTip("球员已变化，请重新选择材料")
                            end
                            sent = true
                            self.lastSelectedEquipIndex = nil
                            cmgr:send(function(resp)
                                if tolua.isnull(self) or self._controller ~= controller or self.memberId ~= mid then return end
                                if expired(self, mid, resp.data) then return end
                                -- 结果页取旧卡第一格画动画，使用选中的材料副本。
                                self.member = table.clone(member)
                                self.member.equipSlots = {choice}
                                controller:handlerPlayerBreak(resp)
                            end, actions.playerBreak, mid, 0, 0, choice.id, source[1].attempt)
                        end)
                    end
                    local a,b = choices[1],choices[2]
                    dialog.createWithBtnTip("请选择升品材料，下一步确认", function() selectMaterial(a) end,
                        function() selectMaterial(b) end, a.name:match("·(.+)$") or a.name,
                        b.name:match("·(.+)$") or b.name, nil, nil, "持有"..a.num.."件", "持有"..b.num.."件")
                    return
                end
            end
            if n < 2 or event ~= ccui.ListViewEventType.onSelectItemEnd then
                return selectEquip(self, list, event)
            end
            local i = list:getCurSelectedIndex()
            local item = list:getItem(i)
            if not item then return end
            local pos = i + 1
            if pos <= n then
                local treasure = member.legendEquipList[pos]
                if treasure and (treasure.state ~= Equip_state.equiped or not PD.onTreasureInListClick) then
                    self:showTreasureSelector(i, item)
                    self.lastSelectedEquipIndex = pos
                end
            elseif #member.equipSlots == 0 then
                if member.girlFriend.zsFlag == PlayerBabyState.Alone then
                    self:showSelectBaby()
                else
                    self.lastSelectedEquipIndex = pos
                    self:showGirlFriendAttr(item:getTag())
                end
            else
                local equip = gmgr.user:getMember(self.memberId):getEquipBySlot(pos - n)
                if equip and equip.state == Equip_state.canEquip then
                    cmgr:send(handler(self, self.handleEquip), actions.wearEquip, self.memberId, equip.id, pos)
                    self.lastWearedEquipId = pos
                    self.lastSelectedEquipIndex = nil
                elseif equip then
                    self:showEquipInfo(item, equip, pos)
                    self.lastSelectedEquipIndex = pos
                end
            end
        end
    end
    -- 1.apk 已穿件的短点回调先于 ListView 选中事件，按被点精灵定位，不能沿用上个格子。
    if PD.onTreasureInListClick then
        function PD:onTreasureInListClick(duration, sprite)
            local row, member = sprite and sprite.itemData, self.member
            if duration >= 0.8 or not row or not member or not tonumber(row.id) or tonumber(row.id) <= 0 then return end
            local pos
            for i, equip in ipairs(member.legendEquipList or {}) do
                if tonumber(equip.id) == tonumber(row.id) then
                    if pos or equip.state ~= Equip_state.equiped then return end
                    if row.memberId and tonumber(row.memberId) ~= tonumber(member.id) then return end
                    if row.pos and tonumber(equip.pos) ~= tonumber(row.pos) then return end
                    pos = i
                end
            end
            if not pos or tolua.isnull(self.listEquip) then return end
            local cell = self.listEquip:getItem(pos - 1)
            if not cell then return end
            self:showTreasureSelector(pos - 1, cell)
            self.lastSelectedEquipIndex = pos
        end
    end
    -- 选择器同时列出本人两件。卸下确认是异步回调，按所选物品的真实槽位发包。
    local wear = PD.wearLegendEquip
    if wear then
        PD.wearLegendEquip = function(self, equip)
            if equip.memberId == self.member.id and equip.pos and equip.pos ~= self._curTreasurePos + 1 then
                local dialog = {member = self.member, _curTreasurePos = equip.pos - 1,
                    takeOffHandler = function(_, ...) return self:takeOffHandler(...) end}
                return wear(dialog, equip)
            end
            return wear(self, equip)
        end
    end
    -- 首次解锁动画读取两个普通格子的坐标。旧档不足两格直接刷新。
    local show = PD.showPlayer
    if show then
        PD.showPlayer = function(self, animate)
            local m = self.member
            if animate and (m.legendEquipNum or 0) > 0 and #m.equipSlots < 2 then animate = false end
            return show(self, animate)
        end
    end
    -- 强化入口由服务端在同一事务内补空格并升星。成功后按旧槽画出吸收过程，
    -- 避免并发穿戴回包重画列表，或把神奇装备当作消耗品。
    local upgrade, effect = PD.onUpgrade, PD.upgradeEffect
    if upgrade and effect then
        PD.onUpgrade = function(self, button, event)
            if event ~= ccui.TouchEventType.ended then return upgrade(self, button, event) end
            self.lastSelectedEquipIndex = nil
            local mid = self.memberId
            cmgr:send(function(resp)
                if self.memberId ~= mid or not resp or not resp.data or resp.data.state == 0 then return end
                local slots = self.member.equipSlots
                local old = {}
                for i, item in ipairs(slots) do
                    if item.state == Equip_state.canEquip then
                        old[i] = item.state
                        item.state = Equip_state.equiped
                    end
                end
                self:showEquipList(false)
                for i, state in pairs(old) do slots[i].state = state end
                -- ListView 在下一帧布局。同步调用会把所有克隆定位在第一格。
                smgr:showModal(true)
                self:runAction(cc.Sequence:create(cc.DelayTime:create(0.15), cc.CallFunc:create(function()
                    smgr:showModal(false)
                    if self.memberId == mid then self:handlerUpgrade(resp) end
                end)))
            end, actions.upgradePlayer, mid)
        end
        PD.upgradeEffect = function(self, done)
            local list, member = self.listEquip, self.member
            local items = list:getItems()
            for i = #items, 1, -1 do
                if items[i]:getTag() == 0 then list:removeItem(i-1) end
            end
            if #list:getItems() == 0 then
                smgr:showModal(false)
                self:showPlayerMainAttribute(member)
                return done()
            end
            -- 89fe608c 每件间隔 1 秒，0.3 秒抵达头像，再过 0.3 秒写入主值。
            -- 原方法在循环里立即显示所有同属性的副本。保留装备飞入和解锁，
            -- 将属性文字留到对应装备到达时再创建，收尾仍由原包刷新培养增量。
            local worn, labels = self.memberEquipList, self.attributeLabel
            local function absorb(row, amount, equipped)
                local base, extra = row[1], row[2]
                local tip = extra:clone()
                tip:setString(langMgr:get("playerDetail.additionalAttribute", amount))
                tip:setVisible(true)
                extra:getParent():addChild(tip, 100)
                if equipped then
                    row[4] = math.max(0, row[4] - amount)
                    extra:setVisible(row[4] > 0)
                    extra:setString(langMgr:get("playerDetail.additionalAttribute", row[4]))
                end
                tip:runAction(cc.Sequence:create(cc.ScaleTo:create(0.1, 1.2),
                    cc.MoveTo:create(0.2, Point.create(base:getPositionX(), base:getPositionY())),
                    cc.CallFunc:create(function()
                        if self.member ~= member or self.attributeLabel ~= labels then return end
                        row[3] = row[3] + amount
                        base:setString(tostring(row[3]))
                        base:runAction(cc.Sequence:create(cc.ScaleTo:create(0.05, 1.4), cc.ScaleTo:create(0.15, 1)))
                    end), cc.FadeOut:create(0.1), cc.RemoveSelf:create()))
            end
            for i, node in ipairs(list:getItems()) do
                local item = worn and worn[node:getTag()]
                if item and labels then
                    self:runAction(cc.Sequence:create(cc.DelayTime:create(i - 1 + 0.3), cc.CallFunc:create(function()
                        if self.member ~= member or self.attributeLabel ~= labels then return end
                        for key, row in pairs(labels) do
                            local amount = tonumber(item[key]) or 0
                            if amount > 0 then absorb(row, amount, item.state == Equip_state.equiped) end
                        end
                    end)))
                end
            end
            local prefix = member.legendEquipNum
            member.legendEquipNum, self.memberEquipList = 0, {}
            local ok, err = pcall(effect, self, done)
            member.legendEquipNum, self.memberEquipList = prefix, worn
            if not ok then error(err) end
        end
    end
    local function learnedCount(skill)
        local count = 0
        for _, branch in ipairs(skill.upgradeSkill or {}) do
            if branch.learn == true or (tonumber(branch.learn) or 0) > 0 then count = count + 1 end
        end
        return count
    end
    -- 原面板把星数和材料图绑在一起。换卡时逐个复位，觉醒框优先。
    local draw = PD.setupSkillItem
    if draw then
        PD.setupSkillItem = function(self, item, skill, index)
            if not item or not skill then return end
            local result = draw(self, item, skill, index)
            local stars = lmgr:getChildByName(item, "Panel_star")
            local n = learnedCount(skill)
            local reborn = self.member.isReborn
            if stars then
                stars:setVisible(n > 0)
                for i=1,3 do
                    local star = lmgr:getChildByName(stars, "Image_star"..i)
                    if star then star:setVisible(i <= n) end
                end
            end
            local atlas = ccui.TextureResType.plistType
            local mask = lmgr:getChildByName(item, "img_mask")
            if not skill.isActivate then
                mask:setVisible(false)
                lmgr:getChildByName(item, "img_skill_item_disable"):loadTexture(Skill_getBg(0), atlas)
            elseif skill.skillQualityLv ~= 2 and not (reborn and (index == 5 or index == 6)) then
                local bg = n > 0 and 6 or Skill_Star_lv_map[skill.lv]
                lmgr:getChildByName(item, "img_skill_item_normal"):loadTexture(Skill_getBg(bg), atlas)
                mask:setVisible(n >= 2)
                if n >= 2 then mask:loadTexture("skill/skill_study_jinengkuang"..(n >= 3 and 2 or 1)..".png", atlas) end
            end
            return result
        end
    end
    -- Skill.updateData (8c0084cc) 只保留分支列表，详情 (89fe608c:1273) 另读已学数。
    -- 原方法把转生后的进度强写为满额，重绘时只统计实际已学分支。
    local info = PD.setupSkillInfo
    if type(info) == "function" then
        PD.setupSkillInfo = function(self, index)
            local member = gmgr.user:getMember(self.memberId)
            local skill = member and member.skills and member.skills[index]
            if skill and type(skill.upgradeSkill) == "table" then
                skill.numLearnUpgradeSkill = learnedCount(skill)
            end
            local result = info(self, index)
            -- 四号技能基础封顶后，原控件仍显示强化等级和升级价格。只调整提示，不改变学习权限。
            if skill and skill.isActivate and skill.type == 4 and (tonumber(skill.lv) or 0) >= 14
                and skill.canUpgrade == 0 and (not skill.upgradeSkill or #skill.upgradeSkill == 0) then
                local function field(key) return lmgr:getChildByName(self.skillInfoWidget, key) end
                field("Image_cost_type"):setVisible(false)
                field("Label_upgrade_cost"):setVisible(false)
                field("Button_upgrade"):setVisible(false)
                local label = field("Label_upgrade_condition")
                label:setString(skill.needBreakStar == 2 and "基础已满，升二星后进修" or "基础已满")
                label:setColor(Color.create(255, 255, 255))
            end
            if skill and member.isReborn then
                if skill.upgradeSkill and #skill.upgradeSkill > 0 then
                    local n = learnedCount(skill)
                    skill.numLearnUpgradeSkill = n
                    local study = lmgr:getChildByName(self.skillInfoWidget, "Panel_study")
                    local btn = lmgr:getChildByName(study, "Button_study")
                    lmgr:getChildByName(btn, "Label_progress"):setString(n.."/"..#skill.upgradeSkill)
                elseif (skill.type == 5 or skill.type == 6) and skill.isActivate and self.imgSkillBg then
                    self.imgSkillBg:loadTexture(Skill_getBg(6), ccui.TextureResType.plistType)
                end
            end
            return result
        end
    end
    -- 89fe608c 以分支 id == 父 id 判断使用中。父 id 是升级槽号，与 1..3 重号。
    -- 进修面板单独使用 0 指向本格的提示控件，分支和发包编号都保留。
    local study = PD.setupStudy
    if study then
        PD.setupStudy = function(self, branches, parent)
            self.skillTipItems[0] = self.skillTipItems[parent.id]
            self._studyType = parent.type
            return study(self, branches, {id=0, upgradeSkillNeedLv=parent.upgradeSkillNeedLv})
        end
    end
    local showBranch = PD.setupSkillStudyInfo
    if showBranch then
        PD.setupSkillStudyInfo = function(self, id, ...)
            local wake = self.member.wake
            local active = self.member.skills[1]
            local saved = wake.addSkill
            -- Lua 把 0 当成真，原方法即使未启用进化按钮也会先读取不存在的分支。
            local idx = tonumber(saved)
            wake.addSkill = self._studyType == 1 and active and active.upgradeSkill and active.upgradeSkill[idx] and idx or nil
            local ok, result = pcall(showBranch, self, id, ...)
            wake.addSkill = saved
            if not ok then error(result) end
            local branch = self.studyItems[id].skill
            if branch.learn and not branch.canSwitch and self._studyType ~= 2 then
                local box = lmgr:getChildByName(self.skillInfoWidget, "Panel_study")
                lmgr:getChildByName(box, "Label_in_use"):setString(langMgr:get("match.bottom.ysy"))
            end
            return result
        end
    end
    -- 原回调把任何响应当作成功，拒绝时不能继续扣材料或播放学习动画。
    for _, method in ipairs({"chooseStudySkillHandler", "trainStudySkillHandler", "learnStudySkillHandler"}) do
        local original = PD[method]
        if original then
            PD[method] = function(self, resp)
                local data = resp and resp.data
                if not data or data.state == 0 then
                    smgr:showTip(data and data.msg or "进修条件不足，请检查材料、进度和评价")
                    return
                end
                return original(self, resp)
            end
        end
    end
    -- 完成精修时展示私教指定的进化技能，不替玩家换掉当前使用的分支。
    local awakePanel = PD.setupAwakePanel
    if awakePanel then
        PD.setupAwakePanel = function(self, member)
            local result = awakePanel(self, member)
            local active = (member or self.member).skills[1]
            for _, branch in ipairs(active and active.upgradeSkill or {}) do
                if branch.skillQualityLv == 2 and branch.learn then
                    local row = lmgr:getChildByName(self._awakeWidget, "ScrollView_panel.Panel_"..PlayerAwakeType.SKILL_EVOLVE)
                    if row then lmgr:getChildByName(row, "Label_tip"):setString(branch.name) end
                end
            end
            return result
        end
    end
    local play = PD.playStudyAnim
    PD.playStudyAnim = function(self, label, amount, full, done)
        local key = string.format("skill/skill_study_x%s.png", amount)
        if not cc.SpriteFrameCache:getInstance():getSpriteFrame(key) then
            if done then done() end
            return
        end
        return play(self, label, amount, full, done)
    end
    local orig = PD.handleEquip
    if type(orig) ~= "function" then return end
    PD.handleEquip = function (self, resp)
        pcall(function ()
            local eq = resp and resp.data
            -- 穿装备后属性加成实时刷新（2026-10-31 问题8）：服务端在响应里搭
            -- memberUpdate（完整成员快照，handlers/match.js bag@equipMember），
            -- 回写 member 缓存后原 handleEquip 的重绘就带上新的 additional「+N」
            --（与强化 handlerUpgrade → updateMemberInfo 同一条链）。
            if eq and eq.memberUpdate and gmgr and gmgr.user and gmgr.user.updateMemberInfo then
                gmgr.user:updateMemberInfo(eq.memberUpdate)
            end
            if eq and eq.id and gmgr and gmgr.user and gmgr.user.getMember then
                local m = gmgr.user:getMember(self.memberId)
                if m and m.updateEquipById then
                    m:updateEquipById(eq.id, eq)
                end
            end
        end)
        return orig(self, resp)
    end
    print("[PATCH] PlayerDetail.handleEquip 已挂装备刷新")
end

-- 掉落预览计数文本（2026-10-31 问题2）：货币类条目（欧元/钻石/经验/体力/训练点/
-- 赛季积分，type 1/2/3/6/15/22）不画「0/1」或「已获得」计数文本 —— 数值靠右下角
-- 角标（num）与长按 Tips（intro 带数值）展示；装备/道具类保留「0/1→已获得」。
-- setupDropItem 是各面板的类方法（d6456738:432 等 4 处同款逻辑），包一层后把本次
-- 新增的 Label 子节点清掉即可（图标是 Sprite/ImageView，不受影响）。
local COUNTLESS_DROP_TYPES = { [1]=true, [2]=true, [3]=true, [6]=true, [15]=true, [22]=true }
function patchDropItemCounter(mod)
    if type(mod) ~= "table" or mod.__dropCountPatched then return end
    local orig = mod.setupDropItem
    if type(orig) ~= "function" then return end
    mod.__dropCountPatched = true
    mod.setupDropItem = function (self, item, ...)
        local widget = orig(self, item, ...)
        pcall(function ()
            if not (item and COUNTLESS_DROP_TYPES[item.type]) then return end
            local victims = {}
            for _, c in pairs(widget:getChildren() or {}) do
                if c and tolua and tolua.type then
                    local tname = tolua.type(c) or ""
                    if string.find(tname, "Label", 1, true) or string.find(tname, "Text", 1, true) then
                        victims[#victims + 1] = c
                    end
                end
            end
            for i = 1, #victims do victims[i]:removeFromParent() end
        end)
        return widget
    end
    print("[PATCH] setupDropItem 货币计数文本已挂")
end

-- c10bfe65:76,191 以 cost 检查能否开场。仅记录进度时不扣体力。
local function patchExtremeEnergy(mod)
    if type(mod) ~= "table" or mod.__extremeEnergyPatched or type(mod.showFightInfo) ~= "function" then return end
    local show = mod.showFightInfo
    mod.__extremeEnergyPatched = true
    mod.showFightInfo = function(self, data)
        local result = show(self, data)
        if data.progressOnly == true then
            local bar = lmgr:getChildByName(self.infoPanel, "img_fight_info_panel")
            local tip = bar and lmgr:getChildByName(bar, "lb_cost_tip")
            if tip then tip:setString("体力要求：") end
        end
        return result
    end
end

-- 主线的 leftNum 是当日余量，强攻按钮的 tag 会直接作为单次批量请求的次数。
local function patchStormBatch(mod)
    if type(mod) ~= "table" or mod.__stormBatchPatched or type(mod.updateBtnByfightState) ~= "function" then return end
    local update = mod.updateBtnByfightState
    mod.__stormBatchPatched = true
    -- 原回调先重画、再请求新详情。首免和批量标签必须在第一次重画前同步。
    local settled = mod.reqStormFightCb
    if type(settled) == "function" then
        mod.reqStormFightCb = function(self, response, ...)
            local data = response and response.state == 1 and response.data
            local army = self._armyInfo
            local att = army and army.attState
            if att and data and data.drop and #data.drop > 0 then
                att.freeStormTimes = data.freeStormTimes or att.freeStormTimes
                att.stormBatchNum = data.stormBatchNum or att.stormBatchNum
                army.leftNum = data.leftNum or army.leftNum
            end
            return settled(self, response, ...)
        end
    end
    mod.updateBtnByfightState = function(self, info, ...)
        local result = update(self, info, ...)
        local army = info or self._armyInfo
        if army and army.fightState == 2 then
            local panel = lmgr:getChildByName(self._widget, "Panel_force_fight")
            local batch = panel and lmgr:getChildByName(panel, "Button_action_force_fight")
            local att = army.attState or {}
            local quoted = tonumber(att.stormBatchNum)
            if batch then
                local count = quoted or math.min(10, batch:getTag())
                batch:setTag(count)
                batch:setTitleText("  强攻x" .. count)
                if count <= 1 then batch:setVisible(false) end
            end
            if panel and quoted then
                -- db662d14 的旧提示为必掉和三倍，仅在本服个人副本有额度报价时对齐实际结算。
                local tip = lmgr:getChildByName(panel, "Label_9")
                if tip then tip:setString("装备随机掉落，强攻经验双倍") end
                local single = lmgr:getChildByName(panel, "Button_action_force_fight_1")
                if single then single:setVisible(quoted > 0 and (tonumber(att.storm) or 0) > 0) end
                if quoted <= 0 then panel:setVisible(false) end
            end
        end
        return result
    end
end

-- 图鉴复用啦啦队原生详情和“下一位”，不开放培养和解雇操作。
function patchCatalogPanels()
    local editor = require("Scenes/Main/SubPanel/Editor/EditorLayer")
    local football = require("Scenes/Main/SubPanel/FootballBaby/FootballLayer")
    if editor.__catalog then return end
    editor.__catalog = true
    -- 两套教练表均沿用原包头像，保留自定义头像优先级。
    for _, module in ipairs({"Datas/Coach", "Datas/Coach_nolaliga"}) do
        local ok, data = pcall(require, module)
        if ok then
            for _, id in ipairs({10506,10507,10602,10605,10606,10607,10608,10609,10610,10611}) do
                if data[id] and data[id].pic == "unknown" then data[id].pic = tostring(id) end
            end
        end
    end
    -- 与服务端共用核过资源的卡号表。只补静态数据，EditorManager 后续仍优先读自定义图。
    local files = cc.FileUtils:getInstance()
    local pics = require("Core/json").decode(files:getStringFromFile("member_portraits.json"))
    -- 仅阻断跨人的同名卡编辑继承与反向写回。保留本卡编辑及同一球员的其他赛季。
    local unrelated = {
        [3050404]=6420005, [4050404]=6420005, [3050605]=6250002,
        [4050605]=6250002, [3070708]=6260003, [4070708]=6260003,
        [3100509]=6060005, [3020301]=6460003, [4020301]=6460003,
        [3090511]=6150011, [4090511]=6150011
    }
    for _, module in ipairs({"Datas/Member", "Datas/Member_2"}) do
        local data = require(module)
        for id, card in pairs(data) do
            if unrelated[id] and card.old_id == unrelated[id] then card.old_id = 0 end
            if (id == 3020109 or id == 4020109) and card.pic == "GAOL" then
                card.pic, card.portrait = "unknown", "unknown_por"
            end
            local pic = pics[tostring(id)]
            if not pic and type(card) == "table" and card.portrait == "unknown_por" and card.pic
                and card.pic ~= "unknown" and not tostring(card.pic):match("^TONGYONG")
                and files:isFileExist("bust/bust_" .. card.pic .. ".png") then
                pic = card.pic
            end
            if pic then
                card.pic = pic
                -- 没有白球衣版本时走原生 Member_getBust，避免 unknown_por 遮住已补的图。
                card.portrait = files:isFileExist("bust/bust_" .. pic .. "_por.png") and (pic .. "_por") or "0"
            end
        end
    end
    -- 6104ad8e 与 20b5d989 还有直接拼接路径的入口。先由原函数选择自选、裁剪及目录，
    -- 只给第二目录缺失的同键半身像回退，不替换已有的不同画稿。
    local function resolveBust(path)
        if type(path) == "string" and path:match("^bust_2/bust_[^/]+%.png$") and not files:isFileExist(path) then
            local fallback = path:gsub("^bust_2/", "bust/")
            if files:isFileExist(fallback) then return fallback end
        end
        return path
    end
    for _, method in ipairs({"getClipBustFilePath", "getBustFilePath", "getMemberPicXijiaFirst", "getMemberClipBust"}) do
        local original = editorMgr[method]
        if original then
            editorMgr[method] = function(self, ...)
                return resolveBust(original(self, ...))
            end
        end
    end
    local originalPic = Member_getPic
    if originalPic then
        Member_getPic = function(...) return resolveBust(originalPic(...)) end
    end

    -- 仅在图鉴属性页显示对应关系，保留原卡名和自定义名。
    local member = require("Scenes/Main/SubPanel/Editor/EditorMemberInfo")
    -- MainTopWidget (71d4b1bb) 复用同一标题。只缩小超出两侧按钮之间空位的文字。
    local function catalogTitle(panel, title)
        panel.mainController:setReturnBarTitle(title)
        local label = panel.mainController.scene.topWidget.lbTitle
        panel._catalogScale = panel._catalogScale or label:getScale()
        local width = math.max(1, label:getContentSize().width)
        label:setScale(math.min(panel._catalogScale, VisibleRect:width() * 0.54 / width))
    end
    local showMember = member.handlerEditorMemberInfo
    member.handlerEditorMemberInfo = function(self, resp)
        showMember(self, resp)
        local data = resp.data
        if data.realName and data.realName ~= "" and data.realName ~= data.name then
            catalogTitle(self, data.realName)
        end
    end
    local coach = require("Scenes/Main/SubPanel/Coach/CoachLayer")
    -- 原面板将升上限入口和打法风格同时隐藏。只让已获精修资格的教练使用原按钮。
    local showCoachInfo = coach.showCoachInfo
    if showCoachInfo then
        coach.showCoachInfo = function(self, ...)
            showCoachInfo(self, ...)
            local info = self._coachInfo
            if self._isAttrMode or not info or info.style ~= 0 or info.inBreakLv ~= true then return end
            local function child(key) return lmgr:getChildByName(self.panelInfo, "Image_style" .. key) end
            local style = child("")
            style:setZOrder(10000)
            style:setVisible(true)
            child(".Label_coachStyle"):setString(langMgr:get("coach.style.0"))
            child(".Label_stage"):setVisible(true)
            local stage = child(".Label_caochStage")
            stage:setVisible(true)
            stage:setString(langMgr:get(string.format("coach.advance.%s", info.breakStar)))
            local btn = child(".Button_advance")
            btn:setVisible(true)
            btn:addTouchEventListener(function(_, event)
                if event == ccui.TouchEventType.began then
                    amgr:playEffect(Sounds.ui_btnClick)
                elseif event == ccui.TouchEventType.ended and self._coachInfo == info then
                    self.mainController:pushPanel(Interfaces.CoachAdvance, info.id, info)
                end
            end)
        end
    end
    -- 没有本次折算的确认凭据时只展示试算，旧两参请求不执行退役。
    local setupTutor, showStudent, teach = coach.setupTutorPanel, coach.showTutorDetailInfo, coach.onTechStudent
    if setupTutor and showStudent and teach then
        local function tutorNotice(self, enabled)
            local function child(key) return lmgr:getChildByName(self._tutorWidget, "Panel_mask." .. key) end
            local before, name, after = child("Label_msg_1"), child("Label_name"), child("Label_msg_2")
            before:setString(enabled and "确认传承后，" or "传承试算，")
            after:setString(enabled and "将退役" or "不会退役")
            Node_align({child("Image_icon"), before, name, after}, Point.create(360,76), Point.create(0.5,0.5))
        end
        local toggle = coach.showTutor
        function coach:showTutor(...)
            toggle(self, ...)
            if not tolua.isnull(self._tutorWidget) and not self._tutorWidget:isVisible() then
                if not tolua.isnull(self._memberSelectorWidget) then self._memberSelectorWidget:removeFromParent() end
                self._tutorWidget:removeFromParent()
                self._tutorWidget, self._memberSelectorWidget, self._selectedStudentId, self._techCoach = nil, nil, nil, nil
            end
        end
        coach.setupTutorPanel = function(self, ...)
            setupTutor(self, ...)
            if not self._studentList or tolua.isnull(self._tutorWidget) then return end
            if not self._studentList[1] then
                lmgr:getChildByName(self._tutorWidget, "Panel_selected.Label_tip"):setString("暂无可试算的金色教练")
            elseif not self._studentList[1].previewOnly then return end
            tutorNotice(self, false)
        end
        coach.showTutorDetailInfo = function(self, row)
            -- 原方法每次向空头像按钮追加贴图，切换学员前移走上一张。
            if row and row.previewOnly and not tolua.isnull(self._tutorWidget) then
                lmgr:getChildByName(self._tutorWidget, "Panel_info.Button_member_bust"):removeAllChildren()
            end
            showStudent(self, row)
            if row and row.previewOnly and not tolua.isnull(self._tutorWidget) then
                tutorNotice(self, row.teachToken)
                lmgr:getChildByName(self._tutorWidget, "Panel_info.Button_train"):setTitleText(row.teachToken and "传承" or "试算说明")
            end
        end
        coach.onTechStudent = function(self, sender, event)
            if self._techCoach and self._techCoach.previewOnly then
                if event == ccui.TouchEventType.ended then
                    local row, mentor, widget = self._techCoach, self._coachInfo, self._tutorWidget
                    if row.teachToken then
                        if not mentor or tolua.isnull(widget) then return end
                        local id, target = mentor.id, row.coachId
                        local function current()
                            return not tolua.isnull(widget) and widget:isVisible() and self._tutorWidget == widget and self._coachInfo == mentor
                                and self._techCoach == row and tonumber(self._selectedStudentId) == tonumber(target)
                                and mentor.id == id and row.coachId == target
                        end
                        local teacher = editorMgr and editorMgr:getCoach(id, mentor.name)
                        local student = editorMgr and editorMgr:getCoach(target, row.name)
                        -- 原确认框只有 280 × 100，长句会被下方按钮遮挡。
                        local function label(edited, fallback)
                            local name = edited and edited.name ~= "" and edited.name or fallback
                            return (name:gsub("<", "＜"):gsub(">", "＞"))
                        end
                        local prompt = string.format(
                            '<font color="#ffe393" size="19">导师%s永久退役</font><br/>' ..
                            '<font color="#ffffff" size="18">学员%s升至%d级，余%d经验</font><br/>' ..
                            '<font color="#ffffff" size="19">免消耗也会退役，确认传承？</font>',
                            label(teacher, mentor.name), label(student, row.name), row.toLv, row.toExp)
                        require("Scenes/CommonLayers/MessageDialog").create(prompt, function()
                            if not current() then return end
                            cmgr:send(function(resp)
                                local d = resp and resp.data
                                if not current() or not d or d.previewOnly ~= false or d.teacherId ~= id or d.coachId ~= target then return end
                                if self._coachIds then
                                    local ids = {}
                                    for _, old in ipairs(self._coachIds) do
                                        if tonumber(old) ~= tonumber(id) then ids[#ids+1] = old end
                                    end
                                    self._coachIds = ids
                                end
                                self:handlerTechStudent(resp)
                            end, actions.coachTeach, id, target, row.teachToken)
                        end)
                        return
                    end
                    if row.teachBlock then return smgr:showTip(row.teachBlock) end
                    local overflow = tonumber(self._techCoach.overflowExp) or 0
                    local note = overflow > 0 and ("溢出" .. overflow .. "经验，不折书。")
                        or ("升级后余" .. (tonumber(self._techCoach.toExp) or 0) .. "经验。")
                    smgr:showTip("经验合计，培养逐项取高。" .. note)
                end
                return
            end
            return teach(self, sender, event)
        end
    end
    local showCoach = coach.onGetPlayerCoachInfo
    coach.onGetPlayerCoachInfo = function(self, resp)
        -- 选技后原面板清空进度控件并重排 LV 图标。让同一次重绘重新挂载数字。
        if not self._isAttrMode and not self.progressExp and self.lbCoachLv then
            self.lbCoachLv:removeFromParent()
            self.lbCoachLv = nil
        end
        showCoach(self, resp)
        if self._isAttrMode then
            local aliases = resp.data.aliases
            catalogTitle(self, aliases and #aliases > 0 and table.concat(aliases, "、") or langMgr:get("top.title.coach"))
        end
    end
    for _, panel in ipairs({member, coach}) do
        local exit = panel.onExit
        panel.onExit = function(self, ...)
            if self._catalogScale then
                self.mainController.scene.topWidget.lbTitle:setScale(self._catalogScale)
                self._catalogScale = nil
            end
            return exit(self, ...)
        end
    end
    local setup = editor.setupUI
    editor.setupUI = function(self, ...)
        setup(self, ...)
        local ok, err = pcall(function()
            local list = lmgr:getChildByName(self._Widget, "ScrollView")
            local size = list:getContentSize()
            local x, y = list:getPosition()
            local h = 46
            list:setContentSize(Size.create(size.width, size.height - h))
            list:setPosition(Point.create(x, y - h))
            list:jumpToTop()
            local bar = ccui.Layout:create()
            bar:setContentSize(Size.create(size.width, h - 4))
            bar:setPosition(Point.create(x, y - h + 3))
            bar:setBackGroundColorType(1)
            bar:setBackGroundColor(cc.c3b(30, 93, 139))
            local label = ccui.Text:create("啦啦队图鉴    ›", "Arial", 23)
            label:setPosition(Point.create(size.width / 2, (h - 4) / 2))
            bar:addChild(label)
            self._Widget:addChild(bar, 12)
            bar:setTouchEnabled(true)
            bar:addTouchEventListener(function(_, event)
                if event ~= ccui.TouchEventType.ended then return end
                cmgr:send(function(resp)
                    local ids = resp.data and resp.data.cheerIds
                    if ids and #ids > 0 then
                        ids.catalog = true
                        self.mainController:pushPanel(Interfaces.FootballLayer, ids[1], ids)
                    end
                end, actions.editorBaseInfo)
            end)
            print("[CATALOG] cheer ready")
        end)
        if not ok then print("[CATALOG] " .. tostring(err)) end
    end
    local show = football.showMessage
    football.showMessage = function(self, ...)
        show(self, ...)
        if not (self.babyIds and self.babyIds.catalog) then return end
        local function hide(root, name)
            local button = lmgr:getChildByName(root, name)
            if button then button:setVisible(false) end
        end
        hide(self._topWidget, "Button_upgrade")
        hide(lmgr:getChildByName(self.panelDetail, "Image_tlt"), "Button_fire")
        for _, item in pairs(self._subWidget) do hide(item, "Button_up") end
        print("[CATALOG] cheer detail " .. tostring(self.tag))
    end
end

-- 两个原包的一键面板按旧的固定声望单价算次数，单次面板用服务端报价。
-- 保留原来的免费、钻石及次数上限，按钮标题与点击发送共用 trainTimes。
local function patchTrainingPrice(mod, coach)
    if type(mod) ~= "table" or mod.__trainingQuote or type(mod.setupFastTrainPanel) ~= "function" then return end
    mod.__trainingQuote = true
    -- 41961a2a 初始化时缓存了主值和颜色。换推荐后，原回调只会重取培养值和技能说明。
    if not coach and type(mod.onUpdateTrainMember) == "function" then
        local update = mod.onUpdateTrainMember
        local attrs = {"hp", "att", "kick", "pass", "def", "keep", "intercept", "resist"}
        mod.onUpdateTrainMember = function(self, id, ...)
            if id == self.memberId and self.member and self.attrList then
                local colors = require("Datas/PowerMax")
                for i, key in ipairs(attrs) do
                    local field, value = self.attrList[i], tonumber(self.member[key])
                    if field and value and field.base ~= value then
                        field.base = value
                        field.color = (i == 1 and colors.getHpColor or colors.getAttributeColor)(value)
                    end
                end
            end
            return update(self, id, ...)
        end
    end
    local setup = mod.setupFastTrainPanel
    mod.setupFastTrainPanel = function(self, panel, ...)
        local result = setup(self, panel, ...)
        local data = coach and self._coachInfo or self.member
        local button = lmgr:getChildByName(panel, "Button_train")
        if not button or not data then return result end
        local free = tonumber(coach and data.normalCoachTrain or data.freeNormalTrain) or 0
        if free > 0 then
            button:setEnabled(true)
            button:setBright(true)
            return result
        end
        local unit = tonumber(coach and data.trainZanCost or (data.normalTrainCost or {}).cost)
        if not unit or unit <= 0 then
            button:setEnabled(false)
            button:setBright(false)
            return result
        end
        local points = math.max(0, tonumber(gmgr.user.point) or 0)
        local n = math.min(coach and 10 or 50, math.floor(points / unit))
        button.trainTimes = n
        button:setTitleText(langMgr:get(coach and "coachAttrDetail.trainTimes" or "playerAttrDetail.trainTimes", n))
        button:setEnabled(n > 0)
        button:setBright(n > 0)
        local cost = lmgr:getChildByName(panel, "Button_train.Label_cost")
        local icon = lmgr:getChildByName(panel, "Button_train.Image_res")
        cost:setString(tostring(n * unit))
        Node_align({icon, cost}, Point.create(73.5, 61), Point.create(0.5, 0.5))
        return result
    end
end

-- 011e0580 第二黄会摘下球员，只有非玩家一方会自动补位。原阵返回和跳过比赛
-- 都可能直接开始下一攻。只把仍空缺的前锋线交给原版 Match.startRound 处理。
local function patchRedForward(mod)
    if type(mod) ~= "table" or mod.__redForward or type(mod.startRound) ~= "function" then return end
    local start = mod.startRound
    local forward = require("match/util/MatchConstants").FOWARD
    mod.startRound = function(self, ...)
        local team = self.hostTeam.teamFlag == 1 and self.hostTeam or self.guestTeam
        local line = team and team.teamFlag == 1 and team.lineList and team.lineList[forward]
        if not self.redCarPlayer and line and #line == 0 then
            for _, p in ipairs(team.players) do
                if p.hasRedCar and p.line == forward then
                    self.redCarPlayer = p
                    break
                end
            end
        end
        return start(self, ...)
    end
    mod.__redForward = true
end

-- 两版 9199d239:540–602 按有符号分差倒推开局进度。实际只累计正净胜球。
-- 正常增长仍走原动画。输球、超出目标或无公会时，只修正结果层读数。
local function patchGroupResult(mod)
    if not mod or mod.__groupProgressPatched then return end
    local original = mod.setUnionsExtremeResult
    if type(original) ~= "function" then return end
    mod.__groupProgressPatched = true
    mod.setUnionsExtremeResult = function(self, panel, data)
        original(self, panel, data)
        local home, away = self.controller:getHostAndGuestScore()
        local net = home - away
        if net >= 0 and data.process >= net and data.process <= data.maxProcess then return end
        local percent = math.floor(math.min(1, data.process / data.maxProcess) * 100)
        local label = lmgr:getChildByName(panel, "Label_progress")
        label:unscheduleUpdate()
        label:setString(percent .. "%")
        lmgr:getChildByName(panel, "ProgressBar_unions"):setPercent(percent)
        if data.process < net then
            lmgr:getChildByName(panel, "lb_reward"):setString(langMgr:get("unions.extreme.progressAdd", 0))
        end
    end
end

-- 备战原界面只在客队栏放主帅。我方沿用同一头像框，战术按钮仍由原界面管理。
local function patchHomeCoach(control)
    if type(control) ~= "table" or control.__homeCoach or type(control.updateFormationData) ~= "function" then return end
    control.__homeCoach = true
    local update = control.updateFormationData
    local function refresh(self, team)
        local host, guest = self.panelAttInfo, self.panelDefInfo
        if not host or not guest then return end
        local icon = lmgr:getChildByName(host, "Button_icon")
        local box = self._homeCoachPanel
        if not icon then return end
        local coach
        if team and team.isSelf ~= false and team.isSelf ~= 0 and
            self.prepareInfo.type ~= Formation_type.lookFormation then
            for _, row in ipairs(team.coachs or {}) do
                if tonumber(row.appointType or row.type) == 1 and (row.coachId or row.id) then
                    coach = row
                    break
                end
            end
        end
        if box then
            box:setVisible(false)
            if self._homeCoachPic then
                self._homeCoachPic:removeFromParent()
                self._homeCoachPic = nil
            end
            icon:setVisible(true)
        end
        if not coach then return end
        if not box then
            local template = lmgr:getChildByName(guest, "Panel_coach")
            if not template then return end
            box = template:clone()
            box:setName("Panel_home_coach")
            box:setTouchEnabled(false)
            box:setScale(0.8)
            box:setPosition(Point.create(18, 1))
            local bg = lmgr:getChildByName(box, "Image_bg")
            bg:setPositionX(42.5)
            bg:setScaleX(0.78)
            host:addChild(box, 1)
            self._homeCoachPanel = box
        end
        local id = coach.coachId or coach.id
        local pic = Coach_getPic(id, coach.name, coach.pic, coach.quality, coach.teamBadge ~= "" and coach.teamBadge or nil)
        pic:setScale(0.6)
        pic:setPosition(Point.create(42.5, 22))
        box:addChild(pic, 0)
        self._homeCoachPic = pic
        local label = lmgr:getChildByName(box, "Label_name")
        local info = editorMgr:getCoach(id, coach.name)
        label:setString(info.name or coach.name)
        label:setScale(math.min(1, 64 / math.max(1, label:getContentSize().width)))
        Node_align({lmgr:getChildByName(box, "Image_icon"), label}, Point.create(42.5, 11), Point.create(0.5, 0.5), 2)
        local level = lmgr:getChildByName(box, "Label_lv")
        level:setString("Lv." .. tostring(coach.lv or coach.level or ""))
        level:setVisible((tonumber(coach.lv or coach.level) or 0) > 0)
        icon:setVisible(false)
        box:setVisible(true)
    end
    -- PrepareScene 由场景管理器直接创建。441ec2bc 在原生两栏布局之前统一更新阵容。
    control.updateFormationData = function(self, data, ...)
        local result = update(self, data, ...)
        if self.scene then refresh(self.scene, data.attTeam) end
        return result
    end
end

-- 保存阵容常带字符串卡号。原包按数字查羁绊，补同一个对象的索引，保留比赛和换人使用的原编号。
local function patchPrepareFriends(control)
    if type(control) ~= "table" or control.__friendKeys or type(control.setPlayerData) ~= "function" then return end
    control.__friendKeys = true
    local setPlayers = control.setPlayerData
    control.setPlayerData = function(self, members, isSelf, ...)
        local ret = setPlayers(self, members, isSelf, ...)
        local map = isSelf and self.attPlayerIdMap or self.defPlayerIdMap
        for _, row in pairs(members or {}) do
            local card = map and map[row.id]
            if card then
                local id = tonumber(row.id)
                if id and id > 0 and not map[id] then map[id] = card end
                -- 原版 showTeamSkill 会让空字符串也覆盖关系星标。
                if card.teamBadge == "" then card.teamBadge = nil end
            end
        end
        return ret
    end
end

-- 两个列表都把本行姓名当作按钮索引，同名版本必须用不同键。
local function patchMarketButtons(market)
    if type(market) ~= "table" or market.__rowId then return end
    market.__rowId = true
    local function bind(method, parent, tag, prefix)
        local draw = market[method]
        if type(draw) ~= "function" then return end
        market[method] = function(self, cell, member, ...)
            local ret = draw(self, cell, member, ...)
            if member and member.id and self.nameIdMap then
                local panel = lmgr:getChildByName(cell, parent)
                local button = panel and lmgr:getChildByTag(panel, Tag[tag])
                if button then
                    local key = prefix .. tostring(member.id)
                    button:setName(key)
                    self.nameIdMap[key] = member
                end
            end
            return ret
        end
    end
    bind("setupMarketPlayerCard", "Image_bg", "buyButton", "Btn_market_buy_id_")
    bind("setupReservedMemberItem", "Panel_player", "reservedButton", "Btn_reserved_id_")
end

-- 旧版服务曾允许空球员完成继承。缺档时保留完成标志，不借用模板球员冒名。
local function patchKeeperAnimation(layer)
    if type(layer) ~= "table" or not layer.run or layer._fixedRestoreSkill then return end
    layer._fixedRestoreSkill = true
    local run = layer.run
    local function view(source, key, value)
        return setmetatable({[key] = value}, {__index = source})
    end
    layer.run = function(self, args, ...)
        -- 59c69e95。徽记替换溃败后，回血和击溃回调要观察同一次射门，不改引擎的原技能。
        local anim = args and args.shootAnimInfo
        local shot = anim and anim.shootInfo
        local mgr = shot and shot.shooter and shot.shooter.skillmgr
        local old = mgr and mgr.activeSkill
        local action = old and old.info and old.info.action
        if type(action) == "string" and (action:match("^BLCS_KB") or action:match("^DGJG_KB"))
            and shot.result and shot.shooterOpt == "Skill" and mgr.newActiveSkill and mgr.newActiveSkill.info
            and self.player and self.player.controller and self.player.controller.equipFJJHJ then
            local shooter = view(shot.shooter, "skillmgr", view(mgr, "activeSkill", mgr.newActiveSkill))
            args = view(args, "shootAnimInfo", view(anim, "shootInfo", view(shot, "shooter", shooter)))
        end
        return run(self, args, ...)
    end
end

local function patchRefinePanel(layer)
    if not layer or not layer.showAdvanceSkill or layer.__refineCaption then return end
    layer.__refineCaption = true
    local show = layer.showAdvanceSkill
    layer.showAdvanceSkill = function(self, ...)
        show(self, ...)
        local data = self.coachAdvanceInfo
        local panel = lmgr:getChildByName(self.panelDetail, "panel_bottom")
        local function child(key) return lmgr:getChildByName(panel,key) end
        local phase = tonumber(data.minLv) == 40
        local available = #(data.breakSkills or {}) > 0
        child("Image_top.Label_grade_tip"):setString(phase and "阵型技能觉醒" or "打法技能觉醒")
        for _,key in ipairs({"Label_coachName", "Label_coachName_0", "Label_coachStyle", "Label_coachStyle_2"}) do
            child(key):setVisible(available)
        end
        if available then
            child("Label_coachStyle_2"):setString(phase and "方向的阵型技能附加效果" or "方向的打法技能附加效果")
        end
        child("Label_coachStyle_3"):setString(available and "点击技能图标查看详情" or
            (phase and "本次提高等级上限，阵型觉醒暂未开放" or "本次提高等级上限，暂无可选打法"))
    end
end

-- 原包没有传奇10号的独立立绘。沿用2.0入口合影，不替换球员或号码。
local function hallPortrait(widget, number)
    if tonumber(number) == 10 then
        widget:loadTexture("ui/FamousHall/Legendplayers/all.png", ccui.TextureResType.localType)
    end
end

local function patchHallDetail(layer)
    if not layer or not layer.setupView or layer.__hallGuard then return end
    layer.__hallGuard = true
    local view = layer.setupView
    layer.setupView = function(self, ...)
        local base = self._baseMessage
        if not base.pendingTargets then return view(self, ...) end
        -- 目标编号无对应模板时不能传给原生大图函数。保留原控件、球员选择和已有记录。
        local function child(key) return lmgr:getChildByName(self._PanelLegend,key) end
        local portrait = child("Image_player")
        if tonumber(base.number) == 10 then
            hallPortrait(portrait,base.number)
        else
            portrait:loadTexture(string.format("ui/FamousHall/NewFamousplayers/%d.png",base.number))
        end
        portrait:setScale(0.33)
        child("Image_king_tlt.Label_king_name"):setVisible(false)
        child("Image_king_tlt.Label_king_tlt"):setString(string.format("传奇%s号",base.number))
        self:setupSubButtonClick()
        if not self._member.hasAddMember then
            local old = child("Image_button_player"):getChildByTag(200)
            if old then old:removeFromParent() end
            self._refreshPlayer = true
        end
        self:setupMemberItem()
        local player = child("Image_button_player")
        local plus = player:getChildByTag(1234)
        if plus then plus:removeFromParent() end
        local function insert(box, sprite, tag)
            local old = box:getChildByTag(tag)
            if old then old:removeFromParent() end
            box:addChild(sprite)
            sprite:setTag(tag)
            sprite:setPosition(Point.create(box:getContentSize().width/2,box:getContentSize().height/2))
        end
        if not self._member.hasAdd then
            player:loadTexture("common/member_bg_reborn.png", ccui.TextureResType.localType)
            child("Image_button_player.Image_27"):loadTexture("common/famous_bg_player.png", ccui.TextureResType.localType)
            insert(player,cc.Sprite:create("ui/FamousHall/player_unadd.png"),1234)
        end
        child("Image_button_player.Button_player"):addTouchEventListener(handler(self,self.onButtonPlayerClick))
        local localHall = base.localInheritance
        local done = tonumber(self._hasDone) == 1
        local button = child("Button_wake_up")
        button:setVisible(localHall and not done or false)
        if localHall and not done then
            button:loadTextures("glory_btn_enter.png","glory_btn_enter_down.png","glory_btn_enter_down.png",ccui.TextureResType.plistType)
            button:addTouchEventListener(handler(self,self.onButtonAwakeClick))
        end
        child("Button_pre_awake"):setVisible(false)
        child("Image_admire_tlt.Label_admire_tlt"):setString(done and "已继承" or "继承目标")
        local count = child("Image_admire_tlt.Label_admire_count")
        count:setVisible(true)
        count:setString(tostring(self._hasAddCount).."/4")
        Node_adaptivePos(child("Image_admire_tlt.Label_admire_tlt"),count,20)
        local names = {self._coach.hasAdd and "已登记" or base.coachName,
            self._preCoach.hasAdd and "已登记" or (localHall and "登记私教" or "待确认"),
            self._cheer.hasAdd and "已登记" or (localHall and "登记队员" or "待确认"),
            self._taskState == 1 and "已完成" or "查看任务"}
        for i=1,4 do
            local box = child("Image_admire_"..i)
            box:loadTexture("common/bg_item.png",ccui.TextureResType.localType)
            local name = lmgr:getChildByName(box,"Label_name")
            name:setString(names[i])
            name:setVisible(true)
            local title = lmgr:getChildByName(box,"Label_tlt")
            title:setString(langMgr:get("legend.tip.title"..i))
            title:setPositionX(box:getContentSize().width/2)
            local bust
            if i == 1 then
                bust = Coach_getBustWithBackgournd(base.coachId,base.coachName,base.coachPic,6)
            elseif localHall and i == 2 then
                bust = PriCoach_getBustWithBackgournd(base.sijiaoId,base.sijiaoName,base.sijiaoPic1,6)
            elseif localHall and i == 3 then
                bust = Cheers_createBust(base.lalaNameId,base.lalaPic1,base.lalaPic2,6)
            end
            local caption = localHall and ({base.coachName,base.sijiaoName,base.lalaName})[i]
            if bust then
                insert(box,bust,200)
                if caption then
                    title:setString(caption)
                    if title:getContentSize().width > 147 then title:setScale(147/title:getContentSize().width) end
                end
            else
                local label = require("Components/Label").createTTF({text=caption or names[i],size=19,outline=1,x=0,y=0,color=Color.createFromHex("#ffffff")})
                insert(box,label,200)
                name:setVisible(caption ~= nil)
            end
        end
        -- 任务栏只展示服务端登记进度，刷新时替换旧行。
        local first = child("Image_admire_1")
        for index=1,4 do
            local tag = 3100+index
            local old = first:getChildByTag(tag)
            if old then old:removeFromParent() end
            local task = localHall and self._tasks and self._tasks[index]
            if task then
                local complete = task.taskdoneNum >= task.taskNeedNum
                local target = index <= 2 and "进化  "..task.taskName or task.taskName.."首发并完赛"
                local status = complete and "已完成" or (index <= 2 and (task.learned and "点目标成就登记" or "需先学会分支") or "待完赛")
                local label = require("Components/Label").createTTF({text=target.."    "..status,
                    size=24,outline=1,x=0,y=0,color=Color.createFromHex(complete and "#a8ea98" or "#ffe393")})
                label:setAnchorPoint(Point.create(0,0.5))
                label:setPosition(Point.create(10,-64-index*49))
                first:addChild(label,1,tag)
            end
        end
    end
    for _,key in ipairs({"onButtonPreCoachClick","onButtonCheerClick","onButtonMissionClick"}) do
        local origin = layer[key]
        local mission = key == "onButtonMissionClick"
        layer[key] = function(self, widget, event)
            if not self._baseMessage.pendingTargets then return origin(self,widget,event) end
            if event == ccui.TouchEventType.ended then
                local rows = {}
                if mission then
                    for _,task in ipairs(self._tasks or {}) do
                        rows[#rows+1] = string.format("%s %s/%s",task.taskName,task.taskdoneNum,task.taskNeedNum)
                    end
                end
                smgr:showTip(#rows > 0 and table.concat(rows,"  ") or "继承资料待确认，已保留进度")
            end
        end
    end
    -- 原包成功页依赖独立传奇大图。三套本地继承共用同一份服务端预览，
    -- 完成后重读详情，不用控件里的计数推断是否已经发放。
    local function hallPrompt(self, message, fn)
        local base = self._baseMessage
        require("Scenes/CommonLayers/MessageDialog").create(message, function()
            if not tolua.isnull(self) and self._baseMessage == base and not tolua.isnull(self._PanelLegend) then fn() end
        end)
    end
    local function submit(self, action, ...)
        local base = self._baseMessage
        cmgr:send(function(resp)
            if tolua.isnull(self) or self._baseMessage ~= base or tolua.isnull(self._PanelLegend) then return end
            if action == actions.newLegendAwake then smgr:showTip("传奇继承完成，原角色已保留") end
            self:reqgetLegendsInfo()
        end, action, ...)
    end
    local awaken = layer.onButtonAwakeClick
    function layer:onButtonAwakeClick(widget,event)
        local base = self._baseMessage
        if not base.localInheritance then return awaken(self,widget,event) end
        if event ~= ccui.TouchEventType.ended or tonumber(self._hasDone) == 1 then return end
        if self._hasAddCount ~= 4 then return smgr:showTip("请先登记球员、教练、私教、啦啦队并完成任务") end
        cmgr:send(function(resp)
            if tolua.isnull(self) or self._baseMessage ~= base or tolua.isnull(self._PanelLegend) then return end
            local d = resp.data
            if not d or not d.confirmToken then return smgr:showTip("请重新核对继承条件") end
            local msg = string.format('<font color="#ffe393" size="18">传奇%d号  +30升至+40</font><br/>' ..
                '<font color="#ffffff" size="16">双神装、三支进化、%s</font><br/>' ..
                '<font color="#ffffff" size="16">保留角色，锁定登记与号码。确认？</font>', base.number,d.numSkill.name)
            hallPrompt(self,msg,function() submit(self, actions.newLegendAwake, base.number, d.confirmToken) end)
        end, actions.newLegendPreAwake, base.number)
    end
    local function localClick(self, kind)
        local base = self._baseMessage
        if tonumber(self._hasDone) == 1 then return smgr:showTip("该号码已继承，登记已锁定") end
        if not self._member.hasAdd then
            if kind ~= 1 then return smgr:showTip("请先登记同号码的转生球员") end
            if #(self._member.canAddMembers or {}) == 0 then return smgr:showTip("需同号转生完美球员，真实+22、面板+30") end
            return self:showPlayerPanel()
        end
        if kind == 5 then
            local nextIndex,rows = nil,{}
            for i,task in ipairs(self._tasks) do
                local done = task.taskdoneNum >= task.taskNeedNum
                rows[#rows+1] = task.taskName .. (done and "已完成" or "未完成")
                if not done and i <= 2 and task.learned then nextIndex = nextIndex or i end
            end
            if not nextIndex then return smgr:showTip(table.concat(rows,"  ")) end
            local msg = "免费登记进化「"..self._tasks[nextIndex].taskName.."」？继承后生效。"
            return hallPrompt(self,msg,function() submit(self, actions.newLegendAwakeScore,base.number,nextIndex) end)
        end
        local slot = ({self._member,self._coach,self._preCoach,self._cheer})[kind]
        if slot.hasAdd then
            return hallPrompt(self,"移除此项登记？原角色会保留。",function()
                if kind == 1 then self._refreshPlayer = true end
                submit(self, actions.newLegendDelItem,kind,base.number)
            end)
        end
        local candidates = slot.canAddSiJiaos or slot.canAddLaLas
        local id = kind == 2 and slot.addState == 2 and slot.pId or candidates and candidates[1] and candidates[1].pId
        local label = ({"球员","40级教练"..base.coachName,"私教"..base.sijiaoName,"啦啦队"..base.lalaName})[kind]
        if not id then return smgr:showTip("需要"..label.."，请检查持有和占用情况") end
        hallPrompt(self,"登记"..label.."？继承时保留原角色。",function()
            submit(self,actions.newLegendAddItem,kind,base.number,id)
        end)
    end
    for i,key in ipairs({"onButtonPlayerClick","onButtonCoachClick","onButtonPreCoachClick","onButtonCheerClick","onButtonMissionClick"}) do
        local origin = layer[key]
        local kind = i
        layer[key] = function(self,widget,event)
            if not self._baseMessage.localInheritance then return origin(self,widget,event) end
            if event == ccui.TouchEventType.ended then return localClick(self,kind) end
        end
    end
end

local function patchHallRecord(layer)
    if not layer or not layer.setSubItemStatus or layer.__hallGuard then return end
    layer.__hallGuard = true
    local point = layer.addYellowPoint
    layer.addYellowPoint = function(self, tip, banner)
        local panel = banner:getParent()
        hallPortrait(lmgr:getChildByName(panel,"Image_king"),lmgr:getChildByName(panel,"Button_enter"):getTag())
        return point(self, tip, banner)
    end
    local original = layer.setSubItemStatus
    layer.setSubItemStatus = function(self, record, panel)
        if record.incompleteRecord and not (record.member and record.member.hasAddMember) then
            local tip = lmgr:getChildByName(panel, "Image_bg_tip")
            tip:setVisible(true)
            local label = lmgr:getChildByName(tip, "Label_Name")
            label:setVisible(true)
            label:setString("已完成 · 球员记录缺失")
            return
        end
        -- 未核实的旧私教和啦啦队编号不能交给原版头像加载器。
        if record.BaseMessage.pendingTargets and tonumber(record.hasDone) ~= 1 then
            return
        end
        return original(self, record, panel)
    end
end

local function patchCrossPanels(name, panel)
    if type(panel) ~= "table" or panel.__crossUi then return end
    local prefix = "Scenes/Main/SubPanel/KfPVPMatch/KfPVPMatch"
    if name == prefix .. "Layer" then
        local setup, show, animate = panel.setup, panel.showReward, panel.showRewardAnim
        local function hidePreview(self)
            lmgr:getChildByName(self._topWidget, "Label_info_reward"):setVisible(false)
            self.imgRewardIconDiam:setVisible(false)
            self.imgRewardIconStar:setVisible(false)
            self.lbRewardDiam:setVisible(false)
            self.lbRewardStar:setVisible(false)
        end
        function panel:setup(...)
            setup(self, ...)
            if not self.currentRankData then hidePreview(self) end
        end
        function panel:showReward(items)
            -- The original layout contains two visible 999 samples when the list is empty.
            self.__rankUnavailable = self.currentRankData and
                self.currentRankData.rankRewardAvailable == false and (not items or #items == 0)
            if self.__rankUnavailable then return hidePreview(self) end
            lmgr:getChildByName(self._topWidget, "Label_info_reward"):setVisible(true)
            return show(self, items)
        end
        function panel:showRewardAnim(...)
            if not self.__rankUnavailable then return animate(self, ...) end
            -- The separate win streak button still uses the original claim endpoint.
            if self.currentRankData.hasReward then
                cmgr:send(handler(self, self.handlerRewardInfo), actions.KfPVPMatchReward)
            end
        end
    elseif name == prefix .. "Fight" then
        local setup = panel.setupOpponent
        function panel:setupOpponent(widget, row)
            setup(self, widget, row)
            -- A reused row may still contain the last opponent's rewards. The original
            -- formatter closes the bracket only when the final experience field is positive.
            local last
            local function reward(index, icon, amount)
                local label = lmgr:getChildByName(widget, "Label_win_rewad_" .. index)
                local present = (tonumber(amount) or 0) > 0
                label:setVisible(present)
                lmgr:getChildByName(widget, icon):setVisible(present)
                if present then last = label end
            end
            reward(2, "Image_icon_diamond", row.rankReward)
            reward(3, "Image_icon_score", row.energyReward)
            reward(4, "Image_icon_coachBook", row.winUpgradeReward)
            lmgr:getChildByName(widget, "Label_win_rewad_1"):setVisible(last ~= nil)
            if last and (tonumber(row.winUpgradeReward) or 0) <= 0 then
                local amount = (tonumber(row.energyReward) or 0) > 0 and row.energyReward or row.rankReward
                last:setString(tostring(amount) .. ")")
            end
        end
    elseif name == prefix .. "History" then
        local click, enter = panel.onBeatbackClick, panel.enterFight
        local function playable(row)
            return row and type(row.kfPlayerId) == "number" and row.kfPlayerId > 0
        end
        function panel:onBeatbackClick(sender)
            if playable(self.historys[sender.recordId]) then return click(self, sender) end
        end
        function panel:enterFight()
            if playable(self.historys[self.selectedRank]) then return enter(self) end
        end
    else
        return
    end
    panel.__crossUi = true
end

local function patchOwnedKing(panel, hall)
    if type(panel) ~= "table" or panel.__ownedKing then return end
    local merged = panel.memberActiveLegendCallback
    function panel:memberActiveLegendCallback(resp)
        if not (resp and resp.data and resp.data.alreadyOwned == true) then return merged(self, resp) end
        -- No signing animation or roster increment for a previously signed king.
        if hall then
            emgr:dispatchEvent(Events.LegendMerged, self._curLegenInfo.memberId)
            self:reqgetLegendsInfo()
        else
            emgr:dispatchEvent(Events.LittleKingMerged, self._playerData.memberId)
            self._isNeedAddPageView = false
        end
        self.mainController:popPanel()
    end
    panel.__ownedKing = true
end

local function sameGearStage(a, b)
    local function id(t)
        local p, n = tonumber(t and t.powerId), tonumber(t and t.armyId)
        if not p or not n then return end
        if n < 100 then n = p * 1000 + n end
        if math.floor(n / 1000) == p and n % 1000 >= 1 and n % 1000 <= 9 then return n end
    end
    local key = id(a)
    return key ~= nil and key == id(b)
end

local function patchGearSource(pd)
    if type(pd) ~= "table" or pd.__gearSourcePatched or not pd.onGoToPower then return end
    pd.__gearSourcePatched = true
    local go = pd.onGoToPower
    function pd:onGoToPower(sender, event)
        local row = event == ccui.TouchEventType.ended and self.dropSrouce
            and self.dropSrouce[sender:getTag()]
        if not row or tonumber(row.type) ~= 5 or row.open == false
            or (tonumber(row.choice) ~= 0 and tonumber(row.choice) ~= 1) then
            return go(self, sender, event)
        end
        local hint = {powerId=row.powerId, armyId=row.armyId, choice=tonumber(row.choice)}
        local direct = (tonumber(row.star) or 0) > 0
        local main = self.mainController
        local before = main.curSubPanel
        local result = go(self, sender, event)
        local nextPanel = main.curSubPanel
        if nextPanel and nextPanel ~= before and not tolua.isnull(nextPanel) then
            if direct and sameGearStage(nextPanel, hint) and nextPanel.__gearArgs then
                nextPanel.__gearArgs.gearChoice = hint.choice
            elseif not direct and main:getCurInterface() == Interfaces.InstanceChapter then
                nextPanel.__gearHint = hint
            end
        end
        return result
    end
end

local function patchGearPrepare(control)
    if type(control) ~= "table" or control.__gearPatched or not control.enterMatch then return end
    control.__gearPatched = true
    local enter = control.enterMatch
    function control:enterMatch(...)
        local p = self.prepareInfo
        if not p or p.type ~= Formation_type.instance or p.gearChoice == nil then
            return enter(self, ...)
        end
        cmgr:send(handler(self, self.handleEnterArmy), actions.armyEnter,
            p.powerId, p.armyId, self.curFormationId, p.gearChoice)
    end
end

local function patchPersonalGear(power)
    if type(power) ~= "table" or power.__gearPatched or not power.getArmyInfo then return end
    power.__gearPatched = true
    local init, attack = power.init, power.onAttack
    local info, quick, storm = power.getArmyInfo, power.reqBatchFight, power.reqStormFight
    local function selectable(panel)
        local chapter = tonumber(panel.powerId)
        return chapter == 2 or chapter == 3
    end
    function power:init(args)
        init(self, args)
        self.__gearArgs = args or {}
        local prior = self.mainController and self.mainController.curSubPanel
        local hint = prior and not tolua.isnull(prior) and prior.__gearHint
        if hint and sameGearStage(self, hint) then self.__gearArgs.gearChoice = hint.choice end
    end

    local function active(panel)
        return not tolua.isnull(panel) and panel.mainController
            and panel.mainController.curSubPanel == panel
    end
    local function choice(panel)
        return tonumber(panel._armyInfo and panel._armyInfo.gearChoice) == 1 and 1 or 0
    end
    local request
    local function button(panel)
        local enabled = panel._armyInfo and panel._armyInfo.canSwitchGear == true
        local btn = panel.__gearButton
        if enabled and not btn then
            local bar = lmgr:getChildByName(panel._widget, "Panel_drop")
            btn = ccui.Button:create()
            btn:loadTextures("btn_107_45_normal.png", "btn_107_45_down.png",
                "btn_107_45_hui.png", ccui.TextureResType.plistType)
            btn:setPosition(Point.create(190,24))
            btn:setTitleFontSize(19)
            btn:setTitleColor(Color.createFromHex("#0D2C3D"))
            btn:addTouchEventListener(function(_, event)
                if event ~= ccui.TouchEventType.ended or not active(panel)
                    or panel.__gearPending or panel._armyInfo.canSwitchGear ~= true then return end
                amgr:playEffect(Sounds.ui_btnClick)
                request(panel, 1 - choice(panel))
            end)
            bar:addChild(btn, 5)
            panel.__gearButton = btn
        end
        if btn then
            btn:setVisible(enabled == true)
            btn:setEnabled(not panel.__gearPending)
            btn:setTitleText(panel.__gearPending and "刷新中" or ("换副材 "..(choice(panel)+1).."/2"))
        end
    end
    request = function(panel, target)
        local ticket = {target=target}
        panel.__gearPending = ticket
        button(panel)
        -- HTTP 0/2、断网、坏包均不进业务回调。超时仅恢复原预览交互，不自动再请求。
        panel:runAction(cc.Sequence:create({cc.DelayTime:create(5), cc.CallFunc:create(function()
            if active(panel) and panel.__gearPending == ticket then
                panel.__gearPending = nil
                button(panel)
                if not panel._armyInfo then smgr:showTip("请返回后重新查看关卡") end
            end
        end)}))
        cmgr:send(function(resp)
            if not active(panel) or panel.__gearPending ~= ticket then return end
            panel.__gearPending = nil
            local data = resp and type(resp.data) == "table" and resp.data
            if data and type(data.drop) == "table" and data.canSwitchGear == nil
                and data.gearChoice == nil and target == 0 and not panel.__newGearServer then
                panel:handleArmyInfo(resp)
                button(panel)
                return
            end
            local n = 0
            for _, item in ipairs(data and type(data.drop) == "table" and data.drop or {}) do
                if type(item) == "table" and tonumber(item.type) == 5 then n = n + 1 end
            end
            if not data or not sameGearStage(panel, data) or tonumber(data.gearChoice) ~= target
                or n ~= 2 or (target == 1 and data.canSwitchGear ~= true) then
                button(panel)
                smgr:showTip("装备预览未更新，请重新查看关卡")
                return
            end
            if panel._widget then
                if panel._tipsDrop then
                    if panel._curSprGuang and not tolua.isnull(panel._curSprGuang) then
                        panel._curSprGuang:removeFromParent()
                    end
                    if not tolua.isnull(panel._tipsDrop) then panel._tipsDrop:removeFromParent() end
                    panel._tipsDrop, panel._curSprGuang = nil, nil
                end
            end
            panel:handleArmyInfo(resp)
            panel.__newGearServer = true
            panel.__gearArgs.gearChoice = target
            button(panel)
        end, actions.armyInfo, panel.powerId, panel.armyId, target)
    end
    function power:getArmyInfo()
        if not selectable(self) then return info(self) end
        -- 批量结算触发的回刷若撞上主动切换，继续请求最新选择，旧响应失效。
        local pending = self.__gearPending
        request(self, pending and pending.target or (tonumber(self.__gearArgs.gearChoice) == 1 and 1 or 0))
    end
    local function ready(panel)
        if panel.__gearPending or not panel._armyInfo then
            smgr:showTip("请等装备预览更新")
            return false
        end
        return true
    end
    function power:onAttack(sender, event)
        if not selectable(self) or event ~= ccui.TouchEventType.ended then return attack(self, sender, event) end
        if not ready(self) then return end
        if self._armyInfo.cost > gmgr.user.energy then return attack(self, sender, event) end
        gmgr:updateMaxArmyId(self.armyId)
        smgr:changeScene("Prepare", {type=Formation_type.instance, powerId=self.powerId,
            armyId=self.armyId, gearChoice=choice(self)})
    end
    function power:reqBatchFight(p, a, n)
        if not selectable(self) then return quick(self,p,a,n) end
        if not ready(self) or not sameGearStage(self, {powerId=p,armyId=a}) then return end
        gmgr:upgradeLock()
        cmgr:send(handler(self, self.reqBatchFightCallback), actions.powerBatchFight,
            p, a, n or 1, choice(self))
    end
    function power:reqStormFight(p, a, n)
        if not selectable(self) then return storm(self,p,a,n) end
        if not ready(self) or not sameGearStage(self, {powerId=p,armyId=a}) then return end
        cmgr:send(handler(self, self.reqStormFightCb), actions.powerStormFight, p, a, n, choice(self))
    end
end

local function patchRentOrders(controller)
    if type(controller) ~= "table" or controller.__rentOrders then return end
    local info, remove = controller.handlerRentInfo, controller.removeRentMember
    function controller:handlerRentInfo(resp)
        local data = resp.data
        local keys = {}
        local function save(id, rows)
            for _, row in ipairs(rows or {}) do
                if row.rentKey then keys[tostring(id) .. ":" .. row.order] = row.rentKey end
            end
        end
        save(gmgr.user.playerId, data.playerRent)
        for _, friend in ipairs(data.friendRent or {}) do save(friend.friendId, friend.rentList) end
        self.__rentOrdersBySlot = keys
        return info(self, resp)
    end
    function controller:removeRentMember(target, order)
        local key = (self.__rentOrdersBySlot or {})[tostring(target) .. ":" .. order]
        if not key then return remove(self, target, order) end
        cmgr:send(handler(self, self.handlerRentRemove), actions.friendRentRemove, target, order, key)
    end
    -- 984bc1d5 原回调会无条件清红点。按服务端实收回执刷新，并将领取绑定到打开时的余额。
    local circle, claim, got = controller.handlerCircleInfo, controller.getFriendCircleReward, controller.handlerCircleReward
    function controller:handlerCircleInfo(resp)
        self.__praiseVersion = resp.data.praiseVersion
        return circle(self, resp)
    end
    function controller:getFriendCircleReward()
        if self.__praiseVersion == nil then return claim(self) end
        cmgr:send(handler(self, self.handlerCircleReward), actions.friendGetFriendCircleReward, self.__praiseVersion)
    end
    function controller:handlerCircleReward(resp)
        local d = resp and resp.data
        if not (d and d.claimedEnergy ~= nil) then return got(self, resp) end
        local left = tonumber(d.pendingPraiseEnergy) or 0
        gmgr.user.hasEnergyReward = left > 0
        emgr:dispatchEvent(Events.showTip)
        local msg = "点赞奖励已结算"
        if d.claimedEnergy > 0 then msg = "领取体力"..d.claimedEnergy
        elseif left > 0 then msg = "体力已满" end
        if left > 0 then msg = msg.."，待领取"..left end
        smgr:showTip(msg)
        self:getCircleOfFriend()
    end
    controller.__rentOrders = true
end

local function patchRankingShop(panel)
    if type(panel) ~= "table" or panel.__clearEmptySlots then return end
    local show, buy = panel.showShopItem, panel.handlerBuyItem
    local setupItem = panel.setupShopItem
    function panel:setupShopItem(index, item)
        setupItem(self, index, item)
        local tile = self._widget:getChildByTag(10001 + index)
        if not tile or not item.info then return end
        -- The original gift icon is shared by every study material. Its zero-count label says unlimited.
        if item.hasBuy and item.info.type == DropItem.skillStudy then
            local remaining = tile:getChildByTag(10002)
            if remaining then remaining:setVisible(false) end
        end
        local id = tonumber(item.itemId)
        if id and id >= 9101 and id <= 9104 and item.info.name then
            local size = tile:getContentSize()
            local label = require("Components/Label").createTTF({
                text=item.info.name, size=19, outline=1, x=0, y=0, color=Color.createFromHex("#ffffff")
            })
            tile:addChild(label, 1001)
            label:setPosition(Point.create(size.width/2, size.height-7))
        end
    end
    function panel:showShopItem(items, cost)
        -- The original panel only repaints rows that are present in the response.
        for i = 1, 6 do
            local present = items[i] ~= nil
            if not present then Node_removeAllChildrenByTag(self._widget, 10001 + i) end
            for _, prefix in ipairs({"Image_cost_type_", "Label_rank_cost_", "Button_rank_buy_", "Image_mask_", "Label_has_buy_"}) do
                if not present or prefix == "Image_cost_type_" or prefix == "Label_rank_cost_" then
                    local node = lmgr:getChildByName(self._widget, prefix .. i)
                    if node then node:setVisible(present) end
                end
            end
        end
        return show(self, items, cost)
    end
    function panel:handlerBuyItem(resp)
        local item, data = self.itemList[self.buyItemIndex], resp.data
        if item and data.drop and data.drop[1] and data.hasBuy ~= nil then
            item.hasBuy = data.hasBuy == true or data.hasBuy == 1
        end
        return buy(self, resp)
    end
    panel.__clearEmptySlots = true
end

local function patchRankFights(panel)
    if not panel or panel.__rankRows or not panel.setupOpponent or not panel.updateOpponent then return end
    local setup, refresh = panel.setupOpponent, panel.updateOpponent
    panel.__rankRows = true
    function panel:updateOpponent(...)
        self.opponent = {}
        self.fighRank = 0
        return refresh(self,...)
    end
    function panel:setupOpponent(node, row)
        local page = self.parent.currentRankData
        local id = row.arenaId
        if not id or id == "" or id == 0 then id = row.playerId end
        local offer = page.winPreview and page.winPreview[tostring(id)]
        local view = {}
        for k,v in pairs(row) do view[k] = v end
        view.arenaId = id
        if page.winPreview then
            view.rankReward = offer and offer.rewardDiam or 0
            view.robZan = offer and offer.robZan or 0
        end
        setup(self,node,view)
        -- 3114aa53 按按钮 tag 索引 opponent。同名次可有多队，刷新后旧按钮也不能复用。
        self.__rowKey = (self.__rowKey or -1) - 1
        self.opponent[row.rank] = nil
        self.opponent[self.__rowKey] = view
        local function get(key) return lmgr:getChildByName(node,key) end
        get("Button_rank_fight"):setTag(self.__rowKey)
        if not page.winPreview then return end
        local diamond, reputation = view.rankReward > 0, view.robZan > 0
        get("Label_win_rewad_1"):setVisible(diamond or reputation)
        get("Label_win_rewad_2"):setVisible(diamond)
        get("Image_icon_diamond"):setVisible(diamond)
        get("Label_win_rewad_3"):setVisible(reputation)
        get("Image_icon_score"):setVisible(reputation)
        if diamond and not reputation then get("Label_win_rewad_2"):setString(view.rankReward..")") end
    end
end

local function magicLine(parent, data, result)
    if not parent then return end
    local line = parent:getChildByTag(9131)
    if not data or not data.eligible then
        if line then line:setVisible(false) end
        return
    end
    local received = tonumber(data.received) or 0
    local count = string.format("%d/%d", data.wins, data.limit)
    local text
    if result then
        local gain = received > 0 and (" +"..received) or ""
        text = string.format("神奇点%s    余额 %d    今日获奖 %s",gain,data.balance,count)
    else
        local rule = data.wins >= data.limit and "今日已领满" or "每胜 +100"
        text = string.format("神奇点 %d    今日 %s    %s",data.balance,count,rule)
    end
    if not line then
        line = require("Components/Label").createTTF({text=text,size=result and 28 or 24,
            outline=1,x=0,y=0,color=Color.createFromHex("#ffe393")})
        local x,y = 422,128
        if result then
            -- 原结算图的子控件用背景左下角作原点，跟随积分行而非屏幕原点。
            local score = lmgr:getChildByName(parent,"lb_score_value")
            x,y = parent:getContentSize().width / 2, score:getPositionY() - 192
        end
        line:setPosition(Point.create(x,y))
        parent:addChild(line,2,9131)
    end
    line:setString(text)
    if line.getContentSize then
        local width = result and 660 or 504
        line:setScale(math.min(1, width / math.max(1, line:getContentSize().width)))
    end
    line:setVisible(true)
end

local function patchMatchRewards(panel)
    if not panel or panel.__matchReceipts or not panel.setRankResult then return end
    panel.__matchReceipts = true
    local rank, ladder = panel.setRankResult, panel.setPVPResult
    function panel:setRankResult(node,data)
        rank(self,node,data)
        if data.newBestRank == nil then return end
        local cross = self.controller.scene.matchType == Match_type.kfPVPMatch
        local left = tonumber(cross and data.rankReward or data.robZan) or 0
        local right = tonumber(cross and data.winUpgradeReward or data.rewardDiam) or 0
        local paid = left > 0 or right > 0
        local group = lmgr:getChildByName(node,"pn_rewards")
        local function reward(key,value)
            local icon = lmgr:getChildByName(group,"img_"..key)
            local amount = lmgr:getChildByName(group,"lb_"..key)
            icon:setVisible(value > 0)
            amount:setVisible(value > 0)
            amount:setString(tostring(value))
            return icon
        end
        group:setVisible(paid)
        reward("zan",left)
        local icon = reward("diam",right)
        if cross and right > 0 then
            icon:loadTexture("common/itemIcon/icon_trainCoach.png",ccui.TextureResType.localType)
            icon:setScale(0.35)
        end
        local record = lmgr:getChildByName(node,"lb_rank_tip")
        local improved = data.newBestRank == true and (tonumber(data.oldBestRank) or 0) > 0
        record:setVisible(improved)
        if improved then record:setString(langMgr:get("match.result.rank.lspm",data.oldBestRank)) end
        local tip = lmgr:getChildByName(node,"lb_rank_rewards_tip")
        tip:setString("奖励已到账")
        tip:setVisible(paid)
    end
    function panel:setPVPResult(node,data)
        ladder(self,node,data)
        magicLine(node,data.magicPoints,true)
    end
end

local function patchLocalRanking(panel)
    if type(panel) ~= "table" or panel.__splitRankRewards then return end
    local setup, info, tip = panel.setup, panel.handlerRankingInfo, panel.showRankTip
    local click, exit = panel.onRewardClick, panel.onExit
    local function split(data)
        return data and (data.hasRankReward ~= nil or data.hasStreakReward ~= nil)
    end
    local function claimKey(data)
        if data.hasRankReward == true then
            local day = data.rankRewardDay
            if type(day) == "string" and day:match("^%d%d%d%d%-%d%d%-%d%d$") then return day end
        elseif data.hasStreakReward == true then
            return "streak"
        end
    end
    function panel:setup(...)
        self.__rankClosed = false
        setup(self, ...)
        -- The two sample amounts in the exported layout are both 999.
        if not self.currentRankData then
            self.lbRewardDiam:setVisible(false)
            self.lbRewardStar:setVisible(false)
        end
    end
    function panel:showRankTip(...)
        if not split(self.currentRankData) then return tip(self, ...) end
        -- The stock countdown only rechecks stale hasReward. Schedule once below.
    end
    function panel:handlerRankingInfo(resp)
        if tolua.isnull(self) or self.__rankClosed then return end
        local label, data = self.lbTimerGetReward, resp.data
        label:unscheduleUpdate()
        self.__rankPress = nil
        info(self, resp)
        if not split(data) then return end
        local key = claimKey(data)
        self.btnGetReward:setVisible(key ~= nil)
        gmgr.user.rankMatchGetReward = key ~= nil
        emgr:dispatchEvent(Events.showTip)
        label:setVisible(true)
        if key == "streak" then
            label:setString("三连胜奖励")
        elseif key then
            label:setString(data.hasStreakReward and "先领排名，再领三连" or key:sub(6) .. " 排名奖")
        end
        -- rewardCD is in ms and becomes 0 even when just the streak is claimable.
        -- Only time the next read locally. Eligibility and the day always come from the server.
        local now = os.time()
        local ms = tonumber(data.rankRefreshCD) or tonumber(data.rewardCD) or 0
        if ms <= 0 then ms = (86400 - (now - 13 * 3600) % 86400) * 1000 end
        local deadline, previous = now + math.ceil(ms / 1000), nil
        local function tick(dt)
            ms = ms - dt * 1000
            if ms <= 0 or os.time() > deadline then
                label:unscheduleUpdate()
                self.__rankPress = nil
                self.btnGetReward:setVisible(false)
                label:setString("请刷新排名")
                self:getRankingInfo()
                return
            end
            local seconds = math.ceil(ms / 1000)
            if not key and seconds ~= previous then
                previous = seconds
                label:setString(langMgr:get("rankingMatch.timerReward", Time_toString2(seconds * 1000)))
            end
        end
        tick(0)
        label:scheduleUpdateWithPriorityLua(tick, 0)
    end
    function panel:onRewardClick(sender, phase)
        local data = self.currentRankData
        if not split(data) then return click(self, sender, phase) end
        if phase == ccui.TouchEventType.began then
            amgr:playEffect(Sounds.ui_btnClick)
            self.__rankPress = data
        elseif phase == ccui.TouchEventType.ended and self.__rankPress == data then
            self.__rankPress = nil
            local key = claimKey(data)
            if not key then return end
            local function submit()
                if tolua.isnull(self) or self.__rankClosed or self.currentRankData ~= data or
                    not self.btnGetReward:isVisible() then return end
                -- The stock animation sends an unqualified claim and shows preview values.
                cmgr:send(function(resp)
                    if tolua.isnull(self) or self.__rankClosed then return end
                    self.btnGetReward:setVisible(false)
                    self:handlerRewardInfo(resp)
                    local parts = {key == "streak" and "三连胜" or "排名奖"}
                    local names = {[DropItem.diamond]="钻石", [DropItem.score]="声望", [DropItem.gold]="欧元"}
                    for _, row in ipairs(resp.data.rewards or {}) do
                        if names[row.type] and tonumber(row.num) then
                            parts[#parts+1] = names[row.type] .. "+" .. row.num
                        end
                    end
                    smgr:showTip(table.concat(parts, "  "))
                end, actions.rankMatchReward, key)
            end
            if key ~= "streak" and gmgr.user:isStarMax(1) then
                require("Scenes/CommonLayers/MessageDialog").create(langMgr:get("rankingMatch.tip.getReward"), submit)
            else
                submit()
            end
        end
    end
    function panel:onExit(...)
        self.__rankClosed = true
        if self.lbTimerGetReward then self.lbTimerGetReward:unscheduleUpdate() end
        return exit(self, ...)
    end
    panel.__splitRankRewards = true
end

local function patchSponsorContract(scene)
    if type(scene) ~= "table" or scene.__carryContract then return end
    local setup = scene.setupShirt
    function scene:setupShirt(button, row)
        setup(self, button, row)
        if not row then return end
        local locked = row.locked == true
        local label = lmgr:getChildByName(button, "Label_money")
        -- Reset the original x=5 and icon on reuse. Keep the year at x=-50.
        lmgr:getChildByName(button, "Image_res_icon"):setVisible(not locked)
        label:setPositionX(locked and -31 or 5)
        if locked then label:setString("签约金已发") end
    end
    scene.__carryContract = true
end

local function patchCupRoster(panel)
    if type(panel) ~= "table" or panel.__rosterOnly then return end
    local save = panel.saveSelectMember
    function panel:saveSelectMember(resp)
        local data = resp and resp.data
        if tonumber(self.target) == 201 and data and data.rosterOnly == true then
            smgr:showTip("名单已保存，正式赛程尚未开放")
            return
        end
        return save(self, resp)
    end
    panel.__rosterOnly = true
end

-- 仅处理同一人重进后超出新上限的现体。原包对伤员按旧现体重建。
local function patchReentryLimit(engine)
    if type(engine) ~= "table" or engine.__hp119 or not engine.reEnterMath then return end
    local reenter = engine.reEnterMath
    function engine:reEnterMath(...)
        local old = {}
        local function visit(team, before)
            for _, p in pairs(team and team.players or {}) do
                if before then
                    old[p] = p.maxHP
                elseif old[p] and p.maxHP and p.maxHP < old[p] and p.hp > p.maxHP then
                    p.hp = p.maxHP
                end
            end
        end
        local match = self.match
        if match then
            visit(match.hostTeam, true)
            visit(match.guestTeam, true)
        end
        local result = reenter(self, ...)
        if self.match == match and match then
            visit(match.hostTeam, false)
            visit(match.guestTeam, false)
        end
        return result
    end
    engine.__hp119 = true
end

-- 旧竞猜以异步请求取两队队徽，页面退出后仍可能回调已释放节点。
local function patchGuessWidget(widget)
    if type(widget) ~= "table" or widget.__badge119 then return end
    function widget:getTeamIcon(quiz, side)
        if not quiz or not self.holder or tolua.isnull(self.holder) then return end
        local box = lmgr:getChildByName(self.holder, "Image_guess_info_bg")
        local icon = box and lmgr:getChildByName(box, side == "host" and "Icon_left" or "Icon_right")
        if not icon then return end
        local pic = tostring(quiz[side .. "Pic"] or "")
        local token = pic:match("icon_julebu_([%w_%-]+)%.png$") or pic:match("^([%w_%-]+)$") or "1"
        icon:loadTexture(editorMgr:getBadge(token), ccui.TextureResType.localType)
        icon:setOpacity(255)
    end
    widget.__badge119 = true
end

local function patchGuessPage(panel)
    if type(panel) ~= "table" or panel.__timer119 then return end
    local enter, leave = panel.onEnter, panel.onExit
    local function cancel(self)
        if self._updateHanlder then
            scheduler.unscheduleGlobal(self._updateHanlder)
            self._updateHanlder = nil
        end
    end
    function panel:onEnter(...)
        cancel(self)
        self.__closed119 = false
        return enter(self, ...)
    end
    function panel:onExit(...)
        self.__closed119 = true
        cancel(self)
        return leave(self, ...)
    end
    for _, method in ipairs({"reqCheckInInfoCb", "reqGetQuizInfoCb", "reqGetLoginRewardCb"}) do
        local callback = panel[method]
        if callback then
            panel[method] = function(self, ...)
                if not self.__closed119 then return callback(self, ...) end
            end
        end
    end
    panel.__timer119 = true
end

-- 5d109601 给每一格加载材料并拼库存/价格。当前免费技能不显示空图和 0/0。
local function patchCheerUpgrade(panel)
    if type(panel) ~= "table" or panel.__cheer124 then return end
    panel.__cheer124 = true
    local show = panel.showMessage
    function panel:showMessage(...)
        local skills, blank = self._skill or {}, {}
        for i, skill in ipairs(skills) do
            if skill.itemPic == "" and skill.skillUpCost == 0 then
                -- 原方法无条件加载图片，借用已加载的经验书路径，渲染前隐藏。
                blank[i] = true
                skill.itemPic = "icon_coachBook"
            end
        end
        show(self, ...)
        for i in pairs(blank) do
            local skill = skills[i]
            skill.itemPic = ""
            local row = self._subWidget["SUB_WIDGET_" .. i]
            local button = row and lmgr:getChildByName(row, "Button_up")
            if button then
                lmgr:getChildByName(button, "Image_icon"):setVisible(false)
                if skill.isOpen == 1 and skill.isMaxLv == 0 then
                    lmgr:getChildByName(button, "Label_num"):setString("免费")
                end
            end
        end
    end
end

-- 仅普通金教练交流。沿用原四页和二次确认，第四格始终随保留的教练。
local function patchCoachExchange(panel)
    if type(panel) ~= "table" or panel.__exchange124 then return end
    panel.__exchange124 = true
    -- b307b037 的技能页与确认页共用页号 3，单独标记末页用于拦截迟到回调。
    local finish = panel.onFinishViewClick
    function panel:onFinishViewClick(...)
        finish(self, ...)
        self._curPanel = 4
    end
    local selectItem, draw = panel.selectExchangeItem, panel.showExchangeSkill
    function panel:selectExchangeItem(index, item, selected)
        -- 原循环固定访问六次，空行会沿用上一件的标签。
        if index > 3 then return end
        selectItem(self, index, item, selected)
        if index == 1 and selected and not tolua.isnull(item) then
            local c = self._controller
            local left = item:getTag() % 10 == 1
            c._exchangeFormation = (left and c._member1 or c._member2).formation
            local pair = self._checkPanel and self._checkPanel[3]
            if pair and not tolua.isnull(pair.left) and not tolua.isnull(pair.right) then
                lmgr:getChildByName(pair.left, "Image_selected"):setVisible(left)
                lmgr:getChildByName(pair.right, "Image_selected"):setVisible(not left)
            end
        end
    end
    function panel:showExchangeSkill(widget)
        local c = self._controller
        local first = c._exchangeFormation == c._member1.formation
        local skills = first and c._skills1 or c._skills2
        c._selectedSkill[1] = skills[1].id * 10 + (first and 1 or 2)
        c._selectedSkill[4] = 0
        draw(self, widget)
        -- 原页无条件介绍左侧首格，返回技能页时须跟随已勾选的一侧。
        if not first then self:showSelectedSkillInfo(skills[1], c._member2.quality) end
    end

    local function current(view, c, page)
        return not tolua.isnull(view) and view._controller == c and view._curPanel == page
    end
    function panel:onNextCoachClick(sender, event)
        if event ~= ccui.TouchEventType.ended then return end
        local c, page = self._controller, self._curPanel
        self._exchangeSerial = (self._exchangeSerial or 0) + 1
        local serial = self._exchangeSerial
        local json = c:getExchangeCoachJson()
        cmgr:send(function(resp)
            if not current(self,c,page) or self._exchangeSerial ~= serial then return end
            if not resp or not resp.data or resp.state == 0 then return end
            c:handlerCoachCommunicate(resp)
        end, actions.coachGetCommunicateInfo, json, page + 1)
    end
    function panel:onExchangeCoachOkClick(sender, event)
        if event ~= ccui.TouchEventType.ended then return end
        local c = self._controller
        local preview = c:getExchangeMemberInfo()
        if not preview.exchangeToken or preview.retireId ~= c._exchangeOtherId or preview.id ~= c._exchangeId then
            return smgr:showTip("请重新选择并预览交流结果")
        end
        -- 和原概况页一样，名称使用本人编辑结果；两位同名也能按左右区分。
        local keep, retire = preview.id, preview.retireId
        local function caption(id, fallback)
            local edited = editorMgr and editorMgr:getCoach(id, fallback)
            local name = edited and edited.name ~= "" and edited.name or fallback
            name = name:gsub("<", "＜"):gsub(">", "＞")
            if c._member1 and c._member1.coachId == id then return "左侧" .. name end
            if c._member2 and c._member2.coachId == id then return "右侧" .. name end
            return name
        end
        local prompt = string.format(
            '<font color="#ffffff" size="20">保留%s（%d级）</font><br/>' ..
            '<font color="#ffe393" size="20">%s永久退役</font><br/>' ..
            '<font color="#ffffff" size="19">免消耗也会退役，确认交流？</font>',
            caption(keep, preview.name), preview.lv, caption(retire, preview.retireName))
        require("Scenes/CommonLayers/MessageDialog").create(prompt, function()
            if not current(self,c,4) or c:getExchangeMemberInfo() ~= preview or not preview.exchangeToken
                or keep ~= c._exchangeId or retire ~= c._exchangeOtherId then return end
            local json = require("Core.json")
            local cfg = json.decode(c:getExchangeCoachJson())
            cfg.exchangeToken, preview.exchangeToken = preview.exchangeToken, nil
            cmgr:send(function(resp)
                if not current(self,c,4) or c:getExchangeMemberInfo() ~= preview then return end
                if not resp or not resp.data or resp.data.id ~= preview.id then return end
                require("Scenes/Main/SubPanel/Employ/CoachRewardLayer").create(resp.data, function()
                    if not current(self,c,4) then return end
                    self.mainController:clearLastPanelStack()
                    self.mainController:replacePanel(Interfaces.Coach,preview.id,false)
                end)
            end, actions.coachCommunicate, json.encode(cfg))
        end)
    end
end

-- 旧版开箱倒计时依赖推送。本地到期重新查询，禁止已到期或未开始的箱子走付费。
local function patchLadderChests(panel)
    if type(panel) ~= "table" or panel.__cd119 then return end
    local show = panel.showPvpInfo
    local function refresh(self)
        if self.maskLayer then self.maskLayer:setVisible(false) end
        self:getPvpInfo()
    end
    -- 两包只有四档贴图。第五档只在绘图副本复用最高档，保留实际段位和奖励。
    local function copy(t)
        local result = {}
        for k, v in pairs(t) do result[k] = v end
        return result
    end
    local function displayBox(item)
        if not item.drop or item.drop.pvpLv ~= 5 then return item end
        local result = copy(item)
        result.drop = copy(item.drop)
        result.drop.pvpLv = 4
        return result
    end
    function panel:showPvpInfo(info)
        if self._chestClosed then return end
        if self._currLbTime and not tolua.isnull(self._currLbTime) then self._currLbTime:unscheduleUpdate() end
        self._currLbTime, self._currLbTime2, self._currBoxCd, self._cdPosition = nil, nil, nil, nil
        self._boxVersion = nil
        local view = copy(info)
        view.chests = {}
        if view.lv == 5 then view.lv = 4 end
        for i,item in ipairs(info.chests) do view.chests[i] = displayBox(item) end
        local result = show(self, view)
        self._pvpInfo = info
        if info.magicPoints then magicLine(self._pvpInfoPanel, info.magicPoints, false) end
        local timers = {}
        self._boxTimers = timers
        local score = self._pvpInfoPanel and lmgr:getChildByName(self._pvpInfoPanel, "Label_score")
        if score then
            if not self._scoreScale then self._scoreScale = score:getScale() end
            score:setScale(self._scoreScale)
            if info.lv == 5 then
                score:setString(info.point .. "·5档")
                score:setScale(self._scoreScale * math.min(1, 78 / math.max(1, score:getContentSize().width)))
            end
        end
        for pos,item in ipairs(info.chests) do
            local box = self.listViewBox:getItem(pos - 1)
            if item.unavailable then
                lmgr:getChildByName(box, "Label_tip_none"):setString("记录异常")
            elseif item.state == 2 then
                -- 原版给每个标签都装回调，却共用一个剩余时间。旧多箱档逐格计时。
                local label = lmgr:getChildByName(box, "Label_time")
                label:unscheduleUpdate()
                timers[pos] = {label = label, cd = item.cd}
            end
        end
        local driver = self._currLbTime
        if driver then
            driver:scheduleUpdateWithPriorityLua(function(dt)
                if self._boxTimers ~= timers then return end
                for pos,t in pairs(timers) do
                    t.cd = math.max(0, t.cd - dt * 1000)
                    local text = Time_toString2(t.cd)
                    t.label:setString(text)
                    if pos == self._cdPosition then
                        self._currBoxCd = t.cd
                        if self._currLbTime2 and not tolua.isnull(self._currLbTime2) then self._currLbTime2:setString(text) end
                    end
                    if t.cd == 0 then
                        driver:unscheduleUpdate()
                        refresh(self)
                        return
                    end
                end
            end, 0)
        end
        return result
    end
    -- 按打开详情时的版本提交。刷新或切换格子后，旧按钮不能作用于新的箱子。
    function panel:unlockBox(pos)
        if self._chestClosed then return end
        local chest = self._pvpInfo and self._pvpInfo.chests[pos]
        if not chest or chest.state ~= 1 or self._cdPosition ~= pos or self._boxVersion ~= chest.chestToken then
            return refresh(self)
        end
        return cmgr:send(handler(self, self.onUnlockBox), actions.unlockPvpBox, pos, self._boxVersion)
    end
    function panel:clearBoxCd(pos)
        if self._chestClosed then return end
        local chest = self._pvpInfo and self._pvpInfo.chests[pos]
        if chest and chest.state == 1 then
            smgr:showTip("请先完成当前宝箱的解锁")
            return
        end
        local t = self._boxTimers and self._boxTimers[pos]
        if not chest or chest.state ~= 2 or not t or t.cd <= 0 or self._cdPosition ~= pos or
           chest.invalidCost or self._boxVersion ~= chest.chestToken then
            refresh(self)
            return
        end
        return cmgr:send(handler(self, self.onClearBoxCd), actions.clearPvpBoxCd, pos, self._boxVersion)
    end
    local tactics = panel.showTacticPanel
    function panel:showTacticPanel(box, item)
        local result = tactics(self, box, displayBox(item))
        self._cdPosition = box:getTag()
        self._boxVersion = item.chestToken
        local t = self._boxTimers and self._boxTimers[self._cdPosition]
        if item.state == 2 and t then
            self._currBoxCd = t.cd
            self._currLbTime2 = lmgr:getChildByName(self._tacticPanel, "Label_time")
            self._currLbTime2:setString(Time_toString2(t.cd))
        end
        -- c0c28f4f:263–272 另一格解锁时，原按钮标价但不能执行。面板复用要恢复按钮。
        local busy = item.state == 1 and self._curUnlockingBox and self._curUnlockingBox ~= box:getTag()
        local button = lmgr:getChildByName(self._tacticPanel, "Button_clearCd")
        if button then
            button:setVisible(not busy and not item.invalidCost)
            if busy then
                local fee = lmgr:getChildByName(button, "Label_fee")
                if fee then fee:setVisible(false) end
            end
        end
        if item.state == 1 and (busy or tonumber(item.durationMs)) then
            local label = lmgr:getChildByName(self._tacticPanel, "Label_time")
            if label then label:setString(busy and "请先完成当前宝箱的解锁" or Time_toString2(item.durationMs) .. "完成") end
        end
        return result
    end
    -- 背包已在服务端入账。位置取自点击时的箱子，避免另一格刷新后动画落到空格。
    function panel:getPvpReward(pos)
        if self._chestClosed then return end
        local box = self.listViewBox:getItem(pos - 1)
        local item = self._pvpInfo.chests[pos]
        if not box or box:getTag() ~= pos or not item or item.state ~= 3 or not item.drop then return end
        if self._openingBoxes and self._openingBoxes[pos] then return end
        local image = box.imgBox
        local x, y = image:getPosition()
        local origin = image:getParent():convertToWorldSpace(Point.create(x,y))
        local function alive()
            return not self._chestClosed and self.listViewBox and not tolua.isnull(self.listViewBox)
        end
        -- 先挡同一格的连点。连接中断没有回调时，允许再次点击并由服务端核准版本。
        local now = os.time()
        if item._rewardSentAt and now - item._rewardSentAt < 5 then return end
        item._rewardSentAt = now
        local received = false
        cmgr:send(function(resp)
            if received or not alive() then return end
            received = true
            item._rewardSentAt = nil
            local items = resp.data and resp.data.reward
            if not items or not items[1] then return refresh(self) end
            if item.drop.holloween then
                table.insert(items, 1, {num=1, type=DropItem.holloweenCup, name=langMgr:get("pvp.drop.holloweenCup")})
            end
            self._openingBoxes = self._openingBoxes or {}
            if self._openingBoxes[pos] then return end
            self._openingBoxes[pos] = true
            local function play(i)
                if not alive() then return end
                if not items[i] then
                    self._openingBoxes[pos] = nil
                    return refresh(self)
                end
                Equip_playOpenBoxAnim({drop={items[i]}}, {basePos=origin}, function() play(i+1) end)
            end
            play(1)
        end, actions.getPvpReward, pos, item.chestToken)
    end
    for _,key in ipairs({"onClearBoxCd", "onUnlockBox"}) do
        local method = panel[key]
        if method then
            panel[key] = function(self, ...)
                if not self._chestClosed then return method(self, ...) end
            end
        end
    end
    local exit = panel.onExit
    function panel:onExit(...)
        self._chestClosed, self._boxTimers, self._openingBoxes = true, nil, nil
        if exit then return exit(self, ...) end
    end
    panel.__cd119 = true
end

local function patchMarketSkillCaption(panel)
    if type(panel) ~= "table" or panel.__caption119 or not panel.setupSkillItem then return end
    local fill = panel.setupSkillItem
    function panel:setupSkillItem(cell, skill, ...)
        local result = fill(self, cell, skill, ...)
        local label = cell and skill and lmgr:getChildByName(cell, "lb_skill_name")
        if label then
            -- 六个技能格的中心间距约 116。只缩小卡面标题，长按说明仍用完整名称。
            label:setScale(math.min(1, 106 / math.max(1, label:getContentSize().width)))
        end
        return result
    end
    panel.__caption119 = true
end

local function patchLadderPrepare(pc)
    if type(pc) ~= "table" or pc.__ladder119 or not pc.handlerReEnterGame then return end
    local originalCheck = pc.checkFormation
    if type(originalCheck) == "function" then
        function pc:checkFormation()
            local info = self.prepareInfo
            if not (_G.__pvpLocalEngine and info and info.type == Formation_type.pvp and
                    not info.isFriendPVP and not info.isChampionPVP and self.gameState == 2 and
                    tostring(info.matchId):match("^pvp_")) then return originalCheck(self) end
            -- 沿用原场景跨过 3 秒时的唯一检查，不另设计时器。只报我方当前在场名单。
            local records, cards = self.matchInfo and self.matchInfo.att or {}, {}
            for _, player in pairs(self.attPlayerData or {}) do
                local id = tostring(player.id)
                local n = tonumber((records[id] or {}).yellowCardNum)
                if id:match("^[1-9]%d*$") and (n == 1 or n == 2) then
                    cards[#cards+1] = id .. "|" .. n
                end
            end
            if #cards == 0 then return originalCheck(self) end
            table.sort(cards)
            cmgr:send(function(r)
                local changed = r and r.data and tonumber(r.data.changed)
                if changed and changed > 0 and self.prepareInfo == info and self._timer and
                        self._timer > 0 and self.scene and not tolua.isnull(self.scene) then
                    self:getFormation()
                end
            end, actions.formationCheck, Formation_type.fighting, self.gameState,
                self:getFightArgs(), table.concat(cards, ","))
        end
    end
    local pop = pc.handlerReEnterGame
    function pc:handlerReEnterGame(resp)
        local info, d = self.prepareInfo, resp and resp.data
        if _G.__pvpLocalEngine and info and info.type == Formation_type.pvp and
            not info.isFriendPVP and tostring(info.matchId):match("^pvp_") then
            if not d or d.matchId ~= info.matchId or not d.attTeam or not d.defTeam then
                smgr:showTip("本场阵容已失效，请重新确认")
                return
            end
            -- 原控制器只退场，战报层重建后才可向同一个引擎投递回包。
            -- 倒计时跨零与手点继续可能同时返回。仅允许同一备战控制器退场一次。
            if self.__ladderPopped or (self.scene and (tolua.isnull(self.scene) or
                    (self.scene.controler and self.scene.controler ~= self))) then return end
            self.__ladderPopped = true
            info.__ladderReturn = d
        end
        return pop(self, resp)
    end
    pc.__ladder119 = true
end

-- 旧球队第二格已经改成公会。任务领奖后仍可从目标页进入训练。
local function patchGoalTraining(panel)
    if type(panel) ~= "table" or not panel.onEnter or panel.__train120 then return end
    local enter, go = panel.onEnter, panel.goToUI
    -- cc3dc1b7 不识别冠军点和普通培养，且会把同号碎片当成品。复用名师奖励的布局。
    local function taskGoods(kind)
        return kind == 18 or kind == 24 or kind == 28 or kind == 22 or kind == 5
    end
    local show, fly = panel.updateShowReward, panel.getRewardAction
    function panel:updateShowReward(name, num, kind, pic, quality, item, x, funcId)
        if taskGoods(kind) then
            local unspecified = kind == 5 and not tonumber(pic)
            local short = kind == 18 and "亚非券" or unspecified and "同号碎片" or kind == 5 and "碎片" or name
            show(self, name, short .. "×" .. num, DropItem.train, pic, quality, item, x, funcId)
            local icon = lmgr:getChildByName(item, "Panel_reward.Image_reward_icon")
            -- 原方法每次重置位置与图标。没有真实片号时只显示文字，避免显示空装备框。
            if unspecified or kind == 22 or kind == 28 then
                local label = lmgr:getChildByName(item, "Panel_reward.Label_reward_num")
                local group = lmgr:getChildByName(item, "Panel_reward")
                if unspecified then
                    icon:setVisible(false)
                    label:setPositionX(0)
                    group:setPositionX(x - label:getContentSize().width / 2)
                    return
                end
                group:setPositionX(group:getPositionX() - 7)
                if kind == 22 then label:setPositionX(label:getPositionX() + 6) end
            end
            if kind == 22 then
                icon:loadTexture(gmgr.closeXijia and "items/aoshitang_nolaliga.png" or "items/aoshitang.png")
            elseif kind == 5 then
                icon:loadTexture("items/equip_" .. pic .. ".png")
            else
                icon:loadTexture("common/itemIcon/" .. pic .. ".png")
            end
            return
        end
        return show(self, name, num, kind, pic, quality, item, x, funcId)
    end
    function panel:getRewardAction()
        local rewards = self._curClickTask and self._curClickTask.rewards
        local reward = rewards and rewards[1]
        if reward and taskGoods(reward.type) then
            smgr:showTip("获得" .. reward.name .. "×" .. reward.num)
            return self:onRewardFlyOver()
        end
        return fly(self)
    end
    function panel:goToUI(task)
        local id = task and tonumber(task.taskId)
        if id == 3 or id == 8 or id == 11 or id == 15 then
            local func = id == 8 and 2 or id == 11 and 7 or 5
            if not gmgr:checkFunctionOpen(func) then
                return smgr:showTip(id == 11 and "球队达到8级后开放转会市场" or
                    (id == 8 and "请先开启大师联赛" or "请先开启球员功能"))
            end
            emgr:dispatchEvent(Events.GoalGoto, id)
            if id == 8 then return self.controller:onEnterLeagueClick() end
            if id == 11 then return self.controller:onEnterMarket() end
            return self.controller:onEnterPlayerClick()
        end
        if id == 25 or id == 26 or id == 28 then
            -- 4c7a0b39、58994160，保持球员菜单的实际检查和跳转。
            local func = id == 25 and 39 or (id == 26 and 5 or 8)
            if not gmgr:checkFunctionOpen(func) then
                return smgr:showTip(id == 28 and "球队达到10级后开放探索" or "请先开启球员功能")
            end
            emgr:dispatchEvent(Events.GoalGoto, id)
            if id == 25 then return self.controller:onEnterPlayerAttrib() end
            if id == 26 then return self.controller:onEnterPlayerClick() end
            return self.controller:onEnterSearch()
        end
        if task and tonumber(task.taskId) == 12 and not gmgr:checkFunctionOpen(10) then
            return smgr:showTip("球队达到20级后开放球队科技")
        end
        return go(self, task)
    end
    function panel:onEnter(...)
        enter(self, ...)
        if self.__trainingLink or not gmgr:checkFunctionOpen(10) then return end
        local btn = ccui.Button:create()
        btn:loadTextures("btn_107_45_normal.png", "btn_107_45_down.png",
            "btn_107_45_hui.png", ccui.TextureResType.plistType)
        btn:setPosition(Point.create(VisibleRect:width()-82, Main_content_bottom+25))
        btn:setTitleText("球队科技")
        btn:setTitleFontSize(21)
        btn:setTitleColor(Color.createFromHex("#0D2C3D"))
        btn:addTouchEventListener(function(_,e)
            if e == ccui.TouchEventType.ended then self.controller:onEnterTeamTrain() end
        end)
        self:addChild(btn, 12)
        self.__trainingLink = btn
    end
    panel.__train120 = true
end

-- 仅给原来的三种建设请求附上玩家看到的等级，防止迟到的确认扣下一级费用。
-- 原包倒计时只隐藏遮罩，触摸监听器仍在。球场重绘时移走本页旧层。
local function patchStadiumCooldown(panel)
    if type(panel) ~= "table" or panel.__cooldown126 then return end
    panel.__cooldown126 = true
    if panel.updateStadiumDisplay then
        local display = panel.updateStadiumDisplay
        function panel:updateStadiumDisplay(data)
            local old = self._stadiumCooldown126
            self._stadiumCooldown126 = nil
            if old and not tolua.isnull(old) and old:getParent() == self then old:removeFromParent() end
            return display(self, data)
        end
    else
        local ctor = panel.ctor
        function panel:ctor(owner, ms)
            ctor(self, owner, ms)
            owner._stadiumCooldown126 = self
        end
    end
end

local function patchStadiumQuote(panel)
    if type(panel) ~= "table" or panel.__quote125 then return end
    panel.__quote125 = true
    if panel.handlerStadiumUpgrade then
        local setup, yes = panel.setup, panel.onYesClick
        function panel:setup(data)
            self._quotedLevel = data.fieldLv
            return setup(self, data)
        end
        function panel:onYesClick(sender, event)
            if event ~= ccui.TouchEventType.ended then return yes(self, sender, event) end
            if not self._quotedLevel then return smgr:showTip("请重新打开球场确认等级") end
            cmgr:send(handler(self, self.handlerStadiumUpgrade), actions.stadiumUpgrade, self._quotedLevel)
        end
    else
        local click = panel.onOkClick
        function panel:onOkClick(sender, event)
            if event ~= ccui.TouchEventType.ended then return click(self, sender, event) end
            local floor = self.floor
            if not floor or not floor.grade then return smgr:showTip("请重新打开看台确认等级") end
            -- 原版扩建和提价的回调名相差一个 s。
            local action = self.handlersEnlarge and actions.stadiumEnlarge or actions.stadiumUpradeSeat
            cmgr:send(handler(self, self.handlersEnlarge or self.handlerEnlarge), action, self.dir, floor.floor, floor.grade)
        end
    end
end

local function patchTeamTraining(panel)
    if type(panel) ~= "table" or not panel.setupTechWidget or panel.__train120 then return end
    local setup, click = panel.setupTechWidget, panel.onUpgradeClick
    local attrs = {"tili", "shemen", "chuanqiu", "qiangduan", "pujiu", "tupo", "lanjie"}
    function panel:setupTechWidget(i, row, tech, fade)
        setup(self, i, row, tech, fade)
        -- 单项沿用培养面板八维小图，综合采用球队训练原图集的团队剪影。
        local icon = lmgr:getChildByName(row, "Image_train_icon")
        local attr = attrs[tech.trainId]
        if icon and (attr or tech.trainId == 8) then
            local pic = attr and ("Member_attribute_" .. attr .. ".png") or "TrainIcon_7.png"
            icon:ignoreContentAdaptWithSize(true)
            icon:loadTexture(pic, ccui.TextureResType.plistType)
            icon:setScale(attr and 1.9 or 1)
        end
        local btn = lmgr:getChildByName(row, "Button_level_up")
        if btn and tech.state == 3 then btn.__quotedLevel = tech.lv end
    end
    function panel:onUpgradeClick(btn, event)
        if event ~= ccui.TouchEventType.ended then return click(self, btn, event) end
        local id = btn:getTag()
        local item = self.techs[id]
        if not item or item.state ~= 3 or btn.__quotedLevel ~= item.lv then return end
        self.upgradeTechName, self.lastUpgradeTeck, self.lastUpgradeTechWidget = item.name, item, btn:getParent()
        cmgr:send(handler(self, self.handlerUpgrade), actions.teamUpgradeTech, id, item.lv)
    end
    panel.__train120 = true
end

-- 原包升级只发送物件和穿戴者。同号连续升级时同时核对确认弹出前的品质。
local function patchLegendShop(shop)
    if not shop or not shop.onClickBtn or shop.__quotedGear then return end
    shop.__quotedGear = true
    local click = shop.onClickBtn
    function shop:onClickBtn(btn,event)
        local item = btn.info and btn.info.item
        if event ~= ccui.TouchEventType.ended or self.data ~= BestShopType.BestLegendEquip or not item then
            return click(self,btn,event)
        end
        local function valid()
            return not tolua.isnull(self) and not tolua.isnull(btn) and btn.info and btn.info.item == item
        end
        -- 原回调的两个共享字段会被下一格覆盖。把动画收尾绑定到发起购买的格子。
        local function redraw(row)
            if not valid() or not row or row.id ~= item.id then return end
            local cell = btn.item
            row.item = row
            local function finish()
                if valid() then self:initItem(cell,row) end
            end
            if not cell.bust or tolua.isnull(cell.bust) then return finish() end
            local x,y = smgr:getPositionByName(Nodes.btnPlayer)
            require("Functions/CustomAnimation"):playDropItemAnim(cell.bust, Point.create(x,y), finish)
        end
        if item.upgradeId == 0 then
            if item.hasNum >= item.numLimit then return end
            return cmgr:send(function(resp)
                if not valid() then return end
                self.resLb:setString(resp.data.amaze)
                redraw(resp.data.items[1])
            end, actions.buyLegendEquip, item.id)
        end
        local id, owner = item.id, item.memberId or -1
        local from, cost = tonumber(item.fromQuality or item.quality), tonumber(item.upgradeCost)
        if not from or not cost or from < 2 or from >= 5 then return smgr:showTip("请重新进入商店核对品质") end
        local colors = {"","绿色","蓝色","紫色","红色"}
        local text = string.format("%s升%s，花%d钻？",item.name,colors[from+1],cost)
        if item.nextSkillIntro then
            text = '<font color="#ffe393" size="18">' .. text .. '</font><br/><font color="#ffffff" size="16">' .. item.nextSkillIntro .. '</font>'
        end
        require("Scenes/CommonLayers/MessageDialog").create(text, function()
            if not valid() then return end
            cmgr:send(function(resp)
                if resp.data.quality == from+1 then redraw(resp.data) end
            end, actions.upgradeLegendEquip, id, owner, from)
        end)
    end
end

function enablePvpLocalEngine()
    local okCatalog, errCatalog = pcall(patchCatalogPanels)
    if not okCatalog then print("[CATALOG] " .. tostring(errCatalog)) end
    if _G.__pvpRequireHooked then return end
    _G.__pvpRequireHooked = true
    local trainPlayer = "Scenes/Main/SubPanel/Player/PlayerAttribTrain"
    local trainCoach = "Scenes/Main/SubPanel/Coach/CoachLayer"
    patchTrainingPrice(package.loaded[trainPlayer], false)
    patchTrainingPrice(package.loaded[trainCoach], true)
    patchRedForward(package.loaded["match/Match"])
    local prepareControl = "Scenes/Prepare/PrepareControler"
    patchPrepareFriends(package.loaded[prepareControl])
    patchHomeCoach(package.loaded[prepareControl])
    patchGearPrepare(package.loaded[prepareControl])
    patchGearSource(package.loaded["Scenes/Main/SubPanel/Player/PlayerDetail"])
    patchPersonalGear(package.loaded["Scenes/Main/SubPanel/Instance/InstancePower"])
    local oldHall = "Scenes/Main/SubPanel/Legend/LegendFamousHallLayer"
    local oldInfo = "Scenes/Main/SubPanel/Legend/LegendFamousInfoLayer"
    patchOwnedKing(package.loaded[oldHall], true)
    patchOwnedKing(package.loaded[oldInfo], false)
    local hall = "Scenes/Main/SubPanel/LegendTwo/LegendFamousHallNewLayer"
    local hallDetail = "Scenes/Main/SubPanel/LegendTwo/LegendFamousHallInfoLayer"
    local refine = "Scenes/Main/SubPanel/Coach/CoachAdvanceLayer"
    local cross = "Scenes/Main/SubPanel/KfPVPMatch/KfPVPMatch"
    for _, suffix in ipairs({"Layer", "Fight", "History"}) do
        local name = cross .. suffix
        patchCrossPanels(name, package.loaded[name])
    end
    patchHallRecord(package.loaded[hall])
    patchHallDetail(package.loaded[hallDetail])
    patchRefinePanel(package.loaded[refine])
    local market = "Scenes/Main/SubPanel/Employ/Market"
    patchMarketButtons(package.loaded[market])
    local leaguePanels = {
        ["Scenes/Main/SubPanel/BestLegend/LegendShopLayer"] = patchLegendShop,
        ["Scenes/Match/Model/DuelActions/DActionKeepBall"] = patchKeeperAnimation,
        ["match/MatchEngine"] = patchReentryLimit,
        ["Scenes/Main/SubPanel/CheckIn/CheckInLayer"] = patchGuessPage,
        ["Scenes/Main/SubPanel/CheckIn/GuessLayer"] = patchGuessPage,
        ["Scenes/Main/SubPanel/CheckIn/CheckInGameInfoWidget"] = patchGuessWidget,
        ["Scenes/Main/SubPanel/PVPMatch/PVPEnrollLayer"] = patchLadderChests,
        ["Scenes/Main/SubPanel/Exchange/CoachExchangeLayer"] = patchCoachExchange,
        ["Scenes/Main/SubPanel/FootballBaby/FootballLayer"] = patchCheerUpgrade,
        [prepareControl] = patchLadderPrepare,
        ["Scenes/Main/SubPanel/Goal/Goal"] = patchGoalTraining,
        ["Scenes/Main/SubPanel/Team/TeamTrain"] = patchTeamTraining,
        ["Scenes/Main/SubPanel/Building/StadiumCDLayer"] = patchStadiumCooldown,
        ["Scenes/Main/SubPanel/Building/BuildingLayer"] = patchStadiumCooldown,
        ["Scenes/Main/SubPanel/Building/TransformLayer"] = patchStadiumQuote,
        ["Scenes/Main/SubPanel/Building/StadiumExtendLayer"] = patchStadiumQuote,
        ["Scenes/Main/SubPanel/Building/StadiumUpgradeLayer"] = patchStadiumQuote,
        ["Scenes/Main/SubPanel/Employ/MarketInfo"] = patchMarketSkillCaption,
        ["Scenes/Main/SubPanel/Friend/FriendController"] = patchRentOrders,
        ["Scenes/Main/SubPanel/Friend/CircleOfFriendLayer"] = function(panel)
            if not panel or panel.__praiseLabel then return end
            panel.__praiseLabel = true
            local setup, fly = panel.setupDynamic, panel.showCircleReward
            function panel:setupDynamic(item, data, mine)
                setup(self, item, data, mine)
                if not mine then return end
                self.__praiseInbox = data.pendingPraiseEnergy ~= nil
                if self.__praiseInbox and data.energyReward > 0 then
                    local label = lmgr:getChildByName(item, "Label_17")
                    if data.pendingPraiseEnergy == 0 then label:setString("已结算") end
                end
            end
            function panel:showCircleReward()
                if not self.__praiseInbox then return fly(self) end
                self.parent.controller:getFriendCircleReward()
            end
        end,
        ["Scenes/Main/SubPanel/Ranking/RankingFightLayer"] = patchRankFights,
        ["Scenes/Match/View/ResultLayer/MatchResultLayer"] = patchMatchRewards,
        ["Scenes/Main/SubPanel/Ranking/RankingLayer"] = patchLocalRanking,
        ["Scenes/Main/SubPanel/Ranking/RankingShopLayer"] = patchRankingShop,
        ["Scenes/Main/SubPanel/HonorCup/HonorCupSelectPlayerLayer"] = patchCupRoster,
        ["Scenes.ChooseSponsor.ChooseSponsorScene"] = patchSponsorContract,
        ["Scenes/ChooseSponsor/ChooseSponsorScene"] = patchSponsorContract,
    }
    for name, patch in pairs(leaguePanels) do patch(package.loaded[name]) end
    local origRequire = require
    _G.require = function (name, ...)
        local mod = origRequire(name, ...)
        if leaguePanels[name] then leaguePanels[name](mod) end
        if name == cross .. "Layer" or name == cross .. "Fight" or name == cross .. "History" then
            patchCrossPanels(name, mod)
        elseif name == prepareControl then
            patchHomeCoach(mod)
            patchPrepareFriends(mod)
            patchGearPrepare(mod)
        elseif name == oldHall or name == oldInfo then
            patchOwnedKing(mod, name == oldHall)
        elseif name == hallDetail then
            patchHallDetail(mod)
        elseif name == refine then
            patchRefinePanel(mod)
        elseif name == hall then
            patchHallRecord(mod)
        elseif name == market then
            patchMarketButtons(mod)
        elseif name == "match/Match" then
            patchRedForward(mod)
        elseif name == trainPlayer or name == trainCoach then
            patchTrainingPrice(mod, name == trainCoach)
        elseif name == "Scenes/Match/View/CommonOptionPanel" and mod and not mod.__tutorialSkillHook then
            local init = mod.initSkillPanel
            mod.__tutorialSkillHook = true
            mod.initSkillPanel = function (self, ...)
                local panel = self.panelInfo
                if guide then guide.__skillPanelReady = false end
                if not panel or not panel.tutorialActiveSkill then
                    local ret = init(self, ...)
                    if guide and panel and panel.skillState == 2 and self.skillBtn and self.skillBtn.skill then
                        guide.__skillPanelReady = true
                    end
                    return ret
                end
                local player = self.info and self.info.player
                local mgr = player and player.skillmgr
                local special = self.controller and self.controller.equipFJJHJ
                local skill = mgr and ((special and mgr.newActiveSkill) or mgr.activeSkill)
                if skill and skill.info then
                    panel.skillState = 2
                    local ok, err = pcall(init, self, ...)
                    if ok and self.skillBtn and self.skillBtn.skill then
                        if guide then guide.__skillPanelReady = true end
                        return
                    end
                    print("[PATCH] tutorial skill unavailable", err)
                end
                panel.skillState = 0
                return init(self, ...)
            end
        elseif name == "Scenes/Match/Controller/NetController" then
            pcall(patchNetController, mod)
        elseif name == "Scenes/Match/Controller/MatchController" then
            pcall(patchMatchController, mod)
        elseif name == "Scenes/Match/View/ResultLayer/MatchResultLayer" then
            pcall(patchGroupResult, mod)
        elseif name == "Scenes/Match/View/ReportLayer" then
            pcall(patchReportLayer, mod)
        elseif name == "Scenes/Match/MatchScene" or name == "Scenes.Match.MatchScene" then
            pcall(patchMatchScene, mod)
        elseif name == "Scenes/Main/SubPanel/FootballBaby/FootballBabyInheritLayer" and not mod.__rebirthGuard then
            mod.__rebirthGuard = true
            local inherit = mod.shengHaiZiHandler
            mod.shengHaiZiHandler = function(self, resp)
                local data = resp and resp.data
                if not data or not data.member or not data.skills or not data.skills[1] then
                    local tips = {star="球员需真实强化至+22", study="请先学完所有可进修分支",
                        score="训练值尚未满", coach="请先获得私教", ticket="觉醒券不足",
                        rate="本次转生未成功", reborn="球员已转生"}
                    smgr:showTip(tips[data and data.reason] or "未满足转生条件")
                    return
                end
                return inherit(self, resp)
            end
        elseif name == "Scenes/Main/SubPanel/Player/PlayerBreak" and not mod.__breakSlots then
            mod.__breakSlots = true
            local create = mod.create
            mod.create = function(ok, old, new, callback)
                -- 3ebda0be 会逐格尝试加载空图。仅过滤动画中的占位，不修改详情或球员缓存。
                if old and old.equipSlots then
                    old = table.clone(old)
                    for i, item in pairs(old.equipSlots) do
                        if not item.pic or item.pic == "" or item.id == 0 then old.equipSlots[i] = nil end
                    end
                end
                return create(ok, old, new, callback)
            end
        elseif name == "Scenes/Main/SubPanel/Player/PlayerContorller" and not mod.__awakeGuard then
            mod.__awakeGuard = true
            local awake, score = mod.handlerPlayerAwake, mod.playerAwakeScore
            mod.handlerPlayerAwake = function(self, resp)
                if not (resp and resp.data and resp.data.member) then
                    smgr:showTip("觉醒条件不足或该项已经完成")
                    return
                end
                return awake(self, resp)
            end
            mod.playerAwakeScore = function(self, kind, callback, ticket)
                return score(self, kind, function(resp)
                    if not (resp and resp.data and resp.data.addScore) then
                        smgr:showTip("请检查觉醒条件和觉醒券数量")
                        return
                    end
                    callback(resp)
                end, ticket)
            end
        elseif name == "Scenes/Main/SubPanel/FootballBaby/PlayerInherit" and not mod.__evolvedIcon then
            mod.__evolvedIcon = true
            local create = mod.create
            mod.create = function(resp, ...)
                -- 591a7480 的结果动画读第一个技能。进化的分支可能暂未装备，避免改动球员缓存。
                local data = resp and resp.data
                local active = data and data.skills and data.skills[1]
                if active and data.skillEvo then
                    for _, branch in ipairs(active.upgradeSkill or {}) do
                        if branch.skillQualityLv == 2 and branch.learn then
                            local copy = {}
                            for k,v in pairs(data) do copy[k]=v end
                            copy.skills = {branch}
                            return create({data=copy}, ...)
                        end
                    end
                end
                return create(resp, ...)
            end
        elseif name == "Scenes/Main/SubPanel/Player/PlayerDetail" then
            pcall(patchPlayerDetailEquip, mod)
            patchGearSource(mod)
        elseif name == "Scenes/Main/SubPanel/Instance/InstancePower"
            or name == "Scenes/Main/SubPanel/Unions/UnionsIntance/UnionsInstancePower"
            or name == "Scenes/Main/SubPanel/Unions/UnionsExtreme/UnionsExtremeInfo"
            or name == "Scenes/Main/SubPanel/ExtremeMatch/ExtremeFightInfoLayer" then
            pcall(patchDropItemCounter, mod)
            if name == "Scenes/Main/SubPanel/Instance/InstancePower" then
                pcall(patchStormBatch, mod)
                patchPersonalGear(mod)
            end
            if name == "Scenes/Main/SubPanel/ExtremeMatch/ExtremeFightInfoLayer" then pcall(patchExtremeEnergy, mod) end
        end
        return mod
    end
    print("[PATCH] require hook 已安装")
end

local Application = class("Application")

function Application.ctor(self, packageRoot)
    self.packageRoot = packageRoot
end

-- 本机单人存档。这里的名字只是分档标签，不用注册，也不收取口令。
local function setupLocalProfile()
    local Login = require("Scenes/Login/LoginTest")
    local init = Login.init
    function Login:init(...)
        local result = init(self, ...)
        self.inputUser:setText("")
        self.inputUser:setPlaceHolder("存档名（留空用 guest）")
        self.inputPwd:setText("")
        self.inputPwd:setVisible(false)
        local bg = self.inputUser:getParent()
        bg:getChildByName("Label_10"):setString("本地单机")
        bg:getChildByName("Label_4"):setString("存档")
        local hint = bg:getChildByName("Label_5")
        hint:setPositionX(bg:getContentSize().width * 0.5)
        hint:setString("无需密码，请勿填写真实账号")
        bg:getParent():getChildByName("btn_create"):setVisible(false)
        return result
    end
    local function enter(self, sender, phase)
        if phase ~= 2 then return end
        local name = self.inputUser:getText() or ""
        if name == "" then name = "guest" end
        if #name > 20 or name:find("[^A-Za-z0-9_]") then
            smgr:showTip("存档名限 1 至 20 个英文字母、数字或下划线")
            return
        end
        self:connect()
        self:cloudCall("user@login", {name, "", "1"}, function(reply)
            if not reply or reply.state ~= 1 or not reply.data or not reply.data.userId then
                smgr:showTip("请检查电脑端本地服务与转发")
                return
            end
            self:handleLogin(reply)
        end)
    end
    Login.onLogin, Login.onCreate = enter, enter
end

function Application.run(self)
    loadGlobal()
    setupLocalProfile()
    self:_enterScene()
end

function Application._enterScene(self)
    log:info("@@@@@@@@@ private server enter (clean patch)")
    if cmgr then cmgr:open("local", 0, "local") end
    if kfcmgr then kfcmgr:open("local", 0, "local") end
    smgr:changeScene(Scenes.Start, { needUpdate = false, target = "0" })
end

return Application
