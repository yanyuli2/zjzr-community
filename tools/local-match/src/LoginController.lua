-- Local profiles have their own screen, independent of account/channel providers.
local Profiles = class("LoginController")
function Profiles:ctor(scene)
    self._scene = scene
end
function Profiles:showLogin()
    local ui = require("Scenes/Login/LoginTest")
    self._loginLayer = ui.create()
    self._scene:addObject(self._loginLayer, "ui")
end
return Profiles
