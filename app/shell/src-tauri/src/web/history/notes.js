async (sites, visits) => {
  const plain = (url) => url.replace(/#.*$/, "");
  const all = await chrome.history.search({ text: "", startTime: 0, maxResults: 1000000 });
  const keep = new Map(Object.entries(sites).map(([site, urls]) => [site, new Set(urls.map(plain))]));
  for (const { url } of all) {
    const stay = URL.canParse(url) && keep.get(new URL(url).host.replace(/^www\./, ""));
    if (stay && !stay.has(plain(url))) await chrome.history.deleteUrl({ url });
  }
  // Its clock is read a moment before or after ours.
  const near = 5000;
  for (const [page, from, to] of visits) {
    for (const { url } of all) {
      if (plain(url) !== plain(page)) continue;
      for (const v of await chrome.history.getVisits({ url })) {
        const at = v.visitTime;
        if (at >= from - near && at < to + near) await chrome.history.deleteRange({ startTime: at - 0.01, endTime: at + 0.01 });
      }
    }
  }
  return true;
}
