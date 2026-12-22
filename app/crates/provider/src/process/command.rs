//! Turning a found program into a command that can be started.

use std::ffi::OsStr;
use std::path::Path;

use tokio::process::Command;

use super::ProcessError;

/// A command for `program` (a path from [`super::find_program`]) with `args`.
///
/// On Unix and for a Windows `.exe` this is a plain command. For a Windows `.cmd` or `.bat`
/// it is `cmd.exe /d /s /c "<quoted line>"`; see [`quote_for_cmd`] for exactly what is quoted
/// and what is refused. On Windows the command carries `CREATE_NO_WINDOW`.
///
/// Standard streams, working directory and environment are the caller's to set.
pub fn command_for<S: AsRef<OsStr>>(program: &Path, args: &[S]) -> Result<Command, ProcessError> {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let is_shim = program
            .extension()
            .map(|e| {
                let e = e.to_string_lossy().to_ascii_lowercase();
                e == "cmd" || e == "bat"
            })
            .unwrap_or(false);
        let mut cmd = if is_shim {
            let mut strs = Vec::with_capacity(args.len());
            for a in args {
                strs.push(a.as_ref().to_str().ok_or_else(|| {
                    ProcessError::BadArgument(
                        "An argument is not plain text, so it can't be passed to a .cmd program."
                            .into(),
                    )
                })?);
            }
            let line = quote_for_cmd(program, &strs)?;
            let comspec = std::env::var_os("ComSpec")
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| "cmd.exe".into());
            let mut c = Command::new(comspec);
            c.raw_arg("/d /s /c");
            c.raw_arg(format!("\"{line}\""));
            c
        } else {
            let mut c = Command::new(program);
            c.args(args);
            c
        };
        cmd.creation_flags(CREATE_NO_WINDOW);
        Ok(cmd)
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new(program);
        cmd.args(args);
        Ok(cmd)
    }
}

/// The text `cmd.exe` is given after `/d /s /c` (inside one more pair of quotes) to run the
/// batch file `program` with `args`.
///
/// * The program path and every argument are wrapped in double quotes, so spaces and the
///   characters `& | < > ^ ( ) ! , ;` are plain text.
/// * Backslashes that end an argument are doubled, so they cannot escape the closing quote.
/// * An argument holding a double quote, a percent sign (`cmd.exe` expands `%NAME%` even
///   inside quotes), a carriage return, a line feed or a NUL is refused. There is no way to
///   quote these for `cmd.exe` that holds in every case, and a wrong guess is a command
///   injection.
///
/// This function is pure and is tested on every system.
pub fn quote_for_cmd<S: AsRef<str>>(program: &Path, args: &[S]) -> Result<String, ProcessError> {
    let program = program
        .to_str()
        .ok_or_else(|| ProcessError::BadArgument("The program's path is not plain text.".into()))?;
    let mut line = quote_one(program)?;
    for a in args {
        line.push(' ');
        line.push_str(&quote_one(a.as_ref())?);
    }
    Ok(line)
}

fn quote_one(arg: &str) -> Result<String, ProcessError> {
    if let Some(bad) = arg
        .chars()
        .find(|c| matches!(c, '"' | '%' | '\r' | '\n' | '\0'))
    {
        let what = match bad {
            '"' => "a double quote",
            '%' => "a percent sign",
            '\0' => "a NUL character",
            _ => "a line break",
        };
        return Err(ProcessError::BadArgument(format!(
            "An argument with {what} can't be passed safely to a .cmd program."
        )));
    }
    let trailing = arg.chars().rev().take_while(|c| *c == '\\').count();
    let mut out = String::with_capacity(arg.len() + trailing + 2);
    out.push('"');
    out.push_str(arg);
    for _ in 0..trailing {
        out.push('\\');
    }
    out.push('"');
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn everything_is_quoted() {
        let line = quote_for_cmd(
            Path::new(r"C:\Program Files\nodejs\claude.cmd"),
            &["--print", "two words", "a&b|c"],
        )
        .unwrap();
        assert_eq!(
            line,
            r#""C:\Program Files\nodejs\claude.cmd" "--print" "two words" "a&b|c""#
        );
    }

    #[test]
    fn a_backslash_at_the_end_cannot_eat_the_closing_quote() {
        let line = quote_for_cmd(Path::new("x.cmd"), &[r"C:\dir\", r"a\b"]).unwrap();
        assert_eq!(line, r#""x.cmd" "C:\dir\\" "a\b""#);
    }

    #[test]
    fn an_empty_argument_stays_an_argument() {
        let line = quote_for_cmd(Path::new("x.cmd"), &[""]).unwrap();
        assert_eq!(line, r#""x.cmd" """#);
    }

    #[test]
    fn what_cannot_be_quoted_is_refused() {
        for bad in ["a\"b", "%PATH%", "a\nb", "a\rb", "a\0b"] {
            let err = quote_for_cmd(Path::new("x.cmd"), &[bad]).unwrap_err();
            assert!(matches!(err, ProcessError::BadArgument(_)), "{bad:?}");
        }
        assert!(quote_for_cmd(Path::new("C:\\100%\\x.cmd"), &["a"]).is_err());
    }

    #[test]
    fn a_plain_program_gets_a_plain_command() {
        let cmd = command_for(Path::new("some-program"), &["one", "two"]).unwrap();
        let std_cmd = cmd.as_std();
        let args: Vec<_> = std_cmd.get_args().collect();
        assert_eq!(args, ["one", "two"]);
    }
}
