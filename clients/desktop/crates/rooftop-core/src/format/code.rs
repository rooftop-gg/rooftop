//! Code blocks: their words coloured.
use super::*;

pub(super) fn is_code_keyword(word: &str) -> bool {
    matches!(
        word,
        "as" | "async" | "await" | "bool" | "break" | "case" | "catch" | "class" | "const"
            | "continue" | "crate" | "def" | "default" | "defer" | "delete" | "do" | "dyn"
            | "elif" | "else" | "enum" | "except" | "export" | "extends" | "extern" | "false"
            | "finally" | "fn" | "for" | "from" | "fun" | "func" | "function" | "go" | "if"
            | "impl" | "import" | "in" | "int" | "interface" | "is" | "lambda" | "let" | "loop"
            | "match" | "mod" | "move" | "mut" | "new" | "nil" | "none" | "not" | "null" | "of"
            | "or" | "package" | "pass" | "private" | "protected" | "pub" | "public" | "raise"
            | "readonly" | "ref" | "return" | "self" | "static" | "str" | "struct" | "super"
            | "switch" | "this" | "throw" | "trait" | "true" | "try" | "type" | "typeof"
            | "undefined" | "unsafe" | "use" | "val" | "var" | "void" | "where" | "while"
            | "with" | "yield" | "SELECT" | "FROM" | "WHERE" | "INSERT" | "INTO" | "UPDATE"
            | "SET" | "DELETE" | "CREATE" | "TABLE" | "JOIN" | "LEFT" | "RIGHT" | "INNER"
            | "ON" | "GROUP" | "ORDER" | "BY" | "LIMIT" | "AND" | "OR" | "AS"
    )
}

pub(super) fn is_pascal_type(word: &str) -> bool {
    let bytes = word.as_bytes();
    bytes.len() >= 2
        && bytes[0].is_ascii_uppercase()
        && bytes.iter().all(|b| b.is_ascii_alphanumeric())
        && bytes.iter().any(|b| b.is_ascii_lowercase())
}

/// Lightweight zero-dependency syntax tokenizer returning byte ranges + token kinds for GPUI `StyledText`.
pub fn highlight_code(code: &str, lang: Option<&str>) -> Vec<(Range<usize>, CodeTokenKind)> {
    let l = lang.unwrap_or("").to_ascii_lowercase();
    let hash_comments = matches!(
        l.as_str(),
        "py" | "python" | "sh" | "bash" | "zsh" | "shell" | "yaml" | "yml" | "toml" | "rb" | "ruby" | "r" | "perl" | "makefile" | "dockerfile" | "ini" | "conf"
    );
    let dash_comments = matches!(l.as_str(), "sql" | "lua" | "hs" | "haskell");

    let mut out = Vec::new();
    let bytes = code.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;

    while i < n {
        let b = bytes[i];
        let next = bytes.get(i + 1).copied().unwrap_or(0);

        // Line comments
        if (b == b'/' && next == b'/')
            || (hash_comments && b == b'#')
            || (dash_comments && b == b'-' && next == b'-')
        {
            let start = i;
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            out.push((start..i, CodeTokenKind::Comment));
            continue;
        }

        // Block comments /* ... */
        if b == b'/' && next == b'*' {
            let start = i;
            i += 2;
            while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = if i + 1 < n { i + 2 } else { n };
            out.push((start..i, CodeTokenKind::Comment));
            continue;
        }

        // Strings "...", '...', `...`
        if b == b'"' || b == b'\'' || b == b'`' {
            let start = i;
            let quote = b;
            i += 1;
            while i < n {
                if bytes[i] == b'\\' && i + 1 < n {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                if bytes[i] == b'\n' && quote != b'`' {
                    break;
                }
                i += 1;
            }
            out.push((start..i, CodeTokenKind::String));
            continue;
        }

        // Numbers
        if b.is_ascii_digit()
            && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_' || bytes[i - 1] == b'$'))
        {
            let start = i;
            i += 1;
            if b == b'0' && matches!(bytes.get(i).copied(), Some(b'x' | b'X' | b'b' | b'B')) {
                i += 1;
                while i < n && (bytes[i].is_ascii_hexdigit() || bytes[i] == b'_') {
                    i += 1;
                }
            } else {
                while i < n && (bytes[i].is_ascii_digit() || bytes[i] == b'.' || bytes[i] == b'_') {
                    i += 1;
                }
            }
            out.push((start..i, CodeTokenKind::Number));
            continue;
        }

        // Identifiers
        if b.is_ascii_alphabetic() || b == b'_' || b == b'$' {
            let start = i;
            i += 1;
            while i < n && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'$') {
                i += 1;
            }
            let word = &code[start..i];
            if is_code_keyword(word) {
                out.push((start..i, CodeTokenKind::Keyword));
            } else if is_pascal_type(word) {
                out.push((start..i, CodeTokenKind::Type));
            }
            continue;
        }

        // Advance one UTF-8 char
        let ch_len = code[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        i += ch_len;
    }

    out
}
