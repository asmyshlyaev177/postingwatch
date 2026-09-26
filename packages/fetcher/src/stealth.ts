/**
 * Stealth shim for a REAL, headful Brave/Opera profile driven over CDP.
 *
 * It patches one artifact only: CDP and extension injection leak own-properties
 * onto the `navigator` INSTANCE, where real Chrome exposes them via
 * Navigator.prototype. Nothing else is stubbed, deliberately — see CLAUDE.md.
 */

import type CDP from 'chrome-remote-interface';

const BANNED_NAVIGATOR_OWN_PROPS = ['canShare', 'share'] as const;

// Serialized into the page, so BANNED is inlined as JSON rather than closed over.
const STEALTH_SCRIPT_TEMPLATE = `(() => {
  // addScriptToEvaluateOnNewDocument fires in EVERY frame. Patching globals
  // inside a third-party challenge frame (reCAPTCHA, Turnstile) breaks its
  // postMessage protocol and gets the token rejected. Reading window.top
  // cross-origin throws — that also means subframe.
  try { if (window.self !== window.top) return; } catch (_) { return; }

  // Injected own-props are configurable, so delete removes them outright and
  // restores Object.getOwnPropertyNames(navigator) === [] — unlike a
  // getOwnPropertyNames override, which leaves a patched-function trace.
  const nav = navigator;
  for (const k of __BANNED__) {
    try { delete nav[k]; } catch (_) {}
  }
})();`;

/**
 * Install the shim for every navigation on this target and force the tab to
 * report foreground/focused/visible.
 *
 * Both overrides fail silently on older Chromium builds. Must be called after
 * Page.enable() and before Page.navigate(). Why they are needed: CLAUDE.md.
 */
export async function installStealth(client: CDP.Client): Promise<void> {
  const source = STEALTH_SCRIPT_TEMPLATE.replace(
    '__BANNED__',
    JSON.stringify(BANNED_NAVIGATOR_OWN_PROPS),
  );
  await client.Page.addScriptToEvaluateOnNewDocument({ source });
  await client.Emulation.setFocusEmulationEnabled({ enabled: true }).catch(() => {});
  await client.Page.setWebLifecycleState({ state: 'active' }).catch(() => {});
}
