// Names people type, and the address that belongs to them. Used while adding a login, on the
// device: nobody is asked. An address here decides where a password gets filled in, so each one
// is the service's own sign-in domain.
const LIST = `Adobe adobe.com|Afterpay afterpay.com|Airbnb airbnb.com|AliExpress aliexpress.com|Amazon amazon.com|Ancestry ancestry.com|ANZ anz.com|Apple apple.com|Asana asana.com|Atlassian atlassian.com|Audible audible.com
Bank of America bankofamerica.com|Barclays barclays.co.uk|BBC bbc.co.uk|Best Buy bestbuy.com|Binance binance.com|Binge binge.com.au|Bitbucket bitbucket.org|Booking.com booking.com|Box box.com|Bunnings bunnings.com.au
Canva canva.com|Chase chase.com|ChatGPT chatgpt.com|Claude claude.ai|Cloudflare cloudflare.com|Coinbase coinbase.com|Coles coles.com.au|Commonwealth Bank commbank.com.au|Costco costco.com|Coursera coursera.org|Crunchyroll crunchyroll.com
Deezer deezer.com|Deliveroo deliveroo.co.uk|DHL dhl.com|DigitalOcean digitalocean.com|Discord discord.com|Disney+ disneyplus.com|DocuSign docusign.com|DoorDash doordash.com|Dropbox dropbox.com|Duolingo duolingo.com
eBay ebay.com|EA ea.com|Epic Games epicgames.com|Etsy etsy.com|Eventbrite eventbrite.com|Evernote evernote.com|Expedia expedia.com
Facebook facebook.com|FedEx fedex.com|Figma figma.com|Fitbit fitbit.com|Flickr flickr.com
Garmin garmin.com|GitHub github.com|GitLab gitlab.com|GoDaddy godaddy.com|GOG gog.com|Google google.com|Grammarly grammarly.com
HBO Max max.com|Headspace headspace.com|HelloFresh hellofresh.com|Home Depot homedepot.com|HSBC hsbc.com|Hulu hulu.com
IKEA ikea.com|Indeed indeed.com|ING ing.com.au|Instagram instagram.com|Itch.io itch.io|JB Hi-Fi jbhifi.com.au|Jetstar jetstar.com
Kayo Sports kayosports.com.au|Khan Academy khanacademy.org|Kickstarter kickstarter.com|Klarna klarna.com|Kmart kmart.com.au
LinkedIn linkedin.com|Lloyds Bank lloydsbank.co.uk|Lyft lyft.com
Mailchimp mailchimp.com|Medibank medibank.com.au|Medium medium.com|Mega mega.nz|Menulog menulog.com.au|Microsoft microsoft.com|Miro miro.com|Monzo monzo.com|myGov my.gov.au|MyFitnessPal myfitnesspal.com|Myer myer.com.au
NAB nab.com.au|Namecheap namecheap.com|Netflix netflix.com|Nike nike.com|Nintendo nintendo.com|Notion notion.so|NordVPN nordvpn.com
Officeworks officeworks.com.au|OneDrive onedrive.live.com|Optus optus.com.au|Origin Energy originenergy.com.au|Outlook outlook.com
Paramount+ paramountplus.com|Patreon patreon.com|PayPal paypal.com|Peloton onepeloton.com|Pinterest pinterest.com|PlayStation playstation.com|Plex plex.tv|Prime Video primevideo.com|Proton proton.me
Qantas qantas.com|Quora quora.com|Reddit reddit.com|Revolut revolut.com|Riot Games riotgames.com|Roblox roblox.com|Rakuten rakuten.com
Sainsbury's sainsburys.co.uk|Samsung samsung.com|Santander santander.co.uk|Shopify shopify.com|Signal signal.org|Slack slack.com|Snapchat snapchat.com|SoundCloud soundcloud.com|Spotify spotify.com|Square squareup.com|Stan stan.com.au|Starbucks starbucks.com|Steam steampowered.com|Strava strava.com|Stripe stripe.com
Target target.com|Telegram telegram.org|Telstra telstra.com|Temu temu.com|Tesco tesco.com|Ticketmaster ticketmaster.com|TikTok tiktok.com|Todoist todoist.com|Trello trello.com|Tripadvisor tripadvisor.com|Tumblr tumblr.com|Twitch twitch.tv
Uber uber.com|Uber Eats ubereats.com|Ubisoft ubisoft.com|Udemy udemy.com|UPS ups.com|Venmo venmo.com|Vimeo vimeo.com|Virgin Australia virginaustralia.com|Vodafone vodafone.com
Walmart walmart.com|Wells Fargo wellsfargo.com|Westpac westpac.com.au|WhatsApp whatsapp.com|Wikipedia wikipedia.org|Wise wise.com|WordPress wordpress.com|Woolworths woolworths.com.au
X x.com|Xbox xbox.com|Xero xero.com|Yahoo yahoo.com|YouTube youtube.com|Zoom zoom.us`;

export type Site = { name: string; host: string };
export const SITES: Site[] = LIST.split(/[|\n]/).map((x) => {
  const at = x.lastIndexOf(" ");
  return { name: x.slice(0, at), host: x.slice(at + 1) };
});

export function suggestSites(typed: string, most = 3): Site[] {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  return SITES.filter((s) => s.name.toLowerCase().startsWith(q) || s.host.startsWith(q)).slice(0, most);
}

/** What was typed, as a name and an address: a name on the list, or an address typed as one. */
export function siteFrom(typed: string): { title: string; url: string | null } {
  const text = typed.trim();
  const known = SITES.find((s) => s.name.toLowerCase() === text.toLowerCase());
  if (known) return { title: known.name, url: `https://${known.host}` };
  if (/^(https?:\/\/)?([\w-]+(\.[\w-]+)+|localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(text) && !/^[\d.]+$/.test(text.replace(/^https?:\/\//i, "").replace(/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/\S*)?$/, ""))) {
    // Things at home rarely have a certificate.
    const url = /^https?:\/\//i.test(text) ? text : `${/^(localhost|\d)/.test(text) || /\.(local|lan|home|internal)(:|\/|$)/i.test(text) ? "http" : "https"}://${text}`;
    try {
      const u = new URL(url);
      const byHost = SITES.find((s) => s.host === u.hostname.replace(/^www\./, ""));
      const word = u.hostname.replace(/^www\./, "").split(".")[0];
      const plain = /^\d/.test(u.hostname) || u.hostname === "localhost";
      return { title: byHost?.name ?? (plain ? u.host : word.charAt(0).toUpperCase() + word.slice(1)), url };
    } catch {
      /* a name with a full stop in it, then */
    }
  }
  return { title: text, url: null };
}

/** The address someone nearly always signs in with. */
export function usualName(usernames: (string | undefined)[]): string {
  const n = new Map<string, number>();
  for (const u of usernames) if (u?.trim()) n.set(u.trim(), (n.get(u.trim()) ?? 0) + (u.includes("@") ? 1.5 : 1));
  let best = "";
  let most = 1.5; // Used once isn't usual.
  for (const [u, c] of n) if (c > most) [best, most] = [u, c];
  return best;
}
