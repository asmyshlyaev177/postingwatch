/**
 * Pages share the search browser, while a profile rotation relaunches it and kills
 * every tab: a rotation waits for the other pages to leave, and holds new ones back.
 */
export class SearchBrowserGate {
  private _active = 0;
  private _rotation: Promise<boolean> | null = null;
  private _onDrained: (() => void) | null = null;

  async enter(): Promise<void> {
    while (this._rotation) await this._rotation.catch(() => {});
    this._active++;
  }

  leave(): void {
    this._active--;
    if (this._active === 0) this._onDrained?.();
  }

  /**
   * Runs `switchProfile` once no other page is reading. A page rotating while another
   * already is joins that rotation, since its own tab dies in it too; true means reconnect.
   */
  async rotate(switchProfile: () => Promise<boolean>): Promise<boolean> {
    this.leave();
    this._rotation ??= this._drainThen(switchProfile).finally(() => {
      this._rotation = null;
    });
    try {
      return await this._rotation;
    } finally {
      this._active++;
    }
  }

  private async _drainThen(switchProfile: () => Promise<boolean>): Promise<boolean> {
    if (this._active > 0) await new Promise<void>((resolve) => (this._onDrained = resolve));
    this._onDrained = null;
    return switchProfile();
  }
}
