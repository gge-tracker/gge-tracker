import * as express from 'express';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { HttpCache } from '../helper/http-cache';
import { GameUpdateReports } from '../services/game-update-reports';

export abstract class ApiGameUpdates implements ApiHelper {
  private static readonly MAX_AGE_SECONDS = 300;

  public static async getUpdates(request: express.Request, response: express.Response): Promise<void> {
    try {
      this.send(request, response, { updates: await GameUpdateReports.shared.list() });
    } catch (error) {
      this.fail(request, response, error, 'getGameUpdates');
    }
  }

  public static async getUpdate(request: express.Request, response: express.Response): Promise<void> {
    try {
      const version = ApiHelper.routeParam(request, 'version');
      if (!GameUpdateReports.isVersion(version)) {
        response.status(ApiHelper.HTTP_BAD_REQUEST).send({ error: RouteErrorMessagesEnum.InvalidGameVersion });
        return;
      }
      const report = await GameUpdateReports.shared.read(version);
      if (!report) {
        response.status(ApiHelper.HTTP_NOT_FOUND).send({ error: RouteErrorMessagesEnum.GameVersionNotFound });
        return;
      }
      this.send(request, response, report);
    } catch (error) {
      this.fail(request, response, error, 'getGameUpdate');
    }
  }

  private static send(request: express.Request, response: express.Response, body: object): void {
    const caching = { etag: HttpCache.etagFromPayload(body), maxAgeSeconds: this.MAX_AGE_SECONDS };
    if (HttpCache.handleConditional(request, response, caching)) return;
    response.status(ApiHelper.HTTP_OK).send(body);
  }

  private static fail(request: express.Request, response: express.Response, error: unknown, source: string): void {
    const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
    response.status(code).send({ error: message });
    ApiHelper.logError(error, source, request);
  }
}
