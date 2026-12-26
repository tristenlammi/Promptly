//! The browser side of the desktop app, as far as the engine has a part in it: the chat that
//! stands beside the pages, and what an agent asks for in the person's own tabs.
//!
//! The tabs belong to the desktop app. The engine passes on what an agent wants done with
//! them (`browser.asked`); the app's page does it and answers with `preview.answer`, as for
//! the preview.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::api::threads::Thread;
use crate::common::Effort;
use crate::Empty;
use crate::{events, methods};

/// The project every chat of the browser side is in. It has an empty folder of the app's own,
/// and `projects.list` leaves it out.
pub const BROWSER_PROJECT: &str = "browser";

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct BrowserChatParams {
    pub provider_id: String,
    pub model: Option<String>,
    pub effort: Option<Effort>,
}

/// Which threads have tabs of their own in the browser: chats of the browser side, and
/// projects a group of tabs is tied to. The whole list, whenever it changes.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BrowserPlacedParams {
    pub thread_ids: Vec<String>,
}

/// What an agent can do with the person's tabs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BrowserTool {
    /// Which tabs there are.
    Tabs,
    /// Go to an address, in a new tab or in `tab`.
    Open,
    /// What a page says and what can be used on it.
    Read,
    /// A picture of a page.
    Look,
    Click,
    Type,
    Scroll,
    Back,
    /// Wait for a page to change, or for `text` to be on it.
    Wait,
    /// Show `tabs` side by side.
    Beside,
    Close,
    /// Hand something over to the person: signing in, paying.
    AskPerson,
    /// Fill in the person's details from Passwords, once they say yes. They are not told to
    /// the agent.
    FillDetails,
    /// Save a recipe in the person's Recipes: the one on a page, or the one in `text`.
    SaveRecipe,
    /// Save `text` (Markdown), or the page as a PDF, to where `what` says.
    Save,
    /// Look something up in the person's Promptly apps, or change something there: `tool` with
    /// `with`, as the server names them. The chat beside the pages only, and a change waits for
    /// the person's yes.
    Apps,
}

/// One thing asked for. Which of the fields count depends on the tool.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct BrowserArgs {
    /// The tab it is about; the one in front when left out.
    #[serde(default)]
    pub tab: Option<u32>,
    #[serde(default)]
    pub tabs: Option<Vec<u32>>,
    #[serde(default)]
    pub url: Option<String>,
    /// The number of a thing on the page, as `read` gave it.
    #[serde(default)]
    pub target: Option<u32>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub submit: Option<bool>,
    /// Open it beside the page in front.
    #[serde(default)]
    pub beside: Option<bool>,
    #[serde(default)]
    pub part: Option<u32>,
    #[serde(default)]
    pub find: Option<String>,
    /// `up`, `down`, `top` or `bottom` for scrolling; `sign_in`, `pay` or `other` for what is
    /// handed over; `note`, `document`, `pdf` or `project` for where something is saved.
    #[serde(default)]
    pub what: Option<String>,
    #[serde(default)]
    pub seconds: Option<u32>,
    #[serde(default)]
    pub title: Option<String>,
    /// Which of the recipes that were found.
    #[serde(default)]
    pub pick: Option<u32>,
    /// Save it although it looks like one that is there.
    #[serde(default)]
    pub anyway: Option<bool>,
    #[serde(default)]
    pub servings: Option<f64>,
    /// Which of the server's tools for the apps; left out, it says what there is.
    #[serde(default)]
    pub tool: Option<String>,
    /// What that tool is given.
    #[serde(default)]
    pub with: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BrowserAskedEvent {
    pub thread_id: String,
    pub request_id: String,
    pub tool: BrowserTool,
    pub args: BrowserArgs,
}

events! {
    /// An agent wants something done in the person's tabs. The desktop app does it.
    BrowserAsked = "browser.asked": BrowserAskedEvent;
}

methods! {
    /// Starts a chat of the browser side.
    BrowserChat = "browser.chat": BrowserChatParams => Thread;
    BrowserPlaced = "browser.placed": BrowserPlacedParams => Empty;
}
