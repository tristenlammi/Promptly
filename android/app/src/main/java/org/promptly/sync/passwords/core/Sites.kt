// Names people type, and the address that belongs to them. The same list as sites.ts (a test
// compares them). Used while adding a login, on the phone: nobody is asked. An address here
// decides where a password gets filled in, so each one is the service's own sign-in domain.
package org.promptly.sync.passwords.core

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

object Sites {
    data class Site(val name: String, val host: String)

    internal const val LIST = """Adobe adobe.com|Afterpay afterpay.com|Airbnb airbnb.com|AliExpress aliexpress.com|Amazon amazon.com|Ancestry ancestry.com|ANZ anz.com|Apple apple.com|Asana asana.com|Atlassian atlassian.com|Audible audible.com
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
X x.com|Xbox xbox.com|Xero xero.com|Yahoo yahoo.com|YouTube youtube.com|Zoom zoom.us"""

    val all: List<Site> by lazy { LIST.split('|', '\n').map { Site(it.substringBeforeLast(' '), it.substringAfterLast(' ')) } }

    fun suggest(typed: String, most: Int = 3): List<Site> {
        val q = typed.trim().lowercase()
        if (q.isEmpty()) return emptyList()
        return all.filter { it.name.lowercase().startsWith(q) || it.host.startsWith(q) }.take(most)
    }

    data class From(val title: String, val url: String?)

    private val ADDRESS = Regex("^(https?://)?([\\w-]+(\\.[\\w-]+)+|localhost|\\d{1,3}(\\.\\d{1,3}){3})(:\\d+)?(/\\S*)?$", RegexOption.IGNORE_CASE)
    private val NUMBER = Regex("^[\\d.]+$")
    private val IP = Regex("^\\d{1,3}(\\.\\d{1,3}){3}(:\\d+)?(/\\S*)?$")
    private val HOME = Regex("\\.(local|lan|home|internal)(:|/|$)", RegexOption.IGNORE_CASE)

    /** What was typed, as a name and an address: a name on the list, or an address typed as one. */
    fun from(typed: String): From {
        val text = typed.trim()
        all.firstOrNull { it.name.equals(text, ignoreCase = true) }?.let { return From(it.name, "https://${it.host}") }
        val bare = text.replace(Regex("^https?://", RegexOption.IGNORE_CASE), "")
        if (ADDRESS.matches(text) && !(NUMBER.matches(bare) && !IP.matches(bare))) {
            // Things at home rarely have a certificate.
            val url = if (bare != text) text else (if (text.startsWith("localhost") || text[0].isDigit() || HOME.containsMatchIn(text)) "http" else "https") + "://" + text
            val u = url.toHttpUrlOrNull()
            if (u != null) {
                val host = u.host.removePrefix("www.")
                val known = all.firstOrNull { it.host == host }
                val plain = u.host[0].isDigit() || u.host == "localhost"
                val port = if (u.port == okhttp3.HttpUrl.defaultPort(u.scheme)) "" else ":${u.port}"
                return From(known?.name ?: if (plain) u.host + port else host.substringBefore('.').replaceFirstChar { it.uppercase() }, url)
            }
        }
        return From(text, null)
    }

    /** The address someone nearly always signs in with. Used once isn't usual. */
    fun usualName(usernames: List<String?>): String {
        val n = LinkedHashMap<String, Double>()
        for (u in usernames) if (!u.isNullOrBlank()) n[u.trim()] = (n[u.trim()] ?: 0.0) + (if ('@' in u) 1.5 else 1.0)
        return n.entries.filter { it.value > 1.5 }.maxByOrNull { it.value }?.key ?: ""
    }
}
