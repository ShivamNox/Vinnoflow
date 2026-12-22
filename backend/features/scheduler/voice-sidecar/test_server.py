import asyncio
import os
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer, make_mocked_request

from server import ACTIVE_CALL, CALLS, SHUTDOWN_EVENT, TELEGRAM_CLIENT, call, shutdown


class SidecarAudioValidationTests(unittest.IsolatedAsyncioTestCase):
    async def test_call_accepts_generated_mp3_and_legacy_wav(self):
        app = web.Application()
        telegram_client = Mock()
        telegram_client.storage.update_peers = AsyncMock()
        calls = Mock()
        calls.play = AsyncMock()
        app[ACTIVE_CALL] = None
        app[TELEGRAM_CLIENT] = telegram_client
        app[CALLS] = calls
        app.router.add_post('/call', call)

        with patch.dict(os.environ, {'PYTGCALLS_SIDECAR_TOKEN': 'test-token'}):
            async with TestClient(TestServer(app)) as client:
                for suffix in ('.mp3', '.wav'):
                    with tempfile.TemporaryDirectory() as temp_directory:
                        audio_path = os.path.join(temp_directory, f'alert{suffix}')
                        with open(audio_path, 'wb'):
                            pass
                        response = await client.post(
                            '/call',
                            headers={'Authorization': 'Bearer test-token'},
                            json={'userId': 123, 'accessHash': 456, 'audioPath': audio_path},
                        )

                    self.assertEqual(response.status, 200)
                    self.assertEqual(await response.json(), {'ok': True, 'connected': True})
                    calls.play.assert_awaited()
                    app[ACTIVE_CALL] = None
        self.assertEqual(calls.play.await_count, 2)


class SidecarShutdownTests(unittest.IsolatedAsyncioTestCase):
    async def test_authenticated_shutdown_waits_until_no_call_is_active(self):
        app = web.Application()
        shutdown_event = asyncio.Event()
        app[SHUTDOWN_EVENT] = shutdown_event
        app[ACTIVE_CALL] = 123
        request = make_mocked_request(
            'POST',
            '/shutdown',
            headers={'Authorization': 'Bearer test-token'},
            app=app,
        )

        with patch.dict(os.environ, {'PYTGCALLS_SIDECAR_TOKEN': 'test-token'}):
            response = await shutdown(request)

        self.assertEqual(response.status, 409)
        self.assertFalse(shutdown_event.is_set())

    async def test_authenticated_shutdown_signals_clean_exit(self):
        app = web.Application()
        shutdown_event = asyncio.Event()
        app[SHUTDOWN_EVENT] = shutdown_event
        app[ACTIVE_CALL] = None
        request = make_mocked_request(
            'POST',
            '/shutdown',
            headers={'Authorization': 'Bearer test-token'},
            app=app,
        )

        with patch.dict(os.environ, {'PYTGCALLS_SIDECAR_TOKEN': 'test-token'}):
            response = await shutdown(request)

        self.assertEqual(response.status, 200)
        await asyncio.wait_for(shutdown_event.wait(), timeout=1)

    async def test_shutdown_rejects_missing_authentication(self):
        app = web.Application()
        app[SHUTDOWN_EVENT] = asyncio.Event()
        app[ACTIVE_CALL] = None
        request = make_mocked_request('POST', '/shutdown', app=app)

        with patch.dict(os.environ, {'PYTGCALLS_SIDECAR_TOKEN': 'test-token'}):
            response = await shutdown(request)

        self.assertEqual(response.status, 401)
        self.assertFalse(app[SHUTDOWN_EVENT].is_set())


if __name__ == '__main__':
    unittest.main()
