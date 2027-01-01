//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

/** Runs one named task at a time in the background */
export class ExclusiveTask {
  private owner: string | null = null;

  public get runningFor(): string | null {
    return this.owner;
  }

  public start(owner: string, work: () => Promise<void>, onError: (error: unknown) => void): boolean {
    if (this.owner !== null) return false;
    this.owner = owner;
    void work()
      .catch(onError)
      .finally(() => {
        this.owner = null;
      });
    return true;
  }
}
