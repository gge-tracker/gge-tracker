import swaggerJsdoc from 'swagger-jsdoc';
import fs from 'node:fs';

export const options = {
  failOnErrors: true,
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'gge-tracker.com API',
      version: '26.04.07-beta',
      description: `**API documentation for gge-tracker.com**
                A service that provides statistics and updates for the game Goodgame Empire.
                This API is designed to be used by developers and enthusiasts who want to integrate gge-tracker.com data into their applications or services.

                ## Partners

                **API keys.** Anonymous access needs no key and keeps its limit (see the X-RateLimit-* headers).
                An integration that needs more sends \`X-Api-Key: ggt_...\` on every request: the key carries its
                own limit, reported by the same headers, and names the integration in our monitoring. Request one
                on Discord (https://discord.gg/eb6WSHQqYh) or at contact@gge-tracker.com. A revoked or mistyped key
                is answered \`401\` with code \`INVALID_API_KEY\`, never silently downgraded. Keep it server side.

                **Card images.** \`/assets/og/player/{playerId}.jpg\` and \`/assets/og/alliance/{allianceId}.jpg\`
                are 1200x630 images made for embeds. Attach them rather than rebuilding one.

                **Link back.** Every entity has a stable page: \`https://gge-tracker.com/player/{playerId}\` and
                \`https://gge-tracker.com/alliance/{allianceId}\`. Add \`?utm_source=<your-integration>\` to the links
                you render, so the visits you send can be counted and credited.

                ## Fair use

                **Limits without a key**: 30 requests per 5 seconds and 25,000 a day.
                \`/castle/analysis\`, \`/castle/player\` and \`/castle/search\` send a live command to the game on a
                cache miss, so they also count against 60 calls a minute and 600 a day. An analysis of an outer kingdom
                (\`kingdomId\` 1 to 3) has its own, smaller budget: 30 a minute and 300 a day. With a key there is no
                daily request quota.

                **Past a limit** the API answers \`429\` with a \`Retry-After\` header. The body's \`code\` is
                \`DAILY_QUOTA_EXCEEDED\` or \`GAME_COMMAND_QUOTA_EXCEEDED\` for the two quotas. Wait as long as it says
                before calling again.

                **Mirroring or archiving.** \`/datasets\` lists one compressed file per server and UTC day: every
                player, every alliance, and each player's 24 hourly readings of might, loot and glory. A file is one
                request, never changes once written and is kept few days, so a daily download replaces every per-player call.

                **Reading a whole server.** Do not request players one at a time. \`/export/players\`,
                \`/export/alliances\` and \`/export/castles\` serve up to 5,000 rows a page, \`/changes\` lists what moved
                since your last read, and \`/bulk/players\` and \`/bulk/alliances\` read up to 500 ids in one call. Export,
                profile and bulk answers carry an \`ETag\`: send it back in \`If-None-Match\` and an unchanged answer
                costs a \`304\`.
                `.replaceAll(/^ +/gm, ''),
      license: {
        name: 'MIT',
        url: 'https://opensource.org/licenses/MIT',
      },
      contact: {
        name: 'GGE Tracker',
        url: 'https://www.gge-tracker.com',
        email: 'contact@gge-tracker.com',
      },
    },
    servers: [
      {
        url: 'https://api.gge-tracker.com/api/v1',
        description: 'gge-tracker API latest version',
      },
    ],
    components: {
      securitySchemes: {
        ApiKey: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Api-Key',
          description: 'Optional partner key. Raises the rate limit; absent, the anonymous limit applies',
        },
      },
      parameters: {
        EventGame: {
          name: 'game',
          in: 'query',
          description:
            'Which game the event belongs to. Goodgame Empire and Empire: Four Kingdoms run separate events, numbered separately',
          required: false,
          schema: {
            type: 'string',
            enum: ['ep', 'e4k'],
            default: 'ep',
          },
        },
        RankingGame: {
          name: 'game',
          in: 'query',
          description:
            'Which universe to read. Goodgame Empire (with its partner and WORLD servers) and Empire: Four Kingdoms run separate rankings. Defaults to the universe of the gge-server header',
          required: false,
          schema: {
            type: 'string',
            enum: ['ep', 'e4k'],
          },
        },
        GgeServerHeader: {
          name: 'gge-server',
          in: 'header',
          description: 'Specifies the GGE server (database) to query',
          required: true,
          schema: {
            type: 'string',
            example: 'DE1',
          },
        },
        PlayerId: {
          name: 'playerId',
          in: 'path',
          required: true,
          description: 'The unique ID of the player',
          schema: {
            type: 'string',
          },
        },
        AllianceId: {
          name: 'allianceId',
          in: 'path',
          required: true,
          description: 'The unique ID of the alliance',
          schema: {
            type: 'string',
          },
        },
        OuterRealmsPlayerName: {
          name: 'player_name',
          in: 'query',
          required: false,
          description: 'Players whose name contains this text (case-insensitive)',
          schema: { type: 'string', maxLength: 50 },
        },
        OuterRealmsServer: {
          name: 'server',
          in: 'query',
          required: false,
          description: 'Only players of these servers, comma-separated codes listed in `servers` (FR1,DE1)',
          schema: { type: 'string', example: 'FR1,DE1' },
        },
        OuterRealmsMinLevel: {
          name: 'min_level',
          in: 'query',
          required: false,
          description: 'Minimum total level, level plus legendary level (70/20 is 90)',
          schema: { type: 'integer', minimum: 0, maximum: 2000 },
        },
        OuterRealmsMaxLevel: {
          name: 'max_level',
          in: 'query',
          required: false,
          description: 'Maximum total level, level plus legendary level',
          schema: { type: 'integer', minimum: 0, maximum: 2000 },
        },
        OuterRealmsMinMight: {
          name: 'min_might',
          in: 'query',
          required: false,
          description: 'Minimum might in the realm',
          schema: { type: 'integer', minimum: 0 },
        },
        OuterRealmsMaxMight: {
          name: 'max_might',
          in: 'query',
          required: false,
          description: 'Maximum might in the realm',
          schema: { type: 'integer', minimum: 0 },
        },
        OuterRealmsMinScore: {
          name: 'min_score',
          in: 'query',
          required: false,
          description: 'Minimum event score',
          schema: { type: 'integer', minimum: 0 },
        },
        OuterRealmsMaxScore: {
          name: 'max_score',
          in: 'query',
          required: false,
          description: 'Maximum event score',
          schema: { type: 'integer', minimum: 0 },
        },
        OuterRealmsMinRank: {
          name: 'min_rank',
          in: 'query',
          required: false,
          description: 'Best rank to include (10 starts at the 10th player)',
          schema: { type: 'integer', minimum: 0 },
        },
        OuterRealmsMaxRank: {
          name: 'max_rank',
          in: 'query',
          required: false,
          description: 'Worst rank to include (100 stops at the 100th player)',
          schema: { type: 'integer', minimum: 0 },
        },
        OuterRealmsActive: {
          name: 'active',
          in: 'query',
          required: false,
          description: 'With 1, only players whose score rose since the previous reading',
          schema: { type: 'integer', enum: [0, 1] },
        },
        OuterRealmsMovement: {
          name: 'movement',
          in: 'query',
          required: false,
          description: 'Rank change since the previous reading: up (climbed), down (fell) or steady',
          schema: { type: 'string', enum: ['up', 'down', 'steady'] },
        },
        OuterRealmsNear: {
          name: 'near',
          in: 'query',
          required: false,
          description:
            'Only castles within radius of these map coordinates, as x,y. Adds a distance field to each player',
          schema: { type: 'string', example: '555,678' },
        },
        OuterRealmsRadius: {
          name: 'radius',
          in: 'query',
          required: false,
          description: 'Radius around near, in map tiles (default 50)',
          schema: { type: 'integer', minimum: 1, maximum: 1500 },
        },
        OuterRealmsOrderBy: {
          name: 'order_by',
          in: 'query',
          required: false,
          description: 'Sort field (default rank). distance needs near',
          schema: {
            type: 'string',
            enum: ['rank', 'score', 'might', 'level', 'score_diff', 'rank_diff', 'player_name', 'distance'],
          },
        },
        OuterRealmsOrderDir: {
          name: 'order_dir',
          in: 'query',
          required: false,
          description: 'Sort direction. Defaults to asc for rank, player_name and distance, desc otherwise',
          schema: { type: 'string', enum: ['asc', 'desc'] },
        },
        IfNoneMatch: {
          name: 'If-None-Match',
          in: 'header',
          required: false,
          description:
            'ETag returned by a previous call to this route with the same parameters. A matching value answers 304 with an empty body, which is how a poller avoids re-downloading a collection the hourly fill has not touched',
          schema: {
            type: 'string',
          },
        },
        ExportCursor: {
          name: 'cursor',
          in: 'query',
          required: false,
          description:
            'Opaque position returned as page.next_cursor by the previous page. Omit it to start at the beginning. Cursors name the last row that was read rather than a row count, so a page boundary survives the hourly rewrite of the collection',
          schema: {
            type: 'string',
          },
        },
        ExportLimit: {
          name: 'limit',
          in: 'query',
          required: false,
          description: 'Rows per page, 1 to 5000',
          schema: {
            type: 'integer',
            minimum: 1,
            maximum: 5000,
            default: 1000,
          },
        },
        ExportFormat: {
          name: 'format',
          in: 'query',
          required: false,
          description:
            'json returns the envelope below. ndjson returns one JSON object per line with the paging information moved to the X-Next-Cursor, X-Has-More and X-Item-Count headers. Accept: application/x-ndjson selects the same thing',
          schema: {
            type: 'string',
            enum: ['json', 'ndjson'],
            default: 'json',
          },
        },
        RiftRaidDate: {
          name: 'date',
          in: 'query',
          required: true,
          description: 'Hour of the Rift Tournament snapshot (ISO 8601, hour precision), as listed by /rift-raid/dates',
          schema: {
            type: 'string',
            example: '2026-09-19T17:00:00.000Z',
          },
        },
      },
      schemas: {
        KeysetPage: {
          type: 'object',
          description: 'Paging state for a cursor-paged collection',
          properties: {
            count: { type: 'integer', description: 'Rows in this page', example: 1000 },
            limit: { type: 'integer', description: 'Rows this page was allowed to carry', example: 1000 },
            has_more: { type: 'boolean', description: 'Whether another page follows', example: true },
            next_cursor: {
              type: 'string',
              nullable: true,
              description: 'Pass back as the cursor parameter to read the next page. Null on the last page',
            },
          },
        },
        ErrorResponse: {
          type: 'object',
          properties: {
            error: {
              type: 'string',
              description: 'Human-readable description. The wording may change between releases',
              example: 'Invalid player ID',
            },
            code: {
              type: 'string',
              description: 'Stable machine-readable identifier for this error. Branch on this, not on the message',
              example: 'INVALID_PLAYER_ID',
            },
          },
        },
        RiftRaidAlliance: {
          type: 'object',
          properties: {
            alliance_id: {
              type: 'integer',
              nullable: true,
              description:
                'Alliance id carrying the GGE Tracker server code, ending in 999 when the server is not tracked',
            },
            alliance_name: { type: 'string' },
            server: { type: 'string', nullable: true },
            rank: { type: 'integer', description: 'Rank inside the subdivision' },
            score: { type: 'integer' },
            division: { type: 'integer', description: '1 (Copper) to 6 (Diamond)' },
            subdivision: { type: 'integer' },
            projected_division: {
              type: 'integer',
              nullable: true,
              description: 'The division this rank leads to at the end of the event, null when the round is not known',
            },
          },
        },
        DivisionRound: {
          type: 'object',
          nullable: true,
          description:
            "The game's division rules for this event, null when the round is not known. promotes and demotes are indexed by division, the first entry being division 1. In a qualification round, promotes counts the places of the single ranking each division receives",
          properties: {
            id: { type: 'integer', example: 2 },
            type: { type: 'string', enum: ['qualification', 'normal', 'adjustment'] },
            promotes: { type: 'array', items: { type: 'integer' }, example: [6, 4, 3, 3, 0] },
            demotes: { type: 'array', items: { type: 'integer' }, example: [0, 12, 8, 9, 3] },
          },
        },
        TournamentStanding: {
          type: 'object',
          nullable: true,
          properties: {
            event_id: { type: 'integer', description: 'Event identifier, counted per universe' },
            division: { type: 'integer' },
            subdivision: { type: 'integer' },
            rank: { type: 'integer', description: 'Rank inside the subdivision' },
            score: { type: 'integer' },
            date: {
              type: 'string',
              description: 'Snapshot hour, ISO 8601 in UTC',
              example: '2026-01-01T00:00:00.000Z',
            },
          },
        },
        RealtimeRankingRow: {
          type: 'object',
          required: ['rank', 'points', 'player_id', 'player_name', 'tracked', 'gained_since_reading', 'past'],
          properties: {
            rank: { type: 'integer', description: 'Rank in the bracket (live) or among the filtered readers (hourly)' },
            overall_rank: { type: 'integer', nullable: true, description: 'Hourly only: rank among every participant' },
            points: { type: 'number' },
            player_id: { type: 'string', description: 'Player ID carrying its server code' },
            player_name: { type: 'string' },
            level: { type: 'integer', nullable: true },
            legendary_level: { type: 'integer', nullable: true },
            might: { type: 'number', nullable: true },
            alliance_id: { type: 'string', nullable: true },
            alliance_name: { type: 'string', nullable: true },
            castle: {
              type: 'object',
              nullable: true,
              description: 'Live only: the main castle in the green kingdom',
              properties: { x: { type: 'integer' }, y: { type: 'integer' } },
            },
            tracked: { type: 'boolean', description: 'Whether GGE Tracker has a player page for this player' },
            gained_since_reading: {
              type: 'number',
              nullable: true,
              description: 'Live: points since the last stored hourly reading. Hourly: points since the reading before',
            },
            progress: {
              type: 'object',
              nullable: true,
              description: 'Live only, while the event runs: the stored readings of this occurrence',
              properties: {
                last_reading_at: { type: 'string', format: 'date-time' },
                last_reading_points: { type: 'number' },
                points_per_hour: { type: 'number', nullable: true },
                pace_since: { type: 'string', format: 'date-time', nullable: true },
                series: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { at: { type: 'string', format: 'date-time' }, points: { type: 'number' } },
                  },
                },
              },
            },
            past: {
              type: 'object',
              nullable: true,
              description: 'Best score and attendance over the last completed occurrences',
              properties: {
                best_points: { type: 'number' },
                occurrences_played: { type: 'integer' },
                occurrences_count: { type: 'integer' },
              },
            },
          },
        },
        RealtimeOccurrencePeriod: {
          type: 'object',
          required: ['started_at', 'ended_at', 'running'],
          properties: {
            started_at: { type: 'string', format: 'date-time' },
            ended_at: { type: 'string', format: 'date-time', description: 'The last reading' },
            running: { type: 'boolean' },
          },
        },
        RealtimeOccurrence: {
          type: 'object',
          required: ['started_at', 'ended_at', 'running', 'readings'],
          properties: {
            started_at: { type: 'string', format: 'date-time' },
            ended_at: { type: 'string', format: 'date-time', description: 'The last reading' },
            running: { type: 'boolean' },
            readings: { type: 'array', items: { type: 'string', format: 'date-time' } },
          },
        },
        RealtimeWorldEdition: {
          type: 'object',
          required: ['started_at', 'ended_at', 'running', 'servers'],
          properties: {
            started_at: { type: 'string', format: 'date-time' },
            ended_at: { type: 'string', format: 'date-time', description: 'The last reading of any server' },
            running: { type: 'boolean' },
            servers: { type: 'integer', description: 'Servers that stored a reading of this edition' },
          },
        },
        RealtimeWorldRow: {
          type: 'object',
          required: ['rank', 'points', 'server', 'player_id', 'player_name', 'tracked'],
          properties: {
            rank: { type: 'integer' },
            server_rank: { type: 'integer', description: 'Rank among the players of the same server' },
            edition_started_at: {
              type: 'string',
              format: 'date-time',
              description: 'Hall of fame only: the edition of the best score',
            },
            points: { type: 'number' },
            server: { type: 'string', nullable: true },
            player_id: { type: 'string' },
            player_name: { type: 'string', nullable: true, description: 'Null for a player no longer tracked' },
            level: { type: 'integer', nullable: true },
            legendary_level: { type: 'integer', nullable: true },
            might: { type: 'number', nullable: true },
            might_all_time: { type: 'number', nullable: true },
            alliance_id: { type: 'string', nullable: true },
            alliance_name: { type: 'string', nullable: true },
            tracked: { type: 'boolean' },
          },
        },
        Pagination: {
          type: 'object',
          properties: {
            current_page: {
              type: 'integer',
              description: 'The current page number',
              example: 1,
            },
            total_pages: {
              type: 'integer',
              description: 'The total number of pages available',
              example: 10,
            },
            current_items_count: {
              type: 'integer',
              description: 'The number of items on the current page',
              example: 20,
            },
            total_items_count: {
              type: 'integer',
              description: 'The total number of items across all pages',
              example: 200,
            },
          },
        },
      },
      responses: {
        BadRequest: {
          description: 'Bad request - invalid or missing parameters',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  error: { type: 'string', example: 'Invalid request parameters' },
                },
              },
            },
          },
        },
        NotFound: {
          description: 'Not found - the requested resource does not exist',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  error: { type: 'string', example: 'Resource not found' },
                },
              },
            },
          },
        },
        InternalServerError: {
          description: 'Internal server error',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  error: { type: 'string', example: 'An error occurred during the request' },
                },
              },
            },
          },
        },
        RealtimeQuotaExceeded: {
          description: 'More than the allowed live ranking requests in one second; retry after Retry-After seconds',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
        },
        ServiceUnavailable: {
          description: 'A third-party service this route depends on did not answer',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  error: {
                    type: 'string',
                    example: 'The offers store is unreachable right now. Please try again later',
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  apis: ['./dist/api/main.js'],
};

export function buildOpenApiSpecification(apis: string[] = options.apis): Record<string, any> {
  return swaggerJsdoc({ ...options, apis, verbose: true }) as Record<string, any>;
}

if (require.main === module) {
  const sources = process.argv.slice(2);
  fs.mkdirSync('./dist', { recursive: true });
  fs.writeFileSync(
    './dist/documentation.json',
    JSON.stringify(buildOpenApiSpecification(sources.length > 0 ? sources : options.apis), null, 2),
  );
}
