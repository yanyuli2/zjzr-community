-- Only this local service understands these profiles. No account credentials.
local Layer = require("Components/Layer")
local json = require("Core/json")
local Profiles = class("LocalProfiles")
local url = "http://127.0.0.1:21080/game-mock?"
local unavailable = "请启动电脑端服务，并检查 21080 端口转发"
local invalid = "存档响应不完整，请检查电脑端服务"

function Profiles.create()
    local node = Layer.create()
    local peer = tolua.getpeer(node)
    if not peer then peer = {}; tolua.setpeer(node, peer) end
    setmetatable(peer, Profiles)
    return node
end

local function setLabel(parent, id, text)
    local label = parent:getChildByName(id)
    if label then label:setString(text) end
    return label
end

function Profiles:onEnter()
    if self.view then return end
    rmgr:loadFrames(ResourceGroup.Module, frames.UI_Login)
    local bg = require("Components/Sprite").new({pic="background/login/login_bg01.jpg"})
    bg:setPosition(VisibleRect:center())
    self:addChild(bg)
    local root = lmgr:load(widget.path.loginTestUI)
    local panel = root:getChildByName("panel")
    local card = panel:getChildByName("img_login_bg")
    self:addChild(root)
    self.view = root
    for _, name in ipairs({"btn_create","btn_server"}) do
        local n = panel:getChildByName(name)
        if n then n:setVisible(false) end
    end
    local server = lmgr:getChildByName(root, "Panel_server")
    if server then server:setVisible(false) end
    setLabel(card,"Label_10","本地单机")
    setLabel(card,"Label_4","存档")
    local hint = setLabel(card,"Label_5","仅填写存档名，不需要账号或密码")
    if hint then hint:setPositionX(card:getContentSize().width/2) end
    local input = cc.EditBox:create(Size.create(435,40),cc.Scale9Sprite:create("ui/LoginTest/login_edit_box.png"))
    input:setAnchorPoint(Point.create(0,0.5))
    input:setPosition(Point.create(140,158))
    input:setPlaceHolder("留空进入 guest 存档")
    input:setText("")
    card:addChild(input)
    self.field = input
    self.go = panel:getChildByName("btn_login")
    if self.go.setTitleText then self.go:setTitleText("进入球队") end
    self.go:addTouchEventListener(function(_,phase)
        if phase == 2 and not self.pending then self:openProfile() end
    end)
end

function Profiles:onExit()
    self.pending = nil
    rmgr:removeFrames(frames.UI_Login)
end

function Profiles:openProfile()
    local profile = self.field:getText() or ""
    if profile == "" then profile="guest" end
    if #profile>20 or profile:find("[^A-Za-z0-9_]") then
        smgr:showTip("存档名限 1 至 20 个英文字母、数字或下划线")
        return
    end
    local tx = {}
    self.pending = tx
    local function fail(msg)
        if self.pending~=tx then return end
        self.pending=nil
        smgr:showTip(msg)
    end
    local function request(query, receive)
        local settled=false
        local function done(event)
            if self.pending~=tx or settled then return end
            settled=true
            if not event or event.name~="completed" or not event.request then return fail(unavailable) end
            local ok, reply = pcall(function()
                if event.request:getResponseStatusCode()~=200 then return nil end
                return json.decode(event.request:getResponseString())
            end)
            if not ok or type(reply)~="table" then return fail(unavailable) end
            if reply.state~=1 or type(reply.data)~="table" then return fail(invalid) end
            if not pcall(receive,reply.data) then fail(invalid) end
        end
        local started = pcall(function()
            local task=tifa.CCHttpRequest:createWithUrlLua(done,url..query,0)
            task:setTimeout(10)
            task:start()
        end)
        if not started then fail(unavailable) end
    end
    local function start(data)
        gmgr._offlineUid=tx.id
        gmgr.sessionId=tx.session
        gmgr.user.userId=tx.id
        if data then
            gmgr:updateUser(data)
            gmgr.user.hasName=true
            gmgr.user.userId=tx.id
            gmgr.user.guideInfo=data.guideInfo or data.guide or gmgr.user.guideInfo
            if guide then
                guide:enterGame()
                if gmgr.user.guideInfo then guide:updateGuideId(gmgr.user.guideInfo) end
            end
            emgr:dispatchEvent(Events.updatePlayer,true)
            emgr:dispatchEvent(Events.openFunc)
        else
            gmgr.user.playerId=0
            gmgr.user.hasName=false
        end
        smgr:changeScene("Main",{bgmType=2})
        self.pending=nil
    end
    local function readPlayer(data)
        if tostring(data.userId)~=tx.id or tostring(data.playerId)~=tx.id then return fail(invalid) end
        if type(data.playerName)~="string" or not tonumber(data.playerLv) then return fail(invalid) end
        start(data)
    end
    local function readList(data)
        local rows=data.playerList
        if type(rows)~="table" then return fail(invalid) end
        if next(rows)==nil then return start(nil) end
        if #rows~=1 or type(rows[1])~="table" or tostring(rows[1].playerId)~=tx.id then return fail(invalid) end
        request("action=player@getPlayerInfo&userId="..tx.id.."&param1="..tx.id.."&param2=0",readPlayer)
    end
    request("action=user@login&userId=1&param1="..profile.."&param2=&param3=1",function(data)
        local id=tostring(data.userId)
        if not id:match("^[1-9]%d*$") or type(data.sessionId)~="string" or data.sessionId=="" then return fail(invalid) end
        tx.id,tx.session=id,data.sessionId
        request("action=player@getPlayerList&userId="..id,readList)
    end)
end
return Profiles
