import base64
import binascii
import struct


def pyrogram_session_from_gramjs(session_string, api_id, user_id):
    if not session_string or session_string[0] != '1':
        raise ValueError('The connected Telegram session is not a supported GramJS session.')

    try:
        gramjs_data = base64.b64decode(session_string[1:], validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError('The connected GramJS session is invalid.') from error

    if len(gramjs_data) < 3:
        raise ValueError('The connected GramJS session is incomplete.')

    dc_id = gramjs_data[0]
    address_length = struct.unpack_from('>h', gramjs_data, 1)[0]
    if address_length <= 0 or address_length > 100:
        raise ValueError('The connected GramJS session has an invalid data-center address.')

    port_offset = 3 + address_length
    auth_key_offset = port_offset + 2
    if len(gramjs_data) != auth_key_offset + 256:
        raise ValueError('The connected GramJS session has an invalid auth key.')

    port = struct.unpack_from('>h', gramjs_data, port_offset)[0]
    if dc_id <= 0 or port <= 0:
        raise ValueError('The connected GramJS session has invalid data-center details.')
    if api_id <= 0 or user_id <= 0:
        raise ValueError('Telegram API ID and user ID must be positive integers.')

    auth_key = gramjs_data[auth_key_offset:]
    pyrogram_data = struct.pack(
        '>BI?256sQ?',
        dc_id,
        api_id,
        False,
        auth_key,
        user_id,
        False,
    )
    return base64.urlsafe_b64encode(pyrogram_data).decode('ascii').rstrip('=')
