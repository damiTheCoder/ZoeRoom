"""Loopback Muse realtime stand-in for local verification.

Connection 1 delivers cumulative partials for "Turn with me to Genesis chapter
one verse eight.", settles the turn, then closes 1011 with the session-limit
reason to exercise the engine's automatic reconnect.  Connection 2 streams a
new partial until the client sends endStream, then settles and closes 1000.
"""

from __future__ import annotations

import asyncio
import json
import sys

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

SENTENCE = "Turn with me to Genesis chapter one verse eight."
PARTIALS = [
    "Turn with me",
    "Turn with me to Genesis",
    "Turn with me to Genesis chapter one verse",
]


async def handle(websocket, number: int) -> None:
    audio_bytes = 0
    handshake = json.loads(await websocket.recv())
    print(
        "[fake] handshake:",
        {
            "accessToken": handshake.get("authorization", {}).get("accessToken"),
            "audioEncoding": handshake.get("audioEncoding"),
            "model": handshake.get("model"),
            "mode": handshake.get("mode"),
            "partialMode": handshake.get("partialMode"),
            "keywords": len(handshake.get("keywords") or []),
        },
        flush=True,
    )
    await websocket.send(json.dumps({"sessionId": f"fake-{number}"}))

    async def script() -> None:
        if number == 1:
            await asyncio.sleep(1.2)
            await websocket.send(
                json.dumps({"type": "speechStart", "turnId": 1})
            )
            for index, partial in enumerate(PARTIALS):
                await websocket.send(
                    json.dumps(
                        {
                            "type": "transcript",
                            "transcript": partial,
                            "final": False,
                            "audioProcessedMs": 500 + index * 700,
                        }
                    )
                )
                await asyncio.sleep(0.4)
            await websocket.send(
                json.dumps(
                    {
                        "type": "speechComplete",
                        "transcript": SENTENCE,
                        "turnId": 1,
                        "audioProcessedMs": 3200,
                    }
                )
            )
            await asyncio.sleep(0.6)
            print("[fake] closing session 1 (session limit)", flush=True)
            await websocket.close(code=1011, reason="Max session duration reached")
            return

        await asyncio.sleep(0.8)
        await websocket.send(json.dumps({"type": "speechStart", "turnId": 2}))
        await websocket.send(
            json.dumps(
                {
                    "type": "transcript",
                    "transcript": "and God said let there be light",
                    "final": False,
                    "audioProcessedMs": 1200,
                }
            )
        )

    script_task = asyncio.create_task(script())
    try:
        async for message in websocket:
            if isinstance(message, (bytes, bytearray)):
                audio_bytes += len(message)
                continue
            try:
                payload = json.loads(message)
            except (TypeError, ValueError):
                continue
            if payload.get("type") == "endStream":
                print(f"[fake] endStream on session {number}", flush=True)
                script_task.cancel()
                await websocket.send(
                    json.dumps(
                        {
                            "type": "speechComplete",
                            "transcript": "and God said let there be light.",
                            "turnId": 2,
                            "audioProcessedMs": 2400,
                        }
                    )
                )
                await websocket.close(code=1000)
                return
    except ConnectionClosed:
        pass
    finally:
        script_task.cancel()


async def handler(websocket) -> None:
    handler.connections = getattr(handler, "connections", 0) + 1
    number = handler.connections
    print(f"[fake] connection {number} open", flush=True)
    try:
        await handle(websocket, number)
    except ConnectionClosed:
        pass
    print(
        f"[fake] connection {number} closed after {audio_bytes} audio bytes "
        f"({audio_bytes / 32000.0:.1f}s)",
        flush=True,
    )


async def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 17991
    async with serve(handler, "127.0.0.1", port):
        print(f"[fake] listening on {port}", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
