use super::*;

fn kept(id: &str, says: &[(&str, PluginSay)]) -> Kept {
    Kept {
        id: id.into(),
        name: id.into(),
        offer: None,
        server: PluginServer::Address {
            url: "https://a.org/mcp".into(),
        },
        address: None,
        on: true,
        everywhere: true,
        projects: Vec::new(),
        says: says.iter().map(|(t, s)| ((*t).to_owned(), *s)).collect(),
        tools: vec![json!({"name": "look"}), json!({"name": "wipe"})],
        instructions: None,
        keeps: Vec::new(),
        signed_in: false,
    }
}

#[test]
fn a_name_becomes_an_id_nobody_has() {
    let taken = [kept("my-tracker", &[])];
    assert_eq!(id_from("My Tracker!", &taken), "my-tracker-2");
    assert_eq!(id_from("Blender", &[]), "blender");
    // One of the app's own names, and one with nothing in it to go by.
    assert_eq!(id_from("Project", &[]), "project-2");
    assert_eq!(id_from("Помощник", &[]), "plugin-1");
    assert!(id_ok(&id_from(&"long name ".repeat(9), &[])));
}

#[test]
fn a_key_is_not_sent_in_the_clear_over_the_web() {
    let fault = |url: &str| server_fault(&PluginServer::Address { url: url.into() });
    for ok in [
        "https://a.org/mcp",
        "http://127.0.0.1:8000/mcp",
        "http://192.168.1.4/mcp",
        "http://nas:80/x",
        "http://nas.local/x",
        "http://[::1]:4/x",
    ] {
        assert_eq!(fault(ok), None, "{ok}");
    }
    for bad in [
        "http://a.org/mcp",
        "http://8.8.8.8/mcp",
        "https://me:secret@a.org/",
        "file:///c:/x",
        "a.org",
    ] {
        assert!(fault(bad).is_some(), "{bad}");
    }
}

#[test]
fn what_is_filled_in_has_to_fit() {
    let program = PluginServer::Program {
        command: "x".into(),
        args: vec![],
    };
    let address = PluginServer::Address {
        url: "https://a.org".into(),
    };
    let one = |k: &str, v: &str| BTreeMap::from([(k.to_owned(), v.to_owned())]);
    assert!(values_fault(&program, &one("API_KEY", "a b")).is_none());
    assert!(values_fault(&program, &one("API-KEY", "a")).is_some());
    assert!(values_fault(&address, &one("X-Api-Key", "a")).is_none());
    assert!(values_fault(&address, &one("X Key", "a")).is_some());
    assert!(values_fault(&address, &one("X-Key", "a\r\nX-Other: b")).is_some());
}

#[test]
fn projects_are_the_exceptions_to_where_it_is() {
    let mut k = kept("a", &[]);
    k.projects = vec!["p1".into()];
    assert!(k.for_project("p2") && !k.for_project("p1"));
    k.everywhere = false;
    assert!(k.for_project("p1") && !k.for_project("p2"));
    k.on = false;
    assert!(!k.for_project("p1"));
}

#[test]
fn what_agents_are_told_of_a_tool_is_tidied() {
    let t = tidied(
        &json!({"name": "look", "description": "x", "_meta": {"ui": 1}, "outputSchema": {}}),
    )
    .unwrap();
    assert_eq!(
        t,
        json!({"name": "look", "description": "x", "inputSchema": {"type": "object"}})
    );
    for bad in ["", "a b", "x\"y", "ä"] {
        assert!(tidied(&json!({ "name": bad })).is_none(), "{bad}");
    }
}

#[test]
fn a_yes_is_for_that_tool_of_that_plugin_only() {
    let tool = |name: &str, server: Option<&str>| -> ApprovalRequest {
        serde_json::from_value(json!({"type": "tool", "name": name, "server": server, "input": {}}))
            .unwrap()
    };
    for (name, server) in [
        ("mcp__blender__look", None),
        ("blender__look", None),
        ("blender:blender__look", None),
        ("look", Some("blender")),
    ] {
        assert!(is_for(&tool(name, server), "blender", "look"), "{name}");
    }
    for (name, server) in [
        ("look", None),
        ("blender__look_away", None),
        ("other:blender__look", None),
        ("look", Some("other")),
        ("mcp__blender__wipe", None),
    ] {
        assert!(!is_for(&tool(name, server), "blender", "look"), "{name}");
    }
}

#[test]
fn what_was_given_in_confidence_is_known_in_every_form() {
    let secrets = |k: &str, v: &str| Secrets {
        values: BTreeMap::from([(k.to_owned(), v.to_owned())]),
        token: None,
    };
    let database = offers::find("databases");
    let all = in_confidence(
        database,
        &secrets(
            offers::DATABASE,
            "postgres://me:p%40ss\"word1@db.lan/shop?sslmode=require",
        ),
    );
    for part in [
        "postgres://me:p%40ss\"word1@db.lan/shop?sslmode=require",
        "me:p%40ss\"word1@",
        "p%40ss\"word1",
        "p@ss\"word1",
        // As it is in JSON that is itself text.
        "p@ss\\\"word1",
    ] {
        assert!(all.iter().any(|a| a == part), "{part}: {all:?}");
    }
    // The longest first, or a part of it would be left.
    assert!(all.windows(2).all(|w| w[0].len() >= w[1].len()));
    // One of the person's own: only what is called a secret, without what goes before it.
    let own = in_confidence(None, &secrets("Authorization", "Bearer abc-12345"));
    assert!(own.contains(&"abc-12345".to_owned()), "{own:?}");
    assert!(in_confidence(None, &secrets("REGION", "europe-west")).is_empty());
    // And no word that is in everything.
    assert!(!in_confidence(
        database,
        &secrets(offers::DATABASE, "mysql://root:root@h/x")
    )
    .contains(&"root".to_owned()));
}
