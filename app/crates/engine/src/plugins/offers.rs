//! The connectors the app knows how to set up. What is said of each was read on its maker's
//! own page, and the addresses that are on the web were asked, on 28 December 2026.

use std::collections::BTreeMap;

use pp_protocol::api::plugins::{
    PluginCategory, PluginField, PluginFieldKind, PluginNeeds, PluginOffer, PluginServer,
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
    pub settings: Option<Settings>,
}

pub enum At {
    Program(&'static str, &'static [&'static str]),
    Address(&'static str),
    /// Where the person says it is: its field of the kind `Address`.
    Theirs,
    /// The person's own Promptly.
    Promptly,
}

/// What a program is given in a file, which the app writes afresh each time it starts it.
/// `{settings}` among its arguments is where that file is.
pub struct Settings {
    pub file: fn(&BTreeMap<String, String>) -> Result<String, String>,
    /// The oldest Node.js it runs on.
    pub node: (u32, u32),
}

pub const SETTINGS: &str = "{settings}";

pub struct Field {
    pub key: &'static str,
    pub label: &'static str,
    hint: &'static str,
    link: Option<&'static str>,
    pub optional: bool,
    pub kind: Kind,
    example: Option<&'static str>,
}

pub enum Kind {
    /// `before` goes before what was filled in, when it is sent.
    Secret {
        before: &'static str,
    },
    Text,
    /// `path` is what its server answers at, put behind an address without it. One that has
    /// `known` in it is taken as it is. `usual` is where it is when nothing is filled in.
    Address {
        path: &'static str,
        known: &'static str,
        usual: Option<&'static str>,
    },
}

impl Field {
    pub fn secret(&self) -> bool {
        matches!(self.kind, Kind::Secret { .. })
    }

    /// The whole address, of what the person typed or copied from their browser.
    pub fn address(&self, typed: &str) -> Result<String, String> {
        let Kind::Address { path, known, usual } = self.kind else {
            return Ok(typed.to_owned());
        };
        let typed = match (typed.trim(), usual) {
            ("", Some(usual)) => usual,
            ("", None) => return Err(format!("Fill in “{}”.", self.label)),
            (typed, _) => typed,
        };
        let like = self.example.unwrap_or("https://…");
        let begin = || format!("Begin the address with http:// or https://, like {like}");
        if !typed.contains("://") {
            return Err(begin());
        }
        let mut url = reqwest::Url::parse(typed).map_err(|_| begin())?;
        if let Some(fault) = super::server_fault(&PluginServer::Address { url: typed.into() }) {
            return Err(fault);
        }
        url.set_query(None);
        url.set_fragment(None);
        // A page of it, copied from the browser, is taken for where it is.
        if !url.path().contains(known) {
            url.set_path(path);
        }
        Ok(url.as_str().trim_end_matches('/').to_owned())
    }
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
        settings: None,
    }
}

/// The connection string goes to the program under this name, and is in no file.
pub const DATABASE: &str = "PROMPTLY_DATABASE";

/// How DBHub takes each kind, and the tool it reads with.
const DATABASES: &[(&str, &str)] = &[
    ("postgres", "execute_sql"),
    ("postgresql", "execute_sql"),
    ("mysql", "execute_sql"),
    ("mariadb", "execute_sql"),
    ("sqlserver", "execute_sql"),
    ("sqlite", "execute_sql"),
    ("oracle", "execute_sql"),
    ("clickhouse", "execute_sql"),
    ("duckdb", "execute_sql"),
    ("mongodb", "execute_command"),
    ("mongodb+srv", "execute_command"),
    ("redis", "execute_command"),
    ("rediss", "execute_command"),
];

/// DBHub reads only when a tool is told to in its settings: there is no switch for it on the
/// command line, and without it, it writes.
fn read_only(values: &BTreeMap<String, String>) -> Result<String, String> {
    let given = values.get(DATABASE).map_or("", |v| v.trim());
    let kind = given.split_once("://").map(|(k, _)| k.to_lowercase());
    let tool = DATABASES
        .iter()
        .find(|(k, _)| kind.as_deref() == Some(*k))
        .map(|(_, tool)| *tool)
        .ok_or("That is not a connection string it knows. It begins with the kind of database, like postgres:// or mysql:// or sqlite://")?;
    Ok(format!(
        "# Written by Promptly each time it starts this. Changes are lost.\n\n\
         [[sources]]\nid = \"database\"\ndsn = \"${{{DATABASE}}}\"\n\n\
         [[tools]]\nname = \"search_objects\"\nsource = \"database\"\n\n\
         [[tools]]\nname = \"{tool}\"\nsource = \"database\"\nreadonly = true\nmax_rows = 1000\n"
    ))
}

use PluginCategory::{Code, Design, Docs, Games, Home, Work, Yours};

pub const OFFERS: &[Offer] = &[
    Offer {
        id: "promptly-apps",
        name: "Promptly",
        about: "Your own notes, tasks, calendar, files and other apps.",
        category: Yours,
        at: At::Promptly,
        sign_in: false,
        steps: &[],
        fields: &[],
        note: Some("Agents never see Passwords, Rooms, Porch, Mail, Journal, Contacts, Body & Health or your browsing history. A change is always put to you first, unless you set that tool to Allow."),
        site: "https://github.com/tristenlammi/promptly",
        env: &[],
        settings: None,
    },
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
        settings: None,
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
        settings: None,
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
        settings: None,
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
            kind: Kind::Text,
            example: None,
        }],
        note: Some("Made by its community, not by Godot."),
        site: "https://github.com/Coding-Solo/godot-mcp",
        env: &[],
        settings: None,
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
        settings: None,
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
            kind: Kind::Secret { before: "Bearer " },
            example: None,
        }],
        note: None,
        site: "https://github.com/github/github-mcp-server",
        env: &[],
        settings: None,
    },
    Offer {
        fields: &[Field {
            key: "address",
            label: "Your own GitLab",
            hint: "Leave it empty for gitlab.com.",
            link: None,
            optional: true,
            kind: Kind::Address { path: "/api/v4/mcp", known: "/api/v4/mcp", usual: Some("https://gitlab.com") },
            example: Some("https://gitlab.example.com"),
        }],
        at: At::Theirs,
        note: Some("GitLab's own, on every plan. Your own server needs GitLab 19.5 or later. Some tools need a paid plan."),
        ..web("gitlab", "GitLab", "Issues, merge requests, pipelines and code of your projects.", Code, "", "https://docs.gitlab.com/user/model_context_protocol/mcp_server/")
    },
    Offer {
        id: "databases",
        name: "Databases",
        about: "Look into Postgres, MySQL, SQLite, SQL Server, MongoDB and others.",
        category: Code,
        // A version that is known to take what is in `read_only`.
        at: At::Program("npx", &["-y", "@bytebase/dbhub@2.9.0", "--transport", "stdio", "--config", SETTINGS]),
        sign_in: false,
        steps: &[],
        fields: &[Field {
            key: DATABASE,
            label: "Connection string",
            hint: "With the name and password in it, best of a database user that can only read.",
            link: Some("https://dbhub.ai/docs/supported-databases"),
            optional: false,
            kind: Kind::Secret { before: "" },
            example: Some("postgres://reader:password@localhost:5432/shop"),
        }],
        note: Some("It only reads: anything that would write is refused. That is a guard and not a wall, so use a database user that can only read. What it reads goes to the agent's AI service."),
        site: "https://github.com/bytebase/dbhub",
        env: &[],
        settings: Some(Settings { file: read_only, node: (22, 5) }),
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
        id: "home-assistant",
        name: "Home Assistant",
        about: "See how your home is, and switch lights, heating and the rest.",
        category: Home,
        at: At::Theirs,
        sign_in: false,
        steps: &[
            "In Home Assistant, open Settings › Devices & services › Add integration and choose “Model Context Protocol”.",
            "Under Settings › Voice assistants › Expose, choose what it may see and switch. It gets nothing else.",
        ],
        fields: &[
            Field {
                key: "address",
                label: "Address of your Home Assistant",
                hint: "As you open it in your browser.",
                link: None,
                optional: false,
                kind: Kind::Address { path: "/api/mcp/assist", known: "/api/mcp", usual: None },
                example: Some("http://homeassistant.local:8123"),
            },
            Field {
                key: "Authorization",
                label: "Access token",
                hint: "In Home Assistant, click your name, then Security, and create a long-lived access token.",
                link: None,
                optional: false,
                kind: Kind::Secret { before: "Bearer " },
                example: None,
            },
        ],
        note: Some("Home Assistant's own."),
        site: "https://www.home-assistant.io/integrations/mcp_server/",
        env: &[],
        settings: None,
    },
    Offer {
        id: "unraid",
        name: "Unraid",
        about: "How your server is doing: disks, containers, virtual machines and shares.",
        category: Home,
        at: At::Program("uvx", &["unraid-mcp@2.10.3"]),
        sign_in: false,
        steps: &[
            "In Unraid, open Settings › Management Access › API Keys and create a key.",
            "Give it the role “Viewer” and nothing more. It can then look, and change nothing.",
        ],
        fields: &[
            Field {
                key: "UNRAID_API_URL",
                label: "Address of your server",
                hint: "As you open it in your browser.",
                link: None,
                optional: false,
                kind: Kind::Address { path: "/graphql", known: "/graphql", usual: None },
                example: Some("http://tower.local"),
            },
            Field {
                key: "UNRAID_API_KEY",
                label: "API key",
                hint: "Pick the least it needs: a stronger key can stop containers and the whole array.",
                link: Some("https://docs.unraid.net/API/how-to-use-the-api/"),
                optional: false,
                kind: Kind::Secret { before: "" },
                example: None,
            },
        ],
        note: Some("Made by its community, not by Unraid. All it does is one single tool, so Allow would allow everything your key can do."),
        site: "https://github.com/dinglebear-ai/unraid",
        // It would wait for the web otherwise, and not talk to the app.
        env: &[("UNRAID_MCP_TRANSPORT", "stdio")],
        settings: None,
    },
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
            // As it is where most have it.
            At::Theirs => PluginServer::Address {
                url: self
                    .place()
                    .and_then(|f| f.address(f.example.unwrap_or("")).ok())
                    .unwrap_or_default(),
            },
            At::Promptly => PluginServer::Promptly,
        }
    }

    /// The field that says where it is.
    pub fn place(&self) -> Option<&'static Field> {
        self.fields
            .iter()
            .find(|f| matches!(f.kind, Kind::Address { .. }))
    }

    /// It is let in by a key the person fills in, and has no page to sign in on.
    pub fn takes_a_key(&self) -> bool {
        !self.sign_in && self.fields.iter().any(|f| f.secret())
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
                    kind: match f.kind {
                        Kind::Secret { .. } => PluginFieldKind::Secret,
                        Kind::Text => PluginFieldKind::Text,
                        Kind::Address { .. } => PluginFieldKind::Address,
                    },
                    example: f.example.map(str::to_owned),
                })
                .collect(),
            needs: match self.at {
                At::Program(command, _) => needs(command),
                _ => None,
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
            // A key to type in and a page to sign in on are two ways, not one.
            assert!(
                !(o.sign_in && o.fields.iter().any(Field::secret)),
                "{}",
                o.id
            );
            assert_eq!(
                matches!(o.at, At::Theirs),
                o.place().is_some_and(|f| f.key == "address"),
                "{}",
                o.id
            );
        }
    }
    #[test]
    fn an_address_is_taken_as_people_have_it() {
        let at = |id: &str, typed: &str| find(id).unwrap().place().unwrap().address(typed);
        for (id, typed, whole) in [
            (
                "home-assistant",
                "http://homeassistant.local:8123",
                "http://homeassistant.local:8123/api/mcp/assist",
            ),
            // Copied from the browser, with the page that was open.
            (
                "home-assistant",
                " http://192.168.1.9:8123/lovelace/0?edit=1#x ",
                "http://192.168.1.9:8123/api/mcp/assist",
            ),
            (
                "home-assistant",
                "https://home.example.org/api/mcp",
                "https://home.example.org/api/mcp",
            ),
            ("unraid", "http://tower/Main", "http://tower/graphql"),
            (
                "unraid",
                "https://tower.local:8443/graphql/",
                "https://tower.local:8443/graphql",
            ),
            ("gitlab", "", "https://gitlab.com/api/v4/mcp"),
            (
                "gitlab",
                "https://git.example.org/",
                "https://git.example.org/api/v4/mcp",
            ),
            (
                "gitlab",
                "https://example.org/git/api/v4/mcp",
                "https://example.org/git/api/v4/mcp",
            ),
        ] {
            assert_eq!(at(id, typed).as_deref(), Ok(whole), "{typed}");
        }
        for (id, typed, why) in [
            ("home-assistant", "", "Address of your Home Assistant"),
            (
                "home-assistant",
                "homeassistant.local:8123",
                "http://homeassistant.local:8123",
            ),
            ("home-assistant", "ftp://homeassistant.local", "web address"),
            // Over the web a key does not go in the clear.
            ("home-assistant", "http://home.example.org:8123", "https://"),
            (
                "unraid",
                "http://root:secret@tower/",
                "Leave the name and password out",
            ),
        ] {
            let said = at(id, typed).unwrap_err();
            assert!(said.contains(why), "{said}");
        }
    }

    #[test]
    fn a_database_is_only_read() {
        let file = |dsn: &str| read_only(&BTreeMap::from([(DATABASE.to_owned(), dsn.to_owned())]));
        for (dsn, tool) in [
            ("postgres://me:hunter2secret@localhost/shop", "execute_sql"),
            ("MySQL://me:hunter2secret@localhost/shop", "execute_sql"),
            ("sqlite:///C:/data/shop.db", "execute_sql"),
            (
                "mongodb+srv://me:hunter2secret@x.org/shop",
                "execute_command",
            ),
        ] {
            let text = file(dsn).unwrap();
            // One table for each tool it has, and the one that runs things says it.
            let tables: Vec<&str> = text.split("[[tools]]").collect();
            assert_eq!(tables.len(), 3, "{text}");
            assert!(tables[1].contains("search_objects"));
            assert!(
                tables[2].contains(&format!("name = \"{tool}\""))
                    && tables[2].contains("readonly = true")
            );
            assert!(text.contains("dsn = \"${PROMPTLY_DATABASE}\"") && !text.contains("hunter2"));
        }
        for bad in ["", "localhost:5432", "http://localhost", "postgresql"] {
            assert!(file(bad).unwrap_err().contains("postgres://"), "{bad}");
        }
    }
}
