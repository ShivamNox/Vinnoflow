import base64
import struct
import unittest

from session_conversion import pyrogram_session_from_gramjs


class GramJSSessionConversionTests(unittest.TestCase):
    def test_converts_existing_session_auth_key_without_creating_a_login(self):
        auth_key = bytes(range(256))
        address = b'149.154.167.50'
        gramjs_data = (
            bytes([2])
            + struct.pack('>h', len(address))
            + address
            + struct.pack('>h', 443)
            + auth_key
        )
        gramjs_session = '1' + base64.b64encode(gramjs_data).decode('ascii')

        converted = pyrogram_session_from_gramjs(gramjs_session, 12345, 987654321)
        converted_data = base64.urlsafe_b64decode(converted + '=' * (-len(converted) % 4))
        dc_id, api_id, test_mode, restored_key, user_id, is_bot = struct.unpack(
            '>BI?256sQ?',
            converted_data,
        )

        self.assertEqual((dc_id, api_id, test_mode, user_id, is_bot), (2, 12345, False, 987654321, False))
        self.assertEqual(restored_key, auth_key)

    def test_rejects_an_invalid_or_unsupported_session(self):
        with self.assertRaisesRegex(ValueError, 'not a supported GramJS session'):
            pyrogram_session_from_gramjs('bad-session', 12345, 987654321)


if __name__ == '__main__':
    unittest.main()
