import * as express from 'express';
import type { CacheStore } from '../helper/cache/cache-store';
import { ApiHelper } from '../helper/api-helper';
import { ApiGgeTrackerManager } from '../managers/api.manager';
import { ApiAdminKeys } from '../routes/api-admin-keys';
import { ApiAdminLimits } from '../routes/api-admin-limits';
import { ApiAllianceTournaments } from '../routes/api-alliance-tournaments';
import { ApiAlliances } from '../routes/api-alliances';
import { ApiAssets } from '../routes/api-assets';
import { ApiBulk } from '../routes/api-bulk';
import { ApiCartography } from '../routes/api-cartography';
import { ApiCastle } from '../routes/api-castle';
import { ApiChanges } from '../routes/api-changes';
import { ApiDocumentation } from '../routes/api-documentation';
import { ApiDungeons } from '../routes/api-dungeons';
import { ApiEvents } from '../routes/api-events';
import { ApiExport } from '../routes/api-export';
import { ApiOfferHistory } from '../routes/api-offer-history';
import { ApiOffers } from '../routes/api-offers';
import { ApiPlayers } from '../routes/api-players';
import { ApiProfiles } from '../routes/api-profiles';
import { ApiVicinity } from '../routes/api-vicinity';
import { ApiLiveLoot } from '../routes/api-live-loot';
import { ApiAllianceActivity } from '../routes/api-alliance-activity';
import { ApiMostViewed } from '../routes/api-most-viewed';
import { ApiSeo } from '../routes/api-seo';
import { ApiChronicle } from '../routes/api-chronicle';
import { ApiSeoPages } from '../routes/api-seo-pages';
import { ApiSeoReleaseNotes } from '../routes/api-seo-release-notes';
import { ApiReleaseNotes } from '../routes/api-release-notes';
import { ApiVideos } from '../routes/api-videos';
import { ApiEventFeed } from '../routes/api-event-feed';
import { ApiGameUpdates } from '../routes/api-game-updates';
import { ApiEventPodium } from '../routes/api-event-podium';
import { ApiEventThresholds } from '../routes/api-event-thresholds';
import { ApiRealtimeEvents } from '../routes/api-realtime-events';
import { ApiRealtimeWorld } from '../routes/api-realtime-world';
import { ApiGlobalRanking } from '../routes/api-global-ranking';
import { ApiGrandTournament } from '../routes/api-grand-tournament';
import { ApiKingdomsLeague } from '../routes/api-kingdoms-league';
import { ApiKingdomsLeagueGlobal } from '../routes/api-kingdoms-league-global';
import { ApiRiftRaid } from '../routes/api-rift-raid';
import { ApiServer } from '../routes/api-server';
import { ApiStatistics } from '../routes/api-statistics';
import { ApiStatus } from '../routes/api-status';
import { ApiStorms } from '../routes/api-storms';
import { ApiSuggestions } from '../routes/api-suggestions';
import { ApiUpdates } from '../routes/api-updates';
import { QueueService } from '../services/queue-service';
import { ApiDatasets } from '../routes/api-datasets';
import { ApiMiniGame } from '../routes/api-mini-game';

/**
 * Manages API controller endpoints for the Gge Tracker backend.
 *
 * The `ApiRoutingController` class acts as a central router for handling incoming Express requests,
 * delegating them to the appropriate API modules or services. It is responsible for initializing
 * shared dependencies such as the Redis client, Puppeteer browser instance, and the API tracker manager.
 *
 * Each public method corresponds to an API endpoint and is intended to be used as an Express route handler.
 * Some endpoints are handled directly, while others are queued or proxied to specialized services.
 *
 * @remarks
 * - This class should be instantiated with the required dependencies and used to register route handlers.
 * - Some endpoints are temporarily disabled and will return a 404 status.
 *
 * @see ApiGgeTrackerManager
 * @see CacheStore
 * @see QueueService
 */
export class ApiRoutingController {
  /**
   * Manages interactions with the GGE Tracker API, providing methods to communicate
   * with external services and handle data related to the tracker functionality.
   *
   * @remarks
   * This property is intended to encapsulate all API-related operations for the GGE Tracker,
   * promoting separation of concerns within the controller.
   *
   * @private
   * @see ApiGgeTrackerManager
   */
  private readonly apiGgeTrackerManager: ApiGgeTrackerManager;
  /**
   * The Redis client instance used for interacting with the Redis data store.
   * Provides methods for performing various Redis operations such as get, set, and delete.
   *
   * @remarks
   * This client is initialized during the controller's construction and should be properly closed when no longer needed.
   *
   * @private
   */
  private readonly redisClient: CacheStore;
  /**
   * Service queue instance for managing castle-related asynchronous tasks.
   *
   * This queue is used to enqueue and process operations related to castles,
   * such as updates, calculations, or background jobs. It leverages the
   * `QueueService` to handle task scheduling and execution.
   *
   * @private
   */
  private readonly castleQueues = new Map<string, QueueService>();

  constructor(apiGgeTrackerManager: ApiGgeTrackerManager, redisClient: CacheStore) {
    this.apiGgeTrackerManager = apiGgeTrackerManager;
    this.redisClient = redisClient;
    ApiHelper.setRedisClient(this.redisClient);
    ApiHelper.setGgeTrackerManager(this.apiGgeTrackerManager);
  }

  public getDocumentation(request: express.Request, response: express.Response): void {
    void ApiDocumentation.getDocumentation(request, response);
  }

  public getStatus(request: express.Request, response: express.Response): void {
    void ApiStatus.getStatus(request, response);
  }

  public getServers(request: express.Request, response: express.Response): void {
    void ApiStatus.getServers(request, response);
  }

  public getServersCatalog(request: express.Request, response: express.Response): void {
    ApiStatus.getServersCatalog(request, response);
  }

  public updateAssets(request: express.Request, response: express.Response): void {
    void ApiAssets.updateAssets(request, response);
  }

  public listApiKeys(request: express.Request, response: express.Response): void {
    void ApiAdminKeys.listKeys(request, response);
  }

  public getApiKeyLimits(request: express.Request, response: express.Response): void {
    ApiAdminLimits.getLimits(request, response);
  }

  public createApiKey(request: express.Request, response: express.Response): void {
    void ApiAdminKeys.createKey(request, response);
  }

  public updateApiKey(request: express.Request, response: express.Response): void {
    void ApiAdminKeys.updateKey(request, response);
  }

  public revokeApiKey(request: express.Request, response: express.Response): void {
    void ApiAdminKeys.revokeKey(request, response);
  }

  public getGeneratedImage(request: express.Request, response: express.Response): void {
    void ApiAssets.getGeneratedImage(request, response);
  }

  public getAsset(request: express.Request, response: express.Response): void {
    void ApiAssets.getAsset(request, response);
  }

  public getItems(request: express.Request, response: express.Response): void {
    void ApiAssets.getItems(request, response);
  }

  public getDailyMiniGame(request: express.Request, response: express.Response): void {
    void ApiMiniGame.getDailyMiniGame(request, response);
  }

  public getAutoCompletePlayerNames(request: express.Request, response: express.Response): void {
    void ApiMiniGame.getAutoCompletePlayerNames(request, response);
  }

  public submitMiniGameGuess(request: express.Request, response: express.Response): void {
    void ApiMiniGame.submitMiniGameGuess(request, response);
  }

  public getLanguage(request: express.Request, response: express.Response): void {
    void ApiAssets.getLanguage(request, response);
  }

  public getGrandTournamentEvents(request: express.Request, response: express.Response): void {
    void ApiGrandTournament.getAlliances(request, response);
  }

  public getGlobalRankingPlayers(request: express.Request, response: express.Response): void {
    void ApiGlobalRanking.getPlayers(request, response);
  }

  public getGlobalRankingAlliances(request: express.Request, response: express.Response): void {
    void ApiGlobalRanking.getAlliances(request, response);
  }

  public getGrandTournamentEventDates(request: express.Request, response: express.Response): void {
    void ApiGrandTournament.getEventDates(request, response);
  }

  public getGrandTournamentAllianceAnalysis(request: express.Request, response: express.Response): void {
    void ApiGrandTournament.getAllianceAnalysis(request, response);
  }

  public searchGrandTournamentDataByAllianceName(request: express.Request, response: express.Response): void {
    void ApiGrandTournament.searchAlliances(request, response);
  }

  public getRiftRaidEventDates(request: express.Request, response: express.Response): void {
    void ApiRiftRaid.getEventDates(request, response);
  }

  public getRiftRaidAlliances(request: express.Request, response: express.Response): void {
    void ApiRiftRaid.getAlliances(request, response);
  }

  public searchRiftRaidAlliances(request: express.Request, response: express.Response): void {
    void ApiRiftRaid.searchAlliances(request, response);
  }

  public getRiftRaidAllianceAnalysis(request: express.Request, response: express.Response): void {
    void ApiRiftRaid.getAllianceAnalysis(request, response);
  }

  public getKingdomsLeagueSeasons(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeague.getSeasons(request, response);
  }

  public getKingdomsLeaguePlayers(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeague.getPlayers(request, response);
  }

  public getKingdomsLeagueAlliances(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeague.getAlliances(request, response);
  }

  public getKingdomsLeaguePlayersExport(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeague.getPlayersExport(request, response);
  }

  public getKingdomsLeagueAlliancesExport(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeague.getAlliancesExport(request, response);
  }

  public getKingdomsLeagueGlobalDays(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeagueGlobal.getDays(request, response);
  }

  public getKingdomsLeagueGlobalPlayers(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeagueGlobal.getPlayers(request, response);
  }

  public getKingdomsLeagueGlobalAlliances(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeagueGlobal.getAlliances(request, response);
  }

  public getKingdomsLeaguePlayerHistory(request: express.Request, response: express.Response): void {
    void ApiKingdomsLeague.getPlayerHistory(request, response);
  }

  public getAllianceTournamentStandings(request: express.Request, response: express.Response): void {
    void ApiAllianceTournaments.getLatestStandings(request, response);
  }

  public getEventFeed(request: express.Request, response: express.Response): void {
    void ApiEventFeed.getFeed(request, response);
  }

  public getEvents(request: express.Request, response: express.Response): void {
    void ApiEvents.getEvents(request, response);
  }

  public getLiveOuterRealmsRanking(request: express.Request, response: express.Response): void {
    void ApiEvents.getLiveOuterRealmsRanking(request, response);
  }

  public getLiveOuterRealmsExport(request: express.Request, response: express.Response): void {
    void ApiEvents.getLiveOuterRealmsExport(request, response);
  }

  public getLiveOuterRealmsRankingSpecificPlayer(request: express.Request, response: express.Response): void {
    void ApiEvents.getLiveOuterRealmsRankingSpecificPlayer(request, response);
  }

  public getEventByPlayerId(request: express.Request, response: express.Response): void {
    void ApiEvents.getEventByPlayerId(request, response);
  }

  public getEventPlayers(request: express.Request, response: express.Response): void {
    void ApiEvents.getEventPlayers(request, response);
  }

  public getWoaEventDataByEvent(request: express.Request, response: express.Response): void {
    void ApiEvents.getWoaEventDataByEvent(request, response);
  }

  public getWoaEventDataById(request: express.Request, response: express.Response): void {
    void ApiEvents.getWoaEventDataById(request, response);
  }

  public getWoaEventsByPlayerId(request: express.Request, response: express.Response): void {
    void ApiEvents.getWoaEventsByPlayerId(request, response);
  }

  public getAquamarinePointsByPlayerId(request: express.Request, response: express.Response): void {
    void ApiEvents.getAquamarinePointsByPlayerId(request, response);
  }

  public getAquamarinePointsData(request: express.Request, response: express.Response): void {
    void ApiEvents.getAquamarinePointsData(request, response);
  }

  public getStormyIslesLeaderboard(request: express.Request, response: express.Response): void {
    void ApiEvents.getStormyIslesLeaderboard(request, response);
  }

  public getWoaEventList(request: express.Request, response: express.Response): void {
    void ApiEvents.getWoaEventList(request, response);
  }

  public getDataEventType(request: express.Request, response: express.Response): void {
    void ApiEvents.getDataEventType(request, response);
  }

  public getOffers(request: express.Request, response: express.Response): void {
    void ApiOffers.getOffers(request, response);
  }

  public getOfferHistory(request: express.Request, response: express.Response): void {
    void ApiOfferHistory.getOfferHistory(request, response);
  }

  public getPastOffers(request: express.Request, response: express.Response): void {
    void ApiOfferHistory.getPastOffers(request, response);
  }

  public getPlayersUpdatesByAlliance(request: express.Request, response: express.Response): void {
    void ApiUpdates.getPlayersUpdatesByAlliance(request, response);
  }

  public getNamesUpdates(request: express.Request, response: express.Response): void {
    void ApiUpdates.getNamesUpdates(request, response);
  }

  public getAlliancesUpdates(request: express.Request, response: express.Response): void {
    void ApiUpdates.getAlliancesUpdates(request, response);
  }

  public getDungeons(request: express.Request, response: express.Response): void {
    void ApiDungeons.getDungeons(request, response);
  }

  public getDungeonsMeta(request: express.Request, response: express.Response): void {
    void ApiDungeons.getDungeonsMeta(request, response);
  }

  public getDungeonAttackers(request: express.Request, response: express.Response): void {
    void ApiDungeons.getDungeonAttackers(request, response);
  }

  public getDungeonsByPlayerId(request: express.Request, response: express.Response): void {
    void ApiDungeons.getDungeonsByPlayer(request, response);
  }

  public getStormForts(request: express.Request, response: express.Response): void {
    void ApiStorms.getStormForts(request, response);
  }

  public getStormIsles(request: express.Request, response: express.Response): void {
    void ApiStorms.getStormIsles(request, response);
  }

  public getStormMeta(request: express.Request, response: express.Response): void {
    void ApiStorms.getStormMeta(request, response);
  }

  public getServerMovements(request: express.Request, response: express.Response): void {
    void ApiServer.getMovements(request, response);
  }

  public getServerRenames(request: express.Request, response: express.Response): void {
    void ApiServer.getRenames(request, response);
  }

  public getServerStatistics(request: express.Request, response: express.Response): void {
    void ApiServer.getStatistics(request, response);
  }

  public getCartographyBySize(request: express.Request, response: express.Response): void {
    void ApiCartography.getCartographyBySize(request, response);
  }

  public getCartographyByAllianceName(request: express.Request, response: express.Response): void {
    void ApiCartography.getCartographyByAllianceName(request, response);
  }

  public getCastleById(request: express.Request, response: express.Response): void {
    // Queue the castle requests to avoid overloading the server with multiple requests at the same time
    this.castleQueueOf(String(request.params.castleId)).enqueue(request, response, ApiCastle.getCastleById);
  }

  public getCastleByPlayerName(request: express.Request, response: express.Response): void {
    this.castleQueueOf(String(request['code'] ?? '')).enqueue(request, response, ApiCastle.getCastleByPlayerName);
  }

  public getCastleByPlayerId(request: express.Request, response: express.Response): void {
    this.castleQueueOf(String(request.params.playerId)).enqueue(request, response, ApiCastle.getCastleByPlayerId);
  }

  public getRandomCastle(request: express.Request, response: express.Response): void {
    void ApiCastle.getRandomCastle(request, response);
  }

  public getCartographyByAllianceId(request: express.Request, response: express.Response): void {
    void ApiCartography.getCartographyByAllianceId(request, response);
  }

  public getAllianceByAllianceId(request: express.Request, response: express.Response): void {
    void ApiAlliances.getAllianceByAllianceId(request, response);
  }

  public getAllianceByAllianceName(request: express.Request, response: express.Response): void {
    void ApiAlliances.getAllianceByAllianceName(request, response);
  }

  public getAlliances(request: express.Request, response: express.Response): void {
    void ApiAlliances.getAlliances(request, response);
  }

  public getTopPlayersByPlayerId(request: express.Request, response: express.Response): void {
    // Legacy endpoint, disabled for now. May be re-enabled in the future if needed.
    response.status(ApiHelper.HTTP_NOT_FOUND).send({ error: 'This endpoint is not available.' });
  }

  public getPlayers(request: express.Request, response: express.Response): void {
    void ApiPlayers.getPlayers(request, response);
  }

  public getPlayersByPlayerName(request: express.Request, response: express.Response): void {
    void ApiPlayers.getPlayersByPlayerName(request, response);
  }

  public getPlayerSuggestions(request: express.Request, response: express.Response): void {
    void ApiSuggestions.getPlayerSuggestions(request, response);
  }

  public getAllianceSuggestions(request: express.Request, response: express.Response): void {
    void ApiSuggestions.getAllianceSuggestions(request, response);
  }

  public getPlayerBulkData(request: express.Request, response: express.Response): void {
    void ApiPlayers.getPlayerBulkData(request, response);
  }

  public getStatisticsByAllianceId(request: express.Request, response: express.Response): void {
    void ApiStatistics.getStatisticsByAllianceId(request, response);
  }

  public getPulsedStatisticsByAllianceId(request: express.Request, response: express.Response): void {
    void ApiStatistics.getPulsedStatisticsByAllianceId(request, response);
  }

  public getRankingByPlayerId(request: express.Request, response: express.Response): void {
    void ApiStatistics.getRankingByPlayerId(request, response);
  }

  public getStatisticsByPlayerId(request: express.Request, response: express.Response): void {
    void ApiStatistics.getStatisticsByPlayerId(request, response);
  }

  public getStatisticsSummaryByPlayerId(request: express.Request, response: express.Response): void {
    void ApiStatistics.getStatisticsSummaryByPlayerId(request, response);
  }

  public getEventOccurrencesByPlayerId(request: express.Request, response: express.Response): void {
    void ApiStatistics.getEventOccurrencesByPlayerId(request, response);
  }

  public getStatisticsByPlayerIdAndEventNameAndDuration(request: express.Request, response: express.Response): void {
    void ApiStatistics.getStatisticsByPlayerIdAndEventNameAndDuration(request, response);
  }

  public getPlayersExport(request: express.Request, response: express.Response): void {
    void ApiExport.getPlayersExport(request, response);
  }

  public getAlliancesExport(request: express.Request, response: express.Response): void {
    void ApiExport.getAlliancesExport(request, response);
  }

  public getCastlesExport(request: express.Request, response: express.Response): void {
    void ApiExport.getCastlesExport(request, response);
  }

  public getChanges(request: express.Request, response: express.Response): void {
    void ApiChanges.getChanges(request, response);
  }

  public getPlayerProfile(request: express.Request, response: express.Response): void {
    void ApiProfiles.getPlayerProfile(request, response);
  }

  public getAllianceActivity(request: express.Request, response: express.Response): void {
    void ApiAllianceActivity.getAllianceActivity(request, response);
  }

  public getPlayerVicinity(request: express.Request, response: express.Response): void {
    void ApiVicinity.getPlayerVicinity(request, response);
  }

  public getPlayerLiveLoot(request: express.Request, response: express.Response): void {
    void ApiLiveLoot.getPlayerLiveLoot(request, response);
  }

  public getMostViewedPlayers(request: express.Request, response: express.Response): void {
    void ApiMostViewed.getMostViewedPlayers(request, response);
  }

  public getLiveLootRanking(request: express.Request, response: express.Response): void {
    void ApiLiveLoot.getLiveLootRanking(request, response);
  }

  public getAllianceProfile(request: express.Request, response: express.Response): void {
    void ApiProfiles.getAllianceProfile(request, response);
  }

  public getPlayerSeoHead(request: express.Request, response: express.Response): void {
    void ApiSeo.getPlayerHead(request, response);
  }

  public getAllianceSeoHead(request: express.Request, response: express.Response): void {
    void ApiSeo.getAllianceHead(request, response);
  }

  public getPageSeoHead(request: express.Request, response: express.Response): void {
    void ApiSeoPages.getPageHead(request, response);
  }

  public getPlayerShareCard(request: express.Request, response: express.Response): void {
    void ApiSeo.getPlayerCard(request, response);
  }

  public getAllianceShareCard(request: express.Request, response: express.Response): void {
    void ApiSeo.getAllianceCard(request, response);
  }

  public getChronicle(request: express.Request, response: express.Response): void {
    void ApiChronicle.getChronicle(request, response);
  }

  public getChronicleShareCard(request: express.Request, response: express.Response): void {
    void ApiChronicle.getCard(request, response);
  }

  public getChronicleSeoHead(request: express.Request, response: express.Response): void {
    void ApiChronicle.getHead(request, response);
  }

  public getDatasetsIndex(request: express.Request, response: express.Response): void {
    void ApiDatasets.getIndex(request, response);
  }

  public getDatasetFile(request: express.Request, response: express.Response): void {
    void ApiDatasets.getFile(request, response);
  }

  public getReleaseNotes(request: express.Request, response: express.Response): void {
    ApiReleaseNotes.getReleaseNotes(request, response);
  }

  public getGameUpdates(request: express.Request, response: express.Response): void {
    void ApiGameUpdates.getUpdates(request, response);
  }

  public getGameUpdate(request: express.Request, response: express.Response): void {
    void ApiGameUpdates.getUpdate(request, response);
  }

  public getVideos(request: express.Request, response: express.Response): void {
    void ApiVideos.getVideos(request, response);
  }

  public getVideoThumbnail(request: express.Request, response: express.Response): void {
    void ApiVideos.getThumbnail(request, response);
  }

  public getReleaseNotesShareCard(request: express.Request, response: express.Response): void {
    void ApiSeoReleaseNotes.getCard(request, response);
  }

  public getLiveEvents(request: express.Request, response: express.Response): void {
    void ApiEventThresholds.getLiveEvents(request, response);
  }

  public getEventThresholds(request: express.Request, response: express.Response): void {
    void ApiEventThresholds.getThresholds(request, response);
  }

  public getRealtimeOverview(request: express.Request, response: express.Response): void {
    void ApiRealtimeEvents.getOverview(request, response);
  }

  public getRealtimeRanking(request: express.Request, response: express.Response): void {
    void ApiRealtimeEvents.getRanking(request, response);
  }

  public searchRealtimePlayer(request: express.Request, response: express.Response): void {
    void ApiRealtimeEvents.searchPlayer(request, response);
  }

  public getRealtimeHourly(request: express.Request, response: express.Response): void {
    void ApiRealtimeEvents.getHourly(request, response);
  }

  public getRealtimeOccurrences(request: express.Request, response: express.Response): void {
    void ApiRealtimeEvents.getOccurrences(request, response);
  }

  public getRealtimeWorldRanking(request: express.Request, response: express.Response): void {
    void ApiRealtimeWorld.getRanking(request, response);
  }

  public getRealtimeWorldHallOfFame(request: express.Request, response: express.Response): void {
    void ApiRealtimeWorld.getHallOfFame(request, response);
  }

  public getEventPodiumCard(request: express.Request, response: express.Response): void {
    void ApiEventPodium.getCard(request, response);
  }

  public getPlayersBulk(request: express.Request, response: express.Response): void {
    void ApiBulk.getPlayersBulk(request, response);
  }

  public getAlliancesBulk(request: express.Request, response: express.Response): void {
    void ApiBulk.getAlliancesBulk(request, response);
  }

  private castleQueueOf(idOrCode: string): QueueService {
    const lane = /^\d{3,}$/.test(idOrCode) ? idOrCode.slice(-3) : 'unknown';
    let queue = this.castleQueues.get(lane);
    if (!queue) {
      queue = new QueueService();
      this.castleQueues.set(lane, queue);
    }
    return queue;
  }
}
