import asyncio
import hmac
import logging
import os
import tempfile
from pathlib import Path

from aiohttp import web
from pyrogram import Client
from pytgcalls import PyTgCalls
from pytgcalls.types import CallConfig

from session_conversion import pyrogram_session_from_gramjs


logging.basicConfig(level=logging.INFO, format='[voice-sidecar] %(message)s')
logger = logging.getLogger('voice-sidecar')

ACTIVE_CALL = web.AppKey('active_call', int | None)
TELEGRAM_CLIENT = web.AppKey('telegram_client', Client)
CALLS = web.AppKey('calls', PyTgCalls)
SHUTDOWN_EVENT = web.AppKey('shutdown_event', asyncio.Event)


def is_authorized(request):
    token = os.environ.get('PYTGCALLS_SIDECAR_TOKEN', '')
    return bool(token) and hmac.compare_digest(
        request.headers.get('Authorization', ''),
        f'Bearer {token}',
    )


def unauthorized():
    return web.json_response({'ok': False, 'error': 'Unauthorized.'}, status=401)


async def health(request):
    if not is_authorized(request):
        return unauthorized()
    return web.json_response({'ok': True})


async def call(request):
    if not is_authorized(request):
        return unauthorized()

    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError('Expected a JSON object.')
        user_id = int(body.get('userId', 0))
        access_hash = int(body.get('accessHash', 0))
        audio_path = Path(str(body.get('audioPath', ''))).resolve()
    except (TypeError, ValueError, web.HTTPException):
        return web.json_response({'ok': False, 'error': 'Invalid call request.'}, status=400)

    if user_id <= 0 or access_hash == 0:
        return web.json_response({'ok': False, 'error': 'A valid Telegram user ID and access hash are required.'}, status=400)
    if audio_path.suffix.lower() not in {'.wav', '.mp3'} or not audio_path.is_file():
        return web.json_response({'ok': False, 'error': 'The voice alert audio file is missing or invalid.'}, status=400)
    try:
        audio_path.relative_to(Path(tempfile.gettempdir()).resolve())
    except ValueError:
        return web.json_response({'ok': False, 'error': 'The audio file must be inside the system temporary directory.'}, status=400)

    if request.app[ACTIVE_CALL] is not None:
        return web.json_response({'ok': False, 'error': 'Another Telegram voice call is already active.'}, status=409)

    request.app[ACTIVE_CALL] = user_id
    try:
        await request.app[TELEGRAM_CLIENT].storage.update_peers([
            (user_id, access_hash, 'user', None, None),
        ])
        await asyncio.wait_for(
            request.app[CALLS].play(
                user_id,
                str(audio_path),
                CallConfig(timeout=20),
            ),
            timeout=30,
        )
        return web.json_response({'ok': True, 'connected': True})
    except asyncio.CancelledError:
        try:
            await request.app[CALLS].leave_call(user_id)
        except Exception as error:
            logger.warning('Call cleanup after request cancellation failed: %s', error)
        request.app[ACTIVE_CALL] = None
        raise
    except Exception as error:
        try:
            await request.app[CALLS].leave_call(user_id)
        except Exception as cleanup_error:
            logger.warning('Call cleanup after setup failure failed: %s', cleanup_error)
        request.app[ACTIVE_CALL] = None
        logger.warning('Outgoing private call failed: %s', error)
        return web.json_response({'ok': False, 'error': str(error) or 'Telegram call setup failed.'}, status=502)


async def stop(request):
    if not is_authorized(request):
        return unauthorized()
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError('Expected a JSON object.')
        user_id = int(body.get('userId', 0))
    except (TypeError, ValueError, web.HTTPException):
        return web.json_response({'ok': False, 'error': 'Invalid call request.'}, status=400)

    active_call = request.app[ACTIVE_CALL]
    if active_call is None:
        return web.json_response({'ok': True, 'stopped': False})
    if active_call != user_id:
        return web.json_response({'ok': False, 'error': 'The active call recipient does not match.'}, status=409)

    try:
        await request.app[CALLS].leave_call(user_id)
        request.app[ACTIVE_CALL] = None
        return web.json_response({'ok': True, 'stopped': True})
    except Exception as error:
        logger.warning('Could not stop outgoing private call: %s', error)
        return web.json_response({'ok': False, 'error': str(error) or 'Could not stop the Telegram call.'}, status=502)


async def shutdown(request):
    if not is_authorized(request):
        return unauthorized()
    if request.app[ACTIVE_CALL] is not None:
        return web.json_response({'ok': False, 'error': 'Stop the active call before shutting down.'}, status=409)

    asyncio.get_running_loop().call_later(
        0.1,
        request.app[SHUTDOWN_EVENT].set,
    )
    return web.json_response({'ok': True, 'shuttingDown': True})


async def start_clients(app):
    required = (
        'PYTGCALLS_API_ID',
        'PYTGCALLS_API_HASH',
        'PYTGCALLS_GRAMJS_SESSION_STRING',
        'PYTGCALLS_USER_ID',
        'PYTGCALLS_SIDECAR_TOKEN',
    )
    missing = [key for key in required if not os.environ.get(key, '').strip()]
    if missing:
        raise RuntimeError(f'Missing connected Telegram account settings: {", ".join(missing)}')

    try:
        api_id = int(os.environ['PYTGCALLS_API_ID'])
        user_id = int(os.environ['PYTGCALLS_USER_ID'])
    except ValueError as error:
        raise RuntimeError('Telegram API ID and connected user ID must be integers.') from error
    if user_id <= 0:
        raise RuntimeError('The connected Telegram account must be a personal user account.')
    session_string = pyrogram_session_from_gramjs(
        os.environ['PYTGCALLS_GRAMJS_SESSION_STRING'],
        api_id,
        user_id,
    )

    client = Client(
        'vinnoflow-call-sidecar',
        api_id=api_id,
        api_hash=os.environ['PYTGCALLS_API_HASH'],
        session_string=session_string,
    )
    await client.start()
    try:
        user = await client.get_me()
        if user is None or user.id != user_id or user.is_bot:
            raise RuntimeError('The existing Vinnoflow Telegram session did not restore as the connected personal account.')
        calls = PyTgCalls(client)
        await calls.start()
    except Exception:
        await client.stop()
        raise
    app[TELEGRAM_CLIENT] = client
    app[CALLS] = calls
    app[ACTIVE_CALL] = None
    logger.info('Telegram call sidecar is ready.')


async def stop_clients(app):
    active_call = app.get(ACTIVE_CALL)
    if active_call is not None:
        try:
            await app[CALLS].leave_call(active_call)
        except Exception as error:
            logger.warning('Call cleanup during shutdown failed: %s', error)
    client = app.get(TELEGRAM_CLIENT)
    if client is not None:
        try:
            await client.stop()
        except Exception as error:
            logger.warning('Telegram client shutdown failed: %s', error)


async def main():
    port = int(os.environ.get('PYTGCALLS_SIDECAR_PORT', '38471'))
    app = web.Application(client_max_size=16_384)
    app[SHUTDOWN_EVENT] = asyncio.Event()
    app.on_startup.append(start_clients)
    app.on_cleanup.append(stop_clients)
    app.router.add_get('/health', health)
    app.router.add_post('/call', call)
    app.router.add_post('/stop', stop)
    app.router.add_post('/shutdown', shutdown)

    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, '127.0.0.1', port)
    await site.start()
    try:
        await app[SHUTDOWN_EVENT].wait()
    finally:
        await runner.cleanup()


if __name__ == '__main__':
    asyncio.run(main())
