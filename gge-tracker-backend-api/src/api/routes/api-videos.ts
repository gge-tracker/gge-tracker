import * as express from 'express';
import * as crypto from 'node:crypto';
import { RouteErrorMessagesEnum } from '../enums/errors.enums';
import { ApiHelper } from '../helper/api-helper';
import { HttpCache } from '../helper/http-cache';
import { CommunityVideos } from '../services/community-videos';

export abstract class ApiVideos implements ApiHelper {
  private static readonly CATALOG_MAX_AGE_SECONDS = 60;
  private static readonly THUMBNAIL_MAX_AGE_SECONDS = 86_400;
  private static readonly videos = new CommunityVideos();

  public static async getVideos(request: express.Request, response: express.Response): Promise<void> {
    try {
      const catalog = await this.videos.getCatalog();
      const caching = { etag: HttpCache.etagFromPayload(catalog), maxAgeSeconds: this.CATALOG_MAX_AGE_SECONDS };
      if (HttpCache.handleConditional(request, response, caching)) return;
      response.status(ApiHelper.HTTP_OK).send(catalog);
    } catch (error) {
      this.fail(request, response, error, 'getVideos');
    }
  }

  public static async getThumbnail(request: express.Request, response: express.Response): Promise<void> {
    try {
      const image = await this.videos.readThumbnail(ApiHelper.routeParam(request, 'videoId'));
      if (!image) {
        response.status(ApiHelper.HTTP_NOT_FOUND).send({ error: RouteErrorMessagesEnum.VideoNotFound });
        return;
      }
      const etag = `"${crypto.createHash('sha1').update(image).digest('hex')}"`;
      if (HttpCache.handleConditional(request, response, { etag, maxAgeSeconds: this.THUMBNAIL_MAX_AGE_SECONDS }))
        return;
      response.type('image/webp').status(ApiHelper.HTTP_OK).send(image);
    } catch (error) {
      this.fail(request, response, error, 'getThumbnail');
    }
  }

  private static fail(request: express.Request, response: express.Response, error: unknown, source: string): void {
    const { code, message } = ApiHelper.getHttpMessageResponse(ApiHelper.HTTP_INTERNAL_SERVER_ERROR);
    response.status(code).send({ error: message });
    ApiHelper.logError(error, source, request);
  }
}
