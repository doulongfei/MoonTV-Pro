"""Run the real CAS Lua against isolated in-memory Redis/JSON fixtures.

Optional local verification: python3 scripts/test-play-record-cas.py
Requires a system liblua5.4/liblua5.3, never a Redis server or credentials.
"""
import ctypes
import ctypes.util
from pathlib import Path
import re
import sys


library = ctypes.util.find_library("lua5.4") or ctypes.util.find_library("lua5.3")
if not library:
    print("CAS Lua verification unavailable: install a system Lua shared library")
    sys.exit(77)

source = (Path(__file__).resolve().parents[1] / "src/lib/play-record-cas.ts").read_text()
script = re.search(r"PLAY_RECORD_CAS_SCRIPT = `(.*?)`;", source, re.S).group(1)
program = r"""
local database, encoded, serial = {}, {}, 0
local function copy(value)
  if type(value) ~= 'table' then return value end
  local result = {}
  for key, item in pairs(value) do result[key] = copy(item) end
  return result
end
cjson = {
  encode = function(value)
    serial = serial + 1
    local key = 'json:' .. serial
    encoded[key] = copy(value)
    return key
  end,
  decode = function(value)
    assert(encoded[value], 'unknown JSON fixture')
    return copy(encoded[value])
  end,
}
redis = { call = function(command, key, value)
  if command == 'GET' then return database[key] end
  assert(command == 'SET', 'unexpected Redis operation')
  database[key] = value
  return 'OK'
end }
local apply = function()
""" + script + r"""
end
local key = 'u:alice:pr:source+film'
KEYS = { key }
local function save(time, expected, writer, sequence)
  ARGV = { cjson.encode({title = 'Film', play_time = time}),
    tostring(expected), writer, tostring(sequence) }
  return apply()
end
local function current() return cjson.decode(database[key]) end

-- Upgrade an existing record without a revision, preserving intentional seek zero.
database[key] = cjson.encode({title = 'Film', play_time = 100})
assert(save(120, 0, 'a', 1)[1] == 1)
assert(current().revision == 1 and current().play_time == 120)
assert(save(999, 0, 'a', 1)[1] == 1) -- retry is idempotent, not a second write
assert(current().revision == 1 and current().play_time == 120)
local stale = save(110, 0, 'b', 1)
assert(stale[1] == 0 and stale[3] == 'revision')
assert(save(0, 1, 'a', 2)[1] == 1)
assert(current().revision == 2 and current().play_time == 0)

-- A newer exit checkpoint may arrive before an older in-flight request.
assert(save(140, 2, 'a', 4)[1] == 1)
local old = save(130, 2, 'a', 3)
assert(old[1] == 0 and old[3] == 'superseded')
assert(current().revision == 3 and current().play_time == 140)
assert(save(150, 2, 'a', 5)[1] == 1) -- same writer's next sequence can advance
assert(current().revision == 4)

-- Another device's committed write ends that same-writer exception.
assert(save(160, 4, 'b', 2)[1] == 1)
assert(save(170, 4, 'a', 6)[1] == 0)
assert(current().revision == 5 and current().play_time == 160)
assert(save(0, 5, 'a', 7)[1] == 1) -- a new action after reading revision 5
assert(current().revision == 6 and current().play_time == 0)

-- Background metadata refreshes use CAS too, without borrowing a browser writer.
assert(save(0, 5, '', 0)[1] == 0)
assert(save(0, 6, '', 0)[1] == 1)
assert(current().revision == 7 and current().__sync == nil)
assert(save(180, 6, 'a', 8)[1] == 0)

-- First write and malformed legacy private fields remain well-defined.
database[key] = nil
assert(save(20, 0, 'new', 1)[1] == 1 and current().revision == 1)
database[key] = cjson.encode({title = 'Film', play_time = 10, __sync = 'legacy'})
assert(save(30, 0, 'new', 1)[1] == 1)
"""

lua = ctypes.CDLL(library)
lua.luaL_newstate.restype = ctypes.c_void_p
lua.luaL_openlibs.argtypes = [ctypes.c_void_p]
lua.luaL_loadstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
lua.luaL_loadstring.restype = ctypes.c_int
lua.lua_pcallk.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                         ctypes.c_ssize_t, ctypes.c_void_p]
lua.lua_pcallk.restype = ctypes.c_int
lua.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(ctypes.c_size_t)]
lua.lua_tolstring.restype = ctypes.c_char_p
lua.lua_close.argtypes = [ctypes.c_void_p]
state = lua.luaL_newstate()
try:
    lua.luaL_openlibs(state)
    status = lua.luaL_loadstring(state, program.encode())
    if status == 0:
        status = lua.lua_pcallk(state, 0, 0, 0, 0, None)
    if status:
        message = lua.lua_tolstring(state, -1, None)
        raise RuntimeError(message.decode() if message else "Lua verification failed")
    print("PASS: real Lua CAS, isolated Redis fixtures (legacy, revisions, retries, exit ordering, seek zero, cron)")
finally:
    lua.lua_close(state)
