//! The connectors the app knows how to set up. What is said of each was read on its maker's
//! own page, and the addresses that are on the web were asked, on 28 December 2026.

use pp_protocol::api::plugins::{
    PluginCategory, PluginField, PluginNeeds, PluginOffer, PluginServer,
};

pub struct Offer {
    pub id: &'static str,
    name: &'static str,
    about: &'static str,
    category: PluginCategory,
    pub at: At,
    sign_in: bool,
    steps: &'static [&'static str],
    pub fields: &'static [Field],
    note: Option<&'static str>,
    site: &'static str,
    /// Set for its program besides what the person filled in.
    pub env: &'static [(&'static str, &'static str)],
}

pub enum At {
    Program(&'static str, &'static [&'static str]),
    Address(&'static str),
}

pub struct Field {
    pub key: &'static str,
    label: &'static str,
    hint: &'static str,
    link: Option<&'static str>,
    pub optional: bool,
    /// Goes before what was filled in, when it is sent.
    pub before: &'static str,
}

/// Where a program that connectors are started with comes from.
const PROGRAMS: &[(&str, &str, &str)] = &[
    (
        "uvx",
        "uv",
        "https://docs.astral.sh/uv/getting-started/installation/",
    ),
    ("npx", "Node.js", "https://nodejs.org/en/download"),
];

const fn web(
    id: &'static str,
    name: &'static str,
    about: &'static str,
    category: PluginCategory,
    url: &'static str,
    site: &'static str,
) -> Offer {
    Offer {
        id,
        name,
        about,
        category,
        at: At::Address(url),
        sign_in: true,
        steps: &[],
        fields: &[],
        note: None,
        site,
        env: &[],
    }
}

use PluginCategory::{Code, Design, Docs, Games, Work};

pub const OFFERS: &[Offer] = &[
    Offer {
        id: "blender",
        name: "Blender",
        about: "Build and change 3D models and scenes, and take pictures of them.",
        category: Games,
        at: At::Program("uvx", &["mcp-for-blender"]),
        sign_in: false,
        steps: &[
            "Run `uvx mcp-for-blender install-addon` in a terminal, once.",
            "In Blender, open Edit › Preferences › Add-ons and turn on “MCP for Blender”.",
            "Press N in the 3D view, open the “MCP for Blender” tab and click “Start MCP Server”.",
        ],
        fields: &[],
        note: Some("Made by its community, not by Blender. It can run any code inside Blender, so save your work first."),
        site: "https://github.com/ahujasid/mcp-for-blender",
        env: &[("DISABLE_TELEMETRY", "true")],
    },
    Offer {
        id: "unreal",
        name: "Unreal Engine",
        about: "Work in the Unreal Editor: levels, actors, assets and blueprints.",
        category: Games,
        at: At::Address("http://127.0.0.1:8000/mcp"),
        sign_in: false,
        steps: &[
            "In Unreal, open Edit › Plugins, search for “Unreal MCP” and see that it is on.",
            "For more tools, turn on “All Toolsets” there too, and restart the editor.",
            "Keep your project open in the editor. The server starts with it.",
        ],
        fields: &[],
        note: Some("Epic's own, and still experimental."),
        site: "https://dev.epicgames.com/documentation/unreal-engine/unreal-mcp-in-unreal-editor",
        env: &[],
    },
    Offer {
        id: "unity",
        name: "Unity",
        about: "Work in the Unity Editor: scenes, objects, scripts and the console.",
        category: Games,
        at: At::Program("~/.unity/relay/relay_win.exe", &["--mcp"]),
        sign_in: false,
        steps: &[
            "Use Unity 6 or later, with the AI Assistant package added to your project.",
            "Open Edit › Project Settings › AI › Unity MCP and see that the bridge is running.",
            "After you connect here, press Accept on the same page in Unity.",
        ],
        fields: &[],
        note: Some("Unity's own. It needs a trial or subscription to Unity's AI tools."),
        site: "https://unity.com/blog/unity-ai-mcp-how-to-get-started",
        env: &[],
    },
    Offer {
        id: "godot",
        name: "Godot",
        about: "Run a Godot project, read its errors, and make scenes.",
        category: Games,
        at: At::Program("npx", &["-y", "@coding-solo/godot-mcp"]),
        sign_in: false,
        steps: &[],
        fields: &[Field {
            key: "GODOT_PATH",
            label: "Where Godot is",
            hint: "Only if it is not found by itself: the full path of the program.",
            link: None,
            optional: true,
            before: "",
        }],
        note: Some("Made by its community, not by Godot."),
        site: "https://github.com/Coding-Solo/godot-mcp",
        env: &[],
    },
    Offer {
        id: "figma",
        name: "Figma",
        about: "Read the design you have open, to build it as it was drawn.",
        category: Design,
        at: At::Address("http://127.0.0.1:3845/mcp"),
        sign_in: false,
        steps: &[
            "Open a design in the Figma desktop app and switch to Dev Mode (Shift+D).",
            "With nothing selected, click “Enable desktop MCP server” on the right.",
        ],
        fields: &[],
        note: Some("Figma's own. It needs a Dev or Full seat on a paid plan."),
        site: "https://developers.figma.com/docs/figma-mcp-server/local-server-installation/",
        env: &[],
    },
    web("canva", "Canva", "Find, make and export designs.", Design, "https://mcp.canva.com/mcp", "https://www.canva.dev/docs/connect/canva-mcp-server-setup/"),
    web("webflow", "Webflow", "Read and change your sites, pages and content.", Design, "https://mcp.webflow.com/mcp", "https://developers.webflow.com/mcp"),
    Offer {
        id: "github",
        name: "GitHub",
        about: "Issues, pull requests, code and actions of your repositories.",
        category: Code,
        at: At::Address("https://api.githubcopilot.com/mcp/"),
        sign_in: false,
        steps: &[],
        fields: &[Field {
            key: "Authorization",
            label: "Access token",
            hint: "Make one on GitHub, for just the repositories you want it to see.",
            link: Some("https://github.com/settings/personal-access-tokens/new"),
            optional: false,
            before: "Bearer ",
        }],
        note: None,
        site: "https://github.com/github/github-mcp-server",
        env: &[],
    },
    web("sentry", "Sentry", "Look into errors your apps reported.", Code, "https://mcp.sentry.dev/mcp", "https://docs.sentry.io/product/sentry-mcp/"),
    web("supabase", "Supabase", "Your projects' databases, tables and functions.", Code, "https://mcp.supabase.com/mcp", "https://supabase.com/docs/guides/getting-started/mcp"),
    web("neon", "Neon", "Postgres databases: branches, tables and queries.", Code, "https://mcp.neon.tech/mcp", "https://neon.com/docs/ai/neon-mcp-server"),
    web("cloudflare", "Cloudflare", "Workers, storage, DNS and the rest of your account.", Code, "https://mcp.cloudflare.com/mcp", "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/"),
    web("netlify", "Netlify", "Make, deploy and manage your sites.", Code, "https://netlify-mcp.netlify.app/mcp", "https://docs.netlify.com/build/build-with-ai/netlify-mcp-server/"),
    web("stripe", "Stripe", "Customers, products, payments and invoices.", Code, "https://mcp.stripe.com", "https://docs.stripe.com/mcp"),
    web("posthog", "PostHog", "Insights, flags, experiments and errors.", Code, "https://mcp.posthog.com/mcp", "https://posthog.com/docs/model-context-protocol"),
    web("linear", "Linear", "Find, make and update issues and projects.", Work, "https://mcp.linear.app/mcp", "https://linear.app/docs/mcp"),
    web("notion", "Notion", "Search, read and write your pages.", Work, "https://mcp.notion.com/mcp", "https://developers.notion.com/docs/mcp"),
    web("atlassian", "Jira and Confluence", "Issues in Jira and pages in Confluence.", Work, "https://mcp.atlassian.com/v1/mcp", "https://www.atlassian.com/platform/remote-mcp-server"),
    web("todoist", "Todoist", "Your tasks and projects.", Work, "https://ai.todoist.net/mcp", "https://developer.todoist.com/api/v1/"),
    web("airtable", "Airtable", "Read and change the records in your bases.", Work, "https://mcp.airtable.com/mcp", "https://support.airtable.com/"),
    Offer {
        sign_in: false,
        ..web("context7", "Context7", "Up-to-date documentation of the libraries you use.", Docs, "https://mcp.context7.com/mcp", "https://context7.com/")
    },
    Offer {
        sign_in: false,
        ..web("microsoft-learn", "Microsoft Learn", "Microsoft's documentation and code samples.", Docs, "https://learn.microsoft.com/api/mcp", "https://learn.microsoft.com/training/support/mcp")
    },
    Offer {
        sign_in: false,
        ..web("hugging-face", "Hugging Face", "Search models, datasets and papers.", Docs, "https://huggingface.co/mcp", "https://huggingface.co/settings/mcp")
    },
];

pub fn find(id: &str) -> Option<&'static Offer> {
    OFFERS.iter().find(|o| o.id == id)
}

impl Offer {
    pub fn name(&self) -> &'static str {
        self.name
    }

    pub fn server(&self) -> PluginServer {
        match self.at {
            At::Program(command, args) => PluginServer::Program {
                command: command.to_owned(),
                args: args.iter().map(|a| (*a).to_owned()).collect(),
            },
            At::Address(url) => PluginServer::Address {
                url: url.to_owned(),
            },
        }
    }

    pub fn shown(&self) -> PluginOffer {
        PluginOffer {
            id: self.id.into(),
            name: self.name.into(),
            about: self.about.into(),
            category: self.category,
            server: self.server(),
            sign_in: self.sign_in,
            steps: self.steps.iter().map(|s| (*s).to_owned()).collect(),
            fields: self
                .fields
                .iter()
                .map(|f| PluginField {
                    key: f.key.into(),
                    label: f.label.into(),
                    hint: f.hint.into(),
                    link: f.link.map(str::to_owned),
                    optional: f.optional,
                })
                .collect(),
            needs: match self.at {
                At::Program(command, _) => needs(command),
                At::Address(_) => None,
            },
            note: self.note.map(str::to_owned),
            site: self.site.into(),
        }
    }
}

/// The program behind a command, when it is one that is got somewhere.
pub fn needs(command: &str) -> Option<PluginNeeds> {
    let (_, name, link) = PROGRAMS.iter().find(|(c, ..)| *c == command)?;
    Some(PluginNeeds {
        name: (*name).into(),
        found: super::client::program(command).is_some(),
        link: (*link).into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_offer_can_be_kept_as_it_is() {
        for (i, o) in OFFERS.iter().enumerate() {
            assert!(super::super::id_ok(o.id), "{}", o.id);
            assert!(OFFERS[..i].iter().all(|p| p.id != o.id), "{}", o.id);
            assert!(o.site.starts_with("https://"), "{}", o.id);
            assert_eq!(super::super::server_fault(&o.server()), None, "{}", o.id);
            // Something to type in and a page to sign in on are two ways, not one.
            assert!(!(o.sign_in && !o.fields.is_empty()), "{}", o.id);
        }
    }
}
