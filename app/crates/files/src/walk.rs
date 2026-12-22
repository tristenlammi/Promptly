//! One way to walk a workspace for the index and for grep, so both agree with the rules.

use std::path::Path;

use ignore::WalkBuilder;

/// A walker over the non-ignored files of `root`: dotfiles included, `.git` never entered,
/// links never followed, and only the workspace's own ignore files read (not those of the
/// folders above it, not the user's global ones, not `.ignore`).
pub fn builder(root: &Path) -> WalkBuilder {
    let mut b = WalkBuilder::new(root);
    b.hidden(false)
        .parents(false)
        .ignore(false)
        .git_global(false)
        .git_ignore(true)
        .git_exclude(true)
        .require_git(false)
        .follow_links(false);
    b.filter_entry(|e| e.file_name() != ".git" && !is_temp_name(&e.file_name().to_string_lossy()));
    b
}

/// A file the app wrote while saving; never shown or indexed.
pub fn is_temp_name(name: &str) -> bool {
    name.ends_with(".pp-tmp")
}
