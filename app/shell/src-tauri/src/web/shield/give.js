// Runs in one of the ad blocker's own pages (`engine.rs`) and gives it what the person chose, with
// the messages its own popup and settings page send. Says which lists it then has.
async (want) => {
  const tell = (m) => chrome.runtime.sendMessage(m);
  // For what always has an answer. In WebKit there is none while its worker has yet to start.
  const ask = async (m) => {
    for (let i = 0; i < 80; i++) {
      const said = await tell(m);
      if (said !== undefined) return said;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`no answer to ${m.what}`);
  };
  const dnr = chrome.declarativeNetRequest;
  // On a Mac the app itself has nothing stopped on a site that is left alone and on a machine at
  // home, page by page (`left_alone`): WebKit takes many seconds for any rule that is new.
  const webkit = location.protocol === "webkit-extension:";
  const same = (a, b) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

  const lists = new Set((await ask({ what: "getDefaultConfig" })).rulesets);
  for (const [id, on] of Object.entries(want.lists)) on ? lists.add(id) : lists.delete(id);
  const known = new Set((await ask({ what: "getRulesetDetails" })).map((d) => d.id));
  const enabledRulesets = [...lists].filter((id) => known.has(id));
  if (!same(await ask({ what: "getEnabledRulesets" }), enabledRulesets)) await tell({ what: "applyRulesets", enabledRulesets });

  const had = await ask({ what: "getFilteringModeDetails" });
  const modes = { none: want.none, basic: want.basic, optimal: ["all-urls"], complete: want.complete };
  if (Object.keys(modes).some((k) => !same(had[k], modes[k]))) {
    await tell({ what: "setFilteringModeDetails", modes });
    if (webkit) return await ask({ what: "getEnabledRulesets" });
    // It does not wait for the engine to have this one.
    const TRUSTED = 8000000;
    for (let i = 0; i < 40; i++) {
      const [rule] = await dnr.getDynamicRules({ ruleIds: [TRUSTED] });
      if (same(rule?.condition.requestDomains ?? [], modes.none)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  if (webkit) return await ask({ what: "getEnabledRulesets" });

  // It knows sites by name only, and a home network is mostly addresses: a rule of our own, with a
  // number it leaves alone (its lists are below 5 000 000, its sites 8 000 000 and the one after,
  // the person's own rules from 9 000 000).
  const HOME = 8500000;
  const home = {
    id: HOME,
    priority: 2100000,
    action: { type: "allowAllRequests" },
    condition: {
      resourceTypes: ["main_frame"],
      regexFilter: `^https?://([0-9.]+|\\[[^/]+\\]|[^/.:]+|[^/:]+\\.(${want.ends.join("|").replaceAll(".", "\\.")}))(:[0-9]+)?/`,
      ...(want.home.length ? { excludedRequestDomains: want.home } : {}),
    },
  };
  await dnr.updateDynamicRules({ removeRuleIds: [HOME], addRules: [home] });
  return await ask({ what: "getEnabledRulesets" });
}
