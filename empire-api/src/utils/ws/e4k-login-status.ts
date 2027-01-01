import type { BaseSocket } from './base-socket.js';
import type { JsonFramePayload } from './json-frame-payload.js';

const E4kLoginStatus = {
  SUCCESS: 10_005,
  PLAYER_NOT_FOUND: 10_010,
  INVALID_PASSWORD: 10_011,
  BANNED: 10_012,
} as const;

const BANNED_RETRY_MS = 60 * 60 * 1000;

function handleE4kLoginRefusal(socket: BaseSocket, payload: JsonFramePayload, step = 'Login'): void {
  const { status } = payload;
  switch (status) {
    case E4kLoginStatus.INVALID_PASSWORD: {
      socket.countLoginFailure('login refused: wrong password');
      socket.kill();
      socket.nextAttemptAtMs = null;
      socket.error(
        `[connect] ${step} refused: wrong password (status 10011). The password was probably changed in the game. ` +
          'Auto-reconnect is off: put the new password in the credentials file, then call POST /instances/sync.',
      );
      return;
    }
    case E4kLoginStatus.BANNED: {
      socket.dumpBan(payload);
      socket.countLoginFailure('login refused: account banned');
      socket.handleErrorResponse(
        `${step} refused: account banned by the game (status 10012) 🔄 Retrying in 60 minutes...`,
        BANNED_RETRY_MS,
      );
      return;
    }
    default: {
      socket.countLoginFailure(`login refused (status ${status})`);
      socket.handleErrorResponse(`${step} failed with status: ${status} 🔄 Retrying in 5 minutes...`);
    }
  }
}

export { E4kLoginStatus, handleE4kLoginRefusal };
