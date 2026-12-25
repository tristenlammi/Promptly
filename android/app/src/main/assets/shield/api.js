/* global ExtensionAPI, WebExtensionPolicy, Services, Ci */
"use strict";

// uBlock Origin has no way for the browser around it to say "not on this site" or to ask what
// it blocked: only its own panel can. This asks its background page the same things that panel
// does. It comes with the app, is only loaded by it, and no web page can reach it.

const UBLOCK = "uBlock0@raymondhill.net";

/* eslint-disable no-undef */
function inside() {
  const found = (url) => {
    const u = content.wrappedJSObject.µBlock;
    let best = null;
    for (const store of u.pageStores.values()) {
      if (store.rawURL !== url) continue;
      if (!best || store.counts.blocked.any > best.counts.blocked.any) best = store;
    }
    return best;
  };
  const answer = {
    // Which sites are left alone. The list is ours alone to keep: it is given whole each time.
    trust(arg) {
      const u = content.wrappedJSObject.µBlock;
      if (!u.readyToFilter) return "";
      const lines = [...u.defaultTrustedSiteDirectives, ...JSON.parse(arg)];
      u.trustedSites.fromLines(Cu.cloneInto(lines, content));
      u.saveWhitelist();
      return "ok";
    },
    count(arg) {
      const store = found(arg);
      if (!store) return "";
      const hosts = [];
      for (const h of store.hostnameDetailsMap.values()) {
        if (h.counts.blocked.any > 0) hosts.push([h.hostname, h.counts.blocked.any]);
      }
      hosts.sort((a, b) => b[1] - a[1]);
      return JSON.stringify({ count: store.counts.blocked.any, hosts: hosts.slice(0, 40) });
    },
  };
  addMessageListener("PromptlyShield:Ask", ({ data }) => {
    let text = "";
    try {
      text = String(answer[data.what](data.arg));
    } catch {
      // Another version of uBlock Origin may look different inside.
    }
    sendAsyncMessage("PromptlyShield:Answer", { id: data.id, text });
  });
}
/* eslint-enable no-undef */

const SCRIPT = "data:application/javascript;charset=utf-8," + encodeURIComponent(`(${inside})()`);

// The engine's own tracking protection is off on these sites too. It looks for them as https,
// whatever the page is, which GeckoView's own call for this doesn't do.
function leaveAlone(sites) {
  for (const [type, id, until] of [
    ["trackingprotection", 0, Ci.nsIPermissionManager.EXPIRE_NEVER],
    ["trackingprotection-pb", 1, Ci.nsIPermissionManager.EXPIRE_SESSION],
  ]) {
    Services.perms.removeByType(type);
    for (const site of sites) {
      const uri = Services.io.newURI(site.replace(/^http:/, "https:"));
      const who = Services.scriptSecurityManager.createContentPrincipal(uri, { privateBrowsingId: id });
      Services.perms.addFromPrincipal(who, type, Services.perms.ALLOW_ACTION, until);
    }
  }
  return "ok";
}

this.shield = class extends ExtensionAPI {
  getAPI() {
    let next = 1;
    let known = null;
    const waiting = new Map();
    const heard = ({ data }) => {
      waiting.get(data.id)?.(data.text);
      waiting.delete(data.id);
    };
    const page = () => {
      const extension = WebExtensionPolicy.getByID(UBLOCK)?.extension;
      for (const view of extension?.views ?? []) {
        if (view.viewType === "background" && view.xulBrowser) return view.xulBrowser.messageManager;
      }
      return null;
    };
    return {
      shield: {
        async run(what, arg) {
          if (what === "engine") return leaveAlone(JSON.parse(arg));
          const mm = page();
          if (!mm) return "";
          if (mm !== known) {
            known = mm;
            mm.addMessageListener("PromptlyShield:Answer", heard);
            mm.loadFrameScript(SCRIPT, false);
          }
          const id = next++;
          return new Promise((done) => {
            waiting.set(id, done);
            mm.sendAsyncMessage("PromptlyShield:Ask", { id, what, arg });
          });
        },
      },
    };
  }
};
