//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

import { RankingPage } from './live-loot';

const PAGE_ATTEMPTS = 3;
const PAGE_RETRY_MS = 2000;

export interface PageReaderSteps {
  get(url: string): Promise<any>;
  sleep(ms: number): Promise<void>;
  now(): number;
  beforeEachCall(): Promise<void>;
}

function toPage(content: any, lt: number, bracket: number, readAt: number): RankingPage | null {
  if (!content || typeof content !== 'object') return null;
  if (content.LT !== undefined && Number(content.LT) !== lt) return null;
  if (content.LID !== undefined && Number(content.LID) !== bracket) return null;
  const ranked = Number(content.LR) || 0;
  const rows = content.L ?? [];
  if (!Array.isArray(rows) || (rows.length === 0 && ranked > 0)) return null;
  const readable = rows.every(
    (row) => Array.isArray(row) && Number.isFinite(Number(row[0])) && Number.isFinite(Number(row[1])) && row[2],
  );
  return readable ? { rows, ranked, readAt } : null;
}

export async function readRankingPage(
  steps: PageReaderSteps,
  serverUrl: string,
  lt: number,
  bracket: number,
  sv: number,
): Promise<RankingPage | null> {
  const url = encodeURI(`${serverUrl}hgh/"LT":${lt},"LID":${bracket},"SV":"${sv}"`);
  for (let attempt = 0; attempt < PAGE_ATTEMPTS; attempt++) {
    if (attempt > 0) await steps.sleep(PAGE_RETRY_MS);
    await steps.beforeEachCall();
    try {
      const data = await steps.get(url);
      const page = String(data?.return_code) === '0' ? toPage(data.content, lt, bracket, steps.now()) : null;
      if (page) return page;
    } catch {
      continue;
    }
  }
  return null;
}
