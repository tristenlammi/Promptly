//! Writes `ui/src/protocol/methods.ts` and `ui/src/protocol/index.ts`.
//!
//! Run by `scripts/gen-protocol.sh` after `cargo test -p pp-protocol` has written one file
//! per type into `ui/src/protocol/generated`.

use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::path::PathBuf;

fn main() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../ui/src/protocol");
    let generated = dir.join("generated");

    let mut types = BTreeSet::new();
    for entry in std::fs::read_dir(&generated).expect("run `cargo test -p pp-protocol` first") {
        let name = entry
            .expect("readable")
            .file_name()
            .to_string_lossy()
            .into_owned();
        if let Some(stem) = name.strip_suffix(".ts") {
            types.insert(stem.to_owned());
        }
    }

    let header = "// Generated from crates/protocol by scripts/gen-protocol.sh. Do not edit.\n";

    let mut index = String::from(header);
    for t in &types {
        writeln!(index, "export type {{ {t} }} from \"./generated/{t}\";").unwrap();
    }
    index.push_str("export type { Methods, Events, MethodName, EventName } from \"./methods\";\n");
    index.push_str("export { METHOD_NAMES, EVENT_NAMES } from \"./methods\";\n");
    std::fs::write(dir.join("index.ts"), index).expect("index.ts");

    let methods = pp_protocol::all_methods();
    let events = pp_protocol::all_events();
    let mut used = BTreeSet::new();
    for m in &methods {
        used.insert(m.params);
        used.insert(m.result);
    }
    for e in &events {
        used.insert(e.data);
    }
    // A shape exported under another name (`#[ts(rename)]`) has no file of its own name.
    let file_of = |t: &str| {
        if types.contains(t) {
            t.to_owned()
        } else {
            panic!("{t} has no generated file: is it #[ts(export)]? A renamed type cannot be a params, result or event type.")
        }
    };

    let mut out = String::from(header);
    for t in &used {
        writeln!(
            out,
            "import type {{ {t} }} from \"./generated/{}\";",
            file_of(t)
        )
        .unwrap();
    }
    out.push_str("\n/** Every request the UI can make: its params and what comes back. */\nexport interface Methods {\n");
    for m in &methods {
        writeln!(
            out,
            "  \"{}\": {{ params: {}; result: {} }};",
            m.name, m.params, m.result
        )
        .unwrap();
    }
    out.push_str("}\n\n/** Every event the engine pushes, and what it carries. */\nexport interface Events {\n");
    for e in &events {
        writeln!(out, "  \"{}\": {};", e.name, e.data).unwrap();
    }
    out.push_str(
        "}\n\nexport type MethodName = keyof Methods;\nexport type EventName = keyof Events;\n\n",
    );
    out.push_str("export const METHOD_NAMES = [\n");
    for m in &methods {
        writeln!(out, "  \"{}\",", m.name).unwrap();
    }
    out.push_str("] as const satisfies readonly MethodName[];\n\nexport const EVENT_NAMES = [\n");
    for e in &events {
        writeln!(out, "  \"{}\",", e.name).unwrap();
    }
    out.push_str("] as const satisfies readonly EventName[];\n");
    std::fs::write(dir.join("methods.ts"), out).expect("methods.ts");

    println!(
        "{} types, {} methods, {} events",
        types.len(),
        methods.len(),
        events.len()
    );
}
