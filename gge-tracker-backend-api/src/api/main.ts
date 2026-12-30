/**
 * Main API server entry point for the gge-tracker backend API project
 * This file sets up the Express application, middleware, and routes
 * It also configures logging, rate limiting, and connects to Redis
 *
 * @remarks
 * Each section of the code is clearly marked with comments to indicate its purpose
 * Documentation comments are used with @swagger tags to generate API documentation
 * The server listens on port 3000 and handles various API endpoints
 * related to Goodgame Empire assets, languages, status, events, and more
 *
 * @packageDocumentation
 * @module Main
 * @preferred
 * @see {@link ApiControllerManager} for route handling logic
 * @see {@link ApiGgeTrackerManager} for GGE Tracker API interactions
 * @see {@link RateLimiterRedis} for rate limiting configuration
 * @see {@link redis} for Redis client library
 * @see {@link createClient} for Redis client setup
 * @see {@link express} for Express application framework
 * @see {@link cors} for Cross-Origin Resource Sharing configuration
 * @see {@link morgan} for HTTP request logging
 * @see {@link compression} for response compression
 * @see {@link axios} for HTTP requests
 * @see {@link dotenv} for environment variable management
 */

import './tracing';
import compression from 'compression';
import cors from 'cors';
import { config } from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import morgan from 'morgan';
import { RateLimiterRedis } from 'rate-limiter-flexible';
import { createClient } from 'redis';
import { ApiRoutingController } from './controllers/api-routing.controller';
import { GgeTrackerApiGuardActivity } from './guard/ggetracker-guard-activity';
import { AdminGuard } from './guard/admin-guard';
import { BYPASSED_ROUTES } from './guard/bypassed-routes';
import { ApiGgeTrackerManager } from './managers/api.manager';
import { errorCodeMiddleware } from './helper/error-codes';
import { HttpCache } from './helper/http-cache';
import { ApiHelper } from './helper/api-helper';
import { createCacheStore } from './helper/cache/cache-namespace';
import { OfferPriceTables } from './services/offer-price-tables';
import { OfferSnapshot } from './services/offer-snapshot';
import { StoreAccountRegistry } from './services/store-account-registry';
import { DailyDatasets } from './services/daily-datasets';
import { TemporaryServerSettings } from './helper/temporary-server-settings';
import { DivisionRounds } from './helper/division-rounds';
import { ProfilePopularity } from './services/profile-popularity';

/* ------------------------------------------------
 *           Redis Client Configuration
 * ------------------------------------------------ */
const redisClient = createClient({
  url: process.env.REDIS_URL,
});
// eslint-disable-next-line unicorn/prefer-top-level-await
redisClient.connect().catch((error) => {
  console.error('Redis connection failed:', error);
});
// node-redis reconnects on its own, so a Redis restart must not take the API down.
redisClient.on('error', (error: Error) => {
  console.error('Redis client error:', error.message);
});

/* ------------------------------------------------
 *      Environment Variables Configuration
 * ------------------------------------------------ */
config({ quiet: true });

/* ------------------------------------------------
 *           Express Application Setup
 * ------------------------------------------------ */
const APPLICATION_PORT = 3000;
const app = express();
app.disable('x-powered-by');
app.use(express.json());
app.use(
  cors({
    origin: '*',
    methods: ['GET', 'POST', 'HEAD', 'OPTIONS'],
    maxAge: 86_400,
    exposedHeaders: [
      'ETag',
      'X-Data-Version',
      'X-Next-Cursor',
      'X-Has-More',
      'X-Item-Count',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'X-RateLimit-Window',
      'X-RateLimit-Daily-Limit',
      'X-RateLimit-Daily-Remaining',
      'Retry-After',
      'X-Offers-Fetched-At',
      'X-Offers-Currency',
      'X-Offers-Prices-Learned-At',
    ],
  }),
);
app.use(errorCodeMiddleware);
app.use(HttpCache.uncacheableFailures);
app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
  if (error instanceof SyntaxError && 'body' in error) {
    response.status(400).json({
      error: 'Invalid JSON in request body',
    });
    return;
  }
  next(error);
});

app.set('trust proxy', true);

/* ------------------------------------------------
 *      Logging & Rate Limiter Configuration
 * ------------------------------------------------ */
const rateLimiter = new RateLimiterRedis({
  storeClient: redisClient,
  useRedisPackage: true,
  points: ApiHelper.RATE_LIMIT_POINTS,
  duration: ApiHelper.RATE_LIMIT_DURATION_SECONDS,
  insuranceLimiter: new RateLimiterRedis({
    storeClient: redisClient,
    useRedisPackage: true,
    points: 100,
    duration: 60,
  }),
});
const bypassRules = BYPASSED_ROUTES.map((route) => route.rule);

const managerInstance = new ApiGgeTrackerManager();

morgan.token('origin', (request) => request.headers['origin'] || '-');
morgan.token('user-agent', (request) => request.headers['user-agent'] || '-');
const ggeTrackerApiGuardActivity = GgeTrackerApiGuardActivity.getInstance()
  .setUpRateLimiter(rateLimiter)
  .setUpManagerInstance(managerInstance);
app.use(async (request, response, next) =>
  ggeTrackerApiGuardActivity.guardActivityMiddleware(request, response, next, bypassRules),
);

setInterval(() => void ggeTrackerApiGuardActivity.flushLogs(), ggeTrackerApiGuardActivity.getLogFlushInterval());

app.use(
  morgan((tokens, request, response) => {
    ggeTrackerApiGuardActivity.recordMorganRequest(tokens, request, response);
    return null;
  }),
);

const routingInstance = new ApiRoutingController(
  managerInstance,
  createCacheStore(redisClient, process.env.REDIS_CACHE_PREFIX),
);

// Protected routes require the gge-server header
// These routes are specific to a gge server and may require additional validation
const protectedRoutes = express.Router();
// Public routes do not require the gge-server header
// These routes are accessible to everyone, and are not specific to a gge server
const publicRoutes = express.Router();

publicRoutes.get('/docs', routingInstance.getDocumentation.bind(routingInstance));

publicRoutes.put('/assets/update/:token', routingInstance.updateAssets.bind(routingInstance));

publicRoutes.get('/admin/api-keys', AdminGuard.require, routingInstance.listApiKeys.bind(routingInstance));
publicRoutes.get('/admin/api-keys/limits', AdminGuard.require, routingInstance.getApiKeyLimits.bind(routingInstance));
publicRoutes.post('/admin/api-keys', AdminGuard.require, routingInstance.createApiKey.bind(routingInstance));
publicRoutes.patch('/admin/api-keys/:keyId', AdminGuard.require, routingInstance.updateApiKey.bind(routingInstance));
publicRoutes.post(
  '/admin/api-keys/:keyId/revoke',
  AdminGuard.require,
  routingInstance.revokeApiKey.bind(routingInstance),
);

/**
 * @swagger
 * /assets/images/{asset}:
 *   get:
 *     summary: Get a specific rendered image for a Goodgame Empire asset
 *     description: >
 *       Returns the rendered image for the specified Goodgame Empire asset. WebP is returned when the
 *       request accepts it and PNG otherwise, so the response varies on the Accept header
 *     tags:
 *       - Assets
 *     parameters:
 *       - in: path
 *         name: asset
 *         required: true
 *         description: The name of the Goodgame Empire image to retrieve
 *         example: "keepbuildinglevel8.png"
 *         schema:
 *           type: string
 *       - in: query
 *         name: level
 *         required: false
 *         description: The level of the asset to render
 *         example: "3"
 *         schema:
 *           type: string
 *       - in: query
 *         name: type
 *         required: false
 *         description: The variant family to render
 *         example: "gate"
 *         schema:
 *           type: string
 *           enum: [gate, defence, tower]
 *       - in: query
 *         name: quality
 *         required: false
 *         description: The variant within the family, as named by the game data
 *         example: "basic"
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response with the requested image. The image will be returned in PNG or WebP format
 *       400:
 *         description: The asset name or one of the variant parameters is invalid
 *       404:
 *         description: No renderable asset matches the requested name and variant
 */
publicRoutes.get('/assets/images/:asset', routingInstance.getGeneratedImage.bind(routingInstance));

/**
 * @swagger
 * /assets/common/{asset}:
 *   get:
 *     summary: Get specific Goodgame Empire asset
 *     description: Returns the specified Goodgame Empire asset in .js, .json, .png, .webp formats
 *     tags:
 *       - Assets
 *     parameters:
 *       - in: path
 *         name: asset
 *         required: true
 *         description: The name of the Goodgame Empire asset to retrieve
 *         example: "keepbuildinglevel8.json"
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response with the requested asset. The asset will be returned in the requested format
 */
publicRoutes.get('/assets/common/:asset', routingInstance.getAsset.bind(routingInstance));

/**
 * @swagger
 * /assets/items:
 *   get:
 *     summary: Get current Goodgame Empire items
 *     description: Returns  all building items, effect type items, effect items and construction items
 *     tags:
 *       - Assets
 *     responses:
 *       200:
 *         description: Successful response with items
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 versionInfo:
 *                   type: object
 *                   properties:
 *                     version:
 *                       type: object
 *                       properties:
 *                         "@value":
 *                           type: string
 *                           description: Goodgame Empire internal package version
 *                     date:
 *                       type: object
 *                       properties:
 *                         "@value":
 *                           type: string
 *                           description: Goodgame Empire internal package date
 *                 buildings:
 *                   type: array
 *                   items:
 *                     type: object
 *                 effecttypes:
 *                   type: array
 *                   items:
 *                     type: object
 *                 effects:
 *                   type: array
 *                   items:
 *                     type: object
 *                 constructionItems:
 *                   type: array
 *                   items:
 *                     type: object
 */
publicRoutes.get('/assets/items', routingInstance.getItems.bind(routingInstance));

/**
 * @swagger
 * /mini-games/guess:
 *   post:
 *     summary: Submit a guess for the daily mini-game
 *     description: |
 *       Submits a player name guess for the current daily "Guess the Player" mini-game
 *       The response includes comparison hints (direction, distance, level, might, etc.) to help the player converge on the answer
 *     tags:
 *       - Mini-Games
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - guess
 *               - requestGameId
 *             properties:
 *               guess:
 *                 type: string
 *                 description: The player name being guessed (max 50 characters)
 *               requestGameId:
 *                 type: integer
 *                 description: The ID of the daily mini-game to submit a guess for
 *     responses:
 *       '200':
 *         description: Guess result with comparison hints
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 win:
 *                   type: boolean
 *                   description: Whether the guess is correct
 *                 playerName:
 *                   type: string
 *                 direction:
 *                   type: string
 *                   nullable: true
 *                   description: Compass direction from the guessed player's castle to the target (null on win)
 *                 distance:
 *                   type: number
 *                   description: Map distance from the guessed player to the target (0 on win)
 *                 allianceRank:
 *                   type: object
 *                   properties:
 *                     guess:
 *                       type: integer
 *                       nullable: true
 *                     direction:
 *                       type: string
 *                       description: "'correct', 'higher', or 'lower'"
 *                 level:
 *                   type: object
 *                   properties:
 *                     guess:
 *                       type: integer
 *                     direction:
 *                       type: string
 *                 legendaryLevel:
 *                   type: object
 *                   properties:
 *                     guess:
 *                       type: integer
 *                     direction:
 *                       type: string
 *                 honor:
 *                   type: object
 *                   properties:
 *                     guess:
 *                       type: integer
 *                     direction:
 *                       type: string
 *                 isProtection:
 *                   type: object
 *                   properties:
 *                     guess:
 *                       type: boolean
 *                     status:
 *                       type: boolean
 *       '400':
 *         description: Invalid guess or game ID
 *       '404':
 *         description: Daily mini-game not found
 */
protectedRoutes.post('/mini-games/guess', routingInstance.submitMiniGameGuess.bind(routingInstance));

/**
 * @swagger
 * /mini-games/guesses/autocomplete:
 *   get:
 *     summary: (Legacy) Autocomplete player names for the daily mini-game
 *     description: |
 *       Legacy, will be removed in a future version: use `GET /players/search?fields=name` instead.
 *       Returns up to 10 player names matching the provided search string, ordered by current might
 *     deprecated: true
 *     tags:
 *       - Mini-Games
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: query
 *         in: query
 *         required: true
 *         description: Partial player name to search for (max 50 characters)
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: List of matching player names
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: string
 *               example: ["PlayerOne", "PlayerTwo"]
 *       '400':
 *         description: Invalid or missing query parameter
 */
protectedRoutes.get(
  '/mini-games/guesses/autocomplete',
  routingInstance.getAutoCompletePlayerNames.bind(routingInstance),
);

/**
 * @swagger
 * /mini-games/daily:
 *   get:
 *     summary: Retrieve the daily mini-game for the current server
 *     description: Returns the daily "Guess the Player" mini-game data for the current day and server
 *     tags:
 *       - Mini-Games
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       '200':
 *         description: Daily mini-game metadata
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: integer
 *                   description: Internal ID of the daily mini-game
 *                 game_date:
 *                   type: string
 *                   format: date
 *                   description: The date the game was generated for
 *                 server:
 *                   type: string
 *                   description: The server this game belongs to
 *                 player_id:
 *                   type: string
 *                   description: The ID of the target player (with server country code prefix)
 */
protectedRoutes.get('/mini-games/daily', routingInstance.getDailyMiniGame.bind(routingInstance));

/**
 * @swagger
 * /languages/{lang}:
 *   get:
 *     summary: Get in-game translation file for a specific language code
 *     description: |
 *       Gets the translations for the specified language code
 *       Supported languages include English (en), Arabic (ar), Portuguese (pt), Spanish (es), German (de), Dutch (nl), Swedish (sv), Bulgarian (bg), French (fr), Chinese Simplified (zh_CN), Greek (el), Czech (cs), Danish (da), Finnish (fi), Hungarian (hu), Indonesian (id), Italian (it), Japanese (ja), Korean (ko), Russian (ru), Lithuanian (lt), Norwegian (no), Polish (pl), Romanian (ro), Slovak (sk), Turkish (tr), Chinese Traditional (zh_TW), Portuguese Portugal (pt_PT), Ukrainian (uk), Latvian (lv), Croatian (hr), Malay (ms), Serbian (sr), Thai (th), Vietnamese (vn), Slovenian (sl) and Estonian (et)
 *       This will request the latest json version available at : https://empire-html5.goodgamestudios.com/config/languages/{VERSION}/{lang}.json
 *     tags:
 *       - Languages
 *     parameters:
 *       - name: lang
 *         in: path
 *         required: true
 *         description: The language code
 *         schema:
 *           type: string
 *           enum: [en,ar,pt,es,de,nl,sv,bg,fr,zh_CN,el,cs,da,fi,hu,id,it,ja,ko,ru,lt,no,pl,ro,sk,tr,zh_TW,pt_PT,uk,lv,hr,ms,sr,th,vn,sl,et]
 *     responses:
 *       200:
 *         description: Successful response with translations
 */
publicRoutes.get('/languages/:lang', routingInstance.getLanguage.bind(routingInstance));

/**
 * @swagger
 * /:
 *   get:
 *     summary: Get the API status, the state of the data collection and how to poll it
 *     description: |
 *       Front door of the API. It describes the addressed Goodgame Empire server, the freshness of
 *       the data being served, and the schedule a client should follow to see new data as soon as it lands
 *     tags:
 *       - Status
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: If-None-Match
 *         in: header
 *         required: false
 *         description: ETag returned by a previous call. A matching value answers 304 with an empty body
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Server description, collection state and polling guidance
 *         headers:
 *           ETag:
 *             description: Changes only when a new collection completes
 *             schema:
 *               type: string
 *           Last-Modified:
 *             description: End of the last completed collection
 *             schema:
 *               type: string
 *           X-Data-Version:
 *             description: Same counter as `data.version`, readable without parsing the body
 *             schema:
 *               type: integer
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 server:
 *                   type: string
 *                   description: The addressed server, as sent in the gge-server header
 *                   example: FR1
 *                 server_code:
 *                   type: string
 *                   description: Three-character code prefixing every player and alliance id of this server
 *                   example: "051"
 *                 zone:
 *                   type: string
 *                   description: The Goodgame Empire zone this server maps to
 *                   example: EmpireEx_3
 *                 platform:
 *                   type: string
 *                   enum: [EP, E4K, PARTNER]
 *                   description: Which game this server belongs to - Empire (EP), Empire Four Kingdoms (E4K) or other (PARTNER)
 *                 website_url:
 *                   type: string
 *                 api_url:
 *                   type: string
 *                 documentation_url:
 *                   type: string
 *                   description: This OpenAPI specification
 *                 discord_url:
 *                   type: string
 *                 discord_member_count:
 *                   type: integer
 *                 version:
 *                   type: string
 *                   description: API version
 *                   example: "01.02.03-beta"
 *                 release_version:
 *                   type: string
 *                   description: Release date of that version
 *                 generated_at:
 *                   type: string
 *                   format: date-time
 *                   description: API clock when this body was produced - use it to correct any drift on your side
 *                 update_in_progress:
 *                   type: boolean
 *                   description: (legacy) Kept for backwards compatibility, mirrors `data.state`
 *                 last_update:
 *                   type: object
 *                   description: Kept for backwards compatibility, same timestamps as `data.steps`
 *                   additionalProperties:
 *                     type: string
 *                     format: date-time
 *                 data:
 *                   type: object
 *                   description: State of the hourly collection for this server
 *                   properties:
 *                     version:
 *                       type: integer
 *                       description: |
 *                         Incremented once per completed collection. The only field that proves new data
 *                         is available - compare it with the one you stored, and query the collections you
 *                         watch only when it has moved
 *                       example: 48213
 *                     state:
 *                       type: string
 *                       enum: [idle, updating]
 *                       description: A collection reading `updating` is writing right now, values may still move
 *                     age_seconds:
 *                       type: integer
 *                       nullable: true
 *                       description: Seconds since the last collection completed
 *                     stale:
 *                       type: boolean
 *                       description: True when more than two collection intervals passed without one completing
 *                     last_fill_started_at:
 *                       type: string
 *                       format: date-time
 *                       nullable: true
 *                     last_fill_completed_at:
 *                       type: string
 *                       format: date-time
 *                       nullable: true
 *                       description: End of the last complete collection - the instant the served data describes
 *                     last_fill_duration_seconds:
 *                       type: integer
 *                       nullable: true
 *                     fill_interval_seconds:
 *                       type: integer
 *                       description: Measured cadence between the last collections, nominally 3600
 *                     next_fill_estimated_at:
 *                       type: string
 *                       format: date-time
 *                       nullable: true
 *                       description: Estimate. When the next collection should start
 *                     next_data_estimated_at:
 *                       type: string
 *                       format: date-time
 *                       nullable: true
 *                       description: |
 *                         Estimate, derived from the launch cadence plus the last observed duration. A slow run
 *                         lands later than this, which is why `data.version` and not this field decides
 *                     steps:
 *                       type: array
 *                       description: The collection pipeline, in the order it runs
 *                       items:
 *                         type: object
 *                         properties:
 *                           name:
 *                             type: string
 *                             example: might
 *                           completed_at:
 *                             type: string
 *                             format: date-time
 *                           completed_in_last_fill:
 *                             type: boolean
 *                             description: |
 *                               False while a collection has not reached that step yet, and permanently false
 *                               for a step that is no longer collected - its `completed_at` then stays far in the past
 *                 dataset:
 *                   type: object
 *                   nullable: true
 *                   description: Size of what is tracked on this server, as of the last collection
 *                   properties:
 *                     players:
 *                       type: integer
 *                       nullable: true
 *                     alliances:
 *                       type: integer
 *                       nullable: true
 *                     snapshot_at:
 *                       type: string
 *                       format: date-time
 *                 events:
 *                   type: object
 *                   description: |
 *                     Whether each cross-server event is running for the game of this server (EP or E4K), from its last stored
 *                     reading. A tournament is read once an hour, so it stays true for up to three hours after its last reading
 *                   properties:
 *                     outer_realms:
 *                       type: boolean
 *                       nullable: true
 *                       description: The Outer Realms, live ranking available, null when it could not be read
 *                     rift_raid:
 *                       type: boolean
 *                       nullable: true
 *                       description: The Rift Tournament, null when it could not be read
 *                     grand_tournament:
 *                       type: boolean
 *                       nullable: true
 *                       description: The Grand Tournament, null when it could not be read
 *                 weekly_loot_reset:
 *                   type: object
 *                   nullable: true
 *                   description: |
 *                     When the weekly loot ranking reset on this server
 *                   properties:
 *                     offset_hours:
 *                       type: integer
 *                       description: Hours after Monday 00:00 UTC, plus one, for the current week; moves with daylight saving
 *                     timezone:
 *                       type: string
 *                       example: Europe/Paris
 *                     local_time:
 *                       type: string
 *                       example: MON 00:00
 *                     last_reset_at:
 *                       type: string
 *                       format: date-time
 *                     next_reset_at:
 *                       type: string
 *                       format: date-time
 *                     seconds_until_next_reset:
 *                       type: integer
 *                 polling:
 *                   type: object
 *                   description: How to follow this server without polling blindly
 *                   properties:
 *                     recommended_interval_seconds:
 *                       type: integer
 *                     poll_after:
 *                       type: string
 *                       format: date-time
 *                       nullable: true
 *                       description: Earliest moment new data is expected, same value as `data.next_data_estimated_at`
 *                     cache_ttl_seconds:
 *                       type: integer
 *                       description: How long this body is cached, so polling faster than this cannot show anything new
 *                     etag:
 *                       type: string
 *                       description: Same value as the ETag response header, escaped as JSON requires
 *                     instructions:
 *                       type: string
 *                 rate_limit:
 *                   type: object
 *                   description: The limiter applied to the rest of the API
 *                   properties:
 *                     requests:
 *                       type: integer
 *                     window_seconds:
 *                       type: integer
 *                     applies_to_this_route:
 *                       type: boolean
 *       304:
 *         description: The If-None-Match ETag still matches - no collection completed since, empty body
 *       400:
 *         description: Missing or invalid gge-server header
 *       500:
 *         description: The collection state could not be read
 */
protectedRoutes.get('/', routingInstance.getStatus.bind(routingInstance));

/**
 * @swagger
 * /servers:
 *   get:
 *     summary: Retrieve the list of GGE Tracker supported Goodgame Empire servers
 *     description: |
 *       This endpoint returns a list of all supported Goodgame Empire servers by GGE Tracker
 *       A supported server is one for which GGE Tracker collects and provides data
 *       Goodgame Empire servers are added on user request, so if your server is not listed, please join our Discord and let us know!
 *     tags:
 *       - Servers
 *     responses:
 *       200:
 *         description: A list of supported Goodgame Empire servers by GGE Tracker. Each server is represented by its code (e.g., DE1, FR1, US1, etc.)
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: string
 *                 example: ['DE1', 'DE2', 'FR1', 'US1', 'E4K_DE1', 'E4K_INT2', 'PARTNER_SP3']
 */
publicRoutes.get('/servers', routingInstance.getServers.bind(routingInstance));

/**
 * @swagger
 * /servers/catalog:
 *   get:
 *     summary: Retrieve the catalog of Goodgame Empire servers as an XML document
 *     description: |
 *       Each server carries its display name, its game (`kind`: ep, e4k, partner, global), its country code,
 *       whether GGE Tracker advertises it (`enabled`) and whether it serves the storm and fortress trackers
 *       Send the `ETag` back as `If-None-Match` to be answered `304` while nothing changed
 *     tags:
 *       - Servers
 *     responses:
 *       200:
 *         description: The server catalog, as an XML document
 *         content:
 *           application/xml:
 *             schema:
 *               type: string
 *               example: |
 *                 <root>
 *                   <servers>
 *                     <server>
 *                       <enabled>true</enabled>
 *                       <storm>true</storm>
 *                       <fortress>true</fortress>
 *                       <gge-server-name>France</gge-server-name>
 *                       <name>FR1</name>
 *                       <kind>ep</kind>
 *                       <country>FR</country>
 *                     </server>
 *                   </servers>
 *                 </root>
 *       304:
 *         description: The If-None-Match ETag still matches - the catalog has not changed, empty body
 *       500:
 *         description: The catalog could not be rendered
 */
publicRoutes.get('/servers/catalog', routingInstance.getServersCatalog.bind(routingInstance));

/**
 * @openapi
 * /release-notes:
 *   get:
 *     summary: Every GGE Tracker release, newest first
 *     description: >
 *       What each release of the website changed, grouped by kind, and the API routes it added, changed or
 *       removed. The first entry is the release this API runs. Send the ETag back as If-None-Match to be
 *       answered 304 while nothing changed
 *     tags:
 *       - Status
 *     parameters:
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The releases
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [releases]
 *               properties:
 *                 releases:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [version, type, date, items, api_changes]
 *                     properties:
 *                       version:
 *                         type: string
 *                         example: v25-06-01
 *                       type:
 *                         type: string
 *                         enum: [Major, Minor, Fix]
 *                       date:
 *                         type: string
 *                         format: date
 *                       items:
 *                         type: array
 *                         items:
 *                           type: object
 *                           required: [kind, area, text]
 *                           properties:
 *                             kind:
 *                               type: string
 *                               enum: [new, improved, servers, translations, fixed]
 *                             area:
 *                               type: string
 *                               nullable: true
 *                               description: The part of the site it concerns, null for a bug fix
 *                             text:
 *                               type: string
 *                       api_changes:
 *                         type: array
 *                         items:
 *                           type: object
 *                           required: [change, method, path, tag, note]
 *                           properties:
 *                             change:
 *                               type: string
 *                               enum: [new, changed, legacy, removed]
 *                             method:
 *                               type: string
 *                               enum: [GET, POST, PATCH, PUT, DELETE]
 *                             path:
 *                               type: string
 *                             tag:
 *                               type: string
 *                               description: The OpenAPI tag the route is documented under
 *                             note:
 *                               type: string
 *       '304':
 *         description: The If-None-Match ETag still matches, so the releases have not changed
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/release-notes', routingInstance.getReleaseNotes.bind(routingInstance));

/**
 * @openapi
 * /game-updates:
 *   get:
 *     summary: Every Goodgame Empire version seen, newest first
 *     description: >
 *       One entry per version of the public Goodgame Empire files, compared with the version before it. Send the
 *       ETag back as If-None-Match to be answered 304 while nothing changed. Empire (EP) only
 *     tags:
 *       - Status
 *     parameters:
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The versions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [updates]
 *               properties:
 *                 updates:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [version, previousVersion, seenAt, official, areNotesChecked, isNotable, counts, headline, factCount, imageCount, cover, previews, keywords]
 *                     properties:
 *                       version:
 *                         type: string
 *                         example: '791.03'
 *                       previousVersion:
 *                         type: string
 *                         example: '790.09'
 *                       seenAt:
 *                         type: string
 *                         format: date-time
 *                         description: When the new files were first read, not when they were published
 *                       official:
 *                         type: object
 *                         nullable: true
 *                         description: The official notes of the same period, null when none were found
 *                         required: [dates, url]
 *                         properties:
 *                           dates:
 *                             type: array
 *                             items:
 *                               type: string
 *                               format: date
 *                           url:
 *                             type: string
 *                       areNotesChecked:
 *                         type: boolean
 *                         description: False when the official notes could not be read
 *                       isNotable:
 *                         type: boolean
 *                         description: True when players will notice this version
 *                       counts:
 *                         type: object
 *                         required: [added, changed, removed]
 *                         description: Rows of the game data
 *                         properties:
 *                           added:
 *                             type: integer
 *                           changed:
 *                             type: integer
 *                           removed:
 *                             type: integer
 *                       headline:
 *                         type: string
 *                       factCount:
 *                         type: integer
 *                       imageCount:
 *                         type: integer
 *                       cover:
 *                         type: object
 *                         description: The game pictures at the top of the report, as GET /assets/images/{name}.png
 *                         properties:
 *                           background:
 *                             type: string
 *                             nullable: true
 *                           figure:
 *                             type: string
 *                             nullable: true
 *                       previews:
 *                         type: array
 *                         description: Game pictures of the main changes
 *                         items:
 *                           type: string
 *                       keywords:
 *                         type: array
 *                         description: Names of the main items, events and generals of the version, to search in
 *                         items:
 *                           type: string
 *       '304':
 *         description: The If-None-Match ETag still matches, so the versions have not changed
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/game-updates', routingInstance.getGameUpdates.bind(routingInstance));

/**
 * @openapi
 * /game-updates/{version}:
 *   get:
 *     summary: What one Goodgame Empire version changed
 *     description: >
 *       The differences read from the public game files, as facts, with a short summary whose points name the
 *       facts they rely on
 *     tags:
 *       - Status
 *     parameters:
 *       - name: version
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           example: '791.04'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The report
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [version, previousVersion, seenAt, builtAt, official, areNotesChecked, isNotable, counts, summary, facts, images, cover, showcase, credit]
 *               properties:
 *                 version:
 *                   type: string
 *                 previousVersion:
 *                   type: string
 *                 seenAt:
 *                   type: string
 *                   format: date-time
 *                 builtAt:
 *                   type: string
 *                   format: date
 *                   nullable: true
 *                   description: The build date written in the game files
 *                 official:
 *                   type: object
 *                   nullable: true
 *                   properties:
 *                     dates:
 *                       type: array
 *                       items:
 *                         type: string
 *                         format: date
 *                     url:
 *                       type: string
 *                 areNotesChecked:
 *                   type: boolean
 *                 isNotable:
 *                   type: boolean
 *                 counts:
 *                   type: object
 *                   properties:
 *                     added:
 *                       type: integer
 *                     changed:
 *                       type: integer
 *                     removed:
 *                       type: integer
 *                 summary:
 *                   type: object
 *                   required: [source, headline, points]
 *                   properties:
 *                     source:
 *                       type: string
 *                       enum: [ai, rules]
 *                       description: Whether an AI wrote it from the facts, or a program picked the main facts
 *                     headline:
 *                       type: string
 *                     points:
 *                       type: array
 *                       items:
 *                         type: object
 *                         required: [title, text, factIds, officialLine, officialStatus]
 *                         properties:
 *                           title:
 *                             type: string
 *                           text:
 *                             type: string
 *                           factIds:
 *                             type: array
 *                             items:
 *                               type: string
 *                           officialLine:
 *                             type: string
 *                             nullable: true
 *                           officialStatus:
 *                             type: string
 *                             enum: [covered, not-found, no-notes, unchecked]
 *                 facts:
 *                   type: array
 *                   description: Every difference, the most important first
 *                   items:
 *                     type: object
 *                     required: [id, area, kind, title, name, weight, isMinor, art, view, about, lines, hiddenLines]
 *                     properties:
 *                       id:
 *                         type: string
 *                       area:
 *                         type: string
 *                         example: Alliance
 *                       kind:
 *                         type: string
 *                         enum: [new, changed, removed]
 *                       title:
 *                         type: string
 *                       name:
 *                         type: string
 *                         description: What changed, without the kind of change
 *                       isMinor:
 *                         type: boolean
 *                         description: Technical or small, shown at the end of the report
 *                       art:
 *                         type: string
 *                         nullable: true
 *                         description: Name of the game picture, as GET /assets/images/{name}.png
 *                       view:
 *                         type: object
 *                         nullable: true
 *                         description: The same change as data, shaped by its type
 *                         required: [type]
 *                         properties:
 *                           type:
 *                             type: string
 *                             enum: [gallery, changes, odds, rewards, set, unit, event, general]
 *                       about:
 *                         type: string
 *                         nullable: true
 *                         description: What a technical change means, when the values alone do not say it
 *                       weight:
 *                         type: integer
 *                       lines:
 *                         type: array
 *                         items:
 *                           type: string
 *                       hiddenLines:
 *                         type: integer
 *                         description: Lines left out because the list is too long
 *                 showcase:
 *                   type: array
 *                   description: A first look at the new pictures, for a version that changes nothing else
 *                   items:
 *                     type: object
 *                     required: [name, art]
 *                     properties:
 *                       name:
 *                         type: string
 *                       art:
 *                         type: string
 *                 images:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [name, kind, url, previousUrl]
 *                     properties:
 *                       name:
 *                         type: string
 *                       kind:
 *                         type: string
 *                         enum: [new, changed]
 *                       url:
 *                         type: string
 *                       previousUrl:
 *                         type: string
 *                         nullable: true
 *                 cover:
 *                   type: object
 *                   description: The game pictures at the top of the report, as GET /assets/images/{name}.png
 *                   properties:
 *                     background:
 *                       type: string
 *                       nullable: true
 *                     figure:
 *                       type: string
 *                       nullable: true
 *                 credit:
 *                   type: string
 *       '304':
 *         description: The If-None-Match ETag still matches, so the report has not changed
 *       '400':
 *         description: The version does not look like a game version
 *       '404':
 *         description: No report exists for this version
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/game-updates/:version', routingInstance.getGameUpdate.bind(routingInstance));

/**
 * @openapi
 * /videos:
 *   get:
 *     summary: Community YouTube videos shown on the pages of the website
 *     description: >
 *       Every video with the topics it is about and the audience it is meant for. An audience is `all`, or the
 *       name of a community, which gathers the website languages and server countries it covers. Send the ETag
 *       back as If-None-Match to be answered 304 while nothing changed
 *     tags:
 *       - Status
 *     parameters:
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The communities and the videos
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [communities, videos]
 *               properties:
 *                 communities:
 *                   type: object
 *                   additionalProperties:
 *                     type: object
 *                     required: [languages, countries]
 *                     properties:
 *                       languages:
 *                         type: array
 *                         items:
 *                           type: string
 *                           example: fr
 *                       countries:
 *                         type: array
 *                         items:
 *                           type: string
 *                           example: FR
 *                 videos:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [id, title, channel, durationSeconds, publishedOn, topics, audience]
 *                     properties:
 *                       id:
 *                         type: string
 *                         description: The YouTube video id
 *                       title:
 *                         type: string
 *                       channel:
 *                         type: object
 *                         required: [name, url]
 *                         properties:
 *                           name:
 *                             type: string
 *                           url:
 *                             type: string
 *                       durationSeconds:
 *                         type: integer
 *                         nullable: true
 *                       publishedOn:
 *                         type: string
 *                         format: date
 *                         nullable: true
 *                       topics:
 *                         type: array
 *                         items:
 *                           type: string
 *                           example: samurai
 *                       audience:
 *                         type: array
 *                         items:
 *                           type: string
 *                           example: fr
 *       '304':
 *         description: The If-None-Match ETag still matches, so the videos have not changed
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/videos', routingInstance.getVideos.bind(routingInstance));

/**
 * @openapi
 * /assets/videos/{videoId}.webp:
 *   get:
 *     summary: Thumbnail of a community video
 *     tags:
 *       - Assets
 *     parameters:
 *       - name: videoId
 *         in: path
 *         required: true
 *         description: The id of a video listed by /videos
 *         schema:
 *           type: string
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The thumbnail
 *         content:
 *           image/webp:
 *             schema:
 *               type: string
 *               format: binary
 *       '304':
 *         description: The If-None-Match ETag still matches, so the thumbnail has not changed
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/assets/videos/:videoId.webp', routingInstance.getVideoThumbnail.bind(routingInstance));

/**
 * @openapi
 * /datasets:
 *   get:
 *     summary: List the daily dataset files of every server
 *     description: >
 *       Once a day, after 00:45 UTC, the API writes a compressed copy of every server for the UTC day that just
 *       closed. This lists every day still kept (retention_days), per server, with each file's size, row count and
 *       SHA-256. Reading a whole server or its history through these files costs one request per file instead of
 *       one per player, and is the expected way to mirror the data
 *     tags:
 *       - Export
 *     parameters:
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: Every dataset day kept, newest first within each server
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 retention_days:
 *                   type: integer
 *                 servers:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       server:
 *                         type: string
 *                       server_code:
 *                         type: string
 *                       days:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             date:
 *                               type: string
 *                               format: date
 *                             generated_at:
 *                               type: string
 *                               format: date-time
 *                             files:
 *                               type: array
 *                               items:
 *                                 type: object
 *                                 properties:
 *                                   name:
 *                                     type: string
 *                                   rows:
 *                                     type: integer
 *                                   bytes:
 *                                     type: integer
 *                                   sha256:
 *                                     type: string
 *                                   url:
 *                                     type: string
 *       '304':
 *         description: The If-None-Match ETag still matches, so the list has not changed
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/datasets', routingInstance.getDatasetsIndex.bind(routingInstance));

/**
 * @openapi
 * /datasets/{server}/{date}/{file}:
 *   get:
 *     summary: Download one daily dataset file
 *     description: >
 *       A gzip file of newline-delimited JSON. players.ndjson.gz and alliances.ndjson.gz hold every row with every
 *       column /export/players and /export/alliances serve with fields=all, read after the day closed.
 *       history.ndjson.gz holds one line per player with the 24 hourly readings of that day for might, loot and
 *       glory (null for an hour with no reading). A file never changes once written, so it is cached for a year
 *     tags:
 *       - Export
 *     parameters:
 *       - name: server
 *         in: path
 *         required: true
 *         description: Server name as GET /datasets lists it, e.g. FR1
 *         schema:
 *           type: string
 *       - name: date
 *         in: path
 *         required: true
 *         description: The UTC day, YYYY-MM-DD
 *         schema:
 *           type: string
 *           format: date
 *       - name: file
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           enum: [players.ndjson.gz, alliances.ndjson.gz, history.ndjson.gz]
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The file, gzip-compressed
 *         headers:
 *           ETag:
 *             description: The file's SHA-256, as GET /datasets lists it
 *             schema:
 *               type: string
 *         content:
 *           application/gzip:
 *             schema:
 *               type: string
 *               format: binary
 *       '304':
 *         description: The If-None-Match ETag still matches
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/datasets/:server/:date/:file', routingInstance.getDatasetFile.bind(routingInstance));

/**
 * @swagger
 * /events/list:
 *   get:
 *     summary: Retrieve the list of events (Beyond the Horizon and Outer Realms) for Goodgame Empire Desktop Version (EP)
 *     description: |
 *       This endpoint returns a list of terminated events, including their event number, player count, type, and date
 *       Available events types are "beyond_the_horizon" and "outer_realms". The event number indicates the iteration of the event, with higher numbers representing more recent events. The player count is the number of players recorded for that event snapshot, which can give insights into the event's popularity. The date indicates when the data for that event was collected
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *       - name: type
 *         in: query
 *         required: false
 *         description: Filter events by type. If omitted, all event types are returned
 *         schema:
 *           type: string
 *           enum: [outer-realms, beyond-the-horizon]
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number for paginated results (default is 1)
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       200:
 *         description: A list of recorded events
 *         headers:
 *           ETag:
 *             description: Send back as If-None-Match to skip an unchanged page
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       event_num:
 *                         type: integer
 *                         description: The iteration number of the event
 *                         example: 3
 *                       player_count:
 *                         type: string
 *                         description: The number of players recorded for this event snapshot
 *                         example: "16400"
 *                       type:
 *                         type: string
 *                         description: The type of the event (e.g., outer_realms, beyond_the_horizon)
 *                         example: "outer_realms"
 *                       collect_date:
 *                         type: string
 *                         description: The timestamp when the data was collected
 *                         example: "2025-06-01 16:00:00"
 *                       variant:
 *                         type: string
 *                         nullable: true
 *                         description: The scoring the edition ran with (collector, might, rankSwap for Outer Realms; AllianceCollector, AllianceTower, AllianceJade for Beyond the Horizon), or null when it was not recorded
 *                         example: "collector"
 *                       winner:
 *                         type: object
 *                         nullable: true
 *                         description: The player ranked first, or null when the ranking is empty
 *                         properties:
 *                           player_id:
 *                             type: string
 *                             nullable: true
 *                             description: The id of the player with the server code of their origin server
 *                           player_name:
 *                             type: string
 *                           server:
 *                             type: string
 *                             description: The origin server of the player
 *                           point:
 *                             type: string
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       304:
 *         description: The If-None-Match ETag still matches, so this page has not changed
 */
publicRoutes.get('/events/list', routingInstance.getEvents.bind(routingInstance));

/**
 * @swagger
 * /events/feed:
 *   get:
 *     summary: The latest starts and results of the cross-server events
 *     description: |
 *       The last 12 announcements of a game, newest first: Outer Realms and tournament starts, tournament results,
 *       the final rankings of the Outer Realms and Beyond the Horizon, and the notable versions of the game. Every server of a game shares one feed.
 *       Tournament dates are precise to the hour.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *     responses:
 *       '200':
 *         description: The feed
 *         headers:
 *           ETag:
 *             description: Send back as If-None-Match to skip an unchanged feed
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [game, items]
 *               properties:
 *                 game:
 *                   type: string
 *                   enum: [ep, e4k]
 *                 items:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [id, type, status, at, event_id, last_reading, variant, winner, update]
 *                     properties:
 *                       id:
 *                         type: string
 *                         description: Stable identifier of the announcement
 *                         example: "grand_tournament:15:finished"
 *                       type:
 *                         type: string
 *                         enum: [outer_realms, beyond_the_horizon, rift_raid, grand_tournament, game_update]
 *                       status:
 *                         type: string
 *                         enum: [started, finished, published]
 *                       at:
 *                         type: string
 *                         format: date-time
 *                       event_id:
 *                         type: integer
 *                         nullable: true
 *                         description: The event number, null for an Outer Realms start or a game version
 *                       last_reading:
 *                         type: string
 *                         format: date-time
 *                         nullable: true
 *                         description: The last stored hour of a finished tournament, null for the other items
 *                       variant:
 *                         type: string
 *                         nullable: true
 *                         description: The scoring of an Outer Realms or Beyond the Horizon edition, when known
 *                       winner:
 *                         type: object
 *                         nullable: true
 *                         description: The first player of a final ranking, or the first alliance of a tournament's top division
 *                         required: [id, name, server, score]
 *                         properties:
 *                           id:
 *                             type: string
 *                             nullable: true
 *                           name:
 *                             type: string
 *                           server:
 *                             type: string
 *                             nullable: true
 *                           score:
 *                             type: number
 *                       update:
 *                         type: object
 *                         nullable: true
 *                         description: The game version of a game_update item, read in full on /game-updates/{version}
 *                         required: [version, headline]
 *                         properties:
 *                           version:
 *                             type: string
 *                           headline:
 *                             type: string
 *       '304':
 *         description: The If-None-Match ETag still matches
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/events/feed', routingInstance.getEventFeed.bind(routingInstance));

/**
 * @swagger
 * /grand-tournament/dates:
 *   get:
 *     summary: Retrieve the list of Grand Tournament event dates
 *     description: |
 *       This endpoint returns a list of recorded Grand Tournament events,
 *       including their unique event ID and the corresponding dates and times when the events took place
 *       Generally, data are collected for Grand Tournament events every hour, but the frequency may vary based on the event schedule and data availability
 *       The event ID is an internal identifier used by GGE Tracker to differentiate between different Grand Tournament events, counted separately for each universe
 *     tags:
 *       - Events
 *       - Grand Tournament
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/RankingGame'
 *     responses:
 *       200:
 *         description: A list of recorded events
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       event_id:
 *                         type: integer
 *                         description: The internal GGE Tracker identifier for the Grand Tournament event
 *                         example: 1
 *                       dates:
 *                         type: array
 *                         items:
 *                           type: string
 *                           description: The date and time of the Grand Tournament event snapshot. Data are generally collected every hour during the event, but the frequency may vary
 *                           example: ["2025-06-01T16:00:00.000Z", "2025-06-01T17:00:00.000Z", "2025-06-01T18:00:00.000Z"]
 */
protectedRoutes.get('/grand-tournament/dates', routingInstance.getGrandTournamentEventDates.bind(routingInstance));

/**
 * @swagger
 * /grand-tournament/alliances:
 *   get:
 *     summary: Retrieve Grand Tournament alliance rankings
 *     description: |
 *       This endpoint retrieves alliance rankings for the Grand Tournament event
 *       Results can be filtered by date and division, and are paginated
 *       The response includes division and subdivision boundaries, alliance rankings,
 *       and pagination metadata
 *     tags:
 *       - Events
 *       - Grand Tournament
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/RankingGame'
 *       - name: date
 *         in: query
 *         description: |
 *           Reference date of the Grand Tournament snapshot (ISO 8601 format)
 *           You can find available snapshot dates using the /grand-tournament/dates endpoint
 *         required: true
 *         schema:
 *           type: string
 *           example: 2026-04-08T09:00:00.000Z
 *       - name: division_id
 *         in: query
 *         description: Goodgame Empire division identifier (1 to 5, where 5 is the highest division)
 *         required: true
 *         schema:
 *           type: integer
 *           example: 5
 *       - name: subdivision_id
 *         in: query
 *         description: |
 *           Goodgame Empire subdivision identifier (1 to 5, where 1 is the highest subdivision)
 *           If not provided, no subdivision filtering will be applied and alliances from all subdivisions within the specified division will be included in the results
 *         required: false
 *         schema:
 *           type: integer
 *           example: 5
 *       - name: page
 *         in: query
 *         description: Page number for paginated results
 *         required: false
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       '200':
 *         description: Successful response with Grand Tournament alliance rankings
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 event:
 *                   type: object
 *                   properties:
 *                     division:
 *                       type: object
 *                       properties:
 *                         current_division:
 *                           type: integer
 *                           example: 5
 *                         min_division:
 *                           type: integer
 *                           example: 1
 *                         max_division:
 *                           type: integer
 *                           example: 5
 *                     subdivision:
 *                       type: object
 *                       properties:
 *                         current_subdivision:
 *                           type: integer
 *                           nullable: true
 *                         min_subdivision:
 *                           type: integer
 *                         max_subdivision:
 *                           type: integer
 *                     division_round:
 *                       $ref: '#/components/schemas/DivisionRound'
 *                     alliances:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           alliance_id:
 *                             type: integer
 *                           alliance_name:
 *                             type: string
 *                           server:
 *                             type: string
 *                           rank:
 *                             type: integer
 *                           score:
 *                             type: integer
 *                           division:
 *                             type: integer
 *                           subdivision:
 *                             type: integer
 *                           projected_division:
 *                             type: integer
 *                             nullable: true
 *                             description: The division this rank leads to at the end of the event, null when the round is not known
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 */
protectedRoutes.get('/grand-tournament/alliances', routingInstance.getGrandTournamentEvents.bind(routingInstance));

/**
 * @swagger
 * /grand-tournament/alliance/{allianceId}/{eventId}:
 *   get:
 *     summary: Retrieve Grand Tournament analysis for a specific alliance
 *     description: |
 *       This endpoint retrieves the historical ranking and score evolution
 *       of a specific alliance during a Grand Tournament event
 *       The response includes division, subdivision, rank, score, and timestamped data,
 *       along with alliance metadata
 *     tags:
 *       - Events
 *       - Grand Tournament
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/AllianceId'
 *       - name: eventId
 *         in: path
 *         description: Identifier of the Grand Tournament event
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       '200':
 *         description: Successful response with alliance Grand Tournament analysis
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 analysis:
 *                   type: array
 *                   description: Historical ranking and score evolution of the alliance
 *                   items:
 *                     type: object
 *                     properties:
 *                       division:
 *                         type: integer
 *                         example: 5
 *                       subdivision:
 *                         type: integer
 *                         example: 1
 *                       rank:
 *                         type: integer
 *                         example: 1
 *                       score:
 *                         type: integer
 *                       date:
 *                         type: string
 *                         description: Snapshot timestamp
 *                         example: "2025-06-01T07:00:00.000Z"
 *                 meta:
 *                   type: object
 *                   properties:
 *                     alliance_id:
 *                       type: integer
 *                       example: 23850010
 *                     alliance_name:
 *                       type: string
 *                     server:
 *                       type: string
 */
protectedRoutes.get(
  '/grand-tournament/alliance/:allianceId/:eventId',
  routingInstance.getGrandTournamentAllianceAnalysis.bind(ApiRoutingController),
);

/**
 * @swagger
 * /grand-tournament/search:
 *   get:
 *     summary: Search alliances in the Grand Tournament
 *     description: |
 *       This endpoint allows searching for alliances participating in the Grand Tournament
 *       by alliance name at a specific snapshot date
 *       Results are paginated and include ranking, score, division, and subdivision information
 *     tags:
 *       - Events
 *       - Grand Tournament
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/RankingGame'
 *       - name: date
 *         in: query
 *         description: |-
 *           Reference date of the Grand Tournament snapshot (ISO 8601 format)
 *           You can find available snapshot dates using the /grand-tournament/dates endpoint
 *         required: true
 *         schema:
 *           type: string
 *           example: "2025-06-01T07:00:00.000Z"
 *       - name: alliance_name
 *         in: query
 *         description: Alliance name to search for (partial or full match)
 *         required: true
 *         schema:
 *           type: string
 *       - name: page
 *         in: query
 *         description: Page number for paginated results
 *         required: false
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       '200':
 *         description: Successful response with matching Grand Tournament alliances
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       alliance_id:
 *                         type: integer
 *                       alliance_name:
 *                         type: string
 *                       server:
 *                         type: string
 *                       rank:
 *                         type: integer
 *                       score:
 *                         type: integer
 *                       division:
 *                         type: integer
 *                       subdivision:
 *                         type: integer
 *                       projected_division:
 *                         type: integer
 *                         nullable: true
 *                         description: The division this rank leads to at the end of the event, null when the round is not known
 *
 */
protectedRoutes.get(
  '/grand-tournament/search',
  routingInstance.searchGrandTournamentDataByAllianceName.bind(ApiRoutingController),
);

/**
 * @swagger
 * /rift-raid/dates:
 *   get:
 *     summary: Retrieve the recorded Rift Tournament events and their hourly snapshots
 *     description: |
 *       The Rift Tournament is the alliance ranking of the Rift Raid event, which runs a few days at a time
 *       Snapshots are collected every hour while it runs. The event ID is an internal GGE Tracker identifier,
 *       counted separately for each universe
 *       EP and E4K run two unrelated Rift Tournaments, and the gge-server header picks which one is read:
 *       an E4K server answers the E4K ranking, every other server answers the EP one
 *     tags:
 *       - Events
 *       - Rift Raid
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/RankingGame'
 *     responses:
 *       200:
 *         description: The recorded events, oldest first, each with its snapshot hours in order
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       event_id:
 *                         type: integer
 *                         example: 1
 *                       dates:
 *                         type: array
 *                         items:
 *                           type: string
 *                           example: 2026-09-19T17:00:00.000Z
 *       400:
 *         description: Missing or invalid gge-server header
 */
protectedRoutes.get('/rift-raid/dates', routingInstance.getRiftRaidEventDates.bind(routingInstance));

/**
 * @swagger
 * /rift-raid/alliances:
 *   get:
 *     summary: Retrieve the Rift Tournament ranking of one division at one hour
 *     description: |
 *       Without subdivision_id the whole division is ranked by score; with it, that subdivision is ranked by its own rank
 *       The response carries the division and subdivision bounds for navigation
 *     tags:
 *       - Events
 *       - Rift Raid
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/RankingGame'
 *       - $ref: '#/components/parameters/RiftRaidDate'
 *       - name: division_id
 *         in: query
 *         description: Division, from 1 (Copper) to 6 (Diamond). Defaults to 6
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 6
 *           example: 6
 *       - name: subdivision_id
 *         in: query
 *         description: Restrict the ranking to one subdivision of the division
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           example: 1
 *       - name: page
 *         in: query
 *         description: Page number for paginated results
 *         required: false
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       '200':
 *         description: One page of the division's ranking
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 event:
 *                   type: object
 *                   properties:
 *                     division:
 *                       type: object
 *                       properties:
 *                         current_division:
 *                           type: integer
 *                         min_division:
 *                           type: integer
 *                         max_division:
 *                           type: integer
 *                     subdivision:
 *                       type: object
 *                       properties:
 *                         current_subdivision:
 *                           type: integer
 *                           nullable: true
 *                         min_subdivision:
 *                           type: integer
 *                         max_subdivision:
 *                           type: integer
 *                     division_round:
 *                       $ref: '#/components/schemas/DivisionRound'
 *                     alliances:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/RiftRaidAlliance'
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       '400':
 *         description: Invalid date, division or subdivision, or missing gge-server header
 */
protectedRoutes.get('/rift-raid/alliances', routingInstance.getRiftRaidAlliances.bind(routingInstance));

/**
 * @swagger
 * /rift-raid/search:
 *   get:
 *     summary: Search the Rift Tournament by alliance name at one hour
 *     description: Case-insensitive substring match on the alliance name, across every division
 *     tags:
 *       - Events
 *       - Rift Raid
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/RankingGame'
 *       - $ref: '#/components/parameters/RiftRaidDate'
 *       - name: alliance_name
 *         in: query
 *         description: Part of the alliance name
 *         required: true
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: page
 *         in: query
 *         description: Page number for paginated results
 *         required: false
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       '200':
 *         description: One page of matching alliances, highest division first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 alliances:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/RiftRaidAlliance'
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       '400':
 *         description: Invalid date or alliance name, or missing gge-server header
 */
protectedRoutes.get('/rift-raid/search', routingInstance.searchRiftRaidAlliances.bind(routingInstance));

/**
 * @swagger
 * /rift-raid/alliance/{allianceId}/{eventId}:
 *   get:
 *     summary: Retrieve one alliance's hourly Rift Tournament history during an event
 *     description: |
 *       The universe (EP or E4K) is read from the server code the alliance id carries, which names exactly
 *       one server, so this route answers the same document whatever the gge-server header addresses
 *     tags:
 *       - Events
 *       - Rift Raid
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/AllianceId'
 *       - name: eventId
 *         in: path
 *         description: Identifier of the Rift Tournament event, as listed by /rift-raid/dates
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *     responses:
 *       '200':
 *         description: The alliance's snapshots, newest first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 analysis:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       division:
 *                         type: integer
 *                       subdivision:
 *                         type: integer
 *                       rank:
 *                         type: integer
 *                       score:
 *                         type: integer
 *                       date:
 *                         type: string
 *                         example: "2026-09-19T17:00:00.000Z"
 *                 meta:
 *                   type: object
 *                   properties:
 *                     alliance_id:
 *                       type: integer
 *                     alliance_name:
 *                       type: string
 *                       nullable: true
 *                     server:
 *                       type: string
 *                     game:
 *                       type: string
 *                       enum: [ep, e4k]
 *       '400':
 *         description: Invalid alliance id or event id, or missing gge-server header
 */
protectedRoutes.get(
  '/rift-raid/alliance/:allianceId/:eventId',
  routingInstance.getRiftRaidAllianceAnalysis.bind(routingInstance),
);

/**
 * @swagger
 * /kingdoms-league/seasons:
 *   get:
 *     summary: Retrieve the recorded Kingdoms League seasons of a server and their days
 *     description: |
 *       The season ranking is read once a day, after the medals are paid.
 *       A day is only stored when the ranking moved, so a season lists the days a league event paid medals.
 *       The season ID is an internal GGE Tracker identifier, counted per server. The last day of a season
 *       other than the latest one is its final ranking
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       200:
 *         description: The seasons, oldest first, each with its days in order
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 seasons:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       season_id:
 *                         type: integer
 *                         example: 2
 *                       first_day:
 *                         type: string
 *                         example: "2026-11-01"
 *                       last_day:
 *                         type: string
 *                         example: "2026-11-11"
 *                       days:
 *                         type: array
 *                         items:
 *                           type: string
 *                           example: "2026-11-11"
 *                       ranked_players:
 *                         type: integer
 *                         description: Players ranked on the last day of the season
 *                       ranked_alliances:
 *                         type: integer
 *       400:
 *         description: Missing or invalid gge-server header
 */
protectedRoutes.get('/kingdoms-league/seasons', routingInstance.getKingdomsLeagueSeasons.bind(routingInstance));

/**
 * @swagger
 * /live-loot:
 *   get:
 *     summary: The weekly loot ranking of a server as of its latest live read
 *     description: >
 *       On servers with live loot turned on, the weekly loot ranking is read several times an hour.
 *       This lists the players of the latest read, highest loot first, with the gain since the read before.
 *       complete is false when the read stopped at the server's rank cap. Empty on servers where it is not
 *       turned on.
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *       - name: size
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *     responses:
 *       200:
 *         description: One page of the latest live read
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 server:
 *                   type: string
 *                 enabled:
 *                   type: boolean
 *                 interval_minutes:
 *                   type: integer
 *                   nullable: true
 *                 last_read_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                 previous_read_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                 complete:
 *                   type: boolean
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       player_name:
 *                         type: string
 *                         nullable: true
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                       rank:
 *                         type: integer
 *                       loot:
 *                         type: integer
 *                       gain:
 *                         type: integer
 *                         nullable: true
 *                         description: Loot gained since the previous read, null when the player was not in it
 *                       might:
 *                         type: integer
 *                       peace_until:
 *                         type: string
 *                         format: date-time
 *                         nullable: true
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         description: Missing or invalid gge-server header
 */
protectedRoutes.get('/live-loot', routingInstance.getLiveLootRanking.bind(routingInstance));

/**
 * @swagger
 * /most-viewed/players:
 *   get:
 *     summary: The players of a server whose profile is opened the most on the website
 *     description: >
 *       The 12 most viewed players, most viewed first, over the last 30 full days. It is computed once a day from the
 *       number of different visitors, without bots and without the visits that come from this list. The list is
 *       empty on a server where fewer than 12 profiles were opened by enough visitors
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       200:
 *         description: The most viewed players
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 window_days:
 *                   type: integer
 *                   example: 30
 *                 updated_on:
 *                   type: string
 *                   format: date
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       player_name:
 *                         type: string
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                       alliance_rank:
 *                         type: integer
 *                         nullable: true
 *                       might_current:
 *                         type: integer
 *                       might_all_time:
 *                         type: integer
 *                       loot_current:
 *                         type: integer
 *                         nullable: true
 *                       loot_all_time:
 *                         type: integer
 *                         nullable: true
 *                       current_fame:
 *                         type: integer
 *                         nullable: true
 *                       highest_fame:
 *                         type: integer
 *                         nullable: true
 *                       honor:
 *                         type: integer
 *                         nullable: true
 *                       max_honor:
 *                         type: integer
 *                         nullable: true
 *                       peace_disabled_at:
 *                         type: string
 *                         nullable: true
 *                       level:
 *                         type: integer
 *                         nullable: true
 *                       legendary_level:
 *                         type: integer
 *                         nullable: true
 *                       updated_at:
 *                         type: string
 *                         nullable: true
 *       400:
 *         description: Missing or invalid gge-server header
 *       500:
 *         description: Internal server error
 *       503:
 *         description: The visits could not be counted yet
 */
protectedRoutes.get('/most-viewed/players', routingInstance.getMostViewedPlayers.bind(routingInstance));

/**
 * @swagger
 * /kingdoms-league/players:
 *   get:
 *     summary: Retrieve the Kingdoms League season ranking of the players on one day
 *     description: |
 *       Players are sorted as the game sorts them: by kingdom title, then gold, silver and bronze medals.
 *       Only players with at least one gold medal are ranked. previous_rank is the player's rank on the previous
 *       stored day of the same season, null when they were not ranked then
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: day
 *         in: query
 *         description: Day to read, as listed by /kingdoms-league/seasons. The latest day when omitted
 *         schema:
 *           type: string
 *           example: "2026-11-11"
 *       - name: player_name
 *         in: query
 *         description: Keeps the players whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: alliance_id
 *         in: query
 *         description: Keeps the members of this alliance, as the alliance id with its server code
 *         schema:
 *           type: integer
 *       - name: alliance_name
 *         in: query
 *         description: Keeps the members of the alliances whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: min_title
 *         in: query
 *         description: Keeps the players holding at least this kingdom title (1 to 21)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 21
 *       - name: max_title
 *         in: query
 *         description: Keeps the players holding at most this kingdom title (1 to 21)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 21
 *       - name: min_gold
 *         in: query
 *         description: Keeps the rows with at least this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_gold
 *         in: query
 *         description: Keeps the rows with at most this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_silver
 *         in: query
 *         description: Keeps the rows with at least this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_silver
 *         in: query
 *         description: Keeps the rows with at most this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_bronze
 *         in: query
 *         description: Keeps the rows with at least this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_bronze
 *         in: query
 *         description: Keeps the rows with at most this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: page
 *         in: query
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: size
 *         in: query
 *         description: Rows per page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *     responses:
 *       200:
 *         description: One page of players. day and season_id are null when the server has no stored day
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 day:
 *                   type: string
 *                   nullable: true
 *                 season_id:
 *                   type: integer
 *                   nullable: true
 *                 previous_day:
 *                   type: string
 *                   nullable: true
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       rank:
 *                         type: integer
 *                       previous_rank:
 *                         type: integer
 *                         nullable: true
 *                       player_id:
 *                         type: integer
 *                       player_name:
 *                         type: string
 *                       alliance_id:
 *                         type: integer
 *                         nullable: true
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                       title:
 *                         type: integer
 *                         description: Kingdom title, from 1 to 21 (seasonLeague_rank_N in the game texts)
 *                       gold:
 *                         type: integer
 *                       silver:
 *                         type: integer
 *                       bronze:
 *                         type: integer
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         description: Invalid day, name, alliance id, title or medal count, or missing gge-server header
 */
protectedRoutes.get('/kingdoms-league/players', routingInstance.getKingdomsLeaguePlayers.bind(routingInstance));

/**
 * @swagger
 * /kingdoms-league/alliances:
 *   get:
 *     summary: Retrieve the Kingdoms League season ranking of the alliances on one day
 *     description: |
 *       Alliances are sorted by gold medals, then silver and bronze. Only alliances with at least one gold medal
 *       are ranked. previous_rank is the alliance's rank on the previous stored day of the same season
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: day
 *         in: query
 *         description: Day to read, as listed by /kingdoms-league/seasons. The latest day when omitted
 *         schema:
 *           type: string
 *           example: "2026-11-11"
 *       - name: alliance_name
 *         in: query
 *         description: Keeps the alliances whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: min_gold
 *         in: query
 *         description: Keeps the rows with at least this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_gold
 *         in: query
 *         description: Keeps the rows with at most this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_silver
 *         in: query
 *         description: Keeps the rows with at least this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_silver
 *         in: query
 *         description: Keeps the rows with at most this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_bronze
 *         in: query
 *         description: Keeps the rows with at least this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_bronze
 *         in: query
 *         description: Keeps the rows with at most this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: page
 *         in: query
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: size
 *         in: query
 *         description: Rows per page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *     responses:
 *       200:
 *         description: One page of alliances. day and season_id are null when the server has no stored day
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 day:
 *                   type: string
 *                   nullable: true
 *                 season_id:
 *                   type: integer
 *                   nullable: true
 *                 previous_day:
 *                   type: string
 *                   nullable: true
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       rank:
 *                         type: integer
 *                       previous_rank:
 *                         type: integer
 *                         nullable: true
 *                       alliance_id:
 *                         type: integer
 *                       alliance_name:
 *                         type: string
 *                       gold:
 *                         type: integer
 *                       silver:
 *                         type: integer
 *                       bronze:
 *                         type: integer
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         description: Invalid day, alliance name or medal count, or missing gge-server header
 */
protectedRoutes.get('/kingdoms-league/alliances', routingInstance.getKingdomsLeagueAlliances.bind(routingInstance));

/**
 * @swagger
 * /kingdoms-league/global/days:
 *   get:
 *     summary: List the days a Kingdoms League ranking was stored on at least one server
 *     description: Newest first. These are the days /kingdoms-league/global/players and /alliances can read
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - name: game
 *         in: query
 *         description: Which universe to rank. Empire includes its partner servers
 *         schema:
 *           type: string
 *           enum: [all, ep, e4k]
 *           default: all
 *     responses:
 *       200:
 *         description: The stored days
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 days:
 *                   type: array
 *                   items:
 *                     type: string
 *                     example: "2026-11-12"
 *       400:
 *         description: Invalid game
 */
publicRoutes.get('/kingdoms-league/global/days', routingInstance.getKingdomsLeagueGlobalDays.bind(routingInstance));

/**
 * @swagger
 * /kingdoms-league/global/players:
 *   get:
 *     summary: Retrieve the Kingdoms League player ranking of every server on one day
 *     description: |
 *       Every server's season ranking of that day, merged and sorted by kingdom title, then gold, silver and bronze medals.
 *       rank is the place across all servers, before filters; server_rank the place on the row's own server.
 *       No gge-server header is needed: the server of each row is part of the answer
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - name: game
 *         in: query
 *         description: Which universe to rank. Empire includes its partner servers
 *         schema:
 *           type: string
 *           enum: [all, ep, e4k]
 *           default: all
 *       - name: day
 *         in: query
 *         description: Day to read, as listed by /kingdoms-league/global/days. The latest day when omitted
 *         schema:
 *           type: string
 *           example: "2026-11-12"
 *       - name: player_name
 *         in: query
 *         description: Keeps the players whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: alliance_name
 *         in: query
 *         description: Keeps the members of the alliances whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: min_title
 *         in: query
 *         description: Keeps the players holding at least this kingdom title (1 to 21)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 21
 *       - name: max_title
 *         in: query
 *         description: Keeps the players holding at most this kingdom title (1 to 21)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 21
 *       - name: min_gold
 *         in: query
 *         description: Keeps the rows with at least this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_gold
 *         in: query
 *         description: Keeps the rows with at most this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_silver
 *         in: query
 *         description: Keeps the rows with at least this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_silver
 *         in: query
 *         description: Keeps the rows with at most this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_bronze
 *         in: query
 *         description: Keeps the rows with at least this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_bronze
 *         in: query
 *         description: Keeps the rows with at most this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: page
 *         in: query
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: size
 *         in: query
 *         description: Rows per page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *     responses:
 *       200:
 *         description: One page of the merged ranking. day is null when nothing is stored yet
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 day:
 *                   type: string
 *                   nullable: true
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       rank:
 *                         type: integer
 *                       server:
 *                         type: string
 *                       server_rank:
 *                         type: integer
 *                       season_id:
 *                         type: integer
 *                       player_id:
 *                         type: integer
 *                       player_name:
 *                         type: string
 *                       alliance_id:
 *                         type: integer
 *                         nullable: true
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                       title:
 *                         type: integer
 *                       gold:
 *                         type: integer
 *                       silver:
 *                         type: integer
 *                       bronze:
 *                         type: integer
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         description: Invalid game, day, name, title or medal count
 */
publicRoutes.get(
  '/kingdoms-league/global/players',
  routingInstance.getKingdomsLeagueGlobalPlayers.bind(routingInstance),
);

/**
 * @swagger
 * /kingdoms-league/global/alliances:
 *   get:
 *     summary: Retrieve the Kingdoms League alliance ranking of every server on one day
 *     description: |
 *       Every server's season ranking of that day, merged and sorted by gold, then silver and bronze medals.
 *       rank is the place across all servers, before filters; server_rank the place on the row's own server.
 *       No gge-server header is needed: the server of each row is part of the answer
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - name: game
 *         in: query
 *         description: Which universe to rank. Empire includes its partner servers
 *         schema:
 *           type: string
 *           enum: [all, ep, e4k]
 *           default: all
 *       - name: day
 *         in: query
 *         description: Day to read, as listed by /kingdoms-league/global/days. The latest day when omitted
 *         schema:
 *           type: string
 *           example: "2026-11-12"
 *       - name: alliance_name
 *         in: query
 *         description: Keeps the alliances whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: min_gold
 *         in: query
 *         description: Keeps the rows with at least this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_gold
 *         in: query
 *         description: Keeps the rows with at most this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_silver
 *         in: query
 *         description: Keeps the rows with at least this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_silver
 *         in: query
 *         description: Keeps the rows with at most this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_bronze
 *         in: query
 *         description: Keeps the rows with at least this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_bronze
 *         in: query
 *         description: Keeps the rows with at most this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: page
 *         in: query
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - name: size
 *         in: query
 *         description: Rows per page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *     responses:
 *       200:
 *         description: One page of the merged ranking. day is null when nothing is stored yet
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 day:
 *                   type: string
 *                   nullable: true
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       rank:
 *                         type: integer
 *                       server:
 *                         type: string
 *                       server_rank:
 *                         type: integer
 *                       season_id:
 *                         type: integer
 *                       alliance_id:
 *                         type: integer
 *                       alliance_name:
 *                         type: string
 *                       gold:
 *                         type: integer
 *                       silver:
 *                         type: integer
 *                       bronze:
 *                         type: integer
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         description: Invalid game, day, name, title or medal count
 */
publicRoutes.get(
  '/kingdoms-league/global/alliances',
  routingInstance.getKingdomsLeagueGlobalAlliances.bind(routingInstance),
);

/**
 * @swagger
 * /kingdoms-league/players/export:
 *   get:
 *     summary: Download the whole Kingdoms League player ranking of one day
 *     description: |
 *       Takes the same filters as /kingdoms-league/players, without paging: every matching row, in rank order,
 *       as JSON, NDJSON (one row per line) or CSV. The rows have the same fields as the paged route
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: format
 *         in: query
 *         schema:
 *           type: string
 *           enum: [json, ndjson, csv]
 *           default: json
 *       - name: day
 *         in: query
 *         description: Day to read, as listed by /kingdoms-league/seasons. The latest day when omitted
 *         schema:
 *           type: string
 *           example: "2026-11-11"
 *       - name: player_name
 *         in: query
 *         description: Keeps the players whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: alliance_id
 *         in: query
 *         description: Keeps the members of this alliance, as the alliance id with its server code
 *         schema:
 *           type: integer
 *       - name: alliance_name
 *         in: query
 *         description: Keeps the members of the alliances whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: min_title
 *         in: query
 *         description: Keeps the players holding at least this kingdom title (1 to 21)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 21
 *       - name: max_title
 *         in: query
 *         description: Keeps the players holding at most this kingdom title (1 to 21)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 21
 *       - name: min_gold
 *         in: query
 *         description: Keeps the rows with at least this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_gold
 *         in: query
 *         description: Keeps the rows with at most this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_silver
 *         in: query
 *         description: Keeps the rows with at least this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_silver
 *         in: query
 *         description: Keeps the rows with at most this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_bronze
 *         in: query
 *         description: Keeps the rows with at least this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_bronze
 *         in: query
 *         description: Keeps the rows with at most this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *     responses:
 *       200:
 *         description: The matching rows. The JSON form wraps them with day, season_id, previous_day and count
 *         headers:
 *           X-Item-Count:
 *             description: Number of rows in the file
 *             schema:
 *               type: integer
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 day:
 *                   type: string
 *                   nullable: true
 *                 season_id:
 *                   type: integer
 *                   nullable: true
 *                 previous_day:
 *                   type: string
 *                   nullable: true
 *                 count:
 *                   type: integer
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *           application/x-ndjson:
 *             schema:
 *               type: string
 *           text/csv:
 *             schema:
 *               type: string
 *       400:
 *         description: Invalid format, day, name, alliance id, title or medal count, or missing gge-server header
 */
protectedRoutes.get(
  '/kingdoms-league/players/export',
  routingInstance.getKingdomsLeaguePlayersExport.bind(routingInstance),
);

/**
 * @swagger
 * /kingdoms-league/alliances/export:
 *   get:
 *     summary: Download the whole Kingdoms League alliance ranking of one day
 *     description: |
 *       Takes the same filters as /kingdoms-league/alliances, without paging: every matching row, in rank order,
 *       as JSON, NDJSON (one row per line) or CSV. The rows have the same fields as the paged route
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: format
 *         in: query
 *         schema:
 *           type: string
 *           enum: [json, ndjson, csv]
 *           default: json
 *       - name: day
 *         in: query
 *         description: Day to read, as listed by /kingdoms-league/seasons. The latest day when omitted
 *         schema:
 *           type: string
 *           example: "2026-11-11"
 *       - name: alliance_name
 *         in: query
 *         description: Keeps the alliances whose name contains this text, case ignored
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: min_gold
 *         in: query
 *         description: Keeps the rows with at least this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_gold
 *         in: query
 *         description: Keeps the rows with at most this many gold medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_silver
 *         in: query
 *         description: Keeps the rows with at least this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_silver
 *         in: query
 *         description: Keeps the rows with at most this many silver medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: min_bronze
 *         in: query
 *         description: Keeps the rows with at least this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *       - name: max_bronze
 *         in: query
 *         description: Keeps the rows with at most this many bronze medals
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65535
 *     responses:
 *       200:
 *         description: The matching rows. The JSON form wraps them with day, season_id, previous_day and count
 *         headers:
 *           X-Item-Count:
 *             description: Number of rows in the file
 *             schema:
 *               type: integer
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 day:
 *                   type: string
 *                   nullable: true
 *                 season_id:
 *                   type: integer
 *                   nullable: true
 *                 previous_day:
 *                   type: string
 *                   nullable: true
 *                 count:
 *                   type: integer
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *           application/x-ndjson:
 *             schema:
 *               type: string
 *           text/csv:
 *             schema:
 *               type: string
 *       400:
 *         description: Invalid format, day, name, alliance id, title or medal count, or missing gge-server header
 */
protectedRoutes.get(
  '/kingdoms-league/alliances/export',
  routingInstance.getKingdomsLeagueAlliancesExport.bind(routingInstance),
);

/**
 * @swagger
 * /kingdoms-league/player/{playerId}:
 *   get:
 *     summary: Retrieve one player's Kingdoms League progress, day by day, over a season
 *     description: |
 *       The player id must carry the code of the server the gge-server header names
 *     tags:
 *       - Events
 *       - Kingdoms League
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: season_id
 *         in: query
 *         description: Season to read, as listed by /kingdoms-league/seasons. The latest season when omitted
 *         schema:
 *           type: integer
 *           minimum: 1
 *     responses:
 *       200:
 *         description: The player's stored days, oldest first; empty when they were never ranked in that season
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 season_id:
 *                   type: integer
 *                   nullable: true
 *                 player_id:
 *                   type: integer
 *                 player_name:
 *                   type: string
 *                   nullable: true
 *                 history:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       day:
 *                         type: string
 *                         example: "2026-11-11"
 *                       rank:
 *                         type: integer
 *                       title:
 *                         type: integer
 *                       gold:
 *                         type: integer
 *                       silver:
 *                         type: integer
 *                       bronze:
 *                         type: integer
 *       400:
 *         description: Invalid player id or season id, or missing gge-server header
 */
protectedRoutes.get(
  '/kingdoms-league/player/:playerId',
  routingInstance.getKingdomsLeaguePlayerHistory.bind(routingInstance),
);

/**
 * @swagger
 * /alliances/{allianceId}/tournaments:
 *   get:
 *     summary: Retrieve an alliance's latest Grand Tournament and Rift Tournament standing
 *     description: |
 *       Reads the latest snapshot of each ranking
 *     tags:
 *       - Alliances
 *       - Grand Tournament
 *       - Rift Raid
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *     responses:
 *       '200':
 *         description: The alliance's standing in each event
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 grand_tournament:
 *                   $ref: '#/components/schemas/TournamentStanding'
 *                 rift_raid:
 *                   $ref: '#/components/schemas/TournamentStanding'
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get(
  '/alliances/:allianceId/tournaments',
  routingInstance.getAllianceTournamentStandings.bind(routingInstance),
);

/**
 * @swagger
 * /events/{eventType}/{id}/players:
 *   get:
 *     summary: Retrieve paginated player ranking for a specific event (Outer realms or Beyond the Horizon) for Goodgame Empire Desktop Version (EP)
 *     description: |
 *       Returns the ranking of players for a given Goodgame Empire event, identified by its type and ID
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *       - name: eventType
 *         in: path
 *         required: true
 *         description: Type of the event (outer-realms or beyond-the-horizon) to retrieve player rankings for
 *         schema:
 *           type: string
 *           enum: [outer-realms, beyond-the-horizon]
 *       - name: id
 *         in: path
 *         required: true
 *         description: |
 *           Unique GGE Tracker identifier of the event to retrieve player rankings for
 *           You can find available event IDs using the /events/list endpoint
 *         schema:
 *           type: string
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number
 *         schema:
 *           type: integer
 *           minimum: 1
 *       - name: player_name
 *         in: query
 *         required: false
 *         description: Optional - If provided, filters players by player name (partial match, case-insensitive)
 *         schema:
 *           type: string
 *       - name: server
 *         in: query
 *         required: false
 *         description: Optional - If provided, filters players by the specified server (e.g., DE1, FR1, US1, etc.)
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: List of players for the specified event and page
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         nullable: true
 *                         example: "123456789"
 *                       player_name:
 *                         type: string
 *                         example: "PlayerName"
 *                       rank:
 *                         type: integer
 *                         description: Final rank of the player for the event
 *                         example: 2
 *                       point:
 *                         type: string
 *                         description: Final score points of the player for the event
 *                         example: "1000"
 *                       server:
 *                         type: string
 *                         example: "DE1"
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 */
publicRoutes.get('/events/:eventType/:id/players', routingInstance.getEventPlayers.bind(routingInstance));

/**
 * @swagger
 * /events/{eventType}/{id}/data:
 *   get:
 *     summary: Retrieve detailed statistics for a specific event (Outer realms or Beyond the Horizon)
 *     description: |
 *       Returns detailed statistics for a specific event, including player counts, top scores,
 *       rank distributions, score statistics, and more
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *       - name: eventType
 *         in: path
 *         required: true
 *         description: Type of the event (outer-realms or beyond-the-horizon)
 *         schema:
 *           type: string
 *           enum: [outer-realms, beyond-the-horizon]
 *       - name: id
 *         in: path
 *         required: true
 *         description: Event ID to retrieve statistics for
 *         schema:
 *           type: string
 *           example: "3"
 *     responses:
 *       200:
 *         description: Detailed event statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 event_id:
 *                   type: string
 *                   example: "3"
 *                 event_type:
 *                   type: string
 *                   example: "outer-realms"
 *                 collect_date:
 *                   type: string
 *                   example: "2025-06-01 16:00:00"
 *                 player_count:
 *                   type: integer
 *                   example: 0
 *                 variant:
 *                   type: string
 *                   nullable: true
 *                   description: The scoring the edition ran with, or null when it was not recorded
 *                 previous_same_variant:
 *                   type: integer
 *                   nullable: true
 *                   description: The latest earlier edition that ran with the same scoring, or null when there is none or the variant is unknown
 *                 nb_in_top_100:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       server:
 *                         type: string
 *                         example: "DE1"
 *                       nb_in_top_100:
 *                         type: string
 *                         example: "32"
 *                 top_scores:
 *                   type: object
 *                   properties:
 *                     top_1:
 *                       type: string
 *                       example: "100000"
 *                     top_2:
 *                       type: string
 *                     top_3:
 *                       type: string
 *                     top_100:
 *                       type: string
 *                     top_1000:
 *                       type: string
 *                     top_10000:
 *                       type: string
 *                 rank_distribution:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       server:
 *                         type: string
 *                       top_100:
 *                         type: string
 *                       top_1000:
 *                         type: string
 *                       top_10000:
 *                         type: string
 *                 score_stats:
 *                   type: object
 *                   properties:
 *                     avg_score:
 *                       type: string
 *                       example: "85282.49"
 *                     median_score:
 *                       type: number
 *                       example: 68912
 *                     max_score:
 *                       type: string
 *                       example: "417999"
 *                 score_stddev:
 *                   type: string
 *                   example: "49868.01"
 *                 level_distribution:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       level:
 *                         type: integer
 *                       nb_players:
 *                         type: string
 *                       avg_score:
 *                         type: string
 *                 server_avg_score:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       server:
 *                         type: string
 *                       avg_score:
 *                         type: string
 *                       median_score:
 *                         type: number
 *                       nb_players:
 *                         type: string
 *                 top_100_ratio:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       server:
 *                         type: string
 *                       ratio_top_100:
 *                         type: number
 *                         format: float
 */
publicRoutes.get('/events/:eventType/:id/data', routingInstance.getDataEventType.bind(routingInstance));

/**
 * @swagger
 * /events/player/{playerId}:
 *   get:
 *     summary: Retrieve all events participated in by a specific player
 *     description: |
 *       Returns a list of all Outer Realms and Beyond the Horizon events in which the given player participated,
 *       ordered by event date descending
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       200:
 *         description: List of events for the player
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 game:
 *                   type: string
 *                   enum: [ep, e4k]
 *                   description: The game of the player's server, which numbers its own events
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       type:
 *                         type: string
 *                         enum: [outer_realms, beyond_the_horizon]
 *                         example: "outer_realms"
 *                       event_num:
 *                         type: integer
 *                         example: 42
 *                       collect_date:
 *                         type: string
 *                         example: "2025-06-01T16:00:00.000Z"
 *                       rank:
 *                         type: integer
 *                         example: 15
 *                       point:
 *                         type: integer
 *                         example: 85000
 *                       server:
 *                         type: string
 *                         example: "DE1"
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/events/player/:playerId', routingInstance.getEventByPlayerId.bind(routingInstance));

/**
 * @swagger
 * /updates/alliances/{allianceId}/players:
 *   get:
 *     summary: Retrieve players who joined or left an alliance
 *     description: Returns a list of players who have joined or left a given alliance, ordered by the latest updates
 *     tags:
 *       - Updates
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *     responses:
 *       200:
 *         description: Successful response with players' updates
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 updates:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         description: ID of the player
 *                         example: string
 *                       player_name:
 *                         type: string
 *                         description: Name of the player
 *                         example: string
 *                       might_current:
 *                         type: integer
 *                         description: Current might of the player
 *                         example: 0
 *                       loot_current:
 *                         type: integer
 *                         description: Current loot of the player
 *                         example: 0
 *                       level:
 *                         type: integer
 *                         description: Level of the player
 *                         example: 0
 *                       legendary_level:
 *                         type: integer
 *                         description: Legendary level of the player
 *                         example: 0
 *                       old_alliance_id:
 *                         type: integer
 *                         nullable: true
 *                         description: ID of the player's old alliance, or null if none
 *                         example: 123456789
 *                       new_alliance_id:
 *                         type: string
 *                         nullable: true
 *                         description: ID of the player's new alliance, or null if none
 *                         example: "null"
 *                       created_at:
 *                         type: string
 *                         description: Timestamp of the update
 *                         example: string
 */
publicRoutes.get(
  '/updates/alliances/:allianceId/players',
  routingInstance.getPlayersUpdatesByAlliance.bind(ApiRoutingController),
);

/**
 * @swagger
 * /updates/players/{playerId}/names:
 *   get:
 *     summary: Retrieve the name change history of a player
 *     description: This endpoint returns the history of name changes for a specific player identified by their player ID
 *     tags:
 *       - Updates
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       200:
 *         description: A list of name changes for the player
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 updates:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                         description: The date and time when the name change occurred
 *                         example: "2025-06-01 16:00:00"
 *                       old_player_name:
 *                         type: string
 *                         description: The old player name
 *                         example: "OldPlayerName"
 *                       new_player_name:
 *                         type: string
 *                         description: The new player name
 *                         example: "updatedPlayerName"
 */
publicRoutes.get('/updates/players/:playerId/names', routingInstance.getNamesUpdates.bind(routingInstance));

/**
 * @swagger
 * /updates/players/{playerId}/alliances:
 *   get:
 *     summary: Retrieve the alliance change history of a player
 *     description: This endpoint returns the history of alliance changes for a specific player identified by their player ID
 *     tags:
 *       - Updates
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       200:
 *         description: A list of alliance changes for the player
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 updates:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                         description: The date and time when the alliance change occurred
 *                         example: "2025-06-01 16:00:00"
 *                       old_alliance_name:
 *                         type: string
 *                         description: The old alliance name
 *                         example: "OldAllianceName"
 *                       old_alliance_id:
 *                         type: string
 *                         description: The ID of the old alliance
 *                         example: "12345"
 *                       new_alliance_name:
 *                         type: string
 *                         description: The new alliance name
 *                         example: "NewAllianceName"
 *                       new_alliance_id:
 *                         type: string
 *                         description: The ID of the new alliance
 *                         example: "12346"
 */
publicRoutes.get(
  '/updates/players/:playerId/alliances',
  routingInstance.getAlliancesUpdates.bind(ApiRoutingController),
);

/**
 * @openapi
 * /dungeons:
 *   get:
 *     summary: Retrieve the state of dungeons
 *     description: This endpoint returns the current state of dungeons, including if the dungeon is attackable, the time until the next attack, and the last attack time
 *     tags:
 *       - Dungeons
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         description: The page number for pagination (1-based, default is 1)
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *       - name: size
 *         in: query
 *         description: The number of items per page (default is 15, use 0 for maximum of 4000)
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *       - name: filterByKid
 *         in: query
 *         description: JSON array of kingdom IDs to filter by (default is [2]). Possible values are 1 (The Burning Sands), 2 (The Everwinter Glacier), 3 (The Fire Peaks)
 *         required: false
 *         schema:
 *           type: string
 *           example: "[1,2,3]"
 *       - name: filterByAttackCooldown
 *         in: query
 *         description: >
 *           Filter dungeons by their attack cooldown status. Possible values:
 *           - 0: All (regardless of attackability)
 *           - 1: Attackable now (cooldown expired)
 *           - 2: Soon attackable (within 5 minutes)
 *           - 3: Soon attackable (within 1 hour)
 *         required: false
 *         schema:
 *           type: integer
 *           enum:
 *             - 0
 *             - 1
 *             - 2
 *             - 3
 *       - name: filterByPlayerName
 *         in: query
 *         description: Filter by player name (optional). If provided, real cooldowns for the player will be returned
 *         required: false
 *         schema:
 *           type: string
 *       - name: positionX
 *         in: query
 *         description: Filter by dungeon X position (optional). If provided, only dungeons at this X position will be returned
 *         required: false
 *         schema:
 *           type: integer
 *       - name: positionY
 *         in: query
 *         description: Filter by dungeon Y position (optional). If provided, only dungeons at this Y position will be returned
 *         required: false
 *         schema:
 *           type: integer
 *       - name: nearPlayerName
 *         in: query
 *         description: Filter by player name (optional). If provided, dungeons sorted by distance to this player will be returned
 *         required: false
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response with the state of dungeons
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 dungeons:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       kid:
 *                         type: integer
 *                         description: >
 *                           The kingdom ID of the dungeon. Possible values:
 *                           1 = The Burning Sands,
 *                           2 = The Everwinter Glacier,
 *                           3 = The Fire Peaks
 *                         enum:
 *                           - 1
 *                           - 2
 *                           - 3
 *                       position_x:
 *                         type: integer
 *                         description: The X position of the dungeon on the map
 *                       position_y:
 *                         type: integer
 *                         description: The Y position of the dungeon on the map
 *                       attack_cooldown:
 *                         type: integer
 *                         description: The cooldown time in seconds until the dungeon can be attacked again
 *                       player_name:
 *                         type: string
 *                         description: The name of the player who last attacked the dungeon
 *                       player_might:
 *                         type: integer
 *                         description: The might of the player who last attacked the dungeon
 *                       player_level:
 *                         type: integer
 *                         description: The level of the player who last attacked the dungeon
 *                       player_legendary_level:
 *                         type: integer
 *                         description: The legendary level of the player who last attacked the dungeon
 *                       total_attack_count:
 *                         type: integer
 *                         description: The total number of attacks made on the dungeon. This feature is not yet implemented, but will be in the future
 *                       updated_at:
 *                         type: string
 *                         description: The timestamp when the dungeon state was last updated. This is used for internal purposes and is not displayed to players
 *                       effective_cooldown_until:
 *                         type: string
 *                         description: The real date and time when the dungeon will be attackable again, taking into account the player's cooldown
 *                       last_attack:
 *                         type: string
 *                         description: The date and time of the last attack on the dungeon
 *                       distance:
 *                         type: number
 *                         description: >
 *                           (Optional) The distance to the player specified by the `nearPlayerName` parameter
 *                           This is calculated based on the dungeon's position and the player's position
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 */
protectedRoutes.get('/dungeons', routingInstance.getDungeons.bind(routingInstance));

/**
 * @openapi
 * /dungeons/meta:
 *   get:
 *     summary: Retrieve the freshness of the dungeons data
 *     description: >
 *       Returns when the dungeons of the requested server were last scanned by the collector
 *     tags:
 *       - Dungeons
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       200:
 *         description: Successful response with the dungeons scan metadata
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 last_scan_at:
 *                   type: string
 *                   nullable: true
 *                   description: When the dungeons were last scanned, or null when no scan has been recorded yet
 *       400:
 *         description: The requested server does not support dungeons
 */
protectedRoutes.get('/dungeons/meta', routingInstance.getDungeonsMeta.bind(routingInstance));

/**
 * @swagger
 * /dungeons/attackers:
 *   get:
 *     summary: Retrieve the players who attacked dungeons recently
 *     description: |
 *       Returns every player of the requested server who attacked at least one dungeon in the last days, latest attack first.
 *       Use `/dungeons/player/{playerId}` for the attacks of one of them
 *     tags:
 *       - Dungeons
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: lastDays
 *         in: query
 *         required: false
 *         description: Number of past days to look for attacks in (1–365, default 30)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 365
 *           example: 30
 *     responses:
 *       200:
 *         description: Players who attacked a dungeon in the period
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 attackers:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         example: "123456789"
 *                       player_name:
 *                         type: string
 *                         example: "PlayerName"
 *                       player_level:
 *                         type: integer
 *                         nullable: true
 *                         example: 70
 *                       player_legendary_level:
 *                         type: integer
 *                         nullable: true
 *                         example: 950
 *                       player_might:
 *                         type: string
 *                         nullable: true
 *                         example: "12500000"
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                         example: "AllianceName"
 *                       attack_count:
 *                         type: integer
 *                         description: Dungeons attacked in the period
 *                         example: 42
 *                       active_days:
 *                         type: integer
 *                         description: Distinct UTC days with at least one attack in the period, at most lastDays
 *                         example: 12
 *                       last_attack_at:
 *                         type: string
 *                         example: "2026-01-01T16:00:00.000Z"
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/dungeons/attackers', routingInstance.getDungeonAttackers.bind(routingInstance));

/**
 * @openapi
 * /storms/forts:
 *   get:
 *     summary: Retrieve the live state of the Storm Islands forts
 *     description: >
 *       Returns the current state of every storm fort of the running monthly event, including
 *       whether it is on the map, how many attacks it can still take before sinking, and when it
 *       reappears
 *     tags:
 *       - Storms
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: query
 *         name: page
 *         required: true
 *         schema:
 *           type: integer
 *         description: The page number to retrieve
 *       - in: query
 *         name: filterByAvailability
 *         schema:
 *           type: string
 *         description: >
 *           Filter forts by availability. Possible values:
 *           `1` attackable now, `2` back on the map within 5 minutes, `3` within 1 hour
 *       - in: query
 *         name: minAttacksLeft
 *         schema:
 *           type: integer
 *         description: Only return forts that can still take at least this many attacks (0-10)
 *       - in: query
 *         name: positionX
 *         schema:
 *           type: integer
 *         description: X coordinate used as the origin for distance sorting
 *       - in: query
 *         name: positionY
 *         schema:
 *           type: integer
 *         description: Y coordinate used as the origin for distance sorting
 *       - in: query
 *         name: nearPlayerName
 *         schema:
 *           type: string
 *         description: >
 *           Sort by distance to this player's Storm Islands castle. Returns an error when the
 *           player has not entered the Storm Islands this month
 *       - in: query
 *         name: maxDistance
 *         schema:
 *           type: number
 *         description: Only return forts within this many tiles of the sort origin
 *       - in: query
 *         name: size
 *         schema:
 *           type: integer
 *         description: Number of results per page (default 15, max 4000)
 *       - in: query
 *         name: filterByIsleIds
 *         schema:
 *           type: string
 *         description: >
 *           JSON array of isle ids to restrict the result to, e.g. `[1,2,3]` (max 50 ids).
 *           An empty array matches nothing
 *       - in: query
 *         name: orderBy
 *         schema:
 *           type: string
 *           enum: [distance, availability, attacksLeft, position]
 *         description: >
 *           Sort key. Defaults to the most actionable first (on the map and attackable, then by
 *           shortest wait), or by distance when a sort origin is given. `distance` is ignored
 *           without a sort origin
 *       - in: query
 *         name: orderDirection
 *         schema:
 *           type: string
 *           enum: [asc, desc]
 *         description: Direction of `orderBy` (default `asc`)
 *     responses:
 *       200:
 *         description: Successful response with the current state of the storm forts
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 forts:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       kid:
 *                         type: integer
 *                         description: Always 4, the kingdom hosting the Storm Islands
 *                       position_x:
 *                         type: integer
 *                         description: The X position of the fort on the map
 *                       position_y:
 *                         type: integer
 *                         description: The Y position of the fort on the map
 *                       isle_id:
 *                         type: integer
 *                         description: The fort type, used to resolve its level and rewards
 *                       victory_count:
 *                         type: integer
 *                         description: How many times the fort has been beaten (it sinks at 10)
 *                       attacks_left:
 *                         type: integer
 *                         description: How many attacks the fort can still take before sinking
 *                       is_visible:
 *                         type: boolean
 *                         description: Whether the fort is currently on the map
 *                       available_at:
 *                         type: string
 *                         description: >
 *                           When the fort is attackable, or when it reappears if hidden. Once attackable,
 *                           the moment it became attackable
 *                       available_since_observed:
 *                         type: boolean
 *                         description: >
 *                           Whether the scan saw the fort become attackable. When false, available_at is
 *                           only the first time it was seen attackable
 *                       last_available_seconds:
 *                         type: integer
 *                         nullable: true
 *                         description: >
 *                           How long the fort stayed attackable the last time before being attacked,
 *                           measured to within one scan (about 2 minutes). Null until observed
 *                       updated_at:
 *                         type: string
 *                         description: When this row was last refreshed by the scan
 *                       distance:
 *                         type: number
 *                         description: (Optional) Distance to the sort origin, in tiles
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 */
protectedRoutes.get('/storms/forts', routingInstance.getStormForts.bind(routingInstance));

/**
 * @openapi
 * /storms/isles:
 *   get:
 *     summary: Retrieve the live state of the Storm Islands resource isles
 *     description: >
 *       Returns the current state of every resource isle of the running monthly event. An isle is
 *       either free (capturable now), occupied by a single player until it sinks, or already
 *       harvested and waiting to reappear at the same spot
 *     tags:
 *       - Storms
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: query
 *         name: page
 *         required: true
 *         schema:
 *           type: integer
 *         description: The page number to retrieve
 *       - in: query
 *         name: filterByState
 *         schema:
 *           type: string
 *         description: >
 *           Filter isles by state. Possible values:
 *           `1` free, `2` occupied, `3` harvested and waiting to respawn
 *       - in: query
 *         name: filterByOccupierName
 *         schema:
 *           type: string
 *         description: Only return isles currently held by this player
 *       - in: query
 *         name: positionX
 *         schema:
 *           type: integer
 *         description: X coordinate used as the origin for distance sorting
 *       - in: query
 *         name: positionY
 *         schema:
 *           type: integer
 *         description: Y coordinate used as the origin for distance sorting
 *       - in: query
 *         name: nearPlayerName
 *         schema:
 *           type: string
 *         description: Sort by distance to this player's Storm Islands castle
 *       - in: query
 *         name: maxDistance
 *         schema:
 *           type: number
 *         description: Only return isles within this many tiles of the sort origin
 *       - in: query
 *         name: size
 *         schema:
 *           type: integer
 *         description: Number of results per page (default 15, max 4000)
 *       - in: query
 *         name: filterByIsleIds
 *         schema:
 *           type: string
 *         description: >
 *           JSON array of isle ids to restrict the result to, e.g. `[1,2,3]` (max 50 ids).
 *           An empty array matches nothing
 *       - in: query
 *         name: orderBy
 *         schema:
 *           type: string
 *           enum: [distance, availability, attacksLeft, position]
 *         description: >
 *           Sort key. Defaults to free isles first, then by shortest wait, or by distance when a
 *           sort origin is given. `distance` is ignored without a sort origin
 *       - in: query
 *         name: orderDirection
 *         schema:
 *           type: string
 *           enum: [asc, desc]
 *         description: Direction of `orderBy` (default `asc`)
 *     responses:
 *       200:
 *         description: Successful response with the current state of the resource isles
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 isles:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       kid:
 *                         type: integer
 *                         description: Always 4, the kingdom hosting the Storm Islands
 *                       position_x:
 *                         type: integer
 *                         description: The X position of the isle on the map
 *                       position_y:
 *                         type: integer
 *                         description: The Y position of the isle on the map
 *                       object_id:
 *                         type: integer
 *                         description: Game side object id, regenerated every time the isle respawns
 *                       isle_id:
 *                         type: integer
 *                         description: The isle type, used to resolve which resource it yields
 *                       state:
 *                         type: integer
 *                         description: '0 free, 1 occupied, 2 harvested and waiting to respawn'
 *                       occupier_id:
 *                         type: string
 *                         description: The player currently holding the isle, null when free
 *                       occupier_name:
 *                         type: string
 *                         description: The name of the player currently holding the isle
 *                       occupier_might:
 *                         type: integer
 *                         description: The might of the player currently holding the isle
 *                       occupier_level:
 *                         type: integer
 *                         description: The level of the player currently holding the isle
 *                       occupier_legendary_level:
 *                         type: integer
 *                         description: The legendary level of the player currently holding the isle
 *                       occupier_alliance_name:
 *                         type: string
 *                         description: The alliance of the player currently holding the isle
 *                       available_at:
 *                         type: string
 *                         description: >
 *                           When the isle becomes capturable: when it became free if free, when it
 *                           sinks if occupied, or when it reappears if it has been harvested
 *                       available_since_observed:
 *                         type: boolean
 *                         description: >
 *                           Whether the scan saw the isle become free. When false, available_at is only
 *                           the first time it was seen free
 *                       last_available_seconds:
 *                         type: integer
 *                         nullable: true
 *                         description: >
 *                           How long the isle stayed free the last time before being occupied, measured
 *                           to within one scan (about 2 minutes). Null until observed
 *                       updated_at:
 *                         type: string
 *                         description: When this row was last refreshed by the scan
 *                       distance:
 *                         type: number
 *                         description: (Optional) Distance to the sort origin, in tiles
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 */
protectedRoutes.get('/storms/isles', routingInstance.getStormIsles.bind(routingInstance));

/**
 * @openapi
 * /storms/meta:
 *   get:
 *     summary: Retrieve the freshness of the Storm Islands data
 *     description: >
 *       Returns when the storm map was last scanned, how far the scan currently reaches and how
 *       many objects are tracked
 *     tags:
 *       - Storms
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       200:
 *         description: Successful response with the storm scan metadata
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 season_started_at:
 *                   type: string
 *                   description: Start of the monthly event currently being tracked
 *                 scan_radius:
 *                   type: integer
 *                   description: Radius in map cells currently covered by the scan
 *                 last_scan_at:
 *                   type: string
 *                   description: When the map was last scanned
 *                 forts_count:
 *                   type: integer
 *                   description: Number of storm forts currently tracked
 *                 isles_count:
 *                   type: integer
 *                   description: Number of resource isles currently tracked
 */
protectedRoutes.get('/storms/meta', routingInstance.getStormMeta.bind(routingInstance));

/**
 * @openapi
 * /server/movements:
 *   get:
 *     summary: Retrieve player castle movement history
 *     description: This endpoint retrieves the movement history of players' castles with pagination and optional filters such as castle type, movement type, player or alliance search
 *     tags:
 *       - Server
 *       - Movements
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         description: The page number for pagination (1-based)
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *       - name: castleType
 *         in: query
 *         description: >
 *           Filter by castle type (optional). Possible values:
 *             1 = CASTLE,
 *             3 = CAPITAL,
 *             4 = OUTPOST,
 *             12 = REALM_CASTLE,
 *             22 = CITY,
 *             23 = ROYAL_TOWER,
 *             26 = MONUMENT,
 *             28 = LABORATORY
 *         required: false
 *         schema:
 *           type: integer
 *           enum:
 *             - 1
 *             - 3
 *             - 4
 *             - 12
 *             - 22
 *             - 23
 *             - 26
 *             - 28
 *       - name: movementType
 *         in: query
 *         description: Filter by movement type (optional). 1 for 'add', 2 for 'remove', 3 for 'move'
 *         required: false
 *         schema:
 *           type: integer
 *           enum:
 *             - 1
 *             - 2
 *             - 3
 *       - name: search
 *         in: query
 *         description: Search term for player or alliance name (optional)
 *         required: false
 *         schema:
 *           type: string
 *           maxLength: 30
 *       - name: searchType
 *         in: query
 *         description: Filter by a strict search type (optional). Either 'player' or 'alliance'
 *         required: false
 *         schema:
 *           type: string
 *           enum:
 *             - player
 *             - alliance
 *       - name: allianceId
 *         in: query
 *         description: Add an alliance ID to filter the results (optional)
 *         required: false
 *         schema:
 *           type: number
 *     responses:
 *       200:
 *         description: A list of player castle movements with pagination information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 castles_updated_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                   description: When the castles of this server were last read from the game, whether or not one moved
 *                 movements:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_name:
 *                         type: string
 *                         description: The name of the player who made the movement
 *                       player_might:
 *                         type: integer
 *                         description: The might of the player
 *                       level:
 *                         type: integer
 *                         description: The level of the player
 *                       legendary_level:
 *                         type: integer
 *                         description: The legendary level of the player
 *                       player_id:
 *                         type: string
 *                         nullable: true
 *                         description: The id of the player
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                         description: The id of the player's current alliance
 *                       alliance_name:
 *                         type: string
 *                         description: The name of the alliance of the player
 *                       movement_type:
 *                         type: string
 *                         description: The type of movement ('add', 'remove', 'move')
 *                       castle_type:
 *                         type: integer
 *                         description: >
 *                           The type of castle. Possible values:
 *                           1 = CASTLE,
 *                           3 = CAPITAL,
 *                           4 = OUTPOST,
 *                           12 = REALM_CASTLE,
 *                           22 = CITY,
 *                           23 = ROYAL_TOWER,
 *                           26 = MONUMENT,
 *                           28 = LABORATORY
 *                         enum:
 *                           - 1
 *                           - 3
 *                           - 4
 *                           - 12
 *                           - 22
 *                           - 23
 *                           - 26
 *                           - 28
 *                       position_x_old:
 *                         type: integer
 *                         description: The old X position of the castle
 *                       position_y_old:
 *                         type: integer
 *                         description: The old Y position of the castle
 *                       position_x_new:
 *                         type: integer
 *                         description: The new X position of the castle
 *                       position_y_new:
 *                         type: integer
 *                         description: The new Y position of the castle
 *                       previous_owner_id:
 *                         type: integer
 *                         nullable: true
 *                         description: >
 *                           Player who held this castle before it was added to this player, when known. Recorded
 *                           at capture time; older captures are inferred from the previous addition at the same
 *                           position. Never set for main castles, nor for monuments and laboratories claimed after
 *                           their monthly reset
 *                       previous_owner_name:
 *                         type: string
 *                         nullable: true
 *                       previous_owner_alliance_id:
 *                         type: integer
 *                         nullable: true
 *                       previous_owner_alliance_name:
 *                         type: string
 *                         nullable: true
 *                       created_at:
 *                         type: string
 *                         description: The timestamp when the movement occurred
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 */
protectedRoutes.get('/server/movements', routingInstance.getServerMovements.bind(routingInstance));

/**
 * @openapi
 * /server/renames:
 *   get:
 *     summary: Retrieve player and alliance renames history
 *     description: This endpoint retrieves the rename history for players or alliances with pagination and optional filters, such as search input, search type, and show type
 *     tags:
 *       - Server
 *       - Renames
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         description: The page number for pagination (1-based)
 *         required: true
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 9999999999
 *       - name: search
 *         in: query
 *         description: Search term for player or alliance name (optional)
 *         required: false
 *         schema:
 *           type: string
 *           maxLength: 30
 *       - name: searchType
 *         in: query
 *         description: Type of search, either 'player' or 'alliance' (optional)
 *         required: false
 *         schema:
 *           type: string
 *           enum:
 *             - player
 *             - alliance
 *       - name: allianceId
 *         in: query
 *         description: Add an alliance ID to filter the results (optional)
 *         required: false
 *         schema:
 *           type: number
 *       - name: showType
 *         in: query
 *         description: Specify whether to show players or alliances (optional, default is 'players')
 *         required: false
 *         schema:
 *           type: string
 *           enum:
 *             - players
 *             - alliances
 *     responses:
 *       200:
 *         description: A list of renames with pagination information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 renames:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                         description: The timestamp when the rename occurred
 *                       player_id:
 *                         type: string
 *                         nullable: true
 *                         description: The id of the renamed player (players view)
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                         description: The id of the renamed alliance (alliances view)
 *                       player_name:
 *                         type: string
 *                         description: The name of the player who made the rename
 *                       player_might:
 *                         type: integer
 *                         description: The might of the player
 *                       alliance_name:
 *                         type: string
 *                         description: The name of the alliance of the player
 *                       old_player_name:
 *                         type: string
 *                         description: The old name of the player
 *                       new_player_name:
 *                         type: string
 *                         description: The new name of the player
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 */
protectedRoutes.get('/server/renames', routingInstance.getServerRenames.bind(routingInstance));

/**
 * @openapi
 * /server/statistics:
 *   get:
 *     summary: Retrieve global server statistics
 *     description: |
 *       This endpoint fetches global server statistics, including data on alliances, events, and player interactions
 *       It checks Redis for cached data before querying the database for the most up-to-date information
 *     tags:
 *       - Server
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       '200':
 *         description: Successfully retrieved server statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id:
 *                     type: integer
 *                     description: Unique identifier for the statistics record
 *                   avg_might:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Average might of players in the server
 *                   avg_loot:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Average loot of players in the server
 *                   avg_honor:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Average honor of players in the server
 *                   avg_level:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Average level of players in the server
 *                   max_might:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Maximum might in the server
 *                   max_might_player_id:
 *                     type: integer
 *                     nullable: true
 *                     description: ID of the player with the maximum might
 *                   max_loot_player_id:
 *                     type: integer
 *                     nullable: true
 *                     description: ID of the player with the maximum loot
 *                   max_loot:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Maximum loot in the server
 *                   players_count:
 *                     type: integer
 *                     nullable: true
 *                     description: Total number of players in the server
 *                   alliance_count:
 *                     type: integer
 *                     description: Total number of alliances in the server
 *                   players_in_peace:
 *                     type: integer
 *                     nullable: true
 *                     description: Number of players in peace
 *                   players_who_changed_alliance:
 *                     type: integer
 *                     description: Number of players who changed alliances
 *                   players_who_changed_name:
 *                     type: integer
 *                     description: Number of players who changed names
 *                   total_might:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Total might of all players
 *                   total_loot:
 *                     type: number
 *                     format: float
 *                     description: Total loot accumulated by all players
 *                   total_honor:
 *                     type: number
 *                     format: float
 *                     nullable: true
 *                     description: Total honor accumulated by all players
 *                   variation_might:
 *                     type: number
 *                     format: float
 *                     description: Variation in might compared to the previous period
 *                   variation_loot:
 *                     type: number
 *                     format: float
 *                     description: Variation in loot compared to the previous period
 *                   variation_honor:
 *                     type: number
 *                     format: float
 *                     description: Variation in honor compared to the previous period
 *                   alliances_changed_name:
 *                     type: integer
 *                     description: Number of alliances that changed names
 *                   events_count:
 *                     type: integer
 *                     description: Total number of events
 *                   events_top_3_names:
 *                     type: object
 *                     description: JSON object where keys are event IDs and values are arrays of top 3 players by points
 *                     additionalProperties:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           id:
 *                             type: string
 *                           point:
 *                             type: number
 *                   events_participation_rate:
 *                     type: object
 *                     description: JSON object where keys are event IDs and values are participation rates
 *                     additionalProperties:
 *                       type: array
 *                       items:
 *                         type: number
 *                   event_nomad_points:
 *                     type: integer
 *                     description: Points accumulated by players in the Nomad event
 *                   event_war_realms_points:
 *                     type: integer
 *                     description: Points accumulated by players in the War Realms event
 *                   event_bloodcrow_points:
 *                     type: integer
 *                     description: Points accumulated by players in the Bloodcrow event
 *                   event_samurai_points:
 *                     type: integer
 *                     description: Points accumulated by players in the Samurai event
 *                   event_berimond_invasion_points:
 *                     type: integer
 *                     nullable: true
 *                     description: Points accumulated by players in the Berimond Invasion event
 *                   event_berimond_kingdom_points:
 *                     type: integer
 *                     description: Points accumulated by players in the Berimond Kingdom event
 *                   event_nomad_players:
 *                     type: integer
 *                     description: Number of players who participated in the Nomad event
 *                   event_berimond_invasion_players:
 *                     type: integer
 *                     nullable: true
 *                     description: Number of players who participated in the Berimond Invasion event
 *                   event_berimond_kingdom_players:
 *                     type: integer
 *                     description: Number of players who participated in the Berimond Kingdom event
 *                   event_bloodcrow_players:
 *                     type: integer
 *                     description: Number of players who participated in the Bloodcrow event
 *                   event_samurai_players:
 *                     type: integer
 *                     description: Number of players who participated in the Samurai event
 *                   event_war_realms_players:
 *                     type: integer
 *                     description: Number of players who participated in the War Realms event
 *                   created_at:
 *                     type: string
 *                     description: Timestamp when the statistics were created
 */
protectedRoutes.get('/server/statistics', routingInstance.getServerStatistics.bind(routingInstance));

/**
 * @swagger
 * /event-thresholds:
 *   get:
 *     summary: The kingdom events running on a server
 *     description: |
 *       The events whose last hourly reading is less than three hours old on the server named by the
 *       `gge-server` header. Each one is a valid `eventName` of the thresholds route.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       '200':
 *         description: The running events
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [server, live_events]
 *               properties:
 *                 server:
 *                   type: string
 *                 live_events:
 *                   type: array
 *                   items:
 *                     type: string
 *                     enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom, berimond-invasion]
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/event-thresholds', routingInstance.getLiveEvents.bind(routingInstance));

/**
 * @swagger
 * /event-thresholds/{eventName}:
 *   get:
 *     summary: Points needed for each rank of a kingdom event
 *     description: |
 *       Reads the hourly rankings of one kingdom event on the server named by the `gge-server` header and
 *       returns the points of ranks 1, 3, 10, 25, 50, 100, 250, 500 and 1000 at the end of each past occurrence,
 *       the median and range of the last five, the hourly pace of the last six, and, while the event runs,
 *       the current thresholds with a projection of where they will end.
 *       Occurrences are split on a gap of more than 24 hours between two readings.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: eventName
 *         required: true
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom, berimond-invasion]
 *         description: The kingdom event
 *     responses:
 *       '200':
 *         description: Thresholds of the event on this server
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [event, server, ranks, running, live_events, current, typical, occurrences, pace, comparable_since]
 *               properties:
 *                 comparable_since:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                   description: Set when a game update changed the score scale. `typical` and `pace` then only hold occurrences since this date
 *                 event:
 *                   type: string
 *                 server:
 *                   type: string
 *                 ranks:
 *                   type: array
 *                   description: The ranks every `thresholds` array is indexed by
 *                   items:
 *                     type: integer
 *                 running:
 *                   type: boolean
 *                   description: Whether the event was read during the last three hours
 *                 live_events:
 *                   type: array
 *                   description: Every event slug running on this server, by the same rule as `running`
 *                   items:
 *                     type: string
 *                 current:
 *                   type: object
 *                   nullable: true
 *                   properties:
 *                     started_at:
 *                       type: string
 *                       format: date-time
 *                     ended_at:
 *                       type: string
 *                       format: date-time
 *                       description: The last reading
 *                     hour:
 *                       type: integer
 *                       description: Hours since the first reading of the occurrence
 *                     participants:
 *                       type: integer
 *                     thresholds:
 *                       type: array
 *                       items:
 *                         type: number
 *                     projected:
 *                       type: object
 *                       description: |
 *                         Expected final points per rank: the current points times the growth past occurrences showed after
 *                         the same hour (median, slowest and fastest). Backtested on DE1 and FR1, the median is off by 5 to 15%
 *                         after twelve hours, by up to 25% for Berimond.
 *                       properties:
 *                         median:
 *                           type: array
 *                           items:
 *                             type: number
 *                             nullable: true
 *                         low:
 *                           type: array
 *                           items:
 *                             type: number
 *                             nullable: true
 *                         high:
 *                           type: array
 *                           items:
 *                             type: number
 *                             nullable: true
 *                 typical:
 *                   type: object
 *                   nullable: true
 *                   description: Median, lowest and highest final points of the last five completed occurrences
 *                   properties:
 *                     median:
 *                       type: array
 *                       items:
 *                         type: number
 *                     low:
 *                       type: array
 *                       items:
 *                         type: number
 *                     high:
 *                       type: array
 *                       items:
 *                         type: number
 *                 occurrences:
 *                   type: array
 *                   description: The last twelve completed occurrences, newest first
 *                   items:
 *                     type: object
 *                     properties:
 *                       started_at:
 *                         type: string
 *                         format: date-time
 *                       ended_at:
 *                         type: string
 *                         format: date-time
 *                       participants:
 *                         type: integer
 *                       thresholds:
 *                         type: array
 *                         items:
 *                           type: number
 *                 pace:
 *                   type: array
 *                   description: Hourly thresholds of the recent occurrences, oldest first
 *                   items:
 *                     type: object
 *                     properties:
 *                       started_at:
 *                         type: string
 *                         format: date-time
 *                       running:
 *                         type: boolean
 *                       points:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             hour:
 *                               type: integer
 *                             thresholds:
 *                               type: array
 *                               items:
 *                                 type: number
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/event-thresholds/:eventName', routingInstance.getEventThresholds.bind(routingInstance));

/**
 * @swagger
 * /realtime/events:
 *   get:
 *     summary: Kingdom events running now, read from the game
 *     description: |
 *       For every kingdom event of the server named by the `gge-server` header: whether it runs, and while it does,
 *       each bracket's participant count and leader as the game ranks them now
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       '200':
 *         description: The events of the server
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [server, game, read_at, events]
 *               properties:
 *                 server:
 *                   type: string
 *                 game:
 *                   type: string
 *                   enum: [ep, e4k]
 *                 read_at:
 *                   type: string
 *                   format: date-time
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [event, running, source, last_reading_at, brackets]
 *                     properties:
 *                       event:
 *                         type: string
 *                       running:
 *                         type: boolean
 *                       source:
 *                         type: string
 *                         enum: [live, hourly]
 *                       failure:
 *                         type: string
 *                         enum: [game_unreachable, no_answer, busy]
 *                         description: Why the game could not be read, when source is hourly
 *                       last_reading_at:
 *                         type: string
 *                         format: date-time
 *                         nullable: true
 *                         description: The last stored hourly reading
 *                       brackets:
 *                         type: array
 *                         nullable: true
 *                         items:
 *                           type: object
 *                           properties:
 *                             bracket:
 *                               type: integer
 *                             participants:
 *                               type: integer
 *                               nullable: true
 *                             leader:
 *                               type: object
 *                               nullable: true
 *                               properties:
 *                                 player_name:
 *                                   type: string
 *                                 points:
 *                                   type: number
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '429':
 *         $ref: '#/components/responses/RealtimeQuotaExceeded'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/realtime/events', routingInstance.getRealtimeOverview.bind(routingInstance));

/**
 * @swagger
 * /realtime/events/{eventName}/ranking:
 *   get:
 *     summary: One bracket of a kingdom event as the game ranks it now
 *     description: |
 *       Fifteen ranks of one bracket, read from the game, each joined with what GGE Tracker
 *       stored: the hourly readings of the running occurrence and the best score of the past ones.
 *       When the game cannot be read, `source` is `hourly`, `failure` says why, `bracket` is null and the rows are
 *       the last stored reading ranked by points across every bracket.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: eventName
 *         required: true
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom]
 *         description: The kingdom event
 *       - in: query
 *         name: bracket
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 5
 *           default: 1
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *     responses:
 *       '200':
 *         description: The ranking page
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [event, source, read_at, bracket, pagination, rows]
 *               properties:
 *                 event:
 *                   type: string
 *                 source:
 *                   type: string
 *                   enum: [live, hourly]
 *                 failure:
 *                   type: string
 *                   enum: [game_unreachable, no_answer, busy]
 *                 read_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                 bracket:
 *                   type: integer
 *                   nullable: true
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 rows:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/RealtimeRankingRow'
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '429':
 *         $ref: '#/components/responses/RealtimeQuotaExceeded'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/realtime/events/:eventName/ranking', routingInstance.getRealtimeRanking.bind(routingInstance));

/**
 * @swagger
 * /realtime/events/{eventName}/search:
 *   get:
 *     summary: Find a player in the live ranking of a kingdom event
 *     description: |
 *       Asks every bracket for the exact player name and answers the ranks around them, with their bracket, rank
 *       and page. When no bracket ranks that exact name, or the game cannot be read, it answers the players of
 *       the last stored reading whose name contains it, with `source` `hourly`.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: eventName
 *         required: true
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom]
 *         description: The kingdom event
 *       - in: query
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *           maxLength: 40
 *     responses:
 *       '200':
 *         description: The search result
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [event, source, found, rows]
 *               properties:
 *                 event:
 *                   type: string
 *                 source:
 *                   type: string
 *                   enum: [live, hourly]
 *                 failure:
 *                   type: string
 *                   enum: [game_unreachable, no_answer, busy]
 *                 found:
 *                   type: boolean
 *                 bracket:
 *                   type: integer
 *                   nullable: true
 *                 rank:
 *                   type: integer
 *                 page:
 *                   type: integer
 *                 rows:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/RealtimeRankingRow'
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '429':
 *         $ref: '#/components/responses/RealtimeQuotaExceeded'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/realtime/events/:eventName/search', routingInstance.searchRealtimePlayer.bind(routingInstance));

/**
 * @swagger
 * /realtime/events/{eventName}/hourly:
 *   get:
 *     summary: A stored hourly reading of a kingdom event, filtered by level
 *     description: |
 *       Every player of one stored reading, ranked by points, with their current level, legendary level and
 *       alliance.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: eventName
 *         required: true
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom]
 *         description: The kingdom event
 *       - in: query
 *         name: at
 *         schema:
 *           type: string
 *           format: date-time
 *       - in: query
 *         name: level_min
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 70
 *       - in: query
 *         name: level_max
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 70
 *       - in: query
 *         name: legendary_min
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 2000
 *       - in: query
 *         name: legendary_max
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 2000
 *       - in: query
 *         name: name
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - in: query
 *         name: alliance_id
 *         schema:
 *           type: string
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *     responses:
 *       '200':
 *         description: The reading
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [event, source, read_at, running, occurrence, pagination, total_participants, rows]
 *               properties:
 *                 event:
 *                   type: string
 *                 source:
 *                   type: string
 *                   enum: [hourly]
 *                 read_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                 running:
 *                   type: boolean
 *                 occurrence:
 *                   allOf:
 *                     - $ref: '#/components/schemas/RealtimeOccurrencePeriod'
 *                   nullable: true
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 total_participants:
 *                   type: integer
 *                 rows:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/RealtimeRankingRow'
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '429':
 *         $ref: '#/components/responses/RealtimeQuotaExceeded'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/realtime/events/:eventName/hourly', routingInstance.getRealtimeHourly.bind(routingInstance));

/**
 * @swagger
 * /realtime/events/{eventName}/occurrences:
 *   get:
 *     summary: The latest occurrences of a kingdom event and their stored readings
 *     description: |
 *       The occurrences GGE Tracker collected on this server, newest first. A reading is a value the `at`
 *       parameter of the hourly ranking accepts.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: eventName
 *         required: true
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom]
 *         description: The kingdom event
 *     responses:
 *       '200':
 *         description: The occurrences
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [event, occurrences]
 *               properties:
 *                 event:
 *                   type: string
 *                 occurrences:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/RealtimeOccurrence'
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get(
  '/realtime/events/:eventName/occurrences',
  routingInstance.getRealtimeOccurrences.bind(routingInstance),
);

/**
 * @swagger
 * /realtime/world/{eventName}/ranking:
 *   get:
 *     summary: A kingdom event ranked across every server of the game
 *     description: |
 *       Each player's score in one edition, ranked across every enabled server of the game the gge-server header
 *       belongs to (EP with its partner servers, or E4K). Read from the hourly readings, so up to an hour behind.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: eventName
 *         required: true
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom]
 *         description: The kingdom event
 *       - in: query
 *         name: edition
 *         schema:
 *           type: string
 *           format: date-time
 *         description: The started_at of a listed edition. The latest edition when omitted
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *     responses:
 *       '200':
 *         description: The world ranking
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [event, game, edition, editions, pagination, rows]
 *               properties:
 *                 event:
 *                   type: string
 *                 game:
 *                   type: string
 *                   enum: [ep, e4k]
 *                 edition:
 *                   allOf:
 *                     - $ref: '#/components/schemas/RealtimeWorldEdition'
 *                   nullable: true
 *                 editions:
 *                   type: array
 *                   description: The latest editions, newest first
 *                   items:
 *                     $ref: '#/components/schemas/RealtimeWorldEdition'
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 total_participants:
 *                   type: integer
 *                 rows:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/RealtimeWorldRow'
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '429':
 *         $ref: '#/components/responses/RealtimeQuotaExceeded'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get(
  '/realtime/world/:eventName/ranking',
  routingInstance.getRealtimeWorldRanking.bind(routingInstance),
);

/**
 * @swagger
 * /realtime/world/{eventName}/hall-of-fame:
 *   get:
 *     summary: The best score of all time of each player in a kingdom event, across every server of the game
 *     description: |
 *       The top 1000 players by their best score in one finished edition, across every enabled server of the game
 *       the gge-server header belongs to. Editions before a change of the event's score scale are left out.
 *     tags:
 *       - Events
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: eventName
 *         required: true
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom]
 *         description: The kingdom event
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *     responses:
 *       '200':
 *         description: The hall of fame
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [event, game, since, editions_count, pagination, rows]
 *               properties:
 *                 event:
 *                   type: string
 *                 game:
 *                   type: string
 *                   enum: [ep, e4k]
 *                 since:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                   description: The oldest edition counted
 *                 editions_count:
 *                   type: integer
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 rows:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/RealtimeWorldRow'
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '429':
 *         $ref: '#/components/responses/RealtimeQuotaExceeded'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get(
  '/realtime/world/:eventName/hall-of-fame',
  routingInstance.getRealtimeWorldHallOfFame.bind(routingInstance),
);

/**
 * @swagger
 * /cartography/size/{size}:
 *   get:
 *     summary: Retrieve cartography information based on the size
 *     description: |
 *       This endpoint retrieves a list of players, their alliance, and their might, based on the specified size
 *       The size parameter determines how many records are retrieved, with validation for acceptable range values
 *     tags:
 *       - Cartography
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: size
 *         required: true
 *         description: The number of records to return
 *         schema:
 *           type: integer
 *           example: 10
 *     responses:
 *       '200':
 *         description: Successfully retrieved the cartography data based on the size parameter
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   name:
 *                     type: string
 *                     description: Name of the player
 *                   castles:
 *                     type: array
 *                     description: Castle positions in the Great Kingdom, each as [x, y, castle type]
 *                     items:
 *                       type: array
 *                       items:
 *                         type: integer
 *                   castles_realm:
 *                     type: array
 *                     description: Castle positions in the outer realms, each as [kingdom ID, x, y, castle type]
 *                     items:
 *                       type: array
 *                       items:
 *                         type: integer
 *                   might_current:
 *                     type: integer
 *                     description: The current might of the player
 *                   alliance_id:
 *                     type: integer
 *                     description: The ID of the player's alliance
 *                   alliance_name:
 *                     type: string
 *                     description: The name of the player's alliance
 */
protectedRoutes.get('/cartography/size/:size', routingInstance.getCartographyBySize.bind(routingInstance));

/**
 * @swagger
 * /cartography/name/{allianceName}:
 *   get:
 *     summary: Retrieve cartography information for a specific alliance based on its name
 *     description: |
 *       This endpoint retrieves a list of players within a specified alliance, including their castles and current might
 *       The alliance name is provided as a parameter, and the response is ordered by the castles in descending order
 *     tags:
 *       - Cartography
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: allianceName
 *         required: true
 *         description: The name of the alliance to retrieve data for
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: Successfully retrieved the cartography data for the specified alliance
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   name:
 *                     type: string
 *                     description: Name of the player
 *                   castles:
 *                     type: array
 *                     description: Castle positions in the Great Kingdom, each as [x, y, castle type]
 *                     items:
 *                       type: array
 *                       items:
 *                         type: integer
 *                   castles_realm:
 *                     type: array
 *                     description: Castle positions in the outer realms, each as [kingdom ID, x, y, castle type]
 *                     items:
 *                       type: array
 *                       items:
 *                         type: integer
 *                   might_current:
 *                     type: integer
 *                     description: The current might of the player
 */
protectedRoutes.get(
  '/cartography/name/:allianceName',
  routingInstance.getCartographyByAllianceName.bind(ApiRoutingController),
);

/**
 * @swagger
 * /castle/analysis/{castleId}:
 *   get:
 *     summary: Retrieve realtime castle analysis for a specific castle
 *     description: This endpoint retrieves all information about a player's castle
 *     tags:
 *       - Castle
 *     parameters:
 *       - in: path
 *         name: castleId
 *         required: true
 *         description: The ID of the castle to retrieve data for
 *         schema:
 *           type: integer
 *       - in: query
 *         name: kingdomId
 *         required: false
 *         description: >
 *           Kingdom to read the castle from (0 the Great Empire, 1 Everwinter Glacier,
 *           2 Burning Sands, 3 Fire Peaks). Only the main kingdom is available on special servers
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 3
 *           default: 0
 *     responses:
 *       '200':
 *         description: Successfully retrieved the castle information for the specified castle
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 playerName:
 *                   type: string
 *                   description: The name of the player who owns the castle
 *                 castleName:
 *                   type: string
 *                   description: The name of the castle
 *                 castleType:
 *                   type: integer
 *                   description: The type of the castle
 *                 level:
 *                   type: integer
 *                   description: The level of the player who owns the castle
 *                 legendaryLevel:
 *                   type: integer
 *                   description: The legendary level of the player who owns the castle
 *                 positionX:
 *                   type: integer
 *                   description: The X position of the castle
 *                 positionY:
 *                   type: integer
 *                   description: The Y position of the castle
 *                 data:
 *                   type: object
 *                   description: The data related to the castle
 *                   properties:
 *                     buildings:
 *                       type: array
 *                       description: The buildings within the castle
 *                       items:
 *                         type: object
 *                     towers:
 *                       type: array
 *                       description: The towers within the castle
 *                       items:
 *                         type: object
 *                     defenses:
 *                       type: array
 *                       description: The defenses within the castle (e.g. moat, walls)
 *                       items:
 *                         type: object
 *                     gates:
 *                       type: array
 *                       description: The gate within the castle
 *                       items:
 *                         type: object
 *                     grounds:
 *                       type: array
 *                       description: The castle expansions of the castle
 *                       items:
 *                         type: object
 *                 constructionItems:
 *                   type: object
 *                   description: The construction items for the castle
 *       '404':
 *         description: The game knows no castle with this ID in this kingdom (`PLAYER_NOT_FOUND`), or the castle is in ruins (`CASTLE_IN_RUINS`)
 *       '503':
 *         description: The game bridge is not connected to this server
 *       '504':
 *         description: The game server did not answer in time
 */
publicRoutes.get('/castle/analysis/:castleId', routingInstance.getCastleById.bind(routingInstance));

/**
 * @swagger
 * /castle/search/{playerName}:
 *   get:
 *     summary: Retrieve realtime castle information for a specific player based on their name
 *     description: This endpoint retrieves a list of castles owned by a specified player
 *     tags:
 *       - Castle
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: playerName
 *         required: true
 *         description: The name of the player to retrieve data for
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: Successfully retrieved the castle information for the specified player
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   kingdomId:
 *                     type: integer
 *                     description: The ID of the kingdom the castle belongs to
 *                   id:
 *                     type: integer
 *                     description: The ID of the castle
 *                   positionX:
 *                     type: integer
 *                     description: The X position of the castle
 *                   positionY:
 *                     type: integer
 *                     description: The Y position of the castle
 *                   keepLevel:
 *                     type: integer
 *                     description: The level of the castle keep
 *                   wallLevel:
 *                     type: integer
 *                     description: The level of the castle walls
 *                   gateLevel:
 *                     type: integer
 *                     description: The level of the castle gate
 *                   towerLevel:
 *                     type: integer
 *                     description: The level of the castle towers
 *                   moatLevel:
 *                     type: integer
 *                     description: The level of the castle moat
 *                   equipmentUniqueIdSkin:
 *                     type: integer
 *                     description: The unique ID of the castle's skin equipment. If not present, defaults to 0
 *       '404':
 *         description: No player with this name, or the game knows no castles for them
 *       '503':
 *         description: The game bridge is not connected to this server
 *       '504':
 *         description: The game server did not answer in time
 */
protectedRoutes.get('/castle/search/:playerName', routingInstance.getCastleByPlayerName.bind(routingInstance));

/**
 * @swagger
 * /castle/player/{playerId}:
 *   get:
 *     summary: Retrieve realtime castle information for a specific player based on their ID
 *     description: This endpoint retrieves a list of castles owned by a specified player. The player ID carries its server code, so no gge-server header is needed
 *     tags:
 *       - Castle
 *     parameters:
 *       - in: path
 *         name: playerId
 *         required: true
 *         description: The ID of the player to retrieve data for
 *         schema:
 *           type: integer
 *     responses:
 *       '200':
 *         description: Successfully retrieved the castle information for the specified player
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   kingdomId:
 *                     type: integer
 *                     description: The ID of the kingdom the castle belongs to
 *                   id:
 *                     type: integer
 *                     description: The ID of the castle
 *                   positionX:
 *                     type: integer
 *                     description: The X position of the castle
 *                   positionY:
 *                     type: integer
 *                     description: The Y position of the castle
 *                   keepLevel:
 *                     type: integer
 *                     description: The level of the castle keep
 *                   wallLevel:
 *                     type: integer
 *                     description: The level of the castle walls
 *                   gateLevel:
 *                     type: integer
 *                     description: The level of the castle gate
 *                   towerLevel:
 *                     type: integer
 *                     description: The level of the castle towers
 *                   moatLevel:
 *                     type: integer
 *                     description: The level of the castle moat
 *                   equipmentUniqueIdSkin:
 *                     type: integer
 *                     description: The unique ID of the castle's skin equipment. If not present, defaults to 0
 *       '404':
 *         description: The game knows no castles for this player
 *       '503':
 *         description: The game bridge is not connected to this server
 *       '504':
 *         description: The game server did not answer in time
 */
publicRoutes.get('/castle/player/:playerId', routingInstance.getCastleByPlayerId.bind(routingInstance));

/**
 * @swagger
 * /castle/random:
 *   get:
 *     summary: Retrieve 12 random level-70 player main castles
 *     description: Returns up to 12 randomly selected main castles (kingdomId = 0, type = 1) from level-70 players on the requested server
 *     tags:
 *       - Castle
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     responses:
 *       '200':
 *         description: Successfully retrieved random castle list
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   kingdomId:
 *                     type: integer
 *                     description: Always 0 (main kingdom)
 *                   id:
 *                     type: integer
 *                     description: The ID of the castle
 *                   positionX:
 *                     type: integer
 *                   positionY:
 *                     type: integer
 *                   keepLevel:
 *                     type: integer
 *                   wallLevel:
 *                     type: integer
 *                   gateLevel:
 *                     type: integer
 *                   towerLevel:
 *                     type: integer
 *                   moatLevel:
 *                     type: integer
 *                   equipmentUniqueIdSkin:
 *                     type: integer
 */
protectedRoutes.get('/castle/random', routingInstance.getRandomCastle.bind(routingInstance));

/**
 * @swagger
 * /cartography/id/{allianceId}:
 *   get:
 *     summary: Retrieve cartography information for a specific alliance based on its ID
 *     description: |
 *       This endpoint retrieves a list of players within a specified alliance (by ID), including their castles and current might
 *       The alliance ID is provided as a parameter. The data is ordered by the castles in descending order
 *     tags:
 *       - Cartography
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *     responses:
 *       '200':
 *         description: Successfully retrieved the cartography data for the specified alliance ID
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   name:
 *                     type: string
 *                     description: Name of the player
 *                   castles:
 *                     type: array
 *                     description: Castle positions in the Great Kingdom, each as [x, y, castle type]
 *                     items:
 *                       type: array
 *                       items:
 *                         type: integer
 *                   castles_realm:
 *                     type: array
 *                     description: Castle positions in the outer realms, each as [kingdom ID, x, y, castle type]
 *                     items:
 *                       type: array
 *                       items:
 *                         type: integer
 *                   might_current:
 *                     type: integer
 *                     description: The current might of the player
 *                   alliance_id:
 *                     type: integer
 *                     description: The ID of the player's alliance
 *                   alliance_name:
 *                     type: string
 *                     description: The name of the player's alliance
 */
publicRoutes.get('/cartography/id/:allianceId', routingInstance.getCartographyByAllianceId.bind(routingInstance));

/**
 * @swagger
 * /alliances/id/{allianceId}:
 *   get:
 *     summary: Retrieve detailed information about an alliance based on its ID
 *     description: |
 *       This endpoint provides detailed information about an alliance, including the players within the alliance
 *       The data includes various statistics such as current might, loot, honor, and player level. The alliance ID is provided as a parameter
 *     tags:
 *       - Alliances
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *       - in: query
 *         name: playerNameForDistance
 *         required: false
 *         description: The name of the player to calculate distance (main castle coordinates) from the alliance
 *         schema:
 *           type: string
 *           example: "PlayerName"
 *     responses:
 *       '200':
 *         description: Successfully retrieved the alliance data for the specified alliance ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 alliance_name:
 *                   type: string
 *                   description: The name of the alliance
 *                 ggetracker_server_name:
 *                   type: string
 *                   description: Internal server name
 *                 ggetracker_server_id:
 *                   type: string
 *                   description: Internal server identifier
 *                 ggetracker_timezone_offset:
 *                   type: integer
 *                   nullable: true
 *                   description: Weekly loot reset of the current week, in hours after Monday 00:00 UTC plus one; moves with daylight saving
 *                 ggetracker_loot_reset:
 *                   type: object
 *                   nullable: true
 *                   description: When the weekly loot ranking resets, in the server's own timezone
 *                   properties:
 *                     timezone:
 *                       type: string
 *                       example: Europe/Paris
 *                     local_time:
 *                       type: string
 *                       description: Weekday and local time of the reset in that timezone
 *                       example: MON 00:00
 *                 ggetracker_zone:
 *                   type: string
 *                   description: Internal server zone identifier
 *                 is_island_king:
 *                   type: boolean
 *                   description: True if the alliance is island King
 *                 is_searching_players:
 *                   type: boolean
 *                   description: True if the alliance is searching new players
 *                 auto_join_enabled:
 *                   type: boolean
 *                   description: True if anyone can instant join the alliance
 *                 language:
 *                   type: string
 *                   description: Alliance language
 *                 description:
 *                   type: string
 *                   description: Alliance description
 *                 description_history:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       created_at:
 *                         type: string
 *                         description: Timestamp of the description update
 *                       new_description:
 *                         type: string
 *                         description: New description content
 *                       old_description:
 *                         type: integer
 *                         description: Previous description content
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         description: The ID of the player
 *                       player_name:
 *                         type: string
 *                         description: The name of the player
 *                       might_current:
 *                         type: integer
 *                         description: The player's current might
 *                       might_all_time:
 *                         type: integer
 *                         description: The player's total might across all time
 *                       loot_current:
 *                         type: integer
 *                         description: The player's current loot
 *                       loot_all_time:
 *                         type: integer
 *                         description: The player's total loot across all time
 *                       current_fame:
 *                         type: integer
 *                         description: The player's current fame
 *                       highest_fame:
 *                         type: integer
 *                         description: The player's highest fame achieved
 *                       honor:
 *                         type: integer
 *                         description: The player's current honor
 *                       max_honor:
 *                         type: integer
 *                         description: The player's maximum honor
 *                       peace_disabled_at:
 *                         type: string
 *                         description: The timestamp (or null) when the player's peace will be disabled (formatted as `yyyy-MM-dd HH:mm:ss`)
 *                       updated_at:
 *                         type: string
 *                         description: The last update time of the player's information (formatted as `yyyy-MM-dd HH:mm:ss`)
 *                       level:
 *                         type: integer
 *                         description: The level of the player
 *                       legendary_level:
 *                         type: integer
 *                         description: The legendary level of the player
 *                       calculated_distance:
 *                         type: number
 *                         format: float
 *                         description: The calculated distance from the player's main castle to the provided player name's main castle (if applicable)
 */
publicRoutes.get('/alliances/id/:allianceId', routingInstance.getAllianceByAllianceId.bind(routingInstance));

/**
 * @swagger
 * /alliances/name/{allianceName}:
 *   get:
 *     summary: Retrieve statistics for a specific alliance by name
 *     description: |
 *       This endpoint retrieves detailed statistics for a specific alliance, identified by its name
 *       The statistics include the current and total might, loot, and player count
 *     tags:
 *       - Alliances
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: path
 *         name: allianceName
 *         required: true
 *         description: The name of the alliance
 *         schema:
 *           type: string
 *           example: "MyAlliance"
 *     responses:
 *       '200':
 *         description: Successfully retrieved the alliance statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 alliance_id:
 *                   type: string
 *                   description: The ID of the alliance
 *                 alliance_name:
 *                   type: string
 *                   description: The name of the alliance
 *                 might_current:
 *                   type: integer
 *                   description: The total current might of the alliance
 *                 might_all_time:
 *                   type: integer
 *                   description: The total might of the alliance over time
 *                 loot_current:
 *                   type: integer
 *                   description: The total current loot of the alliance
 *                 loot_all_time:
 *                   type: integer
 *                   description: The total loot of the alliance over time
 *                 current_fame:
 *                   type: integer
 *                   description: The current fame (glory) of the alliance
 *                 highest_fame:
 *                   type: integer
 *                   description: The highest fame (glory) achieved by the alliance
 *                 player_count:
 *                   type: integer
 *                   description: The number of players in the alliance
 */
protectedRoutes.get(
  '/alliances/name/:allianceName',
  routingInstance.getAllianceByAllianceName.bind(ApiRoutingController),
);

/**
 * @swagger
 * /alliances:
 *   get:
 *     summary: Retrieve a paginated list of alliances with various statistics
 *     description: |
 *       This endpoint retrieves a list of alliances with various statistics, such as the current and total might, loot, and player count
 *       The results are paginated, and the user can specify sorting options (by alliance name, current might, total loot, etc.)
 *     tags:
 *       - Alliances
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: query
 *         name: page
 *         required: false
 *         description: The page number for pagination (default is 1)
 *         schema:
 *           type: integer
 *           example: 1
 *       - in: query
 *         name: size
 *         required: false
 *         description: Number of alliances per page, between 1 and 100 (default is 15). Out-of-range values fall back to the default
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *       - in: query
 *         name: orderBy
 *         required: false
 *         description: The field to order the results by (default is 'alliance_name')
 *         schema:
 *           type: string
 *           example: "might_current"
 *           enum:
 *             - alliance_name
 *             - loot_current
 *             - loot_all_time
 *             - might_current
 *             - might_all_time
 *             - player_count
 *             - active_player_count
 *             - current_fame
 *             - highest_fame
 *       - in: query
 *         name: orderType
 *         required: false
 *         description: The sorting order. Can be either 'ASC' or 'DESC' (default is 'ASC')
 *         schema:
 *           type: string
 *           example: "ASC"
 *     responses:
 *       '200':
 *         description: Successfully retrieved the list of alliances with pagination information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 duration:
 *                   type: string
 *                   description: The duration of the SQL query execution
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       alliance_id:
 *                         type: string
 *                         description: The ID of the alliance
 *                       alliance_name:
 *                         type: string
 *                         description: The name of the alliance
 *                       might_current:
 *                         type: integer
 *                         description: The total current might of the alliance
 *                       might_all_time:
 *                         type: integer
 *                         description: The total might of the alliance over time
 *                       loot_current:
 *                         type: integer
 *                         description: The total current loot of the alliance
 *                       loot_all_time:
 *                         type: integer
 *                         description: The total loot of the alliance over time
 *                       current_fame:
 *                         type: integer
 *                         description: The current fame (glory) of the alliance
 *                       highest_fame:
 *                         type: integer
 *                         description: The highest fame (glory) achieved by the alliance
 *                       player_count:
 *                         type: integer
 *                         description: The number of players in the alliance
 */
protectedRoutes.get('/alliances', routingInstance.getAlliances.bind(routingInstance));

/**
 * @swagger
 * /alliances/search:
 *   get:
 *     summary: Suggest alliances whose name matches a partial search string
 *     description: |
 *       Returns up to 10 alliances of the requested server whose name contains the search string,
 *       prefix matches first and then by cumulated might. Each suggestion carries the alliance id, so
 *       a search box resolves a pick without a second request. A `%` or `_` in the query matches itself
 *     tags:
 *       - Alliances
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: query
 *         in: query
 *         required: true
 *         description: Partial alliance name to search for, at least 2 characters and at most 40
 *         schema:
 *           type: string
 *       - name: fields
 *         in: query
 *         required: false
 *         description: "Comma-separated projection of each suggestion, all fields when omitted. Available: id, name, might_current, player_count"
 *         schema:
 *           type: string
 *           example: name
 *     responses:
 *       '200':
 *         description: The matching alliances, most powerful first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 suggestions:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         description: The alliance id, carrying the server code
 *                       name:
 *                         type: string
 *                         description: The alliance name
 *                       might_current:
 *                         type: integer
 *                         description: The cumulated might points of the alliance members
 *                       player_count:
 *                         type: integer
 *                         description: The number of players in the alliance
 *       '400':
 *         description: Invalid or missing query parameter, or an unknown field
 *       '500':
 *         description: Internal server error
 */
protectedRoutes.get('/alliances/search', routingInstance.getAllianceSuggestions.bind(routingInstance));

/**
 * @swagger
 * /top-players/{playerId}:
 *   get:
 *     summary: Retrieve top players' statistics for a specific player
 *     description: |
 *       This endpoint retrieves the top players' statistics for a specific player, identified by their player ID
 *       The statistics include the top 3 players that the specified player has encountered
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       '200':
 *         description: Successfully retrieved the top players' statistics for the specified player
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 topPlayers:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                         description: The date and time when the statistics were recorded, in local timezone
 *                         example: "2025-06-01 16:00:00"
 *                       top_players:
 *                         type: string
 *                         description: JSON string representing the top 3 players, with their IDs and points. Specifically, the JSON string contains an object where the keys are event IDs and the values are arrays of player objects, each containing a player ID and points
 *                         example: "
 *                          {'30':[{'id':'15151515','point':2849675},{'id':'14141414','point':1381981},{'id':'12121212','point':1267213}],'58':[{'id':'16161616','point':1010741202},{'id':'1717171717','point':555870454},{'id':'1818181818','point':484473655}]}"
 */
publicRoutes.get('/top-players/:playerId', routingInstance.getTopPlayersByPlayerId.bind(routingInstance));

/**
 * @openapi
 * /players:
 *   get:
 *     summary: Retrieve a list of players with pagination and filters
 *     description: |
 *       This endpoint allows you to retrieve a list of players from the database. You can apply multiple filters such as alliance, honor, might, loot, level, and more
 *       Pagination and sorting are also supported to fetch results in chunks
 *       The query parameters control the filtering, ordering, and pagination of the results
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         description: The page number of the results (default is 1)
 *         required: false
 *         schema:
 *           type: integer
 *           default: 1
 *       - name: size
 *         in: query
 *         description: Number of players per page, between 1 and 100 (default is 15). Out-of-range values fall back to the default
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *       - name: orderBy
 *         in: query
 *         description: |
 *           The field by which to sort the results
 *           Default is 'player_name'
 *         required: false
 *         schema:
 *           type: string
 *           default: 'player_name'
 *           enum:
 *             - player_name
 *             - loot_current
 *             - loot_all_time
 *             - might_current
 *             - might_all_time
 *             - honor
 *             - level
 *             - highest_fame
 *             - current_fame
 *             - remaining_relocation_time
 *             - distance
 *             - remaining_peace_time
 *       - name: orderType
 *         in: query
 *         description: |
 *           The direction of sorting. Possible values are 'ASC' (ascending) and 'DESC' (descending)
 *           Default is 'ASC'
 *         required: false
 *         schema:
 *           type: string
 *           default: 'ASC'
 *           enum:
 *             - ASC
 *             - DESC
 *       - name: alliance
 *         in: query
 *         description: The name of the alliance to filter players by
 *         required: false
 *         schema:
 *           type: string
 *           default: ""
 *       - name: minHonor
 *         in: query
 *         description: The minimum honor value to filter players
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *       - name: maxHonor
 *         in: query
 *         description: The maximum honor value to filter players
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *       - name: minMight
 *         in: query
 *         description: The minimum might value to filter players
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *       - name: maxMight
 *         in: query
 *         description: The maximum might value to filter players
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *       - name: minLoot
 *         in: query
 *         description: The minimum loot value to filter players
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *       - name: maxLoot
 *         in: query
 *         description: The maximum loot value to filter players
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *       - name: minMightAllTime
 *         in: query
 *         description: The minimum all-time might
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxMightAllTime
 *         in: query
 *         description: The maximum all-time might
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minFame
 *         in: query
 *         description: The minimum current fame
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxFame
 *         in: query
 *         description: The maximum current fame
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minAllianceMight
 *         in: query
 *         description: The minimum might of the player's alliance (sum of its members)
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxAllianceMight
 *         in: query
 *         description: The maximum might of the player's alliance (sum of its members)
 *         required: false
 *         schema:
 *           type: integer
 *       - name: castleCountMin
 *         in: query
 *         description: The minimum number of castles, every kingdom counted
 *         required: false
 *         schema:
 *           type: integer
 *       - name: castleCountMax
 *         in: query
 *         description: The maximum number of castles, every kingdom counted
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minLevel
 *         in: query
 *         description: |
 *           Minimum level, optionally followed by a minimum legendary level: `70` or `70/900`.
 *           The level is 0-70 and the legendary level 0-950; a value outside these bounds is ignored.
 *         required: false
 *         schema:
 *           type: string
 *           example: 70/900
 *       - name: maxLevel
 *         in: query
 *         description: |
 *           Maximum level, optionally followed by a maximum legendary level: `69` or `70/500`.
 *           The level is 0-70 and the legendary level 0-950; a value outside these bounds is ignored.
 *         required: false
 *         schema:
 *           type: string
 *           example: 70/500
 *       - name: playerNameForDistance
 *         in: query
 *         description: |
 *          The name of the player to calculate distance from (if provided)
 *          This is used to calculate the distance from the player's main castle to the specified player name
 *          If not provided, the distance will not be calculated
 *         required: false
 *         schema:
 *           type: string
 *           default: ""
 *       - name: allianceFilter
 *         in: query
 *         description: |
 *           Filter by alliance membership status
 *           0: No alliance, 1: In an alliance
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *           enum:
 *             - -1
 *             - 0
 *             - 1
 *       - name: leftAllianceDays
 *         in: query
 *         description: |
 *           Only players with no alliance who left one within this many days
 *           A value outside 1-30 is ignored
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 30
 *       - name: switchedAllianceDays
 *         in: query
 *         description: |
 *           Only players now in an alliance other than one they left within this many days
 *           A value outside 1-30 is ignored
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 30
 *       - name: protectionFilter
 *         in: query
 *         description: |
 *           Filter by protection status
 *           0: No protection, 1: In protection
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *           enum:
 *             - -1
 *             - 0
 *             - 1
 *       - name: banFilter
 *         in: query
 *         description: |
 *           Filter by ban status
 *           0: Not banned, 1: Banned (protection lasting more than 63 days)
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *           enum:
 *             - -1
 *             - 0
 *             - 1
 *       - name: inactiveFilter
 *         in: query
 *         description: |
 *           Filter by whether the player has a castle on the map
 *           1: has at least one castle (active), 0: has none (inactive or wiped from the map)
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *           enum:
 *             - -1
 *             - 0
 *             - 1
 *       - name: ruinFilter
 *         in: query
 *         description: |
 *           Filter by the game's ruin flag
 *           0: Castles not in ruins, 1: Castles in ruins
 *         required: false
 *         schema:
 *           type: integer
 *           default: -1
 *           enum:
 *             - -1
 *             - 0
 *             - 1
 *       - name: allianceRankFilter
 *         in: query
 *         description: Comma-separated list of alliance ranks to exclude. Players without an alliance are kept
 *         required: false
 *         schema:
 *           type: string
 *           default: ""
 *       - name: kingdomFilter
 *         in: query
 *         description: |
 *           Comma-separated outer kingdoms the player must hold a castle in: 1 Everwinter Glacier,
 *           2 Burning Sands, 3 Fire Peaks. A player with a castle in a kingdom not listed is left out.
 *           999 returns every player. When omitted, or 0, only players with no castle in kingdoms 1-3 are returned
 *         required: false
 *         schema:
 *           type: string
 *           example: "999"
 *       - name: stormyIslandsFilter
 *         in: query
 *         description: |
 *           Filter by a castle in the Storm Islands
 *           0: no castle there, 1: at least one castle there
 *         required: false
 *         schema:
 *           type: integer
 *           enum:
 *             - -1
 *             - 0
 *             - 1
 *     responses:
 *       '200':
 *         description: A list of players with pagination and filter details
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 duration:
 *                   type: string
 *                   description: Duration of the SQL query execution
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         description: The unique ID of the player
 *                       player_name:
 *                         type: string
 *                         description: The name of the player
 *                       alliance_name:
 *                         type: string
 *                         description: The name of the player's alliance (if applicable)
 *                       alliance_id:
 *                         type: string
 *                         description: The unique ID of the alliance (if applicable)
 *                       alliance_rank:
 *                         type: string
 *                         description: The rank ID of the player within the alliance (if applicable)
 *                       might_current:
 *                         type: integer
 *                         description: The current might of the player
 *                       might_all_time:
 *                         type: integer
 *                         description: The total might accumulated by the player
 *                       loot_current:
 *                         type: integer
 *                         description: The current loot of the player
 *                       loot_all_time:
 *                         type: integer
 *                         description: The total loot accumulated by the player
 *                       honor:
 *                         type: integer
 *                         description: The current honor of the player
 *                       max_honor:
 *                         type: integer
 *                         description: The maximum honor of the player
 *                       highest_fame:
 *                         type: integer
 *                         description: The highest fame (glory) achieved by the player
 *                       current_fame:
 *                         type: integer
 *                         description: The current fame (glory) of the player
 *                       remaining_relocation_time:
 *                         type: integer
 *                         description: The remaining relocation time in seconds
 *                       peace_disabled_at:
 *                         type: string
 *                         description: The date and time when the player's peace was disabled, in UTC
 *                       is_ruin:
 *                         type: boolean
 *                         description: Whether the game shows the player's castles as ruins
 *                       updated_at:
 *                         type: string
 *                         description: The last time the player's data was updated
 *                       level:
 *                         type: integer
 *                         description: The player's current level
 *                       legendary_level:
 *                         type: integer
 *                         description: The player's current legendary level
 *                       calculated_distance:
 *                         type: number
 *                         format: float
 *                         description: The distance from the player's main castle to the specified player name for distance
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: Error message describing what went wrong
 */
protectedRoutes.get('/players', routingInstance.getPlayers.bind(routingInstance));

/**
 * @swagger
 * /global-ranking/players:
 *   get:
 *     summary: Ranking of the players of every server
 *     description: |
 *       Lists the players of every enabled server in one ranking, 15 per page unless size says otherwise
 *       Only players who still hold a castle are listed. The data is copied from each server once an hour
 *       No gge-server header is needed: the server of each player is part of the answer
 *     tags:
 *       - Players
 *     parameters:
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number (default 1)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           example: 1
 *       - name: size
 *         in: query
 *         required: false
 *         description: Number of players per page, between 1 and 100 (default is 15). Out-of-range values fall back to the default
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *       - name: orderBy
 *         in: query
 *         required: false
 *         description: Column to sort by (default might_current). Ties are broken by server and player id
 *         schema:
 *           type: string
 *           enum: [might_current, might_all_time, loot_current, loot_all_time, current_fame, highest_fame, honor, level, player_name]
 *       - name: orderType
 *         in: query
 *         required: false
 *         description: Sort direction (default DESC)
 *         schema:
 *           type: string
 *           enum: [ASC, DESC]
 *       - name: game
 *         in: query
 *         required: false
 *         description: Restrict the ranking to one universe. ep includes the partner servers
 *         schema:
 *           type: string
 *           enum: [ep, e4k]
 *       - name: servers
 *         in: query
 *         required: false
 *         description: Comma-separated server names to restrict the ranking to. An unknown or disabled server is a 400
 *         schema:
 *           type: string
 *           example: "FR1,DE1"
 *       - name: playerName
 *         in: query
 *         required: false
 *         description: Case-insensitive part of the player name
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: minMight
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxMight
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minLoot
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxLoot
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minFame
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxFame
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minLevel
 *         in: query
 *         required: false
 *         description: Minimum level, optionally followed by a minimum legendary level (70/500)
 *         schema:
 *           type: string
 *       - name: maxLevel
 *         in: query
 *         required: false
 *         description: Maximum level, optionally followed by a maximum legendary level (70/500)
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: One page of the ranking
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         description: The player id, suffixed with the code of its server
 *                         example: "96560001"
 *                       player_name:
 *                         type: string
 *                       server:
 *                         type: string
 *                         description: The server the player plays on
 *                         example: "FR1"
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                       alliance_rank:
 *                         type: integer
 *                         nullable: true
 *                       level:
 *                         type: integer
 *                         nullable: true
 *                       legendary_level:
 *                         type: integer
 *                         nullable: true
 *                       might_current:
 *                         type: integer
 *                       might_all_time:
 *                         type: integer
 *                       loot_current:
 *                         type: integer
 *                       loot_all_time:
 *                         type: integer
 *                       current_fame:
 *                         type: integer
 *                       highest_fame:
 *                         type: integer
 *                       honor:
 *                         type: integer
 *                         nullable: true
 *                       max_honor:
 *                         type: integer
 *                         nullable: true
 *                       peace_disabled_at:
 *                         type: string
 *                         nullable: true
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/global-ranking/players', routingInstance.getGlobalRankingPlayers.bind(routingInstance));

/**
 * @swagger
 * /global-ranking/alliances:
 *   get:
 *     summary: Ranking of the alliances of every server
 *     description: |
 *       Lists the alliances of every enabled server in one ranking, 15 per page unless size says otherwise
 *       An alliance's figures are the sums over its members who still hold a castle. The data is copied from each server once an hour
 *       No gge-server header is needed: the server of each alliance is part of the answer
 *     tags:
 *       - Alliances
 *     parameters:
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number (default 1)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           example: 1
 *       - name: size
 *         in: query
 *         required: false
 *         description: Number of alliances per page, between 1 and 100 (default is 15). Out-of-range values fall back to the default
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 15
 *       - name: orderBy
 *         in: query
 *         required: false
 *         description: Column to sort by (default might_current). Ties are broken by server and alliance id
 *         schema:
 *           type: string
 *           enum: [might_current, might_all_time, loot_current, loot_all_time, current_fame, highest_fame, player_count, active_player_count, alliance_name]
 *       - name: orderType
 *         in: query
 *         required: false
 *         description: Sort direction (default DESC)
 *         schema:
 *           type: string
 *           enum: [ASC, DESC]
 *       - name: game
 *         in: query
 *         required: false
 *         description: Restrict the ranking to one universe. ep includes the partner servers
 *         schema:
 *           type: string
 *           enum: [ep, e4k]
 *       - name: servers
 *         in: query
 *         required: false
 *         description: Comma-separated server names to restrict the ranking to. An unknown or disabled server is a 400
 *         schema:
 *           type: string
 *           example: "FR1,DE1"
 *       - name: allianceName
 *         in: query
 *         required: false
 *         description: Case-insensitive part of the alliance name
 *         schema:
 *           type: string
 *           maxLength: 40
 *       - name: minMight
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxMight
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minLoot
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxLoot
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minFame
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: maxFame
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *       - name: minPlayerCount
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65
 *       - name: maxPlayerCount
 *         in: query
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 65
 *     responses:
 *       200:
 *         description: One page of the ranking
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       alliance_id:
 *                         type: string
 *                         description: The alliance id, suffixed with the code of its server
 *                         example: "1234001"
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                       server:
 *                         type: string
 *                         description: The server the alliance plays on
 *                         example: "FR1"
 *                       might_current:
 *                         type: integer
 *                       might_all_time:
 *                         type: integer
 *                       loot_current:
 *                         type: integer
 *                       loot_all_time:
 *                         type: integer
 *                       current_fame:
 *                         type: integer
 *                       highest_fame:
 *                         type: integer
 *                       player_count:
 *                         type: integer
 *                       active_player_count:
 *                         type: integer
 *                         description: Members who looted this week
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/global-ranking/alliances', routingInstance.getGlobalRankingAlliances.bind(routingInstance));

/**
 * @swagger
 * /players/search:
 *   get:
 *     summary: Suggest players whose name matches a partial search string
 *     description: |
 *       Returns up to 10 players of the requested server whose name contains the search string,
 *       prefix matches first and then by current might. Each suggestion carries the player id, so a
 *       search box resolves a pick without a second request. A `%` or `_` in the query matches itself
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: query
 *         in: query
 *         required: true
 *         description: Partial player name to search for, at least 2 characters and at most 40
 *         schema:
 *           type: string
 *       - name: fields
 *         in: query
 *         required: false
 *         description: "Comma-separated projection of each suggestion, all fields when omitted. Available: id, name, might_current, level, legendary_level, alliance_name"
 *         schema:
 *           type: string
 *           example: name
 *     responses:
 *       '200':
 *         description: The matching players, most powerful first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 suggestions:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         description: The player id, carrying the server code
 *                       name:
 *                         type: string
 *                         description: The player name
 *                       might_current:
 *                         type: integer
 *                         description: The current might points of the player
 *                       level:
 *                         type: integer
 *                         description: The level of the player
 *                       legendary_level:
 *                         type: integer
 *                         description: The legendary level of the player
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                         description: The alliance the player belongs to
 *       '400':
 *         description: Invalid or missing query parameter, or an unknown field
 *       '500':
 *         description: Internal server error
 */
protectedRoutes.get('/players/search', routingInstance.getPlayerSuggestions.bind(routingInstance));

/**
 * @openapi
 * /players:
 *   post:
 *     summary: Retrieve multiple players by their IDs
 *     description: |
 *       This endpoint allows you to retrieve detailed information for multiple players at once
 *       The request body must be an array of player IDs. Invalid or duplicate IDs are ignored after sanitization
 *       A maximum number of IDs per request is enforced
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: array
 *             description: An array of player IDs to fetch
 *             items:
 *               type: string
 *               description: Player ID
 *     responses:
 *       '200':
 *         description: A list of players corresponding to the requested IDs
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         description: The unique ID of the player
 *                       player_name:
 *                         type: string
 *                         description: The name of the player
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                         description: The unique ID of the alliance, if any
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                         description: The name of the player's alliance, if any
 *                       might_current:
 *                         type: integer
 *                         description: The current might of the player
 *                       might_all_time:
 *                         type: integer
 *                         description: The total might accumulated by the player
 *                       loot_current:
 *                         type: integer
 *                         description: The current loot of the player
 *                       loot_all_time:
 *                         type: integer
 *                         description: The total loot accumulated by the player
 *                       honor:
 *                         type: integer
 *                         description: The current honor of the player
 *                       max_honor:
 *                         type: integer
 *                         description: The maximum honor of the player
 *                       peace_disabled_at:
 *                         type: string
 *                         nullable: true
 *                         description: The date and time when peace was disabled, or null if not applicable
 *                       updated_at:
 *                         type: string
 *                         description: The last update timestamp for the player's data
 *                       level:
 *                         type: integer
 *                         description: The player's level
 *                       legendary_level:
 *                         type: integer
 *                         description: The player's legendary level
 *                       highest_fame:
 *                         type: integer
 *                         description: The highest fame achieved by the player
 *                       current_fame:
 *                         type: integer
 *                         description: The current fame (glory) of the player
 *       '400':
 *         description: Bad request due to invalid or missing player IDs
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: Error message describing what went wrong
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: Error message describing what went wrong
 */
protectedRoutes.post('/players', routingInstance.getPlayerBulkData.bind(routingInstance));

/**
 * @openapi
 * /players/{playerName}:
 *   get:
 *     summary: Retrieve detailed information about a specific player
 *     description: |
 *       This endpoint allows you to retrieve detailed information about a specific player using their player name
 *       If the player name is invalid or the player is not found, an appropriate error message is returned
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: playerName
 *         in: path
 *         description: The name of the player to retrieve information for
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: Successfully retrieved player information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 player_id:
 *                   type: string
 *                   description: The unique ID of the player, with the country code
 *                 player_name:
 *                   type: string
 *                   description: The name of the player
 *                 alliance_name:
 *                   type: string
 *                   description: The name of the player's alliance (if applicable)
 *                 alliance_id:
 *                   type: string
 *                   description: The unique ID of the alliance (if applicable), with the country code
 *                 might_current:
 *                   type: integer
 *                   description: The current might of the player
 *                 might_all_time:
 *                   type: integer
 *                   description: The total might accumulated by the player
 *                 loot_current:
 *                   type: integer
 *                   description: The current loot of the player
 *                 loot_all_time:
 *                   type: integer
 *                   description: The total loot accumulated by the player
 *                 honor:
 *                   type: integer
 *                   description: The current honor of the player
 *                 max_honor:
 *                   type: integer
 *                   description: The maximum honor of the player
 *                 peace_disabled_at:
 *                   type: string
 *                   description: The timestamp (or null) when the player's peace will be disabled (formatted as `yyyy-MM-dd HH:mm:ss`)
 *                 updated_at:
 *                   type: string
 *                   description: The last time the player's data was updated
 *                 level:
 *                   type: integer
 *                   description: The player's current level
 *                 legendary_level:
 *                   type: integer
 *                   description: The player's current legendary level
 *       '400':
 *         description: Invalid username format
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: "Invalid username"
 *       '404':
 *         description: Player not found in the database
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: "Player not found"
 *       '500':
 *         description: Internal server error, unable to process request
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: "An exception occurred"
 */
protectedRoutes.get('/players/:playerName', routingInstance.getPlayersByPlayerName.bind(routingInstance));

/**
 * @openapi
 * /statistics/alliance/{allianceId}:
 *   get:
 *     summary: Retrieve statistical data for an alliance
 *     description: |
 *       This endpoint retrieves statistical information for a specific alliance, including event history and points data for players within the alliance
 *       If the alliance ID is invalid, an error message is returned
 *     tags:
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *       - name: events
 *         in: query
 *         required: false
 *         style: form
 *         explode: false
 *         description: |
 *           Comma-separated list of event tables to return in `points`. Any name outside this list
 *           is rejected with a 400. When omitted, every event table is returned
 *         schema:
 *           type: array
 *           items:
 *             type: string
 *             enum:
 *               - player_event_berimond_invasion_history
 *               - player_event_berimond_kingdom_history
 *               - player_event_bloodcrow_history
 *               - player_event_nomad_history
 *               - player_event_samurai_history
 *               - player_event_war_realms_history
 *               - player_glory_history
 *               - player_loot_history
 *               - player_might_history
 *       - name: limit
 *         in: query
 *         required: false
 *         description: |
 *           Maximum number of point rows to return per event table, most recent first. When omitted,
 *           every row in the window is returned
 *         schema:
 *           type: integer
 *           minimum: 0
 *           example: 50
 *     responses:
 *       '200':
 *         description: Successfully retrieved alliance statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 diffs:
 *                   type: object
 *                   properties:
 *                     player_event_berimond_invasion_history:
 *                       type: number
 *                       description: The time needed to process player_event_berimond_invasion_history, in seconds
 *                     player_event_berimond_kingdom_history:
 *                       type: number
 *                       description: The time needed to process player_event_berimond_kingdom_history, in seconds
 *                     player_event_bloodcrow_history:
 *                       type: number
 *                       description: The time needed to process player_event_bloodcrow_history, in seconds
 *                     player_event_nomad_history:
 *                       type: number
 *                       description: The time needed to process player_event_nomad_history, in seconds
 *                     player_event_samurai_history:
 *                       type: number
 *                       description: The time needed to process player_event_samurai_history, in seconds
 *                     player_event_war_realms_history:
 *                       type: number
 *                       description: The time needed to process player_event_war_realms_history, in seconds
 *                     player_glory_history:
 *                       type: number
 *                       description: The time needed to process player_glory_history, in seconds
 *                     player_loot_history:
 *                       type: number
 *                       description: The time needed to process player_loot_history, in seconds
 *                     player_might_history:
 *                       type: number
 *                       description: The time needed to process player_might_history, in seconds
 *                 points:
 *                   type: object
 *                   properties:
 *                     player_event_berimond_invasion_history:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           player_id:
 *                             type: string
 *                             description: The ID of the player
 *                           date:
 *                             type: string
 *                             description: The date when the points were recorded
 *                           point:
 *                             type: integer
 *                             description: The point value recorded at the given time
 *                     player_event_bloodcrow_history:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           player_id:
 *                             type: string
 *                             description: The ID of the player
 *                           date:
 *                             type: string
 *                             description: The date when the points were recorded
 *                           point:
 *                             type: integer
 *                             description: The point value recorded at the given time
 *                     # (other event types will follow the same structure)
 *       '400':
 *         description: Invalid alliance ID format
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: "Invalid alliance id"
 *       '404':
 *         description: Alliance not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: "Alliance not found"
 *       '500':
 *         description: Internal server error, unable to process the request
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   description: "An exception occurred"
 */
publicRoutes.get(
  '/statistics/alliance/:allianceId',
  routingInstance.getStatisticsByAllianceId.bind(ApiRoutingController),
);

/**
 * @swagger
 * /statistics/alliance/{allianceId}/pulse:
 *   get:
 *     summary: Retrieve alliance might pulse statistics
 *     description: |
 *       This endpoint provides detailed might evolution statistics for a specific alliance
 *       It includes hourly might history, daily average might changes, intra-day variations,
 *       and top player gains and losses over 24 hours and 7 days
 *     tags:
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *     responses:
 *       '200':
 *         description: Successful response with alliance might pulse statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 might_per_hour:
 *                   type: array
 *                   description: Hourly alliance might snapshots
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                       point:
 *                         type: string
 *                         description: Total alliance might at this timestamp
 *                 daily_avg_might_change:
 *                   type: array
 *                   description: Daily average might change
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                       avg_diff:
 *                         type: number
 *                 might_intra_variation:
 *                   type: array
 *                   description: Average intra-day might variation
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                       avg_diff:
 *                         type: number
 *                 top_might_gain_24h:
 *                   type: array
 *                   description: Top player might gains over the last 24 hours
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       diff:
 *                         type: string
 *                       current:
 *                         type: string
 *                 top_might_gain_7d:
 *                   type: array
 *                   description: Top player might gains over the last 7 days
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       diff:
 *                         type: string
 *                       current:
 *                         type: string
 *                 top_might_loss_24h:
 *                   type: array
 *                   description: Top player might losses over the last 24 hours
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       diff:
 *                         type: string
 *                       current:
 *                         type: string
 *                 top_might_loss_7d:
 *                   type: array
 *                   description: Top player might losses over the last 7 days
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       diff:
 *                         type: string
 *                       current:
 *                         type: string
 *       '400':
 *         description: Bad request, invalid alliance ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid alliance id"
 *       '404':
 *         description: Alliance not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Alliance not found"
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "An error occurred during the request"
 */
publicRoutes.get(
  '/statistics/alliance/:allianceId/pulse',
  routingInstance.getPulsedStatisticsByAllianceId.bind(ApiRoutingController),
);

/**
 * @swagger
 * /statistics/ranking/player/{playerId}:
 *   get:
 *     summary: Retrieve ranking and progression statistics for a player
 *     description: |
 *       This endpoint retrieves detailed ranking and progression statistics for a specific player
 *       It includes might, fame, loot, honor, levels, rankings, and castle locations
 *     tags:
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       '200':
 *         description: Successful response with player ranking statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 player_id:
 *                   type: string
 *                 server:
 *                   type: string
 *                 might_current:
 *                   type: string
 *                   description: Current might value
 *                 might_all_time:
 *                   type: string
 *                   description: Highest might ever reached
 *                 current_fame:
 *                   type: string
 *                 highest_fame:
 *                   type: string
 *                 peace_disabled_at:
 *                   type: string
 *                   nullable: true
 *                   description: Date when peace protection was disabled
 *                 loot_current:
 *                   type: string
 *                 loot_all_time:
 *                   type: string
 *                 level:
 *                   type: integer
 *                 legendary_level:
 *                   type: integer
 *                 honor:
 *                   type: integer
 *                 max_honor:
 *                   type: integer
 *                 castles:
 *                   type: array
 *                   description: Player castles positions in Great Kingdom. Each castle is represented as an array of integers [x, y, castle ID]
 *                   items:
 *                     type: array
 *                     items:
 *                       type: integer
 *                     example: [100, 200, 4]
 *                 castles_realm:
 *                   type: array
 *                   description: Player castles in other kingdoms (Ice, Sand, Fire). Each castle is represented as an array of integers [kingdom ID, x, y, castle ID]
 *                   items:
 *                     type: array
 *                     items:
 *                       type: integer
 *                 server_rank:
 *                   type: string
 *                   description: Player rank on the player server, based on current might. 1 is the highest rank
 *                 global_rank:
 *                   type: string
 *                   description: Player rank globally across all servers, based on current might. 1 is the highest rank. Only supported ggetracker servers are counted
 *       '400':
 *         description: Bad request, invalid player ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid player id"
 *       '404':
 *         description: Player not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Player not found"
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "An error occurred during the request"
 */
publicRoutes.get(
  '/statistics/ranking/player/:playerId',
  routingInstance.getRankingByPlayerId.bind(ApiRoutingController),
);

/**
 * @swagger
 * /statistics/player/{playerId}:
 *   get:
 *     summary: Retrieve player event statistics
 *     description: |
 *       This endpoint retrieves event statistics for a specific player, including their name, alliance information, and points history
 *       The player ID must be a valid identifier, and if the player is not found, an error message is returned
 *
 *       Called without query parameters it returns every recorded point of every event table, which for
 *       an established player is tens of thousands of rows covering their whole history. A client that
 *       draws a few recent points per chart should narrow the response with `events`, `since`, `limit`
 *       and `dedup`, or read `/statistics/player/{playerId}/summary` first and fetch each series on demand
 *     tags:
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: events
 *         in: query
 *         required: false
 *         style: form
 *         explode: false
 *         description: |
 *           Comma-separated list of event tables to query and return in `points`. Any name outside this
 *           list is rejected with a 400. When omitted, every event table is queried
 *         schema:
 *           type: array
 *           items:
 *             type: string
 *             enum:
 *               - player_event_berimond_invasion_history
 *               - player_event_berimond_kingdom_history
 *               - player_event_bloodcrow_history
 *               - player_event_nomad_history
 *               - player_event_samurai_history
 *               - player_event_war_realms_history
 *               - player_glory_history
 *               - player_loot_history
 *               - player_might_history
 *       - name: since
 *         in: query
 *         required: false
 *         description: |
 *           How many days back to query, applied to every requested table. When omitted, the whole
 *           recorded history is returned
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 1825
 *           example: 30
 *       - name: limit
 *         in: query
 *         required: false
 *         description: |
 *           Maximum number of point rows to return per event table, keeping the most recent ones in
 *           chronological order. Applied after `dedup`. When omitted, every row in the window is returned
 *         schema:
 *           type: integer
 *           minimum: 0
 *           example: 200
 *       - name: dedup
 *         in: query
 *         required: false
 *         description: |
 *           Drops the rows that do not change a chart: for `player_might_history`, `player_loot_history`
 *           and `player_glory_history`, points equal to both of their neighbours; for the event tables, the
 *           occurrences the player sat out. Every played occurrence is kept whole and opens on a zero
 *           one hourly fill before its first sample, unless `since` may have cut its start
 *         schema:
 *           type: boolean
 *           example: true
 *     responses:
 *       '200':
 *         description: Successful response with player statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 diffs:
 *                   type: object
 *                   additionalProperties:
 *                     type: number
 *                   example:
 *                     player_event_berimond_invasion_history: 0.123
 *                     player_event_berimond_kingdom_history: 4.567
 *                 player_name:
 *                   type: string
 *                   example: "PlayerOne"
 *                 alliance_name:
 *                   type: string
 *                   example: "AllianceName"
 *                 alliance_id:
 *                   type: string
 *                   example: "1001"
 *                 points:
 *                   type: object
 *                   additionalProperties:
 *                     type: array
 *                     items:
 *                       type: object
 *                       properties:
 *                         player_id:
 *                           type: string
 *                           example: "123456789"
 *                         date:
 *                           type: string
 *                           example: "2025-06-01T16:00:00"
 *                         point:
 *                           type: integer
 *                           example: 1000
 *       '400':
 *         description: Bad request, invalid player ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid user id"
 *       '404':
 *         description: Player not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Player not found"
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "An error occurred during the request"
 */
publicRoutes.get('/statistics/player/:playerId', routingInstance.getStatisticsByPlayerId.bind(routingInstance));

/**
 * @swagger
 * /statistics/player/{playerId}/summary:
 *   get:
 *     summary: Retrieve a headline summary of a player's event statistics
 *     description: |
 *       This endpoint returns one aggregate per event table instead of the points themselves: how many
 *       rows exist, the window they cover, the latest value, the peak and when it was reached, and the
 *       same over the last seven days
 *     tags:
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: source
 *         in: query
 *         required: false
 *         description: Set by the website when the profile was opened from the most viewed list, so that the visit is not counted
 *         schema:
 *           type: string
 *           enum: [most-viewed]
 *     responses:
 *       '200':
 *         description: Successful response with the player summary
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 player_name:
 *                   type: string
 *                   example: "PlayerOne"
 *                 alliance_name:
 *                   type: string
 *                   nullable: true
 *                   example: "AllianceName"
 *                 alliance_id:
 *                   type: string
 *                   nullable: true
 *                   example: "1001"
 *                 popularity:
 *                   type: string
 *                   nullable: true
 *                   enum: [often, very_often]
 *                   description: How often this profile was opened on the website over the last 30 days. Null when it was not opened often
 *                   example: often
 *                 timezone_offset:
 *                   type: integer
 *                   nullable: true
 *                   example: 2
 *                 loot_reset:
 *                   type: object
 *                   nullable: true
 *                   description: When the weekly loot ranking resets, in the server's own timezone
 *                   properties:
 *                     timezone:
 *                       type: string
 *                       example: Europe/Paris
 *                     local_time:
 *                       type: string
 *                       description: Weekday and local time of the reset in that timezone
 *                       example: MON 00:00
 *                 glory_points_100:
 *                   type: array
 *                   description: Fame value at ranks 1, 10, 50 and 100 of the player's server
 *                   items:
 *                     type: object
 *                     properties:
 *                       top:
 *                         type: integer
 *                         example: 10
 *                       point:
 *                         type: integer
 *                         example: 125000
 *                 events:
 *                   type: object
 *                   description: One entry per event table, keyed by table name
 *                   additionalProperties:
 *                     type: object
 *                     properties:
 *                       row_count:
 *                         type: integer
 *                         example: 10405
 *                       row_count_7d:
 *                         type: integer
 *                         example: 177
 *                       first_date:
 *                         type: string
 *                         nullable: true
 *                         example: "2025-06-01T16:00:00.000Z"
 *                       last_date:
 *                         type: string
 *                         nullable: true
 *                         example: "2026-08-15T09:00:00.000Z"
 *                       last_point:
 *                         type: integer
 *                         nullable: true
 *                         example: 1000
 *                       max_point:
 *                         type: integer
 *                         nullable: true
 *                         example: 1500
 *                       max_point_date:
 *                         type: string
 *                         nullable: true
 *                         example: "2026-07-02T11:00:00.000Z"
 *                       max_point_7d:
 *                         type: integer
 *                         nullable: true
 *                         example: 1200
 *                       point_gain_7d:
 *                         type: integer
 *                         nullable: true
 *                         description: |
 *                           Points gained over the last seven days. Negative where the table resets on a
 *                           cycle, as the weekly loot ranking does. Null when the player has no rows in
 *                           that window
 *                         example: 340
 *       '400':
 *         description: Bad request, invalid player ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid user id"
 *       '404':
 *         description: Player not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Player not found"
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "An error occurred during the request"
 */
publicRoutes.get(
  '/statistics/player/:playerId/summary',
  routingInstance.getStatisticsSummaryByPlayerId.bind(routingInstance),
);

/**
 * @swagger
 * /statistics/player/{playerId}/{eventName}/occurrences:
 *   get:
 *     summary: Retrieve one entry per run of an event, with the score the player finished it on
 *     description: |
 *       This endpoint reports how an event has gone for a player across its whole history: one entry per
 *       run of the event, holding when it started, when it ended, and the score the player finished it on
 *     tags:
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: eventName
 *         in: path
 *         required: true
 *         description: The event table to group into runs
 *         schema:
 *           type: string
 *           enum:
 *             - player_event_berimond_invasion_history
 *             - player_event_berimond_kingdom_history
 *             - player_event_bloodcrow_history
 *             - player_event_nomad_history
 *             - player_event_samurai_history
 *             - player_event_war_realms_history
 *             - player_loot_history
 *     responses:
 *       '200':
 *         description: Successful response with one entry per run, oldest first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 event:
 *                   type: string
 *                   example: "player_event_nomad_history"
 *                 occurrences:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       started_at:
 *                         type: string
 *                         example: "2026-07-25T08:09:20.000Z"
 *                       ended_at:
 *                         type: string
 *                         example: "2026-07-28T07:09:06.000Z"
 *                       point:
 *                         type: integer
 *                         description: The score the player finished this run on, 0 if they did not take part
 *                         example: 1065656
 *       '400':
 *         description: Bad request, invalid player ID or event name
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid event name"
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "An error occurred during the request"
 */
publicRoutes.get(
  '/statistics/player/:playerId/:eventName/occurrences',
  routingInstance.getEventOccurrencesByPlayerId.bind(routingInstance),
);

/**
 * @swagger
 * /statistics/player/{playerId}/{eventName}/{duration}:
 *   get:
 *     summary: Retrieve event statistics for a specific player in a specific event, with a specified duration
 *     description: |
 *       This endpoint retrieves event statistics for a specific player, including their name, alliance information, and points history
 *       The player ID must be a valid identifier, and if the player is not found, an error message is returned
 *       The event name must be one of the predefined events, and the duration must be a valid integer within the specified range
 *     tags:
 *       - Statistics
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: eventName
 *         in: path
 *         description: The name of the event for which statistics are being requested
 *         required: true
 *         schema:
 *           type: string
 *           enum:
 *             - player_event_berimond_invasion_history
 *             - player_event_berimond_kingdom_history
 *             - player_event_bloodcrow_history
 *             - player_event_nomad_history
 *             - player_event_samurai_history
 *             - player_event_war_realms_history
 *             - player_glory_history
 *             - player_loot_history
 *             - player_might_history
 *           example: "player_event_berimond_invasion_history"
 *       - name: duration
 *         in: path
 *         description: The duration for which the statistics are being requested, in days, between 0 and 365 days
 *         required: true
 *         schema:
 *           type: integer
 *           example: 30
 *     responses:
 *       '200':
 *         description: Successful response with player statistics
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 diffs:
 *                   type: object
 *                   additionalProperties:
 *                     type: number
 *                   example:
 *                     player_event_berimond_invasion_history: 0.123
 *                     player_event_berimond_kingdom_history: 4.567
 *                 player_name:
 *                   type: string
 *                   example: "PlayerOne"
 *                 alliance_name:
 *                   type: string
 *                   example: "AllianceName"
 *                 alliance_id:
 *                   type: string
 *                   example: "1001"
 *                 points:
 *                   type: object
 *                   additionalProperties:
 *                     type: array
 *                     items:
 *                       type: object
 *                       properties:
 *                         player_id:
 *                           type: string
 *                           example: "123456789"
 *                         date:
 *                           type: string
 *                           example: "2025-06-01T16:00:00"
 *                         point:
 *                           type: integer
 *                           example: 1000
 *       '400':
 *         description: Bad request, invalid player ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid user id"
 *       '404':
 *         description: Player not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Player not found"
 *       '500':
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "An error occurred during the request"
 */
publicRoutes.get(
  '/statistics/player/:playerId/:eventName/:duration',
  routingInstance.getStatisticsByPlayerIdAndEventNameAndDuration.bind(ApiRoutingController),
);

/**
 * @swagger
 * /live-ranking/outer-realms:
 *   get:
 *     summary: Retrieve the live Outer Realms event ranking
 *     description: |
 *       Returns the current live ranking for the Outer Realms event
 *       Results include score and rank differences compared to the previous fetch snapshot
 *       Every filter runs on the ranking already held in memory, so filters and sorts cost no database query
 *       Returns 403 if the event is not currently active in-game
 *     tags:
 *       - Live Ranking
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number for pagination (default 1)
 *         schema:
 *           type: integer
 *           example: 1
 *       - name: size
 *         in: query
 *         required: false
 *         description: Players per page (default 10)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *       - $ref: '#/components/parameters/OuterRealmsPlayerName'
 *       - $ref: '#/components/parameters/OuterRealmsServer'
 *       - $ref: '#/components/parameters/OuterRealmsMinLevel'
 *       - $ref: '#/components/parameters/OuterRealmsMaxLevel'
 *       - $ref: '#/components/parameters/OuterRealmsMinMight'
 *       - $ref: '#/components/parameters/OuterRealmsMaxMight'
 *       - $ref: '#/components/parameters/OuterRealmsMinScore'
 *       - $ref: '#/components/parameters/OuterRealmsMaxScore'
 *       - $ref: '#/components/parameters/OuterRealmsMinRank'
 *       - $ref: '#/components/parameters/OuterRealmsMaxRank'
 *       - $ref: '#/components/parameters/OuterRealmsActive'
 *       - $ref: '#/components/parameters/OuterRealmsMovement'
 *       - $ref: '#/components/parameters/OuterRealmsNear'
 *       - $ref: '#/components/parameters/OuterRealmsRadius'
 *       - $ref: '#/components/parameters/OuterRealmsOrderBy'
 *       - $ref: '#/components/parameters/OuterRealmsOrderDir'
 *     responses:
 *       200:
 *         description: Live outer realms ranking with pagination
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: integer
 *                         example: 123456789
 *                       player_name:
 *                         type: string
 *                         example: "PlayerName"
 *                       server:
 *                         type: string
 *                         example: "DE1"
 *                       score:
 *                         type: integer
 *                         example: 85000
 *                       rank:
 *                         type: integer
 *                         example: 1
 *                       level:
 *                         type: integer
 *                         example: 70
 *                       legendary_level:
 *                         type: integer
 *                         example: 5
 *                       might:
 *                         type: integer
 *                         example: 10000000
 *                       rank_diff:
 *                         type: integer
 *                         description: Rank improvement compared to the previous snapshot (positive = improved)
 *                         example: 2
 *                       score_diff:
 *                         type: integer
 *                         description: Score gained since the previous snapshot
 *                         example: 1500
 *                       castle_position:
 *                         type: array
 *                         items:
 *                           type: integer
 *                         minItems: 2
 *                         maxItems: 2
 *                         example: [120, 340]
 *                       distance:
 *                         type: number
 *                         description: Distance from the near coordinates, only present when near is sent
 *                         example: 12.4
 *                 current_event:
 *                   type: string
 *                   nullable: true
 *                   description: Identifier of the currently active Outer Realms event
 *                   example: "collector"
 *                 event_rules:
 *                   type: object
 *                   nullable: true
 *                   description: Rules of the running event, when it is known
 *                   properties:
 *                     peace_duration_minutes:
 *                       type: integer
 *                       example: 120
 *                     daily_ranking:
 *                       type: boolean
 *                       example: true
 *                 collected_at:
 *                   type: string
 *                   format: date-time
 *                   description: When the ranking shown was read
 *                 previous_collected_at:
 *                   type: string
 *                   format: date-time
 *                   description: The previous reading, which score_diff and rank_diff compare against
 *                 servers:
 *                   type: array
 *                   description: Every server with a player in the ranking
 *                   items:
 *                     type: string
 *                   example: ["DE1", "FR1"]
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         description: Event is not currently active
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "The event is not active"
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/live-ranking/outer-realms', routingInstance.getLiveOuterRealmsRanking.bind(routingInstance));

/**
 * @swagger
 * /live-ranking/outer-realms/export:
 *   get:
 *     summary: Export the whole live Outer Realms ranking
 *     description: |
 *       Returns every player of the current reading in one response, with the same filters and sorts as
 *       /live-ranking/outer-realms. The ETag only changes when a new reading lands (about every few minutes),
 *       so polling with If-None-Match costs a 304 in between
 *       Without format, the Accept header picks the format (application/x-ndjson, text/csv), JSON otherwise
 *       Returns 403 if the event is not currently active in-game
 *     tags:
 *       - Live Ranking
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *       - name: format
 *         in: query
 *         required: false
 *         description: Output format (default json)
 *         schema:
 *           type: string
 *           enum: [json, ndjson, csv]
 *       - $ref: '#/components/parameters/OuterRealmsPlayerName'
 *       - $ref: '#/components/parameters/OuterRealmsServer'
 *       - $ref: '#/components/parameters/OuterRealmsMinLevel'
 *       - $ref: '#/components/parameters/OuterRealmsMaxLevel'
 *       - $ref: '#/components/parameters/OuterRealmsMinMight'
 *       - $ref: '#/components/parameters/OuterRealmsMaxMight'
 *       - $ref: '#/components/parameters/OuterRealmsMinScore'
 *       - $ref: '#/components/parameters/OuterRealmsMaxScore'
 *       - $ref: '#/components/parameters/OuterRealmsMinRank'
 *       - $ref: '#/components/parameters/OuterRealmsMaxRank'
 *       - $ref: '#/components/parameters/OuterRealmsActive'
 *       - $ref: '#/components/parameters/OuterRealmsMovement'
 *       - $ref: '#/components/parameters/OuterRealmsNear'
 *       - $ref: '#/components/parameters/OuterRealmsRadius'
 *       - $ref: '#/components/parameters/OuterRealmsOrderBy'
 *       - $ref: '#/components/parameters/OuterRealmsOrderDir'
 *     responses:
 *       200:
 *         description: Every matching player. ndjson streams one player object per line, csv carries a header row
 *         headers:
 *           X-Item-Count:
 *             description: Number of players in the body
 *             schema:
 *               type: integer
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 current_event:
 *                   type: string
 *                   nullable: true
 *                   example: "might"
 *                 event_rules:
 *                   type: object
 *                   nullable: true
 *                   properties:
 *                     peace_duration_minutes:
 *                       type: integer
 *                     daily_ranking:
 *                       type: boolean
 *                 collected_at:
 *                   type: string
 *                   format: date-time
 *                 previous_collected_at:
 *                   type: string
 *                   format: date-time
 *                 servers:
 *                   type: array
 *                   items:
 *                     type: string
 *                 count:
 *                   type: integer
 *                   example: 14973
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: integer
 *                       player_name:
 *                         type: string
 *                       server:
 *                         type: string
 *                       score:
 *                         type: integer
 *                       rank:
 *                         type: integer
 *                       level:
 *                         type: integer
 *                       legendary_level:
 *                         type: integer
 *                       might:
 *                         type: integer
 *                       rank_diff:
 *                         type: integer
 *                       score_diff:
 *                         type: integer
 *                       castle_position:
 *                         type: array
 *                         items:
 *                           type: integer
 *                       distance:
 *                         type: number
 *           application/x-ndjson:
 *             schema:
 *               type: string
 *           text/csv:
 *             schema:
 *               type: string
 *       304:
 *         description: Not modified since the reading named by the ETag
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       403:
 *         description: Event is not currently active
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "The event is not active"
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/live-ranking/outer-realms/export', routingInstance.getLiveOuterRealmsExport.bind(routingInstance));

/**
 * @swagger
 * /live-ranking/outer-realms/player/{playerId}:
 *   get:
 *     summary: Retrieve live Outer Realms ranking history for a specific player
 *     description: |
 *       Returns the full ranking history for a given player during the current Outer Realms event,
 *       ordered by fetch date descending
 *     tags:
 *       - Live Ranking
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       200:
 *         description: Player's Outer Realms ranking history
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 player:
 *                   type: object
 *                   nullable: true
 *                   properties:
 *                     player_id:
 *                       type: integer
 *                       example: 123456789
 *                     player_name:
 *                       type: string
 *                       example: "PlayerName"
 *                     server:
 *                       type: string
 *                       example: "DE1"
 *                     castle_position:
 *                       type: array
 *                       items:
 *                         type: integer
 *                       minItems: 2
 *                       maxItems: 2
 *                       example: [120, 340]
 *                     data:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           timestamp:
 *                             type: string
 *                             example: "2025-01-01T16:00:00.000Z"
 *                           might:
 *                             type: integer
 *                             example: 10000000
 *                           level:
 *                             type: integer
 *                             example: 70
 *                           legendary_level:
 *                             type: integer
 *                             example: 5
 *                           score:
 *                             type: integer
 *                             example: 85000
 *                           rank:
 *                             type: integer
 *                             example: 1
 *                 current_event:
 *                   type: string
 *                   nullable: true
 *                   description: Internal identifier of the currently active Outer Realms event
 *                   example: "3"
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       404:
 *         description: Player not found in current Outer Realms event
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 player:
 *                   type: object
 *                   nullable: true
 *                   example: null
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get(
  '/live-ranking/outer-realms/player/:playerId',
  routingInstance.getLiveOuterRealmsRankingSpecificPlayer.bind(routingInstance),
);

/**
 * @swagger
 * /woa/events:
 *   get:
 *     summary: Retrieve list of Wheel of Affluence events
 *     description: |
 *       Returns a paginated list of all Wheel of Unimaginable Affluence (WOA) events,
 *       including participant count, total tickets spent, the scores of the 1st and 10th players
 *       and how many players reached the last prize floor. `stats` describes every event of the
 *       server, not only the page: the prize floors and the quartiles of the 10th player's score.
 *     tags:
 *       - Wheel of Affluence
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number for pagination (default 1)
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       200:
 *         description: Paginated list of WOA events
 *         headers:
 *           ETag:
 *             description: Send back as If-None-Match to skip an unchanged page
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       date:
 *                         type: string
 *                         example: "2026-01-01T00:00:00.000Z"
 *                       participants:
 *                         type: integer
 *                         example: 1500
 *                       total_tickets:
 *                         type: integer
 *                         example: 25000
 *                       top1_score:
 *                         type: integer
 *                         description: Tickets spent by the 1st player
 *                         example: 1250
 *                       top10_score:
 *                         type: integer
 *                         description: Tickets spent by the 10th player, the lowest score that won a top 10 prize
 *                         example: 290
 *                       top_floor_players:
 *                         type: integer
 *                         description: Players who reached the last prize floor
 *                         example: 4
 *                 stats:
 *                   type: object
 *                   properties:
 *                     prize_floors:
 *                       type: array
 *                       description: Tickets a player must spend to reach prize level 2, 3, and so on
 *                       items:
 *                         type: integer
 *                       example: [10, 30, 60, 100, 150, 210, 290, 390]
 *                     top10_score_quartiles:
 *                       type: array
 *                       nullable: true
 *                       description: First quartile, median and third quartile of top10_score across every event of the server
 *                       items:
 *                         type: integer
 *                       example: [62, 170, 257]
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       304:
 *         description: The If-None-Match ETag still matches, so this page has not changed
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/woa/events', routingInstance.getWoaEventList.bind(routingInstance));

/**
 * @swagger
 * /woa/events/date/{date}:
 *   get:
 *     summary: Retrieve WOA event data for a specific date
 *     description: |
 *       Returns the Wheel of Affluence (WOA) leaderboard for a specific event date on the selected server
 *     tags:
 *       - Wheel of Affluence
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: date
 *         in: path
 *         required: true
 *         description: Event date in ISO 8601 format (YYYY-MM-DDTHH:mm:ss.000Z)
 *         schema:
 *           type: string
 *           example: "2025-06-01T00:00:00.000Z"
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number for pagination (default 1)
 *         schema:
 *           type: integer
 *           example: 1
 *       - name: player_name
 *         in: query
 *         required: false
 *         description: Filter by exact player name (case-insensitive). Mutually exclusive with alliance_name
 *         schema:
 *           type: string
 *           maxLength: 50
 *           example: "PlayerName"
 *       - name: alliance_name
 *         in: query
 *         required: false
 *         description: Filter by exact alliance name (case-insensitive). Mutually exclusive with player_name
 *         schema:
 *           type: string
 *           maxLength: 50
 *           example: "AllianceName"
 *     responses:
 *       200:
 *         description: WOA event leaderboard for the given date
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         nullable: true
 *                         example: "123456789"
 *                       player_name:
 *                         type: string
 *                         example: "PlayerName"
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                         example: "123456789"
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                         example: "AllianceName"
 *                       alliance_rank:
 *                         type: integer
 *                         nullable: true
 *                         example: 3
 *                       player_current_might:
 *                         type: integer
 *                         example: 10000000
 *                       player_all_time_might:
 *                         type: integer
 *                         example: 15000000
 *                       player_level:
 *                         type: integer
 *                         example: 70
 *                       player_legendary_level:
 *                         type: integer
 *                         example: 950
 *                       point:
 *                         type: integer
 *                         description: Tickets scored in this event
 *                         example: 100
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/woa/events/date/:date', routingInstance.getWoaEventDataByEvent.bind(routingInstance));

/**
 * @swagger
 * /woa/events/id/{id}:
 *   get:
 *     summary: Retrieve WOA event data by event ID
 *     description: |
 *       Returns the Wheel of Affluence (WOA) leaderboard for the event identified by its
 *       internal opaque ID (as returned by the /woa/events list endpoint)
 *     tags:
 *       - Wheel of Affluence
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: id
 *         in: path
 *         required: true
 *         description: Internal event ID returned by the /woa/events list
 *         schema:
 *           type: string
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number for pagination (default 1)
 *         schema:
 *           type: integer
 *           example: 1
 *       - name: player_name
 *         in: query
 *         required: false
 *         description: Filter by exact player name (case-insensitive). Mutually exclusive with alliance_name
 *         schema:
 *           type: string
 *           maxLength: 50
 *           example: "PlayerName"
 *       - name: alliance_name
 *         in: query
 *         required: false
 *         description: Filter by exact alliance name (case-insensitive). Mutually exclusive with player_name
 *         schema:
 *           type: string
 *           maxLength: 50
 *           example: "AllianceName"
 *     responses:
 *       200:
 *         description: WOA event leaderboard for the given event ID
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         nullable: true
 *                         example: "123456789"
 *                       player_name:
 *                         type: string
 *                         example: "PlayerName"
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                         example: "123456789"
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                         example: "AllianceName"
 *                       alliance_rank:
 *                         type: integer
 *                         nullable: true
 *                         example: 3
 *                       player_current_might:
 *                         type: integer
 *                         example: 10000000
 *                       player_all_time_might:
 *                         type: integer
 *                         example: 15000000
 *                       player_level:
 *                         type: integer
 *                         example: 70
 *                       player_legendary_level:
 *                         type: integer
 *                         example: 950
 *                       point:
 *                         type: integer
 *                         description: Tickets scored in this event
 *                         example: 100
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/woa/events/id/:id', routingInstance.getWoaEventDataById.bind(routingInstance));

/**
 * @swagger
 * /woa/events/player/{playerId}:
 *   get:
 *     summary: Retrieve WOA event history for a specific player
 *     description: |
 *       Returns the last 100 Wheel of Affluence (WOA) event entries for the given player,
 *       including their rank within each event's snapshot, plus exact lifetime aggregates
 *       and the tracking coverage window those aggregates are computed over
 *     tags:
 *       - Wheel of Affluence
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       200:
 *         description: Player's WOA event history, lifetime aggregates and tracking coverage
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                         description: Event id, as taken by /woa/events/id/{id}
 *                         example: "6WhcV1tQCwRN8ZgoO7"
 *                       point:
 *                         type: integer
 *                         description: Tickets scored in the event
 *                         example: 100
 *                       date:
 *                         type: string
 *                         example: "2025-06-01T00:00:00.000Z"
 *                       rank:
 *                         type: integer
 *                         example: 42
 *                       participants:
 *                         type: integer
 *                         description: Players who scored in the event
 *                         example: 318
 *                 player:
 *                   type: object
 *                   description: |
 *                     aggregates over the player's whole stored history
 *                   properties:
 *                     total_points:
 *                       type: integer
 *                       description: Tickets the player has spent across their stored history
 *                       example: 12345
 *                     events_count:
 *                       type: integer
 *                       description: Number of events the player scored in
 *                       example: 137
 *                     first_event:
 *                       type: string
 *                       nullable: true
 *                       description: The player's first tracked event entry, or null if they have none
 *                       example: "2026-05-02T07:58:03.000Z"
 *                     best_point:
 *                       type: integer
 *                       description: The player's highest single-event score
 *                       example: 412
 *                     best_point_date:
 *                       type: string
 *                       nullable: true
 *                       description: When the highest single-event score was recorded, or null if none
 *                       example: "2026-07-14T07:58:03.000Z"
 *                     best_rank:
 *                       type: integer
 *                       nullable: true
 *                       description: The player's best rank in any tracked event (1 is best), or null if none
 *                       example: 3
 *                     best_rank_date:
 *                       type: string
 *                       nullable: true
 *                       description: When the best rank was achieved, or null if none
 *                       example: "2026-08-22T19:58:03.000Z"
 *                 coverage:
 *                   type: object
 *                   description: The window on this server that the player aggregates above actually cover
 *                   properties:
 *                     first_tracked_event:
 *                       type: string
 *                       nullable: true
 *                       description: |
 *                         Earliest event tracked on this server, i.e. when WOA collection started
 *                         for it, not when the in-game event first existed. Null when the server
 *                         has no WOA data
 *                       example: "2026-05-02T07:58:03.000Z"
 *                     tracked_events_count:
 *                       type: integer
 *                       description: Distinct events tracked on this server
 *                       example: 226
 *                     tracked_events_since_player:
 *                       type: integer
 *                       description: |
 *                         Distinct events tracked at or after the player's first entry, the honest
 *                         denominator for a participation ratio. 0 when the player has no history
 *                       example: 226
 *                     recent_events:
 *                       type: array
 *                       description: |
 *                         The last 60 events tracked on this server, newest first. One missing from
 *                         `events` is an event the player scored no point in
 *                       items:
 *                         type: object
 *                         properties:
 *                           id:
 *                             type: string
 *                             example: "6WhcV1tQCwRN8ZgoO7"
 *                           date:
 *                             type: string
 *                             example: "2026-12-27T07:58:15.000Z"
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/woa/events/player/:playerId', routingInstance.getWoaEventsByPlayerId.bind(routingInstance));

/**
 * @swagger
 * /aquamarine/player/{playerId}:
 *   get:
 *     summary: Retrieve full aquamarine metric history for a specific player
 *     description: |
 *       Returns all stored aquamarine metric snapshots for a player, grouped by collection date
 *       (newest first). Each snapshot contains all metric_id/value pairs recorded at that timestamp.
 *       metric_id 100 is always cargo points (AMT); other IDs correspond to in-game PST entries.
 *     tags:
 *       - Aquamarine
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       200:
 *         description: Player metric snapshots grouped by collection date
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 player_id:
 *                   type: string
 *                   example: "12345678"
 *                 snapshots:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       collected_at:
 *                         type: string
 *                         example: "2026-01-01T10:00:00.000Z"
 *                       metrics:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             metric_id:
 *                               type: integer
 *                               example: 100
 *                             value:
 *                               type: number
 *                               example: 4200
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/aquamarine/player/:playerId', routingInstance.getAquamarinePointsByPlayerId.bind(routingInstance));

/**
 * @swagger
 * /aquamarine:
 *   get:
 *     summary: Aquamarine leaderboard
 *     description: |
 *       Returns a paginated list of players with their latest aquamarine metric values
 *       including cargo points and other PST metrics
 *     tags:
 *       - Aquamarine
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number for pagination (default 1)
 *         schema:
 *           type: integer
 *         example: 1
 *       - name: order_by
 *         in: query
 *         required: false
 *         description: |
 *           Column to sort by. Use a numeric metric_id (e.g. `100` for cargo points)
 *           or the string `collected_at` to sort by last collection date. Defaults to `100`.
 *         schema:
 *           type: string
 *           example: "100"
 *       - name: order_dir
 *         in: query
 *         required: false
 *         description: Sort direction. Defaults to DESC.
 *         schema:
 *           type: string
 *           enum: [ASC, DESC]
 *           example: "DESC"
 *     responses:
 *       200:
 *         description: Paginated leaderboard with latest metric values per player
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                         example: "12345678"
 *                       player_name:
 *                         type: string
 *                         example: "PlayerName"
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                         example: "9999"
 *                       player_current_might:
 *                         type: integer
 *                         example: 250000
 *                       metrics:
 *                         type: object
 *                         additionalProperties:
 *                           type: number
 *                         description: Map of metric_id to latest value
 *                         example: { "100": 4200, "5": 300 }
 *                       last_collected_at:
 *                         type: string
 *                         example: "2026-01-01T10:00:00.000Z"
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/aquamarine', routingInstance.getAquamarinePointsData.bind(routingInstance));

/**
 * @openapi
 * /stormy-isles:
 *   get:
 *     summary: Stormy Isles leaderboard
 *     description: |
 *       Returns a paginated leaderboard of the players taking part in the Stormy Isles event, with
 *       their latest aquamarine metric values and their alliance aggregates.
 *       Rows can be narrowed on the player (name, might, level), on their alliance (name, total
 *       might, member count) and on any aquamarine metric through the
 *       `min_metric_<id>` / `max_metric_<id>` bounds
 *     tags:
 *       - Stormy Isles
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: page
 *         in: query
 *         required: false
 *         description: Page number for pagination (default 1)
 *         schema:
 *           type: integer
 *           default: 1
 *       - name: size
 *         in: query
 *         required: false
 *         description: Number of results per page (default 15, must stay below 9999)
 *         schema:
 *           type: integer
 *           default: 15
 *       - name: order_by
 *         in: query
 *         required: false
 *         description: |
 *           Column to sort by: an aquamarine metric id (`15`, `16`, `17`, `18`, `19`, `20`, `100`)
 *           or one of `player_name`, `level`, `might_current`, `might_all_time`, `alliance_name`,
 *           `alliance_might`, `alliance_player_count`. Anything else falls back to `100`
 *         schema:
 *           type: string
 *           default: "100"
 *       - name: order_dir
 *         in: query
 *         required: false
 *         description: Sort direction (default DESC)
 *         schema:
 *           type: string
 *           enum: [ASC, DESC]
 *           default: DESC
 *       - name: player_name
 *         in: query
 *         required: false
 *         description: Only players whose name contains this text
 *         schema:
 *           type: string
 *       - name: alliance_name
 *         in: query
 *         required: false
 *         description: Only players whose alliance name contains this text
 *         schema:
 *           type: string
 *       - name: alliance_filter
 *         in: query
 *         required: false
 *         description: "`1` only players in an alliance, `0` only players without one"
 *         schema:
 *           type: integer
 *           enum: [0, 1]
 *       - name: min_might
 *         in: query
 *         required: false
 *         description: Lower bound on the current might of the player
 *         schema:
 *           type: integer
 *       - name: max_might
 *         in: query
 *         required: false
 *         description: Upper bound on the current might of the player
 *         schema:
 *           type: integer
 *       - name: min_level
 *         in: query
 *         required: false
 *         description: Lower bound on the level of the player, legendary levels included
 *         schema:
 *           type: integer
 *       - name: max_level
 *         in: query
 *         required: false
 *         description: Upper bound on the level of the player, legendary levels included
 *         schema:
 *           type: integer
 *       - name: min_alliance_might
 *         in: query
 *         required: false
 *         description: Lower bound on the summed might of the player's alliance
 *         schema:
 *           type: integer
 *       - name: max_alliance_might
 *         in: query
 *         required: false
 *         description: Upper bound on the summed might of the player's alliance
 *         schema:
 *           type: integer
 *       - name: min_alliance_players
 *         in: query
 *         required: false
 *         description: Lower bound on the member count of the player's alliance
 *         schema:
 *           type: integer
 *       - name: max_alliance_players
 *         in: query
 *         required: false
 *         description: Upper bound on the member count of the player's alliance
 *         schema:
 *           type: integer
 *       - name: min_metric_15
 *         in: query
 *         required: false
 *         description: Lower bound on the aquamarine metric 15
 *         schema:
 *           type: integer
 *       - name: max_metric_15
 *         in: query
 *         required: false
 *         description: Upper bound on the aquamarine metric 15
 *         schema:
 *           type: integer
 *       - name: min_metric_16
 *         in: query
 *         required: false
 *         description: Lower bound on the aquamarine metric 16
 *         schema:
 *           type: integer
 *       - name: max_metric_16
 *         in: query
 *         required: false
 *         description: Upper bound on the aquamarine metric 16
 *         schema:
 *           type: integer
 *       - name: min_metric_17
 *         in: query
 *         required: false
 *         description: Lower bound on the aquamarine metric 17
 *         schema:
 *           type: integer
 *       - name: max_metric_17
 *         in: query
 *         required: false
 *         description: Upper bound on the aquamarine metric 17
 *         schema:
 *           type: integer
 *       - name: min_metric_18
 *         in: query
 *         required: false
 *         description: Lower bound on the aquamarine metric 18
 *         schema:
 *           type: integer
 *       - name: max_metric_18
 *         in: query
 *         required: false
 *         description: Upper bound on the aquamarine metric 18
 *         schema:
 *           type: integer
 *       - name: min_metric_19
 *         in: query
 *         required: false
 *         description: Lower bound on the aquamarine metric 19
 *         schema:
 *           type: integer
 *       - name: max_metric_19
 *         in: query
 *         required: false
 *         description: Upper bound on the aquamarine metric 19
 *         schema:
 *           type: integer
 *       - name: min_metric_20
 *         in: query
 *         required: false
 *         description: Lower bound on the aquamarine metric 20
 *         schema:
 *           type: integer
 *       - name: max_metric_20
 *         in: query
 *         required: false
 *         description: Upper bound on the aquamarine metric 20
 *         schema:
 *           type: integer
 *       - name: min_metric_100
 *         in: query
 *         required: false
 *         description: Lower bound on the aquamarine cargo points (metric 100)
 *         schema:
 *           type: integer
 *       - name: max_metric_100
 *         in: query
 *         required: false
 *         description: Upper bound on the aquamarine cargo points (metric 100)
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Paginated leaderboard with the latest metric values per player
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       rank:
 *                         type: integer
 *                         example: 1
 *                       player_id:
 *                         type: string
 *                         example: "12345678"
 *                       player_name:
 *                         type: string
 *                         nullable: true
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                       alliance_name:
 *                         type: string
 *                         nullable: true
 *                       might_current:
 *                         type: integer
 *                       might_all_time:
 *                         type: integer
 *                       level:
 *                         type: integer
 *                       legendary_level:
 *                         type: integer
 *                       alliance_might:
 *                         type: integer
 *                         description: Summed might of every member of the player's alliance
 *                       alliance_player_count:
 *                         type: integer
 *                         description: Number of members in the player's alliance
 *                       metrics:
 *                         type: object
 *                         additionalProperties:
 *                           type: number
 *                         description: Map of metric_id to latest value
 *                         example: { "100": 4200, "15": 300 }
 *                       collected_at:
 *                         type: string
 *                         nullable: true
 *                         example: "2026-01-01T10:00:00.000Z"
 *                 snapshot_date:
 *                   type: string
 *                   nullable: true
 *                   description: Date of the metric snapshot the leaderboard is built from
 *                 pagination:
 *                   $ref: '#/components/schemas/Pagination'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/stormy-isles', routingInstance.getStormyIslesLeaderboard.bind(routingInstance));

/**
 * @swagger
 * /dungeons/player/{playerId}:
 *   get:
 *     summary: Retrieve dungeon attack history for a specific player
 *     description: |
 *       Returns a list of dungeons attacked by a specific player within a given number of days
 *     tags:
 *       - Dungeons
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: lastDays
 *         in: query
 *         required: false
 *         description: Number of past days to retrieve dungeon attack records for (1–365, default 30)
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 365
 *           example: 30
 *     responses:
 *       200:
 *         description: List of dungeons attacked by the player
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 dungeons:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       kid:
 *                         type: integer
 *                         description: Kingdom ID of the dungeon
 *                         example: 2
 *                       position_x:
 *                         type: integer
 *                         example: 120
 *                       position_y:
 *                         type: integer
 *                         example: 340
 *                       attacked_at:
 *                         type: string
 *                         example: "2026-01-01T16:00:00.000Z"
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/dungeons/player/:playerId', routingInstance.getDungeonsByPlayerId.bind(routingInstance));

/**
 * @swagger
 * /offers:
 *   get:
 *     summary: Retrieve the current cash offers catalog
 *     description: >
 *       Returns the cash offers the official Goodgame Empire store would show to a player of the given
 *       keep level and legendary level. The catalog is read from the store at most every 30 minutes, and
 *       prices outside EUR come from tiers learned once a day; the X-Offers-* headers say when. Send the ETag
 *       back as If-None-Match to be answered 304 while the catalog and its prices have not changed.
 *       Prices are in cents, in the currencyCode of each offer: ruby packs keep their store currency whatever
 *       the currency asked for. approximatePrice marks an estimate, and priceUnknown an offer whose price is
 *       only a placeholder and must not be shown
 *     tags:
 *       - Offers
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: query
 *         name: locale
 *         required: false
 *         description: The locale the offers are translated in. Defaults to 'en'
 *         example: "en"
 *         schema:
 *           type: string
 *       - in: query
 *         name: currency
 *         required: false
 *         description: The currency the offers are priced in. Defaults to 'EUR'
 *         example: "EUR"
 *         schema:
 *           type: string
 *           enum: [EUR, USD, GBP, BRL, TRY, PLN, CZK, HUF, RON, SEK, AUD, JPY, KRW, INR, SAR, AED, TWD]
 *       - in: query
 *         name: level
 *         required: false
 *         description: The level of the player the offers are computed for (1-70). Defaults to 70
 *         example: 70
 *         schema:
 *           type: integer
 *       - in: query
 *         name: legendaryLevel
 *         required: false
 *         description: The legendary level of the player the offers are computed for. Defaults to 0
 *         example: 950
 *         schema:
 *           type: integer
 *       - name: If-None-Match
 *         in: header
 *         required: false
 *         description: ETag returned by a previous call. A matching value answers 304 with an empty body
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successfully retrieved the cash offers catalog, as returned by the GGS API
 *         headers:
 *           ETag:
 *             description: Changes only when the offers or their prices change
 *             schema:
 *               type: string
 *           X-Offers-Fetched-At:
 *             description: When the catalog was read from the store (ISO 8601)
 *             schema:
 *               type: string
 *               format: date-time
 *           X-Offers-Currency:
 *             description: The currency the offers are priced in. EUR while the asked currency is not learned yet
 *             schema:
 *               type: string
 *           X-Offers-Prices-Learned-At:
 *             description: When the prices of a currency other than EUR were learned (ISO 8601)
 *             schema:
 *               type: string
 *               format: date-time
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       304:
 *         description: The If-None-Match ETag still matches - the offers and their prices have not changed, empty body
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 *       503:
 *         $ref: '#/components/responses/ServiceUnavailable'
 */
protectedRoutes.get('/offers', routingInstance.getOffers.bind(routingInstance));

/**
 * @swagger
 * /offers/history:
 *   get:
 *     summary: Retrieve when each cash offer has been in the store
 *     description: >
 *       Returns, for the game of the requested server and the given player profile, every offer seen by the
 *       six-hourly store snapshots and its runs: consecutive snapshots holding it. Empty while no snapshot exists
 *       for that game
 *     tags:
 *       - Offers
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: query
 *         name: level
 *         required: false
 *         description: The level of the player (1-70). Defaults to 70
 *         example: 70
 *         schema:
 *           type: integer
 *       - in: query
 *         name: legendaryLevel
 *         required: false
 *         description: The legendary level of the player. Ignored below level 70. Defaults to 0
 *         example: 950
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Successfully retrieved the availability history
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [first_snapshot_at, last_snapshot_at, offers]
 *               properties:
 *                 first_snapshot_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                 last_snapshot_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                 offers:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [id, first_seen_at, last_seen_at, run_started_at, previous_run_ended_at, last_completed_run_hours, runs]
 *                     properties:
 *                       id:
 *                         type: string
 *                       first_seen_at:
 *                         type: string
 *                         format: date-time
 *                       last_seen_at:
 *                         type: string
 *                         format: date-time
 *                       run_started_at:
 *                         type: string
 *                         format: date-time
 *                         description: First snapshot of the latest run
 *                       previous_run_ended_at:
 *                         type: string
 *                         format: date-time
 *                         nullable: true
 *                         description: Last snapshot of the run before the latest one
 *                       last_completed_run_hours:
 *                         type: integer
 *                         nullable: true
 *                         description: Length of the latest run seen from start to end. Runs repeat their length, so it estimates the time left
 *                       runs:
 *                         type: integer
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/offers/history', routingInstance.getOfferHistory.bind(routingInstance));

/**
 * @openapi
 * /offers/past:
 *   get:
 *     summary: Retrieve the cash offers that left the store
 *     description: >
 *       Returns, for the game of the requested server and the given player profile, every offer the six-hourly
 *       store snapshots saw but the latest snapshot no longer holds, most recently seen first, with the offer as
 *       it was last stored (English, EUR). Empty while no snapshot exists for that game
 *     tags:
 *       - Offers
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - in: query
 *         name: level
 *         required: false
 *         description: The level of the player (1-70). Defaults to 70
 *         example: 70
 *         schema:
 *           type: integer
 *       - in: query
 *         name: legendaryLevel
 *         required: false
 *         description: The legendary level of the player. Ignored below level 70. Defaults to 0
 *         example: 950
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Successfully retrieved the past offers
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [offers]
 *               properties:
 *                 offers:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required: [id, category, first_seen_at, last_seen_at, offer]
 *                     properties:
 *                       id:
 *                         type: string
 *                       category:
 *                         type: string
 *                         description: Store category the offer was last listed in
 *                       first_seen_at:
 *                         type: string
 *                         format: date-time
 *                       last_seen_at:
 *                         type: string
 *                         format: date-time
 *                         description: Last snapshot that held the offer
 *                       offer:
 *                         type: object
 *                         description: The offer as the store served it in that snapshot
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       500:
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/offers/past', routingInstance.getPastOffers.bind(routingInstance));

/**
 * @openapi
 * /export/players:
 *   get:
 *     summary: Read the whole player collection in keyset pages
 *     description: >
 *       Returns every player on the server in pages of up to 5000, ordered by player id, projected
 *       down to the columns named in fields
 *       Read page.next_cursor and pass it back as cursor until page.has_more is false. A cursor
 *       names the last row read rather than a row count, so a page boundary survives the hourly
 *       fill rewriting the collection
 *       The body only changes when the fill version changes, so send the ETag back as
 *       If-None-Match and an unchanged server answers 304 with no body. GET / reports when the
 *       next collection is expected
 *     tags:
 *       - Export
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - $ref: '#/components/parameters/ExportCursor'
 *       - $ref: '#/components/parameters/ExportLimit'
 *       - $ref: '#/components/parameters/ExportFormat'
 *       - name: fields
 *         in: query
 *         required: false
 *         description: >
 *           Comma-separated projection, or all. The id column is always included. Available:
 *           player_id, player_name, alliance_id, alliance_name, alliance_rank, might_current,
 *           might_all_time, loot_current, loot_all_time, honor, max_honor, level, legendary_level,
 *           highest_fame, current_fame, remaining_relocation_time, castles, castles_realm,
 *           peace_disabled_at, updated_at
 *         schema:
 *           type: string
 *           default: player_id,player_name,alliance_id
 *       - name: updated_since
 *         in: query
 *         required: false
 *         description: Only players whose row was written at or after this instant, which turns a full export into an incremental one
 *         schema:
 *           type: string
 *           format: date-time
 *       - name: alliance_id
 *         in: query
 *         required: false
 *         description: Restrict the export to the members of one alliance
 *         schema:
 *           type: string
 *       - name: active
 *         in: query
 *         required: false
 *         description: 1 keeps only players who still hold a castle, 0 keeps only those who do not. Omitted, both are returned
 *         schema:
 *           type: integer
 *           enum: [0, 1]
 *     responses:
 *       '200':
 *         description: A page of players
 *         headers:
 *           ETag:
 *             description: Send back as If-None-Match to skip an unchanged page
 *             schema:
 *               type: string
 *           X-Data-Version:
 *             description: Fill version this page was computed from
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 server:
 *                   type: string
 *                 server_code:
 *                   type: string
 *                 data_version:
 *                   type: integer
 *                 generated_at:
 *                   type: string
 *                   format: date-time
 *                 fields:
 *                   type: array
 *                   items:
 *                     type: string
 *                 page:
 *                   $ref: '#/components/schemas/KeysetPage'
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *           application/x-ndjson:
 *             schema:
 *               type: string
 *               description: One JSON object per line. Paging moves to the X-Next-Cursor, X-Has-More and X-Item-Count headers
 *       '304':
 *         description: The If-None-Match ETag still matches, so this page has not changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/export/players', routingInstance.getPlayersExport.bind(routingInstance));

/**
 * @openapi
 * /export/alliances:
 *   get:
 *     summary: Read the whole alliance collection in keyset pages
 *     description: >
 *       The alliance equivalent of /export/players, with the same cursor, projection and
 *       conditional request behaviour.
 *       Aggregate columns such as player_count and might_current are computed from the members and
 *       are only joined when the projection asks for one, so the default read stays an index scan
 *     tags:
 *       - Export
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - $ref: '#/components/parameters/ExportCursor'
 *       - $ref: '#/components/parameters/ExportLimit'
 *       - $ref: '#/components/parameters/ExportFormat'
 *       - name: fields
 *         in: query
 *         required: false
 *         description: >
 *           Comma-separated projection, or all. Available: alliance_id, alliance_name, language,
 *           description, is_island_king, is_searching_players, auto_join_enabled, player_count,
 *           active_player_count, might_current, might_all_time, loot_current, loot_all_time,
 *           current_fame, highest_fame
 *         schema:
 *           type: string
 *           default: alliance_id,alliance_name
 *       - name: only_populated
 *         in: query
 *         required: false
 *         description: 1 drops alliances that currently have no members. These exist because an alliance row outlives its last player
 *         schema:
 *           type: integer
 *           enum: [0, 1]
 *     responses:
 *       '200':
 *         description: A page of alliances
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 page:
 *                   $ref: '#/components/schemas/KeysetPage'
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *       '304':
 *         description: The If-None-Match ETag still matches, so this page has not changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/export/alliances', routingInstance.getAlliancesExport.bind(routingInstance));

/**
 * @openapi
 * /export/castles:
 *   get:
 *     summary: Read every castle on the server, one row per castle
 *     description: >
 *       Flattens the two castle arrays a player row carries, castles for the Great Empire and
 *       castles_realm for the kingdoms, into one row per castle. A map or a proximity search then
 *       does not have to know how either array is shaped.
 *       The page is cut on the player id, not on the castle: a player's castles are never split
 *       across two pages, which is why page.count is larger than limit
 *     tags:
 *       - Export
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - $ref: '#/components/parameters/ExportCursor'
 *       - $ref: '#/components/parameters/ExportLimit'
 *       - $ref: '#/components/parameters/ExportFormat'
 *     responses:
 *       '200':
 *         description: A page of castles
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 page:
 *                   $ref: '#/components/schemas/KeysetPage'
 *                 castles:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       player_name:
 *                         type: string
 *                       alliance_id:
 *                         type: string
 *                         nullable: true
 *                       kingdom_id:
 *                         type: integer
 *                         description: 0 the Great Empire, 1 Everwinter Glacier, 2 Burning Sands, 3 Fire Peaks
 *                       position_x:
 *                         type: integer
 *                       position_y:
 *                         type: integer
 *                       castle_type:
 *                         type: integer
 *                       is_main:
 *                         type: boolean
 *       '304':
 *         description: The If-None-Match ETag still matches, so this page has not changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/export/castles', routingInstance.getCastlesExport.bind(routingInstance));

/**
 * @openapi
 * /changes:
 *   get:
 *     summary: Everything that moved on this server since a cursor
 *     description: >
 *       An ordered feed of the transitions the collector records as it writes: alliance
 *       memberships, player and alliance renames, castle movements and alliance description edits.
 *       Built for watch lists, which otherwise mean re-reading the collection on a timer and
 *       diffing it locally
 *       Without a cursor the feed starts 24 hours ago, or at since if given. Read page.next_cursor
 *       and pass it back. The cursor holds one position per change type, so a type with nothing to
 *       report keeps its place instead of being skipped
 *       Use player_ids and alliance_ids to restrict the feed to the subjects you follow
 *     tags:
 *       - Changes
 *     parameters:
 *       - $ref: '#/components/parameters/GgeServerHeader'
 *       - name: cursor
 *         in: query
 *         required: false
 *         description: Opaque position returned as page.next_cursor by the previous call. Takes precedence over since
 *         schema:
 *           type: string
 *       - name: since
 *         in: query
 *         required: false
 *         description: Bootstrap the feed at this instant when no cursor is held. Defaults to 24 hours ago
 *         schema:
 *           type: string
 *           format: date-time
 *       - name: types
 *         in: query
 *         required: false
 *         description: >
 *           Comma-separated subset of: membership, player_rename, castle_movement,
 *           alliance_rename, alliance_description. All five by default
 *         schema:
 *           type: string
 *       - name: player_ids
 *         in: query
 *         required: false
 *         description: Up to 200 player ids. Restricts the player change types to these players
 *         schema:
 *           type: string
 *       - name: alliance_ids
 *         in: query
 *         required: false
 *         description: Up to 200 alliance ids. Restricts the alliance change types to these alliances
 *         schema:
 *           type: string
 *       - name: limit
 *         in: query
 *         required: false
 *         description: Changes per page, 1 to 1000
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 1000
 *           default: 200
 *     responses:
 *       '200':
 *         description: A page of changes, oldest first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 server:
 *                   type: string
 *                 server_code:
 *                   type: string
 *                 generated_at:
 *                   type: string
 *                   format: date-time
 *                 types:
 *                   type: array
 *                   items:
 *                     type: string
 *                 page:
 *                   $ref: '#/components/schemas/KeysetPage'
 *                 changes:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       type:
 *                         type: string
 *                         enum: [membership, player_rename, castle_movement, alliance_rename, alliance_description]
 *                       id:
 *                         type: integer
 *                       occurred_at:
 *                         type: string
 *                         format: date-time
 *                     additionalProperties: true
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
protectedRoutes.get('/changes', routingInstance.getChanges.bind(routingInstance));

/**
 * @openapi
 * /players/{playerId}/profile:
 *   get:
 *     summary: Everything about one player in a single call
 *     description: >
 *       Composes the player row, their castles, their standing on the server and their three
 *       histories into one document. The same data spread over /players/{playerName},
 *       /statistics/ranking/player/{playerId}, /castle/search/{playerName},
 *       /updates/players/{playerId}/names, /updates/players/{playerId}/alliances and
 *       /server/movements costs six round trips for one subject
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - name: include
 *         in: query
 *         required: false
 *         description: >
 *           Comma-separated subset of: castles, rank, names, alliances, movements. All of them by
 *           default. Use none to return the player row alone
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: The player profile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 server:
 *                   type: string
 *                 server_code:
 *                   type: string
 *                 weekly_reset_offset_hours:
 *                   type: integer
 *                   nullable: true
 *                   description: Hours after Monday 00:00 UTC, plus one, at which this week's loot ranking empties; moves with daylight saving
 *                 loot_reset:
 *                   type: object
 *                   nullable: true
 *                   description: When the weekly loot ranking resets, in the server's own timezone
 *                   properties:
 *                     timezone:
 *                       type: string
 *                       example: Europe/Paris
 *                     local_time:
 *                       type: string
 *                       description: Weekday and local time of the reset in that timezone
 *                       example: MON 00:00
 *                 player:
 *                   type: object
 *                   additionalProperties: true
 *                 castles:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 rank:
 *                   type: object
 *                   description: Rank among the players who still hold a castle
 *                   additionalProperties: true
 *                 name_history:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 alliance_history:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 castle_movements:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *       '304':
 *         description: The If-None-Match ETag still matches, so this profile has not changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/players/:playerId/profile', routingInstance.getPlayerProfile.bind(routingInstance));

/**
 * @swagger
 * /players/{playerId}/vicinity:
 *   get:
 *     summary: What happened around a player's castles
 *     description: >
 *       Everything that moved in the last 7 days within a radius of the player's main kingdom castles
 *       (main castle, outposts, capitals and trade metropolises; royal towers, monuments and laboratories
 *       are ignored, and so are the other kingdoms). Events: castle_founded, castle_captured,
 *       castle_relocated, castle_vanished, player_appeared, alliance_changed, player_renamed,
 *       protection_started, protection_ended, ruin_started, ruin_ended and might_spike, newest first.
 *       A might_spike is one hourly change of at least the largest of 2M, 3% of the player's might and
 *       five times their own 99th percentile hourly change over the four weeks before. neighbours lists
 *       every player with such a castle inside the radius, nearest first, with their might and honor
 *       activity over the last 24 hours and 7 days.
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - name: radius
 *         in: query
 *         required: false
 *         description: Radius in tiles around each castle, from 5 to 50
 *         schema:
 *           type: integer
 *           minimum: 5
 *           maximum: 50
 *           default: 30
 *     responses:
 *       '200':
 *         description: The player's vicinity
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 server:
 *                   type: string
 *                 server_code:
 *                   type: string
 *                 generated_at:
 *                   type: string
 *                   format: date-time
 *                 since:
 *                   type: string
 *                   format: date-time
 *                   description: Start of the 7-day window the events cover
 *                 radius:
 *                   type: integer
 *                 might_available:
 *                   type: boolean
 *                   description: False when the might history could not be read; might fields are then null and no might_spike is listed
 *                 player:
 *                   type: object
 *                   additionalProperties: true
 *                 origins:
 *                   type: array
 *                   description: The castles the radius is measured from; origin fields elsewhere index this list
 *                   items:
 *                     type: object
 *                     properties:
 *                       origin:
 *                         type: integer
 *                       castle_type:
 *                         type: integer
 *                       x:
 *                         type: integer
 *                       y:
 *                         type: integer
 *                 neighbours:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 events:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       type:
 *                         type: string
 *                       occurred_at:
 *                         type: string
 *                         format: date-time
 *                       player_id:
 *                         type: string
 *                         nullable: true
 *                       distance:
 *                         type: number
 *                         nullable: true
 *                     additionalProperties: true
 *       '304':
 *         description: The If-None-Match ETag still matches, so nothing changed since the last refresh
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/players/:playerId/vicinity', routingInstance.getPlayerVicinity.bind(routingInstance));

/**
 * @swagger
 * /players/{playerId}/live-loot:
 *   get:
 *     summary: A player's weekly loot as read between the hourly updates
 *     description: >
 *       On servers with live loot turned on, the weekly loot ranking is read several times an hour.
 *       readings lists every reading of the player since the last weekly reset, oldest first. current is the
 *       latest one, with the might, honor, end of peace and kingdom 0 castles the same ranking row carried.
 *       A player who has not looted since the reset is not in that ranking, so readings is empty and current
 *       null. Enabled is false on servers where it is not turned on.
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       '200':
 *         description: The player's live loot readings of the current week
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 server:
 *                   type: string
 *                 enabled:
 *                   type: boolean
 *                 interval_minutes:
 *                   type: integer
 *                   nullable: true
 *                 week_start:
 *                   type: string
 *                   format: date-time
 *                 last_read_at:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                   description: The latest read of the server, whether or not it held this player
 *                 readings:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       read_at:
 *                         type: string
 *                         format: date-time
 *                       loot:
 *                         type: integer
 *                       rank:
 *                         type: integer
 *                 current:
 *                   type: object
 *                   nullable: true
 *                   properties:
 *                     read_at:
 *                       type: string
 *                       format: date-time
 *                     loot:
 *                       type: integer
 *                     rank:
 *                       type: integer
 *                     might:
 *                       type: integer
 *                     honor:
 *                       type: integer
 *                     peace_until:
 *                       type: string
 *                       format: date-time
 *                       nullable: true
 *                     castles:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           x:
 *                             type: integer
 *                           y:
 *                             type: integer
 *                           type:
 *                             type: integer
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/players/:playerId/live-loot', routingInstance.getPlayerLiveLoot.bind(routingInstance));

/**
 * @openapi
 * /alliances/{allianceId}/profile:
 *   get:
 *     summary: Everything about one alliance in a single call
 *     description: >
 *       Composes the alliance row, its aggregates, its member list, the castles those members hold,
 *       and its rename, description and membership histories into one document. This replaces the
 *       four calls a client chains through /alliances/name/{name}, /alliances/id/{allianceId},
 *       /statistics/alliance/{allianceId} and /cartography/id/{allianceId}.
 *       Unlike /alliances/id/{allianceId}, which answers 200 with an error field when the alliance
 *       is unknown, this route answers 404
 *     tags:
 *       - Alliances
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - name: include
 *         in: query
 *         required: false
 *         description: >
 *           Comma-separated subset of: members, castles, names, descriptions, member_changes, rank.
 *           All of them by default. Use none to return the alliance row and its aggregates alone
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: The alliance profile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 alliance:
 *                   type: object
 *                   additionalProperties: true
 *                 statistics:
 *                   type: object
 *                   additionalProperties: true
 *                 rank:
 *                   type: object
 *                   description: >
 *                     The alliance standing on its own server, over the alliances holding at least
 *                     one member with a castle. Each position is null when this alliance holds none
 *                   properties:
 *                     might_current:
 *                       type: integer
 *                       nullable: true
 *                     loot_current:
 *                       type: integer
 *                       nullable: true
 *                     current_fame:
 *                       type: integer
 *                       nullable: true
 *                     ranked_alliances:
 *                       type: integer
 *                 members:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 castles:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 name_history:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 description_history:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *                 member_changes:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *       '304':
 *         description: The If-None-Match ETag still matches, so this profile has not changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/alliances/:allianceId/profile', routingInstance.getAllianceProfile.bind(routingInstance));

/**
 * @swagger
 * /alliances/{allianceId}/activity:
 *   get:
 *     summary: What each member of an alliance did lately
 *     description: |
 *       For every current member: the weekly loot, the might gained, the last time their loot or might rose, and their
 *       score in the last five editions of each kingdom event. `loot` follows the order of `weeks` and `scores` the order
 *       of `editions`. Everything is measured from `as_of`, the last stored reading, not from the current time.
 *       A null score means that no point was recorded, which says nothing about support or defence. An edition that
 *       ended before `member_since` is not counted as missed.
 *     tags:
 *       - Alliances
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The activity of the members, strongest first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [server, alliance_id, alliance_name, as_of, weeks, editions, members]
 *               properties:
 *                 server:
 *                   type: string
 *                 alliance_id:
 *                   type: string
 *                 alliance_name:
 *                   type: string
 *                 as_of:
 *                   type: string
 *                   format: date-time
 *                   nullable: true
 *                   description: The last stored reading, null when the alliance has no member or no reading
 *                 weeks:
 *                   type: array
 *                   description: The loot weeks, up to five, the current one first
 *                   items:
 *                     type: object
 *                     properties:
 *                       started_at:
 *                         type: string
 *                         format: date-time
 *                       ended_at:
 *                         type: string
 *                         format: date-time
 *                       running:
 *                         type: boolean
 *                       looters:
 *                         type: integer
 *                         description: Current members who looted that week
 *                       loot:
 *                         type: integer
 *                 editions:
 *                   type: array
 *                   description: The last five editions of each event, the most recent first
 *                   items:
 *                     type: object
 *                     properties:
 *                       event:
 *                         type: string
 *                         enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom]
 *                       started_at:
 *                         type: string
 *                         format: date-time
 *                       ended_at:
 *                         type: string
 *                         format: date-time
 *                       running:
 *                         type: boolean
 *                       eligible:
 *                         type: integer
 *                         description: Current members who had joined before the edition ended
 *                       played:
 *                         type: integer
 *                         description: Eligible members with a recorded score
 *                       points:
 *                         type: integer
 *                         description: Sum of the scores of the eligible members
 *                 members:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       player_id:
 *                         type: string
 *                       player_name:
 *                         type: string
 *                       alliance_rank:
 *                         type: integer
 *                         nullable: true
 *                       level:
 *                         type: integer
 *                         nullable: true
 *                       legendary_level:
 *                         type: integer
 *                         nullable: true
 *                       might_current:
 *                         type: integer
 *                       member_since:
 *                         type: string
 *                         format: date-time
 *                         nullable: true
 *                         description: When they joined, null when they were already a member when tracking began
 *                       might_gain_7d:
 *                         type: integer
 *                         nullable: true
 *                         description: Null when the player was not tracked over the whole period
 *                       might_gain_30d:
 *                         type: integer
 *                         nullable: true
 *                         description: Null when the player was not tracked over the whole period
 *                       last_gain_at:
 *                         type: string
 *                         format: date-time
 *                         nullable: true
 *                         description: Last reading where their loot or might rose, null when neither did in about a month
 *                       loot:
 *                         type: array
 *                         items:
 *                           type: integer
 *                       scores:
 *                         type: array
 *                         items:
 *                           type: integer
 *                           nullable: true
 *       '304':
 *         description: The If-None-Match ETag still matches
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/alliances/:allianceId/activity', routingInstance.getAllianceActivity.bind(routingInstance));

/**
 * @openapi
 * /seo/player/{playerId}:
 *   get:
 *     summary: Link preview document of a player page
 *     description: >
 *       A minimal HTML document carrying the title, description, canonical URL and Open Graph and
 *       Twitter tags of /player/{playerId} on the website. The website's proxy answers it to link
 *       crawlers (Discord, social networks, search engines) instead of the single-page application. A player
 *       that cannot be found answers the generic site preview with noindex, never an error
 *     tags:
 *       - Previews
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The preview document
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       '304':
 *         description: The If-None-Match ETag still matches, so this preview has not changed
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/seo/player/:playerId', routingInstance.getPlayerSeoHead.bind(routingInstance));

/**
 * @openapi
 * /seo/alliance/{allianceId}:
 *   get:
 *     summary: Link preview document of an alliance page
 *     description: >
 *       The alliance counterpart of /seo/player/{playerId}, for /alliance/{allianceId} on the website.
 *       An alliance that cannot be found answers the generic site preview with noindex, never an error
 *     tags:
 *       - Previews
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The preview document
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       '304':
 *         description: The If-None-Match ETag still matches, so this preview has not changed
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/seo/alliance/:allianceId', routingInstance.getAllianceSeoHead.bind(routingInstance));

/**
 * @openapi
 * /seo/page:
 *   get:
 *     summary: Link preview document of a website page
 *     description: >
 *       The counterpart of /seo/player/{playerId} for the pages that show no single player or alliance:
 *       the rankings, the event thresholds, the maps and the other tools. A path the website does not
 *       serve answers the generic site preview with noindex, never an error
 *     tags:
 *       - Previews
 *     parameters:
 *       - name: path
 *         in: query
 *         required: true
 *         description: The website path, such as /players or /event-thresholds
 *         schema:
 *           type: string
 *       - name: event
 *         in: query
 *         required: false
 *         description: For /event-thresholds, the event the page shows, as the page's own event query parameter names it
 *         schema:
 *           type: string
 *           enum: [nomad, samurai, bloodcrow, war-realms, berimond-kingdom, berimond-invasion]
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The preview document
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       '304':
 *         description: The If-None-Match ETag still matches, so this preview has not changed
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/seo/page', routingInstance.getPageSeoHead.bind(routingInstance));

/**
 * @openapi
 * /chronicle/{year}/{playerId}:
 *   get:
 *     summary: A player's yearly Chronicle
 *     description: >
 *       The frozen recap of a player's year: might, loot, events, rhythm, alliance and rival, with the
 *       slides that apply to this player. A server tracked for too short a time answers status too-recent and no
 *       player
 *     tags:
 *       - Players
 *     parameters:
 *       - name: year
 *         in: path
 *         required: true
 *         description: The year of the Chronicle
 *         schema:
 *           type: integer
 *       - $ref: '#/components/parameters/PlayerId'
 *     responses:
 *       '200':
 *         description: The Chronicle
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [year, server, serverLabel, status, tier, trackedDays, dataFrom, dataUntil, builtAt, player]
 *               properties:
 *                 year:
 *                   type: integer
 *                 server:
 *                   type: string
 *                 serverLabel:
 *                   type: string
 *                 status:
 *                   type: string
 *                   enum: [ready, too-recent]
 *                 tier:
 *                   type: string
 *                   enum: [full, season, too-recent]
 *                 trackedDays:
 *                   type: integer
 *                 dataFrom:
 *                   type: integer
 *                 dataUntil:
 *                   type: integer
 *                 builtAt:
 *                   type: integer
 *                 player:
 *                   type: object
 *                   nullable: true
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '404':
 *         description: No Chronicle exists for this player and year
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/chronicle/:year/:playerId', routingInstance.getChronicle.bind(routingInstance));

/**
 * @openapi
 * /seo/chronicle/{year}/{playerId}:
 *   get:
 *     summary: Link preview document of a Chronicle
 *     description: The HTML head served to link unfurlers for /chronicle/{year}/{playerId} on the website
 *     tags:
 *       - Previews
 *     parameters:
 *       - name: year
 *         in: path
 *         required: true
 *         description: The year of the Chronicle
 *         schema:
 *           type: integer
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: lang
 *         in: query
 *         required: false
 *         description: Language of the text, English when absent, unknown or not published yet
 *         schema:
 *           type: string
 *           enum: [ar, bg, cs, de, el, en, es, fr, hu, it, nl, pl, pt, ro, ru, tr]
 *     responses:
 *       '200':
 *         description: The preview document
 *         content:
 *           text/html:
 *             schema:
 *               type: string
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/seo/chronicle/:year/:playerId', routingInstance.getChronicleSeoHead.bind(routingInstance));

/**
 * @openapi
 * /assets/og/chronicle/{year}/{playerId}.jpg:
 *   get:
 *     summary: Share card image of a Chronicle
 *     description: A JPEG of the Chronicle, 1200x630 by default or 1080x1920 with format=story
 *     tags:
 *       - Previews
 *     parameters:
 *       - name: year
 *         in: path
 *         required: true
 *         description: The year of the Chronicle
 *         schema:
 *           type: integer
 *       - $ref: '#/components/parameters/PlayerId'
 *       - name: format
 *         in: query
 *         required: false
 *         description: story for the vertical image
 *         schema:
 *           type: string
 *           enum: [story]
 *       - name: lang
 *         in: query
 *         required: false
 *         description: Language of the text, English when absent, unknown or not published yet
 *         schema:
 *           type: string
 *           enum: [ar, bg, cs, de, el, en, es, fr, hu, it, nl, pl, pt, ro, ru, tr]
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The card image
 *         content:
 *           image/jpeg:
 *             schema:
 *               type: string
 *               format: binary
 *       '304':
 *         description: The If-None-Match ETag still matches
 *       '404':
 *         description: No Chronicle exists for this player and year
 *       '429':
 *         description: A new render was needed and this caller spent its render budget
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get(
  '/assets/og/chronicle/:year/:playerId.jpg',
  routingInstance.getChronicleShareCard.bind(routingInstance),
);

/**
 * @openapi
 * /assets/og/player/{playerId}.jpg:
 *   get:
 *     summary: Share card image of a player
 *     description: >
 *       A 1200x630 JPEG naming the player, their alliance and server, with their might, its trend over
 *       the last week, their might rank and level. Meant for link previews and for bot embeds: attach it
 *       and link to https://gge-tracker.com/player/{playerId}. Rendered only when what it shows changes,
 *       then cached, so the URL may carry any v= query to bust a client cache. A new render is budgeted
 *       per caller, and one over budget is answered 429. A player that cannot be found
 *       answers the generic site card
 *     tags:
 *       - Previews
 *     parameters:
 *       - $ref: '#/components/parameters/PlayerId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - name: v
 *         in: query
 *         required: false
 *         description: Ignored. Lets a client bust its own cache, as the preview documents do with a hash of the card
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: The card image
 *         content:
 *           image/jpeg:
 *             schema:
 *               type: string
 *               format: binary
 *       '304':
 *         description: The If-None-Match ETag still matches, so this card has not changed
 *       '429':
 *         description: A new render was needed and this caller spent its render budget; retry after Retry-After seconds
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/assets/og/player/:playerId.jpg', routingInstance.getPlayerShareCard.bind(routingInstance));

/**
 * @openapi
 * /assets/og/alliance/{allianceId}.jpg:
 *   get:
 *     summary: Share card image of an alliance
 *     description: >
 *       A 1200x630 JPEG naming the alliance and its server, with its might, might rank and member count.
 *       Link it to https://gge-tracker.com/alliance/{allianceId}. An alliance that
 *       cannot be found answers the generic site card
 *     tags:
 *       - Previews
 *     parameters:
 *       - $ref: '#/components/parameters/AllianceId'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - name: v
 *         in: query
 *         required: false
 *         description: Ignored. Lets a client bust its own cache, as the preview documents do with a hash of the card
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: The card image
 *         content:
 *           image/jpeg:
 *             schema:
 *               type: string
 *               format: binary
 *       '304':
 *         description: The If-None-Match ETag still matches, so this card has not changed
 *       '429':
 *         description: A new render was needed and this caller spent its render budget; retry after Retry-After seconds
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/assets/og/alliance/:allianceId.jpg', routingInstance.getAllianceShareCard.bind(routingInstance));

/**
 * @openapi
 * /assets/og/release-notes.jpg:
 *   get:
 *     summary: Share card image of the latest release notes
 *     description: >
 *       A 1200x630 JPEG naming the running GGE Tracker version, its release date and its highlights.
 *       Link it to https://gge-tracker.com/release-notes. Rendered once per release, then cached, so the URL
 *       may carry any v= query to bust a client cache. A new render is budgeted per caller, and one over
 *       budget is answered 429
 *     tags:
 *       - Previews
 *     parameters:
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *       - name: v
 *         in: query
 *         required: false
 *         description: Ignored. Lets a client bust its own cache, as the preview document does with a hash of the card
 *         schema:
 *           type: string
 *     responses:
 *       '200':
 *         description: The card image
 *         content:
 *           image/jpeg:
 *             schema:
 *               type: string
 *               format: binary
 *       '304':
 *         description: The If-None-Match ETag still matches, so this card has not changed
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '429':
 *         description: A new render was needed and this caller spent its render budget; retry after Retry-After seconds
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get('/assets/og/release-notes.jpg', routingInstance.getReleaseNotesShareCard.bind(routingInstance));

/**
 * @openapi
 * /assets/og/event/{eventType}/{eventNumber}.jpg:
 *   get:
 *     summary: Podium card image of a finished Outer Realms or Beyond the Horizon event
 *     description: >
 *       A 1200x630 JPEG of the event's top three: name, alliance, server, level and event points, plus
 *       their current might and might rank on their own server when GGE Tracker serves it, or a question
 *       mark when it does not. Link it to https://gge-tracker.com/events/{eventType}/{eventNumber}.
 *       Rendered only when what it shows changes, then cached; a new render is budgeted per caller,
 *       and one over budget is answered 429
 *     tags:
 *       - Previews
 *     parameters:
 *       - $ref: '#/components/parameters/EventGame'
 *       - name: eventType
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           enum: [outer-realms, beyond-the-horizon]
 *       - name: eventNumber
 *         in: path
 *         required: true
 *         description: >
 *           The event's 7-character link code, or its number as listed by /events/list, read with game
 *         schema:
 *           type: string
 *           pattern: '^([0-9]{1,6}|[0-9a-z]{7})$'
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     responses:
 *       '200':
 *         description: The card image
 *         content:
 *           image/jpeg:
 *             schema:
 *               type: string
 *               format: binary
 *       '304':
 *         description: The If-None-Match ETag still matches, so this card has not changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '404':
 *         $ref: '#/components/responses/NotFound'
 *       '429':
 *         description: A new render was needed and this caller spent its render budget; retry after Retry-After seconds
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.get(
  '/assets/og/event/:eventType/:eventNumber.jpg',
  routingInstance.getEventPodiumCard.bind(routingInstance),
);

/**
 * @openapi
 * /bulk/players:
 *   post:
 *     summary: Read up to 500 players by id, across any number of servers
 *     description: >
 *       Every id this API returns ends in its three character server code, so a set of ids is self
 *       routing. This route groups them, queries each server in parallel and answers once, so a
 *       watch list spanning fifty servers is one call. POST /players is unchanged: same server,
 *       gge-server header, 100 ids.
 *       The response carries an ETag covering the whole set together with each involved server's
 *       fill version, so send it back as If-None-Match and a watch list where nothing moved
 *       answers 304 with no body.
 *       Ids belonging to a server this deployment does not serve are dropped rather than failing
 *       the batch. Ids that resolve to no row come back in missing
 *     tags:
 *       - Players
 *     parameters:
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             oneOf:
 *               - type: array
 *                 items:
 *                   type: string
 *               - type: object
 *                 properties:
 *                   ids:
 *                     type: array
 *                     items:
 *                       type: string
 *     responses:
 *       '200':
 *         description: The players that resolved, and the ids that did not
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 requested:
 *                   type: integer
 *                 resolved:
 *                   type: integer
 *                 servers:
 *                   type: array
 *                   items:
 *                     type: string
 *                 missing:
 *                   type: array
 *                   items:
 *                     type: string
 *                 polling:
 *                   type: object
 *                   additionalProperties: true
 *                 players:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *       '304':
 *         description: The If-None-Match ETag still matches, so none of these players changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.post('/bulk/players', routingInstance.getPlayersBulk.bind(routingInstance));

/**
 * @openapi
 * /bulk/alliances:
 *   post:
 *     summary: Read up to 500 alliances by id, across any number of servers
 *     description: >
 *       The alliance equivalent of /bulk/players, with the same cross server routing and the same
 *       conditional request behaviour. Each alliance comes back with its member aggregates
 *     tags:
 *       - Alliances
 *     parameters:
 *       - $ref: '#/components/parameters/IfNoneMatch'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             oneOf:
 *               - type: array
 *                 items:
 *                   type: string
 *               - type: object
 *                 properties:
 *                   ids:
 *                     type: array
 *                     items:
 *                       type: string
 *     responses:
 *       '200':
 *         description: The alliances that resolved, and the ids that did not
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 requested:
 *                   type: integer
 *                 resolved:
 *                   type: integer
 *                 servers:
 *                   type: array
 *                   items:
 *                     type: string
 *                 missing:
 *                   type: array
 *                   items:
 *                     type: string
 *                 alliances:
 *                   type: array
 *                   items:
 *                     type: object
 *                     additionalProperties: true
 *       '304':
 *         description: The If-None-Match ETag still matches, so none of these alliances changed
 *       '400':
 *         $ref: '#/components/responses/BadRequest'
 *       '500':
 *         $ref: '#/components/responses/InternalServerError'
 */
publicRoutes.post('/bulk/alliances', routingInstance.getAlliancesBulk.bind(routingInstance));

/**
 * Express middleware that validates the presence and validity of the 'gge-server' header in incoming requests
 *
 * - Checks if the 'gge-server' header is provided; responds with 400 if missing
 * - Validates the server name using `apiGgeTrackerManager.isValidServer`; responds with 400 if invalid
 * - Retrieves the server configuration; responds with 500 if not found
 * - Attaches the database connection pool (`pg_pool`), the server language, and server code to the request object for downstream handlers
 *
 * @param req - The Express request object, extended with additional properties for database pools and server info
 * @param res - The Express response object
 * @param next - The next middleware function in the stack
 */
const ggeServerMiddleware = (request: Request, response: Response, next: NextFunction): void => {
  const language = request.headers['gge-server']?.toString();
  if (!language) {
    response.status(400).json({
      error: "Missing server. Please provide a valid server name with the 'gge-server' header.",
      code: 'MISSING_SERVER',
    });
    return;
  } else if (!managerInstance.isValidServer(language)) {
    // A server the file describes but disables is not set up yet, which is not the same mistake
    const known = managerInstance.getServerDefinition(language) !== null;
    response.status(400).json({
      error: known
        ? 'This server is not available. GGE Tracker does not collect data for it yet.'
        : "Invalid server. Please provide a valid server name with the 'gge-server' header.",
      code: known ? 'SERVER_UNAVAILABLE' : 'INVALID_SERVER',
    });
    return;
  }
  const server = managerInstance.get(language);
  if (!server) {
    response.status(500).json({
      error: 'Server configuration not found.',
      code: 'INTERNAL_SERVER_ERROR',
    });
    return;
  }
  response.vary('gge-server');
  // Attach some useful info to the request object
  // This will be used in the controllers
  // to get the right database connection
  request['pg_pool'] = managerInstance.getPgSqlPool(language);
  request['language'] = language;
  request['code'] = server.code;
  ApiHelper.getCacheVersion(ApiHelper.redisClient, language)
    .then((version) => {
      response.setHeader('X-Data-Version', version);
      next();
    })
    .catch(() => next());
};

app.use(compression());
app.use('/api/v1', publicRoutes);
app.use('/api/v1', protectedRoutes);
ggeTrackerApiGuardActivity.setUpRouteTemplates('/api/v1', [publicRoutes, protectedRoutes]);

publicRoutes.use(ggeServerMiddleware);

/**
 * Main function to start the Express server
 * This is the entrypoint of the application
 */
async function main(): Promise<void> {
  app
    .listen(APPLICATION_PORT, () => {
      void printHeader();
      OfferSnapshot.start();
      DailyDatasets.start();
      OfferPriceTables.start();
      StoreAccountRegistry.start();
      TemporaryServerSettings.start();
      DivisionRounds.start();
      ProfilePopularity.start();
    })
    .on('error', (error) => {
      throw new Error(error.message);
    });
}

/**
 * Prints a stylized ASCII art header to the console, including the application port
 * The header uses ANSI escape codes for colored output
 */
async function printHeader(): Promise<void> {
  const itemVersion = await ApiHelper.redisClient.get('ItemsVersion');
  console.log(` \u{1B}[34m
  \u{1B}[34m                                              __                        __
  \u{1B}[34m              ____   ____   ____           _/  |_____________    ____ |  | __ ___________
  \u{1B}[34m              / ___\\ / ___\\_/ __ \\   ______ \\   __\\_  __ \\__  \\ _/ ___\\|  |/ // __ \\_  __ \\
  \u{1B}[34m            / /_/  > /_/  >  ___/  /_____/  |  |  |  | \\// __ \\\\  \\___|    <\\  ___/|  | \\/
  \u{1B}[34m            \\___  /\\___  / \\___  >          |__|  |__|  (____  /\\___  >__|_ \\\\___  >__|
  \u{1B}[34m            /_____//_____/      \\/                            \\/     \\/     \\/    \\/
  \u{1B}[34m
  \u{1B}[32m                            🟢 GGE Tracker API running at PORT: ${APPLICATION_PORT}
  \u{1B}[32m Application Version: ${ApiHelper.API_VERSION}
  \u{1B}[32m Items Version: ${itemVersion || 'unknown'}
`);
  console.log('\u{1B}[0m');
}

// eslint-disable-next-line unicorn/prefer-top-level-await
main().catch((error) => {
  console.error('BackendAPI initialization error', error);
});
