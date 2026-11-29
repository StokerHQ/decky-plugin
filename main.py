"""The plugin's backend: a client of Stoker's headless launcher (`stoker-launcher serve`) on its bridge socket.

The launcher does all the work - installing, running games, saves, sign-in. This only carries the bridge's messages:
calls from the frontend go to the socket and their answers come back; events the launcher pushes go to the
frontend as `stoker_event`. The socket is the user's own (`$XDG_RUNTIME_DIR/stoker-bridge.sock`, mode 0600), and its
peer is checked to be this user before anything is sent: the bridge installs and starts games.
"""

import asyncio
import json
import os
import socket
import struct
import uuid

import decky

RECONNECT_SECONDS = 3
CALL_TIMEOUT_SECONDS = 600
LINE_LIMIT = 16 * 1024 * 1024


def socket_path() -> str:
    """The launcher's bridge socket, by the launcher's own rule (BridgeSocket.DefaultPath)."""
    configured = os.environ.get("STOKER_BRIDGE_SOCKET")
    if configured:
        return configured
    runtime = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"
    return os.path.join(runtime, "stoker-bridge.sock")


def served_by_this_user(writer: asyncio.StreamWriter) -> bool:
    """Whether the socket's other end runs as this user, from the kernel (SO_PEERCRED)."""
    sock = writer.get_extra_info("socket")
    if sock is None:
        return False
    credentials = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
    _pid, uid, _gid = struct.unpack("3i", credentials)
    return uid == os.getuid()


class Bridge:
    """One connection to the launcher, made again whenever it is lost."""

    def __init__(self) -> None:
        self.writer: asyncio.StreamWriter | None = None
        self.pending: dict[str, asyncio.Future] = {}
        self.connected = False

    async def run(self) -> None:
        while True:
            try:
                reader, writer = await asyncio.open_unix_connection(socket_path(), limit=LINE_LIMIT)
                if not served_by_this_user(writer):
                    decky.logger.error("%s is served by another user; not using it", socket_path())
                    writer.close()
                else:
                    self.writer = writer
                    await self._connected(True)
                    while line := await reader.readline():
                        await self._received(line)
            except (OSError, ValueError) as error:
                if self.connected:
                    decky.logger.info("lost Stoker: %s", error)
            finally:
                self.writer = None
                for future in self.pending.values():
                    if not future.done():
                        future.set_result({"ok": False, "error": "Lost the connection to Stoker."})
                self.pending.clear()
                if self.connected:
                    await self._connected(False)
            await asyncio.sleep(RECONNECT_SECONDS)

    async def _connected(self, connected: bool) -> None:
        self.connected = connected
        decky.logger.info("Stoker %s", "connected" if connected else "disconnected")
        await decky.emit("stoker_connection", connected)

    async def _received(self, line: bytes) -> None:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            return
        answer_to = message.get("id")
        if answer_to is not None and answer_to in self.pending:
            future = self.pending.pop(answer_to)
            if not future.done():
                future.set_result(message)
        elif isinstance(message.get("event"), str):
            await decky.emit("stoker_event", message["event"], message.get("seq"), message.get("data"))

    async def call(self, method: str, params: dict | None) -> dict:
        writer = self.writer
        if writer is None:
            return {"ok": False, "error": "Stoker is not running on this Deck."}
        ident = uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        self.pending[ident] = future
        writer.write((json.dumps({"id": ident, "method": method, "params": params or {}}) + "\n").encode())
        await writer.drain()
        try:
            return await asyncio.wait_for(future, CALL_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            self.pending.pop(ident, None)
            return {"ok": False, "error": f"Stoker did not answer {method}."}


def shortcuts_file() -> str:
    """Which Steam shortcut belongs to which Stoker game, so the plugin only ever touches the ones it made."""
    return os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "shortcuts.json")


class Plugin:
    async def save_icon(self, game_id: str, base64_data: str) -> str:
        """Writes a game's icon where its shortcut can name it - Steam takes a shortcut's icon from a file - and
        answers the path."""
        import base64
        import re

        if not re.fullmatch(r"[0-9a-fA-F-]{36}", game_id):
            raise ValueError("not a game id")
        folder = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "icons")
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, f"{game_id}.png")
        with open(path, "wb") as icon:
            icon.write(base64.b64decode(base64_data))
        return path

    async def load_shortcuts(self) -> dict:
        try:
            with open(shortcuts_file(), encoding="utf-8") as stored:
                return json.load(stored)
        except (OSError, json.JSONDecodeError):
            return {}

    async def save_shortcuts(self, shortcuts: dict) -> None:
        os.makedirs(os.path.dirname(shortcuts_file()), exist_ok=True)
        temporary = shortcuts_file() + ".tmp"
        with open(temporary, "w", encoding="utf-8") as stored:
            json.dump(shortcuts, stored)
        os.replace(temporary, shortcuts_file())

    async def _main(self):
        self.bridge = Bridge()
        self.task = asyncio.get_running_loop().create_task(self.bridge.run())

    async def _unload(self):
        task = getattr(self, "task", None)
        if task is not None:
            task.cancel()

    async def call(self, method: str, params: dict | None = None) -> dict:
        """One bridge call: `{ ok: true, result }` or `{ ok: false, error }`."""
        return await self.bridge.call(method, params)

    async def connected(self) -> bool:
        return self.bridge.connected
