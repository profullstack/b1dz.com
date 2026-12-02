// The overlord's service worker. It opens the side panel from the toolbar
// button, runs the sign-in window (a panel or popup loses focus to it), and is
// the only place that refreshes tokens: refresh tokens rotate, so two pages
// refreshing at once would lock each other out.
import { refreshAuth, runtime, signInOAuth, signOut } from "./b1dz.js";

runtime.refresh = refreshAuth;

function setup() {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  } else {
    // No side panel in this browser: the same page opens as the toolbar popup.
    chrome.action.setPopup({ popup: "sidepanel.html?popup=1" }).catch(() => {});
  }
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
setup();

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    try {
      if (msg?.type === "signin") {
        await signInOAuth(msg.provider === "coinpay" ? "coinpay" : "b1dz");
        chrome.runtime.sendMessage({ type: "signed-in" }).catch(() => {});
        return reply({ ok: true });
      }
      if (msg?.type === "refresh") {
        await refreshAuth();
        return reply({ ok: true });
      }
      if (msg?.type === "signout") {
        await signOut();
        return reply({ ok: true });
      }
      reply({ ok: false, error: "unknown message" });
    } catch (e) {
      reply({ ok: false, error: e instanceof Error ? e.message : String(e), code: e?.code });
    }
  })();
  return true; // reply asynchronously
});
