import { BaseSocket, GgeServerType, SocketState } from './base-socket.js';
import { GgeEmpireSocketImpl } from './gge-socket-impl.js';

const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

class GgeEmpireSocket extends BaseSocket implements GgeEmpireSocketImpl {
  private loginRetryTimeout: NodeJS.Timeout | undefined;

  constructor(
    url: string,
    serverHeader: string,
    username: string,
    password: string,
    autoReconnect = true,
    instanceName = serverHeader,
  ) {
    super(url, serverHeader, GgeServerType.EP, autoReconnect, instanceName);
    this.url = url;
    this.serverHeader = serverHeader;
    this.username = username;
    this.password = password;
    this.reconnect = true;
    this.connectMethod = this.connect.bind(this);
  }

  public async connect(): Promise<void> {
    try {
      this.log('[connect] Connecting to EP socket server:', this.url, '...');
      this.init();
      this.onError = (error): void => this.handleErrorState(error);
      this.onClose = (code, reason): void => this.handleCloseState(code, reason);

      if (!(await this.opened.wait(60_000))) throw new Error('Socket not connected');
      this.log('[connect] Socket connected, sending login commands...');
      this.sendXmlMessage('sys', 'verChk', '0', "<ver v='166' />");
      await this.waitForXmlResponse('sys', 'apiOK', '0');
      const responseAsync = this.waitForJsonResponse('nfo');
      this.sendXmlMessage(
        'sys',
        'login',
        '0',
        `<login z='${this.serverHeader}'><nick><![CDATA[]]></nick><pword><![CDATA[1065004%fr%0]]></pword></login>`,
      );
      const nfoResponse = await responseAsync;
      this.raiseForStatus(nfoResponse);
      this.sendXmlMessage('sys', 'autoJoin', '-1', '');
      await this.waitForXmlResponse('sys', 'joinOK', '1');
      const roundTripStartedAt = Date.now();
      this.sendXmlMessage('sys', 'roundTrip', '1', '');
      await this.waitForXmlResponse('sys', 'roundTripRes', '1');
      this.recordRoundTrip(Date.now() - roundTripStartedAt);
      this.sendLoginMessage();
      this.log('[connect] Sent login command to socket with username:', this.username);
      const lliResponse = await this.waitForJsonResponse('lli');
      if (lliResponse.payload.status === 0) {
        void this.pingAndCheck();
        await this.checkConnection();
      } else {
        this.handleLoginFailure(lliResponse);
      }
    } catch (error) {
      this.error('[connect] Error during connection process:', error instanceof Error ? error.message : error);
      this.noteDownReason(`connection failed: ${error instanceof Error ? error.message : String(error)}`);
      this.kill();
      this.noteNextAttempt(60 * 2 * 1000);
      setTimeout(
        () => {
          this.log('Retrying connection after login failure...');
          this.socketState = SocketState.CONNECTING;
          this.reconnect = true;
          void this.connect();
        },
        60 * 2 * 1000,
      );
    }
  }

  public override kill(): void {
    clearTimeout(this.loginRetryTimeout);
    super.kill();
  }

  /**
   * Reacts to a login the game refused
   *
   * Every delay below is the one the game asked for: reconnecting sooner gets the account
   * rate-limited, so none of them may be shortened
   */
  private handleLoginFailure(lliResponse: {
    payload: { status: number; body?: string | null; data?: Record<string, unknown> };
  }): void {
    switch (lliResponse.payload.status) {
      case 21: {
        this.countLoginFailure('login refused: invalid credentials');
        this.kill();
        this.error('[connect] Login failed: Invalid credentials. Please check your USERNAME and PASSWORD.');
        return;
      }
      case 27: {
        this.dumpBan(lliResponse.payload);
        this.kill();
        const banDurationinSeconds = lliResponse.payload.data?.RS ? Number(lliResponse.payload.data.RS) : -1;
        const banDurationMessage =
          banDurationinSeconds > 0
            ? `Account is banned for another ${Math.ceil(banDurationinSeconds / 60)} minutes.`
            : 'Account is permanently banned.';
        const banLength = banDurationinSeconds > 0 ? ` for ${Math.ceil(banDurationinSeconds / 60)} min` : '';
        this.countLoginFailure(`login refused: account banned${banLength}`);
        this.error(`[connect] Login failed: Account is banned. ${banDurationMessage}`);
        this.restartAfter(
          banDurationinSeconds > 0 ? banDurationinSeconds * 1000 : 60 * 60 * 1000,
          'Retrying connection after ban duration...',
        );
        return;
      }
      case 453: {
        const timeoutDurationInSeconds = lliResponse.payload.data?.CD ? Number(lliResponse.payload.data.CD) : 300;
        this.countLoginFailure('login refused: too many login attempts');
        this.error(
          '[connect] Login failed: Too many login attempts. Retrying in ' +
            Math.ceil(timeoutDurationInSeconds / 60) +
            ' minutes...',
        );
        this.kill();
        this.restartAfter(timeoutDurationInSeconds * 1000, 'Retrying connection after too many login attempts...');
        return;
      }
      default: {
        this.countLoginFailure(`login refused (status ${lliResponse.payload.status})`);
        this.error(`Login failed with status: ${lliResponse.payload.status} 🔄 Retrying in 1 minute...`);
        this.kill();
        this.restartAfter(60 * 1000, 'Retrying connection after login failure...');
      }
    }
  }

  private restartAfter(requestedDelayMs: number, message: string): void {
    const delayMilliseconds = Math.min(requestedDelayMs, MAX_TIMER_DELAY_MS);
    this.noteNextAttempt(delayMilliseconds);
    this.loginRetryTimeout = setTimeout(() => {
      this.log(message);
      this.socketState = SocketState.CONNECTING;
      this.reconnect = true;
      void this.restart();
    }, delayMilliseconds);
  }

  private sendLoginMessage(): void {
    super.sendJsonCommand('lli', {
      CONM: 175,
      RTM: 24,
      ID: 0,
      PL: 1,
      NOM: this.username,
      PW: this.password,
      LT: null,
      LANG: 'fr',
      DID: '0',
      AID: '1760000000000000000',
      KID: '',
      REF: 'https://empire.goodgamestudios.com',
      GCI: '',
      SID: 9,
      PLFID: 1,
    });
  }
}

export { GgeEmpireSocket };
