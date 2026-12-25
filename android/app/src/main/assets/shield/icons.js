// The page's own small pictures, for tabs and the start page (see SiteIcons.kt). Only their
// addresses: the app asks the site for one, and only if it hasn't got it yet.
{
  const tell = () => {
    const icons = [];
    for (const link of document.querySelectorAll('link[rel~="icon" i], link[rel="apple-touch-icon" i], link[rel="apple-touch-icon-precomposed" i]')) {
      const sizes = (link.getAttribute("sizes") || "").match(/\d+/g) || [];
      const apple = /apple/i.test(link.rel) ? 180 : 16;
      icons.push({ href: link.href, size: Math.max(0, ...sizes.map(Number)) || apple });
    }
    browser.runtime.sendNativeMessage("icons", { icons: icons.slice(0, 20) }).catch(() => {});
  };
  if (document.readyState === "complete") tell();
  else addEventListener("load", tell, { once: true });
}
