-- Build-time only, never run client scripts during compilation.
local function read(path)
    local h=assert(io.open(path,"rb"))
    local data=h:read("*a")
    h:close()
    return data
end
local function compile(source,target)
    local code=assert(loadstring(source,"=local-profile"))
    local file=assert(io.open(target,"wb"))
    assert(file:write(string.dump(code,true)))
    assert(file:close())
    assert(loadstring(read(target),"=verify"))
end
local app=read("Application.lua")
-- LocalProfiles owns the entire form. Do not initialize the older account form.
local before=assert(app:find("local function setupLocalProfile()",1,true))
local start=app:sub(1,before-1)..[[
function Application.run(self)
    loadGlobal()
    self:_enterScene()
end
function Application._enterScene(self)
    rmgr:loadCommonFrame()
    smgr:changeScene("Login")
end
return Application
]]
compile(start,"entry.bin")
compile(read("LoginController.lua"),"scene.bin")
compile(read("LoginTest.lua"),"profile.bin")
